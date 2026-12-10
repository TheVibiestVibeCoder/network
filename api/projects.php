<?php
/**
 * Projects API Endpoint
 * Handles CRUD operations for projects
 */

define('APP_ROOT', dirname(__DIR__));

require_once APP_ROOT . '/config/config.php';
require_once APP_ROOT . '/includes/database.php';
require_once APP_ROOT . '/includes/auth.php';
require_once APP_ROOT . '/includes/Project.php';
require_once APP_ROOT . '/includes/ReviewQueue.php';
require_once APP_ROOT . '/includes/ProjectSummary.php';

// Set JSON response headers and security headers
header('Content-Type: application/json');
Auth::sendSecurityHeaders();

// Check authentication
if (!Auth::isAuthenticated()) {
    http_response_code(401);
    echo json_encode(['error' => 'Unauthorized']);
    exit;
}

// Get request method and action
$method = $_SERVER['REQUEST_METHOD'];
$action = $_GET['action'] ?? '';
$id = isset($_GET['id']) ? (int) $_GET['id'] : null;

// Require CSRF token for state-changing requests
if (in_array($method, ['POST', 'PUT', 'DELETE'], true)) {
    Auth::requireCsrfToken();
}

// Initialize project model
$projectModel = new Project();

// Whose projects the caller may read and change (Rights.php) - checked here,
// before any handler runs, so no action can forget it.
guardProjectAccess($projectModel, $method, $action, $id);

try {
    switch ($method) {
        case 'GET':
            handleGet($projectModel, $action, $id);
            break;

        case 'POST':
            handlePost($projectModel, $action);
            break;

        case 'PUT':
            handlePut($projectModel, $id);
            break;

        case 'DELETE':
            handleDelete($projectModel, $action, $id);
            break;

        default:
            http_response_code(405);
            echo json_encode(['error' => 'Method not allowed']);
    }
} catch (Throwable $e) {
    http_response_code(500);
    echo json_encode(['error' => 'An internal error occurred']);
}

/**
 * Refuse what the caller's rights do not cover.
 *
 * Reading one project needs the right to read its entity; every change needs
 * the right to write it. Lists are narrowed in the model (Rights::entitySql).
 */
function guardProjectAccess(Project $model, string $method, string $action, ?int $id): void
{
    $db = Database::getInstance();
    $input = in_array($method, ['POST', 'PUT', 'DELETE'], true) ? Auth::getJsonInput() : null;
    $input = is_array($input) ? $input : [];
    $bodyProject = parsePositiveId($input['project_id'] ?? null);

    if ($method === 'GET') {
        if ($id !== null) {
            Rights::requireProject($id, 'read');
        }
        return;
    }

    if ($method === 'POST') {
        switch ($action) {
            case 'save-products':
            case 'add-product':
                if (Rights::writableEntities() === []) {
                    Rights::refuse();
                }
                return;
            case 'summary-refresh':
                Rights::requireProject(parsePositiveId($_GET['id'] ?? null), 'read');
                return;
            case 'mark-payments-paid':
            case 'link-payments':
                foreach (is_array($input['payments'] ?? null) ? $input['payments'] : [] as $item) {
                    Rights::requireProject(is_array($item) ? parsePositiveId($item['project_id'] ?? null) : null, 'write');
                }
                return;
            case 'archive-reason':
            case 'restore':
            case 'purge':
                $archiveId = parsePositiveId($input['id'] ?? null);
                $entity = $archiveId === null ? null : ProjectArchive::entityOf($db, $archiveId);
                if ($entity !== null && !Rights::canWriteEntity($entity)) {
                    Rights::refuse();
                }
                return;
            case 'assign-contact':
            case 'assign-tag':
            case 'add-note':
                Rights::requireProject($bodyProject, 'write');
                return;
            default:
                // A new project: in an entity the caller may write.
                $entity = newProjectEntity($input);
                if ($entity === null || !Rights::canWriteEntity($entity)) {
                    Rights::refuse($entity === null && Rights::writableEntities() !== []
                        ? 'Please choose whose project this is.'
                        : 'You cannot create projects here.');
                }
                return;
        }
    }

    if ($method === 'PUT') {
        Rights::requireProject($id, 'write');
        // Moving a project to the other entity needs the right to write there too.
        $entity = Rights::normalizeEntity($input['entity'] ?? null);
        if ($entity !== null && !Rights::canWriteEntity($entity)) {
            Rights::refuse();
        }
        return;
    }

    if ($method === 'DELETE') {
        if ($action === 'unassign-contact' || $action === 'unassign-tag') {
            Rights::requireProject($bodyProject, 'write');
        } elseif ($action === 'delete-note') {
            $note = $id !== null ? $model->getNoteById($id) : null;
            Rights::requireProject($note ? (int) $note['project_id'] : null, 'write');
        } else {
            Rights::requireProject($id, 'write');
        }
    }
}

