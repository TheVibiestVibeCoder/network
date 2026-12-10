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
    foreach (glob($scratch . '/bookkeeping_pdfs/*') ?: [] as $file) {
        @unlink($file);
    }
    @rmdir($scratch . '/bookkeeping_pdfs');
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

// Bookkeeping, as api/bookkeeping.php creates it (before anything asks whether it exists).
$db->exec("CREATE TABLE bookkeeping_pdfs (id INTEGER PRIMARY KEY AUTOINCREMENT, row_id INTEGER, original_name VARCHAR(255) NOT NULL,
           stored_name VARCHAR(255) NOT NULL, file_size INTEGER NOT NULL DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
           invoice_data TEXT, invoice_error TEXT, entity VARCHAR(8) NOT NULL DEFAULT 'dc')");
ReviewQueue::ensureBookkeepingColumn();
mkdir(DATA_DIR . '/bookkeeping_pdfs');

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
// 1a. Whose to-do
// =============================================================================

test('todos.create with assigned_to: on the pending to-do, in the feed, in the proposal', function () {
    $r = mcp('todos.create', ['title' => 'Angebot schreiben', 'project_id' => 1, 'assigned_to' => 4, 'requested_by' => 'Livio']);
    eq($r['assigned_to_name'], 'Vivian Lösch', 'answer');
    $todo = row("SELECT assigned_to, assigned_to_name, review_status FROM todos WHERE id = :id", ['id' => $r['todo_id']]);
    eq([(int) $todo['assigned_to'], $todo['assigned_to_name'], $todo['review_status']], [4, 'Vivian Lösch', 'pending'], 'to-do');
    eq((int) value("SELECT assigned_to FROM assignment_events WHERE record_type = 'todo' AND record_id = :id", ['id' => $r['todo_id']]), 4, 'feed');
    $item = review($r['review_id']);
    eq($item['payload']['assigned_to_name'], 'Vivian Lösch', 'payload');
    eq($item['payload']['requested_by'], 'Livio', 'requested_by in payload');
    eq($item['comment'], 'Für Livio', 'comment says for whom');
    eq((int) value("SELECT COUNT(*) FROM todos WHERE parent_todo_id = :id", ['id' => $r['todo_id']]), 1, 'mirrored to the contact');
});

test('todos.create without assigned_to gives it to requested_by (first or whole name, any case)', function () {
    $r = mcp('todos.create', ['title' => 'Rückruf', 'contact_id' => 1, 'requested_by' => 'livio', 'reason' => 'aus dem Chat']);
    eq($r['assigned_to_name'], 'Livio Zalozieckyj', 'first name');
    eq(review($r['review_id'])['comment'], 'Für livio: aus dem Chat', 'comment with reason');

    $r = mcp('todos.create', ['title' => 'Rückruf 2', 'contact_id' => 1, 'requested_by' => 'markus schwinghammer']);
    eq($r['assigned_to'], 3, 'whole name wins over an ambiguous first name');
});

test('todos.create refuses an ambiguous or unknown requested_by with the team names', function () {
    $before = (int) value("SELECT COUNT(*) FROM todos");
    $msg = refused('todos.create', ['title' => 'X', 'contact_id' => 1, 'requested_by' => 'Markus']);
    ok(str_contains($msg, 'more than one') && str_contains($msg, 'Markus Berger'), 'ambiguous: ' . $msg);
    $msg = refused('todos.create', ['title' => 'X', 'contact_id' => 1, 'requested_by' => 'Gerda']);
    ok(str_contains($msg, 'not a team member') && str_contains($msg, 'Vivian Lösch') && !str_contains($msg, 'Gerda Gone'), 'unknown: ' . $msg);
    eq((int) value("SELECT COUNT(*) FROM todos"), $before, 'nothing written');
});

test('todos.create without either stays unassigned; a disabled assignee is refused', function () {
    $r = mcp('todos.create', ['title' => 'Offen', 'contact_id' => 1]);
    eq($r['assigned_to'], null, 'nobody');
    ok(str_contains(refused('todos.create', ['title' => 'X', 'contact_id' => 1, 'assigned_to' => 6]), 'cannot be assigned'), 'disabled');
});

// =============================================================================
// 1b. Links on to-dos
// =============================================================================

