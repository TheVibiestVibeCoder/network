<?php
/**
 * Guests from outside the team (phase 4 of docs/kalender-spec.md)
 *
 * Decided in phase 0 (docs/kalender-phase0.md, Livio 11.11.2026):
 *
 *   - Guests live in the CRM only (external_invitations), never as
 *     ATTENDEE on the calendar server - else every change made on an iPhone
 *     would make the server send its own unusable invitation (T4). So that
 *     the organizer sees them on the phone too, the appointment's notes end
 *     with a short list of them and their answers (GUEST_NOTE).
 *   - The CRM sends the invitations itself, as iMIP (RFC 6047): one mail
 *     per guest, From = the organizer, sent through the shared calendar
 *     account (MailTransport). Changes go out as a new REQUEST with a higher
 *     SEQUENCE, a guest taken off or a cancelled appointment as CANCEL.
 *   - Answers come back to a plus address: the invitation names the
 *     organizer as "Name <kalender+TOKEN@…>", one token per guest. The cron
 *     job (cli/calendar-sync.php) reads the shared mailbox, finds the REPLY,
 *     and the token says whose answer it is - nobody can answer for another.
 *
 *   - The mail also carries its own buttons (Zusagen, Vielleicht, Absagen),
 *     for mail programs that show none: each opens a ready-made mail to
 *     the guest's plus address ("Zusage: <title>"), read the same way. Mail
 *     links on purpose, not a web page: nothing new of the CRM is reachable
 *     from outside (Livio, 10.12.2026).
 *
 * Nothing is sent without being asked for: the sheet asks after saving
 * ("Send the invitation to …?"), Livio's choice of 09.12.2026.
 *
 * Mail content is German (the UI stays English).
 */

// ---------------------------------------------------------------------------
// Direct web access guard
// ---------------------------------------------------------------------------
if (!defined('APP_ROOT')) {
    http_response_code(404);
    exit;
}

// sabre/vobject, loaded here: the other calendar classes load it on first use,
// and a request that starts with a preview or a send has not used them yet.
require_once APP_ROOT . '/vendor/autoload.php';
require_once APP_ROOT . '/includes/MailTransport.php';
require_once APP_ROOT . '/includes/CalendarIcs.php';
require_once APP_ROOT . '/includes/CalendarIcsWriter.php';

use Sabre\VObject;
use Sabre\VObject\Component\VCalendar;

final class CalendarInvitations
{
    public const ANSWERS = ['NEEDS-ACTION', 'ACCEPTED', 'TENTATIVE', 'DECLINED'];

    /** The most guests one appointment takes. */
    public const MAX_GUESTS = 30;

    /** The line that starts the guest list at the end of an appointment's notes. */
    public const GUEST_NOTE = '— Externe Gäste (CRM) —';

    private const ANSWER_WORDS = [
        'NEEDS-ACTION' => 'eingeladen',
        'ACCEPTED'     => 'zugesagt',
        'TENTATIVE'    => 'vielleicht',
        'DECLINED'     => 'abgesagt',
    ];

    private const WEEKDAYS = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
    private const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

    private static ?MailSender $sender = null;

    /** Tests send into their own MailSender. */
    public static function useSender(?MailSender $sender): void
    {
        self::$sender = $sender;
    }

    private static function sender(): MailSender
    {
        return self::$sender ?? new SmtpMailSender();
    }

    // =========================================================================
    // The guest list
    // =========================================================================

    /** @return list<array> the rows of an appointment, taken-off ones included, in the order added */
    private static function rows(string $uid): array
    {
        $stmt = Database::getInstance()->prepare("SELECT * FROM external_invitations WHERE uid = :uid ORDER BY id");
        $stmt->execute(['uid' => $uid]);
        return $stmt->fetchAll();
    }

    /** The guests still in the appointment. */
    public static function guests(string $uid): array
    {
        return array_values(array_filter(self::rows($uid), static function (array $row): bool {
            return (int) $row['removed'] === 0;
        }));
    }

    public static function hasAny(string $uid): bool
    {
        return (bool) self::rows($uid);
    }

    /**
     * The guests as the sheet shows them: address, name, answer, and where
     * the mail stands - 'unsent' (never sent), 'outdated' (the appointment
     * changed since), 'sent'. With the ICS, outdated can be told.
     *
     * @return array{guests: list<array>, pending: list<array{email: string, name: ?string, kind: string}>}
     */
    public static function forSheet(string $uid, ?string $ics): array
    {
        $hash = $ics !== null ? self::contentHash($ics) : null;
        $guests = [];
        $pending = [];
        foreach (self::rows($uid) as $row) {
            $sent = $row['sent_hash'] !== null;
            if ((int) $row['removed'] === 1) {
                if ($sent && (int) $row['cancel_sent'] === 0) {
                    $pending[] = ['email' => $row['email'], 'name' => $row['name'], 'kind' => 'cancel'];
                }
                continue;
            }
            $mail = !$sent ? 'unsent' : ($hash !== null && $row['sent_hash'] !== $hash ? 'outdated' : 'sent');
            $guests[] = [
                'email'   => $row['email'],
                'name'    => $row['name'],
                'answer'  => $row['partstat'],
                'mail'    => $mail,
                'sent_at' => $row['sent_at'],
                'comment' => $row['comment'],
            ];
            if ($mail !== 'sent') {
                $pending[] = ['email' => $row['email'], 'name' => $row['name'], 'kind' => $mail === 'unsent' ? 'invite' : 'update'];
            }
        }
        return ['guests' => $guests, 'pending' => $pending];
    }

    /**
     * The guest list as sent - [{email, name}] or addresses - checked:
     * address => name (or null). Throws on an address that is none.
     *
     * @return array<string, ?string>
     */
    public static function clean(array $list): array
    {
        $wanted = [];
        foreach ($list as $entry) {
            if (is_string($entry)) {
                $entry = ['email' => $entry];
            }
            if (!is_array($entry)) {
                continue;
            }
            $email = strtolower(trim((string) ($entry['email'] ?? '')));
            if ($email === '') {
                continue;
            }
            if (!filter_var($email, FILTER_VALIDATE_EMAIL) || mb_strlen($email) > 254) {
                throw new InvalidArgumentException($email . ' is not an email address.');
            }
            $name = trim((string) ($entry['name'] ?? ''));
            $wanted[$email] = mb_substr($name, 0, 120) ?: null;
        }
        if (count($wanted) > self::MAX_GUESTS) {
            throw new InvalidArgumentException('An appointment can have at most ' . self::MAX_GUESTS . ' guests.');
        }
        return $wanted;
    }

