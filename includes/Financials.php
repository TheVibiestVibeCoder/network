<?php
/**
 * Financials Model
 *
 * What the Financials tab keeps that no other part of the CRM has: our own
 * costs (recurring positions and one-off planned ones), the bank balance as
 * we last entered it, our debts (loans, with whom, since when, until when
 * and at what interest) and the settings the cashflow needs (the cash
 * buffer).
 * Income comes from the projects' budgets and expected payments,
 * movements since the balance from Bookkeeping - both are read where they
 * live, not copied here. The arithmetic is in assets/js/cashflow.js.
 *
 * VAT: costs are entered net, like the projects' amounts. The balance is
 * what is in the account. What the tax office gets per quarter is worked
 * out from Bookkeeping (cashflow.js vatQuarters); kept here is only which
 * bank row paid which quarter (vat_links) and from which quarter on it is
 * tracked (vat_from).
 */

// ---------------------------------------------------------------------------
// Direct web access guard
// ---------------------------------------------------------------------------
if (!defined('APP_ROOT')) {
    http_response_code(404);
    exit;
}

require_once APP_ROOT . '/includes/InvoiceArchive.php';

class Financials
{
    public const KINDS = ['recurring', 'once'];
    public const INTERVALS = [1, 3, 6, 12];
    public const MAX_COSTS = 500;
    public const MAX_DEBTS = 200;

    /** Settings with their defaults; stored in app_settings as fin_<key>. */
    public const SETTINGS = [
        'buffer' => 0.0,
        // Recurring costs spotted in Bookkeeping that somebody turned down
        // (cashflow.js recurringSuggestions), as a JSON list of their keys.
        'dismissed_recurring' => '[]',
        // The first VAT quarter tracked ("2026-Q3"); set to the one before
        // today's the first time the settings are read (settings()).
        'vat_from' => '',
        // Which bank rows paid a quarter's VAT, or that it was settled
        // without one: {"2026-Q3": {"rows": [12], "settled": false}}.
        'vat_links' => '{}',
        // Our own invoices we sent a reminder for, by invoice number, with
        // the day: {"0011/2026": "2026-10-02"}. Paid or not is read from
        // Bookkeeping (invoice-list.js); only the reminder lives here.
        'invoice_reminders' => '{}',
    ];

    private PDO $db;

    /** Whose money: 'dc' (the company) or 'da' (the association). */
    private string $entity;

    /**
     * Costs, balances, debts and the settings are kept per organisation
     * (Rights::ENTITIES). Without one named: the one the caller is looking at.
     */
    public function __construct(?string $entity = null)
    {
        $this->db = Database::getInstance();
        self::ensureSchema($this->db);
        $this->entity = Rights::normalizeEntity($entity) ?? Rights::moneyEntity() ?? Rights::DEFAULT_ENTITY;
    }

    public function entity(): string
    {
        return $this->entity;
    }

    /** "fin_" for the company (as it always was), "fin_da:" for the association. */
    private function settingPrefix(): string
    {
        return $this->entity === Rights::DEFAULT_ENTITY ? 'fin_' : 'fin_' . $this->entity . ':';
    }