test('todos.create with links: on the pending to-do, in the proposal; bad ones refused', function () {
    $r = mcp('todos.create', ['title' => 'Konzept', 'project_id' => 1, 'requested_by' => 'Vivian', 'links' => [
        ['url' => 'https://example.org/brief', 'title' => 'Briefing'],
        ['url' => 'example.com/notes', 'title' => 'Notizen'],
    ]]);
    eq($r['links'], 2, 'answer');
    $links = Database::getInstance()->query("SELECT url, title FROM todo_links WHERE todo_id = " . (int) $r['todo_id'] . " ORDER BY id")->fetchAll();
    eq(array_column($links, 'url'), ['https://example.org/brief', 'https://example.com/notes'], 'stored, scheme added');
    eq(count(review($r['review_id'])['payload']['links']), 2, 'payload');
    eq(count(ReviewQueue::listItems('pending', 500, 'todo', $r['todo_id'])[0]['record']['links']), 2, 'the review screen sees them');

    ok(str_contains(refused('todos.create', ['title' => 'X', 'contact_id' => 1, 'links' => [['url' => 'javascript:alert(1)']]]), 'not a valid web address'), 'bad url');
    ok(str_contains(refused('todos.create', ['title' => 'X', 'contact_id' => 1, 'links' => array_fill(0, 11, ['url' => 'https://a.b'])]), 'At most'), 'too many');
});

test('rejecting a proposed to-do takes its links along', function () {
    $r = mcp('todos.create', ['title' => 'Wegwerf', 'contact_id' => 1, 'links' => [['url' => 'https://example.org/x', 'title' => 'X']]]);
    ReviewQueue::reject($r['review_id']);
    eq((int) value("SELECT COUNT(*) FROM todos WHERE id = :id", ['id' => $r['todo_id']]), 0, 'to-do gone');
    eq((int) value("SELECT COUNT(*) FROM todo_links WHERE todo_id = :id", ['id' => $r['todo_id']]), 0, 'links gone');
});

test('todos.add_link on an accepted to-do is a proposal; accepting adds it to the master to-do', function () {
    $r = mcp('todos.add_link', ['todo_id' => 11, 'url' => 'https://example.org/report', 'title' => 'Bericht', 'reason' => 'Livio']);
    eq($r['todo_id'], 10, 'mirrored copy resolves to the master');
    $item = review($r['review_id']);
    eq([$item['kind'], $item['entity_type'], $item['payload']['url']], ['link', 'todo', 'https://example.org/report'], 'proposal');
    eq((int) value("SELECT COUNT(*) FROM todo_links WHERE todo_id = 10"), 0, 'nothing written yet');
    eq(mcp('todos.add_link', ['todo_id' => 10, 'url' => 'https://example.org/report'])['status'], 'no_change', 'already proposed');

    $listed = ReviewQueue::listItems('pending', 500, 'todo', 10)[0];
    eq($listed['related']['link']['title'], 'Bericht', 'review shows the link');
    eq(ReviewQueue::pendingChangesFor('todo', [10]), [10 => ['link']], 'to-do marked as having a change waiting');

    ReviewQueue::accept($r['review_id']);
    eq(value("SELECT title FROM todo_links WHERE todo_id = 10"), 'Bericht', 'added on accept');
    eq(mcp('todos.add_link', ['todo_id' => 10, 'url' => 'https://example.org/report'])['status'], 'no_change', 'already there');
    eq(mcp('todos.list', ['project_id' => 1])['todos'][0]['links'][0]['url'], 'https://example.org/report', 'listed');
    eq(mcp('contacts.get', ['contact_id' => 1])['todos'][0]['links'][0]['title'] ?? null, 'Bericht', 'contacts.get carries the links');
});

test('todos.remove_link: a proposal; rejecting keeps the link, accepting removes it', function () {
    $linkId = (int) value("SELECT id FROM todo_links WHERE todo_id = 10");
    $r = mcp('todos.remove_link', ['link_id' => $linkId]);
    eq(review($r['review_id'])['kind'], 'unlink', 'kind');
    ReviewQueue::reject($r['review_id']);
    eq((int) value("SELECT COUNT(*) FROM todo_links WHERE id = :id", ['id' => $linkId]), 1, 'kept on reject');

    $r = mcp('todos.remove_link', ['link_id' => $linkId]);
    ReviewQueue::accept($r['review_id']);
    eq((int) value("SELECT COUNT(*) FROM todo_links WHERE id = :id", ['id' => $linkId]), 0, 'removed on accept');
    ok(str_contains(refused('todos.remove_link', ['link_id' => $linkId]), 'not found'), 'gone');
});

