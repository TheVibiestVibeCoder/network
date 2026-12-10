<?php
/**
 * Claude connector, December 2026 update (crm-mcp docs/update-2026-12.md).
 *
 *     php tests/mcp-update.test.php
 *
 * Runs McpService - the code behind api/mcp.php - against a scratch SQLite
 * database: the organisation as "org" next to "entity" as the kind of record,
 * to-dos with their assignee and links, projects with product, companies and
 * organisation, payments billed by an invoice, archive reasons and companies
 * as proposals - and what reaches the review queue. Never touches data/crm.db.
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

define('APP_ROOT', dirname(__DIR__));
$scratch = sys_get_temp_dir() . '/crm-mcp-update-test-' . bin2hex(random_bytes(4));
mkdir($scratch, 0700);
define('DATA_DIR', $scratch);
define('DB_PATH', $scratch . '/crm.db');

require_once APP_ROOT . '/config/config.php';
require_once APP_ROOT . '/includes/database.php';
require_once APP_ROOT . '/includes/auth.php';
require_once APP_ROOT . '/includes/Contact.php';
require_once APP_ROOT . '/includes/Project.php';
require_once APP_ROOT . '/includes/ReviewQueue.php';
require_once APP_ROOT . '/includes/McpService.php';

register_shutdown_function(static function () use ($scratch): void {
    foreach (glob($scratch . '/*') ?: [] as $file) {
        @unlink($file);
    }
    @rmdir($scratch);
});

// =============================================================================
// A tiny test runner
// =============================================================================

$results = [];
function test(string $name, callable $fn): void
{
    global $results;
    try {
        $fn();
        $results[] = [$name, true, ''];
    } catch (Throwable $e) {
        $results[] = [$name, false, $e->getMessage() . ' (line ' . $e->getLine() . ')'];
    }
}
function eq($actual, $expected, string $label = 'value'): void
{
    if ($actual !== $expected) {
        throw new RuntimeException($label . ': expected ' . json_encode($expected) . ', got ' . json_encode($actual));
    }
}
function ok($condition, string $label): void
{
    if (!$condition) {
        throw new RuntimeException($label);
    }
}
/** The refusal an action gives, or a failure when it gives none. */
function refused(string $action, array $params): string
{
    try {
        mcp($action, $params);
    } catch (McpError $e) {
        return $e->getMessage();
    }
    throw new RuntimeException($action . ' was not refused');
}
/** One request, as api/mcp.php makes it: a fresh view each time. */
function mcp(string $action, array $params = [])
{
    Rights::setView('both');
    return (new McpService())->handle($action, $params);
}
function row(string $sql, array $params = [])
{
    $stmt = Database::getInstance()->prepare($sql);
    $stmt->execute($params);
    return $stmt->fetch();
}
function value(string $sql, array $params = [])
{
    $stmt = Database::getInstance()->prepare($sql);
    $stmt->execute($params);
    return $stmt->fetchColumn();
}
function review(int $id): array
{
    return ReviewQueue::get($id);
}

// =============================================================================
// Fixtures
// =============================================================================

$db = Database::getInstance();
Auth::actAs(null, MCP_ACTOR_NAME);