    /**
     * Who is invited from outside, as the sheet sends it: [{email, name}].
     * New ones are added (nothing is sent yet); one taken off who never got
     * mail just goes, one who did waits for a CANCEL.
     */
    public static function setGuests(string $uid, array $list, ?int $userId): void
    {
        $wanted = self::clean($list);

        $db = Database::getInstance();
        $existing = [];
        foreach (self::rows($uid) as $row) {
            $existing[$row['email']] = $row;
        }
        foreach ($wanted as $email => $name) {
            $row = $existing[$email] ?? null;
            if ($row === null) {
                $db->prepare("
                    INSERT INTO external_invitations (uid, email, name, partstat, token, created_by, created_at, updated_at)
                    VALUES (:uid, :email, :name, 'NEEDS-ACTION', :token, :user, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                ")->execute(['uid' => $uid, 'email' => $email, 'name' => $name, 'token' => bin2hex(random_bytes(12)), 'user' => $userId]);
            } elseif ((int) $row['removed'] === 1 || ($name !== null && $name !== $row['name'])) {
                // Back in (a CANCEL not sent yet is not needed any more), or a name given.
                $db->prepare("UPDATE external_invitations SET removed = 0, cancel_sent = 0, name = COALESCE(:name, name), updated_at = CURRENT_TIMESTAMP WHERE id = :id")
                    ->execute(['name' => $name, 'id' => $row['id']]);
            }
        }
        foreach ($existing as $email => $row) {
            if (isset($wanted[$email]) || (int) $row['removed'] === 1) {
                continue;
            }
            if ($row['sent_hash'] === null) {
                $db->prepare("DELETE FROM external_invitations WHERE id = :id")->execute(['id' => $row['id']]);
            } else {
                $db->prepare("UPDATE external_invitations SET removed = 1, cancel_sent = 0, updated_at = CURRENT_TIMESTAMP WHERE id = :id")
                    ->execute(['id' => $row['id']]);
            }
        }
    }

    public static function removeForEvent(string $uid): void
    {
        $db = Database::getInstance();
        $db->prepare("DELETE FROM external_invitations WHERE uid = :uid")->execute(['uid' => $uid]);
        $db->prepare("DELETE FROM external_invitation_events WHERE uid = :uid")->execute(['uid' => $uid]);
    }

    // =========================================================================
    // Sending
    // =========================================================================

    /**
     * Everything that is due: the invitation to new guests, the changed
     * appointment to those who have an older one, a CANCEL to those taken
     * off. $organizer: {email, name}.
     *
     * @return array{sent: list<string>, failed: list<array{email: string, error: string}>}
     */
    public static function sendDue(string $uid, string $ics, array $organizer, ?array $actor): array
    {
        $hash = self::contentHash($ics);
        $sequence = self::sequenceFor($uid, $hash);
        $sent = [];
        $failed = [];
        $db = Database::getInstance();
        $all = self::rows($uid);
        $guests = self::guests($uid);
        foreach ($all as $row) {
            $removed = (int) $row['removed'] === 1;
            if ($removed && ($row['sent_hash'] === null || (int) $row['cancel_sent'] === 1)) {
                continue;
            }
            if (!$removed && $row['sent_hash'] === $hash) {
                continue;
            }
            try {
                $method = $removed ? 'CANCEL' : 'REQUEST';
                $kind = $removed ? 'removed' : ($row['sent_hash'] === null ? 'invite' : 'update');
                self::deliver($ics, $method, $kind, $row, $guests, $organizer, $removed ? $sequence + 1 : $sequence);
                if ($removed) {
                    $db->prepare("UPDATE external_invitations SET cancel_sent = 1, updated_at = CURRENT_TIMESTAMP WHERE id = :id")->execute(['id' => $row['id']]);
                } else {
                    $db->prepare("
                        UPDATE external_invitations
                        SET sent_hash = :hash, sent_sequence = :seq, sent_at = CURRENT_TIMESTAMP, sent_by = :by, sent_by_name = :name,
                            partstat = CASE WHEN sent_hash IS NULL THEN 'NEEDS-ACTION' ELSE partstat END, updated_at = CURRENT_TIMESTAMP
                        WHERE id = :id
                    ")->execute(['hash' => $hash, 'seq' => $sequence, 'by' => $actor['id'] ?? null, 'name' => $actor['name'] ?? null, 'id' => $row['id']]);
                }
                $sent[] = $row['email'];
                self::log($uid, $method . ' ' . $kind, $row['email'], $actor);
            } catch (Throwable $e) {
                $failed[] = ['email' => $row['email'], 'error' => $e->getMessage()];
                error_log('Calendar invitations: sending to a guest of ' . $uid . ' failed: ' . $e->getMessage());
            }
        }
        // Those taken off have had their CANCEL: they can go.
        $db->prepare("DELETE FROM external_invitations WHERE uid = :uid AND removed = 1 AND cancel_sent = 1")->execute(['uid' => $uid]);
        return ['sent' => $sent, 'failed' => $failed];
    }

    /**
     * The appointment is cancelled: a CANCEL to every guest who had an
     * invitation, then the guest list goes.
     *
     * @return array{sent: list<string>, failed: list<array{email: string, error: string}>}
     */
    public static function cancelAll(string $uid, string $ics, array $organizer, ?array $actor): array
    {
        $hash = self::contentHash($ics);
        $sequence = self::sequenceFor($uid, $hash) + 1;
        $guests = self::guests($uid);
        $sent = [];
        $failed = [];
        foreach (self::rows($uid) as $row) {
            if ($row['sent_hash'] === null || ((int) $row['removed'] === 1 && (int) $row['cancel_sent'] === 1)) {
                continue;
            }
            try {
                self::deliver($ics, 'CANCEL', 'cancelled', $row, $guests, $organizer, $sequence);
                $sent[] = $row['email'];
                self::log($uid, 'CANCEL cancelled', $row['email'], $actor);
            } catch (Throwable $e) {
                $failed[] = ['email' => $row['email'], 'error' => $e->getMessage()];
            }
        }
        self::removeForEvent($uid);
        return ['sent' => $sent, 'failed' => $failed];
    }

    /** The mail a guest would get now, for the sheet's preview: {subject, html}. */
    public static function preview(string $uid, string $ics, array $organizer, string $email): array
    {
        $guests = self::guests($uid);
        $row = null;
        foreach (self::rows($uid) as $candidate) {
            if ($candidate['email'] === strtolower($email)) {
                $row = $candidate;
            }
        }
        if ($row === null) {
            throw new OutOfBoundsException('That guest is not in this appointment.');
        }
        $removed = (int) $row['removed'] === 1;
        $kind = $removed ? 'removed' : ($row['sent_hash'] === null ? 'invite' : 'update');
        $facts = self::facts($ics);
        return [
            'subject' => self::subject($kind, $facts),
            'html'    => self::html($kind, $facts, $guests, $organizer, $row, self::logo() !== null ? 'data:image/png;base64,' . base64_encode((string) self::logo()) : null),
        ];
    }

    /**
     * The SEQUENCE the next mail carries: the last one sent while the
     * appointment is unchanged, one more once it changed.
     */
    private static function sequenceFor(string $uid, string $hash): int
    {
        $db = Database::getInstance();
        $stmt = $db->prepare("SELECT sequence, hash FROM external_invitation_events WHERE uid = :uid");
        $stmt->execute(['uid' => $uid]);
        $row = $stmt->fetch();
        if (!$row) {
            $db->prepare("INSERT INTO external_invitation_events (uid, sequence, hash) VALUES (:uid, 0, :hash)")->execute(['uid' => $uid, 'hash' => $hash]);
            return 0;
        }
        if ($row['hash'] === $hash) {
            return (int) $row['sequence'];
        }
        $next = (int) $row['sequence'] + 1;
        $db->prepare("UPDATE external_invitation_events SET sequence = :seq, hash = :hash WHERE uid = :uid")->execute(['seq' => $next, 'hash' => $hash, 'uid' => $uid]);
        return $next;
    }

    private static function deliver(string $ics, string $method, string $kind, array $row, array $guests, array $organizer, int $sequence): void
    {
        $plus = self::plusAddress((string) $row['token']);
        $calendar = self::itip($ics, $method, $row, $guests, $organizer, $plus, $sequence);
        $facts = self::facts($ics);
        $message = self::mail($organizer, $row, self::subject($kind, $facts), self::text($kind, $facts, $guests, $organizer, $plus),
            self::html($kind, $facts, $guests, $organizer, $row, self::logo() !== null ? 'cid:' . self::LOGO_CID : null), $calendar, $method, self::logo());
        self::sender()->send(CALENDAR_ACCOUNT, [(string) $row['email']], $message);
    }

    /** kalender+TOKEN@domain: where this guest's answer comes back to. */
    public static function plusAddress(string $token): string
    {
        $account = CALENDAR_ACCOUNT !== '' ? CALENDAR_ACCOUNT : 'kalender@disinfoconsulting.eu';
        [$local, $domain] = array_pad(explode('@', $account, 2), 2, '');
        return $local . '+' . $token . '@' . $domain;
    }

    private static function log(string $uid, string $what, string $email, ?array $actor): void
    {
        try {
            Database::getInstance()->prepare("
                INSERT INTO external_invitation_log (uid, email, action, user_id, user_name, created_at)
                VALUES (:uid, :email, :action, :user, :name, CURRENT_TIMESTAMP)
            ")->execute(['uid' => $uid, 'email' => $email, 'action' => $what, 'user' => $actor['id'] ?? null, 'name' => $actor['name'] ?? null]);
        } catch (Throwable $e) {
            // The mail is out; the log line is not worth failing over.
        }
    }

    // =========================================================================
    // The calendar part (iTIP)
    // =========================================================================

    /**
     * What the guests see of the appointment, as a fingerprint: when it
     * changes, they need the new version. Ignores the guest list in the
     * notes, alarms and the phone's own properties.
     */
    public static function contentHash(string $ics): string
    {
        $vcal = VObject\Reader::read($ics, VObject\Reader::OPTION_FORGIVING);
        $parts = [];
        foreach ($vcal->select('VEVENT') as $event) {
            $part = [];
            foreach (['RECURRENCE-ID', 'SUMMARY', 'DTSTART', 'DTEND', 'DURATION', 'RRULE', 'EXDATE', 'RDATE', 'LOCATION', 'URL', 'STATUS'] as $name) {
                foreach ($event->select($name) as $prop) {
                    $part[] = $name . '=' . $prop->getValue() . (isset($prop['TZID']) ? ';' . $prop['TZID'] : '');
                }
            }
            $part[] = 'DESCRIPTION=' . (self::stripNote(isset($event->DESCRIPTION) ? (string) $event->DESCRIPTION : null) ?? '');
            sort($part);
            $parts[] = implode("\n", $part);
        }
        sort($parts);
        return hash('sha256', implode("\n--\n", $parts));
    }

    /**
     * The calendar part of one guest's mail: the appointment as METHOD
     * REQUEST or CANCEL, with the organizer at this guest's plus address,
     * the team and the guests as participants, nothing of the phone's.
     */
    public static function itip(string $ics, string $method, array $recipient, array $guests, array $organizer, string $plus, int $sequence): string
    {
        $source = VObject\Reader::read($ics, VObject\Reader::OPTION_FORGIVING);
        $out = new VCalendar();
        $out->PRODID = '-//Disinfo Consulting//CRM Team Calendar//EN';
        $out->METHOD = $method;
        foreach ($source->select('VTIMEZONE') as $zone) {
            $out->add(clone $zone);
        }
        $now = (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('Ymd\THis\Z');
        foreach ($source->select('VEVENT') as $event) {
            // A CANCEL is for the whole appointment: its main part.
            if ($method === 'CANCEL' && isset($event->{'RECURRENCE-ID'})) {
                continue;
            }
            $copy = clone $event;
            foreach ($copy->select('VALARM') as $alarm) {
                $copy->remove($alarm);
            }
            foreach ($copy->children() as $prop) {
                if (!$prop instanceof VObject\Property) {
                    continue;
                }
                $name = strtoupper($prop->name);
                if (strpos($name, 'X-') === 0 || in_array($name, ['ATTENDEE', 'ORGANIZER', 'DTSTAMP', 'SEQUENCE', 'LAST-MODIFIED', 'CREATED', 'DESCRIPTION'], true)) {
                    $copy->remove($prop);
                }
            }
            $description = self::stripNote(isset($event->DESCRIPTION) ? (string) $event->DESCRIPTION : null);
            if ($description !== null) {
                $copy->add('DESCRIPTION', $description);
            }
            $copy->add('DTSTAMP', $now);
            $copy->add('SEQUENCE', (string) $sequence);
            $copy->add('ORGANIZER', 'mailto:' . $plus, ['CN' => (string) ($organizer['name'] ?: $organizer['email'])]);
            if ($method === 'CANCEL') {
                unset($copy->STATUS);
                $copy->add('STATUS', 'CANCELLED');
                $copy->add('ATTENDEE', 'mailto:' . $recipient['email'], self::attendeeParams($recipient, true));
            } else {
                // The team as the server has them, the organizer first.
                foreach ($event->select('ATTENDEE') as $attendee) {
                    $email = self::mailto((string) $attendee->getValue());
                    if ($email === '') {
                        continue;
                    }
                    $params = ['ROLE' => 'REQ-PARTICIPANT', 'PARTSTAT' => strtoupper((string) ($attendee['PARTSTAT'] ?? 'NEEDS-ACTION'))];
                    if (isset($attendee['CN'])) {
                        $params['CN'] = (string) $attendee['CN'];
                    }
                    $copy->add('ATTENDEE', 'mailto:' . $email, $params);
                }
                if (!count($event->select('ATTENDEE'))) {
                    $copy->add('ATTENDEE', 'mailto:' . $organizer['email'], ['CN' => (string) ($organizer['name'] ?: $organizer['email']), 'ROLE' => 'CHAIR', 'PARTSTAT' => 'ACCEPTED']);
                }
                foreach ($guests as $guest) {
                    $copy->add('ATTENDEE', 'mailto:' . $guest['email'], self::attendeeParams($guest, $guest['email'] === $recipient['email']));
                }
            }
            $out->add($copy);
        }
        return $out->serialize();
    }

    private static function attendeeParams(array $guest, bool $isRecipient): array
    {
        $params = ['ROLE' => 'REQ-PARTICIPANT', 'PARTSTAT' => $isRecipient ? 'NEEDS-ACTION' : (string) ($guest['partstat'] ?? 'NEEDS-ACTION')];
        if ($isRecipient) {
            $params['RSVP'] = 'TRUE';
            // An answer given already stays (Gmail shows it ticked).
            if (in_array($guest['partstat'] ?? null, ['ACCEPTED', 'TENTATIVE', 'DECLINED'], true)) {
                $params['PARTSTAT'] = $guest['partstat'];
            }
        }
        if (!empty($guest['name'])) {
            $params['CN'] = (string) $guest['name'];
        }
        return $params;
    }

    private static function mailto(string $value): string
    {
        return strtolower(trim((string) preg_replace('/^mailto:/i', '', $value)));
    }

    // =========================================================================
    // The mail
    // =========================================================================

    /**
     * What the mail says about the appointment.
     *
     * @return array{title: string, when: string, short: string, where: ?string, video: ?string, description: ?string, repeat: ?string, team: list<string>}
     */
    private static function facts(string $ics): array
    {
        $vcal = VObject\Reader::read($ics, VObject\Reader::OPTION_FORGIVING);
        $master = null;
        foreach ($vcal->select('VEVENT') as $event) {
            if (!isset($event->{'RECURRENCE-ID'})) {
                $master = $event;
                break;
            }
        }
        $master = $master ?? $vcal->VEVENT;
        $zone = new DateTimeZone(CALENDAR_TIMEZONE);
        $allDay = !$master->DTSTART->hasTime();
        $start = DateTimeImmutable::createFromInterface($master->DTSTART->getDateTime($zone))->setTimezone($zone);
        if (isset($master->DTEND)) {
            $end = DateTimeImmutable::createFromInterface($master->DTEND->getDateTime($zone))->setTimezone($zone);
        } elseif (isset($master->DURATION)) {
            $end = $start->add($master->DURATION->getDateInterval());
        } else {
            $end = $allDay ? $start->modify('+1 day') : $start;
        }
        if ($allDay) {
            $last = $end->modify('-1 day');
            $when = self::day($start) . ($last->format('Y-m-d') !== $start->format('Y-m-d') ? ' bis ' . self::day($last) : '') . ', ganztägig';
        } elseif ($start->format('Y-m-d') === $end->format('Y-m-d')) {
            $when = self::day($start) . ', ' . $start->format('H:i') . '–' . $end->format('H:i') . ' Uhr';
        } else {
            $when = self::day($start) . ', ' . $start->format('H:i') . ' Uhr bis ' . self::day($end) . ', ' . $end->format('H:i') . ' Uhr';
        }
        if (!$allDay && $zone->getName() !== 'Europe/Vienna') {
            $when .= ' (' . $zone->getName() . ')';
        } elseif (!$allDay) {
            $when .= ' (Wien)';
        }

        $details = CalendarIcsWriter::details($ics);
        $repeat = null;
        if ($details['series']) {
            $words = ['DAILY' => 'Jeden Tag', 'WEEKLY' => 'Jede Woche', 'MONTHLY' => 'Jeden Monat'];
            $repeat = $details['repeat'] && isset($words[$details['repeat']['freq']])
                ? $words[$details['repeat']['freq']] . ($details['repeat']['until'] ? ' bis ' . self::day(new DateTimeImmutable($details['repeat']['until'], $zone)) : '')
                : 'Wiederkehrend';
        }

        $location = isset($master->LOCATION) ? trim((string) $master->LOCATION) : '';
        $url = isset($master->URL) ? trim((string) $master->URL) : '';
        $description = self::stripNote(isset($master->DESCRIPTION) ? (string) $master->DESCRIPTION : null);
        // The team members taking part, besides the organizer.
        $organizerEmail = isset($master->ORGANIZER) ? self::mailto((string) $master->ORGANIZER->getValue()) : '';
        $team = [];
        foreach ($master->select('ATTENDEE') as $attendee) {
            $email = self::mailto((string) $attendee->getValue());
            if ($email !== '' && $email !== $organizerEmail && strtoupper((string) ($attendee['PARTSTAT'] ?? '')) !== 'DECLINED') {
                $team[] = isset($attendee['CN']) && (string) $attendee['CN'] !== '' ? (string) $attendee['CN'] : $email;
            }
        }
        $video = CalendarIcs::videoLink($location !== '' ? $location : null, $url !== '' ? $url : null, $description);
        return [
            'title'       => trim((string) ($master->SUMMARY ?? '')) ?: 'Termin',
            'when'        => $when,
            'short'       => 'am ' . $start->format('d.m.Y') . ($allDay ? '' : ' um ' . $start->format('H:i')),
            'where'       => $location !== '' && $location !== $video ? $location : null,
            'video'       => $video,
            'description' => $description,
            'repeat'      => $repeat,
            'team'        => $team,
        ];
    }

    /** "Freitag, 12. Dezember 2026" */
    private static function day(DateTimeImmutable $date): string
    {
        return self::WEEKDAYS[(int) $date->format('N') - 1] . ', ' . (int) $date->format('j') . '. ' . self::MONTHS[(int) $date->format('n') - 1] . ' ' . $date->format('Y');
    }

    /** "Einladung: Workshop am 22.12.2026 um 10:00" */
    private static function subject(string $kind, array $facts): string
    {
        $prefix = ['invite' => 'Einladung', 'update' => 'Geändert', 'removed' => 'Abgesagt', 'cancelled' => 'Abgesagt'][$kind] ?? 'Einladung';
        return $prefix . ': ' . $facts['title'] . ' ' . $facts['short'];
    }

    private static function lead(string $kind, array $organizer): string
    {
        $name = (string) ($organizer['name'] ?: $organizer['email']);
        switch ($kind) {
            case 'update':
                return $name . ' hat den Termin geändert.';
            case 'removed':
                return $name . ' hat Sie aus diesem Termin genommen.';
            case 'cancelled':
                return $name . ' hat den Termin abgesagt.';
            default:
                return $name . ' lädt Sie zu einem Termin ein.';
        }
    }

    /** Everyone taking part, the organizer first, then the team, then the guests (by address where they have no name). */
    private static function people(array $guests, array $organizer, array $team = []): array
    {
        $list = array_merge([(string) ($organizer['name'] ?: $organizer['email']) . ' (Organisation)'], $team);
        foreach ($guests as $guest) {
            $list[] = $guest['name'] ? $guest['name'] : $guest['email'];
        }
        return $list;
    }

    private static function text(string $kind, array $facts, array $guests, array $organizer, ?string $plus = null): string
    {
        $lines = [self::lead($kind, $organizer), '', $facts['title'], 'Wann: ' . $facts['when']];
        if ($facts['repeat']) {
            $lines[] = 'Wiederholung: ' . $facts['repeat'];
        }
        if ($facts['where']) {
            $lines[] = 'Wo: ' . $facts['where'];
        }
        if ($facts['video']) {
            $lines[] = 'Videocall: ' . $facts['video'];
        }
        if (!in_array($kind, ['removed', 'cancelled'], true)) {
            $lines[] = 'Teilnehmende: ' . implode(', ', self::people($guests, $organizer, $facts['team']));
            if ($facts['description']) {
                $lines[] = '';
                $lines[] = $facts['description'];
            }
            $lines[] = '';
            $lines[] = 'Zu- oder absagen können Sie direkt in Ihrem Kalender oder Mailprogramm.';
            if ($plus !== null) {
                $lines[] = 'Oder schreiben Sie eine Mail mit dem Betreff „Zusage“, „Vielleicht“ oder „Absage“ an ' . $plus . '.';
            }
        }
        $lines[] = '';
        $lines[] = '--';
        $lines[] = 'Disinfo Consulting';
        $lines[] = 'Disinfo Combat GmbH, Neustiftgasse 36, 1070 Wien';
        $lines[] = 'FN 563690 g, Handelsgericht Wien';
        $lines[] = 'disinfoconsulting.eu';
        return implode("\n", $lines);
    }

    /** The company logo at the top of the mail: this file, when it is there (PNG, about 400px wide). */
    public const LOGO_FILE = '/assets/img/mail-logo.png';
    private const LOGO_CID = 'logo@crm';

    /** The logo's bytes, or null without the file (or with one too big for a mail). */
    private static function logo(): ?string
    {
        $path = APP_ROOT . self::LOGO_FILE;
        if (!is_file($path) || filesize($path) > 300000) {
            return null;
        }
        $bytes = @file_get_contents($path);
        return is_string($bytes) && strncmp($bytes, "\x89PNG", 4) === 0 ? $bytes : null;
    }

    /**
     * The HTML part: mail-safe (tables, inline styles), in the company's
     * colours. $logoSrc: where the logo comes from - "cid:…" in a mail (it
     * travels inside it), a data: address in the preview; null for none.
     */
    private static function html(string $kind, array $facts, array $guests, array $organizer, array $recipient, ?string $logoSrc = null): string
    {
        $e = static function (?string $value): string {
            return htmlspecialchars((string) $value, ENT_QUOTES, 'UTF-8');
        };
        $cancelled = in_array($kind, ['removed', 'cancelled'], true);
        $row = static function (string $label, string $value): string {
            return '<tr><td style="padding:6px 16px 6px 0;vertical-align:top;color:#5C6A84;font-size:13px;white-space:nowrap;">' . $label . '</td>'
                . '<td style="padding:6px 0;vertical-align:top;color:#1C3258;font-size:15px;">' . $value . '</td></tr>';
        };
        $rows = $row('Wann', $e($facts['when']));
        if ($facts['repeat']) {
            $rows .= $row('Wiederholung', $e($facts['repeat']));
        }
        if ($facts['where']) {
            $rows .= $row('Wo', nl2br($e($facts['where'])));
        }
        if (!$cancelled) {
            $rows .= $row('Teilnehmende', implode('<br>', array_map($e, self::people($guests, $organizer, $facts['team']))));
        }
        $button = !$cancelled && $facts['video']
            ? '<tr><td style="padding:22px 0 4px;"><a href="' . $e($facts['video']) . '" style="display:inline-block;padding:12px 22px;background:#30599D;color:#FFFFFF;'
                . 'text-decoration:none;border-radius:8px;font-weight:600;font-size:15px;">An Videocall teilnehmen</a></td></tr>'
            : '';
        $description = !$cancelled && $facts['description']
            ? '<tr><td style="padding:20px 0 0;color:#364765;font-size:14px;line-height:1.55;">' . nl2br($e($facts['description'])) . '</td></tr>'
            : '';
        // Three buttons that open a ready-made answer by mail; beside them the
        // calendar program's own way stays.
        $answerHint = '';
        if (!$cancelled) {
            $buttons = '';
            foreach (self::ANSWER_MAILS as $answer => [$label, $background, $color, $border]) {
                $buttons .= '<td style="padding:0 8px 8px 0;"><a href="' . $e(self::answerLink((string) ($recipient['token'] ?? ''), $answer, $facts['title'])) . '" '
                    . 'style="display:inline-block;padding:10px 18px;background:' . $background . ';color:' . $color . ';border:1px solid ' . $border . ';'
                    . 'text-decoration:none;border-radius:8px;font-weight:600;font-size:14px;">' . $label . '</a></td>';
            }
            $answerHint = '<tr><td style="padding:24px 0 0;color:#1C3258;font-size:14px;font-weight:600;">Können Sie teilnehmen?</td></tr>'
                . '<tr><td style="padding:10px 0 0;"><table role="presentation" cellpadding="0" cellspacing="0"><tr>' . $buttons . '</tr></table></td></tr>'
                . '<tr><td style="padding:6px 0 0;color:#5C6A84;font-size:12px;line-height:1.5;">Ein Klick öffnet eine fertige Antwort-Mail, die Sie nur noch senden. '
                . 'Oder Sie antworten direkt in Ihrem Kalenderprogramm.</td></tr>';
        }
        // Cancelled: struck through, in the company's red.
        $title = $cancelled ? '<span style="text-decoration:line-through;color:#D76262;">' . $e($facts['title']) . '</span>' : $e($facts['title']);

        return '<!DOCTYPE html><html lang="de"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' . $e($facts['title']) . '</title></head>'
            . '<body style="margin:0;padding:0;background:#EEEEEE;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Helvetica,Arial,sans-serif;">'
            . '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EEEEEE;"><tr><td align="center" style="padding:28px 12px;">'
            . '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#FFFFFF;border-radius:14px;">'
            . ($logoSrc !== null ? '<tr><td style="padding:26px 30px 0;"><img src="' . $e($logoSrc) . '" alt="Disinfo Consulting" height="34" style="display:block;height:34px;width:auto;border:0;"></td></tr>' : '')
            . '<tr><td style="padding:' . ($logoSrc !== null ? '20px' : '28px') . ' 30px 8px;color:#364765;font-size:14px;">' . $e(self::lead($kind, $organizer)) . '</td></tr>'
            . '<tr><td style="padding:4px 30px 14px;color:#1C3258;font-size:22px;font-weight:700;line-height:1.3;">' . $title . '</td></tr>'
            . '<tr><td style="padding:0 30px 28px;"><table role="presentation" cellpadding="0" cellspacing="0" width="100%">'
            . '<tr><td><table role="presentation" cellpadding="0" cellspacing="0">' . $rows . '</table></td></tr>'
            . $button . $description . $answerHint
            . '</table></td></tr></table>'
            . '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;"><tr><td style="padding:16px 30px;color:#828C9F;font-size:12px;line-height:1.6;">'
            . 'Disinfo Consulting<br>Disinfo Combat GmbH, Neustiftgasse 36, 1070 Wien<br>FN 563690 g, Handelsgericht Wien<br>'
            . '<a href="https://disinfoconsulting.eu" style="color:#828C9F;">disinfoconsulting.eu</a></td></tr></table>'
            . '</td></tr></table></body></html>';
    }

    /** The mail's own answer buttons: label, background, text, border. The subject's first word says the answer. */
    private const ANSWER_MAILS = [
        'ACCEPTED'  => ['Zusagen', '#457553', '#FFFFFF', '#457553'],
        'TENTATIVE' => ['Vielleicht', '#FFFFFF', '#1C3258', '#C5CBD5'],
        'DECLINED'  => ['Absagen', '#FFFFFF', '#BC3F3F', '#E3B5B5'],
    ];

    /** The first word of an answer mail's subject, and what it means. */
    private const ANSWER_SUBJECTS = ['zusage' => 'ACCEPTED', 'vielleicht' => 'TENTATIVE', 'absage' => 'DECLINED'];

    /** A mail link to the guest's plus address with the answer in the subject, ready to send. */
    private static function answerLink(string $token, string $answer, string $title): string
    {
        $word = array_search($answer, self::ANSWER_SUBJECTS, true);
        $subject = ucfirst((string) $word) . ': ' . $title;
        $body = ['ACCEPTED' => 'Ich nehme teil.', 'TENTATIVE' => 'Ich nehme vielleicht teil.', 'DECLINED' => 'Ich kann leider nicht teilnehmen.'][$answer]
            . "\n\n(Bitte den Betreff nicht ändern, dann wird Ihre Antwort automatisch eingetragen.)";
        return 'mailto:' . self::plusAddress($token) . '?subject=' . rawurlencode($subject) . '&body=' . rawurlencode($body);
    }

    /**
     * The whole message: text, the calendar part and the HTML as
     * alternatives (in that order), the same calendar as an attachment
     * (spec, section 4).
     */
    private static function mail(array $organizer, array $recipient, string $subject, string $text, string $html, string $calendar, string $method, ?string $logo = null): string
    {
        $mixed = 'crm-m-' . bin2hex(random_bytes(8));
        $alt = 'crm-a-' . bin2hex(random_bytes(8));
        $domain = substr((string) strrchr((string) $organizer['email'], '@'), 1) ?: 'disinfoconsulting.eu';
        $encodeName = static function (string $name): string {
            return preg_match('/^[\x20-\x7E]*$/', $name) && !preg_match('/[",<>@;:]/', $name)
                ? $name
                : mb_encode_mimeheader($name, 'UTF-8', 'B', "\r\n", 6);
        };
        $address = static function (?string $name, string $email) use ($encodeName): string {
            return $name !== null && $name !== '' ? $encodeName($name) . ' <' . $email . '>' : '<' . $email . '>';
        };
        $b64 = static function (string $value): string {
            return chunk_split(base64_encode($value), 76, "\r\n");
        };
        $headers = [
            'From: ' . $address((string) $organizer['name'], (string) $organizer['email']),
            'To: ' . $address($recipient['name'] ?? null, (string) $recipient['email']),
            'Subject: ' . mb_encode_mimeheader($subject, 'UTF-8', 'B', "\r\n", 9),
            'Date: ' . (new DateTimeImmutable('now', new DateTimeZone(CALENDAR_TIMEZONE)))->format(DATE_RFC2822),
            'Message-ID: <' . bin2hex(random_bytes(12)) . '@' . $domain . '>',
            'MIME-Version: 1.0',
            'Content-Type: multipart/mixed; boundary="' . $mixed . '"',
        ];
        // The HTML alone, or together with the logo it shows (multipart/related).
        $htmlPart = "Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n" . $b64($html);
        if ($logo !== null) {
            $related = 'crm-r-' . bin2hex(random_bytes(8));
            $htmlPart = 'Content-Type: multipart/related; boundary="' . $related . '"' . "\r\n\r\n"
                . '--' . $related . "\r\n" . $htmlPart
                . '--' . $related . "\r\n"
                . "Content-Type: image/png; name=\"logo.png\"\r\nContent-ID: <" . self::LOGO_CID . ">\r\nContent-Disposition: inline; filename=\"logo.png\"\r\nContent-Transfer-Encoding: base64\r\n\r\n"
                . $b64($logo)
                . '--' . $related . "--\r\n";
        }
        $body = '--' . $mixed . "\r\n"
            . 'Content-Type: multipart/alternative; boundary="' . $alt . '"' . "\r\n\r\n"
            . '--' . $alt . "\r\n"
            . "Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n" . $b64($text)
            // The calendar part before the HTML, not after it: Apple Mail shows
            // the last alternative, and with the calendar last it showed only
            // "Mail-Anhang.ics" instead of the mail (Livio's test, 10.12.2026).
            . '--' . $alt . "\r\n"
            . 'Content-Type: text/calendar; charset=UTF-8; method=' . $method . "\r\nContent-Transfer-Encoding: base64\r\n\r\n" . $b64($calendar)
            . '--' . $alt . "\r\n"
            . $htmlPart
            . '--' . $alt . "--\r\n"
            . '--' . $mixed . "\r\n"
            . "Content-Type: application/ics; name=\"invite.ics\"\r\nContent-Disposition: attachment; filename=\"invite.ics\"\r\nContent-Transfer-Encoding: base64\r\n\r\n"
            . $b64($calendar)
            . '--' . $mixed . "--\r\n";
        return implode("\r\n", $headers) . "\r\n\r\n" . $body;
    }

    // =========================================================================
    // The guest list in the appointment's notes (for the phone)
    // =========================================================================

    /** The notes without the guest list the CRM put at their end; null when nothing is left. */
    public static function stripNote(?string $description): ?string
    {
        if ($description === null) {
            return null;
        }
        $at = mb_strpos($description, self::GUEST_NOTE);
        if ($at !== false) {
            $description = mb_substr($description, 0, $at);
        }
        $description = rtrim($description);
        return $description === '' ? null : $description;
    }

    /** The notes with the current guest list at their end (or without one, when there are no guests). */
    public static function withNote(?string $description, array $guests): ?string
    {
        $plain = self::stripNote($description);
        if (!$guests) {
            return $plain;
        }
        $lines = [self::GUEST_NOTE];
        foreach ($guests as $guest) {
            $state = $guest['sent_hash'] === null ? 'noch nicht eingeladen' : (self::ANSWER_WORDS[$guest['partstat']] ?? 'eingeladen');
            $lines[] = ($guest['name'] ? $guest['name'] . ' <' . $guest['email'] . '>' : $guest['email']) . ': ' . $state;
        }
        return ($plain !== null ? $plain . "\n\n" : '') . implode("\n", $lines);
    }

    // =========================================================================
    // Answers from guests
    // =========================================================================

    /**
     * One mail from the shared mailbox: a guest's answer (METHOD REPLY) to
     * a plus address. Sets their answer and returns {uid, email, answer},
     * or null when it is not one (or not for us).
     */
    public static function handleReply(string $raw): ?array
    {
        $token = self::tokenIn($raw);
        if ($token === null) {
            return null;
        }
        $stmt = Database::getInstance()->prepare("SELECT * FROM external_invitations WHERE token = :token");
        $stmt->execute(['token' => $token]);
        $row = $stmt->fetch();
        if (!$row) {
            return null;
        }
        $reply = null;
        foreach (self::calendarParts($raw) as $part) {
            try {
                $vcal = VObject\Reader::read($part, VObject\Reader::OPTION_FORGIVING);
            } catch (Throwable $e) {
                continue;
            }
            if (strtoupper((string) ($vcal->METHOD ?? '')) === 'REPLY') {
                $reply = $vcal;
                break;
            }
        }
        if ($reply === null || !isset($reply->VEVENT)) {
            // Not from a calendar program: one of the mail's own buttons?
            return self::handleAnswerMail($raw, $row);
        }
        $event = $reply->VEVENT;
        if (isset($event->UID) && (string) $event->UID !== $row['uid']) {
            return null;
        }
        // Their answer: the attendee with their address - or, forwarded from
        // another address of theirs, the one attendee in the reply.
        $answer = null;
        $comment = isset($event->COMMENT) ? mb_substr(trim((string) $event->COMMENT), 0, 1000) : null;
        $attendees = iterator_to_array($event->select('ATTENDEE'), false);
        foreach ($attendees as $attendee) {
            if (self::mailto((string) $attendee->getValue()) === $row['email']) {
                $answer = strtoupper((string) ($attendee['PARTSTAT'] ?? ''));
            }
        }
        if ($answer === null && count($attendees) === 1) {
            $answer = strtoupper((string) ($attendees[0]['PARTSTAT'] ?? ''));
        }
        if (!in_array($answer, ['ACCEPTED', 'TENTATIVE', 'DECLINED'], true)) {
            return null;
        }
        Database::getInstance()->prepare("
            UPDATE external_invitations SET partstat = :answer, comment = :comment, replied_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
            WHERE id = :id
        ")->execute(['answer' => $answer, 'comment' => $comment !== '' ? $comment : null, 'id' => $row['id']]);
        self::log((string) $row['uid'], 'REPLY ' . $answer, (string) $row['email'], null);
        return ['uid' => (string) $row['uid'], 'email' => (string) $row['email'], 'answer' => $answer];
    }

    /**
     * A plain mail to a guest's plus address whose subject starts with
     * Zusage, Vielleicht or Absage (the mail's own buttons write it so; a
     * "Re:" or "AW:" in front is fine). What the guest wrote besides the
     * ready-made sentence is kept as their comment.
     */
    private static function handleAnswerMail(string $raw, array $row): ?array
    {
        $split = preg_split("/\r?\n\r?\n/", $raw, 2);
        $subject = '';
        if (preg_match('/^subject:(.*(?:\r?\n[ \t].*)*)/im', $split[0] ?? '', $m)) {
            $decoded = iconv_mime_decode(trim((string) preg_replace('/\r?\n[ \t]+/', ' ', $m[1])), ICONV_MIME_DECODE_CONTINUE_ON_ERROR, 'UTF-8');
            $subject = $decoded !== false ? $decoded : trim($m[1]);
        }
        $subject = (string) preg_replace('/^\s*((re|aw|wg|fwd?|antwort)\s*:\s*)+/iu', '', $subject);
        if (!preg_match('/^\s*(zusage|vielleicht|absage)\b/iu', $subject, $word)) {
            return null;
        }
        $answer = self::ANSWER_SUBJECTS[mb_strtolower($word[1])];
        $comment = null;
        $text = self::plainText($raw);
        if ($text !== null) {
            $lines = array_filter(array_map('trim', preg_split('/\r?\n/', $text)), static function (string $line): bool {
                return $line !== '' && $line[0] !== '>'
                    && !preg_match('/^(Ich nehme teil\.|Ich nehme vielleicht teil\.|Ich kann leider nicht teilnehmen\.|\(Bitte den Betreff nicht ändern.*)$/u', $line);
            });
            $comment = mb_substr(implode(' ', $lines), 0, 500);
        }
        Database::getInstance()->prepare("
            UPDATE external_invitations SET partstat = :answer, comment = :comment, replied_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
            WHERE id = :id
        ")->execute(['answer' => $answer, 'comment' => $comment !== null && $comment !== '' ? $comment : null, 'id' => $row['id']]);
        self::log((string) $row['uid'], 'MAIL ' . $answer, (string) $row['email'], null);
        return ['uid' => (string) $row['uid'], 'email' => (string) $row['email'], 'answer' => $answer];
    }

    /** The first plain-text part of a mail, decoded to UTF-8; null without one. */
    private static function plainText(string $raw): ?string
    {
        $split = preg_split("/\r?\n\r?\n/", $raw, 2);
        $head = $split[0] ?? '';
        $body = $split[1] ?? '';
        $header = static function (string $name) use ($head): string {
            return preg_match('/^' . preg_quote($name, '/') . ':(.*(?:\r?\n[ \t].*)*)/im', $head, $m)
                ? trim((string) preg_replace('/\r?\n[ \t]+/', ' ', $m[1])) : '';
        };
        $type = $header('Content-Type');
        if (stripos($type, 'multipart/') === 0) {
            if (!preg_match('/boundary="?([^";]+)"?/i', $type, $b)) {
                return null;
            }
            $pieces = explode('--' . $b[1], $body);
            array_shift($pieces);
            foreach ($pieces as $piece) {
                if (strpos($piece, '--') === 0) {
                    break;
                }
                $found = self::plainText(ltrim($piece, "\r\n"));
                if ($found !== null) {
                    return $found;
                }
            }
            return null;
        }
        if ($type !== '' && stripos($type, 'text/plain') !== 0) {
            return null;
        }
        $encoding = strtolower($header('Content-Transfer-Encoding'));
        if ($encoding === 'base64') {
            $body = (string) base64_decode((string) preg_replace('/\s+/', '', $body));
        } elseif ($encoding === 'quoted-printable') {
            $body = quoted_printable_decode($body);
        }
        if (preg_match('/charset="?([^";\s]+)/i', $type, $c) && strcasecmp($c[1], 'utf-8') !== 0) {
            $converted = @mb_convert_encoding($body, 'UTF-8', $c[1]);
            $body = is_string($converted) ? $converted : $body;
        }
        return $body;
    }

    /** The token of the plus address a mail was delivered to, from its headers. */
    private static function tokenIn(string $raw): ?string
    {
        $split = preg_split("/\r?\n\r?\n/", $raw, 2);
        $headers = $split[0] ?? '';
        $account = CALENDAR_ACCOUNT !== '' ? CALENDAR_ACCOUNT : 'kalender@disinfoconsulting.eu';
        $local = preg_quote(strtolower((string) strstr($account, '@', true)), '/');
        $domain = preg_quote(strtolower(substr((string) strrchr($account, '@'), 1)), '/');
        // The delivery headers first: they carry the address it really went to.
        foreach (['delivered-to', 'envelope-to', 'x-original-to', 'to', 'cc'] as $name) {
            if (preg_match_all('/^' . $name . ':(.*(?:\r?\n[ \t].*)*)/im', $headers, $m)) {
                foreach ($m[1] as $value) {
                    if (preg_match('/' . $local . '\+([a-f0-9]{16,64})@' . $domain . '/i', $value, $t)) {
                        return strtolower($t[1]);
                    }
                }
            }
        }
        return null;
    }

    /**
     * Every calendar in a mail - text/calendar parts and .ics attachments,
     * decoded - walking nested multiparts.
     *
     * @return list<string>
     */
    public static function calendarParts(string $raw): array
    {
        $split = preg_split("/\r?\n\r?\n/", $raw, 2);
        $head = $split[0] ?? '';
        $body = $split[1] ?? '';
        $header = static function (string $name) use ($head): string {
            return preg_match('/^' . preg_quote($name, '/') . ':(.*(?:\r?\n[ \t].*)*)/im', $head, $m)
                ? trim((string) preg_replace('/\r?\n[ \t]+/', ' ', $m[1])) : '';
        };
        $type = strtolower($header('Content-Type'));
        if (strpos($type, 'multipart/') === 0) {
            if (!preg_match('/boundary="?([^";]+)"?/i', $header('Content-Type'), $b)) {
                return [];
            }
            $found = [];
            $pieces = explode('--' . $b[1], $body);
            array_shift($pieces);
            foreach ($pieces as $piece) {
                if (strpos($piece, '--') === 0) {
                    break;
                }
                $found = array_merge($found, self::calendarParts(ltrim($piece, "\r\n")));
            }
            return $found;
        }
        $isCalendar = strpos($type, 'text/calendar') === 0 || strpos($type, 'application/ics') === 0
            || (strpos($type, 'application/octet-stream') === 0 && preg_match('/\.ics/i', $header('Content-Disposition') . $header('Content-Type')));
        if (!$isCalendar) {
            return [];
        }
        $encoding = strtolower($header('Content-Transfer-Encoding'));
        if ($encoding === 'base64') {
            $body = (string) base64_decode((string) preg_replace('/\s+/', '', $body));
        } elseif ($encoding === 'quoted-printable') {
            $body = quoted_printable_decode($body);
        }
        return strpos($body, 'BEGIN:VCALENDAR') !== false ? [$body] : [];
    }

    /**
     * The cron job's part: the shared mailbox's new mail. Answers are
     * filed into "Verarbeitet" once read, anything else is marked read.
     *
     * @return array{read: int, answers: list<array{uid: string, email: string, answer: string}>}
     */
    public static function processMailbox(): array
    {
        if (!SmtpMailSender::configured()) {
            return ['read' => 0, 'answers' => []];
        }
        $imap = new ImapClient(CALENDAR_MAIL_HOST);
        $answers = [];
        $read = 0;
        try {
            $imap->login(CALENDAR_ACCOUNT, CALENDAR_ACCOUNT_PASSWORD);
            $folder = $imap->ensureFolder('INBOX.Verarbeitet') ? 'INBOX.Verarbeitet' : ($imap->ensureFolder('Verarbeitet') ? 'Verarbeitet' : null);
            if (!$imap->select('INBOX')) {
                throw new RuntimeException('The inbox could not be opened.');
            }
            foreach ($imap->search('UNSEEN') as $uid) {
                $raw = $imap->fetch($uid);
                $read++;
                $result = $raw !== null ? self::handleReply($raw) : null;
                if ($result !== null) {
                    $answers[] = $result;
                    if ($folder === null || !$imap->move($uid, $folder)) {
                        $imap->markSeen($uid);
                    }
                } else {
                    $imap->markSeen($uid);
                }
            }
        } finally {
            $imap->logout();
        }
        return ['read' => $read, 'answers' => $answers];
    }

    // =========================================================================
    // Suggestions
    // =========================================================================

    /**
     * Contacts with an email address whose name, company or address
     * matches, for the guest field: [{email, name, company}].
     */
    public static function suggest(string $query): array
    {
        $query = trim($query);
        if (mb_strlen($query) < 2) {
            return [];
        }
        $like = '%' . str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $query) . '%';
        $stmt = Database::getInstance()->prepare("
            SELECT id, name, email, company FROM contacts
            WHERE email IS NOT NULL AND email <> '' AND (review_status IS NULL OR review_status <> 'pending')
              AND (name LIKE :q ESCAPE '\\' OR email LIKE :q ESCAPE '\\' OR company LIKE :q ESCAPE '\\')
            ORDER BY name LIMIT 8
        ");
        $stmt->execute(['q' => $like]);
        return array_map(static function (array $row): array {
            return ['email' => strtolower(trim((string) $row['email'])), 'name' => (string) $row['name'], 'company' => $row['company']];
        }, $stmt->fetchAll());
    }
}