/**
 * Whose project a new one is: what was sent, else the one entity the caller
 * can write at all. Null when it has to be chosen.
 */
function newProjectEntity(array $input): ?string
{
    $entity = Rights::normalizeEntity($input['entity'] ?? null);
    if ($entity !== null) {
        return $entity;
    }
    $writable = Rights::writableEntities();
    return count($writable) === 1 ? $writable[0] : null;
}

/**
 * Handle GET requests
 */
function handleGet(Project $model, string $action, ?int $id): void
{
    // How the project's stage and chance developed
    if ($action === 'history' && $id !== null) {
        $history = ProjectHistory::forProject(Database::getInstance(), $id);
        if ($history === null) {
            http_response_code(404);
            echo json_encode(['error' => 'Project not found']);
            return;
        }
        echo json_encode(['success' => true, 'data' => $history]);
        return;
    }

    // The products, in their order, with their colours
    if ($action === 'products') {
        echo json_encode(['success' => true, 'data' => Project::products()]);
        return;
    }

    // Deleted projects, newest first
    if ($action === 'deleted') {
        echo json_encode(['success' => true, 'data' => ProjectArchive::list(Database::getInstance())]);
        return;
    }

    // Get projects for a specific contact
    if ($action === 'contact' && isset($_GET['contact_id'])) {
        $contactId = (int) $_GET['contact_id'];
        $projects = $model->getByContact($contactId);
        echo json_encode(['success' => true, 'data' => $projects]);
        return;
    }

    // Get projects for a specific company
    if ($action === 'company' && isset($_GET['company'])) {
        $company = Auth::sanitizeString($_GET['company'], 255) ?? '';
        $projects = $model->getByCompany($company);
        echo json_encode(['success' => true, 'data' => $projects]);
        return;
    }

    // Get contacts for a project
    if ($action === 'contacts' && $id !== null) {
        $contacts = $model->getContacts($id);
        echo json_encode(['success' => true, 'data' => $contacts]);
        return;
    }

    // Get tags for a project
    if ($action === 'tags' && $id !== null) {
        $tags = $model->getTags($id);
        echo json_encode(['success' => true, 'data' => $tags]);
        return;
    }

    // Projects that have never had a Claude summary written (admins only:
    // their browser writes the first ones, see project-summary.js)
    if ($action === 'summary-missing') {
        if (!ProjectSummary::enabled() || !Auth::isAdmin()) {
            http_response_code(404);
            echo json_encode(['error' => 'Not available']);
            return;
        }
        echo json_encode(['success' => true, 'data' => ProjectSummary::missing(Database::getInstance())]);
        return;
    }

    // Claude's summary of the project, and whether it is behind the notes
    if ($action === 'summary' && $id !== null) {
        if (!ProjectSummary::enabled()) {
            http_response_code(404);
            echo json_encode(['error' => 'The Claude summary is not switched on.']);
            return;
        }
        $summary = ProjectSummary::get(Database::getInstance(), $id);
        if ($summary === null) {
            http_response_code(404);
            echo json_encode(['error' => 'Project not found']);
            return;
        }
        echo json_encode(['success' => true, 'data' => $summary]);
        return;
    }

    // Get notes for a project
    if ($action === 'notes' && $id !== null) {
        $notes = $model->getNotes($id);
        echo json_encode(['success' => true, 'data' => $notes]);
        return;
    }

    if ($id !== null) {
        // Get single project
        $project = $model->getById($id);

        if ($project === null) {
            http_response_code(404);
            echo json_encode(['error' => 'Project not found']);
            return;
        }

        echo json_encode(['success' => true, 'data' => $project]);
        return;
    }

    // Financials plans one organisation's money at a time: with ?scope=money
    // the list is that organisation's projects only (Rights::moneyEntity()).
    if (($_GET['scope'] ?? '') === 'money' && Rights::moneyEntity() !== null) {
        Rights::setView(Rights::moneyEntity());
    }

    // Get all projects with optional search and sort
    $search = Auth::sanitizeString($_GET['search'] ?? '', 255) ?? '';
    $sortBy = $_GET['sort'] ?? 'name';
    $sortOrder = $_GET['order'] ?? 'ASC';

    $projects = $model->getAll($search, $sortBy, $sortOrder);

    // The kinds of change Claude has proposed for each project and nobody has
    // decided yet ('pending_changes', e.g. ['assign']), for the mark on its card.
    $changes = ReviewQueue::pendingChangesFor('project', array_column($projects, 'id'));
    foreach ($projects as &$project) {
        $project['pending_changes'] = $changes[(int) $project['id']] ?? [];
    }
    unset($project);

    echo json_encode(['success' => true, 'data' => $projects]);
}