$db->exec("INSERT INTO users (id, email, name, role, status) VALUES
    (2, 'livio@example.test', 'Livio Zalozieckyj', 'member', 'active'),
    (3, 'markus@example.test', 'Markus Schwinghammer', 'member', 'active'),
    (4, 'vivian@example.test', 'Vivian Lösch', 'member', 'active'),
    (5, 'markus.b@example.test', 'Markus Berger', 'member', 'active'),
    (6, 'gone@example.test', 'Gerda Gone', 'member', 'disabled')");

$db->exec("INSERT INTO contacts (id, name, company) VALUES (1, 'Anna Kontakt', 'ACME')");
$db->exec("INSERT INTO projects (id, name, start_date, description, company, stage, entity)
           VALUES (1, 'Lagebild', '2026-11-01', 'Monitoring', 'ACME', 'In Progress', 'dc')");
$db->exec("INSERT INTO projects (id, name, start_date, description, stage, entity)
           VALUES (2, 'Schulprojekt', '2026-11-01', 'Workshops an Schulen', 'Lead', 'da')");
$db->exec("INSERT INTO project_contacts (project_id, contact_id) VALUES (1, 1)");
$db->exec("INSERT INTO todos (id, title, project_id) VALUES (10, 'Bericht schreiben', 1)");
$db->exec("INSERT INTO todos (id, title, contact_id, parent_todo_id) VALUES (11, 'Bericht schreiben', 1, 10)");
$db->exec("INSERT INTO todos (id, title, contact_id) VALUES (12, 'Anrufen', 1)");
$db->exec("INSERT INTO tags (id, name, color) VALUES (1, 'Presse', '#3b82f6')");

// =============================================================================
// 0. "org" is the organisation, "entity" stays the kind of record
// =============================================================================

test('records.assign with entity "todo" works (entity is not read as the organisation)', function () {
    $r = mcp('records.assign', ['entity' => 'todo', 'id' => 12, 'user_id' => 3]);
    eq($r['status'], 'proposed', 'status');
    $item = review($r['review_id']);
    eq([$item['kind'], $item['entity_type'], $item['entity_id']], ['assign', 'todo', 12], 'proposal');
    eq($item['payload']['assigned_to_name'], 'Markus Schwinghammer', 'assignee');
    ReviewQueue::withdraw($r['review_id']);
});

test('records.assign on a project and records.delete on a to-do work too', function () {
    $r = mcp('records.assign', ['entity' => 'project', 'id' => 1, 'user_id' => 3]);
    eq(review($r['review_id'])['entity_type'], 'project', 'assign project');
    ReviewQueue::withdraw($r['review_id']);

    $r = mcp('records.delete', ['entity' => 'todo', 'id' => 12, 'reason' => 'erledigt']);
    eq(review($r['review_id'])['kind'], 'delete', 'delete to-do');
    ReviewQueue::withdraw($r['review_id']);
});

test('tags.apply and tags.remove with entity "contact"', function () {
    $r = mcp('tags.apply', ['entity' => 'contact', 'id' => 1, 'tag' => 'Presse']);
    eq(review($r['review_id'])['kind'], 'tag', 'tag');
    ReviewQueue::withdraw($r['review_id']);

    $db = Database::getInstance();
    $db->exec("INSERT INTO contact_tags (contact_id, tag_id) VALUES (1, 1)");
    $r = mcp('tags.remove', ['entity' => 'contact', 'id' => 1, 'tag' => 'Presse']);
    eq(review($r['review_id'])['kind'], 'untag', 'untag');
    ReviewQueue::withdraw($r['review_id']);
    $db->exec("DELETE FROM contact_tags");
});

test('org filters lists and is checked', function () {
    eq(array_column(mcp('projects.search', ['org' => 'da'])['projects'], 'name'), ['Schulprojekt'], 'da only');
    eq(count(mcp('projects.search')['projects']), 2, 'both without org');
    ok(str_contains(refused('projects.search', ['org' => 'xy']), 'org must be one of'), 'bad org refused');
});

test('meta names the organisations and the "org" parameter', function () {
    $m = mcp('meta');
    eq(array_column($m['organisations'], 'key'), array_keys(Rights::ENTITIES), 'keys');
    ok(str_contains($m['organisations_note'], '"org"'), 'note');
});

// =============================================================================

$failed = 0;
foreach ($results as [$name, $passed, $message]) {
    echo ($passed ? '  ok   ' : '  FAIL ') . $name . ($passed ? '' : "\n         " . $message) . "\n";
    $failed += $passed ? 0 : 1;
}
echo "\n" . (count($results) - $failed) . '/' . count($results) . " passed\n";
exit($failed ? 1 : 0);