    private static function ensureSchema(PDO $db): void
    {
        // A cost is either recurring - every interval_months from start_month,
        // until end_month if there is one, on `day` of the month - or once,
        // in start_month.
        $db->exec("
            CREATE TABLE IF NOT EXISTS fin_costs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name VARCHAR(255) NOT NULL,
                category VARCHAR(64),
                amount DECIMAL(12,2) NOT NULL,
                kind VARCHAR(16) NOT NULL DEFAULT 'recurring',
                interval_months INTEGER NOT NULL DEFAULT 1,
                start_month CHAR(7) NOT NULL,
                end_month CHAR(7),
                day INTEGER NOT NULL DEFAULT 1,
                created_by INTEGER,
                created_by_name VARCHAR(255),
                updated_by INTEGER,
                updated_by_name VARCHAR(255),
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        ");

        // Every balance entered is kept; the newest by date is the anchor.
        $db->exec("
            CREATE TABLE IF NOT EXISTS fin_balances (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                amount DECIMAL(14,2) NOT NULL,
                as_of DATE NOT NULL,
                note VARCHAR(255),
                created_by INTEGER,
                created_by_name VARCHAR(255),
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        ");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_fin_balances_as_of ON fin_balances(as_of)");

        // A loan we took: from whom (lender), how much, from which day, until
        // which day it is repaid (if agreed) and at what yearly interest rate
        // in percent. The interest itself is worked out day by day in
        // assets/js/cashflow.js (debtInterest), never stored.
        $db->exec("
            CREATE TABLE IF NOT EXISTS fin_debts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name VARCHAR(255) NOT NULL,
                lender VARCHAR(255),
                amount DECIMAL(14,2) NOT NULL,
                start_date DATE NOT NULL,
                end_date DATE,
                rate DECIMAL(7,4) NOT NULL DEFAULT 0,
                note TEXT,
                created_by INTEGER,
                created_by_name VARCHAR(255),
                updated_by INTEGER,
                updated_by_name VARCHAR(255),
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        ");

        // Whose money each cost, balance and debt is.
        Database::ensureMoneyEntity($db);
    }

    /** Everything the tab needs in one answer. */
    public function overview(): array
    {
        $costs = $this->db->query("
            SELECT id, name, category, amount, kind, interval_months, start_month, end_month, day,
                   updated_by_name, updated_at
            FROM fin_costs WHERE entity = '{$this->entity}' ORDER BY kind DESC, start_month, name COLLATE NOCASE
        ")->fetchAll(PDO::FETCH_ASSOC);

        $balances = $this->db->query("
            SELECT id, amount, as_of, note, created_by_name, created_at
            FROM fin_balances WHERE entity = '{$this->entity}' ORDER BY as_of DESC, id DESC LIMIT 12
        ")->fetchAll(PDO::FETCH_ASSOC);

        $debts = $this->db->query("
            SELECT id, name, lender, amount, start_date, end_date, rate, note, updated_by_name, updated_at
            FROM fin_debts WHERE entity = '{$this->entity}' ORDER BY start_date, name COLLATE NOCASE
        ")->fetchAll(PDO::FETCH_ASSOC);

        return [
            // Whose money this is.
            'entity' => $this->entity,
            'costs' => array_map([self::class, 'presentCost'], $costs),
            'debts' => array_map(function ($d) {
                $d['id'] = (int) $d['id'];
                $d['amount'] = (float) $d['amount'];
                $d['rate'] = (float) $d['rate'];
                return $d;
            }, $debts),
            'balances' => array_map(fn($b) => ['id' => (int) $b['id'], 'amount' => (float) $b['amount']] + $b, $balances),
            'settings' => $this->settings(),
            // Our invoices linked by hand to a project or company, and those
            // from before Bookkeeping (InvoiceArchive): for the invoice list
            // and the company figures only.
            'invoice_links' => InvoiceArchive::links($this->db),
            'invoice_archive' => InvoiceArchive::all($this->db, $this->entity),
        ];
    }

    private static function presentCost(array $c): array
    {
        $c['id'] = (int) $c['id'];
        $c['amount'] = (float) $c['amount'];
        $c['interval_months'] = (int) $c['interval_months'];
        $c['day'] = (int) $c['day'];
        return $c;
    }

    /**
     * Cleans a cost as it comes in. Returns the clean row, or an error
     * message; nothing is guessed.
     *
     * @return array|string
     */
    public static function normalizeCost(array $in)
    {
        $name = trim((string) ($in['name'] ?? ''));
        if ($name === '' || mb_strlen($name) > 255) {
            return 'A cost needs a name';
        }
        $category = trim((string) ($in['category'] ?? ''));
        if (mb_strlen($category) > 64) {
            return 'The category is too long';
        }

        $amount = $in['amount'] ?? null;
        if (!is_numeric($amount) || (float) $amount <= 0 || (float) $amount > 1e10) {
            return 'A cost needs an amount above 0';
        }

        $kind = in_array($in['kind'] ?? '', self::KINDS, true) ? $in['kind'] : null;
        if ($kind === null) {
            return 'A cost is either recurring or once';
        }

        $month = '/^\d{4}-(0[1-9]|1[0-2])$/';
        $start = (string) ($in['start_month'] ?? '');
        if (!preg_match($month, $start)) {
            return $kind === 'once' ? 'A planned cost needs a month' : 'A recurring cost needs a first month';
        }
        $end = $in['end_month'] ?? null;
        $end = ($end === null || $end === '') ? null : (string) $end;
        if ($end !== null && (!preg_match($month, $end) || $end < $start)) {
            return 'The last month must be on or after the first';
        }

        $interval = (int) ($in['interval_months'] ?? 1);
        if (!in_array($interval, self::INTERVALS, true)) {
            return 'Repeat every 1, 3, 6 or 12 months';
        }

        $day = (int) ($in['day'] ?? 1);
        if ($day < 1 || $day > 31) {
            return 'The day must be between 1 and 31';
        }

        return [
            'name' => $name,
            'category' => $category === '' ? null : $category,
            'amount' => round((float) $amount, 2),
            'kind' => $kind,
            'interval_months' => $kind === 'once' ? 1 : $interval,
            'start_month' => $start,
            'end_month' => $kind === 'once' ? null : $end,
            'day' => $day,
        ];
    }

    /** Creates (no id) or updates a cost; returns its id. */
    public function saveCost(?int $id, array $cost): int
    {
        $actor = Auth::actor();
        $params = $cost + ['actor_id' => $actor['id'], 'actor_name' => $actor['name']];

        if ($id === null) {
            $params += ['actor_id2' => $actor['id'], 'actor_name2' => $actor['name']];
            $count = (int) $this->db->query("SELECT COUNT(*) FROM fin_costs WHERE entity = '{$this->entity}'")->fetchColumn();
            if ($count >= self::MAX_COSTS) {
                throw new InvalidArgumentException('There are already ' . self::MAX_COSTS . ' costs');
            }
            $this->db->prepare("
                INSERT INTO fin_costs (name, category, amount, kind, interval_months, start_month, end_month, day,
                                       created_by, created_by_name, updated_by, updated_by_name, entity)
                VALUES (:name, :category, :amount, :kind, :interval_months, :start_month, :end_month, :day,
                        :actor_id, :actor_name, :actor_id2, :actor_name2, '{$this->entity}')
            ")->execute($params);
            return (int) $this->db->lastInsertId();
        }

        $stmt = $this->db->prepare("
            UPDATE fin_costs
            SET name = :name, category = :category, amount = :amount, kind = :kind,
                interval_months = :interval_months, start_month = :start_month, end_month = :end_month, day = :day,
                updated_by = :actor_id, updated_by_name = :actor_name, updated_at = CURRENT_TIMESTAMP
            WHERE id = :id AND entity = '{$this->entity}'
        ");
        $stmt->execute($params + ['id' => $id]);
        if ($stmt->rowCount() === 0) {
            throw new InvalidArgumentException('This cost no longer exists');
        }
        return $id;
    }

    /**
     * Cleans a debt as it comes in: name, lender, amount above 0, an exact
     * start date, an optional repayment date on or after it, and the
     * interest rate per year in percent (0 to 100). Returns the clean row or
     * an error message.
     *
     * @return array|string
     */
    public static function normalizeDebt(array $in)
    {
        $name = trim((string) ($in['name'] ?? ''));
        if ($name === '' || mb_strlen($name) > 255) {
            return 'A debt needs a name, e.g. "Bank loan"';
        }
        $lender = trim((string) ($in['lender'] ?? ''));
        if (mb_strlen($lender) > 255) {
            return 'The lender is too long';
        }

        $amount = $in['amount'] ?? null;
        if (!is_numeric($amount) || (float) $amount <= 0 || (float) $amount > 1e12) {
            return 'A debt needs an amount above 0';
        }

        $isDate = function ($value): bool {
            $date = DateTime::createFromFormat('!Y-m-d', (string) $value);
            return $date && $date->format('Y-m-d') === (string) $value;
        };
        $start = (string) ($in['start_date'] ?? '');
        if (!$isDate($start)) {
            return 'A debt needs the exact day it started (YYYY-MM-DD)';
        }
        $end = $in['end_date'] ?? null;
        $end = ($end === null || $end === '') ? null : (string) $end;
        if ($end !== null && (!$isDate($end) || $end < $start)) {
            return 'The repayment date must be on or after the start';
        }

        $rate = $in['rate'] ?? 0;
        if ($rate === null || $rate === '') {
            $rate = 0;
        }
        if (!is_numeric($rate) || (float) $rate < 0 || (float) $rate > 100) {
            return 'The interest rate must be between 0 and 100 % per year';
        }

        $note = trim((string) ($in['note'] ?? ''));
        if (mb_strlen($note) > 2000) {
            return 'The note is too long';
        }

        return [
            'name' => $name,
            'lender' => $lender === '' ? null : $lender,
            'amount' => round((float) $amount, 2),
            'start_date' => $start,
            'end_date' => $end,
            'rate' => round((float) $rate, 4),
            'note' => $note === '' ? null : $note,
        ];
    }

    /** Creates (no id) or updates a debt; returns its id. */
    public function saveDebt(?int $id, array $debt): int
    {
        $actor = Auth::actor();
        $params = $debt + ['actor_id' => $actor['id'], 'actor_name' => $actor['name']];

        if ($id === null) {
            $params += ['actor_id2' => $actor['id'], 'actor_name2' => $actor['name']];
            $count = (int) $this->db->query("SELECT COUNT(*) FROM fin_debts WHERE entity = '{$this->entity}'")->fetchColumn();
            if ($count >= self::MAX_DEBTS) {
                throw new InvalidArgumentException('There are already ' . self::MAX_DEBTS . ' debts');
            }
            $this->db->prepare("
                INSERT INTO fin_debts (name, lender, amount, start_date, end_date, rate, note,
                                       created_by, created_by_name, updated_by, updated_by_name, entity)
                VALUES (:name, :lender, :amount, :start_date, :end_date, :rate, :note,
                        :actor_id, :actor_name, :actor_id2, :actor_name2, '{$this->entity}')
            ")->execute($params);
            return (int) $this->db->lastInsertId();
        }

        $stmt = $this->db->prepare("
            UPDATE fin_debts
            SET name = :name, lender = :lender, amount = :amount, start_date = :start_date, end_date = :end_date,
                rate = :rate, note = :note,
                updated_by = :actor_id, updated_by_name = :actor_name, updated_at = CURRENT_TIMESTAMP
            WHERE id = :id AND entity = '{$this->entity}'
        ");
        $stmt->execute($params + ['id' => $id]);
        if ($stmt->rowCount() === 0) {
            throw new InvalidArgumentException('This debt no longer exists');
        }
        return $id;
    }

    public function deleteDebt(int $id): void
    {
        $this->db->prepare("DELETE FROM fin_debts WHERE id = :id AND entity = '{$this->entity}'")->execute(['id' => $id]);
    }

    public function deleteCost(int $id): void
    {
        $this->db->prepare("DELETE FROM fin_costs WHERE id = :id AND entity = '{$this->entity}'")->execute(['id' => $id]);
    }

    public function addBalance(float $amount, string $asOf, ?string $note): int
    {
        $actor = Auth::actor();
        $this->db->prepare("
            INSERT INTO fin_balances (amount, as_of, note, created_by, created_by_name, entity)
            VALUES (:amount, :as_of, :note, :actor_id, :actor_name, '{$this->entity}')
        ")->execute([
            'amount' => round($amount, 2),
            'as_of' => $asOf,
            'note' => $note,
            'actor_id' => $actor['id'],
            'actor_name' => $actor['name'],
        ]);
        return (int) $this->db->lastInsertId();
    }

    public function deleteBalance(int $id): void
    {
        $this->db->prepare("DELETE FROM fin_balances WHERE id = :id AND entity = '{$this->entity}'")->execute(['id' => $id]);
    }

    public function settings(): array
    {
        $out = self::SETTINGS;
        $prefix = $this->settingPrefix();
        $stmt = $this->db->prepare("SELECT key, value FROM app_settings WHERE substr(key, 1, :len) = :prefix");
        $stmt->execute(['len' => strlen($prefix), 'prefix' => $prefix]);
        foreach ($stmt->fetchAll(PDO::FETCH_KEY_PAIR) as $key => $value) {
            $name = substr($key, strlen($prefix));
            if (!array_key_exists($name, $out) || $value === null) {
                continue;
            }
            $default = self::SETTINGS[$name];
            $out[$name] = is_bool($default) ? $value === '1' : (is_float($default) ? (float) $value : (string) $value);
        }
        $dismissed = json_decode($out['dismissed_recurring'], true);
        $out['dismissed_recurring'] = is_array($dismissed) ? array_values(array_filter($dismissed, 'is_string')) : [];
        // Not stored: whether this organisation settles VAT at all (Rights::hasVat).
        // Without it the cashflow has no VAT quarters and Financials no VAT tile.
        $out['vat'] = Rights::hasVat($this->entity);
        $out['vat_links'] = (object) self::cleanVatLinks(json_decode($out['vat_links'], true));
        $out['invoice_reminders'] = (object) self::cleanReminders(json_decode($out['invoice_reminders'], true));
        // Without a first quarter the tracked ones would move on with each
        // new quarter, and one not paid yet would drop out (on 1 January, Q3
        // of the year before): the first look pins the one before today's.
        if (!self::isQuarter($out['vat_from'])) {
            $out['vat_from'] = self::quarterBeforeToday();
            $this->db->prepare("
                INSERT INTO app_settings (key, value, updated_at) VALUES (:key, :value, CURRENT_TIMESTAMP)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
            ")->execute(['key' => $prefix . 'vat_from', 'value' => $out['vat_from']]);
        }
        return $out;
    }

    /** "2026-Q3" on a day in Q4 2026, in the CRM's time zone. */
    private static function quarterBeforeToday(): string
    {
        $zone = defined('CALENDAR_TIMEZONE') ? CALENDAR_TIMEZONE : 'Europe/Vienna';
        $today = new DateTimeImmutable('now', new DateTimeZone($zone));
        $index = (int) $today->format('Y') * 4 + intdiv((int) $today->format('n') - 1, 3) - 1;
        return intdiv($index, 4) . '-Q' . ($index % 4 + 1);
    }

    private static function isQuarter($value): bool
    {
        return is_string($value) && preg_match('/^\d{4}-Q[1-4]$/', $value) === 1;
    }

    /** {"2026-Q3": {"rows": [ids], "settled": bool}}, junk dropped, empty quarters left out. */
    private static function cleanVatLinks($raw): array
    {
        $out = [];
        if (!is_array($raw)) {
            return $out;
        }
        foreach ($raw as $quarter => $link) {
            if (!self::isQuarter((string) $quarter) || !is_array($link)) {
                continue;
            }
            $rows = array_values(array_unique(array_filter(array_map('intval', (array) ($link['rows'] ?? [])), fn($id) => $id > 0)));
            $settled = !empty($link['settled']);
            if ($rows || $settled) {
                $out[(string) $quarter] = ['rows' => $rows, 'settled' => $settled];
            }
        }
        ksort($out);
        return $out;
    }

    /** {"0011/2026": "2026-10-02"}: an invoice number with the day its reminder went out. */
    private static function cleanReminders($raw): array
    {
        $out = [];
        if (!is_array($raw)) {
            return $out;
        }
        foreach ($raw as $number => $day) {
            $number = trim((string) $number);
            if ($number !== '' && mb_strlen($number) <= 80 && self::isDay($day)) {
                $out[$number] = $day;
            }
        }
        ksort($out);
        return $out;
    }

    private static function isDay($value): bool
    {
        if (!is_string($value) || !preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $value, $m)) {
            return false;
        }
        return checkdate((int) $m[2], (int) $m[3], (int) $m[1]);
    }

    /**
     * Links a bank row to the VAT quarter it pays (or brings back), and
     * marks the row as needing no invoice - a payment to the tax office has
     * none. A row pays one quarter only.
     */
    private function linkVatRow(array $links, string $quarter, int $rowId): array|string
    {
        try {
            $stmt = $this->db->prepare("SELECT id FROM bookkeeping_rows WHERE id = :id AND entity = '{$this->entity}'");
            $stmt->execute(['id' => $rowId]);
            if (!$stmt->fetchColumn()) {
                return 'That bank entry no longer exists';
            }
            $this->db->prepare("UPDATE bookkeeping_rows SET no_pdf_needed = 1 WHERE id = :id")->execute(['id' => $rowId]);
        } catch (PDOException $e) {
            return 'Bookkeeping is not set up yet';
        }
        foreach ($links as $q => $link) {
            $links[$q]['rows'] = array_values(array_filter($link['rows'], fn($id) => $id !== $rowId));
        }
        $links[$quarter] = $links[$quarter] ?? ['rows' => [], 'settled' => false];
        $links[$quarter]['rows'][] = $rowId;
        return $links;
    }

    /**
     * Saves the settings that are sent; returns an error message or null.
     */
    public function saveSettings(array $in): ?string
    {
        $clean = [];
        if (array_key_exists('buffer', $in)) {
            if (!is_numeric($in['buffer']) || (float) $in['buffer'] < 0 || (float) $in['buffer'] > 1e10) {
                return 'The cash buffer must be 0 or more';
            }
            $clean['buffer'] = (string) round((float) $in['buffer'], 2);
        }
        if (array_key_exists('dismiss_recurring', $in)) {
            $key = trim((string) $in['dismiss_recurring']);
            if ($key === '' || mb_strlen($key) > 120) {
                return 'Unknown suggestion';
            }
            $list = $this->settings()['dismissed_recurring'];
            if (!in_array($key, $list, true)) {
                $list[] = $key;
            }
            $clean['dismissed_recurring'] = json_encode(array_slice($list, -500));
        }
        if (array_key_exists('vat_from', $in)) {
            $from = (string) $in['vat_from'];
            if (!self::isQuarter($from)) {
                return 'Unknown quarter';
            }
            $clean['vat_from'] = $from;
        }
        // One change to the VAT links per request:
        //   vat_link: {quarter, row_id}  a bank row pays the quarter
        //   vat_unlink: {quarter, row_id}  that row does not (row_id null: nor "settled")
        //   vat_settle: {quarter}  settled without a bank row
        foreach (['vat_link', 'vat_unlink', 'vat_settle'] as $op) {
            if (!array_key_exists($op, $in)) {
                continue;
            }
            $arg = is_array($in[$op]) ? $in[$op] : [];
            $quarter = (string) ($arg['quarter'] ?? '');
            if (!self::isQuarter($quarter)) {
                return 'Unknown quarter';
            }
            $links = self::cleanVatLinks(json_decode(json_encode($this->settings()['vat_links']), true));
            $rowId = isset($arg['row_id']) && $arg['row_id'] !== null ? (int) $arg['row_id'] : null;
            if ($op === 'vat_link') {
                if (!$rowId || $rowId < 1) {
                    return 'Pick a bank entry';
                }
                $links = $this->linkVatRow($links, $quarter, $rowId);
                if (is_string($links)) {
                    return $links;
                }
            } elseif ($op === 'vat_unlink') {
                if (isset($links[$quarter])) {
                    if ($rowId) {
                        $links[$quarter]['rows'] = array_values(array_filter($links[$quarter]['rows'], fn($id) => $id !== $rowId));
                    } else {
                        $links[$quarter]['settled'] = false;
                    }
                }
            } else {
                $links[$quarter] = $links[$quarter] ?? ['rows' => [], 'settled' => false];
                $links[$quarter]['settled'] = true;
            }
            $clean['vat_links'] = json_encode((object) self::cleanVatLinks($links));
            break;
        }

        // invoice_reminder: {number, day}  a reminder went out that day (day null: take it back)
        if (array_key_exists('invoice_reminder', $in)) {
            $arg = is_array($in['invoice_reminder']) ? $in['invoice_reminder'] : [];
            $number = trim((string) ($arg['number'] ?? ''));
            if ($number === '' || mb_strlen($number) > 80) {
                return 'Unknown invoice';
            }
            $day = $arg['day'] ?? null;
            if ($day !== null && !self::isDay($day)) {
                return 'The date must be YYYY-MM-DD';
            }
            $reminders = self::cleanReminders(json_decode(json_encode($this->settings()['invoice_reminders']), true));
            if ($day === null) {
                unset($reminders[$number]);
            } else {
                $reminders[$number] = $day;
            }
            $clean['invoice_reminders'] = json_encode((object) $reminders);
        }

        $stmt = $this->db->prepare("
            INSERT INTO app_settings (key, value, updated_at)
            VALUES (:key, :value, CURRENT_TIMESTAMP)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
        ");
        foreach ($clean as $key => $value) {
            $stmt->execute(['key' => $this->settingPrefix() . $key, 'value' => $value]);
        }
        return null;
    }
}
