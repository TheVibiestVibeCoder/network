<?php
/**
 * Companies: our customers and the firms our contacts work for.
 *
 * A company is a record of its own (table companies). Contacts point to one
 * (contacts.company_id), projects to any number (project_companies). The old
 * text columns contacts.company and projects.company stay, as a copy of the
 * name(s) kept in step here, so search, lists, activity and the Claude
 * connector that read them go on working.
 *
 * Writing a name into a contact or project (a form, an import, a proposal
 * from Claude) finds the company of that name or creates it: nothing has to
 * pick a company id first. Names that only look alike are never merged
 * automatically - similar() lists them for a person to decide.
 */

if (!defined('APP_ROOT')) {
    http_response_code(404);
    exit;
}

class Company
{
    /** Words that say what kind of company it is, not which one. */
    private const NAME_NOISE = ['gmbh', 'ltd', 'limited', 'inc', 'llc', 'ag', 'kg', 'og', 'eu', 'co', 'bv', 'sarl', 'se',
        'srl', 'mbh', 'gesmbh', 'gesellschaft', 'ug', 'ev', 'e.v', 'und', 'and', 'the', 'der', 'die', 'das', 'von', 'for', 'für'];

    public const MAX_PER_PROJECT = 10;

    /** A name as stored: trimmed, inner spaces collapsed, at most 255 characters; null for none. */
    public static function cleanName($name): ?string
    {
        if (!is_string($name)) {
            return null;
        }
        $name = trim(preg_replace('/\s+/u', ' ', $name));
        if ($name === '') {
            return null;
        }
        return mb_substr($name, 0, 255);
    }