test('on a pending to-do, links are added and removed directly', function () {
    $todoId = (int) value("SELECT id FROM todos WHERE title = 'Offen'");
    $r = mcp('todos.add_link', ['todo_id' => $todoId, 'url' => 'https://example.org/direct', 'title' => 'Direkt']);
    eq($r['status'], 'linked_pending_record', 'added');
    $r = mcp('todos.remove_link', ['link_id' => $r['link']['id']]);
    eq($r['status'], 'unlinked_pending_record', 'removed');
});

// =============================================================================
// 1c. To-dos by person
// =============================================================================

test('todos.list by assignee: a team member, or "unassigned"', function () {
    $mine = mcp('todos.list', ['assigned_to' => 2])['todos'];
    ok(count($mine) >= 1, 'Livio has to-dos');
    eq(array_unique(array_column($mine, 'assigned_to_name')), ['Livio Zalozieckyj'], 'only his');

    $nobody = mcp('todos.list', ['assigned_to' => 'unassigned'])['todos'];
    ok(count($nobody) >= 1, 'some are nobody\'s');
    eq(array_unique(array_map(fn($t) => $t['assigned_to'], $nobody)), [null], 'only unassigned');
    ok(str_contains(refused('todos.list', ['assigned_to' => 'jemand']), 'unassigned'), 'other text refused');
});

// =============================================================================
// 2a. Product
// =============================================================================

test('projects.create with a product (any case), search by it; an unknown one is refused with the list', function () {
    $r = mcp('projects.create', ['name' => 'Briefing Ministerium', 'description' => 'Ein Risk Briefing', 'product' => 'risk briefing']);
    eq(value("SELECT product FROM projects WHERE id = :id", ['id' => $r['project_id']]), 'Risk Briefing', 'stored as the CRM writes it');
    eq(array_column(mcp('projects.search', ['product' => 'Risk Briefing'])['projects'], 'name'), ['Briefing Ministerium'], 'search');
    $msg = refused('projects.create', ['name' => 'X', 'description' => 'Y', 'product' => 'Zauberei']);
    ok(str_contains($msg, 'product must be one of') && str_contains($msg, 'Workshop'), 'refused: ' . $msg);
});

test('projects.update proposes a product change; the review screen sees the product', function () {
    $r = mcp('projects.update', ['project_id' => 1, 'changes' => ['product' => 'SHIELD']]);
    $item = review($r['review_id']);
    eq([$item['kind'], $item['payload']], ['update', ['product' => 'SHIELD']], 'proposal');
    eq(value("SELECT product FROM projects WHERE id = 1"), null, 'not written');
    eq(array_key_exists('product', ReviewQueue::listItems('pending', 500, 'project', 1)[0]['record']), true, 'snapshot');
    ReviewQueue::withdraw($r['review_id']);
});

// =============================================================================
// 2b. Several companies
// =============================================================================

test('projects.create with several companies: each found or created, the text their names', function () {
    $r = mcp('projects.create', ['name' => 'Gemeinsam', 'description' => 'Zwei Kunden', 'companies' => ['ACME', 'Neue Firma GmbH', 'acme']]);
    eq(array_column(Company::projectCompanies(Database::getInstance(), $r['project_id']), 'name'), ['ACME', 'Neue Firma GmbH'], 'linked once each');
    eq(value("SELECT company FROM projects WHERE id = :id", ['id' => $r['project_id']]), 'ACME, Neue Firma GmbH', 'text');
    ok(str_contains(refused('projects.create', ['name' => 'X', 'description' => 'Y', 'companies' => array_map(fn($i) => 'F' . $i, range(1, 11))]), 'at most'), 'too many');
});