/**
 * Handle POST requests (create, assign contact/tag, add notes)
 */
function handlePost(Project $model, string $action): void
{
    // The products as edited in the CRM, in their order: { products: [{ id?, name, short?, color }] }
    if ($action === 'save-products') {
        $input = Auth::getJsonInput();
        try {
            $products = Project::saveProducts(is_array($input) && is_array($input['products'] ?? null) ? $input['products'] : []);
        } catch (InvalidArgumentException $e) {
            http_response_code(400);
            echo json_encode(['error' => $e->getMessage()]);
            return;
        }
        echo json_encode(['success' => true, 'data' => $products]);
        return;
    }

    // A new product, from the product field: { name }
    if ($action === 'add-product') {
        $input = Auth::getJsonInput();
        try {
            $product = Project::addProduct(is_array($input) ? (string) ($input['name'] ?? '') : '');
        } catch (InvalidArgumentException $e) {
            http_response_code(400);
            echo json_encode(['error' => $e->getMessage()]);
            return;
        }
        http_response_code(201);
        echo json_encode(['success' => true, 'data' => $product, 'products' => Project::products()]);
        return;
    }

    // Have Claude write the project's summary again, if the description or
    // the notes changed since it last did: POST ?action=summary-refresh&id=..
    if ($action === 'summary-refresh') {
        $projectId = isset($_GET['id']) ? (int) $_GET['id'] : 0;
        if (!ProjectSummary::enabled()) {
            http_response_code(404);
            echo json_encode(['error' => 'The Claude summary is not switched on.']);
            return;
        }

        // Claude takes a few seconds: let go of the session meanwhile, so the
        // rest of the page is not queued behind this request, and finish
        // writing even if the browser stops waiting.
        session_write_close();
        ignore_user_abort(true);
        set_time_limit(180);

        try {
            $summary = ProjectSummary::refresh(Database::getInstance(), $projectId);
        } catch (RuntimeException $e) {
            http_response_code(502);
            echo json_encode(['error' => $e->getMessage()]);
            return;
        }
        if ($summary === null) {
            http_response_code(404);
            echo json_encode(['error' => 'Project not found']);
            return;
        }
        echo json_encode(['success' => true, 'data' => $summary]);
        return;
    }

    // Expected payments that came in (asked after a bookkeeping import):
    // { payments: [{ project_id, month, amount }] }.
    if ($action === 'mark-payments-paid') {
        $input = Auth::getJsonInput();
        $items = is_array($input) && is_array($input['payments'] ?? null) ? $input['payments'] : null;
        if ($items === null || count($items) === 0 || count($items) > 500) {
            http_response_code(400);
            echo json_encode(['error' => 'A list of payments is required']);
            return;
        }
        foreach ($items as $item) {
            if (!is_array($item) || parsePositiveId($item['project_id'] ?? null) === null
                || !preg_match('/^\d{4}-(0[1-9]|1[0-2])$/', (string) ($item['month'] ?? ''))
                || !is_numeric($item['amount'] ?? null)) {
                http_response_code(400);
                echo json_encode(['error' => 'Each payment needs project_id, month (YYYY-MM) and amount']);
                return;
            }
        }

        $result = $model->markPaymentsPaid($items);
        foreach ($result['changed'] as $change) {
            logProjectActivityEvent('updated', $change['after'], $change['before']);
        }
        echo json_encode(['success' => true, 'marked' => $result['marked'], 'skipped' => $result['skipped']]);
        return;
    }

    // Expected payments linked to their invoices, paid as the invoice stands
    // (ProjectPayments.sync): { payments: [{ project_id, month, amount, invoice, paid }] }.
    if ($action === 'link-payments') {
        $input = Auth::getJsonInput();
        $items = is_array($input) && is_array($input['payments'] ?? null) ? $input['payments'] : null;
        if ($items === null || count($items) === 0 || count($items) > 500) {
            http_response_code(400);
            echo json_encode(['error' => 'A list of payments is required']);
            return;
        }
        foreach ($items as $item) {
            if (!is_array($item) || parsePositiveId($item['project_id'] ?? null) === null
                || !preg_match('/^\d{4}-(0[1-9]|1[0-2])$/', (string) ($item['month'] ?? ''))
                || !is_numeric($item['amount'] ?? null)
                || !is_string($item['invoice'] ?? null) || trim($item['invoice']) === '' || mb_strlen($item['invoice']) > 40) {
                http_response_code(400);
                echo json_encode(['error' => 'Each payment needs project_id, month (YYYY-MM), amount and invoice']);
                return;
            }
        }
        $result = $model->linkPayments($items);
        foreach ($result['changed'] as $change) {
            logProjectActivityEvent('updated', $change['after'], $change['before']);
        }
        echo json_encode(['success' => true, 'linked' => $result['linked'], 'skipped' => $result['skipped']]);
        return;
    }

    // Why an archived project was archived: { id, reason } (null clears it).
    if ($action === 'archive-reason') {
        $input = Auth::getJsonInput();
        $archiveId = is_array($input) ? parsePositiveId($input['id'] ?? null) : null;
        if ($archiveId === null) {
            http_response_code(400);
            echo json_encode(['error' => 'An archived project id is required']);
            return;
        }
        try {
            ProjectArchive::setReason(Database::getInstance(), $archiveId, $input['reason'] ?? null);
            echo json_encode(['success' => true]);
        } catch (RuntimeException $e) {
            http_response_code(404);
            echo json_encode(['error' => $e->getMessage()]);
        }
        return;
    }

    // Bring an archived project back, or delete it for good: { id } of the
    // deleted_projects entry.
    if ($action === 'restore' || $action === 'purge') {
        $input = Auth::getJsonInput();
        $archiveId = is_array($input) ? parsePositiveId($input['id'] ?? null) : null;
        if ($archiveId === null) {
            http_response_code(400);
            echo json_encode(['error' => 'An archived project id is required']);
            return;
        }

        try {
            $db = Database::getInstance();
            if ($action === 'restore') {
                $projectId = ProjectArchive::restore($db, $archiveId);
                $project = $model->getById($projectId);
                logProjectActivityEvent('restored', $project, null);
                echo json_encode(['success' => true, 'data' => $project]);
            } else {
                ProjectArchive::purge($db, $archiveId);
                echo json_encode(['success' => true]);
            }
        } catch (RuntimeException $e) {
            http_response_code(409);
            echo json_encode(['error' => $e->getMessage()]);
        }
        return;
    }

    // Assign contact to project
    if ($action === 'assign-contact') {
        $input = Auth::getJsonInput();
        if (!is_array($input)) {
            http_response_code(400);
            echo json_encode(['error' => 'Invalid JSON input']);
            return;
        }

        $projectId = parsePositiveId($input['project_id'] ?? null);
        $contactId = parsePositiveId($input['contact_id'] ?? null);
        if ($projectId === null || $contactId === null) {
            http_response_code(400);
            echo json_encode(['error' => 'Project ID and Contact ID are required']);
            return;
        }

        if (!recordExists('projects', $projectId)) {
            http_response_code(404);
            echo json_encode(['error' => 'Project not found']);
            return;
        }

        if (!recordExists('contacts', $contactId)) {
            http_response_code(404);
            echo json_encode(['error' => 'Contact not found']);
            return;
        }

        $success = $model->assignContact($projectId, $contactId);
        echo json_encode(['success' => $success, 'message' => 'Contact assigned to project']);
        return;
    }

    // Assign tag to project
    if ($action === 'assign-tag') {
        $input = Auth::getJsonInput();
        if (!is_array($input)) {
            http_response_code(400);
            echo json_encode(['error' => 'Invalid JSON input']);
            return;
        }

        $projectId = parsePositiveId($input['project_id'] ?? null);
        $tagId = parsePositiveId($input['tag_id'] ?? null);
        if ($projectId === null || $tagId === null) {
            http_response_code(400);
            echo json_encode(['error' => 'Project ID and Tag ID are required']);
            return;
        }

        if (!recordExists('projects', $projectId)) {
            http_response_code(404);
            echo json_encode(['error' => 'Project not found']);
            return;
        }

        if (!recordExists('tags', $tagId)) {
            http_response_code(404);
            echo json_encode(['error' => 'Tag not found']);
            return;
        }

        $success = $model->assignTag($projectId, $tagId);
        echo json_encode(['success' => $success, 'message' => 'Tag assigned to project']);
        return;
    }

    // Add note to project
    if ($action === 'add-note') {
        $input = Auth::getJsonInput();
        if (!is_array($input)) {
            http_response_code(400);
            echo json_encode(['error' => 'Invalid JSON input']);
            return;
        }

        $projectId = isset($input['project_id']) ? (int)$input['project_id'] : 0;
        $contentText = Auth::sanitizeString($input['content'] ?? null, 10000);

        if ($projectId <= 0) {
            http_response_code(400);
            echo json_encode(['error' => 'project_id is required']);
            return;
        }

        if (empty($contentText)) {
            http_response_code(400);
            echo json_encode(['error' => 'content is required']);
            return;
        }

        $project = $model->getById($projectId);
        if ($project === null) {
            http_response_code(404);
            echo json_encode(['error' => 'Project not found']);
            return;
        }

        $note = $model->createNote($projectId, $contentText);

        http_response_code(201);
        echo json_encode(['success' => true, 'data' => $note]);
        return;
    }

    // Create new project
    $input = Auth::getJsonInput();
    if (!is_array($input)) {
        http_response_code(400);
        echo json_encode(['error' => 'Invalid JSON input']);
        return;
    }

    $name = Auth::sanitizeString($input['name'] ?? '', 255);
    $description = Auth::sanitizeString($input['description'] ?? '', 10000);
    $startDate = normalizeDateYmd($input['start_date'] ?? null, true);
    $estimatedCompletion = normalizeDateYmd($input['estimated_completion'] ?? null, false);
    $company = Auth::sanitizeString($input['company'] ?? null, 255);
    $stage = normalizeStage($input['stage'] ?? 'Lead');
    $budgetMin = normalizeNullableFloat($input['budget_min'] ?? null);
    $budgetMax = normalizeNullableFloat($input['budget_max'] ?? null);
    $successChance = normalizeNullableInt($input['success_chance'] ?? null);
    $payments = Project::normalizePayments($input['payments'] ?? null);

    // Validate required fields
    if ($name === null || trim($name) === '') {
        http_response_code(400);
        echo json_encode(['error' => 'Name is required']);
        return;
    }

    if ($description === null || trim($description) === '') {
        http_response_code(400);
        echo json_encode(['error' => 'Description is required']);
        return;
    }

    if ($startDate === false) {
        http_response_code(400);
        echo json_encode(['error' => 'Start date is required and must be YYYY-MM-DD']);
        return;
    }

    if ($estimatedCompletion === false) {
        http_response_code(400);
        echo json_encode(['error' => 'estimated_completion must be YYYY-MM-DD']);
        return;
    }

    if ($budgetMin === false || $budgetMax === false) {
        http_response_code(400);
        echo json_encode(['error' => 'budget_min and budget_max must be numeric values']);
        return;
    }

    if ($successChance === false) {
        http_response_code(400);
        echo json_encode(['error' => 'success_chance must be an integer between 0 and 100']);
        return;
    }

    if (is_string($payments)) {
        http_response_code(400);
        echo json_encode(['error' => $payments]);
        return;
    }

    $normalizedSuccessChance = $successChance === null ? null : max(0, min(100, $successChance));
    $normalizedBudgetMin = $budgetMin === null ? null : (float) $budgetMin;
    $normalizedBudgetMax = $budgetMax === null ? null : (float) $budgetMax;

    if ($normalizedBudgetMin !== null && $normalizedBudgetMax !== null && $normalizedBudgetMin > $normalizedBudgetMax) {
        [$normalizedBudgetMin, $normalizedBudgetMax] = [$normalizedBudgetMax, $normalizedBudgetMin];
    }

    $sanitized = [
        'name' => $name,
        'start_date' => $startDate,
        'description' => $description,
        'company' => $company,
        'budget_min' => $normalizedBudgetMin,
        'budget_max' => $normalizedBudgetMax,
        'success_chance' => $normalizedSuccessChance,
        'stage' => $stage,
        'estimated_completion' => $estimatedCompletion,
        'payments' => $payments
    ];
    $sanitized += companiesAndProduct($input);

    // Create project
    $sanitized['entity'] = newProjectEntity($input);
    $id = $model->create($sanitized);
    $project = $model->getById($id);
    logProjectActivityEvent('created', $project, null);

    http_response_code(201);
    echo json_encode(['success' => true, 'data' => $project]);
}

