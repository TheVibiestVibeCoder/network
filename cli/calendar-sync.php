<?php
// Team calendar sync - run by cron every 5 minutes (cPanel -> Cron Jobs):
//
//     */5 * * * * /usr/local/bin/php /path/to/cli/calendar-sync.php >/dev/null 2>&1

/**
 * Options:
 *     --discover   look for newly shared calendars now (otherwise once a day)
 *     --quiet      print nothing unless something failed
 *
 * cPanel can pause a web application that nobody uses, so the sync does not
 * rely on timers inside the app: this script is the regular path, opening the
 * calendar only adds a sync on top (includes/CalendarSync.php).
 *
 * After the sync, the shared account's mailbox: answers from guests invited
 * from the CRM (CalendarInvitations, phase 4) are read and filed, and the
 * guest list in those appointments' notes follows.
 *
 * Exit codes: 0 done or skipped (another run holds the lock), 1 not
 * configured, 2 finished with errors. Output is counts only.
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

define('APP_ROOT', dirname(__DIR__));
require_once APP_ROOT . '/config/config.php';
require_once APP_ROOT . '/includes/database.php';
require_once APP_ROOT . '/includes/CalendarSync.php';
require_once APP_ROOT . '/includes/CalendarEvents.php';
require_once APP_ROOT . '/includes/CalendarInvitations.php';

$options = array_slice($argv, 1);
$quiet = in_array('--quiet', $options, true);

if (!calendarConfigured()) {
    fwrite(STDERR, "Calendar sync: CALDAV_BASE_URL, CALENDAR_ACCOUNT and CALENDAR_ACCOUNT_PASSWORD must be set in .env.\n");
    exit(1);
}

$started = microtime(true);
try {
    $stats = CalendarSync::runLocked(in_array('--discover', $options, true));
} catch (Throwable $e) {
    fwrite(STDERR, 'Calendar sync failed: ' . $e->getMessage() . "\n");
    exit(2);
}

if ($stats === null) {
    if (!$quiet) {
        echo "Calendar sync: another run is still going, skipped.\n";
    }
    exit(0);
}

// Answers from guests: read, set, and shown in the appointment's notes.
$replyErrors = 0;
if (SmtpMailSender::configured()) {
    try {
        $mail = CalendarInvitations::processMailbox();
        $events = null;
        foreach (array_unique(array_column($mail['answers'], 'uid')) as $uid) {
            try {
                $events = $events ?? CalendarEvents::fromConfig();
                $events->refreshGuestNote($uid);
            } catch (Throwable $e) {
                $replyErrors++;
                fwrite(STDERR, 'Guest answers: updating an appointment failed: ' . $e->getMessage() . "\n");
            }
        }
        if (!$quiet || $mail['answers']) {
            printf("Guest answers: %d new mails, %d answers\n", $mail['read'], count($mail['answers']));
        }
    } catch (Throwable $e) {
        $replyErrors++;
        fwrite(STDERR, 'Guest answers: reading the mailbox failed: ' . $e->getMessage() . "\n");
    }
}

if (!$quiet || $stats['errors'] > 0) {
    printf(
        "Calendar sync: %d calendars, %d checked, %d downloaded, %d changed, %d removed, %d new calendars, %d copies written, %d errors (%.1fs)\n",
        $stats['sources'], $stats['checked'], $stats['fetched'], $stats['changed'], $stats['removed'], $stats['discovered'],
        $stats['copies'], $stats['errors'], microtime(true) - $started
    );
}
exit($stats['errors'] > 0 || $replyErrors > 0 ? 2 : 0);