test('projects.update with companies: a proposal with the list before and after; the review sees the current list', function () {
    $db = Database::getInstance();
    Company::setProjectCompanies($db, 1, [Company::findOrCreate($db, 'ACME')]);
    $r = mcp('projects.update', ['project_id' => 1, 'changes' => ['companies' => ['ACME', 'Partner AG']]]);
    $item = review($r['review_id']);
    eq([$item['payload'], $item['previous']], [['companies' => ['ACME', 'Partner AG']], ['companies' => ['ACME']]], 'proposal');
    eq(array_column(Company::projectCompanies($db, 1), 'name'), ['ACME'], 'not written');
    eq(Company::idByName($db, 'Partner AG'), null, 'no company created by the proposal');
    eq(ReviewQueue::listItems('pending', 500, 'project', 1)[0]['record']['companies'], ['ACME'], 'snapshot');
    ReviewQueue::withdraw($r['review_id']);

    eq(mcp('projects.update', ['project_id' => 1, 'changes' => ['companies' => ['acme']]])['status'], 'no_change', 'same list');
    ok(str_contains(refused('projects.update', ['project_id' => 1, 'changes' => ['companies' => ['A'], 'company' => 'B']]), 'not both'), 'both refused');
});

test('projects.update with companies on a pending project changes them directly', function () {
    $id = (int) value("SELECT id FROM projects WHERE name = 'Gemeinsam'");
    eq(mcp('projects.update', ['project_id' => $id, 'changes' => ['companies' => ['Neue Firma GmbH']]])['status'], 'updated_pending_record', 'direct');
    eq(value("SELECT company FROM projects WHERE id = :id", ['id' => $id]), 'Neue Firma GmbH', 'text follows');
    mcp('projects.update', ['project_id' => $id, 'changes' => ['companies' => null]]);
    eq(value("SELECT company FROM projects WHERE id = :id", ['id' => $id]), null, 'cleared');
});

// =============================================================================
// 2c. Organisation
// =============================================================================

test('projects.create takes org (default dc); projects.get names the organisation', function () {
    $r = mcp('projects.create', ['name' => 'Verein Workshop', 'description' => 'Für den Verein', 'org' => 'da']);
    eq(value("SELECT entity FROM projects WHERE id = :id", ['id' => $r['project_id']]), 'da', 'da');
    $r = mcp('projects.create', ['name' => 'Firma Workshop', 'description' => 'Für die Firma']);
    eq(value("SELECT entity FROM projects WHERE id = :id", ['id' => $r['project_id']]), 'dc', 'default dc');
    eq(mcp('projects.get', ['project_id' => 2])['project']['entity'], 'da', 'projects.get names it');
    ok(str_contains(refused('projects.create', ['name' => 'X', 'description' => 'Y', 'org' => 'zz']), 'org must be one of'), 'bad org');
});

test('todos.list with org: that organisation\'s project to-dos and the contacts\' own', function () {
    mcp('todos.create', ['title' => 'Schulen anschreiben', 'project_id' => 2]);
    $da = array_column(mcp('todos.list', ['org' => 'da'])['todos'], 'title');
    ok(in_array('Schulen anschreiben', $da, true), 'da project to-do');
    ok(!in_array('Bericht schreiben', $da, true), 'no dc project to-do');
    ok(in_array('Anrufen', $da, true), 'contact to-do');
    $dc = mcp('todos.list', ['org' => 'dc'])['todos'];
    ok(!in_array('Schulen anschreiben', array_column($dc, 'title'), true), 'not under dc');
    eq(mcp('todos.list', ['project_id' => 2])['todos'][0]['project_org'], 'da', 'to-dos say the project\'s organisation');
});

// =============================================================================
// 2d. Payments billed by an invoice
// =============================================================================

$db->exec("INSERT INTO projects (id, name, start_date, description, stage, budget_min, budget_max, estimated_completion, payments)
           VALUES (50, 'Mit Rechnung', '2026-10-01', 'Zahlungen mit Rechnung', 'In Progress', 20000, 20000, '2027-03-31', '" . json_encode([
               ['month' => '2026-11', 'amount' => 5000, 'paid' => true, 'invoice' => '0012/2026'],
               ['month' => '2026-12', 'amount' => 5000, 'paid' => false, 'invoice' => '0015/2026'],
               ['month' => '2027-01', 'amount' => 5000, 'paid' => false, 'invoice' => ''],
               ['month' => '2027-02', 'amount' => 5000, 'paid' => false],
           ]) . "')");