/**
 * The companies and the product, when the request sends them.
 *
 * companies: a list of company ids, or names for companies to find or
 * create - the sheet's picker sends both. Without it the company text decides
 * (Company::syncProject). product: one of Project::products(), anything else
 * (or null) is none.
 */
function companiesAndProduct(array $input): array
{
    $out = [];
    if (array_key_exists('companies', $input) && is_array($input['companies'])) {
        $db = Database::getInstance();
        $ids = [];
        foreach (array_slice($input['companies'], 0, Company::MAX_PER_PROJECT) as $entry) {
            if (is_int($entry) || (is_string($entry) && ctype_digit($entry))) {
                $ids[] = (int) $entry;
            } elseif (is_array($entry) && isset($entry['id'])) {
                $ids[] = (int) $entry['id'];
            } elseif (is_array($entry) && isset($entry['name']) && Company::cleanName($entry['name']) !== null) {
                $ids[] = Company::findOrCreate($db, $entry['name']);
            } elseif (is_string($entry) && Company::cleanName($entry) !== null) {
                $ids[] = Company::findOrCreate($db, $entry);
            }
        }
        $out['company_ids'] = $ids;
    }
    if (array_key_exists('product', $input)) {
        $out['product'] = Project::cleanProduct($input['product']);
    }
    return $out;
}

