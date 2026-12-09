<?php
/**
 * Guest invitations from a cold start - what a web request for the mail
 * preview or for sending is: nothing else of the calendar has run yet, so
 * CalendarInvitations has to bring the iCalendar library itself. (On
 * 09.12.2026 it did not: preview and sending failed on the server while
 * the big test, where earlier steps had loaded it, passed.)
 *
 *     php tests/calendar-invitations-cold.test.php
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

define('APP_ROOT', dirname(__DIR__));
$scratch = sys_get_temp_dir() . '/crm-invite-cold-' . bin2hex(random_bytes(4));
mkdir($scratch, 0700);
define('DATA_DIR', $scratch);
define('DB_PATH', $scratch . '/crm.db');
register_shutdown_function(static function () use ($scratch): void {
    foreach (glob($scratch . '/*') ?: [] as $file) {
        @unlink($file);
    }
    @rmdir($scratch);
});

require_once APP_ROOT . '/config/config.php';
require_once APP_ROOT . '/includes/database.php';
require_once APP_ROOT . '/includes/CalendarInvitations.php';

$failures = 0;
function check(string $label, bool $ok): void
{
    global $failures;
    echo ($ok ? '  ok    ' : '  FAIL  ') . $label . "\n";
    $failures += $ok ? 0 : 1;
}

// An appointment as the server holds it - written by hand, so that nothing
// but CalendarInvitations touches the library first.
$ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VEVENT\r\nUID:cold-1\r\nDTSTAMP:20261209T100000Z\r\n"
    . "DTSTART:20270114T090000Z\r\nDTEND:20270114T100000Z\r\nSUMMARY:Kaltstart\r\nDESCRIPTION:Hallo\r\n"
    . "ORGANIZER;CN=Livio:mailto:livio@example.org\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
$organizer = ['email' => 'livio@example.org', 'name' => 'Livio'];

final class ColdSender implements MailSender
{
    public array $sent = [];
    public function send(string $envelope, array $recipients, string $message): void
    {
        $this->sent[] = $recipients;
    }
}

Database::getInstance();
CalendarInvitations::setGuests('cold-1', [['email' => 'anna@kunde.at', 'name' => 'Anna']], null);
$preview = CalendarInvitations::preview('cold-1', $ics, $organizer, 'anna@kunde.at');
check('the preview works as the first thing in a request', strpos($preview['subject'], 'Einladung: Kaltstart') === 0 && strpos($preview['html'], 'Kaltstart') !== false);
$sender = new ColdSender();
CalendarInvitations::useSender($sender);
$result = CalendarInvitations::sendDue('cold-1', $ics, $organizer, null);
check('... and so does sending', $result['sent'] === ['anna@kunde.at'] && $result['failed'] === [] && $sender->sent === [['anna@kunde.at']]);
check('... and what the sheet shows of the guests', CalendarInvitations::forSheet('cold-1', $ics)['pending'] === []);

echo "\n" . ($failures === 0 ? 'All checks passed.' : $failures . ' checks FAILED.') . "\n";
exit($failures === 0 ? 0 : 1);