test('projects.mark_payment_paid refuses a payment billed by an invoice, and proposes one without', function () {
    $msg = refused('projects.mark_payment_paid', ['project_id' => 50, 'month' => '2026-12']);
    ok(str_contains($msg, '0015/2026') && str_contains($msg, 'Bookkeeping'), 'refused: ' . $msg);

    $r = mcp('projects.mark_payment_paid', ['project_id' => 50, 'month' => '2027-01']);
    eq($r['status'], 'proposed', 'none on purpose: by hand');
    $after = review($r['review_id'])['payload']['payments'];
    eq([$after[2]['paid'], $after[2]['invoice']], [true, ''], 'marked, invoice choice kept');
    eq($after[1]['invoice'], '0015/2026', 'other invoices kept');
    ReviewQueue::withdraw($r['review_id']);
});

test('projects.set_payments keeps the invoices of the payments that stay, and their paid state', function () {
    // As the connector sends it: no invoices, and Claude tries to tick the invoiced December payment.
    $r = mcp('projects.set_payments', ['project_id' => 50, 'payments' => [
        ['month' => '2026-11', 'amount' => 5000, 'paid' => true],
        ['month' => '2026-12', 'amount' => 5000, 'paid' => true],
        ['month' => '2027-01', 'amount' => 5000],
        ['month' => '2027-03', 'amount' => 5000],
    ]]);
    $after = review($r['review_id'])['payload']['payments'];
    eq(array_map(fn($x) => $x['invoice'] ?? null, $after), ['0012/2026', '0015/2026', '', null], 'invoices kept by month and amount');
    eq($after[1]['paid'], false, 'the invoice decides December');
    ok((bool) array_filter($r['warnings'], fn($w) => str_contains($w, '0015/2026') && str_contains($w, 'stays unpaid')), 'said');
    ReviewQueue::withdraw($r['review_id']);

    $r = mcp('projects.set_payments', ['project_id' => 50, 'payments' => [
        ['month' => '2026-11', 'amount' => 5000, 'paid' => true, 'invoice' => 'FAKE'],
        ['month' => '2027-02', 'amount' => 15000],
    ]]);
    $after = review($r['review_id'])['payload']['payments'];
    eq($after[0]['invoice'], '0012/2026', 'Claude cannot set an invoice');
    ok((bool) array_filter($r['warnings'], fn($w) => str_contains($w, '0015/2026') && str_contains($w, 'no longer')), 'a lost invoice is said');
    ReviewQueue::withdraw($r['review_id']);
});

test('projects.get and payments.list show each payment\'s invoice and its state', function () {
    $list = mcp('projects.get', ['project_id' => 50])['project']['expected_payments'];
    eq(array_map(fn($x) => [$x['invoice'], $x['invoice_status']], $list),
       [['0012/2026', 'paid'], ['0015/2026', 'open'], [null, null], [null, null]], 'project');
    $rows = mcp('payments.list', ['project_id' => 50, 'status' => 'all'])['payments'];
    eq(array_column($rows, 'invoice'), ['0012/2026', '0015/2026', null, null], 'list');
    eq($rows[1]['invoice_status'], 'open', 'state');
});

// =============================================================================
// 2e. Archive reason
// =============================================================================

test('records.delete on a project carries an archive reason; only known reasons, only for projects', function () {
    $r = mcp('records.delete', ['entity' => 'project', 'id' => 1, 'reason' => 'Kunde hat abgesagt', 'archive_reason' => 'went_elsewhere']);
    eq(review($r['review_id'])['payload'], ['archive_reason' => 'went_elsewhere'], 'payload');
    ReviewQueue::withdraw($r['review_id']);
    ok(str_contains(refused('records.delete', ['entity' => 'project', 'id' => 1, 'reason' => 'x', 'archive_reason' => 'weil']), 'archive_reason must be one of'), 'unknown');
    ok(str_contains(refused('records.delete', ['entity' => 'todo', 'id' => 12, 'reason' => 'x', 'archive_reason' => 'done']), 'only for projects'), 'not a project');
    eq(array_keys(mcp('meta')['archive_reasons']), array_keys(ProjectArchive::REASONS), 'meta lists them');
});

// =============================================================================
// 3. Companies as proposals
// =============================================================================