    /** The company of that name (any case), created when there is none. */
    public static function findOrCreate(PDO $db, string $name): int
    {
        $name = self::cleanName($name);
        if ($name === null) {
            throw new InvalidArgumentException('A company needs a name');
        }
        $id = self::idByName($db, $name);
        $actor = Auth::actor();
        if ($id !== null) {
            // A company Claude proposed that a person now writes into a record
            // is in use: it counts as accepted (the review queue sees that).
            if (!self::isClaude($actor)) {
                $db->prepare("UPDATE companies SET review_status = NULL WHERE id = :id AND review_status = 'pending'")
                    ->execute(['id' => $id]);
            }
            return $id;
        }
        $db->prepare("
            INSERT INTO companies (name, created_by, created_by_name, updated_by, updated_by_name)
            VALUES (:name, :a, :an, :a2, :an2)
        ")->execute(['name' => $name, 'a' => $actor['id'], 'an' => $actor['name'], 'a2' => $actor['id'], 'an2' => $actor['name']]);
        return (int) $db->lastInsertId();
    }

    /**
     * Companies Claude brought in by naming them on a contact or project it
     * proposed, once that proposal is rejected or withdrawn: they go with it,
     * unless something else holds on to them - another contact or project, an
     * invoice, a proposal of their own (a company Claude proposed as such is
     * decided on its own), or a person who has edited them since.
     *
     * @param int[] $ids
     */
    public static function dropUnusedFromClaude(PDO $db, array $ids): void
    {
        if (!defined('MCP_ACTOR_NAME')) {
            return;
        }
        $delete = $db->prepare("
            DELETE FROM companies
            WHERE id = :id
              AND created_by IS NULL AND created_by_name = :claude
              AND updated_by IS NULL AND (updated_by_name IS NULL OR updated_by_name = :claude2)
              AND NOT EXISTS (SELECT 1 FROM project_companies WHERE company_id = companies.id)
              AND NOT EXISTS (SELECT 1 FROM contacts WHERE company_id = companies.id)
              AND NOT EXISTS (SELECT 1 FROM invoice_links WHERE company_id = companies.id)
              AND NOT EXISTS (SELECT 1 FROM review_items WHERE entity_type = 'company' AND entity_id = companies.id)
        ");
        foreach (array_unique(array_map('intval', $ids)) as $id) {
            $delete->execute(['id' => $id, 'claude' => MCP_ACTOR_NAME, 'claude2' => MCP_ACTOR_NAME]);
        }
    }

    /** Whether the one acting is Claude's connector (api/mcp.php acts as MCP_ACTOR_NAME without an account). */
    private static function isClaude(array $actor): bool
    {
        return ($actor['id'] ?? null) === null && defined('MCP_ACTOR_NAME') && ($actor['name'] ?? null) === MCP_ACTOR_NAME;
    }

    public static function idByName(PDO $db, string $name): ?int
    {
        $stmt = $db->prepare("SELECT id FROM companies WHERE name = :name");
        $stmt->execute(['name' => self::cleanName($name) ?? '']);
        $id = $stmt->fetchColumn();
        return $id === false ? null : (int) $id;
    }

    // ------------------------------------------------------------------
    // Contacts and projects
    // ------------------------------------------------------------------

    /**
     * A contact's company from the name written into it: linked, and the
     * text set to the company's own spelling. No name, no company.
     */
    public static function syncContact(PDO $db, int $contactId, $name): void
    {
        $name = self::cleanName($name);
        if ($name === null) {
            $db->prepare("UPDATE contacts SET company_id = NULL WHERE id = :id")->execute(['id' => $contactId]);
            return;
        }
        $companyId = self::findOrCreate($db, $name);
        $db->prepare("UPDATE contacts SET company_id = :c, company = (SELECT name FROM companies WHERE id = :c2) WHERE id = :id")
            ->execute(['c' => $companyId, 'c2' => $companyId, 'id' => $contactId]);
    }

    /**
     * A project's companies after a save. With company_ids in $data (the
     * sheet) those are linked, in that order; otherwise the company text
     * decides (an older client, a proposal from Claude): unchanged text keeps
     * the links, another name links that one company, none links none.
     */
    public static function syncProject(PDO $db, int $projectId, array $data): void
    {
        if (array_key_exists('company_ids', $data) && is_array($data['company_ids'])) {
            self::setProjectCompanies($db, $projectId, $data['company_ids']);
            return;
        }
        if (!array_key_exists('company', $data)) {
            return;
        }
        $text = self::cleanName($data['company']);
        $current = self::projectCompanies($db, $projectId);
        $joined = implode(', ', array_column($current, 'name'));
        if ($text !== null && mb_strtolower($text) === mb_strtolower($joined)) {
            self::refreshProjectText($db, $projectId);
            return;
        }
        self::setProjectCompanies($db, $projectId, $text === null ? [] : [self::findOrCreate($db, $text)]);
    }

    /** Link exactly these companies (ids, in order) to the project. */
    public static function setProjectCompanies(PDO $db, int $projectId, array $ids): void
    {
        $clean = [];
        foreach ($ids as $id) {
            $id = (int) $id;
            if ($id > 0 && !in_array($id, $clean, true)) {
                $clean[] = $id;
            }
        }
        $clean = array_slice($clean, 0, self::MAX_PER_PROJECT);
        $db->prepare("DELETE FROM project_companies WHERE project_id = :p")->execute(['p' => $projectId]);
        $insert = $db->prepare("
            INSERT OR IGNORE INTO project_companies (project_id, company_id, position)
            SELECT :p, id, :pos FROM companies WHERE id = :c
        ");
        foreach ($clean as $pos => $companyId) {
            $insert->execute(['p' => $projectId, 'pos' => $pos, 'c' => $companyId]);
        }
        self::refreshProjectText($db, $projectId);
    }

    /** projects.company as the names of its companies, in order. */
    public static function refreshProjectText(PDO $db, int $projectId): void
    {
        $names = array_column(self::projectCompanies($db, $projectId), 'name');
        $db->prepare("UPDATE projects SET company = :c WHERE id = :id")
            ->execute(['c' => $names ? implode(', ', $names) : null, 'id' => $projectId]);
    }

    /** [{ id, name }] in their order. */
    public static function projectCompanies(PDO $db, int $projectId): array
    {
        $stmt = $db->prepare("
            SELECT c.id, c.name FROM project_companies pc JOIN companies c ON c.id = pc.company_id
            WHERE pc.project_id = :p ORDER BY pc.position, c.name COLLATE NOCASE
        ");
        $stmt->execute(['p' => $projectId]);
        return array_map(fn($r) => ['id' => (int) $r['id'], 'name' => $r['name']], $stmt->fetchAll());
    }

    /**
     * Every project's companies at once, for lists: project id => [{ id, name }].
     */
    public static function companiesByProject(PDO $db): array
    {
        $rows = $db->query("
            SELECT pc.project_id, c.id, c.name FROM project_companies pc JOIN companies c ON c.id = pc.company_id
            ORDER BY pc.project_id, pc.position, c.name COLLATE NOCASE
        ")->fetchAll();
        $out = [];
        foreach ($rows as $r) {
            $out[(int) $r['project_id']][] = ['id' => (int) $r['id'], 'name' => $r['name']];
        }
        return $out;
    }

    // ------------------------------------------------------------------
    // Reading
    // ------------------------------------------------------------------

    /**
     * Every company with what its row in the contacts list shows: how many
     * contacts and projects, when we last wrote a note about it (its people
     * or its projects), its projects won and open, the open ones weighted by
     * chance (pipeline), and the products it has bought (won projects).
     */
    public static function all(PDO $db): array
    {
        $rows = $db->query("
            SELECT c.id, c.name, c.website, c.address, c.vat_id, c.sector, c.invoice_name, c.latitude, c.longitude, c.review_status,
                (SELECT COUNT(*) FROM contacts k WHERE k.company_id = c.id) AS contacts,
                (SELECT MAX(n.created_at) FROM notes n JOIN contacts k ON k.id = n.contact_id WHERE k.company_id = c.id) AS last_contact_note,
                (SELECT MAX(pn.created_at) FROM project_notes pn JOIN project_companies pc ON pc.project_id = pn.project_id
                    JOIN projects pp ON pp.id = pn.project_id
                    WHERE pc.company_id = c.id AND " . Rights::entitySql('pp.entity') . ") AS last_project_note
            FROM companies c ORDER BY c.name COLLATE NOCASE
        ")->fetchAll();

        $projects = [];
        foreach ($db->query("
            SELECT pc.company_id, p.stage, p.product, p.budget_min, p.budget_max, p.success_chance
            FROM project_companies pc JOIN projects p ON p.id = pc.project_id
            WHERE (p.review_status IS NULL OR p.review_status <> 'pending')
              AND " . Rights::entitySql('p.entity') . "
        ")->fetchAll() as $p) {
            $projects[(int) $p['company_id']][] = $p;
        }

        foreach ($rows as &$row) {
            $id = (int) $row['id'];
            $mine = $projects[$id] ?? [];
            $won = array_filter($mine, fn($p) => in_array($p['stage'], ['Complete', 'In Progress'], true));
            $open = array_filter($mine, fn($p) => in_array($p['stage'], ['Lead', 'Proposal', 'Negotiation'], true));
            $pipeline = 0.0;
            foreach ($open as $p) {
                $pipeline += self::budgetMid($p) * ((float) ($p['success_chance'] ?? 0)) / 100;
            }
            $products = [];
            foreach (Project::productNames() as $product) {
                foreach ($won as $p) {
                    if ($p['product'] === $product) {
                        $products[] = $product;
                        break;
                    }
                }
            }
            $last = max((string) $row['last_contact_note'], (string) $row['last_project_note']);
            unset($row['last_contact_note'], $row['last_project_note']);
            $row['id'] = $id;
            $row['contacts'] = (int) $row['contacts'];
            $row['projects'] = count($mine);
            $row['won'] = count($won);
            $row['open'] = count($open);
            $row['pipeline'] = round($pipeline, 2);
            $row['products'] = $products;
            $row['last_note'] = $last !== '' ? $last : null;
            $row['latitude'] = $row['latitude'] === null ? null : (float) $row['latitude'];
            $row['longitude'] = $row['longitude'] === null ? null : (float) $row['longitude'];
        }
        return $rows;
    }

    /** A project's budget as one figure: the middle of its range. */
    private static function budgetMid(array $p): float
    {
        $min = $p['budget_min'] === null || $p['budget_min'] === '' ? null : (float) $p['budget_min'];
        $max = $p['budget_max'] === null || $p['budget_max'] === '' ? null : (float) $p['budget_max'];
        if ($min === null && $max === null) {
            return 0.0;
        }
        return (($min ?? $max) + ($max ?? $min)) / 2;
    }

    public static function get(PDO $db, int $id): ?array
    {
        $stmt = $db->prepare("SELECT * FROM companies WHERE id = :id");
        $stmt->execute(['id' => $id]);
        $company = $stmt->fetch();
        if (!$company) {
            return null;
        }
        $company['id'] = (int) $company['id'];
        return $company;
    }

    /**
     * A company with its contacts (and when each last had a note) and its
     * projects (with what the figures on its page need).
     */
    public static function detail(PDO $db, int $id): ?array
    {
        $company = self::get($db, $id);
        if ($company === null) {
            return null;
        }
        $stmt = $db->prepare("
            SELECT k.id, k.name, k.email, k.phone, k.review_status,
                (SELECT MAX(n.created_at) FROM notes n WHERE n.contact_id = k.id) AS last_note
            FROM contacts k WHERE k.company_id = :id ORDER BY k.name COLLATE NOCASE
        ");
        $stmt->execute(['id' => $id]);
        $company['contacts'] = $stmt->fetchAll();

        $stmt = $db->prepare("
            SELECT p.id, p.name, p.stage, p.product, p.entity, p.start_date, p.estimated_completion,
                p.budget_min, p.budget_max, p.success_chance, p.payments, p.review_status,
                (SELECT COUNT(*) FROM project_companies o WHERE o.project_id = p.id) AS companies
            FROM project_companies pc JOIN projects p ON p.id = pc.project_id
            WHERE pc.company_id = :id AND " . Rights::entitySql('p.entity') . "
            ORDER BY " . Project::stageRankSql('p.stage') . " ASC, p.start_date DESC
        ");
        $stmt->execute(['id' => $id]);
        $projects = $stmt->fetchAll();
        foreach ($projects as &$project) {
            $project['payments'] = Project::decodePayments($project['payments']);
            $project['companies'] = (int) $project['companies'];
        }
        unset($project);
        $company['projects'] = $projects;
        return $company;
    }

    // ------------------------------------------------------------------
    // Writing
    // ------------------------------------------------------------------

    /**
     * Change a company's name and details. A new name is written into its
     * contacts, its projects' company text and the notes filed under the old
     * name, so the notes stay with it.
     */
    public static function update(PDO $db, int $id, array $data): array
    {
        $company = self::get($db, $id);
        if ($company === null) {
            throw new RuntimeException('Company not found', 404);
        }
        $name = array_key_exists('name', $data) ? self::cleanName($data['name']) : $company['name'];
        if ($name === null) {
            throw new InvalidArgumentException('A company needs a name');
        }
        $other = self::idByName($db, $name);
        if ($other !== null && $other !== $id) {
            throw new InvalidArgumentException('There is already a company called ' . $name);
        }
        $field = static function (string $key, int $max) use ($data, $company) {
            if (!array_key_exists($key, $data)) {
                return $company[$key];
            }
            $value = is_string($data[$key]) ? trim($data[$key]) : '';
            return $value === '' ? null : mb_substr($value, 0, $max);
        };
        $actor = Auth::actor();
        $db->prepare("
            UPDATE companies SET name = :name, website = :website, address = :address, vat_id = :vat, sector = :sector,
                updated_at = CURRENT_TIMESTAMP, updated_by = :a, updated_by_name = :an
            WHERE id = :id
        ")->execute([
            'name' => $name,
            'website' => $field('website', 255),
            'address' => $field('address', 2000),
            'vat' => $field('vat_id', 64),
            'sector' => $field('sector', 64),
            'a' => $actor['id'],
            'an' => $actor['name'],
            'id' => $id,
        ]);
        if (array_key_exists('invoice_name', $data)) {
            $db->prepare("UPDATE companies SET invoice_name = :n WHERE id = :id")
                ->execute(['n' => self::cleanName($data['invoice_name']), 'id' => $id]);
        }
        if ($name !== $company['name']) {
            self::renameEverywhere($db, $id, $company['name'], $name);
        }
        return self::get($db, $id);
    }

    private static function renameEverywhere(PDO $db, int $id, string $old, string $new): void
    {
        $db->prepare("UPDATE contacts SET company = :n WHERE company_id = :id")->execute(['n' => $new, 'id' => $id]);
        $db->prepare("UPDATE notes SET company = :n WHERE LOWER(TRIM(company)) = LOWER(:o)")->execute(['n' => $new, 'o' => $old]);
        $stmt = $db->prepare("SELECT project_id FROM project_companies WHERE company_id = :id");
        $stmt->execute(['id' => $id]);
        foreach ($stmt->fetchAll(PDO::FETCH_COLUMN) as $projectId) {
            self::refreshProjectText($db, (int) $projectId);
        }
    }

    /**
     * Merge $fromId into $intoId: its contacts, projects, notes and invoice
     * links move over, then it is gone. Details the target lacks are taken.
     */
    public static function merge(PDO $db, int $fromId, int $intoId): array
    {
        if ($fromId === $intoId) {
            throw new InvalidArgumentException('A company cannot be merged into itself');
        }
        $from = self::get($db, $fromId);
        $into = self::get($db, $intoId);
        if ($from === null || $into === null) {
            throw new RuntimeException('Company not found', 404);
        }
        foreach (['website', 'address', 'vat_id'] as $key) {
            if (empty($into[$key]) && !empty($from[$key])) {
                $db->prepare("UPDATE companies SET " . $key . " = :v WHERE id = :id")->execute(['v' => $from[$key], 'id' => $intoId]);
            }
        }
        $db->prepare("UPDATE contacts SET company_id = :into, company = :name WHERE company_id = :from")
            ->execute(['into' => $intoId, 'name' => $into['name'], 'from' => $fromId]);
        $db->prepare("UPDATE notes SET company = :n WHERE LOWER(TRIM(company)) = LOWER(:o)")
            ->execute(['n' => $into['name'], 'o' => $from['name']]);

        $stmt = $db->prepare("SELECT project_id, position FROM project_companies WHERE company_id = :from");
        $stmt->execute(['from' => $fromId]);
        $moved = $stmt->fetchAll();
        $db->prepare("DELETE FROM project_companies WHERE company_id = :from")->execute(['from' => $fromId]);
        $insert = $db->prepare("INSERT OR IGNORE INTO project_companies (project_id, company_id, position) VALUES (:p, :c, :pos)");
        foreach ($moved as $row) {
            $insert->execute(['p' => $row['project_id'], 'c' => $intoId, 'pos' => $row['position']]);
            self::refreshProjectText($db, (int) $row['project_id']);
        }
        $db->prepare("UPDATE invoice_links SET company_id = :into WHERE company_id = :from")
            ->execute(['into' => $intoId, 'from' => $fromId]);
        $db->prepare("DELETE FROM companies WHERE id = :from")->execute(['from' => $fromId]);
        self::forgetDismissed($db, $fromId);
        return self::get($db, $intoId);
    }

    /** Delete a company: its contacts keep their name text but lose the link. */
    public static function delete(PDO $db, int $id): void
    {
        $stmt = $db->prepare("SELECT project_id FROM project_companies WHERE company_id = :id");
        $stmt->execute(['id' => $id]);
        $projects = $stmt->fetchAll(PDO::FETCH_COLUMN);
        $db->prepare("UPDATE contacts SET company_id = NULL WHERE company_id = :id")->execute(['id' => $id]);
        $db->prepare("DELETE FROM project_companies WHERE company_id = :id")->execute(['id' => $id]);
        $db->prepare("UPDATE invoice_links SET company_id = NULL WHERE company_id = :id")->execute(['id' => $id]);
        $db->prepare("DELETE FROM companies WHERE id = :id")->execute(['id' => $id]);
        foreach ($projects as $projectId) {
            self::refreshProjectText($db, (int) $projectId);
        }
        self::forgetDismissed($db, $id);
    }

    // ------------------------------------------------------------------
    // The map
    // ------------------------------------------------------------------

    /**
     * Where a company is, from its address (OpenStreetMap, as for contacts).
     * Looked up again only when the address changed; no address, no place.
     * Never inside a transaction: the lookup can take seconds.
     */
    public static function locate(PDO $db, int $id): void
    {
        $company = self::get($db, $id);
        if ($company === null) {
            return;
        }
        $address = trim(preg_replace('/\s+/u', ' ', (string) ($company['address'] ?? '')));
        if ($address === '') {
            $db->prepare("UPDATE companies SET latitude = NULL, longitude = NULL, geo_source = NULL WHERE id = :id")->execute(['id' => $id]);
            return;
        }
        if ($address === (string) ($company['geo_source'] ?? '')) {
            return;
        }
        $coords = self::geocode($address);
        $db->prepare("UPDATE companies SET latitude = :lat, longitude = :lng, geo_source = :src WHERE id = :id")->execute([
            'lat' => $coords['lat'] ?? null,
            'lng' => $coords['lng'] ?? null,
            // Remembered even when nothing was found, so it is not asked again and again.
            'src' => $address,
            'id' => $id,
        ]);
    }

    /**
     * The companies for the map: each at its address, or else where one of
     * its contacts is. A few addresses not looked up yet are looked up on the
     * way (OpenStreetMap allows one a second).
     */
    public static function forMap(PDO $db, int $lookups = 3): array
    {
        $pending = $db->query("
            SELECT id FROM companies
            WHERE address IS NOT NULL AND TRIM(address) <> '' AND (geo_source IS NULL OR geo_source <> TRIM(address))
            LIMIT " . max(0, $lookups)
        )->fetchAll(PDO::FETCH_COLUMN);
        foreach ($pending as $i => $id) {
            if ($i > 0) {
                usleep(1100000);
            }
            self::locate($db, (int) $id);
        }

        $fallback = [];
        foreach ($db->query("
            SELECT company_id, latitude, longitude, location FROM contacts
            WHERE company_id IS NOT NULL AND latitude IS NOT NULL AND longitude IS NOT NULL
            ORDER BY id
        ")->fetchAll() as $k) {
            $fallback[(int) $k['company_id']] ??= $k;
        }

        $out = [];
        foreach (self::all($db) as $c) {
            $lat = $c['latitude'];
            $lng = $c['longitude'];
            $where = 'address';
            if ($lat === null || $lng === null) {
                $k = $fallback[$c['id']] ?? null;
                if ($k === null) {
                    continue;
                }
                $lat = (float) $k['latitude'];
                $lng = (float) $k['longitude'];
                $where = 'contact';
            }
            $out[] = $c + ['map_lat' => $lat, 'map_lng' => $lng, 'map_from' => $where];
        }
        return $out;
    }

    private static function geocode(string $query): ?array
    {
        $url = 'https://nominatim.openstreetmap.org/search?' . http_build_query(['q' => $query, 'format' => 'json', 'limit' => 1]);
        $context = stream_context_create(['http' => ['header' => 'User-Agent: SimpleCRM/1.0', 'timeout' => 5]]);
        $response = @file_get_contents($url, false, $context);
        if ($response === false) {
            return null;
        }
        $data = json_decode($response, true);
        if (empty($data[0]['lat']) || empty($data[0]['lon'])) {
            return null;
        }
        return ['lat' => (float) $data[0]['lat'], 'lng' => (float) $data[0]['lon']];
    }

    // ------------------------------------------------------------------
    // Look-alikes
    // ------------------------------------------------------------------

    /** "Disinfo Combat GmbH" -> "disinfocombat": the part of a name that tells which company. */
    public static function nameKey(string $name): string
    {
        $words = preg_split('/[^\p{L}\p{N}]+/u', mb_strtolower($name), -1, PREG_SPLIT_NO_EMPTY);
        $kept = array_filter($words, fn($w) => !in_array($w, self::NAME_NOISE, true));
        return implode('', $kept ?: $words);
    }

    /**
     * Pairs of companies whose names look like the same firm, for a person
     * to merge or keep apart: the same name without legal form and
     * punctuation, one inside the other, or a typo apart. Pairs already
     * kept apart are left out.
     *
     * @return array<int, array{a: array, b: array, why: string}>
     */
    public static function similar(PDO $db): array
    {
        $companies = self::all($db);
        $dismissed = self::dismissed($db);
        $pairs = [];
        $n = count($companies);
        for ($i = 0; $i < $n; $i++) {
            $ka = self::nameKey($companies[$i]['name']);
            for ($j = $i + 1; $j < $n; $j++) {
                $kb = self::nameKey($companies[$j]['name']);
                if ($ka === '' || $kb === '') {
                    continue;
                }
                $why = null;
                if ($ka === $kb) {
                    $why = 'same name';
                } elseif (min(mb_strlen($ka), mb_strlen($kb)) >= 4 && (str_contains($ka, $kb) || str_contains($kb, $ka))) {
                    $why = 'one name in the other';
                } elseif (min(strlen($ka), strlen($kb)) >= 6 && levenshtein($ka, $kb) <= 2) {
                    $why = 'nearly the same';
                }
                if ($why === null) {
                    continue;
                }
                $key = self::pairKey($companies[$i]['id'], $companies[$j]['id']);
                if (in_array($key, $dismissed, true)) {
                    continue;
                }
                $pairs[] = ['a' => $companies[$i], 'b' => $companies[$j], 'why' => $why];
            }
        }
        return $pairs;
    }

    public static function dismissPair(PDO $db, int $a, int $b): void
    {
        $list = self::dismissed($db);
        $key = self::pairKey($a, $b);
        if (!in_array($key, $list, true)) {
            $list[] = $key;
        }
        self::saveDismissed($db, $list);
    }

    private static function pairKey(int $a, int $b): string
    {
        return min($a, $b) . '-' . max($a, $b);
    }

    private static function dismissed(PDO $db): array
    {
        $raw = $db->query("SELECT value FROM app_settings WHERE key = 'company_pairs_kept'")->fetchColumn();
        $list = $raw ? json_decode($raw, true) : [];
        return is_array($list) ? $list : [];
    }

    private static function saveDismissed(PDO $db, array $list): void
    {
        $db->prepare("INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES ('company_pairs_kept', :v, CURRENT_TIMESTAMP)")
            ->execute(['v' => json_encode(array_values($list))]);
    }

    private static function forgetDismissed(PDO $db, int $id): void
    {
        $list = array_filter(self::dismissed($db), function ($key) use ($id) {
            [$a, $b] = array_map('intval', explode('-', $key));
            return $a !== $id && $b !== $id;
        });
        self::saveDismissed($db, $list);
    }
}
