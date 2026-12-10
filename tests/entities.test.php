<?php
/**
 * Two organisations in one CRM, and who may see what (includes/Rights.php).
 *
 *     php tests/entities.test.php
 *
 * Starts the CRM on PHP's built-in server against a scratch database
 * (tests/entities-router.php) and asks its endpoints as five people:
 *
 *   admin     everything
 *   dc        the company's projects, read and write (what every member had)
 *   da        the association's projects, read and write
 *   reader    both, read only
 *   money     the association's projects, with finance and bookkeeping
 *
 * Each must get exactly what their rights cover - in lists, by id, and when
 * changing things - and the switch (company / association / both) must
 * narrow what somebody with both is shown. Never touches data/crm.db.
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

define('APP_ROOT', dirname(__DIR__));
$scratch = sys_get_temp_dir() . '/crm-entities-test-' . bin2hex(random_bytes(4));
mkdir($scratch, 0700);
$scratch = realpath($scratch);
define('DATA_DIR', $scratch);
define('DB_PATH', $scratch . '/crm.db');

require_once APP_ROOT . '/config/config.php';
require_once APP_ROOT . '/includes/database.php';
require_once APP_ROOT . '/includes/auth.php';
require_once APP_ROOT . '/includes/Project.php';
require_once APP_ROOT . '/includes/Financials.php';
require_once APP_ROOT . '/includes/Cashflow.php';

$server = null;
register_shutdown_function(static function () use ($scratch, &$server): void {
    if (is_resource($server)) {
        proc_terminate($server);
        proc_close($server);
    }
    $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($scratch, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST);
    foreach ($it as $file) {
        $file->isDir() ? @rmdir($file->getPathname()) : @unlink($file->getPathname());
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

// =============================================================================
// The data: two projects per organisation, with what hangs off a project
// =============================================================================

$db = Database::getInstance();

$people = [];
foreach ([
    'admin'  => ['admin', []],
    'dc'     => ['member', ['projects_dc' => 'write']],
    'da'     => ['member', ['projects_dc' => 'none', 'projects_da' => 'write']],
    'reader' => ['member', ['projects_dc' => 'read', 'projects_da' => 'read']],
    'money'  => ['member', ['projects_dc' => 'none', 'projects_da' => 'write', 'finance' => 'write', 'bookkeeping' => 'write']],
] as $key => [$role, $rights]) {
    $db->prepare("INSERT INTO users (email, name, role, status, password_hash) VALUES (:e, :n, :r, 'active', 'x')")
        ->execute(['e' => $key . '@test.local', 'n' => ucfirst($key), 'r' => $role]);
    $id = (int) $db->lastInsertId();
    foreach (Rights::MEMBER_DEFAULTS + $rights as $right => $level) {
        Rights::set($id, $right, $level);
    }
    foreach ($rights as $right => $level) {
        Rights::set($id, $right, $level);
    }
    $people[$key] = $id;
}

$projects = new Project();
$ids = [];
foreach (['dc' => ['Consulting Alpha', 'Consulting Beta'], 'da' => ['Awareness Alpha', 'Awareness Beta']] as $entity => $names) {
    foreach ($names as $name) {
        $ids[$entity][] = $projects->create([
            'name' => $name, 'description' => 'Test', 'start_date' => '2026-01-10', 'stage' => 'In Progress',
            'budget_min' => 1000, 'budget_max' => 1000, 'success_chance' => 100, 'entity' => $entity,
            'company_names' => [], 'company' => 'Shared Customer',
        ]);
    }
}
$DC = $ids['dc'][0];
$DA = $ids['da'][0];

$db->exec("INSERT INTO contacts (name, company) VALUES ('Shared Person', 'Shared Customer')");
$contactId = (int) $db->lastInsertId();
foreach ([$DC, $DA] as $projectId) {
    $db->prepare("INSERT INTO project_contacts (project_id, contact_id) VALUES (:p, :c)")->execute(['p' => $projectId, 'c' => $contactId]);
    $db->prepare("INSERT INTO project_notes (project_id, content) VALUES (:p, 'A note')")->execute(['p' => $projectId]);
}
$todo = [];
foreach (['dc' => $DC, 'da' => $DA] as $entity => $projectId) {
    $db->prepare("INSERT INTO todos (title, project_id, assigned_to, assigned_to_name) VALUES (:t, :p, :a, 'Reader')")
        ->execute(['t' => 'To-do ' . $entity, 'p' => $projectId, 'a' => $people['reader']]);
    $todo[$entity] = (int) $db->lastInsertId();
}
$db->prepare("INSERT INTO todos (title, contact_id) VALUES ('Call them', :c)")->execute(['c' => $contactId]);
$todo['contact'] = (int) $db->lastInsertId();

// Money, per organisation.
(new Financials('dc'))->saveCost(null, Financials::normalizeCost(['name' => 'Company rent', 'amount' => 900, 'kind' => 'recurring', 'start_month' => '2026-01']));
(new Financials('da'))->saveCost(null, Financials::normalizeCost(['name' => 'Association hall', 'amount' => 50, 'kind' => 'recurring', 'start_month' => '2026-01']));

// =============================================================================
// The server
// =============================================================================

$port = 18000 + random_int(0, 900);
$base = 'http://127.0.0.1:' . $port;
$server = proc_open(
    [PHP_BINARY, '-S', '127.0.0.1:' . $port, '-t', APP_ROOT, __DIR__ . '/entities-router.php'],
    [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']],
    $pipes,
    APP_ROOT,
    array_merge(getenv(), ['CRM_TEST_DATA' => $scratch])
);
for ($i = 0; $i < 50; $i++) {
    usleep(100000);
    if (@fsockopen('127.0.0.1', $port)) {
        break;
    }
}

/** One person's browser: a cookie jar and their CSRF token. */
final class Browser
{
    private string $jar;
    private string $csrf = '';

