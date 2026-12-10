<?php
/**
 * Who may see and change what - the one place every endpoint asks.
 *
 * Two things live here:
 *
 * 1. The two organisations whose work the CRM holds ("entities"): the company
 *    (dc, Disinfo Consulting) and the association (da, Disinfo Awareness).
 *    Every project belongs to one of them, and so does every bank entry, cost,
 *    balance and debt.
 *
 * 2. Each person's rights, kept in user_rights as (user, right, level):
 *
 *      projects_dc   none | read | write    the company's projects
 *      projects_da   none | read | write    the association's projects
 *      finance       none | read | write    Financials, forecast, Insights
 *      bookkeeping   none | write           the Bookkeeping page
 *      calendar      none | read | write    the team calendar
 *      claude        none | write           Claude in the CRM (meetings, cards)
 *
 *    An admin (and the owner login) has the first four in full; calendar and
 *    claude stay a per-person choice for admins too, as they always were.
 *    Finance and bookkeeping only ever reach the entities whose projects the
 *    person may at least read.
 *
 * What somebody is looking at right now - one entity or both - is their own
 * choice (the switch in the sidebar), stored per account and narrowed to what
 * they may read: Rights::activeEntities(). Lists follow that; opening one
 * record by id only needs the right to read it.
 */

if (!defined('APP_ROOT')) {
    http_response_code(404);
    exit;
}

class Rights
{
    /** The entities, in their order. The first is what existing data belongs to. */
    public const ENTITIES = [
        'dc' => ['name' => 'Disinfo Consulting', 'word' => 'Consulting', 'short' => 'DC', 'vat' => true],
        // The association pays no VAT and gets none back: what it pays and
        // receives counts in full, and there is no VAT to settle.
        'da' => ['name' => 'Disinfo Awareness', 'word' => 'Awareness', 'short' => 'DA', 'vat' => false],
    ];

    /** Does this organisation settle VAT (and deduct the VAT it pays)? */
    public static function hasVat(?string $entity): bool
    {
        return (bool) (self::ENTITIES[$entity ?? self::DEFAULT_ENTITY]['vat'] ?? true);
    }

    public const DEFAULT_ENTITY = 'dc';

    /** Every right with its levels, weakest first. */
    public const LEVELS = [
        'projects_dc' => ['none', 'read', 'write'],
        'projects_da' => ['none', 'read', 'write'],
        'finance'     => ['none', 'read', 'write'],
        'bookkeeping' => ['none', 'write'],
        'calendar'    => ['none', 'read', 'write'],
        'claude'      => ['none', 'write'],
    ];

    /** What a new member starts with: the company's projects, as before. */
    public const MEMBER_DEFAULTS = [
        'projects_dc' => 'write',
    ];

    /** The rights an admin always has in full. */
    private const ADMIN_FULL = ['projects_dc', 'projects_da', 'finance', 'bookkeeping'];

    private const RANK = ['none' => 0, 'read' => 1, 'write' => 2];

    /** @var array<string, array<string, string>> */
    private static array $cache = [];

    /** @var array<string, string>|null */
    private static ?array $mine = null;

    private static ?string $view = null;

    /**
     * Tests only: act with exactly these rights (missing ones are 'none'),
     * or null to go back to the caller's own.
     */
    public static function override(?array $levels): void
    {
        self::reset();
        if ($levels !== null) {
            self::$mine = $levels + array_fill_keys(array_keys(self::LEVELS), 'none');
        }
    }

    /** Forget what was read (tests, and after a change in the same request). */
    public static function reset(): void
    {
        self::$cache = [];
        self::$mine = null;
        self::$view = null;
    }

    public static function isEntity($value): bool
    {
        return is_string($value) && isset(self::ENTITIES[$value]);
    }

    /** 'dc' / 'da' from whatever came in; null when it is neither. */
    public static function normalizeEntity($value): ?string
    {
        $value = is_string($value) ? strtolower(trim($value)) : '';
        return isset(self::ENTITIES[$value]) ? $value : null;
    }

    // ---------------------------------------------------------------------
    // Stored rights
    // ---------------------------------------------------------------------

