<?php
/**
 * Simple CRM - Main Entry Point
 * A contact management system with map visualization
 */

define('APP_ROOT', __DIR__);

require_once APP_ROOT . '/config/config.php';
require_once APP_ROOT . '/includes/database.php';
require_once APP_ROOT . '/includes/auth.php';
require_once APP_ROOT . '/includes/Contact.php';
require_once APP_ROOT . '/includes/Mailer.php';
// Meeting assistant (test): see includes/MeetingAssistant.php
require_once APP_ROOT . '/includes/Project.php';
require_once APP_ROOT . '/includes/MeetingAssistant.php';
require_once APP_ROOT . '/includes/ProjectSummary.php';
require_once APP_ROOT . '/includes/UserPrefs.php';
require_once APP_ROOT . '/includes/CalendarView.php';

// Start session
Auth::startSession();

// Send security headers on every response
Auth::sendSecurityHeaders();

// Handle actions
$action = $_GET['action'] ?? '';

// Handle logout
if ($action === 'logout') {
    Auth::logout();
    header('Location: index.php');
    exit;
}

// Login / password state
$loginError = null;
$loginNotice = null;
$isLockedOut = false;
$lockoutRemaining = 0;
$loginEmail = '';

// Password-set screen state
$passwordToken = null;
$passwordTokenUser = null;
$passwordTokenPurpose = User::PURPOSE_INVITE;
$passwordError = null;

// Forgot-password screen state
$forgotNotice = null;
$forgotError = null;

// Two-factor screen state
$twoFactorPending = null;   // the challenge row, when one is in flight
$twoFactorError = null;
$twoFactorNotice = null;
$twoFactorNoticeOk = true;  // false when the notice reports a delivery failure
$twoFactorDebugCode = null; // only ever set for a request from this machine
$rememberChecked = false;

// -----------------------------------------------------------------------------
// Sign in
// -----------------------------------------------------------------------------
if ($_SERVER['REQUEST_METHOD'] === 'POST' && $action === 'login') {
    if (!Auth::validateCsrfToken()) {
        $loginError = 'Invalid session token. Please refresh and try again.';
    } else {
        $loginEmail = trim((string) ($_POST['email'] ?? ''));
        $password = (string) ($_POST['password'] ?? '');
        $rememberChecked = !empty($_POST['remember']);

        $result = Auth::login($loginEmail, $password, $rememberChecked);

        if ($result['success']) {
            header('Location: index.php');
            exit;
        }

        // Password accepted, second factor outstanding. Redirect rather than
        // render, so a refresh on the code screen does not resubmit the
        // password and mail out a second code.
        if (isset($result['challenge'])) {
            $_SESSION['2fa_notice'] = ($result['delivered'] ?? false)
                ? 'We sent a sign-in code to your email address.'
                : 'Your sign-in code could not be emailed.';
            $_SESSION['2fa_notice_ok'] = (bool) ($result['delivered'] ?? false);

            if (isset($result['debug_code'])) {
                $_SESSION['2fa_debug_code'] = $result['debug_code'];
            }

            header('Location: index.php?action=verify');
            exit;
        }

        $loginError = $result['error'];
        if (isset($result['locked_until'])) {
            $isLockedOut = true;
            $lockoutRemaining = max(0, $result['locked_until'] - time());
        }
    }
}

// -----------------------------------------------------------------------------
// Two-factor: enter the emailed code
// -----------------------------------------------------------------------------
if ($action === 'verify') {
    Auth::pruneChallenges();

    // "Use a different account" - drop the challenge and go back to the form.
    if ($_SERVER['REQUEST_METHOD'] === 'GET' && isset($_GET['cancel'])) {
        Auth::cancelTwoFactor();
        header('Location: index.php');
        exit;
    }

    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        if (!Auth::validateCsrfToken()) {
            $twoFactorError = 'Invalid session token. Please refresh and try again.';
        } elseif (isset($_POST['resend'])) {
            $resend = Auth::resendTwoFactor();

            if (!empty($resend['success'])) {
                $_SESSION['2fa_notice'] = !empty($resend['delivered'])
                    ? 'A new code is on its way.'
                    : 'A new code was generated but could not be emailed.';
                $_SESSION['2fa_notice_ok'] = !empty($resend['delivered']);

                if (!empty($resend['debug_code'])) {
                    $_SESSION['2fa_debug_code'] = $resend['debug_code'];
                }

                // Redirect so the resend is not repeated by a refresh.
                header('Location: index.php?action=verify');
                exit;
            }

            $twoFactorError = $resend['error'] ?? 'Could not send a new code.';
        } else {
            $verdict = Auth::verifyTwoFactor((string) ($_POST['code'] ?? ''));

            if (!empty($verdict['success'])) {
                unset($_SESSION['2fa_notice'], $_SESSION['2fa_notice_ok'], $_SESSION['2fa_debug_code']);
                header('Location: index.php');
                exit;
            }

            $twoFactorError = $verdict['error'];
        }
    }

    $twoFactorPending = Auth::pendingChallenge();

    if ($twoFactorPending === null) {
        // Nothing in flight - either it expired or the code screen was opened
        // directly. Back to the sign-in form with an explanation.
        $loginError = $twoFactorError ?? 'This sign-in has expired. Please sign in again.';
        $action = '';
        unset($_SESSION['2fa_notice'], $_SESSION['2fa_notice_ok'], $_SESSION['2fa_debug_code']);
    } else {
        // These are one-shot: read them out of the session so a later refresh
        // does not keep repeating a notice about a code that is long gone.
        if (isset($_SESSION['2fa_notice'])) {
            $twoFactorNotice = (string) $_SESSION['2fa_notice'];
            $twoFactorNoticeOk = (bool) ($_SESSION['2fa_notice_ok'] ?? true);
            unset($_SESSION['2fa_notice'], $_SESSION['2fa_notice_ok']);
        }
        // Not one-shot, unlike the notice: on a local instance this is the only
        // copy of the code, so it has to survive a refresh of the code screen.
        // It is cleared when the challenge is spent, cancelled or expires.
        if (isset($_SESSION['2fa_debug_code'])) {
            $twoFactorDebugCode = (string) $_SESSION['2fa_debug_code'];
        }
    }
}

// -----------------------------------------------------------------------------
// Choose a password (invite + reset links land here)
// -----------------------------------------------------------------------------
if ($action === 'set-password') {
    $userModel = new User();
    $userModel->pruneTokens();

    // On POST the token travels in the body, so it never ends up in a log or a
    // Referer header on the request that actually spends it.
    $passwordToken = $_SERVER['REQUEST_METHOD'] === 'POST'
        ? (string) ($_POST['token'] ?? '')
        : (string) ($_GET['token'] ?? '');

    $tokenRow = $userModel->findValidToken($passwordToken);

    if ($tokenRow !== null) {
        $passwordTokenUser = $tokenRow;
        $passwordTokenPurpose = (string) $tokenRow['purpose'];
    }

    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        if (!Auth::validateCsrfToken()) {
            $passwordError = 'Invalid session token. Please reload the page and try again.';
        } elseif ($tokenRow === null) {
            $passwordError = 'This link is no longer valid.';
        } else {
            $new = (string) ($_POST['password'] ?? '');
            $confirm = (string) ($_POST['password_confirm'] ?? '');

            if ($new !== $confirm) {
                $passwordError = 'The two passwords do not match.';
            } elseif (($problem = User::validatePassword($new)) !== null) {
                $passwordError = $problem;
            } elseif (!$userModel->consumeTokenAndSetPassword($passwordToken, $new)) {
                $passwordError = 'This link has already been used. Please request a new one.';
            } else {
                // Straight into the CRM - they just proved who they are.
                if (Auth::loginAsUserId((int) $tokenRow['user_id'])) {
                    header('Location: index.php');
                    exit;
                }

                header('Location: index.php?action=login&set=1');
                exit;
            }
        }
    }
}

if ($action === 'login' && isset($_GET['set'])) {
    $loginNotice = 'Your password has been set. You can sign in now.';
}

// -----------------------------------------------------------------------------
// Forgot password
// -----------------------------------------------------------------------------
if ($action === 'forgot' && $_SERVER['REQUEST_METHOD'] === 'POST') {
    if (!Auth::validateCsrfToken()) {
        $forgotError = 'Invalid session token. Please refresh and try again.';
    } else {
        $requested = User::normalizeEmail($_POST['email'] ?? null);

        // The response is identical whether or not the address exists, so this
        // form cannot be used to find out who has an account here.
        $forgotNotice = 'If that email belongs to an account, a reset link is on its way.';

        if ($requested !== null && resetRequestAllowed($requested)) {
            try {
                $userModel = new User();
                $row = $userModel->findForAuth($requested);

                if ($row && $row['status'] !== User::STATUS_DISABLED) {
                    $purpose = empty($row['password_hash'])
                        ? User::PURPOSE_INVITE
                        : User::PURPOSE_RESET;

                    $token = $userModel->issueLink((int) $row['id'], $purpose);
                    $link = buildPasswordLink($token['token']);

                    if ($purpose === User::PURPOSE_INVITE) {
                        Mailer::sendInvite($row['email'], $row['name'], $link, $token['expires_at']);
                    } else {
                        Mailer::sendPasswordReset($row['email'], $row['name'], $link, $token['expires_at']);
                    }
                }
            } catch (Throwable $e) {
                error_log('password reset request failed: ' . $e->getMessage());
            }
        }
    }
}

// Show the lockout screen on a plain GET too, not only after a failed attempt.
if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    $lockoutInfo = Auth::getLockoutInfo(Auth::getClientIp());
    if ($lockoutInfo['locked']) {
        $isLockedOut = true;
        $lockoutRemaining = max(0, $lockoutInfo['locked_until'] - time());
    }
}

// Check if authenticated
$isAuthenticated = Auth::isAuthenticated();
$currentUser = Auth::currentUser();
$isAdmin = Auth::isAdmin();
// What this person may see and change, and whose data they are looking at
// (includes/Rights.php). The pages below are only drawn for those who may
// open them; every endpoint checks again.
$scope = $isAuthenticated ? Rights::clientState() : ['entities' => [], 'view' => 'none', 'active' => [], 'rights' => []];
$canFinance = $isAuthenticated && Rights::can('finance') && $scope['active'] !== [];
$canBookkeeping = $isAuthenticated && Rights::can('bookkeeping', 'write') && $scope['active'] !== [];
// Bookkeeping and the bank side of Financials show one organisation at a time.
$scope['money'] = $isAuthenticated ? Rights::moneyEntity() : null;
// Meeting assistant (test): on while ANTHROPIC_API_KEY is set in .env.
$meetingEnabled = MeetingAssistant::enabled() && MeetingAssistant::allowed();
// Quick add (test, assets/js/compose.js): hidden for now. true brings the
// tab and its page back.
$quickAddEnabled = false;
// Claude's summary under a project's description: on while the API key is set.
$summaryEnabled = ProjectSummary::enabled();
// Team calendar: only for whoever has the right to see it (docs/kalender-spec.md).
$calendarViewer = $isAuthenticated ? CalendarView::viewer() : null;
$canCalendar = $calendarViewer !== null && $calendarViewer['can_view'];
$canCalendarEdit = $canCalendar && $calendarViewer['can_edit'];

// Get contact count for dashboard
$contactCount = 0;
// Cards or a list on the Projects page, as this person last chose it.
$projectView = 'cards';
if ($isAuthenticated) {
    $contactModel = new Contact();
    $contactCount = $contactModel->count();
    $projectView = UserPrefs::get(Database::getInstance(), 'project_view');
}

// "What's new" (assets/js/whats-new.js): shown until the person has gone
// through it to "Done"; closing it brings it back next time. A new release
// is a new edition here and in UserPrefs::ALLOWED['whats_new'].
$whatsNew = null;
if ($isAuthenticated) {
    // The next edition is tried out on the local test admin first
    // (dev/TESTING-CREDENTIALS.md) - an account no real instance has.
    $whatsNewEdition = ($currentUser['email'] ?? '') === 'admin@test.local' ? '2027-01' : '2026-12';
    if (UserPrefs::get(Database::getInstance(), 'whats_new') !== $whatsNewEdition) {
        $whatsNew = [
            'edition' => $whatsNewEdition,
            // Insights and its figures: only for whoever has the finance right.
            'finance' => Rights::can('finance'),
            'meeting' => $meetingEnabled,
            // Who gets which page: guests only for whoever may make appointments.
            'entities' => count(Rights::readableEntities()),
            'entityName' => Rights::readableEntities() ? Rights::ENTITIES[Rights::readableEntities()[0]]['name'] : '',
            'calendar' => $canCalendarEdit,
        ];
    }
}

/**
 * Throttle password-reset requests so the form cannot be used to flood an
 * inbox, or to hammer the mailer. Limits are per email and per IP.
 */
function resetRequestAllowed(string $email): bool
{
    try {
        $db = Database::getInstance();
        $ip = Auth::getClientIp();

        $stmt = $db->prepare("
            SELECT
                SUM(CASE WHEN email = :email THEN 1 ELSE 0 END) AS by_email,
                SUM(CASE WHEN ip_address = :ip THEN 1 ELSE 0 END) AS by_ip
            FROM reset_requests
            WHERE requested_at > datetime('now', '-1 hour')
        ");
        $stmt->execute(['email' => $email, 'ip' => $ip]);
        $counts = $stmt->fetch() ?: [];

        if ((int) ($counts['by_email'] ?? 0) >= 3 || (int) ($counts['by_ip'] ?? 0) >= 10) {
            return false;
        }

        $insert = $db->prepare("INSERT INTO reset_requests (ip_address, email) VALUES (:ip, :email)");
        $insert->execute(['ip' => $ip, 'email' => $email]);

        return true;
    } catch (Throwable $e) {
        error_log('reset throttle check failed: ' . $e->getMessage());
        return false;
    }
}

/**
 * Partly hide an address for the two-factor screen: t****@example.com
 *
 * Enough for the right person to recognise which inbox to open, not enough for
 * somebody who only has the password to learn the address itself.
 */
function maskEmail(string $email): string
{
    $at = strrpos($email, '@');
    if ($at === false || $at === 0) {
        return 'your email address';
    }

    $local = substr($email, 0, $at);
    $domain = substr($email, $at);

    if (mb_strlen($local) <= 1) {
        return $local . '***' . $domain;
    }

    return mb_substr($local, 0, 1) . str_repeat('*', min(6, mb_strlen($local) - 1)) . $domain;
}

/**
 * APP_NAME split up for the sidebar wordmark: "Disinfo CRM (Test)" gives
 * ['Disinfo', 'CRM', 'Test']. The last word is set in the accent colour and a
 * trailing "(...)" the small tag; a one-word name is just the word.
 *
 * @return array{0: string, 1: string, 2: string}
 */
function brandParts(string $name): array
{
    $tag = '';
    if (preg_match('/^(.*?)\s*\(([^()]+)\)\s*$/u', $name, $m) && trim($m[1]) !== '') {
        $name = $m[1];
        $tag = trim($m[2]);
    }

    $words = preg_split('/\s+/u', trim($name)) ?: [];
    $accent = count($words) > 1 ? (string) array_pop($words) : '';

    return [implode(' ', $words), $accent, $tag];
}

/**
 * Initials for the header avatar, matching getInitials() in app.js.
 */
function userInitials(string $name): string
{
    $parts = preg_split('/\s+/', trim($name)) ?: [];
    $parts = array_values(array_filter($parts, static fn($p) => $p !== ''));

    if ($parts === []) {
        return '?';
    }
    if (count($parts) === 1) {
        return mb_strtoupper(mb_substr($parts[0], 0, 2));
    }

    return mb_strtoupper(mb_substr($parts[0], 0, 1) . mb_substr($parts[count($parts) - 1], 0, 1));
}

/**
 * Absolute link to the password screen, mirroring api/users.php.
 */
function buildPasswordLink(string $token): string
{
    if (APP_BASE_URL !== '') {
        $base = APP_BASE_URL;
    } else {
        $host = (string) ($_SERVER['HTTP_HOST'] ?? '');
        if (!preg_match('/^[A-Za-z0-9.-]+(?::\d{1,5})?$/', $host)) {
            $host = 'localhost';
        }

        $scheme = Auth::isHttps() ? 'https' : 'http';
        $dir = rtrim(str_replace('\\', '/', dirname((string) ($_SERVER['SCRIPT_NAME'] ?? '/'))), '/');
        $base = $scheme . '://' . $host . $dir;
    }

    return rtrim($base, '/') . '/index.php?action=set-password&token=' . urlencode($token);
}

/**
 * The address of one of the app's own stylesheets or scripts, with a version
 * that changes whenever the file does.
 *
 * The host serves static files with a cache lifetime of a week. Without the
 * version, a browser keeps running last week's script against today's page
 * after an update - until somebody thinks of a hard reload.
 */
function assetUrl(string $path): string
{
    $modified = @filemtime(APP_ROOT . '/' . $path);

    return htmlspecialchars($path . ($modified ? '?v=' . $modified : ''), ENT_QUOTES, 'UTF-8');
}
?>
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title><?= htmlspecialchars(APP_NAME) ?></title>

    <!--
        The CRM's mark: projects, to-dos, calendar and contacts as four tiles in
        the company colours on the CRM's light background. favicon.ico (16/32/48,
        plain tiles at 16) for browsers without SVG favicons. The apple-touch-icon
        is what Safari shows in Favourites and on the home screen: the same four
        as one block, split into quarters, full bleed because the system rounds
        the corners itself. assets/img also holds other variants to swap in
        here: the four separate tiles (apple-touch-icon.png), as coloured line
        icons (-line), all seven sections tossed together (-scatter), and the
        tossed favicon (favicon-scatter).
    -->
    <link rel="icon" href="favicon.ico" sizes="48x48">
    <link rel="icon" href="assets/img/favicon.svg" type="image/svg+xml">
    <link rel="apple-touch-icon" href="assets/img/apple-touch-icon-block.png">

    <!--
        The type is Helvetica Neue from the system (--font in design.css), so
        nothing is downloaded. General Sans is still on this server for a way
        back: preload GeneralSans-500 and -600 here again if it returns.
    -->

    <!-- Leaflet CSS -->
    <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" integrity="sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=" crossorigin="">

    <!-- Leaflet MarkerCluster CSS -->
    <link rel="stylesheet" href="https://unpkg.com/leaflet.markercluster@1.4.1/dist/MarkerCluster.css" integrity="sha384-lPzjPsFQL6te2x+VxmV6q1DpRxpRk0tmnl2cpwAO5y04ESyc752tnEWPKDfl1olr" crossorigin="anonymous">
    <link rel="stylesheet" href="https://unpkg.com/leaflet.markercluster@1.4.1/dist/MarkerCluster.Default.css" integrity="sha384-5kMSQJ6S4Qj5i09mtMNrWpSi8iXw230pKU76xTmrpezGnNJQzj0NzXjQLLg+jE7k" crossorigin="anonymous">

    <script nonce="<?= htmlspecialchars(Auth::getCspNonce(), ENT_QUOTES, 'UTF-8') ?>">
        (function() {
            try {
                var storedTheme = localStorage.getItem('crm-theme');
                if (storedTheme === 'light' || storedTheme === 'dark') {
                    document.documentElement.setAttribute('data-theme', storedTheme);
                }
                // Before first paint, so a collapsed sidebar does not flash open.
                if (localStorage.getItem('crm-sidebar-collapsed') === '1') {
                    document.documentElement.classList.add('sidebar-collapsed');
                }
            } catch (e) {
                // Ignore storage errors and keep default theme
            }
        })();
    </script>

    <!-- Application CSS -->
    <link rel="stylesheet" href="<?= assetUrl('assets/css/style.css') ?>">
    <link rel="stylesheet" href="<?= assetUrl('assets/css/bookkeeping.css') ?>">
    <!-- The design system. Loaded last: its tokens and components are the
         final word over the two stylesheets above. -->
    <link rel="stylesheet" href="<?= assetUrl('assets/css/design.css') ?>">
    <link rel="stylesheet" href="<?= assetUrl('assets/css/review.css') ?>">
    <?php if ($summaryEnabled): ?>
    <link rel="stylesheet" href="<?= assetUrl('assets/css/project-summary.css') ?>">
    <?php endif; ?>
    <!-- Quick add (test) -->
    <link rel="stylesheet" href="<?= assetUrl('assets/css/compose.css') ?>">
    <?php if ($meetingEnabled): ?>
    <!-- Meeting assistant (test) -->
    <link rel="stylesheet" href="<?= assetUrl('assets/css/meeting.css') ?>">
    <?php endif; ?>
    <?php if ($canCalendar): ?>
    <!-- Team calendar -->
    <link rel="stylesheet" href="<?= assetUrl('assets/css/team-calendar.css') ?>">
    <?php endif; ?>