/**
 * Handle PUT requests (update)
 */
function handlePut(Project $model, ?int $id): void
{
    if ($id === null) {
        http_response_code(400);
        echo json_encode(['error' => 'Project ID is required']);
        return;
    }

    // Check if project exists
    $existing = $model->getById($id);
    if ($existing === null) {
        http_response_code(404);
        echo json_encode(['error' => 'Project not found']);
        return;
    }

    $input = Auth::getJsonInput();
    if (!is_array($input)) {
        http_response_code(400);
        echo json_encode(['error' => 'Invalid JSON input']);
        return;
    }

    $name = Auth::sanitizeString($input['name'] ?? '', 255);
    $description = Auth::sanitizeString($input['description'] ?? '', 10000);
    $startDate = normalizeDateYmd($input['start_date'] ?? null, true);
    $estimatedCompletion = normalizeDateYmd($input['estimated_completion'] ?? null, false);
    $company = Auth::sanitizeString($input['company'] ?? null, 255);
    $stage = normalizeStage($input['stage'] ?? 'Lead');
    $budgetMin = normalizeNullableFloat($input['budget_min'] ?? null);
    $budgetMax = normalizeNullableFloat($input['budget_max'] ?? null);
    $successChance = normalizeNullableInt($input['success_chance'] ?? null);
    // Payments are only replaced when sent at all.
    $payments = array_key_exists('payments', $input) ? Project::normalizePayments($input['payments']) : null;

    // Validate required fields
    if ($name === null || trim($name) === '') {
        http_response_code(400);
        echo json_encode(['error' => 'Name is required']);
        return;
    }

    if ($description === null || trim($description) === '') {
        http_response_code(400);
        echo json_encode(['error' => 'Description is required']);
        return;
    }

    if ($startDate === false) {
        http_response_code(400);
        echo json_encode(['error' => 'Start date is required and must be YYYY-MM-DD']);
        return;
    }

    if ($estimatedCompletion === false) {
        http_response_code(400);
        echo json_encode(['error' => 'estimated_completion must be YYYY-MM-DD']);
        return;
    }

    if ($budgetMin === false || $budgetMax === false) {
        http_response_code(400);
        echo json_encode(['error' => 'budget_min and budget_max must be numeric values']);
        return;
    }

    if ($successChance === false) {
        http_response_code(400);
        echo json_encode(['error' => 'success_chance must be an integer between 0 and 100']);
        return;
    }

    $normalizedSuccessChance = $successChance === null ? null : max(0, min(100, $successChance));
    $normalizedBudgetMin = $budgetMin === null ? null : (float) $budgetMin;
    $normalizedBudgetMax = $budgetMax === null ? null : (float) $budgetMax;

    if ($normalizedBudgetMin !== null && $normalizedBudgetMax !== null && $normalizedBudgetMin > $normalizedBudgetMax) {
        [$normalizedBudgetMin, $normalizedBudgetMax] = [$normalizedBudgetMax, $normalizedBudgetMin];
    }

    $sanitized = [
        'name' => $name,
        'start_date' => $startDate,
        'description' => $description,
        'company' => $company,
        'budget_min' => $normalizedBudgetMin,
        'budget_max' => $normalizedBudgetMax,
        'success_chance' => $normalizedSuccessChance,
        'stage' => $stage,
        'estimated_completion' => $estimatedCompletion
    ];

    if (is_string($payments)) {
        http_response_code(400);
        echo json_encode(['error' => $payments]);
        return;
    }
    if ($payments !== null) {
        $sanitized['payments'] = $payments;
    }
    $sanitized += companiesAndProduct($input);
    if (Rights::normalizeEntity($input['entity'] ?? null) !== null) {
        $sanitized['entity'] = Rights::normalizeEntity($input['entity']);
    }

    // Update project
    $model->update($id, $sanitized);
    $project = $model->getById($id);
    logProjectActivityEvent('updated', $project, $existing);

    echo json_encode(['success' => true, 'data' => $project]);
}

