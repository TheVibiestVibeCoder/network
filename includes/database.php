<?php
/**
 * Database Connection and Setup
 * Uses SQLite for simplicity - no external database server required
 */

// ---------------------------------------------------------------------------
// Direct web access guard
// ---------------------------------------------------------------------------
// This file is library code. It must only ever be loaded through an entry
// point (index.php or api/*.php), each of which defines APP_ROOT first.
// nginx ignores .htaccess, so this check - not the deny rules - is the
// portable backstop that stops the file being requested from a browser.
if (!defined('APP_ROOT')) {
    http_response_code(404);
    exit;
}

class Database
{
    private static ?PDO $instance = null;

    /**
     * Get database connection instance (singleton)
     */
    public static function getInstance(): PDO
    {
        if (self::$instance === null) {
            self::$instance = self::createConnection();
            self::initializeSchema();
        }

        return self::$instance;
    }

    /**
     * Create PDO connection to SQLite database
     */
    private static function createConnection(): PDO
    {
        try {
            $pdo = new PDO('sqlite:' . DB_PATH);
            $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
            $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
            $pdo->setAttribute(PDO::ATTR_EMULATE_PREPARES, false);
            $pdo->setAttribute(PDO::ATTR_TIMEOUT, max(1, (int) ceil(SQLITE_BUSY_TIMEOUT_MS / 1000)));

            // SQLite runtime tuning for concurrent reads and fewer lock errors.
            $pdo->exec('PRAGMA foreign_keys = ON');
            $pdo->exec('PRAGMA journal_mode = WAL');
            $pdo->exec('PRAGMA synchronous = NORMAL');
            $pdo->exec('PRAGMA temp_store = MEMORY');
            $pdo->exec('PRAGMA busy_timeout = ' . SQLITE_BUSY_TIMEOUT_MS);
            $pdo->exec('PRAGMA cache_size = -' . SQLITE_CACHE_SIZE_KB);

            return $pdo;
        } catch (PDOException $e) {
            // The PDO message contains the absolute path of the SQLite file and
            // sometimes filesystem details. Log it, show the visitor nothing.
            error_log('Database connection failed: ' . $e->getMessage());
            http_response_code(500);
            header('Content-Type: text/plain; charset=utf-8');
            exit('Service temporarily unavailable.');
        }
    }