test('companies.create: a pending company with its details; a name that exists is refused', function () {
    $r = mcp('companies.create', ['name' => '  Muster  Verlag ', 'website' => 'muster.at', 'sector' => 'Media', 'vat_id' => 'ATU123', 'reason' => 'aus der Mail']);
    $c = row("SELECT name, website, sector, vat_id, review_status FROM companies WHERE id = :id", ['id' => $r['company_id']]);
    eq($c, ['name' => 'Muster Verlag', 'website' => 'muster.at', 'sector' => 'Media', 'vat_id' => 'ATU123', 'review_status' => 'pending'], 'stored');
    $item = review($r['review_id']);
    eq([$item['kind'], $item['entity_type'], $item['payload']['sector']], ['create', 'company', 'Media'], 'proposal');
    eq(ReviewQueue::listItems('pending', 500, 'company', $r['company_id'])[0]['record']['website'], 'muster.at', 'review snapshot');
    eq(mcp('companies.get', ['name' => 'muster verlag'])['review_status'], 'pending', 'get shows it pending');
    eq(mcp('companies.get', ['name' => 'Muster Verlag'])['sector'], 'Media', 'get shows the sector');
    ok(str_contains(refused('companies.create', ['name' => 'muster verlag']), 'already a company'), 'duplicate');
    ok(str_contains(refused('companies.create', ['website' => 'x.at']), 'name is required'), 'name');
});

test('rejecting a proposed company removes it and lets go of contacts that point to it', function () {
    $r = mcp('companies.create', ['name' => 'Wegwerf AG']);
    $db = Database::getInstance();
    // Claude writes the name into a contact it proposes: still pending.
    $c = mcp('contacts.create', ['name' => 'Wera Wegwerf', 'company' => 'Wegwerf AG']);
    eq(value("SELECT review_status FROM companies WHERE id = :id", ['id' => $r['company_id']]), 'pending', 'Claude using it does not accept it');
    ReviewQueue::reject($r['review_id']);
    eq((int) value("SELECT COUNT(*) FROM companies WHERE id = :id", ['id' => $r['company_id']]), 0, 'gone');
    eq(value("SELECT company_id FROM contacts WHERE id = :id", ['id' => $c['contact_id']]), null, 'contact let go');
    eq(value("SELECT company FROM contacts WHERE id = :id", ['id' => $c['contact_id']]), 'Wegwerf AG', 'its text stays');
});

test('a company Claude brought in with a rejected project or contact goes with it, unless something else uses it', function () {
    $db = Database::getInstance();
    $p = mcp('projects.create', ['name' => 'CC Test', 'description' => 'x', 'companies' => ['Nebenbei GmbH', 'ACME']]);
    $nebenbei = Company::idByName($db, 'Nebenbei GmbH');
    ok($nebenbei !== null, 'brought in with the project');
    ReviewQueue::reject($p['review_id']);
    eq(Company::idByName($db, 'Nebenbei GmbH'), null, 'gone with the project');
    ok(Company::idByName($db, 'ACME') !== null, 'a company that was there before stays');

    $c = mcp('contacts.create', ['name' => 'Nina Nebenbei', 'company' => 'Nebenbei Zwei KG']);
    ok(Company::idByName($db, 'Nebenbei Zwei KG') !== null, 'brought in with the contact');
    ReviewQueue::withdraw($c['review_id']);
    eq(Company::idByName($db, 'Nebenbei Zwei KG'), null, 'gone with the withdrawn contact');

    // Still used by another proposal: it stays.
    $a = mcp('projects.create', ['name' => 'CC Test A', 'description' => 'x', 'company' => 'Geteilt OG']);
    $b = mcp('contacts.create', ['name' => 'Gerd Geteilt', 'company' => 'Geteilt OG']);
    ReviewQueue::reject($a['review_id']);
    ok(Company::idByName($db, 'Geteilt OG') !== null, 'kept while the contact uses it');
    ReviewQueue::reject($b['review_id']);
    eq(Company::idByName($db, 'Geteilt OG'), null, 'gone with the last');

    // Edited by a person meanwhile: it stays.
    $d = mcp('projects.create', ['name' => 'CC Test B', 'description' => 'x', 'company' => 'Bearbeitet SE']);
    $db->prepare("UPDATE companies SET updated_by = 2, updated_by_name = 'Livio Zalozieckyj' WHERE name = 'Bearbeitet SE'")->execute();
    ReviewQueue::reject($d['review_id']);
    ok(Company::idByName($db, 'Bearbeitet SE') !== null, 'kept once a person edited it');
});