    /**
     * One account's rights as stored, every right present.
     *
     * @return array<string, string>
     */
    public static function stored(int $userId): array
    {
        $key = (string) $userId;
        if (!isset(self::$cache[$key])) {
            $levels = array_fill_keys(array_keys(self::LEVELS), 'none');
            $stmt = Database::getInstance()->prepare("SELECT name, level FROM user_rights WHERE user_id = :id");
            $stmt->execute(['id' => $userId]);
            foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
                $name = (string) $row['name'];
                if (isset(self::LEVELS[$name]) && in_array($row['level'], self::LEVELS[$name], true)) {
                    $levels[$name] = (string) $row['level'];
                }
            }
            self::$cache[$key] = $levels;
        }
        return self::$cache[$key];
    }

    /**
     * What an account can actually do: its stored rights, with an admin's
     * full ones filled in.
     *
     * @return array<string, string>
     */
    public static function effective(int $userId, string $role): array
    {
        $levels = self::stored($userId);
        if ($role === User::ROLE_ADMIN) {
            foreach (self::ADMIN_FULL as $name) {
                $levels[$name] = 'write';
            }
        }
        return $levels;
    }

    /** Store one right; false for an unknown right or level. */
    public static function set(int $userId, string $name, string $level): bool
    {
        if (!isset(self::LEVELS[$name]) || !in_array($level, self::LEVELS[$name], true)) {
            return false;
        }
        Database::getInstance()->prepare("
            INSERT INTO user_rights (user_id, name, level, updated_at)
            VALUES (:id, :name, :level, CURRENT_TIMESTAMP)
            ON CONFLICT(user_id, name) DO UPDATE SET level = excluded.level, updated_at = CURRENT_TIMESTAMP
        ")->execute(['id' => $userId, 'name' => $name, 'level' => $level]);
        self::reset();
        return true;
    }

    // ---------------------------------------------------------------------
    // The caller
    // ---------------------------------------------------------------------

    /**
     * The rights of whoever makes this request.
     *
     * Claude's API (api/mcp.php, behind its own signature) and the command
     * line (cron jobs) act for the whole CRM and see everything.
     *
     * @return array<string, string>
     */
    public static function mine(): array
    {
        if (self::$mine !== null) {
            return self::$mine;
        }

        $full = [];
        foreach (self::LEVELS as $name => $levels) {
            $full[$name] = end($levels);
        }

        // The command line first: a cron job has no session and may not even
        // have loaded Auth.
        if (PHP_SAPI === 'cli' || Auth::isApiActor()) {
            return self::$mine = $full;
        }

        $user = Auth::currentUser();
        if ($user === null) {
            return self::$mine = array_fill_keys(array_keys(self::LEVELS), 'none');
        }
        if (!empty($user['is_owner'])) {
            return self::$mine = $full;
        }
        if (empty($user['id'])) {
            return self::$mine = array_fill_keys(array_keys(self::LEVELS), 'none');
        }

        // The role is read fresh, like the rights: a demotion applies at once.
        $stmt = Database::getInstance()->prepare("SELECT role FROM users WHERE id = :id AND status = :status");
        $stmt->execute(['id' => (int) $user['id'], 'status' => User::STATUS_ACTIVE]);
        $role = $stmt->fetchColumn();
        if ($role === false) {
            return self::$mine = array_fill_keys(array_keys(self::LEVELS), 'none');
        }

        return self::$mine = self::effective((int) $user['id'], (string) $role);
    }

    /** May the caller do this? can('finance') = at least read. */
    public static function can(string $name, string $level = 'read'): bool
    {
        $have = self::mine()[$name] ?? 'none';
        return self::RANK[$have] >= self::RANK[$level] && $have !== 'none';
    }

    /** Refuse the request (403, JSON) unless the caller has the right. */
    public static function require(string $name, string $level = 'read'): void
    {
        if (!self::can($name, $level)) {
            self::refuse();
        }
    }

    public static function refuse(string $message = 'You do not have access to this.'): void
    {
        http_response_code(403);
        header('Content-Type: application/json');
        echo json_encode(['error' => $message]);
        exit;
    }

    // ---------------------------------------------------------------------
    // Entities
    // ---------------------------------------------------------------------

    /** @return list<string> The entities whose projects the caller may read. */
    public static function readableEntities(): array
    {
        return self::entitiesAt('read');
    }

    /** @return list<string> The entities whose projects the caller may change. */
    public static function writableEntities(): array
    {
        return self::entitiesAt('write');
    }

    private static function entitiesAt(string $level): array
    {
        $out = [];
        foreach (array_keys(self::ENTITIES) as $entity) {
            if (self::can('projects_' . $entity, $level)) {
                $out[] = $entity;
            }
        }
        return $out;
    }

    public static function canReadEntity(?string $entity): bool
    {
        return $entity !== null && in_array($entity, self::readableEntities(), true);
    }

    public static function canWriteEntity(?string $entity): bool
    {
        return $entity !== null && in_array($entity, self::writableEntities(), true);
    }

    /**
     * What the caller chose to look at: 'both', or one entity. Narrowed to
     * what they may read - somebody with one entity only ever has that one.
     */
    public static function view(): string
    {
        if (self::$view !== null) {
            return self::$view;
        }
        $readable = self::readableEntities();
        if (count($readable) <= 1) {
            return self::$view = $readable[0] ?? 'none';
        }
        $choice = 'both';
        if (PHP_SAPI !== 'cli' && Auth::currentUser() !== null && class_exists('UserPrefs')) {
            $choice = UserPrefs::get(Database::getInstance(), 'entity_view');
        }
        return self::$view = (in_array($choice, $readable, true) ? $choice : 'both');
    }

    /** One request may look at something else than the stored choice (Claude's API). */
    public static function setView(string $view): void
    {
        self::$view = ($view === 'both' || isset(self::ENTITIES[$view])) ? $view : null;
    }

    /** @return list<string> The entities the caller is looking at right now. */
    public static function activeEntities(): array
    {
        $view = self::view();
        $readable = self::readableEntities();
        if (isset(self::ENTITIES[$view])) {
            return in_array($view, $readable, true) ? [$view] : [];
        }
        return $readable;
    }

    /**
     * "column IN ('dc','da')" for the entities in view - or, with $all, for
     * every entity the caller may read. Matches nothing when there are none.
     */
    public static function entitySql(string $column = 'entity', bool $all = false): string
    {
        if (!preg_match('/^[A-Za-z_][A-Za-z0-9_.]*$/', $column)) {
            throw new InvalidArgumentException('Refusing unsafe SQL identifier');
        }
        return self::inSql($column, $all ? self::readableEntities() : self::activeEntities());
    }

    /** @param list<string> $entities */
    public static function inSql(string $column, array $entities): string
    {
        if (!preg_match('/^[A-Za-z_][A-Za-z0-9_.]*$/', $column)) {
            throw new InvalidArgumentException('Refusing unsafe SQL identifier');
        }
        $entities = array_values(array_filter($entities, [self::class, 'isEntity']));
        if ($entities === []) {
            return '0 = 1';
        }
        return $column . " IN ('" . implode("','", $entities) . "')";
    }

    // ---------------------------------------------------------------------
    // Projects
    // ---------------------------------------------------------------------

    /** The entity a project belongs to; null when there is no such project. */
    public static function projectEntity(int $projectId): ?string
    {
        $stmt = Database::getInstance()->prepare("SELECT entity FROM projects WHERE id = :id");
        $stmt->execute(['id' => $projectId]);
        $entity = $stmt->fetchColumn();
        return $entity === false ? null : (self::normalizeEntity($entity) ?? self::DEFAULT_ENTITY);
    }

    public static function canReadProject(int $projectId): bool
    {
        return self::canReadEntity(self::projectEntity($projectId));
    }

    public static function canWriteProject(int $projectId): bool
    {
        return self::canWriteEntity(self::projectEntity($projectId));
    }

    /**
     * Refuse the request unless the caller may read (or change) this project.
     * A project the caller may not even read answers like one that does not
     * exist, so its existence is not given away.
     */
    public static function requireProject(?int $projectId, string $level = 'read'): void
    {
        if ($projectId === null || $projectId <= 0) {
            return;
        }
        $entity = self::projectEntity($projectId);
        if ($entity === null) {
            return; // not there: the endpoint answers 404 itself
        }
        if (!self::canReadEntity($entity)) {
            http_response_code(404);
            header('Content-Type: application/json');
            echo json_encode(['error' => 'Project not found']);
            exit;
        }
        if ($level === 'write' && !self::canWriteEntity($entity)) {
            self::refuse('You can only read this project.');
        }
    }

    // ---------------------------------------------------------------------
    // Money: Financials, Insights, Bookkeeping
    // ---------------------------------------------------------------------

    /**
     * The entities whose money the caller is looking at: those in view, when
     * they have the finance right at all.
     *
     * @return list<string>
     */
    public static function financeEntities(): array
    {
        return self::can('finance') ? self::activeEntities() : [];
    }

    /**
     * The one entity an account-bound page (Bookkeeping, Financials) shows:
     * the one asked for when the caller may see it, else - with both in view -
     * the one they last picked there (the money_entity preference), else the
     * first in view.
     */
    public static function moneyEntity(?string $asked = null): ?string
    {
        $active = self::activeEntities();
        $asked = self::normalizeEntity($asked);
        if ($asked !== null && in_array($asked, $active, true)) {
            return $asked;
        }
        // Both in view: the one the person last picked on those pages.
        if (count($active) > 1 && PHP_SAPI !== 'cli' && Auth::currentUser() !== null) {
            $picked = UserPrefs::get(Database::getInstance(), 'money_entity');
            if (in_array($picked, $active, true)) {
                return $picked;
            }
        }
        return $active[0] ?? null;
    }

    /**
     * What the page needs to know about the caller, for the switch and for
     * hiding what they cannot do. The server still decides everything.
     */
    public static function clientState(): array
    {
        $entities = [];
        foreach (self::ENTITIES as $key => $info) {
            if (self::canReadEntity($key)) {
                $entities[] = ['key' => $key, 'name' => $info['name'], 'word' => $info['word'], 'short' => $info['short'],
                    'vat' => $info['vat'], 'write' => self::canWriteEntity($key)];
            }
        }
        return [
            'entities' => $entities,
            // What most projects belong to: lists only mark the others.
            'primary' => self::DEFAULT_ENTITY,
            'view' => self::view(),
            'active' => self::activeEntities(),
            'rights' => self::mine(),
        ];
    }
}