    /**
     * Initialize database schema if tables don't exist
     */
    private static function initializeSchema(): void
    {
        $db = self::$instance;

        // Create contacts table
        $db->exec("
            CREATE TABLE IF NOT EXISTS contacts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name VARCHAR(255) NOT NULL,
                company VARCHAR(255),
                location VARCHAR(255),
                latitude REAL,
                longitude REAL,
                note TEXT,
                email VARCHAR(255),
                phone VARCHAR(50),
                website VARCHAR(255),
                address TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        ");

        // Create index for faster searches
        $db->exec("CREATE INDEX IF NOT EXISTS idx_contacts_name ON contacts(name)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_contacts_company ON contacts(company)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_contacts_location ON contacts(location)");

        // Lightweight migrations for contacts table columns added after initial release
        $contactColumns = $db->query("PRAGMA table_info(contacts)")->fetchAll(PDO::FETCH_ASSOC);
        $contactColumnNames = array_column($contactColumns, 'name');
        if (!in_array('website', $contactColumnNames)) {
            $db->exec("ALTER TABLE contacts ADD COLUMN website VARCHAR(255)");
        }
        if (!in_array('address', $contactColumnNames)) {
            $db->exec("ALTER TABLE contacts ADD COLUMN address TEXT");
        }
        if (!in_array('pinned', $contactColumnNames)) {
            $db->exec("ALTER TABLE contacts ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0");
        }

        // Create notes table for timeline
        $db->exec("
            CREATE TABLE IF NOT EXISTS notes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                contact_id INTEGER NOT NULL,
                company VARCHAR(255),
                content TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (contact_id) REFERENCES contacts(id) ON DELETE CASCADE
            )
        ");

        // Create indexes for notes
        $db->exec("CREATE INDEX IF NOT EXISTS idx_notes_contact_id ON notes(contact_id)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_notes_company ON notes(company)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_notes_created_at ON notes(created_at)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_notes_contact_created ON notes(contact_id, created_at)");

        // Create activity events table for calendar audit trail
        $db->exec("
            CREATE TABLE IF NOT EXISTS activity_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                entry_type VARCHAR(32) NOT NULL,
                action VARCHAR(32) NOT NULL,
                content TEXT NOT NULL,
                contact_id INTEGER,
                contact_name VARCHAR(255),
                contact_company VARCHAR(255),
                project_id INTEGER,
                project_name VARCHAR(255),
                project_company VARCHAR(255),
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        ");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_activity_events_created_at ON activity_events(created_at)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_activity_events_entry_type ON activity_events(entry_type)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_activity_events_contact_id ON activity_events(contact_id)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_activity_events_project_id ON activity_events(project_id)");

        // Create tags table
        $db->exec("
            CREATE TABLE IF NOT EXISTS tags (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name VARCHAR(100) NOT NULL UNIQUE,
                color VARCHAR(7) DEFAULT '#3b82f6',
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        ");

        // Create contact_tags junction table (many-to-many)
        $db->exec("
            CREATE TABLE IF NOT EXISTS contact_tags (
                contact_id INTEGER NOT NULL,
                tag_id INTEGER NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (contact_id, tag_id),
                FOREIGN KEY (contact_id) REFERENCES contacts(id) ON DELETE CASCADE,
                FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
            )
        ");

        // Create indexes for tags
        $db->exec("CREATE INDEX IF NOT EXISTS idx_tags_name ON tags(name)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_contact_tags_contact ON contact_tags(contact_id)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_contact_tags_tag ON contact_tags(tag_id)");

        // Create login_attempts table for brute force protection
        $db->exec("
            CREATE TABLE IF NOT EXISTS login_attempts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ip_address VARCHAR(45) NOT NULL,
                attempted_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                success INTEGER DEFAULT 0
            )
        ");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_login_attempts_ip ON login_attempts(ip_address)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_login_attempts_time ON login_attempts(attempted_at)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_login_attempts_ip_success_time ON login_attempts(ip_address, success, attempted_at)");

        // Sign-ins are throttled per identity as well as per IP, so that an
        // attacker spread over many addresses cannot grind a single account.
        self::addColumnIfMissing($db, 'login_attempts', 'identifier', 'VARCHAR(255)');
        $db->exec("CREATE INDEX IF NOT EXISTS idx_login_attempts_identifier ON login_attempts(identifier, success, attempted_at)");

        // Create projects table
        $db->exec("
            CREATE TABLE IF NOT EXISTS projects (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name VARCHAR(255) NOT NULL,
                start_date DATE NOT NULL,
                description TEXT NOT NULL,
                company VARCHAR(255),
                budget_min DECIMAL(10,2),
                budget_max DECIMAL(10,2),
                success_chance INTEGER,
                stage VARCHAR(50) DEFAULT 'Lead',
                estimated_completion DATE,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        ");

        // Expected payments: a JSON list of {month: "YYYY-MM", amount, paid},
        // ordered by month (see Project::normalizePayments). NULL = none.
        // A payment in full is the one entry, marked "full": true.
        self::addColumnIfMissing($db, 'projects', 'payments', 'TEXT');

        // Create indexes for projects
        $db->exec("CREATE INDEX IF NOT EXISTS idx_projects_name ON projects(name)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_projects_company ON projects(company)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_projects_stage ON projects(stage)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_projects_start_date ON projects(start_date)");
        // Create project_notes table for project timeline entries
        $db->exec("
            CREATE TABLE IF NOT EXISTS project_notes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER NOT NULL,
                content TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
            )
        ");

        // Create indexes for project notes
        $db->exec("CREATE INDEX IF NOT EXISTS idx_project_notes_project_id ON project_notes(project_id)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_project_notes_created_at ON project_notes(created_at)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_project_notes_project_created ON project_notes(project_id, created_at)");

        // Create project_contacts junction table (many-to-many)
        $db->exec("
            CREATE TABLE IF NOT EXISTS project_contacts (
                project_id INTEGER NOT NULL,
                contact_id INTEGER NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (project_id, contact_id),
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
                FOREIGN KEY (contact_id) REFERENCES contacts(id) ON DELETE CASCADE
            )
        ");

        // Create project_tags junction table (many-to-many)
        $db->exec("
            CREATE TABLE IF NOT EXISTS project_tags (
                project_id INTEGER NOT NULL,
                tag_id INTEGER NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (project_id, tag_id),
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
                FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
            )
        ");

        // Create indexes for project junction tables
        $db->exec("CREATE INDEX IF NOT EXISTS idx_project_contacts_project ON project_contacts(project_id)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_project_contacts_contact ON project_contacts(contact_id)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_project_tags_project ON project_tags(project_id)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_project_tags_tag ON project_tags(tag_id)");

        // Create project_documents table: files attached to a project, each
        // under one label (see includes/ProjectDocument.php). Only the row
        // lives here - the file itself sits in DATA_DIR/project_documents
        // under a generated name. review_status works as on the other
        // tables: 'pending' for a file that arrived through the MCP API and
        // has not been accepted yet, NULL for an ordinary one.
        $db->exec("
            CREATE TABLE IF NOT EXISTS project_documents (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER NOT NULL,
                label VARCHAR(32) NOT NULL,
                original_name VARCHAR(255) NOT NULL,
                stored_name VARCHAR(255) NOT NULL,
                mime_type VARCHAR(127) NOT NULL,
                file_size INTEGER NOT NULL DEFAULT 0,
                uploaded_by INTEGER,
                uploaded_by_name VARCHAR(255),
                review_status VARCHAR(16),
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
            )
        ");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_project_documents_project ON project_documents(project_id, created_at)");

        // Create todos table (can belong to a contact or a project)
        $db->exec("
            CREATE TABLE IF NOT EXISTS todos (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title VARCHAR(255) NOT NULL,
                description TEXT,
                due_date DATE,
                priority VARCHAR(16),
                is_completed INTEGER NOT NULL DEFAULT 0,
                contact_id INTEGER,
                project_id INTEGER,
                parent_todo_id INTEGER,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                CHECK (contact_id IS NOT NULL OR project_id IS NOT NULL),
                FOREIGN KEY (contact_id) REFERENCES contacts(id) ON DELETE CASCADE,
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
                FOREIGN KEY (parent_todo_id) REFERENCES todos(id) ON DELETE CASCADE
            )
        ");

        // Links on a to-do - mostly Google Drive documents (see
        // includes/TodoLink.php). They hang off the master to-do, so every
        // mirrored copy of it shows the same links.
        $db->exec("
            CREATE TABLE IF NOT EXISTS todo_links (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                todo_id INTEGER NOT NULL,
                url TEXT NOT NULL,
                title VARCHAR(255),
                created_by INTEGER,
                created_by_name VARCHAR(255),
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (todo_id) REFERENCES todos(id) ON DELETE CASCADE
            )
        ");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_todo_links_todo ON todo_links(todo_id, created_at)");

        // Who was assigned what, and by whom - the home page's "New for you"
        // (includes/AssignmentFeed.php). People are keyed as in assigned_to;
        // assigned_by NULL is Claude or the system.
        $db->exec("
            CREATE TABLE IF NOT EXISTS assignment_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                record_type VARCHAR(16) NOT NULL,
                record_id INTEGER NOT NULL,
                assigned_to INTEGER NOT NULL,
                assigned_by INTEGER,
                assigned_by_name VARCHAR(255),
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        ");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_assignment_events_to ON assignment_events(assigned_to, created_at)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_assignment_events_record ON assignment_events(record_type, record_id)");

        // Deleted projects, kept whole so they can be restored
        // (includes/ProjectArchive.php). snapshot is JSON: every row the
        // delete took with it, table by table.
        $db->exec("
            CREATE TABLE IF NOT EXISTS deleted_projects (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER NOT NULL,
                name VARCHAR(255) NOT NULL,
                company VARCHAR(255),
                stage VARCHAR(32),
                deleted_by INTEGER,
                deleted_by_name VARCHAR(255),
                deleted_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                snapshot TEXT NOT NULL
            )
        ");

        // Why it was archived (ProjectArchive::REASONS); NULL when not said.
        self::addColumnIfMissing($db, 'deleted_projects', 'reason', 'VARCHAR(24)');

        // Lightweight migration for existing databases that don't yet have parent_todo_id
        $todoColumns = $db->query("PRAGMA table_info(todos)")->fetchAll(PDO::FETCH_ASSOC);
        $hasParentTodoColumn = false;
        foreach ($todoColumns as $column) {
            if (($column['name'] ?? '') === 'parent_todo_id') {
                $hasParentTodoColumn = true;
                break;
            }
        }
        if (!$hasParentTodoColumn) {
            $db->exec("ALTER TABLE todos ADD COLUMN parent_todo_id INTEGER");
        }

        $hasPriorityColumn = false;
        foreach ($todoColumns as $column) {
            if (($column['name'] ?? '') === 'priority') {
                $hasPriorityColumn = true;
                break;
            }
        }
        if (!$hasPriorityColumn) {
            $db->exec("ALTER TABLE todos ADD COLUMN priority VARCHAR(16)");
        }

        // ---------------------------------------------------------------
        // Multi-user: accounts, invite/reset tokens, attribution
        // ---------------------------------------------------------------

        // email is COLLATE NOCASE so that Ada@x.com and ada@x.com are the same
        // account and the UNIQUE index actually prevents duplicates.
        $db->exec("
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                email VARCHAR(255) NOT NULL UNIQUE COLLATE NOCASE,
                name VARCHAR(255) NOT NULL,
                password_hash TEXT,
                role VARCHAR(16) NOT NULL DEFAULT 'member',
                status VARCHAR(16) NOT NULL DEFAULT 'invited',
                password_changed_at DATETIME,
                last_login_at DATETIME,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        ");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)");

        // Profile picture: the stored filename inside data/avatars, or NULL.
        // The file itself lives outside anything the web server will serve.
        self::addColumnIfMissing($db, 'users', 'avatar', 'VARCHAR(255)');

        // Meeting assistant (test): who may use it - granted to each person by
        // an admin. Whoever is an admin when it arrives starts with it, so the
        // people who set it up are not locked out of it.
        $userColumns = array_column($db->query("PRAGMA table_info(users)")->fetchAll(PDO::FETCH_ASSOC), 'name');
        if (!in_array('can_meeting', $userColumns, true)) {
            self::addColumnIfMissing($db, 'users', 'can_meeting', 'INTEGER NOT NULL DEFAULT 0');
            $db->exec("UPDATE users SET can_meeting = 1 WHERE role = 'admin'");
        }
        $db->exec("CREATE INDEX IF NOT EXISTS idx_users_status ON users(status)");

        // Only the SHA-256 of a token is stored. A leaked database therefore
        // does not hand out working invite or reset links.
        $db->exec("
            CREATE TABLE IF NOT EXISTS user_tokens (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                token_hash TEXT NOT NULL UNIQUE,
                purpose VARCHAR(16) NOT NULL,
                expires_at DATETIME NOT NULL,
                used_at DATETIME,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        ");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_user_tokens_hash ON user_tokens(token_hash)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_user_tokens_user ON user_tokens(user_id)");

        // Instance-wide settings. The owner login has no users row, so its
        // profile picture is keyed in here rather than on an account.
        $db->exec("
            CREATE TABLE IF NOT EXISTS app_settings (
                key VARCHAR(64) PRIMARY KEY,
                value TEXT,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        ");

        // Throttle table for password-reset requests (per IP and per email), so
        // the reset endpoint cannot be used to spam somebody's inbox.
        $db->exec("
            CREATE TABLE IF NOT EXISTS reset_requests (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ip_address VARCHAR(45) NOT NULL,
                email VARCHAR(255) NOT NULL COLLATE NOCASE,
                requested_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        ");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_reset_requests_ip ON reset_requests(ip_address, requested_at)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_reset_requests_email ON reset_requests(email, requested_at)");

        // ---------------------------------------------------------------
        // Two-factor sign-in challenges
        // ---------------------------------------------------------------
        // A correct password does not sign anyone in on its own: it opens a
        // challenge here, and only the emailed code closes it. The row holds a
        // hash of the code, never the code - a readable database must not be
        // enough to walk through somebody's second factor.
        //
        // The challenge, not the session, is the authority on what is being
        // authenticated. The session only carries the challenge id, so a user
        // cannot edit their way into a different account between the two steps.
        $db->exec("
            CREATE TABLE IF NOT EXISTS login_challenges (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                challenge_id TEXT NOT NULL UNIQUE,
                user_id INTEGER NOT NULL,
                code_hash TEXT NOT NULL,
                remember INTEGER NOT NULL DEFAULT 0,
                attempts INTEGER NOT NULL DEFAULT 0,
                ip_address VARCHAR(45),
                expires_at DATETIME NOT NULL,
                consumed_at DATETIME,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        ");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_login_challenges_cid ON login_challenges(challenge_id)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_login_challenges_user ON login_challenges(user_id, created_at)");

        // What the two-factor throttles count. Kept apart from login_challenges
        // because challenges are deleted as they are replaced or spent, and from
        // login_attempts because a correct password clears those - either way an
        // attacker holding the password could reset the count just by signing
        // in again. Nothing here is removed by the sign-in flow except the
        // failures, and only by a correct code.
        $db->exec("
            CREATE TABLE IF NOT EXISTS two_factor_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                event TEXT NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        ");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_two_factor_events_user ON two_factor_events(user_id, event, created_at)");

        // ---------------------------------------------------------------
        // "Remember this device" tokens
        // ---------------------------------------------------------------
        // Split into a selector and a validator. The selector is the lookup key
        // and is stored as-is; the validator is only ever stored as a SHA-256
        // hash and compared in constant time. That way the lookup needs no
        // scan over every row, and a database read still does not yield a
        // usable cookie.
        //
        // The validator is rotated on every use. A cookie that presents a known
        // selector with a stale validator is evidence the cookie was copied, so
        // that whole family of tokens is dropped rather than just refused.
        $db->exec("
            CREATE TABLE IF NOT EXISTS remember_tokens (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                selector TEXT NOT NULL UNIQUE,
                validator_hash TEXT NOT NULL,
                previous_hash TEXT,
                rotated_at DATETIME,
                user_id INTEGER NOT NULL,
                pw_stamp TEXT,
                expires_at DATETIME NOT NULL,
                last_used_at DATETIME,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        ");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_remember_tokens_selector ON remember_tokens(selector)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_remember_tokens_user ON remember_tokens(user_id)");
        // Added after the table shipped: the grace window that keeps a page's
        // parallel requests from looking like a stolen cookie.
        self::addColumnIfMissing($db, 'remember_tokens', 'previous_hash', 'TEXT');
        self::addColumnIfMissing($db, 'remember_tokens', 'rotated_at', 'DATETIME');

        // ---------------------------------------------------------------
        // Attribution columns
        // ---------------------------------------------------------------
        // Every actor column is stored as a nullable id plus a name snapshot.
        // The id powers filtering; the snapshot keeps the history readable
        // after an account is deleted (and the owner login has no row at all).
        self::addColumnIfMissing($db, 'contacts', 'created_by', 'INTEGER');
        self::addColumnIfMissing($db, 'contacts', 'created_by_name', 'VARCHAR(255)');
        self::addColumnIfMissing($db, 'contacts', 'updated_by', 'INTEGER');
        self::addColumnIfMissing($db, 'contacts', 'updated_by_name', 'VARCHAR(255)');

        self::addColumnIfMissing($db, 'projects', 'created_by', 'INTEGER');
        self::addColumnIfMissing($db, 'projects', 'created_by_name', 'VARCHAR(255)');
        self::addColumnIfMissing($db, 'projects', 'updated_by', 'INTEGER');
        self::addColumnIfMissing($db, 'projects', 'updated_by_name', 'VARCHAR(255)');

        self::addColumnIfMissing($db, 'todos', 'created_by', 'INTEGER');
        self::addColumnIfMissing($db, 'todos', 'created_by_name', 'VARCHAR(255)');
        self::addColumnIfMissing($db, 'todos', 'updated_by', 'INTEGER');
        self::addColumnIfMissing($db, 'todos', 'updated_by_name', 'VARCHAR(255)');

        self::addColumnIfMissing($db, 'notes', 'author_id', 'INTEGER');
        self::addColumnIfMissing($db, 'notes', 'author_name', 'VARCHAR(255)');

        self::addColumnIfMissing($db, 'project_notes', 'author_id', 'INTEGER');
        self::addColumnIfMissing($db, 'project_notes', 'author_name', 'VARCHAR(255)');

        // Claude's summary of a project's description and notes
        // (includes/ProjectSummary.php). The hash is of what it was written
        // from, so it is only written again once that changes.
        self::addColumnIfMissing($db, 'projects', 'claude_summary', 'TEXT');
        self::addColumnIfMissing($db, 'projects', 'claude_summary_hash', 'VARCHAR(64)');
        self::addColumnIfMissing($db, 'projects', 'claude_summary_at', 'DATETIME');

        self::addColumnIfMissing($db, 'activity_events', 'actor_id', 'INTEGER');
        self::addColumnIfMissing($db, 'activity_events', 'actor_name', 'VARCHAR(255)');

        $db->exec("CREATE INDEX IF NOT EXISTS idx_activity_events_actor ON activity_events(actor_id)");

        // ---------------------------------------------------------------
        // Assignment
        // ---------------------------------------------------------------
        // Who is responsible for a record, as opposed to who last touched it.
        //
        //   NULL = nobody is assigned
        //   0    = the owner identity, which has no users row (see User.php)
        //   N    = users.id
        //
        // Zero is safe as the owner sentinel because SQLite AUTOINCREMENT ids
        // start at 1, so it can never collide with a real account.
        //
        // assigned_to_name is a display snapshot like the attribution columns,
        // so a list still reads correctly without joining users on every row.
        foreach (['contacts', 'projects', 'todos'] as $table) {
            self::addColumnIfMissing($db, $table, 'assigned_to', 'INTEGER');
            self::addColumnIfMissing($db, $table, 'assigned_to_name', 'VARCHAR(255)');
            $db->exec("CREATE INDEX IF NOT EXISTS idx_" . $table . "_assigned_to ON " . $table . "(assigned_to)");
        }

        // Create indexes for todos
        $db->exec("CREATE INDEX IF NOT EXISTS idx_todos_contact_id ON todos(contact_id)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_todos_project_id ON todos(project_id)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_todos_parent_todo_id ON todos(parent_todo_id)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_todos_priority ON todos(priority)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_todos_is_completed ON todos(is_completed)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_todos_due_date ON todos(due_date)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_todos_created_at ON todos(created_at)");

        // ---------------------------------------------------------------
        // Review queue for what Claude writes through the MCP API
        // ---------------------------------------------------------------
        // Nothing Claude sends becomes a settled record on its own. A record it
        // creates lands in its normal table with review_status = 'pending', so
        // it shows up where people already look - marked, and with an accept
        // and a reject button. A change to a record that already exists is
        // never written straight away: it waits in review_items until somebody
        // accepts it. NULL means an ordinary, settled row.
        foreach (['contacts', 'projects', 'todos', 'notes', 'project_notes'] as $table) {
            self::addColumnIfMissing($db, $table, 'review_status', 'VARCHAR(16)');
        }

        // One row per proposal. entity_label is a snapshot so the list still
        // reads correctly after the record itself has been deleted; payload and
        // previous are JSON - what Claude proposes, and what was there when it
        // proposed it, so a reviewer sees the change and not just the result.
        $db->exec("
            CREATE TABLE IF NOT EXISTS review_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                kind VARCHAR(16) NOT NULL,
                entity_type VARCHAR(32) NOT NULL,
                entity_id INTEGER NOT NULL,
                entity_label VARCHAR(255),
                payload TEXT NOT NULL DEFAULT '{}',
                previous TEXT,
                comment TEXT,
                status VARCHAR(16) NOT NULL DEFAULT 'pending',
                source VARCHAR(64) NOT NULL DEFAULT 'Claude',
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                resolved_at DATETIME,
                resolved_by INTEGER,
                resolved_by_name VARCHAR(255)
            )
        ");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_review_items_status ON review_items(status, created_at)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_review_items_entity ON review_items(entity_type, entity_id, status)");

        // Every signed API request carries a one-time nonce. Remembering them
        // for the length of the timestamp window is what makes a captured
        // request useless a second time; the same rows double as the rate
        // limiter's request log.
        $db->exec("
            CREATE TABLE IF NOT EXISTS mcp_api_nonces (
                nonce VARCHAR(64) PRIMARY KEY,
                seen_at INTEGER NOT NULL,
                action VARCHAR(64)
            )
        ");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_mcp_api_nonces_seen ON mcp_api_nonces(seen_at)");

        self::initializeCalendarSchema($db);
        self::initializeCompanySchema($db);
        self::initializeEntitySchema($db);

        // How each project's stage and chance developed; rebuilt once from
        // Claude's proposals and the activity log (includes/ProjectHistory.php).
        require_once __DIR__ . '/ProjectHistory.php';
        ProjectHistory::backfill($db);
        ProjectHistory::seedLaterFields($db);
    }

    /**
     * Companies as records of their own (includes/Company.php), the product
     * a project is about, and what links our invoices to them.
     *
     * contacts.company and projects.company stay as they were: a copy of the
     * name(s), kept in step by Company.php, so everything that reads them
     * goes on working. The links are company_id and project_companies.
     */
    private static function initializeCompanySchema(PDO $db): void
    {
        $db->exec("
            CREATE TABLE IF NOT EXISTS companies (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name VARCHAR(255) NOT NULL COLLATE NOCASE UNIQUE,
                website VARCHAR(255),
                address TEXT,
                vat_id VARCHAR(64),
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                created_by INTEGER,
                created_by_name VARCHAR(255),
                updated_by INTEGER,
                updated_by_name VARCHAR(255)
            )
        ");

        // A project can be for several companies; position keeps their order.
        $db->exec("
            CREATE TABLE IF NOT EXISTS project_companies (
                project_id INTEGER NOT NULL,
                company_id INTEGER NOT NULL,
                position INTEGER NOT NULL DEFAULT 0,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (project_id, company_id),
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
                FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
            )
        ");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_project_companies_company ON project_companies(company_id)");

        self::addColumnIfMissing($db, 'contacts', 'company_id', 'INTEGER');
        // The name the company last took from one of our invoices: a later
        // invoice renames it only while nobody has renamed it by hand since.
        self::addColumnIfMissing($db, 'companies', 'invoice_name', 'VARCHAR(255)');
        // Where the company is, for the map: from its address (Company::locate).
        self::addColumnIfMissing($db, 'companies', 'latitude', 'REAL');
        self::addColumnIfMissing($db, 'companies', 'longitude', 'REAL');
        self::addColumnIfMissing($db, 'companies', 'geo_source', 'TEXT');
        $db->exec("CREATE INDEX IF NOT EXISTS idx_contacts_company_id ON contacts(company_id)");
        // The sector the company works in ("Public sector", "Energy"), for the Insights page.
        self::addColumnIfMissing($db, 'companies', 'sector', 'VARCHAR(64)');
        // A company Claude proposes waits as 'pending' like its other new
        // records (ReviewQueue); NULL is an ordinary company.
        self::addColumnIfMissing($db, 'companies', 'review_status', 'VARCHAR(16)');

        // The product a project is about: one of the products (by name), or NULL.
        self::addColumnIfMissing($db, 'projects', 'product', 'VARCHAR(32)');

        // The products, kept in the CRM so new ones are added from the
        // product field itself; their order is the order everywhere.
        $db->exec("
            CREATE TABLE IF NOT EXISTS products (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name VARCHAR(80) NOT NULL COLLATE NOCASE UNIQUE,
                color VARCHAR(7) NOT NULL,
                position INTEGER NOT NULL DEFAULT 0,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        ");
        // A short form for tight places (a project card's title): "WS", "RB".
        self::addColumnIfMissing($db, 'products', 'short', 'VARCHAR(12)');
        foreach (['Workshop' => 'WS', 'Risk Briefing' => 'RB', 'SHIELD' => 'SH', 'RB & SHIELD' => 'RB+SH', 'Other' => 'Other'] as $name => $short) {
            $db->prepare("UPDATE products SET short = :s WHERE name = :n AND (short IS NULL OR short = '')")->execute(['s' => $short, 'n' => $name]);
        }
        if (!(int) $db->query("SELECT COUNT(*) FROM products")->fetchColumn()) {
            $seed = $db->prepare("INSERT OR IGNORE INTO products (name, short, color, position) VALUES (:n, :s, :c, :p)");
            foreach ([['Workshop', 'WS', '#8A68AE'], ['Risk Briefing', 'RB', '#4B3A7C'], ['SHIELD', 'SH', '#B0578D'],
                      ['RB & SHIELD', 'RB+SH', '#D8A7C6'], ['Other', 'Other', '#8A94A6']] as $i => [$name, $short, $color]) {
                $seed->execute(['n' => $name, 's' => $short, 'c' => $color, 'p' => $i]);
            }
        }
        // The products had the stages' own colours (blue, navy, teal, green).
        // A product still in the colour it was seeded with moves to the
        // violets (25.11.2026); one whose colour was changed by hand stays.
        foreach ([['Workshop', '#30599D', '#8A68AE'], ['Risk Briefing', '#1C3258', '#4B3A7C'], ['SHIELD', '#1C7E7E', '#B0578D'],
                  ['RB & SHIELD', '#63A375', '#D8A7C6']] as [$name, $was, $now]) {
            $db->prepare("UPDATE products SET color = :now WHERE name = :n AND UPPER(color) = :was")
                ->execute(['now' => $now, 'n' => $name, 'was' => $was]);
        }

        // Our invoices linked by hand to a project and a company, by invoice
        // number. A row overrides the automatic match; 0 means "none" on
        // purpose, NULL leaves that side to the automatic match.
        $db->exec("
            CREATE TABLE IF NOT EXISTS invoice_links (
                invoice_number VARCHAR(64) PRIMARY KEY,
                project_id INTEGER,
                company_id INTEGER,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_by INTEGER,
                updated_by_name VARCHAR(255)
            )
        ");

        // Our invoices from before Bookkeeping (2025): for the customer
        // figures and the invoice list only - never in the bookkeeping, the
        // VAT, the cashflow or a year's result.
        $db->exec("
            CREATE TABLE IF NOT EXISTS invoice_archive (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                invoice_number VARCHAR(64) NOT NULL UNIQUE,
                kind VARCHAR(16) NOT NULL DEFAULT 'invoice',
                invoice_date DATE,
                due_date DATE,
                paid_date DATE,
                customer VARCHAR(255),
                contact VARCHAR(255),
                subject TEXT,
                net DECIMAL(12,2),
                vat DECIMAL(12,2),
                gross DECIMAL(12,2),
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                created_by INTEGER,
                created_by_name VARCHAR(255)
            )
        ");

        // Once: a company for every company name the contacts and projects
        // carry, and the links to it. Names that differ only in case or
        // spaces become one; anything else is left to the merge list.
        $done = $db->query("SELECT value FROM app_settings WHERE key = 'companies_migrated'")->fetchColumn();
        if ($done) {
            return;
        }
        $db->beginTransaction();
        try {
            $clean = static fn($name) => trim(preg_replace('/\s+/u', ' ', (string) $name));
            $ids = [];
            $idOf = static function (string $name) use ($db, &$ids): int {
                $key = mb_strtolower($name);
                if (!isset($ids[$key])) {
                    $db->prepare("INSERT OR IGNORE INTO companies (name) VALUES (:n)")->execute(['n' => $name]);
                    $stmt = $db->prepare("SELECT id FROM companies WHERE name = :n");
                    $stmt->execute(['n' => $name]);
                    $ids[$key] = (int) $stmt->fetchColumn();
                }
                return $ids[$key];
            };
            $contacts = $db->query("SELECT id, company FROM contacts WHERE company IS NOT NULL AND TRIM(company) <> ''")->fetchAll();
            $setContact = $db->prepare("UPDATE contacts SET company_id = :c WHERE id = :id");
            foreach ($contacts as $row) {
                $name = $clean($row['company']);
                if ($name !== '') {
                    $setContact->execute(['c' => $idOf($name), 'id' => $row['id']]);
                }
            }
            $projects = $db->query("SELECT id, company FROM projects WHERE company IS NOT NULL AND TRIM(company) <> ''")->fetchAll();
            $link = $db->prepare("INSERT OR IGNORE INTO project_companies (project_id, company_id, position) VALUES (:p, :c, 0)");
            foreach ($projects as $row) {
                $name = $clean($row['company']);
                if ($name !== '') {
                    $link->execute(['p' => $row['id'], 'c' => $idOf($name)]);
                }
            }
            $db->exec("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('companies_migrated', '1')");
            $db->commit();
        } catch (Throwable $e) {
            $db->rollBack();
            error_log('Company migration failed: ' . $e->getMessage());
        }
    }

    /**
     * Team calendar (docs/kalender-spec.md).
     *
     * The mail server's CalDAV service is the only source of truth. These
     * tables are a cache of what the sync (includes/CalendarSync.php) read
     * from it, plus the CRM's own settings about it. Nothing here goes back to
     * the server except through CalDAV.
     */
    private static function initializeCalendarSchema(PDO $db): void
    {
        // The people the calendars belong to, keyed by mail address because
        // that is what the calendar server knows. user_id maps a person to a
        // CRM account; colour and position give the team view its columns.
        $db->exec("
            CREATE TABLE IF NOT EXISTS calendar_people (
                email VARCHAR(255) PRIMARY KEY COLLATE NOCASE,
                user_id INTEGER,
                name VARCHAR(255),
                color VARCHAR(16),
                position INTEGER NOT NULL DEFAULT 0,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        ");

        // One row per calendar collection the shared account can see.
        //   kind        work | private
        //   visibility  what everyone but the owner sees of it:
        //               details | private (the time only, marked Private)
        $db->exec("
            CREATE TABLE IF NOT EXISTS calendar_sources (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                href VARCHAR(512) NOT NULL UNIQUE,
                owner_email VARCHAR(255) NOT NULL COLLATE NOCASE,
                display_name VARCHAR(255),
                kind VARCHAR(16) NOT NULL DEFAULT 'work',
                writable INTEGER NOT NULL DEFAULT 0,
                visibility VARCHAR(16) NOT NULL DEFAULT 'details',
                enabled INTEGER NOT NULL DEFAULT 1,
                ctag VARCHAR(255),
                last_synced_at DATETIME,
                last_error VARCHAR(255),
                expanded_on DATE,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        ");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_calendar_sources_owner ON calendar_sources(owner_email)");

        // Calendar objects as the server holds them: the raw iCalendar plus
        // the master event's fields. archived = finished longer ago than the
        // retention period; its contents are gone, only href and ETag remain
        // so the sync does not fetch it again.
        // recheck = changed in the last run. The server's ETags only change
        // once a second, so these are compared by content once more.
        $db->exec("
            CREATE TABLE IF NOT EXISTS calendar_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                source_id INTEGER NOT NULL,
                href VARCHAR(512) NOT NULL,
                etag VARCHAR(255),
                content_hash VARCHAR(64),
                uid VARCHAR(512),
                ics TEXT,
                summary TEXT,
                location TEXT,
                starts_at DATETIME,
                ends_at DATETIME,
                all_day INTEGER NOT NULL DEFAULT 0,
                is_recurring INTEGER NOT NULL DEFAULT 0,
                organizer TEXT,
                attendees TEXT,
                status VARCHAR(32),
                class VARCHAR(32),
                sequence INTEGER NOT NULL DEFAULT 0,
                archived INTEGER NOT NULL DEFAULT 0,
                recheck INTEGER NOT NULL DEFAULT 0,
                synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                UNIQUE (source_id, href),
                FOREIGN KEY (source_id) REFERENCES calendar_sources(id) ON DELETE CASCADE
            )
        ");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_calendar_events_uid ON calendar_events(uid)");

        // Every occurrence inside the sync window - series expanded, moved
        // and cancelled occurrences applied - so no view has to understand
        // RRULE. Timed ones in UTC, all-day ones as plain dates (end exclusive).
        $db->exec("
            CREATE TABLE IF NOT EXISTS calendar_instances (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_id INTEGER NOT NULL,
                source_id INTEGER NOT NULL,
                uid VARCHAR(512),
                recurrence_id VARCHAR(32),
                starts_at DATETIME NOT NULL,
                ends_at DATETIME NOT NULL,
                all_day INTEGER NOT NULL DEFAULT 0,
                summary TEXT,
                location TEXT,
                description TEXT,
                url TEXT,
                status VARCHAR(32),
                class VARCHAR(32),
                transparent INTEGER NOT NULL DEFAULT 0,
                organizer TEXT,
                attendees TEXT,
                FOREIGN KEY (event_id) REFERENCES calendar_events(id) ON DELETE CASCADE
            )
        ");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_calendar_instances_range ON calendar_instances(starts_at, ends_at)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_calendar_instances_event ON calendar_instances(event_id)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_calendar_instances_uid ON calendar_instances(uid)");

        // Contacts and projects an appointment belongs to (spec, section 3).
        // Only in the CRM, never on the calendar server. Keyed by the
        // appointment's UID, so a link outlives the cache dropping an old
        // appointment's contents.
        $db->exec("
            CREATE TABLE IF NOT EXISTS calendar_links (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                uid VARCHAR(512) NOT NULL,
                contact_id INTEGER,
                project_id INTEGER,
                created_by INTEGER,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                CHECK (contact_id IS NOT NULL OR project_id IS NOT NULL),
                FOREIGN KEY (contact_id) REFERENCES contacts(id) ON DELETE CASCADE,
                FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
            )
        ");
        $db->exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_links_uid_contact ON calendar_links(uid, contact_id) WHERE contact_id IS NOT NULL");
        $db->exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_links_uid_project ON calendar_links(uid, project_id) WHERE project_id IS NOT NULL");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_calendar_links_contact ON calendar_links(contact_id)");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_calendar_links_project ON calendar_links(project_id)");

        // The copies of a shared appointment in the work calendars of the
        // team members taking part (spec, section 4): the server does not
        // hand them out itself, so the CRM writes and maintains them.
        //   state  active  | removed - the person deleted their copy on the
        //          phone; that counts as declining, and it is not written back
        $db->exec("
            CREATE TABLE IF NOT EXISTS calendar_copies (
                uid VARCHAR(512) NOT NULL,
                email VARCHAR(255) NOT NULL COLLATE NOCASE,
                href VARCHAR(512) NOT NULL,
                state VARCHAR(16) NOT NULL DEFAULT 'active',
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (uid, email)
            )
        ");

        // What kind of appointment it is: online, external (somewhere else,
        // so travel time before and after) or at the office. Only in the CRM,
        // keyed by UID like the links: a phone editing the appointment cannot
        // lose it, and every copy of a shared meeting has the same one.
        $db->exec("
            CREATE TABLE IF NOT EXISTS calendar_event_types (
                uid VARCHAR(512) PRIMARY KEY,
                type VARCHAR(16) NOT NULL,
                updated_by INTEGER,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        ");

        // An appointment's own buffer before and after it, in minutes - set
        // in its sheet; without one the working hours' buffer applies. Kept
        // as it was set: changing the working hours does not touch it.
        $db->exec("
            CREATE TABLE IF NOT EXISTS calendar_event_buffers (
                uid VARCHAR(512) PRIMARY KEY,
                before_min INTEGER,
                after_min INTEGER,
                updated_by INTEGER,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        ");

        // Guests from outside the team (phase 4): kept in the CRM only, never
        // as ATTENDEE on the calendar server (CalendarInvitations). One row
        // per guest and appointment; the token is the plus address their
        // answer comes back to. sent_hash: the version of the appointment
        // they last got (null: not invited yet).
        $db->exec("
            CREATE TABLE IF NOT EXISTS external_invitations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                uid VARCHAR(512) NOT NULL,
                email VARCHAR(254) NOT NULL,
                name VARCHAR(120),
                partstat VARCHAR(16) NOT NULL DEFAULT 'NEEDS-ACTION',
                token VARCHAR(64) NOT NULL UNIQUE,
                sent_hash VARCHAR(64),
                sent_sequence INTEGER,
                sent_at DATETIME,
                sent_by INTEGER,
                sent_by_name VARCHAR(255),
                removed INTEGER NOT NULL DEFAULT 0,
                cancel_sent INTEGER NOT NULL DEFAULT 0,
                replied_at DATETIME,
                comment TEXT,
                created_by INTEGER,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                UNIQUE (uid, email)
            )
        ");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_external_invitations_uid ON external_invitations(uid)");
        // The SEQUENCE the guests' mails carry, one more whenever the appointment changed.
        $db->exec("
            CREATE TABLE IF NOT EXISTS external_invitation_events (
                uid VARCHAR(512) PRIMARY KEY,
                sequence INTEGER NOT NULL DEFAULT 0,
                hash VARCHAR(64)
            )
        ");
        // Who sent what to whom, and the answers that came back.
        $db->exec("
            CREATE TABLE IF NOT EXISTS external_invitation_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                uid VARCHAR(512) NOT NULL,
                email VARCHAR(254) NOT NULL,
                action VARCHAR(40) NOT NULL,
                user_id INTEGER,
                user_name VARCHAR(255),
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        ");

        // "Busy" was a second way of hiding a calendar, the same as Private
        // but for its label. Only Private is left.
        $db->exec("UPDATE calendar_sources SET visibility = 'private' WHERE visibility NOT IN ('details', 'private')");

        // Who may see the team calendar, and who may change appointments in
        // it. Granted per person by an admin; whoever is an admin when this
        // arrives starts with both, so the people setting it up can.
        $userColumns = array_column($db->query("PRAGMA table_info(users)")->fetchAll(PDO::FETCH_ASSOC), 'name');
        foreach (['can_calendar', 'can_calendar_edit'] as $column) {
            if (!in_array($column, $userColumns, true)) {
                self::addColumnIfMissing($db, 'users', $column, 'INTEGER NOT NULL DEFAULT 0');
                $db->exec("UPDATE users SET " . $column . " = 1 WHERE role = 'admin'");
            }
        }
    }

    private static function initializeEntitySchema(PDO $db): void
    {
        // ------------------------------------------------------------------
        // Two organisations in one CRM: the company (dc, Disinfo Consulting)
        // and the association (da, Disinfo Awareness). Every project belongs
        // to one; what was here before is the company's. See Rights.php.
        // ------------------------------------------------------------------
        self::addColumnIfMissing($db, 'projects', 'entity', "VARCHAR(8) NOT NULL DEFAULT 'dc'");
        self::addColumnIfMissing($db, 'deleted_projects', 'entity', "VARCHAR(8) NOT NULL DEFAULT 'dc'");
        $db->exec("CREATE INDEX IF NOT EXISTS idx_projects_entity ON projects(entity)");

        // Each person's rights as (user, right, level) - Rights::LEVELS has
        // the list. When the table arrives, the two rights that used to be
        // columns move in, and every member keeps what members could always
        // do: work on the company's projects.
        $hadRights = (bool) $db->query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'user_rights'")->fetchColumn();
        $db->exec("
            CREATE TABLE IF NOT EXISTS user_rights (
                user_id INTEGER NOT NULL,
                name VARCHAR(32) NOT NULL,
                level VARCHAR(8) NOT NULL,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (user_id, name),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
        ");
        self::ensureMoneyEntity($db);

        if (!$hadRights) {
            $db->exec("INSERT OR IGNORE INTO user_rights (user_id, name, level)
                       SELECT id, 'projects_dc', 'write' FROM users");
            $db->exec("INSERT OR IGNORE INTO user_rights (user_id, name, level)
                       SELECT id, 'claude', 'write' FROM users WHERE can_meeting = 1");
            $db->exec("INSERT OR IGNORE INTO user_rights (user_id, name, level)
                       SELECT id, 'calendar', CASE WHEN can_calendar_edit = 1 THEN 'write' ELSE 'read' END
                       FROM users WHERE can_calendar = 1 OR can_calendar_edit = 1");
        }
    }

    /**
     * Money belongs to one of the two organisations too (Rights::ENTITIES):
     * every bank row, invoice file, bank column, cost, balance and debt
     * carries its entity. What was there before is the company's.
     *
     * The bookkeeping and Financials tables are created by their own code
     * (api/bookkeeping.php, includes/Financials.php), so this runs both at
     * boot - for tables that exist - and right after they are created.
     */
    public static function ensureMoneyEntity(PDO $db): void
    {
        $tables = $db->query("SELECT name FROM sqlite_master WHERE type = 'table'")->fetchAll(PDO::FETCH_COLUMN);
        foreach (['bookkeeping_rows', 'bookkeeping_pdfs', 'fin_costs', 'fin_balances', 'fin_debts', 'invoice_archive'] as $table) {
            if (in_array($table, $tables, true)) {
                self::addColumnIfMissing($db, $table, 'entity', "VARCHAR(8) NOT NULL DEFAULT 'dc'");
            }
        }

        // The bank's columns: each organisation has its own bank and with it
        // its own columns, so a name is unique per entity, no longer overall.
        // SQLite cannot change a UNIQUE constraint, so the table is rebuilt.
        if (in_array('bookkeeping_columns', $tables, true)) {
            $columns = array_column($db->query("PRAGMA table_info(bookkeeping_columns)")->fetchAll(PDO::FETCH_ASSOC), 'name');
            if (!in_array('entity', $columns, true)) {
                $own = !$db->inTransaction();
                if ($own) {
                    $db->beginTransaction();
                }
                try {
                    $db->exec("
                        CREATE TABLE bookkeeping_columns_new (
                            id INTEGER PRIMARY KEY AUTOINCREMENT,
                            name VARCHAR(255) NOT NULL,
                            position INTEGER NOT NULL DEFAULT 0,
                            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                            entity VARCHAR(8) NOT NULL DEFAULT 'dc',
                            UNIQUE (entity, name)
                        )
                    ");
                    // Only what the old table has (an early one had no created_at).
                    $keep = implode(', ', array_intersect(['id', 'name', 'position', 'created_at'], $columns));
                    $db->exec("INSERT INTO bookkeeping_columns_new ($keep) SELECT $keep FROM bookkeeping_columns");
                    $db->exec("DROP TABLE bookkeeping_columns");
                    $db->exec("ALTER TABLE bookkeeping_columns_new RENAME TO bookkeeping_columns");
                    if ($own) {
                        $db->commit();
                    }
                } catch (Throwable $e) {
                    if ($own && $db->inTransaction()) {
                        $db->rollBack();
                    }
                    throw $e;
                }
            }
        }
    }

    /**
     * Add a column to an existing table when it is not there yet.
     *
     * SQLite has no "ADD COLUMN IF NOT EXISTS", and this app migrates itself on
     * every boot, so the check has to be explicit.
     */
    private static function addColumnIfMissing(PDO $db, string $table, string $column, string $definition): void
    {
        // Table and column names cannot be bound as parameters, so they are
        // whitelisted by shape. Every caller passes a literal, but this keeps
        // the method safe if that ever stops being true.
        foreach ([$table, $column] as $identifier) {
            if (!preg_match('/^[A-Za-z_][A-Za-z0-9_]*$/', $identifier)) {
                throw new InvalidArgumentException('Refusing unsafe SQL identifier');
            }
        }
        if (!preg_match('/^[A-Za-z0-9_() ,\']+$/', $definition)) {
            throw new InvalidArgumentException('Refusing unsafe column definition');
        }

        $existing = $db->query("PRAGMA table_info(" . $table . ")")->fetchAll(PDO::FETCH_ASSOC);
        if (in_array($column, array_column($existing, 'name'), true)) {
            return;
        }

        $db->exec("ALTER TABLE " . $table . " ADD COLUMN " . $column . " " . $definition);
    }

    /**
     * Run a write inside a transaction, retrying if SQLite reports the database
     * as busy.
     *
     * With several people in the CRM at once, two writes can land in the same
     * instant. WAL lets readers continue during a write, but a second *writer*
     * still has to wait, and once busy_timeout is exhausted SQLite throws.
     * Retrying with a short backoff turns that rare collision into a slightly
     * slower save instead of a failed one.
     *
     * @template T
     * @param callable(PDO): T $work
     * @return T
     */
    public static function transactional(callable $work, int $attempts = 4)
    {
        $db = self::getInstance();

        for ($attempt = 1; ; $attempt++) {
            try {
                $db->beginTransaction();
                $result = $work($db);
                $db->commit();
                return $result;
            } catch (PDOException $e) {
                if ($db->inTransaction()) {
                    $db->rollBack();
                }

                $busy = stripos($e->getMessage(), 'database is locked') !== false
                    || stripos($e->getMessage(), 'database table is locked') !== false;

                if (!$busy || $attempt >= $attempts) {
                    throw $e;
                }

                // 20ms, 40ms, 80ms - short enough to stay within a request.
                usleep(20000 * (1 << ($attempt - 1)));
            } catch (Throwable $e) {
                if ($db->inTransaction()) {
                    $db->rollBack();
                }
                throw $e;
            }
        }
    }
}