test('a person writing a proposed company into a record accepts it', function () {
    $r = mcp('companies.create', ['name' => 'Gebraucht GmbH']);
    Auth::actAs(2, 'Livio Zalozieckyj');
    Company::findOrCreate(Database::getInstance(), 'gebraucht gmbh');
    Auth::actAs(null, MCP_ACTOR_NAME);
    eq(value("SELECT review_status FROM companies WHERE id = :id", ['id' => $r['company_id']]), null, 'settled');
    ReviewQueue::listItems('pending', 1); // the queue closes what was settled elsewhere when it is read
    eq(review($r['review_id'])['status'], 'accepted', 'proposal closed as accepted');
});

test('companies.update: one proposal per field, refused names; on a pending company directly', function () {
    $db = Database::getInstance();
    $acme = Company::idByName($db, 'ACME');
    $r = mcp('companies.update', ['company_id' => $acme, 'changes' => ['sector' => 'Energy', 'website' => 'acme.example']]);
    eq(count($r['review_ids']), 2, 'two proposals');
    $first = review($r['review_ids'][0]);
    eq([$first['kind'], $first['entity_type']], ['update', 'company'], 'kind');
    eq(value("SELECT sector FROM companies WHERE id = :id", ['id' => $acme]), null, 'not written');
    foreach ($r['review_ids'] as $id) {
        ReviewQueue::withdraw($id);
    }
    ok(str_contains(refused('companies.update', ['company_id' => $acme, 'changes' => ['name' => 'Muster Verlag']]), 'already a company'), 'name taken');
    ok(str_contains(refused('companies.update', ['company_id' => $acme, 'changes' => ['name' => '']]), 'cannot lose its name'), 'no name');
    ok(str_contains(refused('companies.update', ['company_id' => $acme, 'changes' => ['phone' => '1']]), 'Unknown company field'), 'unknown field');

    $pending = (int) value("SELECT id FROM companies WHERE name = 'Muster Verlag'");
    eq(mcp('companies.update', ['company_id' => $pending, 'changes' => ['sector' => 'Publishing']])['status'], 'updated_pending_record', 'direct');
    eq(value("SELECT sector FROM companies WHERE id = :id", ['id' => $pending]), 'Publishing', 'written');
});

test('accepting a proposed company clears its mark', function () {
    $id = (int) value("SELECT id FROM companies WHERE name = 'Muster Verlag'");
    ReviewQueue::accept((int) ReviewQueue::pendingCreateFor('company', $id)['id']);
    eq(value("SELECT review_status FROM companies WHERE id = :id", ['id' => $id]), null, 'accepted');
});

// =============================================================================
// Invoice uploads into one organisation's drop zone
// =============================================================================

test('bookkeeping.upload_pdf lands in the drop zone of the org named, else the company\'s', function () {
    $pdf = base64_encode("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");

    $r = mcp('bookkeeping.upload_pdf', ['filename' => 'verein.pdf', 'content_base64' => $pdf, 'org' => 'da']);
    eq($r['org'], 'da', 'answer');
    ok(str_contains($r['message'], 'Disinfo Awareness'), 'message names it');
    eq(value("SELECT entity FROM bookkeeping_pdfs WHERE id = :id", ['id' => $r['pdf_id']]), 'da', 'stored for da');
    eq(array_column(mcp('bookkeeping.pool', ['org' => 'da'])['pdfs'], 'original_name'), ['verein.pdf'], 'in da\'s pool');
    eq(mcp('bookkeeping.pool', ['org' => 'dc'])['pdfs'], [], 'not in dc\'s');

    $r = mcp('bookkeeping.upload_pdf', ['filename' => 'firma.pdf', 'content_base64' => $pdf]);
    eq(value("SELECT entity FROM bookkeeping_pdfs WHERE id = :id", ['id' => $r['pdf_id']]), 'dc', 'without org: dc');
});

// =============================================================================

$failed = 0;
foreach ($results as [$name, $passed, $message]) {
    echo ($passed ? '  ok   ' : '  FAIL ') . $name . ($passed ? '' : "\n         " . $message) . "\n";
    $failed += $passed ? 0 : 1;
}
echo "\n" . (count($results) - $failed) . '/' . count($results) . " passed\n";
exit($failed ? 1 : 0);