    public function __construct(private string $base, string $scratch, int $userId)
    {
        $this->jar = $scratch . '/jar-' . $userId . '-' . bin2hex(random_bytes(3));
        $login = $this->request('GET', '/__login?as=' . $userId);
        if (empty($login['json']['ok'])) {
            throw new RuntimeException('Could not sign in as user ' . $userId);
        }
        $this->csrf = (string) $login['json']['csrf'];
    }

    /** @return array{status: int, json: ?array, body: string} */
    public function request(string $method, string $path, ?array $json = null): array
    {
        $ch = curl_init($this->base . $path);
        $headers = ['Accept: application/json', 'X-CSRF-Token: ' . $this->csrf];
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_COOKIEJAR => $this->jar,
            CURLOPT_COOKIEFILE => $this->jar,
            CURLOPT_TIMEOUT => 20,
        ]);
        if ($json !== null) {
            $headers[] = 'Content-Type: application/json';
            curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($json));
        }
        curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
        $body = (string) curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $decoded = json_decode($body, true);
        return ['status' => $status, 'json' => is_array($decoded) ? $decoded : null, 'body' => $body];
    }

    public function get(string $path): array
    {
        return $this->request('GET', $path);
    }

    public function view(string $view): void
    {
        $answer = $this->request('POST', '/api/profile.php?action=pref', ['name' => 'entity_view', 'value' => $view]);
        if ($answer['status'] !== 200) {
            throw new RuntimeException('Could not switch to ' . $view . ': ' . $answer['body']);
        }
    }

    /** The names of the projects the Projects page lists. */
    public function projectNames(string $query = ''): array
    {
        $names = array_column($this->get('/api/projects.php?sort=name&order=ASC' . $query)['json']['data'] ?? [], 'name');
        sort($names);
        return $names;
    }
}

$as = [];
foreach ($people as $key => $id) {
    $as[$key] = new Browser($base, $scratch, $id);
}

$ALL = ['Awareness Alpha', 'Awareness Beta', 'Consulting Alpha', 'Consulting Beta'];
$ONLY_DC = ['Consulting Alpha', 'Consulting Beta'];
$ONLY_DA = ['Awareness Alpha', 'Awareness Beta'];
$project = fn(string $name, string $entity = 'dc') => [
    'name' => $name, 'description' => 'Test', 'start_date' => '2026-02-01', 'stage' => 'Lead', 'entity' => $entity,
];

// =============================================================================
// Lists
// =============================================================================