/**
 * Handle DELETE requests
 */
function handleDelete(Project $model, string $action, ?int $id): void
{
    // Unassign contact from project
    if ($action === 'unassign-contact') {
        $input = Auth::getJsonInput();
        if (!is_array($input)) {
            http_response_code(400);
            echo json_encode(['error' => 'Invalid JSON input']);
            return;
        }

        $projectId = parsePositiveId($input['project_id'] ?? null);
        $contactId = parsePositiveId($input['contact_id'] ?? null);
        if ($projectId === null || $contactId === null) {
            http_response_code(400);
            echo json_encode(['error' => 'Project ID and Contact ID are required']);
            return;
        }

        $success = $model->unassignContact($projectId, $contactId);
        echo json_encode(['success' => $success, 'message' => 'Contact unassigned from project']);
        return;
    }

    // Unassign tag from project
    if ($action === 'unassign-tag') {
        $input = Auth::getJsonInput();
        if (!is_array($input)) {
            http_response_code(400);
            echo json_encode(['error' => 'Invalid JSON input']);
            return;
        }

        $projectId = parsePositiveId($input['project_id'] ?? null);
        $tagId = parsePositiveId($input['tag_id'] ?? null);
        if ($projectId === null || $tagId === null) {
            http_response_code(400);
            echo json_encode(['error' => 'Project ID and Tag ID are required']);
            return;
        }

        $success = $model->unassignTag($projectId, $tagId);
        echo json_encode(['success' => $success, 'message' => 'Tag unassigned from project']);
        return;
    }

    // Delete a note from project
    if ($action === 'delete-note') {
        if ($id === null) {
            http_response_code(400);
            echo json_encode(['error' => 'Note ID is required']);
            return;
        }

        $existingNote = $model->getNoteById($id);
        if ($existingNote === null) {
            http_response_code(404);
            echo json_encode(['error' => 'Note not found']);
            return;
        }

        $model->deleteNote($id);
        echo json_encode(['success' => true, 'message' => 'Note deleted']);
        return;
    }

    // Delete project
    if ($id === null) {
        http_response_code(400);
        echo json_encode(['error' => 'Project ID is required']);
        return;
    }

    // Check if project exists
    $existing = $model->getById($id);
    if ($existing === null) {
        http_response_code(404);
        echo json_encode(['error' => 'Project not found']);
        return;
    }

    // Archive project, with why (ProjectArchive::REASONS) when it was said
    $model->delete($id, ProjectArchive::reason($_GET['reason'] ?? null));
    logProjectActivityEvent('deleted', null, $existing);

    echo json_encode(['success' => true, 'message' => 'Project archived']);
}

