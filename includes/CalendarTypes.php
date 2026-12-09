<?php
/**
 * What kind of appointment it is - online, external, at the office
 *
 * Kept in the CRM only (calendar_event_types), keyed by the appointment's
 * UID: a phone changing the appointment cannot lose it, and all copies of a
 * shared meeting share it. External appointments take travel time: they
 * show a buffer before and after in the grid, and "Find a free slot" keeps
 * it clear (working hours "external_buffer").
 */

// ---------------------------------------------------------------------------
// Direct web access guard
// ---------------------------------------------------------------------------
if (!defined('APP_ROOT')) {
    http_response_code(404);
    exit;
}

final class CalendarTypes
{
    public const TYPES = ['online', 'external', 'office'];

    public const LABELS = ['online' => 'Online', 'external' => 'External', 'office' => 'Office'];

    /** @var array<string, string>|null uid => type, read once per request */
    private static ?array $map = null;

    public static function of(string $uid): ?string
    {
        return self::all()[$uid] ?? null;
    }

    /** @return array<string, string> uid => type */
    public static function all(): array
    {
        if (self::$map === null) {
            self::$map = [];
            foreach (Database::getInstance()->query("SELECT uid, type FROM calendar_event_types")->fetchAll() as $row) {
                self::$map[(string) $row['uid']] = (string) $row['type'];
            }
        }
        return self::$map;
    }

    /** Null or '' takes the type away. */
    public static function set(string $uid, ?string $type, ?int $userId): void
    {
        $type = self::valid($type);
        $db = Database::getInstance();
        if ($type === null) {
            $db->prepare("DELETE FROM calendar_event_types WHERE uid = :uid")->execute(['uid' => $uid]);
        } else {
            $db->prepare("
                INSERT INTO calendar_event_types (uid, type, updated_by, updated_at) VALUES (:uid, :type, :user, CURRENT_TIMESTAMP)
                ON CONFLICT(uid) DO UPDATE SET type = excluded.type, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP
            ")->execute(['uid' => $uid, 'type' => $type, 'user' => $userId]);
        }
        self::$map = null;
    }

    public static function remove(string $uid): void
    {
        self::set($uid, null, null);
    }

    /** A type as sent by the sheet: one of TYPES, or null for none. */
    public static function valid($type): ?string
    {
        if ($type === null || $type === '') {
            return null;
        }
        $type = strtolower(trim((string) $type));
        if (!in_array($type, self::TYPES, true)) {
            throw new InvalidArgumentException('The type is online, external or office.');
        }
        return $type;
    }

    /** Minutes kept clear before and after an appointment of this type. */
    public static function buffer(?string $type, array $workingHours): int
    {
        return $type === 'external' ? (int) ($workingHours['external_buffer'] ?? 0) : 0;
    }
}

/**
 * An appointment's own buffer before and after it, in minutes.
 *
 * Kept in the CRM only (calendar_event_buffers), keyed by UID like its type.
 * A side without a value of its own takes the working hours': "buffer",
 * around external appointments the longer of it and "external_buffer". A
 * value set here stays as it is when the working hours change.
 */
final class CalendarBuffers
{
    /** The choices the sheet offers, in minutes. */
    public const CHOICES = [0, 5, 10, 15, 20, 30, 45, 60, 90, 120];

    /** @var array<string, array{before: ?int, after: ?int}>|null */
    private static ?array $map = null;

    /** @return array<string, array{before: ?int, after: ?int}> uid => own minutes, null where none */
    public static function all(): array
    {
        if (self::$map === null) {
            self::$map = [];
            foreach (Database::getInstance()->query("SELECT uid, before_min, after_min FROM calendar_event_buffers")->fetchAll() as $row) {
                self::$map[(string) $row['uid']] = [
                    'before' => $row['before_min'] === null ? null : (int) $row['before_min'],
                    'after'  => $row['after_min'] === null ? null : (int) $row['after_min'],
                ];
            }
        }
        return self::$map;
    }

    /** @return array{before: ?int, after: ?int} */
    public static function of(string $uid): array
    {
        return self::all()[$uid] ?? ['before' => null, 'after' => null];
    }

    /** Both null: the working hours' buffer again. */
    public static function set(string $uid, ?int $before, ?int $after, ?int $userId): void
    {
        $db = Database::getInstance();
        if ($before === null && $after === null) {
            $db->prepare("DELETE FROM calendar_event_buffers WHERE uid = :uid")->execute(['uid' => $uid]);
        } else {
            $db->prepare("
                INSERT INTO calendar_event_buffers (uid, before_min, after_min, updated_by, updated_at) VALUES (:uid, :b, :a, :user, CURRENT_TIMESTAMP)
                ON CONFLICT(uid) DO UPDATE SET before_min = excluded.before_min, after_min = excluded.after_min,
                    updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP
            ")->execute(['uid' => $uid, 'b' => $before, 'a' => $after, 'user' => $userId]);
        }
        self::$map = null;
    }

    public static function remove(string $uid): void
    {
        self::set($uid, null, null, null);
    }

    /** A side as sent by the sheet: null or '' for the working hours', else one of CHOICES. */
    public static function valid($minutes): ?int
    {
        if ($minutes === null || $minutes === '') {
            return null;
        }
        if (!is_numeric($minutes) || !in_array((int) $minutes, self::CHOICES, true)) {
            throw new InvalidArgumentException('A buffer is one of ' . implode(', ', self::CHOICES) . ' minutes.');
        }
        return (int) $minutes;
    }

    /** The working hours' buffer for an appointment of this type, in minutes. */
    public static function standard(?string $type, array $workingHours): int
    {
        $buffer = max(0, (int) ($workingHours['buffer'] ?? 0));
        return $type === 'external' ? max($buffer, (int) ($workingHours['external_buffer'] ?? 0)) : $buffer;
    }

    /**
     * Minutes before and after, and whether the grid shows them: an own
     * buffer always, the working hours' only around external appointments
     * (travel) - the plain buffer around every appointment would only crowd it.
     *
     * @return array{before: int, after: int, own: bool, shown: bool}
     */
    public static function around(string $uid, ?string $type, array $workingHours): array
    {
        $own = self::all()[$uid] ?? null;
        $standard = self::standard($type, $workingHours);
        $isOwn = $own !== null && ($own['before'] !== null || $own['after'] !== null);
        return [
            'before' => $own !== null && $own['before'] !== null ? $own['before'] : $standard,
            'after'  => $own !== null && $own['after'] !== null ? $own['after'] : $standard,
            'own'    => $isOwn,
            'shown'  => $isOwn || $type === 'external',
        ];
    }
}