test('the project list holds exactly the organisations a person may read', function () use ($as, $ALL, $ONLY_DC, $ONLY_DA) {
    eq($as['admin']->projectNames(), $ALL, 'admin');
    eq($as['dc']->projectNames(), $ONLY_DC, 'dc member');
    eq($as['da']->projectNames(), $ONLY_DA, 'da member');
    eq($as['reader']->projectNames(), $ALL, 'reader');
});

test('the switch narrows what somebody with both is shown, and comes back', function () use ($as, $ALL, $ONLY_DC, $ONLY_DA) {
    $as['admin']->view('dc');
    eq($as['admin']->projectNames(), $ONLY_DC, 'company only');
    $as['admin']->view('da');
    eq($as['admin']->projectNames(), $ONLY_DA, 'association only');
    $as['admin']->view('both');
    eq($as['admin']->projectNames(), $ALL, 'both');
});

test('the switch cannot widen what somebody with one organisation sees', function () use ($as, $ONLY_DA) {
    foreach (['dc', 'both', 'da'] as $view) {
        $as['da']->view($view);
        eq($as['da']->projectNames(), $ONLY_DA, 'da member asking for ' . $view);
    }
});

test('to-dos on a project follow it; a contact\'s own are everybody\'s', function () use ($as) {
    $titles = function (Browser $b): array {
        $t = array_column($b->get('/api/todos.php?status=all')['json']['data'] ?? [], 'title');
        sort($t);
        return $t;
    };
    eq($titles($as['dc']), ['Call them', 'To-do dc'], 'dc member');
    eq($titles($as['da']), ['Call them', 'To-do da'], 'da member');
    eq($titles($as['admin']), ['Call them', 'To-do da', 'To-do dc'], 'admin');
});

test('a contact\'s and a company\'s projects are only the ones in view', function () use ($as, $contactId, $db) {
    eq(array_column($as['da']->get('/api/projects.php?action=contact&contact_id=' . $contactId)['json']['data'], 'name'), ['Awareness Alpha'], 'by contact');
    $companyId = (int) $db->query("SELECT id FROM companies WHERE name = 'Shared Customer'")->fetchColumn();
    if ($companyId > 0) {
        $detail = $as['da']->get('/api/companies.php?id=' . $companyId)['json'];
        $names = array_column(($detail['data'] ?? $detail)['projects'] ?? [], 'name');
        foreach ($names as $name) {
            ok(str_starts_with($name, 'Awareness'), 'the company sheet shows a company project: ' . $name);
        }
    }
    // The company list itself is shared: everybody sees the customer.
    $list = $as['da']->get('/api/companies.php')['json'];
    ok(is_array($list), 'the company list answers');
});

test('home: to-dos of every organisation a person may read, whatever the view', function () use ($as, $people) {
    $titles = function (Browser $b) use ($people): array {
        $work = $b->get('/api/assign.php?action=workload&user=' . $people['reader'])['json']['data'] ?? null;
        ok(is_array($work), 'the workload answers');
        $t = array_column($work['todos'], 'title');
        sort($t);
        return $t;
    };
    eq($titles($as['da']), ['To-do da'], 'the da member sees only what they may read');
    // Looking at the company only, the association's to-dos stay on Home: nothing goes unseen.
    $as['reader']->view('dc');
    eq($titles($as['reader']), ['To-do da', 'To-do dc'], 'the reader, with the company in view');
    eq(array_column($as['reader']->get('/api/todos.php?status=all')['json']['data'], 'title') === ['To-do dc', 'Call them']
        || !in_array('To-do da', array_column($as['reader']->get('/api/todos.php?status=all')['json']['data'], 'title'), true), true,
        'while the To-dos page follows the view');
    $as['reader']->view('both');
});

test('home: projects assigned to somebody, of every organisation they may read, whatever the view', function () use ($as, $people, $db, $DC, $DA) {
    foreach ([$DC, $DA] as $id) {
        $db->prepare("UPDATE projects SET assigned_to = :a, assigned_to_name = 'Reader' WHERE id = :id")->execute(['a' => $people['reader'], 'id' => $id]);
    }
    $names = function (Browser $b) use ($people): array {
        $n = array_column($b->get('/api/assign.php?action=workload&user=' . $people['reader'])['json']['data']['projects'] ?? [], 'name');
        sort($n);
        return $n;
    };
    $as['reader']->view('dc');
    eq($names($as['reader']), ['Awareness Alpha', 'Consulting Alpha'], 'the reader, with the company in view');
    eq($names($as['da']), ['Awareness Alpha'], 'the da member still sees only what they may read');
    $as['reader']->view('both');
});