/**
 * Parse a positive integer ID.
 */
function parsePositiveId($value): ?int
{
    if (is_int($value)) {
        return $value > 0 ? $value : null;
    }

    if (is_string($value) && ctype_digit($value)) {
        $parsed = (int) $value;
        return $parsed > 0 ? $parsed : null;
    }

    return null;
}

/**
 * Check if a record exists in a supported table.
 */
function recordExists(string $table, int $id): bool
{
    $allowedTables = ['contacts', 'projects', 'tags'];
    if (!in_array($table, $allowedTables, true) || $id <= 0) {
        return false;
    }

    $db = Database::getInstance();
    $stmt = $db->prepare("SELECT id FROM {$table} WHERE id = :id LIMIT 1");
    $stmt->execute(['id' => $id]);
    return (bool) $stmt->fetchColumn();
}

/**
 * Validate and normalize date values to YYYY-MM-DD.
 *
 * @return string|false|null
 */
function normalizeDateYmd($value, bool $required)
{
    if ($value === null || $value === '') {
        return $required ? false : null;
    }

    if (!is_string($value)) {
        return false;
    }

    $date = trim($value);
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
        return false;
    }

    $dt = DateTime::createFromFormat('Y-m-d', $date);
    $errors = DateTime::getLastErrors();
    $warningCount = is_array($errors) ? (int) ($errors['warning_count'] ?? 0) : 0;
    $errorCount = is_array($errors) ? (int) ($errors['error_count'] ?? 0) : 0;

    if (!$dt || $warningCount > 0 || $errorCount > 0 || $dt->format('Y-m-d') !== $date) {
        return false;
    }

    return $date;
}

/**
 * Validate and normalize project stage.
 */
