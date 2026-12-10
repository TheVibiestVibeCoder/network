<?php
/**
 * Router for tests/entities.test.php, under PHP's built-in server only.
 *
 * Points the CRM at the test's scratch database (CRM_TEST_DATA) before any
 * endpoint loads its configuration, and offers one extra address,
 * /__login?as=<user id>, that opens that account's session and answers with
 * its CSRF token - so the test can ask every endpoint as different people.
 */

if (PHP_SAPI !== 'cli-server') {
    http_response_code(404);
    exit;
}

$scratch = (string) getenv('CRM_TEST_DATA');
if ($scratch === '' || !is_dir($scratch) || strpos(realpath($scratch), realpath(sys_get_temp_dir())) !== 0) {
    http_response_code(500);
    exit('CRM_TEST_DATA must name a scratch directory.');
}
define('DATA_DIR', $scratch);
define('DB_PATH', $scratch . '/crm.db');

$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);

if ($path === '/__login') {
    define('APP_ROOT', dirname(__DIR__));
    require_once APP_ROOT . '/config/config.php';
    require_once APP_ROOT . '/includes/database.php';
    require_once APP_ROOT . '/includes/auth.php';
    Database::getInstance();
    $ok = Auth::loginAsUserId((int) ($_GET['as'] ?? 0));
    header('Content-Type: application/json');
    echo json_encode(['ok' => $ok, 'csrf' => $ok ? Auth::getCsrfToken() : null]);
    return true;
}

// Everything else: the CRM's own file, as the web server would run it.
return false;