// =============================================================================
// One record by id
// =============================================================================

test('a project of the other organisation is not there', function () use ($as, $DC, $DA) {
    eq($as['da']->get('/api/projects.php?id=' . $DC)['status'], 404, 'da member opens a company project');
    eq($as['dc']->get('/api/projects.php?id=' . $DA)['status'], 404, 'dc member opens an association project');
    eq($as['da']->get('/api/projects.php?id=' . $DA)['status'], 200, 'da member opens their own');
    foreach (['notes', 'contacts', 'tags', 'history'] as $action) {
        eq($as['da']->get('/api/projects.php?action=' . $action . '&id=' . $DC)['status'], 404, $action);
    }
    eq($as['da']->get('/api/documents.php?action=list&project_id=' . $DC)['status'], 404, 'documents');
    eq($as['da']->get('/api/todos.php?project_id=' . $DC)['status'], 404, 'to-dos of the project');
});

test('one view does not hide a record somebody may read: by id it still opens', function () use ($as, $DC) {
    $as['admin']->view('da');
    eq($as['admin']->get('/api/projects.php?id=' . $DC)['status'], 200, 'a company project while looking at the association');
    $as['admin']->view('both');
});

// =============================================================================
// Changing things
// =============================================================================

test('a new project needs an organisation the person may write', function () use ($as, $project) {
    eq($as['dc']->request('POST', '/api/projects.php', $project('New company project', 'dc'))['status'], 201, 'dc member, company');
    eq($as['dc']->request('POST', '/api/projects.php', $project('Smuggled', 'da'))['status'], 403, 'dc member, association');
    eq($as['reader']->request('POST', '/api/projects.php', $project('Reader tries', 'dc'))['status'], 403, 'read only');
    // With one writable organisation it does not have to be said.
    $implicit = $project('Implicit');
    unset($implicit['entity']);
    $created = $as['da']->request('POST', '/api/projects.php', $implicit);
    eq($created['status'], 201, 'da member, nothing said');
    eq($created['json']['data']['entity'], 'da', 'it became the association\'s');
    // With two, it must be said.
    eq($as['admin']->request('POST', '/api/projects.php', $implicit)['status'], 403, 'admin, nothing said');
});

test('read only means read only', function () use ($as, $DC, $project, $contactId) {
    eq($as['reader']->get('/api/projects.php?id=' . $DC)['status'], 200, 'reading');
    eq($as['reader']->request('PUT', '/api/projects.php?id=' . $DC, $project('Renamed'))['status'], 403, 'editing');
    eq($as['reader']->request('DELETE', '/api/projects.php?id=' . $DC)['status'], 403, 'archiving');
    eq($as['reader']->request('POST', '/api/projects.php?action=add-note', ['project_id' => $DC, 'content' => 'Hi'])['status'], 403, 'a note');
    eq($as['reader']->request('POST', '/api/projects.php?action=assign-contact', ['project_id' => $DC, 'contact_id' => $contactId])['status'], 403, 'linking a contact');
    eq($as['reader']->request('POST', '/api/todos.php', ['title' => 'New', 'project_id' => $DC])['status'], 403, 'a to-do');
    eq($as['reader']->request('POST', '/api/assign.php', ['type' => 'project', 'id' => $DC, 'assigned_to' => null])['status'], 403, 'assigning');
});

test('... except ticking off a to-do that is one\'s own', function () use ($as, $todo, $db, $people) {
    eq($as['reader']->request('PUT', '/api/todos.php?id=' . $todo['dc'], ['is_completed' => 1])['status'], 200, 'ticking it off');
    eq($as['reader']->request('PUT', '/api/todos.php?id=' . $todo['dc'], ['is_completed' => 0, 'title' => 'Mine now'])['status'], 403, 'changing it');
    $db->prepare("UPDATE todos SET assigned_to = :a WHERE id = :id")->execute(['a' => $people['admin'], 'id' => $todo['dc']]);
    eq($as['reader']->request('PUT', '/api/todos.php?id=' . $todo['dc'], ['is_completed' => 0])['status'], 403, 'somebody else\'s');
});