function normalizeStage($value): string
{
    $candidate = Auth::sanitizeString(is_string($value) ? $value : 'Lead', 50) ?? 'Lead';
    $allowedStages = ['Lead', 'Proposal', 'Negotiation', 'In Progress', 'Complete'];
    return in_array($candidate, $allowedStages, true) ? $candidate : 'Lead';
}

/**
 * Parse a nullable float.
 *
 * @return float|false|null
 */
function normalizeNullableFloat($value)
{
    if ($value === null || $value === '') {
        return null;
    }

    if (!is_numeric($value)) {
        return false;
    }

    return (float) $value;
}

/**
 * Parse a nullable integer.
 *
 * @return int|false|null
 */
function normalizeNullableInt($value)
{
    if ($value === null || $value === '') {
        return null;
    }

    if (is_int($value)) {
        return $value;
    }

    if (is_string($value) && preg_match('/^-?\d+$/', $value)) {
        return (int) $value;
    }

    if (is_float($value) || (is_string($value) && is_numeric($value))) {
        return (int) round((float) $value);
    }

    return false;
}

/**
 * Persist project create/update/delete events for calendar history.
 */
function logProjectActivityEvent(string $action, ?array $current, ?array $previous): void
{
    try {
        $db = Database::getInstance();

        $source = $action === 'deleted' ? $previous : $current;
        if (!is_array($source)) {
            return;
        }

        $projectIdRaw = isset($source['id']) ? (int) $source['id'] : 0;
        $projectId = ($action === 'deleted' || $projectIdRaw <= 0) ? null : $projectIdRaw;
        $projectName = Auth::sanitizeString((string) ($source['name'] ?? ''), 255) ?? '';
        $projectCompany = Auth::sanitizeString($source['company'] ?? null, 255);
        $content = buildProjectActivityContent($action, $current, $previous);

        // Every timeline entry carries who caused it, so the calendar doubles
        // as the audit trail once more than one person is working here.
        $actor = Auth::actor();

        $stmt = $db->prepare("
            INSERT INTO activity_events (
                entry_type,
                action,
                content,
                project_id,
                project_name,
                project_company,
                actor_id,
                actor_name
            ) VALUES (
                'project_activity',
                :action,
                :content,
                :project_id,
                :project_name,
                :project_company,
                :actor_id,
                :actor_name
            )
        ");

        $stmt->execute([
            'action' => $action,
            'content' => $content,
            'project_id' => $projectId,
            'project_name' => $projectName,
            'project_company' => $projectCompany,
            'actor_id' => $actor['id'],
            'actor_name' => $actor['name']
        ]);
    } catch (Exception $e) {
        error_log('project activity log failed: ' . $e->getMessage());
    }
}

/**
 * Build readable activity text for project events.
 */
function buildProjectActivityContent(string $action, ?array $current, ?array $previous): string
{
    if ($action === 'created') {
        return 'Projekt erstellt';
    }

    if ($action === 'deleted') {
        return 'Projekt archiviert';
    }

    if ($action === 'restored') {
        return 'Projekt wiederhergestellt';
    }

    $changedFields = detectProjectChangedFields($previous, $current);
    if (empty($changedFields)) {
        return 'Projekt bearbeitet';
    }

    $list = implode(', ', array_slice($changedFields, 0, 4));
    if (count($changedFields) > 4) {
        $list .= ', ...';
    }

    return 'Projekt aktualisiert: ' . $list;
}

/**
 * Detect meaningful field changes for project updates.
 */
function detectProjectChangedFields(?array $before, ?array $after): array
{
    if (!is_array($before) || !is_array($after)) {
        return [];
    }

    $fields = [
        'name' => 'Name',
        'company' => 'Firma',
        'start_date' => 'Startdatum',
        'stage' => 'Phase',
        'entity' => 'Zugehörigkeit',
        'success_chance' => 'Erfolgschance',
        'budget_min' => 'Budget Min',
        'budget_max' => 'Budget Max',
        'estimated_completion' => 'Abschlussdatum',
        'description' => 'Beschreibung',
        'payments' => 'Zahlungen'
    ];

    $changed = [];
    foreach ($fields as $key => $label) {
        $old = normalizeProjectComparableValue($before[$key] ?? null);
        $new = normalizeProjectComparableValue($after[$key] ?? null);
        if ($old !== $new) {
            $changed[] = $label;
        }
    }

    return $changed;
}

/**
 * Normalize values for project change comparison.
 */
function normalizeProjectComparableValue($value): string
{
    if ($value === null) {
        return '';
    }

    if (is_bool($value)) {
        return $value ? '1' : '0';
    }

    if (is_numeric($value)) {
        return (string) $value;
    }

    return trim((string) $value);
}
