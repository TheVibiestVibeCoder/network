<?php
/**
 * Assignment API Endpoint
 *
 * Who is responsible for a contact, project or to-do - and the per-person
 * workload that the "My Work" view is built from.
 *
 * Assigning is deliberately open to every signed-in user, not just admins:
 * handing a job to a colleague is ordinary teamwork, not administration. What
 * is *not* open is inventing an assignee - the target must be a real, active
 * account (or the owner), checked here rather than trusted from the client.
 *
 * All three record types are served by this one endpoint so that the table
 * whitelist, the assignee check and the activity logging exist exactly once.
 */

define('APP_ROOT', dirname(__DIR__));

require_once APP_ROOT . '/config/config.php';
require_once APP_ROOT . '/includes/database.php';
require_once APP_ROOT . '/includes/auth.php';
require_once APP_ROOT . '/includes/Project.php';
require_once APP_ROOT . '/includes/TodoLink.php';
require_once APP_ROOT . '/includes/AssignmentFeed.php';

header('Content-Type: application/json');
Auth::sendSecurityHeaders();

if (!Auth::isAuthenticated()) {
    http_response_code(401);
    echo json_encode(['error' => 'Unauthorized']);
    exit;
}

/**
 * The only tables that may be assigned, and how to describe one in the log.
 *
 * This map is the whitelist: a type that is not a key here never reaches SQL,
 * so the table name interpolated into the statements below is always one of
 * these three literals and never anything a caller supplied.
 */
const ASSIGNABLE = [
    'contact' => ['table' => 'contacts', 'label' => 'Kontakt', 'title' => 'name'],
    'project' => ['table' => 'projects', 'label' => 'Projekt', 'title' => 'name'],
    'todo'    => ['table' => 'todos',    'label' => 'To-do',   'title' => 'title'],
    // A bookkeeping row has no name of its own - the date is the only single
    // column every import is guaranteed to have - so that is what it is called
    // in the log. The readable summary is built from the row's own columns
    // where it is shown, in the workload below.
    'bookkeeping' => ['table' => 'bookkeeping_rows', 'label' => 'Buchhaltung', 'title' => 'row_date'],
];

/** Sentinel for the owner identity, which has no users row. */
const ASSIGNEE_OWNER = 0;

$method = $_SERVER['REQUEST_METHOD'];
$action = $_GET['action'] ?? '';

if (in_array($method, ['POST', 'PUT', 'PATCH', 'DELETE'], true)) {
    Auth::requireCsrfToken();
}