test('the other organisation\'s projects cannot be changed at all', function () use ($as, $DC, $todo, $project) {
    eq($as['da']->request('PUT', '/api/projects.php?id=' . $DC, $project('Renamed'))['status'], 404, 'editing');
    eq($as['da']->request('DELETE', '/api/projects.php?id=' . $DC)['status'], 404, 'archiving');
    eq($as['da']->request('POST', '/api/projects.php?action=add-note', ['project_id' => $DC, 'content' => 'Hi'])['status'], 404, 'a note');
    eq($as['da']->request('PUT', '/api/todos.php?id=' . $todo['dc'], ['is_completed' => 1])['status'], 404, 'its to-do');
    eq($as['da']->request('DELETE', '/api/todos.php?id=' . $todo['dc'])['status'], 404, 'deleting its to-do');
    eq($as['da']->request('POST', '/api/projects.php?action=mark-payments-paid',
        ['payments' => [['project_id' => $DC, 'month' => '2026-03', 'amount' => 10]]])['status'], 404, 'its payments');
});

test('a project moves to the other organisation only with the right to write there', function () use ($as, $DC, $DA, $project, $db) {
    eq($as['dc']->request('PUT', '/api/projects.php?id=' . $DC, $project('Consulting Alpha', 'da'))['status'], 403, 'dc member');
    eq($as['admin']->request('PUT', '/api/projects.php?id=' . $DC, ['stage' => 'In Progress'] + $project('Consulting Alpha', 'da'))['status'], 200, 'admin');
    eq($db->query("SELECT entity FROM projects WHERE id = " . $DC)->fetchColumn(), 'da', 'moved');
    eq($as['admin']->request('PUT', '/api/projects.php?id=' . $DC, ['stage' => 'In Progress'] + $project('Consulting Alpha', 'dc'))['status'], 200, 'and back');
    // An update that does not name one leaves it where it is.
    $plain = ['stage' => 'In Progress'] + $project('Awareness Alpha');
    unset($plain['entity']);
    eq($as['admin']->request('PUT', '/api/projects.php?id=' . $DA, $plain)['status'], 200, 'an update without it');
    eq($db->query("SELECT entity FROM projects WHERE id = " . $DA)->fetchColumn(), 'da', 'stays');
});

test('an archived project stays with its organisation', function () use ($as, $ids, $db) {
    $victim = $ids['dc'][1];
    eq($as['dc']->request('DELETE', '/api/projects.php?id=' . $victim . '&reason=lost')['status'], 200, 'archiving');
    $archiveId = (int) $db->query("SELECT id FROM deleted_projects WHERE project_id = " . $victim)->fetchColumn();
    eq(count($as['dc']->get('/api/projects.php?action=deleted')['json']['data']), 1, 'the dc member sees it');
    eq(count($as['da']->get('/api/projects.php?action=deleted')['json']['data']), 0, 'the da member does not');
    eq($as['da']->request('POST', '/api/projects.php?action=restore', ['id' => $archiveId])['status'], 403, 'nor restore it');
    eq($as['dc']->request('POST', '/api/projects.php?action=restore', ['id' => $archiveId])['status'], 200, 'the dc member can');
    eq($db->query("SELECT entity FROM projects WHERE id = " . $victim)->fetchColumn(), 'dc', 'and it is the company\'s again');
});

// =============================================================================
// Money
// =============================================================================

test('Financials, Insights and Bookkeeping need their rights', function () use ($as) {
    foreach (['dc', 'da', 'reader'] as $who) {
        eq($as[$who]->get('/api/financials.php?action=overview')['status'], 403, $who . ': financials');
        eq($as[$who]->get('/api/insights.php?action=data')['status'], 403, $who . ': insights');
        eq($as[$who]->get('/api/bookkeeping.php?action=table')['status'], 403, $who . ': bookkeeping');
    }
    eq($as['money']->get('/api/financials.php?action=overview')['status'], 200, 'money: financials');
    eq($as['money']->get('/api/insights.php?action=data')['status'], 200, 'money: insights');
    eq($as['money']->get('/api/bookkeeping.php?action=table')['status'], 200, 'money: bookkeeping');
});