</head>
<body>
    <?php if (!$isAuthenticated): ?>
        <?php if ($action === 'set-password'): ?>
            <!-- Choose a password (invite / reset link) -->
            <div class="login-container">
                <div class="login-box">
                    <h1><?= htmlspecialchars(APP_NAME) ?></h1>

                    <?php if ($passwordTokenUser === null): ?>
                        <p class="login-subtitle">This link cannot be used</p>
                        <div class="alert alert-error">
                            It has expired, has already been used, or was not copied in full.
                        </div>
                        <a href="index.php?action=forgot" class="btn btn-primary btn-block">Request a new link</a>
                        <p class="login-alt"><a href="index.php">Back to sign in</a></p>
                    <?php else: ?>
                        <p class="login-subtitle">
                            <?= $passwordTokenPurpose === User::PURPOSE_RESET ? 'Choose a new password' : 'Welcome' ?>,
                            <?= htmlspecialchars((string) $passwordTokenUser['name']) ?>
                        </p>

                        <?php if ($passwordError !== null): ?>
                            <div class="alert alert-error"><?= htmlspecialchars($passwordError) ?></div>
                        <?php endif; ?>

                        <form method="POST" action="index.php?action=set-password" class="login-form" autocomplete="off">
                            <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(Auth::getCsrfToken()) ?>">
                            <input type="hidden" name="token" value="<?= htmlspecialchars($passwordToken, ENT_QUOTES, 'UTF-8') ?>">

                            <div class="form-group">
                                <input type="email"
                                       value="<?= htmlspecialchars((string) $passwordTokenUser['email']) ?>"
                                       class="form-input"
                                       autocomplete="username"
                                       readonly>
                            </div>
                            <div class="form-group">
                                <input type="password"
                                       name="password"
                                       placeholder="New password"
                                       minlength="<?= (int) MIN_PASSWORD_LENGTH ?>"
                                       required
                                       autofocus
                                       autocomplete="new-password"
                                       class="form-input">
                            </div>
                            <div class="form-group">
                                <input type="password"
                                       name="password_confirm"
                                       placeholder="Repeat password"
                                       minlength="<?= (int) MIN_PASSWORD_LENGTH ?>"
                                       required
                                       autocomplete="new-password"
                                       class="form-input">
                            </div>
                            <p class="login-hint">At least <?= (int) MIN_PASSWORD_LENGTH ?> characters.</p>
                            <button type="submit" class="btn btn-primary btn-block">Set password &amp; sign in</button>
                        </form>
                    <?php endif; ?>
                </div>
            </div>

        <?php elseif ($action === 'forgot'): ?>
            <!-- Forgot password -->
            <div class="login-container">
                <div class="login-box">
                    <h1><?= htmlspecialchars(APP_NAME) ?></h1>
                    <p class="login-subtitle">We will email you a link to choose a new password</p>

                    <?php if ($forgotError !== null): ?>
                        <div class="alert alert-error"><?= htmlspecialchars($forgotError) ?></div>
                    <?php endif; ?>

                    <?php if ($forgotNotice !== null): ?>
                        <div class="alert alert-success"><?= htmlspecialchars($forgotNotice) ?></div>
                        <p class="login-alt"><a href="index.php">Back to sign in</a></p>
                    <?php else: ?>
                        <form method="POST" action="index.php?action=forgot" class="login-form">
                            <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(Auth::getCsrfToken()) ?>">
                            <div class="form-group">
                                <input type="email"
                                       name="email"
                                       placeholder="Your email"
                                       required
                                       autofocus
                                       autocomplete="username"
                                       class="form-input">
                            </div>
                            <button type="submit" class="btn btn-primary btn-block">Send reset link</button>
                        </form>
                        <p class="login-alt"><a href="index.php">Back to sign in</a></p>
                    <?php endif; ?>
                </div>
            </div>

        <?php elseif ($action === 'verify' && $twoFactorPending !== null): ?>
            <!-- Two-factor: enter the emailed code -->
            <div class="login-container">
                <div class="login-box">
                    <h1><?= htmlspecialchars(APP_NAME) ?></h1>
                    <p class="login-subtitle">
                        Enter the code we sent to
                        <strong><?= htmlspecialchars(maskEmail((string) $twoFactorPending['email'])) ?></strong>
                    </p>

                    <?php if ($twoFactorNotice !== null): ?>
                        <div class="alert <?= $twoFactorNoticeOk ? 'alert-success' : 'alert-warning' ?>"><?= htmlspecialchars($twoFactorNotice) ?></div>
                    <?php endif; ?>

                    <?php if ($twoFactorError !== null): ?>
                        <div class="alert alert-error"><?= htmlspecialchars($twoFactorError) ?></div>
                    <?php endif; ?>

                    <?php if ($twoFactorDebugCode !== null): ?>
                        <!-- Local instance only: Auth::isLocalRequest() gates this,
                             so it can never render for a remote visitor. -->
                        <div class="alert alert-warning login-devcode">
                            <strong>Local testing</strong>
                            <span>Mail could not be sent, so the code is shown here. This only
                                  happens for requests from this machine.</span>
                            <code><?= htmlspecialchars($twoFactorDebugCode) ?></code>
                        </div>
                    <?php endif; ?>

                    <form method="POST" action="index.php?action=verify" class="login-form">
                        <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(Auth::getCsrfToken()) ?>">
                        <div class="form-group">
                            <input type="text"
                                   name="code"
                                   placeholder="6-digit code"
                                   inputmode="numeric"
                                   pattern="[0-9]*"
                                   maxlength="6"
                                   autocomplete="one-time-code"
                                   required
                                   autofocus
                                   class="form-input login-code-input">
                        </div>
                        <button type="submit" class="btn btn-primary btn-block">Verify &amp; sign in</button>
                    </form>

                    <form method="POST" action="index.php?action=verify" class="login-form login-resend">
                        <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(Auth::getCsrfToken()) ?>">
                        <button type="submit" name="resend" value="1" class="btn-link">Send a new code</button>
                    </form>

                    <p class="login-alt">
                        <a href="index.php?action=verify&amp;cancel=1">Use a different account</a>
                    </p>
                </div>
            </div>

        <?php else: ?>
            <!-- Login Screen -->
            <div class="login-container">
                <div class="login-box">
                    <h1><?= htmlspecialchars(APP_NAME) ?></h1>
                    <p class="login-subtitle">Sign in to continue</p>

                    <?php if ($loginNotice !== null): ?>
                        <div class="alert alert-success"><?= htmlspecialchars($loginNotice) ?></div>
                    <?php endif; ?>

                    <?php if ($loginError !== null): ?>
                        <div class="alert alert-error"><?= htmlspecialchars($loginError) ?></div>
                    <?php endif; ?>

                    <?php if ($isLockedOut): ?>
                        <div class="alert alert-error lockout-alert">
                            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: middle; margin-right: 6px;"><rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg>
                            Temporarily locked. Try again in <strong id="lockoutTimer"><?= ceil($lockoutRemaining / 60) ?></strong> minute(s).
                        </div>
                        <form method="POST" action="index.php?action=login" class="login-form">
                            <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(Auth::getCsrfToken()) ?>">
                            <div class="form-group">
                                <input type="email" name="email" placeholder="Email" disabled class="form-input">
                            </div>
                            <div class="form-group">
                                <input type="password" name="password" placeholder="Password" disabled class="form-input">
                            </div>
                            <button type="submit" class="btn btn-primary btn-block" disabled>Locked</button>
                        </form>
                        <script nonce="<?= htmlspecialchars(Auth::getCspNonce(), ENT_QUOTES, 'UTF-8') ?>">
                            (function() {
                                var remaining = <?= (int)$lockoutRemaining ?>;
                                var timer = document.getElementById('lockoutTimer');
                                var interval = setInterval(function() {
                                    remaining--;
                                    if (remaining <= 0) {
                                        clearInterval(interval);
                                        window.location.reload();
                                    } else {
                                        timer.textContent = Math.ceil(remaining / 60);
                                    }
                                }, 1000);
                            })();
                        </script>
                    <?php else: ?>
                        <form method="POST" action="index.php?action=login" class="login-form">
                            <input type="hidden" name="csrf_token" value="<?= htmlspecialchars(Auth::getCsrfToken()) ?>">
                            <div class="form-group">
                                <input type="email"
                                       name="email"
                                       value="<?= htmlspecialchars($loginEmail, ENT_QUOTES, 'UTF-8') ?>"
                                       placeholder="Email"
                                       autocomplete="username"
                                       autofocus
                                       class="form-input">
                            </div>
                            <div class="form-group">
                                <input type="password"
                                       name="password"
                                       placeholder="Password"
                                       required
                                       autocomplete="current-password"
                                       class="form-input">
                            </div>
                            <?php if (REMEMBER_ME_ENABLED): ?>
                                <label class="login-remember">
                                    <input type="checkbox" name="remember" value="1"<?= $rememberChecked ? ' checked' : '' ?>>
                                    <span>Keep me signed in on this device</span>
                                </label>
                            <?php endif; ?>
                            <button type="submit" class="btn btn-primary btn-block">Sign in</button>
                        </form>
                        <p class="login-alt">
                            <a href="index.php?action=forgot">Forgot password?</a>
                        </p>
                    <?php endif; ?>
                </div>
            </div>
        <?php endif; ?>

    <?php else: ?>
        <!-- Main Application -->
        <div class="app-container">
            <!--
                Sidebar: the primary navigation on desktop, an icon rail on
                tablets, and a slide-in drawer on phones (opened from "More" in
                the tab bar). Every .toggle-btn[data-view] is wired to
                switchView() by app.js, wherever it sits in the page.
            -->
            <aside class="sidebar" id="sidebar" aria-label="Main navigation">
                <div class="sidebar-brand">
                    <?php [$brandWord, $brandAccent, $brandTag] = brandParts(APP_NAME); ?>
                    <?php
                        // The wordmark says whose data is on the page - the company's,
                        // the association's or both - and is the switch between them
                        // for whoever may see more than one (assets/js/scope.js).
                        $scopeCanSwitch = count($scope['entities']) > 1;
                        $scopeBoth = count($scope['active']) > 1;
                        $scopeOne = $scope['active'][0] ?? null;
                        $scopeLabel = $scopeBoth ? 'Consulting + Awareness' : ($scopeOne !== null ? Rights::ENTITIES[$scopeOne]['name'] : APP_NAME);
                        $scopeShort = implode(' ', array_map(fn($e) => Rights::ENTITIES[$e]['short'], $scope['active']));
                    ?>
                    <<?= $scopeCanSwitch ? 'button type="button" aria-haspopup="menu" aria-expanded="false"' : 'span' ?> class="brand-name scope-switch<?= $scopeBoth ? ' is-both' : '' ?>" id="scopeSwitch"
                          data-scope="<?= htmlspecialchars($scope['view']) ?>" title="<?= htmlspecialchars($scopeLabel) ?>">
                        <?php if ($scope['active'] !== []): ?>
                        <!-- In the logo's place: whose data is on the page. One
                             organisation fills the square; both share it, one above the other. -->
                        <span class="scope-mark<?= $scopeBoth ? ' is-both' : '' ?>" aria-hidden="true"><?php foreach ($scope['active'] as $scopeEntity): ?><span class="scope-mark-part entity-chip--<?= htmlspecialchars($scopeEntity) ?>"><?= htmlspecialchars(Rights::ENTITIES[$scopeEntity]['short']) ?></span><?php endforeach; ?></span>
                        <span class="sr-only"><?= htmlspecialchars($scopeLabel) ?>:</span>
                        <?php else: ?>
                        <!-- The touch icon's tossed tiles, in small -->
                        <svg class="brand-mark" viewBox="0 0 28 28" aria-hidden="true">
                            <rect class="brand-tile brand-tile--navy" x="3.5" y="16.5" width="8.5" height="8.5" rx="2.4"/>
                            <rect class="brand-tile brand-tile--red" x="13" y="12.5" width="12" height="12" rx="3.2"/>
                            <rect class="brand-tile brand-tile--blue" x="3" y="3" width="13.5" height="13.5" rx="3.6"/>
                            <rect class="brand-tile brand-tile--green" x="16" y="3.5" width="9" height="9" rx="2.4"/>
                        </svg>
                        <?php endif; ?>
                        <span class="brand-word"><?= htmlspecialchars($brandWord) ?></span>
                        <?php if ($brandAccent !== ''): ?><span class="brand-accent"><?= htmlspecialchars($brandAccent) ?></span><?php endif; ?>
                        <?php if ($brandTag !== ''): ?><span class="brand-tag"><?= htmlspecialchars($brandTag) ?></span><?php endif; ?>
                        <?php if ($scopeCanSwitch): ?>
                        <svg class="scope-chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg>
                        <?php endif; ?>
                    </<?= $scopeCanSwitch ? 'button' : 'span' ?>>
                    <?php if ($scopeShort !== ''): ?>
                    <!-- The mark alone, where the wordmark has no room: the icon rail. -->
                    <<?= $scopeCanSwitch ? 'button type="button" aria-haspopup="menu"' : 'span' ?> class="scope-rail" id="scopeRail" title="<?= htmlspecialchars($scopeLabel) ?>">
                        <span class="scope-mark<?= $scopeBoth ? ' is-both' : '' ?>" aria-hidden="true"><?php foreach ($scope['active'] as $scopeEntity): ?><span class="scope-mark-part entity-chip--<?= htmlspecialchars($scopeEntity) ?>"><?= htmlspecialchars(Rights::ENTITIES[$scopeEntity]['short']) ?></span><?php endforeach; ?></span>
                    </<?= $scopeCanSwitch ? 'button' : 'span' ?>>
                    <?php endif; ?>
                    <?php if ($scopeCanSwitch): ?>
                    <div class="scope-menu" id="scopeMenu" role="menu" aria-label="Whose data" hidden>
                        <?php foreach ($scope['entities'] as $scopeEntity): ?>
                        <button type="button" class="scope-option<?= $scope['view'] === $scopeEntity['key'] ? ' is-active' : '' ?>" role="menuitemradio"
                                aria-checked="<?= $scope['view'] === $scopeEntity['key'] ? 'true' : 'false' ?>" data-scope-set="<?= htmlspecialchars($scopeEntity['key']) ?>">
                            <span class="entity-chip entity-chip--<?= htmlspecialchars($scopeEntity['key']) ?>"><?= htmlspecialchars($scopeEntity['short']) ?></span>
                            <span class="scope-option-name"><?= htmlspecialchars($scopeEntity['name']) ?></span>
                        </button>
                        <?php endforeach; ?>
                        <button type="button" class="scope-option<?= $scope['view'] === 'both' ? ' is-active' : '' ?>" role="menuitemradio"
                                aria-checked="<?= $scope['view'] === 'both' ? 'true' : 'false' ?>" data-scope-set="both">
                            <span class="scope-option-chips"><?php foreach ($scope['entities'] as $scopeEntity): ?><span class="entity-chip entity-chip--<?= htmlspecialchars($scopeEntity['key']) ?>"><?= htmlspecialchars($scopeEntity['short']) ?></span><?php endforeach; ?></span>
                            <span class="scope-option-name">Both</span>
                        </button>
                    </div>
                    <?php endif; ?>
                    <!-- Desktop only: folds the sidebar into the same icon rail tablets get -->
                    <button type="button" class="sidebar-collapse-btn" id="sidebarCollapseBtn"
                            aria-controls="sidebar" aria-expanded="true" aria-label="Collapse sidebar" title="Collapse sidebar">
                        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <rect x="3.5" y="4" width="17" height="16" rx="2.5"/><path d="M9.5 4v16"/><path class="sidebar-collapse-chevron" d="m15.5 10-2 2 2 2"/>
                        </svg>
                    </button>
                </div>

                <nav class="sidebar-nav">
                    <button type="button" class="toggle-btn nav-item active" data-view="workload" title="Home">
                        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M3.5 10.5 12 3.5l8.5 7" fill="none"/><path d="M5.5 9.2 12 3.9l6.5 5.3v10.3a1 1 0 0 1-1 1H14v-6h-4v6H6.5a1 1 0 0 1-1-1z"/>
                        </svg>
                        <span class="nav-label">Home</span>
                        <span class="toggle-badge nav-count nav-count--alert" id="workloadBadge" data-workload-badge hidden>0</span>
                    </button>
                    <button type="button" class="toggle-btn nav-item" data-view="projects" title="Projects">
                        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M8.5 7V5.5a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2V7"/><path d="M3 12.5h18"/>
                        </svg>
                        <span class="nav-label">Projects</span>
                    </button>
                    <?php if ($canCalendar): ?>
                    <button type="button" class="toggle-btn nav-item" data-view="calendar" title="Calendar">
                        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>
                        </svg>
                        <span class="nav-label">Calendar</span>
                        <!-- Invitations not answered yet (team-calendar.js) -->
                        <span class="toggle-badge nav-count nav-count--alert" data-calendar-badge title="Invitations to answer" hidden>0</span>
                    </button>
                    <?php endif; ?>
                    <?php if ($canFinance): ?>
                    <button type="button" class="toggle-btn nav-item" data-view="financials" title="Financials">
                        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M3.5 20.5h17"/><path d="m4.5 15.5 4.5-5 3.5 3 7-7.5"/><path d="M15 6h4.5v4.5"/>
                        </svg>
                        <span class="nav-label">Financials</span>
                    </button>
                    <button type="button" class="toggle-btn nav-item" data-view="insights" title="Insights">
                        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M4 20.5V13"/><path d="M9.5 20.5V8.5"/><path d="M15 20.5V11"/><path d="M20.5 20.5V4.5"/>
                        </svg>
                        <span class="nav-label">Insights</span>
                    </button>
                    <?php endif; ?>
                    <?php if ($canBookkeeping): ?>
                    <button type="button" class="toggle-btn nav-item" data-view="bookkeeping" title="Bookkeeping">
                        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M6 3.5h12a1 1 0 0 1 1 1V21l-2.5-1.6L14 21l-2-1.6L10 21l-2.5-1.6L5 21V4.5a1 1 0 0 1 1-1z"/><path d="M9 8.5h6M9 12.5h6"/>
                        </svg>
                        <span class="nav-label">Bookkeeping</span>
                    </button>
                    <?php endif; ?>
                    <!-- Network: the companies, their people, the map -->
                    <button type="button" class="toggle-btn nav-item" data-view="list" title="Network">
                        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="18.5" r="2.5"/><circle cx="19" cy="18.5" r="2.5"/><path d="M10.8 7.3 6.2 16.2M13.2 7.3l4.6 8.9M7.5 18.5h9"/>
                        </svg>
                        <span class="nav-label">Network</span>
                    </button>
                    <button type="button" class="toggle-btn nav-item" data-view="todos" title="To-dos">
                        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <rect x="3.5" y="3.5" width="17" height="17" rx="4"/><path d="m8.5 12 2.5 2.5 4.5-5"/>
                        </svg>
                        <span class="nav-label">To-dos</span>
                    </button>
                    <?php if ($quickAddEnabled): ?>
                    <button type="button" class="toggle-btn nav-item" data-view="compose" title="Quick add (test)">
                        <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M3.5 7h10M3.5 12h7M3.5 17h9"/><path d="M18 9.5v8M14 13.5h8"/>
                        </svg>
                        <span class="nav-label">Quick add</span>
                    </button>
                    <?php endif; ?>
                    <button type="button" class="toggle-btn nav-item" data-view="review" title="From Claude - waiting for review">
                        <!-- Claude's mark, filled: the outline style of the other icons would blur its rays -->
                        <svg class="nav-icon nav-icon--claude" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <path d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z"/>
                        </svg>
                        <span class="nav-label">From Claude</span>
                        <span class="toggle-badge nav-count nav-count--alert nav-count--claude" id="reviewBadge" data-review-badge hidden>0</span>
                    </button>
                </nav>

                <!-- The team, one click away from each person's workload -->
                <div class="sidebar-team" id="sidebarTeamWrap" hidden>
                    <div class="team-list" id="sidebarTeam" role="group" aria-label="Team"></div>
                </div>

                <div class="sidebar-foot">
                    <div class="user-chip-wrap">
                        <button type="button" class="user-chip" id="userChip"
                                title="Profile" aria-haspopup="dialog" aria-expanded="false">
                            <span class="user-chip-avatar" id="userChipAvatar"><?= htmlspecialchars(userInitials($currentUser['name'] ?? '')) ?></span>
                            <span class="user-chip-text">
                                <span class="user-chip-name"><?= htmlspecialchars($currentUser['name'] ?? '') ?></span>
                            </span>
                        </button>
                        <!-- Profile popover: your picture, your name, settings, sign out -->
                        <div class="profile-pop" id="profilePop" hidden role="dialog" aria-label="Your profile">
                            <div class="profile-pop-head">
                                <!-- The face is the way to the picture: click it for upload / remove. -->
                                <button type="button" class="profile-pop-face" id="profilePhotoToggle"
                                        aria-haspopup="menu" aria-expanded="false" aria-controls="profilePhotoMenu"
                                        title="Change profile picture" aria-label="Change profile picture">
                                    <span class="profile-pop-avatar" id="profilePopAvatar"><?= htmlspecialchars(userInitials($currentUser['name'] ?? '')) ?></span>
                                    <span class="profile-pop-face-cue" aria-hidden="true">
                                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                                            <path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2l1.5-2h6l1.5 2h2A1.5 1.5 0 0 1 20 8.5v9A1.5 1.5 0 0 1 18.5 19h-13A1.5 1.5 0 0 1 4 17.5z"/><circle cx="12" cy="12.5" r="3.2"/>
                                        </svg>
                                    </span>
                                </button>
                                <div class="profile-pop-info">
                                    <div class="profile-pop-name-row">
                                        <span class="profile-pop-name" id="profilePopName"><?= htmlspecialchars($currentUser['name'] ?? '') ?></span>
                                        <?php if (empty($currentUser['is_owner'])): ?>
                                        <button type="button" class="profile-pop-edit" id="profileNameEdit" title="Change your name" aria-label="Change your name">
                                            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                                <path d="M14.5 5.5l4 4"/><path d="M4 20l1-4.5L16 4.5a1.4 1.4 0 0 1 2 0l1.5 1.5a1.4 1.4 0 0 1 0 2L8.5 19z"/>
                                            </svg>
                                        </button>
                                        <?php endif; ?>
                                    </div>
                                </div>

                                <!-- What can be done with the picture -->
                                <div class="profile-photo-menu" id="profilePhotoMenu" role="menu" hidden>
                                    <button type="button" class="profile-photo-item" id="profilePhotoBtn" role="menuitem">
                                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                            <path d="M12 15.5V4.5"/><path d="m7.5 9 4.5-4.5L16.5 9"/><path d="M4.5 15v3a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3"/>
                                        </svg>
                                        <span id="profilePhotoBtnLabel">Upload photo</span>
                                    </button>
                                    <button type="button" class="profile-photo-item is-danger" id="profileRemoveBtn" role="menuitem" hidden>
                                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                            <path d="M4.5 7h15"/><path d="M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2"/><path d="M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12"/>
                                        </svg>
                                        <span>Remove photo</span>
                                    </button>
                                </div>
                            </div>

                            <?php if (empty($currentUser['is_owner'])): ?>
                            <form class="profile-name-form" id="profileNameForm" autocomplete="off" hidden>
                                <input type="text" class="form-input" id="profileNameInput" maxlength="120" aria-label="Your name" required>
                                <div class="profile-name-actions">
                                    <button type="button" class="btn btn-secondary btn-small" id="profileNameCancel">Cancel</button>
                                    <button type="submit" class="btn btn-primary btn-small" id="profileNameSave">Save</button>
                                </div>
                            </form>
                            <?php endif; ?>
                            <input type="file" id="profilePhotoInput" accept="image/jpeg,image/png,image/gif,image/webp" hidden>

                            <!-- Settings that are rarely touched, out of the sidebar. -->
                            <div class="profile-pop-menu">
                                <?php if ($isAdmin): ?>
                                <button type="button" class="toggle-btn nav-item nav-item--quiet profile-pop-item" data-view="users" id="manageUsersBtn" title="Manage users">
                                    <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                        <rect x="3" y="4.5" width="18" height="15" rx="2.5"/><circle cx="9" cy="10.5" r="2.2"/><path d="M5.8 16c.5-1.5 1.7-2.4 3.2-2.4s2.7.9 3.2 2.4"/><path d="M15 10h3M15 13.5h3"/>
                                    </svg>
                                    <span class="nav-label">Users</span>
                                </button>
                                <!-- Everything that changed in the CRM. Used to be the Calendar tab. -->
                                <button type="button" class="toggle-btn nav-item nav-item--quiet profile-pop-item" data-view="log" id="openLogBtn" title="Log - what changed in the CRM">
                                    <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                        <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1"/><path d="M3.5 4.5v4h4"/><path d="M12 7.5V12l3 2"/>
                                    </svg>
                                    <span class="nav-label">Log</span>
                                </button>
                                <?php endif; ?>
                                <button type="button" class="nav-item nav-item--quiet theme-toggle-btn profile-pop-item" id="themeToggleBtn" aria-label="Switch to dark mode" title="Switch to dark mode">
                                    <span class="nav-label theme-toggle-label">Dark mode</span>
                                </button>
                                <a href="index.php?action=logout" class="nav-item nav-item--quiet profile-pop-item" title="Sign out">
                                    <svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                        <path d="M14.5 4H18a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3.5"/><path d="m10 16.5-4.5-4.5L10 7.5"/><path d="M5.5 12H15"/>
                                    </svg>
                                    <span class="nav-label">Sign out</span>
                                </a>
                            </div>
                        </div>
                    </div>
                </div>
            </aside>
            <div class="sidebar-scrim" id="sidebarScrim" hidden></div>

            <div class="app-body">
            <!-- Main Content -->
            <main class="app-main">
                <!-- My Work: everything assigned to one person -->
                <!-- My Work is the home tab, so it is the one the server renders
                     active. app.js switches to the device's remembered tab on
                     load if there is one. -->
                <div class="view-panel active" id="workloadView">
                    <div class="workload-wrap">
                        <div class="workload-head">
                            <div class="workload-person">
                                <span class="workload-person-face" id="workloadFace"></span>
                                <div class="workload-person-text">
                                    <h1 class="workload-title" id="workloadTitle">My Work</h1>
                                    <p class="workload-subtitle" id="workloadSummary">Nothing assigned yet</p>
                                </div>
                            </div>
                        </div>

                        <div class="workload-body" id="workloadBody"></div>
                    </div>
                </div>

                <!-- Quick add (test): one line of text becomes a to-do.
                     Filled in by assets/js/compose.js. -->
                <?php if ($quickAddEnabled): ?>
                <div class="view-panel" id="composeView">
                    <div class="compose-wrap">
                        <div class="view-head">
                            <div class="view-head-text">
                                <h1 class="view-title">Quick add</h1>
                                <p class="view-sub">Write it the way you would say it. What is missing is asked for one step at a time.</p>
                            </div>
                        </div>
                        <div class="compose-card" id="composeCard">
                            <div class="compose-field">
                                <div class="compose-backdrop" id="composeBackdrop" aria-hidden="true"></div>
                                <input type="text" class="compose-input" id="composeInput" autocomplete="off" spellcheck="false"
                                       placeholder="Create a new to-do…" aria-label="What do you want to create?">
                            </div>
                            <p class="compose-hint" id="composeHint"></p>
                            <div class="compose-trail" id="composeTrail" hidden></div>
                            <div class="compose-step" id="composeStep" hidden></div>
                        </div>
                    </div>
                </div>
                <?php endif; ?>

                <!-- Team calendar: everyone's calendars from the mail server (CalDAV),
                     docs/kalender-spec.md. Rendered by assets/js/team-calendar.js from
                     api/calendar.php, which has already removed what this person may
                     not see. Only for people with the calendar right. -->
                <?php if ($canCalendar): ?>
                <div class="view-panel" id="calendarView">
                    <div class="tcal" id="teamCalendar" data-tz="<?= htmlspecialchars(CALENDAR_TIMEZONE, ENT_QUOTES, 'UTF-8') ?>" data-can-edit="<?= $canCalendarEdit ? '1' : '0' ?>">
                        <div class="tcal-toolbar">
                            <div class="tcal-toolbar-left">
                                <h1 class="view-title tcal-title">Calendar</h1>
                                <div class="tcal-nav" role="group" aria-label="Move through the calendar">
                                    <button type="button" class="tcal-nav-btn tcal-nav-step" data-tcal="prev" title="Previous" aria-label="Previous">
                                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14.5 6-6 6 6 6"/></svg>
                                    </button>
                                    <button type="button" class="tcal-nav-btn" data-tcal="today">Today</button>
                                    <button type="button" class="tcal-nav-btn tcal-nav-step" data-tcal="next" title="Next" aria-label="Next">
                                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9.5 6 6 6-6 6"/></svg>
                                    </button>
                                </div>
                                <h2 class="tcal-date" id="tcalDate"></h2>
                                <div class="tcal-sync" id="tcalSync"></div>
                            </div>
                            <div class="tcal-toolbar-right">
                                <!-- Whose calendars: their faces at a glance, the list on a click -->
                                <div class="tcal-who">
                                    <button type="button" class="tcal-who-btn" data-tcal="who" aria-haspopup="true" aria-expanded="false" aria-controls="tcalPeople" title="Whose calendars to show">
                                        <span class="tcal-who-faces" id="tcalWhoFaces"></span>
                                        <svg class="tcal-who-chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6.5 9.5 5.5 5.5 5.5-5.5"/></svg>
                                    </button>
                                    <div class="tcal-who-menu" id="tcalPeople" role="group" aria-label="Whose calendars to show" hidden></div>
                                </div>
                                <div class="tcal-mode" role="group" aria-label="View">
                                    <button type="button" class="tcal-mode-btn is-active" data-tcal-mode="day" aria-pressed="true">Day</button>
                                    <button type="button" class="tcal-mode-btn" data-tcal-mode="week" aria-pressed="false">Week</button>
                                </div>
                                <button type="button" class="btn btn-icon tcal-invites-btn" data-tcal="invites" aria-expanded="false" title="Invitations to answer" aria-label="Invitations to answer" hidden>
                                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 13.5 6 6.2A1.5 1.5 0 0 1 7.4 5h9.2A1.5 1.5 0 0 1 18 6.2l2.5 7.3V18a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18z"/><path d="M3.5 13.5H8l1.5 2.5h5l1.5-2.5h4.5"/></svg>
                                    <span class="tcal-invites-count" data-calendar-badge>0</span>
                                </button>
                                <button type="button" class="btn btn-icon tcal-search-btn" data-tcal="search" aria-expanded="false" aria-controls="tcalSearch" title="Search appointments" aria-label="Search appointments">
                                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.4-4.4"/></svg>
                                </button>
                                <button type="button" class="btn btn-icon tcal-free-btn" data-tcal="free" aria-expanded="false" aria-controls="tcalFree" title="Find a free slot" aria-label="Find a free slot">
                                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11V6.5A1.5 1.5 0 0 0 18.5 5h-13A1.5 1.5 0 0 0 4 6.5v12A1.5 1.5 0 0 0 5.5 20H11"/><path d="M4 10h16M8.5 3v4M15.5 3v4"/><circle cx="16.5" cy="16.5" r="3"/><path d="m21 21-2.4-2.4"/></svg>
                                </button>
                                <button type="button" class="btn btn-primary btn-add tcal-new-btn" data-tcal="new" title="New appointment" aria-label="New appointment" hidden>
                                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                                </button>
                                <button type="button" class="btn btn-icon tcal-settings-btn" data-tcal="settings" title="Calendar settings" aria-label="Calendar settings" hidden>
                                    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg>
                                </button>
                            </div>
                        </div>
                        <div class="tcal-search" id="tcalSearch" role="search" hidden>
                            <svg class="tcal-search-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.4-4.4"/></svg>
                            <input type="search" class="tcal-search-input" id="tcalSearchInput" placeholder="Title, person, project, contact…" aria-label="Search appointments" autocomplete="off" maxlength="100">
                            <button type="button" class="tcal-search-close" data-tcal="search-close" title="Close search" aria-label="Close search">&times;</button>
                        </div>
                        <div class="tcal-free" id="tcalFree" hidden></div>
                        <div class="tcal-body" id="tcalBody"></div>
                    </div>
                    <div class="tcal-drawer-scrim" id="tcalScrim" hidden></div>
                    <aside class="tcal-drawer" id="tcalSettings" role="dialog" aria-label="Calendar settings" hidden></aside>
                </div>
                <?php endif; ?>

                <!-- Log: everything that changed in the CRM - notes, to-dos and
                     changes to contacts and projects - as a list by day, newest
                     first. Admins only, opened from the profile menu. It used to
                     be the Calendar tab, which is why its parts are still cal*. -->
                <?php if ($isAdmin): ?>
                <div class="view-panel" id="logView">
                    <div class="calendar-toolbar">
                        <div class="calendar-toolbar-left">
                            <h1 class="view-title calendar-page-title">Log</h1>
                        </div>
                    </div>
                    <div class="calendar-filters" id="calendarFilters">
                        <div class="calendar-search-box">
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="cal-search-icon"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.4-4.4"/></svg>
                            <input type="text" id="calSearchInput" placeholder="Search names, companies, projects or to-dos..." class="cal-search-input">
                        </div>
                        <div class="calendar-tag-filter">
                            <select id="calTagFilter" class="form-select">
                                <option value="">All tags</option>
                            </select>
                        </div>
                        <button type="button" class="btn btn-icon calendar-filter-toggle-btn" id="calFilterToggle" title="Filter">
                            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M7 12h10M10 17h4"/></svg>
                        </button>
                    </div>
                    <div class="calendar-body" id="calendarBody">
                        <!-- The list by day, drawn by app.js (renderCalendar) -->
                    </div>
                </div>
                <?php endif; ?>

                <!-- Bookkeeping View -->
                <!-- From Claude: everything the MCP API proposed, waiting for a person.
                     Filled in by review.js. -->
                <?php if ($isAdmin): ?>
                <!-- Users (admins only): invite people, roles, access, and who may
                     use which feature. Drawn by assets/js/users.js. -->
                <div class="view-panel" id="usersView">
                    <div class="view-head">
                        <div class="view-head-text">
                            <h1 class="view-title">Users</h1>
                        </div>
                        <!-- Inviting somebody is the occasional job here: its form opens from this. -->
                        <button type="button" class="btn btn-primary btn-add" id="inviteToggleBtn" title="Invite someone" aria-label="Invite someone" aria-expanded="false" aria-controls="usersInvite">
                            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                        </button>
                    </div>
                    <div class="users-page">
                        <!-- Invite -->
                        <div class="users-invite" id="usersInvite" hidden>
                            <form class="users-invite-form" id="inviteUserForm" autocomplete="off">
                                <div class="users-invite-fields">
                                    <input type="text" id="inviteName" class="form-input" placeholder="Name" maxlength="120" required>
                                    <input type="email" id="inviteEmail" class="form-input" placeholder="Email" maxlength="255" required>
                                    <select id="inviteRole" class="form-select">
                                        <option value="member">Member</option>
                                        <option value="admin">Admin</option>
                                    </select>
                                    <button type="submit" class="btn btn-primary" id="inviteSubmitBtn">
                                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="8" r="3.5"/><path d="M3.5 20c0-3.6 2.9-6.5 6.5-6.5 1.6 0 3 .5 4.2 1.4"/><path d="M18.5 13v6M15.5 16h6"/></svg>
                                        Invite
                                    </button>
                                </div>
                            </form>
                        </div>

                        <!-- The generated link, shown after an invite or a resend -->
                        <div class="users-link-box" id="usersLinkBox" hidden>
                            <div class="users-link-head">
                                <span class="users-link-title" id="usersLinkTitle">Invite link</span>
                                <button type="button" class="users-link-dismiss" id="usersLinkDismiss" title="Dismiss">&times;</button>
                            </div>
                            <p class="users-link-note" id="usersLinkNote"></p>
                            <div class="users-link-row">
                                <input type="text" class="form-input" id="usersLinkInput" readonly>
                                <button type="button" class="btn btn-secondary" id="usersLinkCopy">Copy</button>
                            </div>
                        </div>

                        <!-- Account list -->
                        <div class="users-list" id="usersList"></div>
                    </div>
                </div>
                <?php endif; ?>

                <div class="view-panel" id="reviewView">
                    <div class="view-head">
                        <div class="view-head-text">
                            <h1 class="view-title">From Claude</h1>
                        </div>
                        <!-- Decide everything waiting at once (review.js decideAll) -->
                        <div class="review-bulk" id="reviewBulk" hidden>
                            <div class="review-bulk-progress" aria-hidden="true"><span class="review-bulk-bar" id="reviewBulkBar"></span></div>
                            <span class="review-bulk-status" id="reviewBulkStatus" role="status"></span>
                            <div class="review-bulk-actions">
                                <button type="button" class="btn btn-small btn-secondary review-bulk-btn review-decide--reject" data-review-bulk="reject">
                                    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>
                                    <span>Reject all</span>
                                </button>
                                <button type="button" class="btn btn-small btn-primary review-bulk-btn" data-review-bulk="accept">
                                    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>
                                    <span>Accept all</span>
                                </button>
                            </div>
                        </div>
                        <div class="segmented" role="tablist" aria-label="Show proposals">
                            <button type="button" class="segmented-btn active" data-review-tab="pending" role="tab" aria-selected="true">Waiting</button>
                            <button type="button" class="segmented-btn" data-review-tab="resolved" role="tab" aria-selected="false">History</button>
                        </div>
                    </div>
                    <div class="review-list" id="reviewList" aria-live="polite"></div>
                </div>

                <?php if ($canFinance): ?>
                <!-- Financials (the finance right): cash, costs and what is coming in.
                     Drawn by assets/js/financials.js; the arithmetic is in
                     assets/js/cashflow.js. -->
                <div class="view-panel" id="financialsView">
                    <div class="view-head fin-head">
                        <div class="view-head-text">
                            <h1 class="view-title">Financials</h1>
                            <!-- With both organisations in view: whose money (scope.js). -->
                            <div class="segmented money-pick" data-money-pick hidden></div>
                        </div>
                        <!-- Bank balance and months ahead (financials.js), and between
                             them the scenario the whole page plans with
                             (revenue-forecast-card.js). -->
                        <div class="fin-head-tools">
                            <div class="fin-head-own" id="finHeadTools"></div>
                            <div class="fin-tool fin-scenario" id="finScenario"></div>
                        </div>
                    </div>
                    <!-- What "Adjust" in the header opens: under it, pushing the page down. -->
                    <div class="fin-adjust" id="finAdjust"></div>
                    <div class="fin-page" id="finPage" aria-busy="true">
                        <!-- The revenue forecast (revenue-forecast-card.js). -->
                        <section class="rf-card" id="finForecast" aria-label="Revenue forecast" aria-busy="true"></section>
                        <div class="fin-kpis" id="finKpis"></div>
                        <div id="finAlerts"></div>
                        <section class="fin-card fin-chart-card" id="finChart" aria-label="Cashflow"></section>
                        <!-- Our own invoices, read from Bookkeeping's files (invoice-list.js). -->
                        <section class="fin-card" id="finInvoices" aria-label="Invoices" hidden></section>
                        <!-- Loans we owe: lender, dates, rate and the interest so far. -->
                        <section class="fin-card" id="finDebts" aria-label="Debts"></section>
                        <!-- Month by month: the detail behind the chart, last on the page. -->
                        <section class="fin-card" id="finMonths" aria-label="Month by month"></section>
                    </div>
                    <!-- The costs, opened from the "Fixed costs" figure: a sheet like
                         a project's, where they are added and edited (financials.js). -->
                </div>
                <?php endif; ?>

                <?php if ($canFinance): ?>
                <!-- Insights (the finance right): how the company developed, from history
                     only - Overview, Sales, Customers. Drawn by assets/js/insights.js,
                     the figures from assets/js/insights-calc.js. -->
                <div class="view-panel" id="insightsView">
                    <div class="view-head ins-top">
                        <div class="view-head-text">
                            <h1 class="view-title">Insights</h1>
                            <!-- With both organisations in view: whose figures, the same choice as Financials (scope.js). -->
                            <div class="segmented money-pick" data-money-pick hidden></div>
                        </div>
                        <div class="ins-tools" id="insTools"></div>
                    </div>
                    <div class="ins-page" id="insPage" aria-busy="true"></div>
                </div>
                <?php endif; ?>

                <?php if ($canBookkeeping): ?>
                <div class="view-panel" id="bookkeepingView">
                    <!-- One toolbar, the page title at its start. The date tools that used to occupy a bar of
                         their own are behind the Select button: they tick rows by
                         month or range, which is an occasional job, not something
                         that needs permanent screen space. -->
                    <header class="bk-bar">
                        <div class="bk-bar-lead">
                            <h1 class="view-title bk-bar-title">Bookkeeping</h1>
                            <div class="segmented money-pick" data-money-pick hidden></div>
                            <span class="view-count bk-row-count" id="bkRowCount" hidden>0 entries</span>
                            <!-- Invoices in the drop zone that fit a row without a PDF
                                 (bookkeeping.js); opens the list to assign them all. -->
                            <button type="button" class="bk-match-pill" id="bkMatchPill" title="Invoices in the drop zone that fit an entry" hidden>
                                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13.5a3.5 3.5 0 0 0 5 0l3-3a3.5 3.5 0 0 0-5-5l-.8.8"/><path d="M14 10.5a3.5 3.5 0 0 0-5 0l-3 3a3.5 3.5 0 0 0 5 5l.8-.8"/></svg>
                                <span id="bkMatchPillLabel"></span>
                            </button>
                        </div>

                        <div class="bk-bar-tools">
                            <div class="bk-search">
                                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="bk-search-icon" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.4-4.4"/></svg>
                                <input type="text" id="bkFilterInput" class="bk-search-input" placeholder="Search" aria-label="Search all columns">
                            </div>

                            <div class="bk-menu-wrap">
                                <button type="button" class="bk-btn bk-btn-icon" id="bkSelectToolsBtn"
                                        aria-haspopup="dialog" aria-expanded="false" aria-controls="bkSelectTools"
                                        title="Select rows by date">
                                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>
                                    <span class="sr-only">Select rows by date</span>
                                </button>

                                <div class="bk-menu" id="bkSelectTools" role="dialog" aria-label="Select rows by date" hidden>
                                    <p class="bk-menu-title">Select rows by date</p>

                                    <div class="bk-menu-section">
                                        <label class="bk-menu-label" for="bkSelectMonth">Month</label>
                                        <div class="bk-menu-row">
                                            <select id="bkSelectMonth" class="form-select"></select>
                                            <select id="bkSelectYear" class="form-select"></select>
                                        </div>
                                        <button type="button" class="bk-btn bk-btn-block" id="bkSelectMonthBtn">Select month</button>
                                    </div>

                                    <div class="bk-menu-sep"></div>

                                    <div class="bk-menu-section">
                                        <label class="bk-menu-label" for="bkSelectFrom">Date range</label>
                                        <div class="bk-menu-row">
                                            <input type="date" id="bkSelectFrom" class="form-input" aria-label="From">
                                            <span class="bk-menu-dash">&ndash;</span>
                                            <input type="date" id="bkSelectTo" class="form-input" aria-label="To">
                                        </div>
                                        <button type="button" class="bk-btn bk-btn-block" id="bkSelectRangeBtn">Select range</button>
                                    </div>
                                </div>
                            </div>

                            <button type="button" class="bk-btn bk-btn-primary bk-btn-icon" id="bkImportCsvBtn" title="Import bank statement (CSV)" aria-label="Import bank statement (CSV)">
                                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15.5V4.5"/><path d="m7.5 9 4.5-4.5L16.5 9"/><path d="M4.5 15v3a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3"/></svg>
                            </button>
                            <input type="file" id="bkCsvInput" accept=".csv,text/csv" hidden>
                        </div>
                    </header>

                    <div class="bk-body">
                        <div class="bk-table-wrap" id="bkTableWrap">
                            <div class="bk-table-inner" id="bkTableInner">
                                <!-- Table rendered by JS -->
                            </div>
                            <div class="bk-row-drop-pill" id="bkRowDropPill" aria-hidden="true">Drop PDF here</div>
                        </div>

                        <!-- Folded away into a narrow rail on request (bookkeeping.js
                             remembers it per browser); files can be dropped on the
                             rail too. -->
                        <aside class="bk-dropzone" id="bkDropzone">
                            <button type="button" class="bk-dropzone-rail" id="bkDropzoneExpand" title="Show the drop zone" aria-controls="bkDropzone" aria-expanded="false">
                                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3.5V8h4.5"/><path d="M9 13h6M9 16.5h4"/></svg>
                                <span class="bk-dropzone-rail-count" id="bkPoolRailCount"></span>
                            </button>
                            <div class="bk-dropzone-header">
                                <h3 class="bk-dropzone-title" title="Invoices parked here until their bank entry is imported. Drag one onto a row to assign it.">
                                    Drop Zone
                                    <span class="bk-pool-count" id="bkPoolCount">0 files</span>
                                </h3>
                                <button type="button" class="bk-icon-btn" id="bkPoolBrowseBtn" title="Upload PDFs" aria-label="Upload PDFs">
                                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15.5V4.5"/><path d="m7.5 9 4.5-4.5L16.5 9"/><path d="M4.5 15v3a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3"/></svg>
                                </button>
                                <button type="button" class="bk-icon-btn bk-dropzone-collapse" id="bkDropzoneCollapse" title="Fold the drop zone away" aria-controls="bkDropzone" aria-expanded="true">
                                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                        <path d="m13 6 6 6-6 6"/><path d="m6 6 6 6-6 6"/>
                                    </svg>
                                </button>
                            </div>
                            <p class="bk-pool-reading" id="bkPoolReading" hidden></p>
                            <div class="bk-pool-list" id="bkPoolList">
                                <!-- Unassigned PDFs rendered by JS -->
                            </div>
                            <input type="file" id="bkPoolInput" accept=".pdf,application/pdf" multiple hidden>
                        </aside>

                        <!-- Contextual action bar: floats over the table only while
                             rows are ticked, so the toolbar above stays uncluttered. -->
                        <div class="bk-selection-bar" id="bkSelectionBar">
                            <span class="bk-selection-count" id="bkSelectionCount"></span>
                            <span class="bk-selection-sep" aria-hidden="true"></span>
                            <button type="button" class="bk-sel-btn" id="bkAssignSelectedBtn" aria-haspopup="menu" aria-expanded="false" title="Hand the selected rows to somebody">
                                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-3.9 3.1-7 7-7s7 3.1 7 7"/></svg>
                                <span>Waiting on</span>
                            </button>
                            <button type="button" class="bk-sel-btn" id="bkNoPdfSelectedBtn">
                                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="3.5" y1="20.5" x2="20.5" y2="3.5"/>
                                </svg>
                                <span id="bkNoPdfSelectedLabel">No PDF needed</span>
                            </button>
                            <button type="button" class="bk-sel-btn" id="bkExcludeSelectedBtn">
                                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 3.5l17 17"/><path d="M10.6 6.1A10.6 10.6 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-2.6 3.3"/><path d="M6.6 7.6C4.1 9.2 2.5 12 2.5 12S6 18.5 12 18.5c1.6 0 3-.4 4.3-1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>
                                <span id="bkExcludeSelectedLabel">Exclude</span>
                            </button>
                            <span class="bk-selection-sep" aria-hidden="true"></span>
                            <button type="button" class="bk-sel-btn" id="bkExportSelectedBtn" title="Download all PDFs of the selected rows as a ZIP file">
                                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4.5v11"/><path d="m7.5 11 4.5 4.5 4.5-4.5"/><path d="M4.5 19.5h15"/></svg>
                                <span>Export PDFs</span>
                            </button>
                            <button type="button" class="bk-sel-btn bk-sel-btn-danger" id="bkDeleteSelectedBtn">
                                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 7h15"/><path d="M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2"/><path d="M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12"/></svg>
                                <span>Delete</span>
                            </button>
                            <button type="button" class="bk-sel-btn bk-sel-btn-plain" id="bkClearSelectionBtn">Done</button>
                        </div>
                    </div>
                </div>
                <?php endif; ?>

                <!-- List View -->
                <div class="view-panel" id="listView">
                    <!-- Title, search and actions in one row; the List/Map switch
                         is among the actions, as the map is a way of looking at
                         contacts, not a place of its own. -->
                    <div class="list-header">
                        <div class="list-header-top">
                            <div class="list-head-title">
                                <h1 class="view-title">Network</h1>
                            </div>
                            <div class="search-box">
                                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="search-icon"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.4-4.4"/></svg>
                                <input type="text" id="searchInput" placeholder="Search companies and people…" class="search-input">
                            </div>
                            <div class="list-header-actions">
                                <div class="segmented" role="tablist" aria-label="Show contacts as">
                                    <!-- Companies first; People is everyone in one list (contacts.js view) -->
                                    <button type="button" class="segmented-btn active" data-contacts-mode="companies" role="tab" aria-selected="true" title="Companies">
                                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="3.5" width="10" height="17" rx="1.5"/><path d="M14 9.5h4.5A1.5 1.5 0 0 1 20 11v9.5"/><path d="M3 20.5h18"/><path d="M7.5 7.5h3M7.5 11h3M7.5 14.5h3"/></svg>
                                        <span class="sr-only">Companies</span>
                                    </button>
                                    <button type="button" class="segmented-btn" data-contacts-mode="people" role="tab" aria-selected="false" title="People">
                                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-3.9 3.1-7 7-7s7 3.1 7 7"/></svg>
                                        <span class="sr-only">People</span>
                                    </button>
                                    <button type="button" class="segmented-btn" data-contacts-mode="map" id="contactsMapBtn" role="tab" aria-selected="false" title="Map">
                                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                            <path d="m9 4.5-5.5 2v13l5.5-2 6 2 5.5-2v-13l-5.5 2z"/><path d="M9 4.5v13M15 6.5v13"/>
                                        </svg>
                                        <span class="sr-only">Map</span>
                                    </button>
                                </div>
                                <button type="button" class="btn btn-icon list-filter-toggle" id="listFilterToggle" title="Filters">
                                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M7 12h10M10 17h4"/></svg>
                                </button>
                                <!-- Occasional: a quiet icon, out of the way -->
                                <button type="button" class="btn btn-icon btn-quiet" id="importExportBtn" title="Import / export" aria-label="Import / export">
                                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 4.5v12"/><path d="m4.5 13 3.5 3.5 3.5-3.5"/><path d="M16 19.5v-12"/><path d="m12.5 11 3.5-3.5 3.5 3.5"/></svg>
                                </button>
                                <button type="button" class="btn btn-primary btn-add" id="addContactBtn" title="New contact" aria-label="New contact">
                                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                                </button>
                            </div>
                        </div>
                        <div class="list-controls" id="listControls">
                            <!-- Group By Toggle -->
                            <!-- Companies: who they are to us, a product, the order -->
                            <div class="company-controls" id="companyControls">
                                <div class="segmented company-kind" role="group" aria-label="Show">
                                    <button type="button" class="segmented-btn active" data-company-kind="all">All</button>
                                    <button type="button" class="segmented-btn" data-company-kind="customers" title="Invoiced, or a project won">Customers</button>
                                    <button type="button" class="segmented-btn" data-company-kind="prospects" title="Open projects, nothing won yet">Prospects</button>
                                    <button type="button" class="segmented-btn" data-company-kind="quiet" title="Customers without a note for 90 days">Quiet</button>
                                    <button type="button" class="segmented-btn" data-company-kind="others" title="No project yet">Others</button>
                                </div>
                                <select id="companyProductFilter" class="form-select" aria-label="Product" data-product-select="any">
                                    <option value="">Any product</option>
                                </select>
                                <div class="sort-controls">
                                    <label for="companySortField">Sort:</label>
                                    <select id="companySortField" class="form-select">
                                        <option value="name">Name</option>
                                        <option value="revenue" data-admin>Revenue</option>
                                        <option value="pipeline">Forecast</option>
                                        <option value="last">Last note</option>
                                    </select>
                                </div>
                            </div>
                            <div class="group-toggle people-only">
                                <button type="button" class="group-btn active" data-group="people" title="Everyone in one list">
                                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-3.9 3.1-7 7-7s7 3.1 7 7"/></svg>
                                    <span>All</span>
                                </button>
                                <button type="button" class="group-btn" data-group="tags" title="Group by Tags">
                                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3a1.5 1.5 0 0 1 0 2.1l-6.6 6.6a1.5 1.5 0 0 1-2.1 0z"/><circle cx="8" cy="8" r="1.3"/></svg>
                                    <span>Tags</span>
                                </button>
                            </div>
                            <div class="sort-controls people-only">
                                <label>Sort:</label>
                                <select id="sortField" class="form-select">
                                    <option value="name">Name</option>
                                    <option value="company">Company</option>
                                    <option value="location">Location</option>
                                    <option value="created_at">Date Added</option>
                                </select>
                                <button type="button" id="sortOrderBtn" class="btn btn-icon" title="Toggle sort order">
                                    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" id="sortOrderIcon"><path d="m6 9.5 6 6 6-6"/></svg>
                                </button>
                            </div>
                        </div>
                    </div>
                    <!-- The pinned people: small cards above the list (app.js renderPinnedCards) -->
                    <div class="pinned-cards" id="pinnedContacts" hidden></div>
                    <div class="contacts-list" id="contactsList">
                        <!-- Contacts will be loaded here -->
                    </div>

                    <!-- Map mode. Kept as #mapView so the existing map code finds it. -->
                    <div class="contacts-map" id="mapView" hidden>
                        <div id="map"></div>
                    </div>
                </div>

                <!-- To-Do View -->
                <div class="view-panel" id="todoView">
                    <div class="list-header">
                        <div class="list-header-top">
                            <div class="list-head-title">
                                <h1 class="view-title">To-dos</h1>
                            </div>
                            <div class="search-box">
                                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="search-icon"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.4-4.4"/></svg>
                                <input type="text" id="searchTodosInput" placeholder="Search to-dos..." class="search-input">
                            </div>
                            <div class="list-header-actions">
                                <button type="button" class="btn btn-icon list-filter-toggle" id="todoFilterToggle" title="Filters">
                                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M7 12h10M10 17h4"/></svg>
                                </button>
                                <button type="button" class="btn btn-primary btn-add" id="addTodoBtn" title="New to-do" aria-label="New to-do">
                                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                                </button>
                            </div>
                        </div>
                        <div class="todo-controls list-controls" id="todoFilterControls">
                            <select id="todoAssignedFilter" class="form-select" title="Assigned to">
                                <option value="">Assigned to anyone</option>
                            </select>
                            <select id="todoContactFilter" class="form-select">
                                <option value="">All contacts</option>
                            </select>
                            <select id="todoProjectFilter" class="form-select">
                                <option value="">All projects</option>
                            </select>
                            <select id="todoStatusFilter" class="form-select">
                                <option value="open">Open</option>
                                <option value="completed">Completed</option>
                                <option value="all">All</option>
                            </select>
                            <select id="todoSort" class="form-select" title="Sort to-dos">
                                <option value="default">Sort: default</option>
                                <option value="priority_desc">Sort: priority, high first</option>
                                <option value="priority_asc">Sort: priority, low first</option>
                            </select>
                        </div>
                    </div>
                    <div class="todos-list" id="todosList">
                        <!-- To-dos will be loaded here -->
                    </div>
                </div>

                <!-- Projects View -->
                <div class="view-panel" id="projectsView" data-project-view="<?= htmlspecialchars($projectView) ?>">
                    <div class="list-header">
                        <div class="list-header-top">
                            <div class="list-head-title">
                                <h1 class="view-title">Projects</h1>
                            </div>
                            <div class="search-box">
                                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" class="search-icon"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.4-4.4"/></svg>
                                <input type="text" id="searchProjectsInput" placeholder="Search projects..." class="search-input">
                            </div>
                            <div class="list-header-actions">
                                <!-- Grouped by stage or by product; the other orders are under Filters -->
                                <div class="segmented project-group-switch" role="group" aria-label="Group projects by">
                                    <button type="button" class="segmented-btn active" data-project-group="stage" aria-pressed="true" title="Group by stage">Stage</button>
                                    <button type="button" class="segmented-btn" data-project-group="product" aria-pressed="false" title="Group by product">Product</button>
                                </div>
                                <!-- All projects across the months (project-timeline.js) -->
                                <button type="button" class="btn btn-icon" id="projectTimelineBtn" title="Timeline" aria-label="Timeline">
                                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M4 6.5h9M8 12h10M11 17.5h9"/></svg>
                                </button>
                                <button type="button" class="btn btn-icon list-filter-toggle" id="projectFilterToggle" title="View: cards or list, and the order" aria-label="View options">
                                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M7 12h10M10 17h4"/></svg>
                                </button>
                                <?php if ($meetingEnabled): ?>
                                <!-- Meeting assistant (test): assets/js/meeting.js. A secondary
                                     button with Claude's mark in its colour; "Add Project" stays
                                     the one primary action here. -->
                                <button type="button" class="btn btn-secondary meeting-start-btn" id="startMeetingBtn" title="Go through the projects with Claude">
                                    <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
                                        <path d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z"/>
                                    </svg>
                                    <span id="startMeetingLabel">Start meeting</span>
                                </button>
                                <?php endif; ?>
                                <button type="button" class="btn btn-primary btn-add" id="addProjectBtn" title="New project" aria-label="New project">
                                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                                </button>
                            </div>
                        </div>
                        <div class="list-controls" id="projectControls">
                                <!-- Cards or a list; kept per account (UserPrefs, app.js). With the order,
                                 behind the one view button: both are set once and left. -->
                                <div class="segmented project-view-switch" role="group" aria-label="Show projects as">
                                    <button type="button" class="segmented-btn<?= $projectView === 'cards' ? ' active' : '' ?>" data-project-view-btn="cards" aria-pressed="<?= $projectView === 'cards' ? 'true' : 'false' ?>" title="Cards">
                                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" aria-hidden="true">
                                            <rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>
                                        </svg>
                                        <span class="sr-only">Cards</span>
                                    </button>
                                    <button type="button" class="segmented-btn<?= $projectView === 'list' ? ' active' : '' ?>" data-project-view-btn="list" aria-pressed="<?= $projectView === 'list' ? 'true' : 'false' ?>" title="List">
                                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true">
                                            <path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>
                                        </svg>
                                        <span class="sr-only">List</span>
                                    </button>
                                </div>
                            <div class="sort-controls">
                                <label>Sort:</label>
                                <select id="projectSortField" class="form-select">
                                    <option value="name">Name</option>
                                    <option value="company">Company</option>
                                    <option value="start_date">Start</option>
                                    <option value="stage" selected>Stage</option>
                                    <option value="product">Product</option>
                                    <option value="success_chance">Chance</option>
                                </select>
                                <button type="button" id="projectSortOrderBtn" class="btn btn-icon" title="Toggle sort order">
                                    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" id="projectSortOrderIcon"><path d="m6 9.5 6 6 6-6"/></svg>
                                </button>
                            </div>
                        </div>
                    </div>
                    <div class="projects-list" id="projectsList">
                        <!-- Projects will be loaded here -->
                    </div>

                    <!-- Completed projects: out of the way, opened like the archived ones below -->
                    <details class="deleted-projects completed-projects" id="completedProjects" hidden>
                        <summary class="deleted-projects-head">
                            <span class="deleted-projects-title">Completed projects</span>
                            <span class="deleted-projects-count" id="completedProjectsCount">0</span>
                        </summary>
                        <div class="projects-list completed-projects-list" id="completedProjectsList"></div>
                    </details>

                    <!-- Archived projects: kept whole, restorable (ProjectArchive) -->
                    <details class="deleted-projects" id="deletedProjects" hidden>
                        <summary class="deleted-projects-head">
                            <span class="deleted-projects-title">Archived projects</span>
                            <span class="deleted-projects-count" id="deletedProjectsCount">0</span>
                        </summary>
                        <div class="deleted-projects-list" id="deletedProjectsList"></div>
                    </details>
                </div>
            </main>
            </div>

            <!--
                Phone tab bar: the four places people go most, plus "More",
                which slides the sidebar in as a drawer for everything else.
                "More" is deliberately not a .toggle-btn - it opens the drawer
                rather than switching to a view.
            -->
            <nav class="tabbar" aria-label="Main navigation">
                <button type="button" class="toggle-btn tab-item active" data-view="workload">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M3.5 10.5 12 3.5l8.5 7" fill="none"/><path d="M5.5 9.2 12 3.9l6.5 5.3v10.3a1 1 0 0 1-1 1H14v-6h-4v6H6.5a1 1 0 0 1-1-1z"/>
                    </svg>
                    <span>Home</span>
                    <span class="toggle-badge tab-badge" data-workload-badge hidden>0</span>
                </button>
                <button type="button" class="toggle-btn tab-item" data-view="projects">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M8.5 7V5.5a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2V7"/><path d="M3 12.5h18"/>
                    </svg>
                    <span>Projects</span>
                </button>
                <?php if ($canCalendar): ?>
                <button type="button" class="toggle-btn tab-item" data-view="calendar">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>
                    </svg>
                    <span>Calendar</span>
                    <span class="toggle-badge tab-badge" data-calendar-badge hidden>0</span>
                </button>
                <?php endif; ?>
                <button type="button" class="toggle-btn tab-item" data-view="review">
                    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <path d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z"/>
                        </svg>
                    <span>From Claude</span>
                    <span class="toggle-badge tab-badge tab-badge--claude" data-review-badge hidden>0</span>
                </button>
                <button type="button" class="tab-item" id="tabbarMoreBtn" aria-controls="sidebar" aria-expanded="false">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <circle cx="5.5" cy="12" r="1.25"/><circle cx="12" cy="12" r="1.25"/><circle cx="18.5" cy="12" r="1.25"/>
                    </svg>
                    <span>More</span>
                    <?php if (count($scope['entities']) > 1): ?>
                    <!-- Phones: whose data is on the page, always in sight. -->
                    <span class="tab-scope" aria-label="<?= htmlspecialchars($scopeLabel) ?>"><?php foreach ($scope['active'] as $scopeEntity): ?><span class="entity-chip entity-chip--<?= htmlspecialchars($scopeEntity) ?>"><?= htmlspecialchars(Rights::ENTITIES[$scopeEntity]['short']) ?></span><?php endforeach; ?></span>
                    <?php endif; ?>
                </button>
            </nav>
        </div>

        <!-- Contact Modal -->
        <!-- Contact Overview Modal -->
        <div class="modal" id="overviewModal">
            <div class="modal-backdrop"></div>
            <div class="modal-content modal-large">
                <div class="modal-header">
                    <div class="overview-header-info">
                        <div class="overview-title-info">
                            <h2 id="overviewName" data-ov="view"></h2>
                            <input type="text" id="contactEditName" class="form-input ov-edit-title" data-ov="edit" aria-label="Name" placeholder="Name" maxlength="255" required>
                            <p class="overview-company" id="overviewCompany" data-ov="view"></p>
                            <div class="autocomplete-wrapper ov-contact-company" data-ov="edit">
                                <input type="text" id="contactEditCompany" class="form-input ov-edit-sub" autocomplete="off" aria-label="Company" placeholder="Company" maxlength="255">
                                <div class="autocomplete-suggestions" id="contactEditCompanySuggestions"></div>
                            </div>
                        </div>
                    </div>
                    <!-- Who is responsible, then the actions, as icons -->
                    <div class="ov-head-actions">
                        <div class="ov-head-assignee" id="overviewAssignee"></div>
                        <!-- Pin: the contact as a small card above the contacts list -->
                        <button type="button" class="ov-icon-btn ov-pin-btn" id="pinContactBtn" data-ov="view" title="Pin" aria-label="Pin" aria-pressed="false">
                            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3.5h6"/><path d="M10 3.5v6l-3 3.5h10l-3-3.5v-6"/><path d="M12 13v7.5"/></svg>
                        </button>
                        <button type="button" class="ov-icon-btn" id="editContactBtn" data-ov="view" title="Edit" aria-label="Edit">
                            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 5.5l4 4"/><path d="M4 20l1-4.5L16 4.5a1.4 1.4 0 0 1 2 0l1.5 1.5a1.4 1.4 0 0 1 0 2L8.5 19z"/></svg>
                        </button>
                        <button type="button" class="ov-icon-btn ov-icon-danger ov-delete-btn" id="deleteContactBtn" data-ov="view" title="Delete" aria-label="Delete">
                            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 7h15"/><path d="M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2"/><path d="M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12"/></svg>
                        </button>
                        <button type="button" class="modal-close" id="closeOverviewModal" aria-label="Close">&times;</button>
                    </div>
                </div>
                <div class="modal-body overview-body">

                    <!-- Proposals from Claude about this contact (review.js) -->
                    <div class="review-record-slot" id="overviewReview" hidden></div>

                    <!-- The contact's details: a value while reading, its field while
                         editing, in the same place (app.js renderOverviewDetails). -->
                    <div class="overview-section">
                        <div class="overview-details ov-details-2" id="overviewDetails">
                            <div class="overview-detail-item">
                                <label class="detail-label" for="contactEditEmail">Email</label>
                                <span class="detail-value" id="overviewEmail" data-ov="view"></span>
                                <input type="email" id="contactEditEmail" class="form-input ov-field" data-ov="edit" autocomplete="off" maxlength="255">
                            </div>
                            <div class="overview-detail-item">
                                <label class="detail-label" for="contactEditPhone">Phone</label>
                                <span class="detail-value" id="overviewPhone" data-ov="view"></span>
                                <input type="tel" id="contactEditPhone" class="form-input ov-field" data-ov="edit" autocomplete="off" maxlength="50">
                            </div>
                            <div class="overview-detail-item">
                                <label class="detail-label" for="contactEditLocation">Location <span class="geocode-warning" id="overviewGeoWarning" title="This place could not be found on the map" hidden>(!)</span></label>
                                <span class="detail-value" id="overviewLocation" data-ov="view"></span>
                                <input type="text" id="contactEditLocation" class="form-input ov-field" data-ov="edit" placeholder="City, country" autocomplete="off" maxlength="255">
                            </div>
                            <div class="overview-detail-item">
                                <label class="detail-label" for="contactEditWebsite">Website</label>
                                <span class="detail-value" id="overviewWebsite" data-ov="view"></span>
                                <input type="text" id="contactEditWebsite" class="form-input ov-field" data-ov="edit" placeholder="www.example.com" autocomplete="off" maxlength="255">
                            </div>
                            <div class="overview-detail-item full-width">
                                <label class="detail-label" for="contactEditAddress">Address</label>
                                <span class="detail-value" id="overviewAddress" data-ov="view"></span>
                                <textarea id="contactEditAddress" class="form-input ov-field" data-ov="edit" rows="2" maxlength="1000"></textarea>
                            </div>
                        </div>
                    </div>

                    <div class="overview-section ov-section ov-text-section">
                        <label class="overview-section-title" for="contactEditNote">About</label>
                        <span class="detail-value" id="overviewNote" data-ov="view"></span>
                        <textarea id="contactEditNote" class="form-input ov-field" data-ov="edit" rows="3" placeholder="Who this is, how you know them"></textarea>
                    </div>

                    <!-- Tags: the field opens from "Add" (Enter adds, a suggestion too) -->
                    <div class="overview-section ov-section ov-saved-only">
                        <div class="ov-section-head">
                            <h3 class="overview-section-title">Tags</h3>
                            <button type="button" class="ov-add-btn" id="openContactTagBtn" aria-expanded="false" aria-controls="contactTagPicker">
                                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                                Add
                            </button>
                        </div>
                        <div class="ov-picker add-tag-form" id="contactTagPicker" hidden>
                            <div class="tag-input-wrapper">
                                <input type="text" id="newTagInput" class="form-input" placeholder="Find or create a tag…" autocomplete="off">
                                <div class="tag-suggestions" id="tagSuggestions"></div>
                            </div>
                            <button type="button" class="btn btn-secondary btn-small" id="addTagBtn">Add</button>
                        </div>
                        <div class="tags-container" id="contactTags">
                            <!-- Tags will be populated by JS -->
                        </div>
                    </div>

                    <!-- Related projects -->
                    <div class="overview-section ov-section ov-saved-only">
                        <div class="ov-section-head">
                            <h3 class="overview-section-title">Projects</h3>
                        </div>
                        <div class="contact-projects-list" id="contactProjects">
                            <!-- Projects will be populated by JS -->
                        </div>
                    </div>

                    <!-- The contact's to-dos -->
                    <div class="overview-section ov-section ov-saved-only">
                        <div class="ov-section-head">
                            <h3 class="overview-section-title">To-dos</h3>
                            <button type="button" class="ov-add-btn" id="addContactTodoBtn">
                                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                                New
                            </button>
                        </div>
                        <div class="ptodo-list" id="contactTodosList">
                            <!-- To-dos will be populated by JS -->
                        </div>
                    </div>

                    <?php if ($canCalendar): ?>
                    <!-- Appointments linked to this contact (team calendar,
                         assets/js/team-calendar.js renderLinked). -->
                    <div class="overview-section ov-section ov-saved-only">
                        <div class="ov-section-head">
                            <h3 class="overview-section-title">Appointments</h3>
                            <button type="button" class="ov-add-btn" data-tcal-new-for="contact" hidden>
                                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                                New
                            </button>
                        </div>
                        <div class="tcal-linked" id="contactAppointments"></div>
                    </div>
                    <?php endif; ?>

                    <!-- Notes, newest first; "Add note" opens the field -->
                    <div class="overview-section ov-section ov-saved-only">
                        <div class="ov-section-head">
                            <h3 class="overview-section-title">Notes</h3>
                            <button type="button" class="ov-add-btn" id="openContactNoteBtn" aria-expanded="false" aria-controls="contactNoteForm">
                                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                                New
                            </button>
                        </div>
                        <div class="add-note-form ov-note-form" id="contactNoteForm" hidden>
                            <textarea id="newNoteContent" class="form-input" placeholder="Write a note…" rows="3"></textarea>
                            <div class="ov-note-form-actions">
                                <button type="button" class="btn btn-secondary btn-small" id="cancelContactNoteBtn">Cancel</button>
                                <button type="button" class="btn btn-primary btn-small" id="addNoteBtn">Add note</button>
                            </div>
                        </div>
                        <div class="notes-timeline" id="notesTimeline">
                            <!-- Notes will be populated by JS -->
                        </div>
                    </div>
                    <!-- Who changed it last: at the end, asked only now and then -->
                    <p class="overview-edited ov-edited-foot" id="overviewEdited"></p>
                </div>
                <div class="modal-footer ov-footer">
                    <button type="button" class="btn btn-secondary" id="cancelContactEditBtn" data-ov="edit">Cancel</button>
                    <button type="button" class="btn btn-primary" id="saveContactEditBtn" data-ov="edit">Save</button>
                </div>
            </div>
        </div>

        <!-- Company sheet (assets/js/companies.js): the company with its
             figures, projects, contacts, invoices and every note filed under
             it. Reading and editing share one layout, as on the other sheets;
             the id stays companyNotesModal for the styles it shares. -->
        <div class="modal" id="companyNotesModal">
            <div class="modal-backdrop"></div>
            <div class="modal-content modal-large">
                <div class="modal-header">
                    <div class="overview-header-info">
                        <div class="overview-title-info">
                            <h2 id="companyNotesTitle" data-ov="view"></h2>
                            <input type="text" id="companyEditName" class="form-input ov-edit-title" data-ov="edit" aria-label="Company name" placeholder="Company name" maxlength="255">
                            <p class="overview-company" id="companySub" data-ov="view"></p>
                            <input type="text" id="companyEditWebsite" class="form-input ov-edit-sub" data-ov="edit" aria-label="Website" placeholder="Website" maxlength="255">
                        </div>
                    </div>
                    <div class="ov-head-actions">
                        <button type="button" class="ov-icon-btn" id="companyEditBtn" data-ov="view" title="Edit" aria-label="Edit">
                            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 5.5l4 4"/><path d="M4 20l1-4.5L16 4.5a1.4 1.4 0 0 1 2 0l1.5 1.5a1.4 1.4 0 0 1 0 2L8.5 19z"/></svg>
                        </button>
                        <button type="button" class="modal-close" id="closeCompanyNotesModal" aria-label="Close">&times;</button>
                    </div>
                </div>
                <div class="modal-body overview-body">
                    <div id="companyBody"></div>
                    <div class="overview-section ov-section" data-ov="view">
                        <h3 class="overview-section-title">Notes</h3>
                        <div class="notes-timeline" id="companyNotesTimeline"></div>
                    </div>
                </div>
                <div class="modal-footer ov-footer">
                    <button type="button" class="btn btn-secondary" id="closeCompanyNotesBtn" data-ov="view" hidden>Close</button>
                    <button type="button" class="btn btn-secondary" id="companyCancelBtn" data-ov="edit">Cancel</button>
                    <button type="button" class="btn btn-primary" id="companySaveBtn" data-ov="edit">Save</button>
                </div>
            </div>
        </div>

        <!-- Import/Export Modal -->
        <div class="modal" id="importExportModal">
            <div class="modal-backdrop"></div>
            <div class="modal-content imex-content" role="dialog" aria-modal="true" aria-labelledby="imexTitle">
                <div class="modal-header">
                    <h2 id="imexTitle">Import / export</h2>
                    <button type="button" class="modal-close" id="closeImportExportModal" aria-label="Close">&times;</button>
                </div>
                <div class="modal-body">
                    <!-- The drop zone is what most visits are for; the format is needed once. -->
                    <div class="file-upload-area" id="fileUploadArea">
                            <input type="file" id="importFileInput" accept=".xlsx,.xls" hidden>
                            <div class="upload-content">
                                <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15.5V4.5"/><path d="m7.5 9 4.5-4.5L16.5 9"/><path d="M4.5 15v3a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3"/></svg>
                                <p class="upload-text">Drop an Excel file or <span class="upload-link">browse</span></p>
                            </div>
                            <div class="upload-file-info" id="uploadFileInfo" style="display: none;">
                                <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3.5V8h4.5"/><path d="M9 13h6M9 16.5h4"/></svg>
                                <span class="file-name" id="uploadFileName"></span>
                                <button type="button" class="file-remove" id="removeFileBtn">&times;</button>
                            </div>
                        </div>
                    <details class="import-instructions">
                            <summary>File format</summary>
                            <p>Your Excel file should have these columns in the <strong>first row</strong> (header row):</p>
                            <div class="column-list">
                                <div class="column-item required">
                                    <span class="column-name">Name</span>
                                    <span class="column-badge">Required</span>
                                </div>
                                <div class="column-item">
                                    <span class="column-name">Company</span>
                                    <span class="column-desc">Company or organization</span>
                                </div>
                                <div class="column-item">
                                    <span class="column-name">Location</span>
                                    <span class="column-desc">City or address (for map)</span>
                                </div>
                                <div class="column-item">
                                    <span class="column-name">Email</span>
                                    <span class="column-desc">Email address</span>
                                </div>
                                <div class="column-item">
                                    <span class="column-name">Phone</span>
                                    <span class="column-desc">Phone number</span>
                                </div>
                                <div class="column-item">
                                    <span class="column-name">Website</span>
                                    <span class="column-desc">Website URL</span>
                                </div>
                                <div class="column-item">
                                    <span class="column-name">Address</span>
                                    <span class="column-desc">Full postal address</span>
                                </div>
                                <div class="column-item">
                                    <span class="column-name">Note</span>
                                    <span class="column-desc">Additional notes</span>
                                </div>
                            </div>
                            <div class="import-tips">
                                <p><strong>Tips:</strong></p>
                                <ul>
                                    <li>Column order doesn't matter - headers are matched by name</li>
                                    <li>Empty cells are allowed and will be skipped</li>
                                    <li>Rows without a name will be skipped</li>
                                    <li>German column names are also supported (Firma, Telefon, etc.)</li>
                                </ul>
                            </div>
                            <button type="button" class="btn btn-secondary btn-small" id="downloadTemplateBtn">
                                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3.5V8h4.5"/><path d="M9 13h6M9 16.5h4"/></svg>
                                Download template
                            </button>
                        </details>
                    <div class="import-results" id="importResults" style="display: none;">
                            <div class="import-progress" id="importProgress">
                                <div class="spinner"></div>
                                <span>Importing contacts...</span>
                            </div>
                            <div class="import-success" id="importSuccess" style="display: none;">
                                <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>
                                <span id="importSuccessText"></span>
                            </div>
                            <div class="import-errors" id="importErrors" style="display: none;">
                                <h4>Import errors</h4>
                                <ul id="importErrorList"></ul>
                            </div>
                        </div>
                </div>
                <div class="modal-footer imex-footer">
                    <button type="button" class="btn btn-secondary" id="exportBtn" title="All contacts as an Excel file">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.5v11"/><path d="m7.5 11 4.5 4.5 4.5-4.5"/><path d="M4.5 19.5h15"/></svg>
                        Export all
                    </button>
                    <button type="button" id="closeImportExportBtn" hidden></button>
                    <button type="button" class="btn btn-primary" id="importBtn" disabled>Import</button>
                </div>
            </div>
        </div>

        <!-- Project Overview Modal.
             Reading and editing share one layout: in edit mode (.is-editing)
             each fact swaps its value for a field in the same place, so the
             sheet does not jump to another form. [data-ov="view"] shows only
             while reading, [data-ov="edit"] only while editing. A new project
             is the same sheet in edit mode (.is-new), without the sections
             that need a saved project. -->
        <!-- The projects on a timeline (project-timeline.js). Before the project
             sheet, so a project opened from it comes up on top. -->
        <div class="modal ptl-modal" id="projectTimelineModal">
            <div class="modal-backdrop" data-ptl-close></div>
            <div class="modal-content ptl-content" role="dialog" aria-modal="true" aria-labelledby="ptlTitle">
                <div class="modal-header">
                    <h2 id="ptlTitle">Timeline</h2>
                    <div class="ptl-head-actions">
                        <div class="segmented" role="group" aria-label="Colour bars by">
                            <button type="button" class="segmented-btn active" data-ptl-color="stage" aria-pressed="true" title="Colour by stage">Stage</button>
                            <button type="button" class="segmented-btn" data-ptl-color="product" aria-pressed="false" title="Colour by product">Product</button>
                        </div>
                        <button type="button" class="modal-close" data-ptl-close aria-label="Close">&times;</button>
                    </div>
                </div>
                <div class="ptl-scroll"></div>
            </div>
        </div>

        <div class="modal" id="projectOverviewModal">
            <div class="modal-backdrop"></div>
            <div class="modal-content modal-large">
                <div class="modal-header">
                    <div class="overview-header-info">
                        <div class="overview-title-info">
                            <h2 id="projectOverviewName" data-ov="view">Project Name</h2>
                            <input type="text" id="projectEditName" class="form-input ov-edit-title" data-ov="edit" aria-label="Project name" placeholder="Project name" required>
                            <!-- Whose project (scope.js) and its companies, on one line -->
                            <div class="overview-sub" data-ov="view">
                                <span class="overview-entity" id="projectOverviewEntity" hidden></span>
                                <p class="overview-company" id="projectOverviewCompany" data-ov="view"></p>
                                <span class="readonly-note" id="projectOverviewReadOnly" hidden>Read only</span>
                            </div>
                            <!-- One or more companies: chips, and a field to find or add one -->
                            <div class="autocomplete-wrapper ov-edit-company ov-company-picker" data-ov="edit">
                                <div class="ov-company-chips" id="projectEditCompanyChips"></div>
                                <input type="text" id="projectEditCompany" class="form-input" autocomplete="off" placeholder="Company" aria-label="Add a company">
                                <div class="autocomplete-suggestions" id="projectEditCompanySuggestions"></div>
                            </div>
                            <!-- Whose project, while editing: the company's or the association's (scope.js) -->
                            <div class="segmented entity-pick" id="projectEditEntity" data-ov="edit" role="radiogroup" aria-label="Whose project" hidden></div>
                        </div>
                    </div>
                    <div class="ov-head-actions">
                        <div class="ov-head-assignee" id="projectOverviewAssignee"></div>
                        <button type="button" class="ov-icon-btn" id="editProjectBtn" data-ov="view" title="Edit" aria-label="Edit">
                            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 5.5l4 4"/><path d="M4 20l1-4.5L16 4.5a1.4 1.4 0 0 1 2 0l1.5 1.5a1.4 1.4 0 0 1 0 2L8.5 19z"/></svg>
                        </button>
                        <button type="button" class="ov-icon-btn ov-icon-danger ov-delete-btn" id="deleteProjectOverviewBtn" data-ov="view" title="Archive" aria-label="Archive">
                            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4" width="17" height="4.5" rx="1"/><path d="M5 8.5V19a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19V8.5"/><path d="M10 12.5h4"/></svg>
                        </button>
                        <button type="button" class="modal-close" id="closeProjectOverviewModal" aria-label="Close">&times;</button>
                    </div>
                </div>
                <div class="modal-body overview-body">

                    <!-- Proposals from Claude about this project (review.js) -->
                    <div class="review-record-slot" id="projectOverviewReview" hidden></div>

                    <!-- The facts, three to a row: where it stands (stage,
                         product, chance), then time and money (start, end,
                         budget). Reading shows each value where its field is
                         when editing. -->
                    <div class="overview-section">
                        <div class="overview-details">
                            <div class="overview-detail-item">
                                <label class="detail-label" for="projectEditStage">Stage</label>
                                <span class="detail-value" id="projectOverviewStage" data-ov="view"></span>
                                <select id="projectEditStage" class="form-select ov-field" data-ov="edit">
                                    <option value="Complete">Complete</option>
                                    <option value="In Progress">In progress</option>
                                    <option value="Proposal">Proposal</option>
                                    <option value="Negotiation">Negotiation</option>
                                    <option value="Lead">Lead</option>
                                </select>
                            </div>
                            <div class="overview-detail-item">
                                <label class="detail-label" for="projectEditProduct">Product</label>
                                <span class="detail-value" id="projectOverviewProduct" data-ov="view"></span>
                                <!-- Filled from the products (products.js); "New product…" last -->
                                <select id="projectEditProduct" class="form-select ov-field" data-ov="edit" data-product-select="none new">
                                    <option value="">None</option>
                                </select>
                            </div>
                            <div class="overview-detail-item">
                                <label class="detail-label" for="projectEditSuccessChance">Chance</label>
                                <span class="detail-value" id="projectOverviewSuccessChance" data-ov="view"></span>
                                <div class="ov-field-box" data-ov="edit">
                                    <input type="number" id="projectEditSuccessChance" class="form-input ov-field" min="0" max="100" placeholder="0–100">
                                    <span class="ov-field-unit" aria-hidden="true">%</span>
                                </div>
                            </div>
                            <div class="overview-detail-item">
                                <label class="detail-label" for="projectEditStartDate">Start</label>
                                <span class="detail-value" id="projectOverviewStartDate" data-ov="view"></span>
                                <input type="date" id="projectEditStartDate" class="form-input ov-field" data-ov="edit" required>
                            </div>
                            <div class="overview-detail-item">
                                <label class="detail-label" for="projectEditEstCompletion">End</label>
                                <span class="detail-value" id="projectOverviewEstCompletion" data-ov="view"></span>
                                <input type="date" id="projectEditEstCompletion" class="form-input ov-field" data-ov="edit">
                            </div>
                            <div class="overview-detail-item ov-span-2">
                                <label class="detail-label" for="projectEditBudgetMin">Budget</label>
                                <span class="detail-value" id="projectOverviewBudget" data-ov="view"></span>
                                <!-- "3 expected payments", what is still open (project-payments.js) -->
                                <div class="ppay-summary" id="projectOverviewPayments" data-ov="view" hidden></div>
                                <div class="ov-field-pair ov-field-box" data-ov="edit">
                                    <input type="text" id="projectEditBudgetMin" class="form-input ov-field" data-amount inputmode="decimal" autocomplete="off" placeholder="Min" aria-label="Budget min">
                                    <span class="ov-field-sep" aria-hidden="true">–</span>
                                    <input type="text" id="projectEditBudgetMax" class="form-input ov-field" data-amount inputmode="decimal" autocomplete="off" placeholder="Max" aria-label="Budget max">
                                    <span class="ov-field-unit" aria-hidden="true">€</span>
                                </div>
                            </div>
                            <!-- Expected payments while reading (opened from the budget) -->
                            <div class="overview-detail-item full-width ppay-panel" id="projectOverviewPaymentsList" data-ov="view" hidden></div>
                        </div>
                    </div>

                    <!-- The project's own invoices (project-payments.js), for whoever
                         may see Financials: each with its status, opening its PDF. -->
                    <div class="overview-section ov-section pinv-section" id="projectOverviewInvoices" data-ov="view" hidden></div>

                    <!-- Expected payments while editing (project-payments.js); the
                         partial / in full switch sits on the right of the heading. -->
                    <div class="overview-section ov-section ppay-section" data-ov="edit">
                        <h3 class="overview-section-title" id="projectPaymentsLabel">Payments</h3>
                        <div class="ppay-editor" id="projectPaymentsEditor" role="group" aria-labelledby="projectPaymentsLabel"></div>
                    </div>

                    <div class="overview-section ov-section ov-text-section">
                        <label class="overview-section-title" for="projectEditDescription">Description</label>
                        <span class="detail-value" id="projectOverviewDescription" data-ov="view"></span>
                        <textarea id="projectEditDescription" class="form-input ov-field" data-ov="edit" rows="3" placeholder="What the project is about" required></textarea>
                        <?php if ($summaryEnabled): ?>
                        <!-- Claude's summary of the description and all notes,
                             kept up to date by assets/js/project-summary.js -->
                        <div class="overview-detail-item ov-claude-summary" id="projectSummaryItem" data-ov="view" hidden></div>
                        <?php endif; ?>
                    </div>

                    <!-- How its chance and stage developed (assets/js/project-history.js) -->
                    <div class="overview-section ov-section" id="projectHistorySection" data-ov="view" hidden>
                        <h3 class="overview-section-title">History</h3>
                        <div data-history-body></div>
                    </div>

                    <!-- Tags: hidden on projects for now (contacts keep theirs).
                         Remove "hidden" to bring them back; app.js still fills it. -->
                    <div class="overview-section ov-section" id="projectTagsSection" hidden>
                        <div class="ov-section-head">
                            <h3 class="overview-section-title">Tags</h3>
                            <button type="button" class="ov-add-btn" id="addProjectTagBtn" aria-expanded="false" aria-controls="projectTagPicker">
                                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                                Add
                            </button>
                        </div>
                        <div class="ov-picker tag-input-wrapper" id="projectTagPicker" hidden>
                            <input type="text" id="newProjectTagInput" class="form-input" placeholder="Find or create a tag…" autocomplete="off">
                            <div class="tag-suggestions" id="projectTagSuggestions"></div>
                        </div>
                        <div class="tags-container" id="projectTags">
                            <!-- Tags will be populated by JS -->
                        </div>
                    </div>

                    <!-- Assigned Contacts Section -->
                    <div class="overview-section ov-section" data-empty-section="Contact" data-empty-list="projectContacts">
                        <div class="ov-section-head">
                            <h3 class="overview-section-title">Contacts</h3>
                            <button type="button" class="ov-add-btn" id="addProjectContactBtn" aria-expanded="false" aria-controls="projectContactPicker">
                                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                                Add
                            </button>
                        </div>
                        <div class="ov-picker tag-input-wrapper" id="projectContactPicker" hidden>
                            <input type="text" id="newProjectContactInput" class="form-input" placeholder="Search contacts…" autocomplete="off">
                            <div class="contact-suggestions" id="projectContactSuggestions"></div>
                        </div>
                        <div class="project-contacts-list" id="projectContacts">
                            <!-- Contacts will be populated by JS -->
                        </div>
                    </div>

                    <!-- Project To-Dos Section: open ones only, one line each
                         until opened. -->
                    <div class="overview-section ov-section" data-empty-section="To-do" data-empty-list="projectTodosList">
                        <div class="ov-section-head">
                            <h3 class="overview-section-title">To-dos</h3>
                            <button type="button" class="ov-add-btn" id="addProjectTodoBtn">
                                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                                New
                            </button>
                        </div>
                        <div class="ptodo-list" id="projectTodosList">
                            <!-- Project to-dos will be populated by JS -->
                        </div>
                    </div>

                    <?php if ($canCalendar): ?>
                    <!-- Appointments linked to this project (team calendar,
                         assets/js/team-calendar.js renderLinked). -->
                    <div class="overview-section ov-section" data-empty-section="Appointment" data-empty-list="projectAppointments">
                        <div class="ov-section-head">
                            <h3 class="overview-section-title">Appointments</h3>
                            <button type="button" class="ov-add-btn" data-tcal-new-for="project" hidden>
                                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                                New
                            </button>
                        </div>
                        <div class="tcal-linked" id="projectAppointments"></div>
                    </div>
                    <?php endif; ?>

                    <!-- Project Documents Section (assets/js/documents.js).
                         Dragging files over the sheet shows one drop target
                         per label, so a file is labelled as it is added. -->
                    <div class="overview-section ov-section" id="projectDocuments" data-empty-section="Document" data-empty-list="projectDocumentsList">
                        <h3 class="overview-section-title">
                            Documents
                            <span class="pdoc-count" id="projectDocumentsCount" hidden></span>
                        </h3>
                        <div class="pdoc-list" id="projectDocumentsList" aria-live="polite">
                            <!-- Documents will be populated by JS -->
                        </div>
                        <div class="pdoc-add" id="projectDocumentsAdd">
                            <!-- One button per label, rendered by JS -->
                        </div>
                        <input type="file" id="projectDocumentsInput" multiple hidden>
                    </div>

                    <!-- Project Notes Section -->
                    <div class="overview-section ov-section" data-empty-section="Note" data-empty-list="projectNotesTimeline">
                        <div class="ov-section-head">
                            <h3 class="overview-section-title">Notes</h3>
                            <button type="button" class="ov-add-btn" id="openProjectNoteFormBtn" aria-expanded="false" aria-controls="projectNoteForm">
                                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                                New
                            </button>
                        </div>
                        <div class="add-note-form ov-note-form" id="projectNoteForm" hidden>
                            <textarea id="newProjectNoteContent" class="form-input" placeholder="Write a note…" rows="3"></textarea>
                            <div class="ov-note-form-actions">
                                <button type="button" class="btn btn-secondary btn-small" id="cancelProjectNoteBtn">Cancel</button>
                                <button type="button" class="btn btn-primary btn-small" id="addProjectNoteBtn">Add Note</button>
                            </div>
                        </div>
                        <div class="notes-timeline" id="projectNotesTimeline">
                            <!-- Project notes will be populated by JS -->
                        </div>
                    </div>
                    <!-- The sections with nothing in them yet stay out of the way;
                         each is one click from here (app.js syncProjectSections). -->
                    <div class="ov-add-bar" id="projectAddBar" hidden></div>
                    <!-- Who changed it last: at the end, asked only now and then -->
                    <p class="overview-edited ov-edited-foot" id="projectOverviewEdited"></p>
                </div>
                <div class="modal-footer ov-footer">
                    <button type="button" class="btn btn-secondary" id="cancelProjectEditBtn" data-ov="edit">Cancel</button>
                    <button type="button" class="btn btn-primary" id="saveProjectEditBtn" data-ov="edit">Save</button>
                </div>
            </div>
        </div>

        <!-- To-Do Sheet: what a to-do is about - its facts, its description
             and its links (mostly Google Drive documents). Viewing, editing
             and creating share this one layout, as on the project sheet. -->
        <div class="modal" id="todoDetailModal">
            <div class="modal-backdrop"></div>
            <div class="modal-content modal-large">
                <div class="modal-header">
                    <div class="overview-header-info">
                        <div class="overview-title-info">
                            <h2 id="todoDetailTitle" data-ov="view">To-Do</h2>
                            <input type="text" id="todoEditTitle" class="form-input ov-edit-title" data-ov="edit" aria-label="Title" placeholder="Title" maxlength="255" required>
                            <p class="overview-company" id="todoDetailContext" data-ov="view"></p>
                            <div class="ov-field-pair ov-edit-context" data-ov="edit">
                                <select id="todoEditAssignType" class="form-select" aria-label="Belongs to">
                                    <option value="contact">Contact</option>
                                    <option value="project">Project</option>
                                </select>
                                <select id="todoEditAssigneeId" class="form-select" aria-label="Contact or project" required></select>
                            </div>
                        </div>
                    </div>
                    <!-- On a new to-do the assignee is applied right after it
                         is created (saveTodoEdit in app.js). -->
                    <div class="ov-head-actions">
                        <div class="ov-head-assignee" id="todoDetailAssignee"></div>
                        <button type="button" class="ov-icon-btn ov-done-btn" id="toggleTodoDetailDoneBtn" data-ov="view" title="Mark as done" aria-label="Mark as done">
                            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>
                        </button>
                        <button type="button" class="ov-icon-btn" id="editTodoDetailBtn" data-ov="view" title="Edit" aria-label="Edit">
                            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 5.5l4 4"/><path d="M4 20l1-4.5L16 4.5a1.4 1.4 0 0 1 2 0l1.5 1.5a1.4 1.4 0 0 1 0 2L8.5 19z"/></svg>
                        </button>
                        <button type="button" class="ov-icon-btn ov-icon-danger ov-delete-btn" id="deleteTodoDetailBtn" data-ov="view" title="Delete" aria-label="Delete">
                            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 7h15"/><path d="M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2"/><path d="M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12"/></svg>
                        </button>
                        <button type="button" class="modal-close" id="closeTodoDetail" aria-label="Close">&times;</button>
                    </div>
                </div>
                <div class="modal-body overview-body">

                    <!-- Proposals from Claude about this to-do (review.js) -->
                    <div class="review-record-slot" id="todoDetailReview" hidden></div>

                    <div class="overview-section">
                        <div class="overview-details">
                            <div class="overview-detail-item tdetail-status-item">
                                <span class="detail-label">Status</span>
                                <span class="detail-value" id="todoDetailStatus"></span>
                            </div>
                            <div class="overview-detail-item">
                                <label class="detail-label" for="todoEditDueDate">Due</label>
                                <span class="detail-value" id="todoDetailDue" data-ov="view"></span>
                                <input type="date" id="todoEditDueDate" class="form-input ov-field" data-ov="edit">
                            </div>
                            <div class="overview-detail-item">
                                <label class="detail-label" for="todoEditPriority">Priority</label>
                                <span class="detail-value" id="todoDetailPriority" data-ov="view"></span>
                                <select id="todoEditPriority" class="form-select ov-field" data-ov="edit">
                                    <option value="">No priority</option>
                                    <option value="high">High</option>
                                    <option value="medium">Medium</option>
                                    <option value="low">Low</option>
                                </select>
                            </div>
                        </div>
                    </div>

                    <div class="overview-section ov-section ov-text-section">
                        <label class="overview-section-title" for="todoEditDescription">Description</label>
                        <span class="detail-value tdetail-description" id="todoDetailDescription" data-ov="view"></span>
                        <textarea id="todoEditDescription" class="form-input ov-field" data-ov="edit" rows="3" placeholder="Optional details"></textarea>
                    </div>

                    <div class="overview-section ov-section">
                        <div class="ov-section-head">
                            <h3 class="overview-section-title">Links</h3>
                            <button type="button" class="ov-add-btn" id="addTodoLinkBtn" aria-expanded="false" aria-controls="todoLinkForm">
                                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                                Add
                            </button>
                        </div>
                        <form class="tlink-form" id="todoLinkForm" hidden novalidate>
                            <input type="url" id="todoLinkUrl" class="form-input" placeholder="Paste a Google Drive link…" autocomplete="off" aria-label="Link">
                            <input type="text" id="todoLinkTitle" class="form-input" placeholder="Name (optional)" maxlength="255" autocomplete="off" aria-label="Name">
                            <div class="ov-note-form-actions">
                                <button type="button" class="btn btn-secondary btn-small" id="cancelTodoLinkBtn">Cancel</button>
                                <button type="submit" class="btn btn-primary btn-small" id="saveTodoLinkBtn">Add link</button>
                            </div>
                        </form>
                        <div class="tlink-list" id="todoLinksList"></div>
                    </div>
                    <!-- Who changed it last: at the end, asked only now and then -->
                    <p class="overview-edited ov-edited-foot" id="todoDetailEdited"></p>
                </div>
                <div class="modal-footer ov-footer">
                    <button type="button" class="btn btn-secondary" id="cancelTodoEditBtn" data-ov="edit">Cancel</button>
                    <button type="button" class="btn btn-primary" id="saveTodoEditBtn" data-ov="edit">Save</button>
                </div>
            </div>
        </div>

        <?php if ($canCalendar): ?>
        <!-- One appointment of the team calendar: view, edit and new in one
             sheet, opened from the calendar, the contact and project sheets
             and found free slots alike (assets/js/team-calendar.js,
             openEvent / openNewEvent). After the contact and project sheets,
             so it opens on top of them. -->
        <div class="modal" id="eventSheet">
            <div class="modal-backdrop" data-esheet="close"></div>
            <div class="modal-content modal-large" role="dialog" aria-modal="true" aria-labelledby="esheetTitle">
                <div class="modal-header">
                    <div class="overview-header-info">
                        <div class="overview-title-info" id="esheetHead"></div>
                    </div>
                    <div class="ov-head-actions">
                        <div class="ov-head-icons" id="esheetActions"></div>
                        <button type="button" class="modal-close" data-esheet="close" aria-label="Close">&times;</button>
                    </div>
                </div>
                <div class="modal-body overview-body" id="esheetBody"></div>
                <div class="modal-footer ov-footer" id="esheetFoot"></div>
            </div>
        </div>
        <?php endif; ?>

        <!-- One proposal from Claude, opened from the From Claude list or from
             the box in a contact's or project's sheet. Last of the sheets, so
             it opens on top of whichever one it was opened from. Filled in by
             review.js (renderSheet); editing turns the same sheet into a form. -->
        <div class="modal" id="reviewDetailModal">
            <div class="modal-backdrop" data-review-sheet-close></div>
            <div class="modal-content modal-large" role="dialog" aria-modal="true" aria-labelledby="reviewSheetTitle">
                <div class="modal-header">
                    <div class="overview-header-info">
                        <span class="review-sheet-icon" id="reviewSheetIcon" aria-hidden="true"></span>
                        <div class="overview-title-info">
                            <h2 id="reviewSheetTitle">Proposal</h2>
                            <p class="overview-company" id="reviewSheetContext"></p>
                            <p class="overview-edited" id="reviewSheetBy"></p>
                        </div>
                    </div>
                    <button type="button" class="modal-close" data-review-sheet-close aria-label="Close">&times;</button>
                </div>
                <div class="modal-body overview-body" id="reviewSheetBody"></div>
                <div class="modal-footer ov-footer" id="reviewSheetFooter"></div>
            </div>
        </div>

        <!-- From Claude: asked before a decision Undo cannot take back (review.js) -->
        <div class="modal review-confirm" id="reviewConfirmModal">
            <div class="modal-backdrop" data-review-confirm-cancel></div>
            <div class="modal-content modal-small" role="alertdialog" aria-modal="true" aria-labelledby="reviewConfirmTitle" aria-describedby="reviewConfirmMessage">
                <div class="modal-header">
                    <h2 id="reviewConfirmTitle">Are you sure?</h2>
                    <button type="button" class="modal-close" data-review-confirm-cancel aria-label="Cancel">&times;</button>
                </div>
                <div class="modal-body review-confirm-message" id="reviewConfirmMessage"></div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary" data-review-confirm-cancel>Cancel</button>
                    <button type="button" class="btn btn-primary" id="reviewConfirmOk">OK</button>
                </div>
            </div>
        </div>

        <?php if ($isAdmin): ?>
        <!-- A person's sheet (Users): who they are and what they may do -
             their role and one line per right. Filled by assets/js/users.js. -->
        <div class="modal" id="userSheet">
            <div class="modal-backdrop"></div>
            <div class="modal-content">
                <div class="modal-header">
                    <div class="overview-header-info">
                        <div class="overview-title-info">
                            <h2 id="userSheetName"></h2>
                            <p class="overview-company" id="userSheetEmail"></p>
                            <p class="overview-edited" id="userSheetMeta"></p>
                        </div>
                    </div>
                    <div class="ov-head-actions">
                        <button type="button" class="modal-close" id="userSheetClose" aria-label="Close">&times;</button>
                    </div>
                </div>
                <div class="modal-body overview-body">
                    <div class="overview-section ov-section">
                        <div class="user-rights" id="userSheetRole"></div>
                    </div>
                    <div class="overview-section ov-section">
                        <h3 class="overview-section-title">Projects</h3>
                        <div class="user-rights" id="userSheetProjects"></div>
                    </div>
                    <div class="overview-section ov-section">
                        <h3 class="overview-section-title">Money</h3>
                        <div class="user-rights" id="userSheetMoney"></div>
                    </div>
                    <div class="overview-section ov-section">
                        <h3 class="overview-section-title">Tools</h3>
                        <div class="user-rights" id="userSheetTools"></div>
                    </div>
                    <div class="overview-section ov-section" id="userSheetAccountSection">
                        <h3 class="overview-section-title">Account</h3>
                        <div class="user-sheet-actions" id="userSheetAccount"></div>
                    </div>
                </div>
            </div>
        </div>
        <?php endif; ?>

        <?php if ($canBookkeeping): ?>
        <!-- Bookkeeping: CSV Import Modal -->
        <div class="modal" id="bkImportModal">
            <div class="modal-backdrop"></div>
            <div class="modal-content modal-large">
                <div class="modal-header">
                    <h2>Import CSV</h2>
                    <button type="button" class="modal-close" id="bkImportCloseBtn">&times;</button>
                </div>
                <div class="modal-body">
                    <div class="bk-import-meta">
                        <strong id="bkImportFileName"></strong>
                        <span id="bkImportRowCount"></span>
                    </div>

                    <!-- Step 1: the columns and the date column, folded: the
                         selection is remembered, so it only needs a look when
                         something should change (bookkeeping.js). -->
                    <div id="bkImportStepColumns">
                        <details class="import-instructions bk-import-fields" id="bkImportFields">
                            <summary><span class="bk-import-fields-sum" id="bkImportFieldsSummary"></span><span class="bk-import-fields-act">Change</span></summary>
                            <div class="bk-import-fields-body">
                                <div class="bk-import-hint" id="bkImportHint">
                                    Your previous column selection was restored. Columns not yet in the table will be added as new columns; existing data is never changed.
                                </div>
                                <div class="form-group">
                                    <label>Columns to import</label>
                                    <div class="bk-import-columns" id="bkImportColumns"></div>
                                </div>
                                <div class="form-group">
                                    <label for="bkImportDateColumn">Date column (used for chronological order and month grouping)</label>
                                    <select id="bkImportDateColumn" class="form-select"></select>
                                </div>
                            </div>
                        </details>
                    </div>

                    <!-- Step 2: preview which rows will be imported -->
                    <div id="bkImportStepPreview" style="display: none;">
                        <div class="bk-import-dup-warning" id="bkImportDupWarning" style="display: none;">
                            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><path d="M10.3 4.3 2.6 18a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0z"/><path d="M12 9.5v4"/><path d="M12 17h.01"/></svg>
                            <span id="bkImportDupWarningText">Possible duplicates found. Rows highlighted below look like they might already be in the table.</span>
                        </div>
                        <details class="import-instructions bk-import-fields" id="bkImportPreviewFields">
                            <summary><span class="bk-import-fields-sum" id="bkImportPreviewFieldsSummary"></span><span class="bk-import-fields-act">Change</span></summary>
                            <div class="bk-import-fields-body">
                                <div class="bk-preview-columns" id="bkImportPreviewColumns"></div>
                            </div>
                        </details>
                        <div class="bk-import-preview-toolbar">
                            <label class="bk-import-preview-selectall">
                                <input type="checkbox" id="bkImportPreviewSelectAll" checked>
                                <span>Select all</span>
                            </label>
                            <span id="bkImportPreviewCount" class="text-muted"></span>
                        </div>
                        <div class="bk-import-preview-wrap" id="bkImportPreviewWrap"></div>
                    </div>
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary" id="bkImportBackBtn" style="display: none;">Back</button>
                    <button type="button" class="btn btn-secondary" id="bkImportCancelBtn">Cancel</button>
                    <button type="button" class="btn btn-primary" id="bkImportConfirmBtn">Preview</button>
                </div>
            </div>
        </div>
        <?php endif; ?>

        <?php if ($canBookkeeping): ?>
        <!-- Bookkeeping: PDF Upload Modal -->
        <div class="modal" id="bkPdfModal">
            <div class="modal-backdrop"></div>
            <div class="modal-content">
                <div class="modal-header">
                    <h2>Assign PDF to Row</h2>
                    <button type="button" class="modal-close" id="bkPdfCloseBtn">&times;</button>
                </div>
                <div class="modal-body">
                    <p>You are assigning a PDF to <strong>this row</strong>:</p>
                    <div id="bkPdfRowSummary"></div>
                    <div class="bk-pdf-warning" id="bkPdfWarning" style="display: none;">
                        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><path d="M10.3 4.3 2.6 18a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0z"/><path d="M12 9.5v4"/><path d="M12 17h.01"/></svg>
                        <span id="bkPdfWarningText"></span>
                    </div>
                    <div class="bk-pdf-upload-controls" id="bkPdfUploadControls">
                        <input type="file" id="bkPdfFileInput" accept=".pdf,application/pdf" hidden>
                        <button type="button" class="btn btn-secondary" id="bkPdfBrowseBtn">Choose PDF...</button>
                        <span class="bk-pdf-file-name" id="bkPdfFileName"></span>
                    </div>
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary" id="bkPdfCancelBtn">Cancel</button>
                    <button type="button" class="btn btn-primary" id="bkPdfUploadBtn" disabled>Upload &amp; Assign</button>
                </div>
            </div>
        </div>
        <?php endif; ?>

        <!-- Bookkeeping: PDF Preview Modal -->
        <div class="modal" id="bkPdfPreviewModal">
            <div class="modal-backdrop"></div>
            <div class="modal-content bk-pdf-preview-content">
                <div class="modal-header">
                    <h2 id="bkPdfPreviewTitle">PDF</h2>
                    <button type="button" class="modal-close" id="bkPdfPreviewCloseBtn">&times;</button>
                </div>
                <div class="modal-body bk-pdf-preview-body">
                    <!-- Pages drawn by PDF.js; the iframe is only the fallback if PDF.js cannot load -->
                    <div id="bkPdfPreviewPages" class="bk-pdf-preview-pages" aria-label="PDF preview"></div>
                    <iframe id="bkPdfPreviewFrame" class="bk-pdf-preview-frame" title="PDF preview" hidden></iframe>
                </div>
                <div class="modal-footer">
                    <a href="#" class="btn btn-secondary" id="bkPdfPreviewDownloadBtn" download>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M4.5 16.5v2a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-2"/>
                        </svg>
                        <span>Download</span>
                    </a>
                    <a href="#" class="btn btn-secondary" id="bkPdfPreviewOpenBtn" target="_blank" rel="noopener">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M13.5 4.5h6v6"/><path d="M19.5 4.5 11 13"/><path d="M17.5 14v4a2 2 0 0 1-2 2h-9.5a2 2 0 0 1-2-2V8.5a2 2 0 0 1 2-2H10"/>
                        </svg>
                        <span>Open in new tab</span>
                    </a>
                    <button type="button" class="btn btn-primary" id="bkPdfPreviewDoneBtn">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>
                        </svg>
                        <span>Close</span>
                    </button>
                </div>
            </div>
        </div>

        <?php if ($canBookkeeping): ?>
        <!-- Bookkeeping: Confirm Modal -->
        <div class="modal" id="bkConfirmModal">
            <div class="modal-backdrop"></div>
            <div class="modal-content modal-small">
                <div class="modal-header">
                    <h2 id="bkConfirmTitle">Confirm</h2>
                    <button type="button" class="modal-close" id="bkConfirmCloseBtn">&times;</button>
                </div>
                <div class="modal-body">
                    <div id="bkConfirmMessage"></div>
                </div>
                <div class="modal-footer" id="bkConfirmActions"></div>
            </div>
        </div>
        <?php endif; ?>

        <!-- Expected payments that came in: asked after a bookkeeping import
             with income in it (project-payments.js) -->
        <div class="modal" id="ppayPaidModal">
            <div class="modal-backdrop" data-ppaid-close></div>
            <div class="modal-content modal-large" role="dialog" aria-modal="true" aria-labelledby="ppayPaidTitle" aria-describedby="ppayPaidSub">
                <div class="modal-header">
                    <div class="ppaid-head">
                        <h2 id="ppayPaidTitle">Payments received?</h2>
                        <p class="ppaid-sub" id="ppayPaidSub"></p>
                    </div>
                    <button type="button" class="modal-close" data-ppaid-close aria-label="Close">&times;</button>
                </div>
                <div class="modal-body ppaid-body" id="ppayPaidBody"></div>
                <div class="modal-footer ppaid-foot">
                    <span class="ppaid-count" id="ppayPaidCount" aria-live="polite"></span>
                    <button type="button" class="btn btn-secondary" data-ppaid-close>Not now</button>
                    <button type="button" class="btn btn-primary" id="ppayPaidConfirm" disabled>Mark as paid</button>
                </div>
            </div>
        </div>

        <!-- A project set to Complete: has it all been paid? (project-payments.js) -->
        <div class="modal" id="ppayCompleteModal">
            <div class="modal-backdrop" data-pdone-close></div>
            <div class="modal-content" role="dialog" aria-modal="true" aria-labelledby="ppayCompleteTitle" aria-describedby="ppayCompleteSub">
                <div class="modal-header">
                    <div class="ppaid-head">
                        <h2 id="ppayCompleteTitle">Has everything been paid?</h2>
                        <p class="ppaid-sub" id="ppayCompleteSub"></p>
                    </div>
                    <button type="button" class="modal-close" data-pdone-close aria-label="Close">&times;</button>
                </div>
                <div class="modal-body pdone-body" id="ppayCompleteBody"></div>
                <div class="modal-footer ppaid-foot">
                    <button type="button" class="btn btn-secondary" data-pdone-close>Back to editing</button>
                    <button type="button" class="btn btn-primary" id="ppayCompleteConfirm" disabled>Save</button>
                </div>
            </div>
        </div>

        <!-- Bookkeeping: Toast -->
        <div class="bk-toast" id="bkToast"></div>

        <!-- CSRF Token for AJAX requests -->
        <meta name="csrf-token" content="<?= htmlspecialchars(Auth::getCsrfToken()) ?>">
        <meta name="current-user" content="<?= htmlspecialchars($currentUser['name'] ?? '', ENT_QUOTES, 'UTF-8') ?>">
        <meta name="current-user-id" content="<?= htmlspecialchars((string) ($currentUser['id'] ?? ''), ENT_QUOTES, 'UTF-8') ?>">
        <meta name="current-user-role" content="<?= $isAdmin ? 'admin' : 'member' ?>">
        <!-- Whose data is on the page and what this person may do (scope.js). -->
        <meta name="crm-scope" content="<?= htmlspecialchars(json_encode($scope), ENT_QUOTES, 'UTF-8') ?>">
        <meta name="claude-actor-name" content="<?= htmlspecialchars(MCP_ACTOR_NAME, ENT_QUOTES, 'UTF-8') ?>">

        <!-- Leaflet JS -->
        <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js" integrity="sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=" crossorigin=""></script>

        <!-- Leaflet MarkerCluster JS -->
        <script src="https://unpkg.com/leaflet.markercluster@1.4.1/dist/leaflet.markercluster.js" integrity="sha384-RLIyj5q1b5XJTn0tqUhucRZe40nFTocRP91R/NkRJHwAe4XxnTV77FXy/vGLiec2" crossorigin="anonymous"></script>

        <!-- Application JS -->
        <script src="<?= assetUrl('assets/js/amount-input.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/dialog.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/sheet-motion.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/format.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/scope.js') ?>"></script>
        <?php if ($whatsNew !== null): ?>
        <meta name="crm-whats-new" content="<?= htmlspecialchars(json_encode($whatsNew), ENT_QUOTES, 'UTF-8') ?>">
        <script src="<?= assetUrl('assets/js/whats-new.js') ?>"></script>
        <?php endif; ?>
        <script src="<?= assetUrl('assets/js/skeleton.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/products.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/project-payments.js') ?>"></script>
        <?php if ($canFinance): ?>
        <!-- The revenue forecast and cashflow live in Financials only. -->
        <script src="<?= assetUrl('assets/js/revenue-forecast.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/revenue-forecast-card.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/cashflow.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/invoice-list.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/financials.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/insights-calc.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/insights.js') ?>"></script>
        <?php endif; ?>
        <script src="<?= assetUrl('assets/js/review.js') ?>"></script>
        <?php if ($summaryEnabled): ?>
        <script src="<?= assetUrl('assets/js/project-summary.js') ?>"></script>
        <?php endif; ?>
        <script src="<?= assetUrl('assets/js/todo-links.js') ?>"></script>
        <!-- Quick add (test) -->
        <script src="<?= assetUrl('assets/js/compose.js') ?>"></script>
        <?php if ($meetingEnabled): ?>
        <!-- Meeting assistant (test) -->
        <script src="<?= assetUrl('assets/js/meeting.js') ?>"></script>
        <?php endif; ?>
        <script src="<?= assetUrl('assets/js/app.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/project-timeline.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/companies.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/project-history.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/bookkeeping.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/documents.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/profile.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/home-dashboard.js') ?>"></script>
        <script src="<?= assetUrl('assets/js/workload.js') ?>"></script>
        <?php if ($isAdmin): ?>
        <script src="<?= assetUrl('assets/js/users.js') ?>"></script>
        <?php endif; ?>
        <?php if ($canCalendar): ?>
        <script src="<?= assetUrl('assets/js/team-calendar.js') ?>"></script>
        <?php endif; ?>
    <?php endif; ?>
</body>
</html>