try {
    if ($method === 'GET' && $action === 'workload') {
        handleWorkload($_GET['user'] ?? 'me');
    } elseif ($method === 'GET' && $action === 'news') {
        $me = resolveWorkloadTarget('me');
        respond(['success' => true, 'data' => AssignmentFeed::news(Database::getInstance(), (int) $me['id'])]);
    } elseif ($method === 'POST' && $action === 'news-seen') {
        $me = resolveWorkloadTarget('me');
        AssignmentFeed::markSeen(Database::getInstance(), (int) $me['id']);
        respond(['success' => true]);
    } elseif ($method === 'GET' && $action === 'summary') {
        handleSummary();
    } elseif ($method === 'POST') {
        handleAssign();
    } else {
        http_response_code(400);
        echo json_encode(['error' => 'Unknown action']);
    }
} catch (Throwable $e) {
    error_log('assign endpoint error: ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'An internal error occurred']);
}

// -----------------------------------------------------------------------------
// Write
// -----------------------------------------------------------------------------

/**
 * Set or clear the assignee on one record, or on several ({ids: [...]}).
 */
function handleAssign(): void
{
    $input = Auth::getJsonInput();
    if (!is_array($input)) {
        respond(['error' => 'Invalid request body.'], 400);
    }

    $type = (string) ($input['type'] ?? '');
    if (!isset(ASSIGNABLE[$type])) {
        respond(['error' => 'Unknown record type.'], 422);
    }
    // Bookkeeping rows only for those with the bookkeeping right.
    if ($type === 'bookkeeping' && !Rights::can('bookkeeping', 'write')) {
        respond(['error' => 'You do not have access to this.'], 403);
    }

    // resolveAssignee refuses anything that is not a real, active account.
    $assignee = resolveAssignee($input['assigned_to'] ?? null);
    if ($assignee === false) {
        respond(['error' => 'That person cannot be assigned work.'], 422);
    }

    $db = Database::getInstance();

    // Several records at once, from the bookkeeping selection bar. Records that
    // are gone or cannot take the assignee are skipped rather than failing the
    // lot, and the caller is told how many.
    if (array_key_exists('ids', $input)) {
        $ids = is_array($input['ids'])
            ? array_values(array_unique(array_filter(array_map('intval', $input['ids']), fn($id) => $id > 0)))
            : [];
        if (!$ids || count($ids) > 1000) {
            respond(['error' => 'A list of record ids is required.'], 422);
        }

        $assigned = [];
        foreach ($ids as $id) {
            if (assignRecord($db, $type, $id, $assignee) === 'ok') {
                $assigned[] = $id;
            }
        }

        respond([
            'success' => true,
            'data' => [
                'ids' => $assigned,
                'skipped' => count($ids) - count($assigned),
                'type' => $type,
                'assigned_to' => $assignee['id'],
                'assigned_to_name' => $assignee['name'],
            ],
        ]);
    }

    $id = isset($input['id']) ? (int) $input['id'] : 0;
    if ($id <= 0) {
        respond(['error' => 'A record id is required.'], 422);
    }

    $result = assignRecord($db, $type, $id, $assignee);
    if ($result === 'missing') {
        respond(['error' => ucfirst($type) . ' not found.'], 404);
    }
    if ($result === 'has_pdf') {
        respond(['error' => 'That row already has its invoice, so there is nothing to hand over.'], 409);
    }

    respond([
        'success' => true,
        'data' => [
            'id' => $id,
            'type' => $type,
            'assigned_to' => $assignee['id'],
            'assigned_to_name' => $assignee['name'],
        ],
    ]);
}

/**
 * Put one record on somebody's plate (or nobody's), log it and tell the
 * assignee. Says 'missing' when there is no such record and 'has_pdf' for a
 * bookkeeping row whose invoice is already filed.
 */
function assignRecord(PDO $db, string $type, int $id, array $assignee): string
{
    // A project, or a to-do on one, only by somebody who may change that project.
    if ($type === 'project' || $type === 'todo') {
        $projectId = $id;
        if ($type === 'todo') {
            $stmt = $db->prepare("SELECT COALESCE(t.project_id, m.project_id) FROM todos t
                                  LEFT JOIN todos m ON m.id = t.parent_todo_id WHERE t.id = :id");
            $stmt->execute(['id' => $id]);
            $projectId = (int) $stmt->fetchColumn();
        }
        if ($projectId > 0) {
            $entity = Rights::projectEntity($projectId);
            if ($entity !== null && !Rights::canReadEntity($entity)) {
                return 'missing';
            }
            if ($entity !== null && !Rights::canWriteEntity($entity)) {
                respond(['error' => 'You can only read this project.'], 403);
            }
        }
    }
    $spec = ASSIGNABLE[$type];
    $table = $spec['table'];
    $titleColumn = $spec['title'];

    $stmt = $db->prepare(
        "SELECT id, " . $titleColumn . " AS title, assigned_to, assigned_to_name FROM " . $table . " WHERE id = :id"
    );
    $stmt->execute(['id' => $id]);
    $record = $stmt->fetch();

    if (!$record) {
        return 'missing';
    }

    // A bookkeeping row whose invoice is already filed is finished work. It
    // would be accepted here and then never show up on the home page, which
    // reads as the assignment having silently failed - so say so instead.
    if ($type === 'bookkeeping' && $assignee['id'] !== null && bookkeepingRowHasPdf($db, $id)) {
        return 'has_pdf';
    }

    $update = $db->prepare(
        "UPDATE " . $table . "
         SET assigned_to = :assigned_to, assigned_to_name = :assigned_to_name
         WHERE id = :id"
    );
    $update->execute([
        'id' => $id,
        'assigned_to' => $assignee['id'],
        'assigned_to_name' => $assignee['name'],
    ]);

    logAssignment($type, $spec['label'], (string) ($record['title'] ?? ''), $record, $assignee);

    // For the assignee's "New for you" on the home page.
    $before = $record['assigned_to'] === null ? null : (int) $record['assigned_to'];
    if ($before !== $assignee['id']) {
        $me = resolveWorkloadTarget('me');
        AssignmentFeed::record($db, $type, $id, $assignee['id'], (int) $me['id'], $me['name']);
    }

    return 'ok';
}

/**
 * Turn whatever the client sent into a real assignee, or false if it is not one.
 *
 * Accepts null / '' (unassign) or a users.id. An account that is disabled or
 * does not exist is refused: work must never be parked on somebody who cannot
 * sign in to see it. The owner login is refused too - it is the recovery
 * account, not a team member. Records assigned to it earlier keep that value
 * until someone reassigns them.
 *
 * @return array{id: ?int, name: ?string}|false
 */
function resolveAssignee($raw)
{
    if ($raw === null || $raw === '' || $raw === 'none') {
        return ['id' => null, 'name' => null];
    }

    if ($raw === 'owner' || (is_numeric($raw) && (int) $raw === ASSIGNEE_OWNER)) {
        return false;
    }

    if (!is_numeric($raw)) {
        return false;
    }

    $userId = (int) $raw;
    if ($userId <= 0) {
        return false;
    }

    $db = Database::getInstance();
    $stmt = $db->prepare("SELECT id, name, status FROM users WHERE id = :id");
    $stmt->execute(['id' => $userId]);
    $user = $stmt->fetch();

    if (!$user || $user['status'] === User::STATUS_DISABLED) {
        return false;
    }

    return ['id' => (int) $user['id'], 'name' => (string) $user['name']];
}

// -----------------------------------------------------------------------------
// Read
// -----------------------------------------------------------------------------

/**
 * Everything currently on one person's plate.
 *
 * Defaults to the caller. Any signed-in user may look at any colleague's
 * workload - the same records are already readable in the ordinary views, so
 * this only re-sorts what they can see, and knowing who is busy is the point
 * of having assignments at all.
 */
function handleWorkload(string $who): void
{
    $target = resolveWorkloadTarget($who);
    if ($target === false) {
        respond(['error' => 'Unknown person.'], 404);
    }

    $db = Database::getInstance();

    // A single bound value used by all three queries. NULL needs IS NULL
    // rather than = NULL, so the two cases are separate statements.
    $isUnassigned = $target['id'] === null;

    $todos = fetchAssigned(
        $db,
        "SELECT t.id, t.title, t.description, t.due_date, t.priority, t.is_completed,
                t.contact_id, t.project_id, t.assigned_to, t.assigned_to_name, t.review_status,
                c.name AS contact_name, p.name AS project_name, p.entity AS project_entity
         FROM todos t
         LEFT JOIN contacts c ON c.id = t.contact_id
         LEFT JOIN projects p ON p.id = t.project_id
         WHERE t.parent_todo_id IS NULL
           -- To-dos of every organisation the person may read, whatever the
           -- view: on Home nothing assigned may go unseen.
           AND (t.project_id IS NULL OR " . Rights::entitySql('p.entity', true) . ") AND ",
        't.assigned_to',
        $isUnassigned,
        $target['id'],
        "ORDER BY t.is_completed ASC,
                  CASE WHEN t.due_date IS NULL OR t.due_date = '' THEN 1 ELSE 0 END ASC,
                  t.due_date ASC, t.created_at DESC"
    );

    $projects = fetchAssigned(
        $db,
        // open_todos counts every open to-do on the project, whoever it is
        // assigned to: the home page shows how much is left on it.
        "SELECT id, name, company, product, stage, entity, start_date, estimated_completion,
                success_chance, assigned_to, assigned_to_name, review_status,
                (SELECT COUNT(*) FROM todos ot
                 WHERE ot.project_id = projects.id AND ot.parent_todo_id IS NULL
                   AND ot.is_completed = 0) AS open_todos
         FROM projects
         WHERE " . Project::activeStageSql() . " AND " . Rights::entitySql('entity', true) . " AND ",
        'assigned_to',
        $isUnassigned,
        $target['id'],
        // Only live work: leads are not work yet, finished projects no longer
        // are. The rest keep the Projects view's pipeline order - what is
        // running first, then what is being won.
        "ORDER BY " . Project::stageRankSql() . " ASC, name COLLATE NOCASE ASC"
    );

    $contacts = fetchAssigned(
        $db,
        "SELECT id, name, company, location, email, phone, assigned_to, assigned_to_name, review_status
         FROM contacts
         WHERE ",
        'assigned_to',
        $isUnassigned,
        $target['id'],
        "ORDER BY name COLLATE NOCASE ASC"
    );

    // "Unassigned" deliberately does not list bookkeeping rows: almost every
    // row ever imported is unassigned, and burying three real contacts under a
    // thousand bank lines would make that view useless.
    // Bookkeeping is for administrators only; nobody else sees its rows here.
    $bookkeeping = ($isUnassigned || !Rights::can('bookkeeping', 'write') || !bookkeepingAssignable($db))
        ? []
        : fetchBookkeeping($db, $target['id']);

    TodoLink::attach($db, $todos);

    $openTodos = 0;
    foreach ($todos as $todo) {
        if ((int) $todo['is_completed'] === 0) {
            $openTodos++;
        }
    }

    respond([
        'success' => true,
        'person' => $target,
        'data' => [
            'todos' => $todos,
            'projects' => $projects,
            'contacts' => $contacts,
            'bookkeeping' => $bookkeeping,
        ],
        'counts' => [
            'todos_open' => $openTodos,
            'todos_total' => count($todos),
            'projects' => count($projects),
            'contacts' => count($contacts),
            'bookkeeping' => count($bookkeeping),
        ],
    ]);
}

/**
 * Does this bookkeeping row already have its invoice attached?
 */
function bookkeepingRowHasPdf(PDO $db, int $rowId): bool
{
    $stmt = $db->prepare("SELECT id FROM bookkeeping_pdfs WHERE row_id = :row_id LIMIT 1");
    $stmt->execute(['row_id' => $rowId]);

    return (bool) $stmt->fetchColumn();
}

/**
 * Is there a bookkeeping table with an assignee column to read?
 *
 * The bookkeeping tables are created by their own endpoint the first time that
 * view is opened, so on an instance where nobody has been there yet they do not
 * exist at all. pragma_table_info answers with an empty set for a missing table
 * rather than raising, which is exactly the check needed here - the home page
 * must not fall over because a feature has never been used.
 */
function bookkeepingAssignable(PDO $db): bool
{
    static $available = null;
    if ($available !== null) {
        return $available;
    }

    try {
        $stmt = $db->query("SELECT name FROM pragma_table_info('bookkeeping_rows')");
        $columns = $stmt ? $stmt->fetchAll(PDO::FETCH_COLUMN) : [];
        $available = in_array('assigned_to', $columns, true);
    } catch (Throwable $e) {
        $available = false;
    }

    return $available;
}

/**
 * The bookkeeping rows on one person's plate, each with a readable label.
 *
 * A row is a bag of imported CSV columns, so the label is built the same way
 * the bookkeeping table builds its own row summaries: the first few non-empty
 * values in column order. Rows that already have their invoice are left out -
 * attaching one clears the assignment anyway, and an older row that kept both
 * is finished work either way.
 */
function fetchBookkeeping(PDO $db, ?int $assignee): array
{
    $columns = $db->query("SELECT name FROM bookkeeping_columns ORDER BY position, id")
        ->fetchAll(PDO::FETCH_COLUMN);

    $stmt = $db->prepare("
        SELECT r.id, r.row_date, r.data, r.no_pdf_needed, r.excluded,
               r.assigned_to, r.assigned_to_name
        FROM bookkeeping_rows r
        LEFT JOIN bookkeeping_pdfs p ON p.row_id = r.id
        WHERE r.assigned_to = :assignee AND p.id IS NULL AND " . Rights::entitySql('r.entity') . "
        ORDER BY (r.row_date IS NULL), r.row_date DESC, r.id DESC
    ");
    $stmt->execute(['assignee' => $assignee]);

    $rows = [];
    foreach ($stmt->fetchAll() as $row) {
        $data = json_decode((string) $row['data'], true);
        if (!is_array($data)) {
            $data = [];
        }

        $parts = [];
        foreach ($columns as $column) {
            $value = trim((string) ($data[$column] ?? ''));
            if ($value !== '' && count($parts) < 3) {
                $parts[] = assignDisplayValue($value);
            }
        }

        $rows[] = [
            'id' => (int) $row['id'],
            'row_date' => $row['row_date'],
            'summary' => $parts ? implode(' · ', $parts) : ('Row #' . (int) $row['id']),
            // The same values one by one (date, partner, amount in the
            // bank's column order), for Home's cards.
            'parts' => $parts,
            'no_pdf_needed' => (int) $row['no_pdf_needed'] === 1,
            'excluded' => (int) $row['excluded'] === 1,
            'assigned_to' => $row['assigned_to'] === null ? null : (int) $row['assigned_to'],
            'assigned_to_name' => $row['assigned_to_name'],
        ];
    }

    return $rows;
}

/**
 * Run one workload query, choosing between "= :id" and "IS NULL".
 */
function fetchAssigned(PDO $db, string $head, string $column, bool $isUnassigned, ?int $id, string $tail): array
{
    // $column is a literal from this file, never caller input.
    $condition = $isUnassigned ? ($column . ' IS NULL') : ($column . ' = :assignee');

    $stmt = $db->prepare($head . $condition . ' ' . $tail);
    $stmt->execute($isUnassigned ? [] : ['assignee' => $id]);

    return $stmt->fetchAll();
}

/**
 * How much is on everyone's plate - used for the counts in the person switcher.
 */
function handleSummary(): void
{
    $db = Database::getInstance();
    $counts = [];

    $tables = ['todos' => 'todos', 'projects' => 'projects', 'contacts' => 'contacts'];
    if (Rights::can('bookkeeping', 'write') && bookkeepingAssignable($db)) {
        $tables['bookkeeping'] = 'bookkeeping_rows';
    }

    foreach ($tables as $key => $table) {
        $extra = '';
        if ($table === 'todos') {
            $extra = ' AND parent_todo_id IS NULL AND is_completed = 0'
                . ' AND (project_id IS NULL OR project_id IN (SELECT id FROM projects WHERE ' . Rights::entitySql('entity', true) . '))';
        } elseif ($table === 'projects') {
            // Same rule as the workload list: only projects in an active stage.
            // Like the to-dos: every organisation the person may read, whatever the view.
            $extra = ' AND ' . Project::activeStageSql() . ' AND ' . Rights::entitySql('entity', true);
        } elseif ($table === 'bookkeeping_rows') {
            // Same rule as the workload list: a row with its invoice attached
            // is no longer work, whatever its assignee column still says.
            $extra = ' AND id NOT IN (SELECT row_id FROM bookkeeping_pdfs WHERE row_id IS NOT NULL)'
                . ' AND ' . Rights::entitySql('entity');
        }

        $sql = "SELECT assigned_to, COUNT(*) AS total FROM " . $table
             . " WHERE assigned_to IS NOT NULL" . $extra . " GROUP BY assigned_to";

        foreach ($db->query($sql) as $row) {
            $bucket = (string) (int) $row['assigned_to'];
            if (!isset($counts[$bucket])) {
                $counts[$bucket] = ['todos' => 0, 'projects' => 0, 'contacts' => 0, 'bookkeeping' => 0];
            }
            $counts[$bucket][$key] = (int) $row['total'];
        }
    }

    // The buckets are keyed by numeric user id, which json_encode would turn
    // into a JSON array as soon as they happen to run 0,1,2... Force an object
    // so the client can always look a person up by key.
    respond(['success' => true, 'counts' => (object) $counts]);
}

/**
 * Resolve the person whose workload is being asked for.
 *
 * @return array{id: ?int, name: string, is_owner: bool, unassigned: bool}|false
 */
function resolveWorkloadTarget(string $who)
{
    if ($who === 'me' || $who === '') {
        $me = Auth::currentUser();
        return [
            'id' => $me['is_owner'] ? ASSIGNEE_OWNER : (int) $me['id'],
            'name' => $me['name'],
            'is_owner' => (bool) $me['is_owner'],
            'unassigned' => false,
        ];
    }

    if ($who === 'unassigned') {
        return ['id' => null, 'name' => 'Unassigned', 'is_owner' => false, 'unassigned' => true];
    }

    if ($who === 'owner' || (is_numeric($who) && (int) $who === ASSIGNEE_OWNER)) {
        return [
            'id' => ASSIGNEE_OWNER,
            'name' => OWNER_DISPLAY_NAME,
            'is_owner' => true,
            'unassigned' => false,
        ];
    }

    if (!is_numeric($who)) {
        return false;
    }

    $db = Database::getInstance();
    $stmt = $db->prepare("SELECT id, name FROM users WHERE id = :id");
    $stmt->execute(['id' => (int) $who]);
    $user = $stmt->fetch();

    if (!$user) {
        return false;
    }

    return [
        'id' => (int) $user['id'],
        'name' => (string) $user['name'],
        'is_owner' => false,
        'unassigned' => false,
    ];
}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

/**
 * Put the change on the shared timeline, so a reassignment is as visible as any
 * other edit. Nothing is logged when the assignee did not actually change.
 */
function logAssignment(string $type, string $label, string $title, array $record, array $assignee): void
{
    $before = $record['assigned_to'] === null ? null : (int) $record['assigned_to'];
    if ($before === $assignee['id']) {
        return;
    }

    // The timeline is a per-contact and per-project thing. A bookkeeping row
    // belongs to neither, and an entry that links to nothing is only noise in
    // the feed, so that one change is not logged.
    if ($type === 'bookkeeping') {
        return;
    }

    $content = $assignee['name'] === null
        ? $label . ' freigegeben: ' . $title
        : $label . ' zugewiesen an ' . $assignee['name'] . ': ' . $title;

    try {
        $actor = Auth::actor();
        $db = Database::getInstance();

        $entryType = $type === 'project' ? 'project_activity' : 'contact_activity';
        $columns = "entry_type, action, content, actor_id, actor_name";
        $values = ":entry_type, 'assigned', :content, :actor_id, :actor_name";
        $params = [
            'entry_type' => $entryType,
            'content' => $content,
            'actor_id' => $actor['id'],
            'actor_name' => $actor['name'],
        ];

        // Link the entry back to whatever it is about, so the calendar can
        // still navigate to the record.
        if ($type === 'project') {
            $columns .= ", project_id, project_name";
            $values .= ", :project_id, :project_name";
            $params['project_id'] = (int) $record['id'];
            $params['project_name'] = $title;
        } elseif ($type === 'contact') {
            $columns .= ", contact_id, contact_name";
            $values .= ", :contact_id, :contact_name";
            $params['contact_id'] = (int) $record['id'];
            $params['contact_name'] = $title;
        }

        $stmt = $db->prepare("INSERT INTO activity_events (" . $columns . ") VALUES (" . $values . ")");
        $stmt->execute($params);
    } catch (Throwable $e) {
        error_log('assignment log failed: ' . $e->getMessage());
    }
}

function respond(array $payload, int $status = 200): void
{
    http_response_code($status);
    echo json_encode($payload);
    exit;
}

/**
 * A bank statement's value the way the CRM writes it everywhere
 * (assets/js/format.js): "19.09.2026" -> "Sep 19", "-1950,00" ->
 * "−1.950,00 €". Anything else as imported.
 */
function assignDisplayValue(string $value): string
{
    if (preg_match('/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/', $value, $m) || preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $value, $m)) {
        [$day, $month, $year] = strlen($m[1]) === 4 ? [(int) $m[3], (int) $m[2], (int) $m[1]] : [(int) $m[1], (int) $m[2], (int) $m[3]];
        if (checkdate($month, $day, $year)) {
            $label = date('M', mktime(0, 0, 0, $month, 1, $year)) . ' ' . $day;
            return $year === (int) date('Y') ? $label : $label . ', ' . $year;
        }
    }

    if (preg_match('/^([+-]?)(\d{1,3}(?:\.?\d{3})*),(\d{2})$/', $value, $m)) {
        $amount = number_format((float) (str_replace('.', '', $m[2]) . '.' . $m[3]), 2, ',', '.');
        return ($m[1] === '-' ? "\u{2212}" : '') . $amount . ' €';
    }

    return $value;
}