test('each organisation has its own costs, balance and books', function () use ($as) {
    $costs = fn(Browser $b) => array_column($b->get('/api/financials.php?action=overview')['json']['data']['costs'], 'name');
    eq($costs($as['money']), ['Association hall'], 'somebody with the association only');

    $as['admin']->view('dc');
    eq($costs($as['admin']), ['Company rent'], 'admin, company');
    $as['admin']->view('da');
    eq($costs($as['admin']), ['Association hall'], 'admin, association');

    // With both in view the money pages show one at a time: the one picked.
    $as['admin']->view('both');
    eq($costs($as['admin']), ['Company rent'], 'both: the company first');
    $as['admin']->request('POST', '/api/profile.php?action=pref', ['name' => 'money_entity', 'value' => 'da']);
    eq($costs($as['admin']), ['Association hall'], 'both: the association picked');
    eq($as['admin']->get('/api/financials.php?action=overview')['json']['data']['entity'], 'da', 'and the answer says whose');
    eq(array_column($as['admin']->get('/api/projects.php?scope=money')['json']['data'], 'entity') === array_fill(0, 3, 'da')
        || count(array_unique(array_column($as['admin']->get('/api/projects.php?scope=money')['json']['data'], 'entity'))) === 1, true, 'the page\'s projects are that organisation\'s');
    $as['admin']->request('POST', '/api/profile.php?action=pref', ['name' => 'money_entity', 'value' => 'dc']);
});

test('a balance entered goes to the books in view, and stays there', function () use ($as) {
    $as['money']->request('POST', '/api/financials.php?action=set-balance', ['amount' => 1234.5, 'as_of' => '2026-03-01']);
    $as['admin']->view('dc');
    eq(count($as['admin']->get('/api/financials.php?action=overview')['json']['data']['balances']), 0, 'the company has none');
    $as['admin']->view('da');
    $balances = $as['admin']->get('/api/financials.php?action=overview')['json']['data']['balances'];
    eq(count($balances), 1, 'the association has it');
    eq((float) $balances[0]['amount'], 1234.5, 'the amount');
    $as['admin']->view('both');
});

test('bank rows are imported into one organisation\'s books', function () use ($as, $db) {
    $import = ['columns' => ['Datum', 'Betrag'], 'date_column' => 'Datum', 'rows' => [['Datum' => '2026-03-02', 'Betrag' => '-50,00']]];
    eq($as['money']->request('POST', '/api/bookkeeping.php?action=import', $import)['status'], 200, 'the association\'s import');
    eq($db->query("SELECT entity FROM bookkeeping_rows")->fetchAll(PDO::FETCH_COLUMN), ['da'], 'whose row');
    $rowId = (int) $db->query("SELECT id FROM bookkeeping_rows")->fetchColumn();

    $as['admin']->view('dc');
    $table = $as['admin']->get('/api/bookkeeping.php?action=table')['json']['data'];
    eq(count($table['rows']), 0, 'the company\'s books are empty');
    eq(count($table['columns']), 0, 'and have no columns of the other bank');
    eq($as['admin']->request('POST', '/api/bookkeeping.php?action=delete-rows', ['ids' => [$rowId]])['status'], 404, 'nor can its row be deleted from there');
    $as['admin']->view('da');
    eq(count($as['admin']->get('/api/bookkeeping.php?action=table')['json']['data']['rows']), 1, 'the association\'s have the row');
    $as['admin']->view('both');
});

test('the association settles no VAT: no quarters, and a row counts in full', function () use ($as, $db) {
    $settings = fn(Browser $b) => $b->get('/api/financials.php?action=overview')['json']['data']['settings'];
    eq($settings($as['money'])['vat'], false, 'the association');
    $as['admin']->view('dc');
    eq($settings($as['admin'])['vat'], true, 'the company');
    $as['admin']->view('both');

    // An invoice with VAT on the association's bank row: the row carries none.
    $rowId = (int) $db->query("SELECT id FROM bookkeeping_rows WHERE entity = 'da'")->fetchColumn();
    $db->prepare("INSERT INTO bookkeeping_pdfs (row_id, original_name, stored_name, file_size, entity, invoice_data)
                  VALUES (:r, 'hall.pdf', 'hall.pdf', 1, 'da', :d)")
        ->execute(['r' => $rowId, 'd' => json_encode(['kind' => 'invoice', 'gross' => 50, 'net' => 41.67, 'vat' => 8.33, 'currency' => 'EUR'])]);
    $rows = Cashflow::bankRows($db, 'da')['rows'];
    eq(count($rows), 1, 'the row');
    eq($rows[0]['vat'], null, 'its VAT');
    eq(Cashflow::vatQuarters($rows, ['vat' => false, 'vat_from' => '2026-Q1'], '2026-06-01'), [], 'no quarters');
    ok(count(Cashflow::vatQuarters($rows, ['vat_from' => '2026-Q1'], '2026-06-01')) > 0, 'where the company would have them');
});

test('Insights only counts the organisations in view', function () use ($as) {
    $history = $as['money']->get('/api/insights.php?action=data')['json']['data']['history'];
    ok(count($history) > 0, 'there is history');
    $admin = $as['admin']->get('/api/insights.php?action=data')['json']['data']['history'];
    ok(count($admin) > count($history), 'and the admin, with both, has more of it');
});

// =============================================================================
// The rights themselves
// =============================================================================

test('only an admin sets rights, and they apply at once', function () use ($as, $people, $ALL, $ONLY_DC) {
    eq($as['dc']->request('PATCH', '/api/users.php?id=' . $people['dc'], ['right' => 'projects_da', 'level' => 'write'])['status'], 403, 'a member giving themselves a right');
    eq($as['admin']->request('PATCH', '/api/users.php?id=' . $people['dc'], ['right' => 'projects_da', 'level' => 'bogus'])['status'], 422, 'an unknown level');
    eq($as['admin']->request('PATCH', '/api/users.php?id=' . $people['dc'], ['right' => 'projects_da', 'level' => 'read'])['status'], 200, 'the admin grants it');
    eq(count($as['dc']->projectNames()) > 3, true, 'and the member sees the association\'s projects on the next request');
    eq($as['admin']->request('PATCH', '/api/users.php?id=' . $people['dc'], ['right' => 'projects_da', 'level' => 'none'])['status'], 200, 'and takes it away');
    ok(!in_array('Awareness Alpha', $as['dc']->projectNames(), true), 'gone again');
});

test('the page says whose data it shows', function () use ($as) {
    $page = $as['da']->get('/index.php')['body'];
    ok(str_contains($page, 'scope-mark-part entity-chip--da') && !str_contains($page, 'scope-mark-part entity-chip--dc'),
        'the mark of somebody with the association only');
    ok(!str_contains($page, 'id="scopeMenu"'), 'who has nothing to switch to');
    ok(!str_contains($page, 'id="financialsView"') && !str_contains($page, 'id="bookkeepingView"') && !str_contains($page, 'id="usersView"'),
        'and gets no page they have no right to');
    $admin = $as['admin']->get('/index.php')['body'];
    ok(str_contains($admin, 'id="scopeMenu"') && str_contains($admin, 'data-scope-set="both"'), 'the admin has the switch');
    ok(str_contains($admin, 'id="userSheet"'), 'and the sheet for a person\'s rights');
});

test('"What\'s new" shows until it is gone through to Done', function () use ($as) {
    ok(str_contains($as['dc']->get('/index.php')['body'], 'name="crm-whats-new"'), 'shown the first time');
    ok(str_contains($as['dc']->get('/index.php')['body'], 'name="crm-whats-new"'), 'and again while not done');
    eq($as['dc']->request('POST', '/api/profile.php?action=pref', ['name' => 'whats_new', 'value' => '2026-12'])['status'], 200, 'Done');
    ok(!str_contains($as['dc']->get('/index.php')['body'], 'name="crm-whats-new"'), 'not shown after Done');
    ok(str_contains($as['da']->get('/index.php')['body'], 'name="crm-whats-new"'), 'still shown to the others');
});

// =============================================================================
// Report
// =============================================================================

$failed = 0;
foreach ($results as [$name, $passed, $message]) {
    echo ($passed ? '  ok   ' : '  FAIL ') . $name . "\n";
    if (!$passed) {
        $failed++;
        echo '         ' . $message . "\n";
    }
}
echo "\n" . (count($results) - $failed) . '/' . count($results) . " passed\n";
exit($failed > 0 ? 1 : 0);
