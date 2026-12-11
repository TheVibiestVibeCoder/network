/**
 * Simple CRM - Frontend Application
 * Handles map, list view, and contact management
 */

(function() {
    'use strict';

    // ============================================
    // Custom Map Marker Icon
    // ============================================

    // A navy pin with a white ring and a blue centre - the clusters' colours,
    // so a lone contact and a group of them read as the same kind of thing.
    const markerSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="40" viewBox="0 0 28 40"><path d="M14 1C6.8 1 1 6.8 1 14c0 9.8 13 25 13 25s13-15.2 13-25C27 6.8 21.2 1 14 1z" fill="%23112D4E" stroke="%23ffffff" stroke-width="2"/><circle cx="14" cy="14" r="5" fill="%23ffffff"/><circle cx="14" cy="14" r="2.6" fill="%233F72AF"/></svg>`;

    const customIcon = L.icon({
        iconUrl: 'data:image/svg+xml,' + encodeURIComponent(markerSvg.replace(/%23/g, '#')),
        iconSize: [28, 40],
        iconAnchor: [14, 40],
        popupAnchor: [0, -36]
    });

    // A company on the map: the company navy, square-ish, with a building.
    const companyMarkerSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="40" viewBox="0 0 32 40"><path d="M6 1h20a5 5 0 0 1 5 5v20a5 5 0 0 1-5 5h-6l-4 8-4-8H6a5 5 0 0 1-5-5V6a5 5 0 0 1 5-5z" fill="#1C3258" stroke="#ffffff" stroke-width="2"/><g fill="none" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="8" width="8" height="15" rx="1"/><path d="M17 13h4.5a1 1 0 0 1 1 1v9"/><path d="M8 23h16"/><path d="M11.5 11.5h3M11.5 15h3M11.5 18.5h3"/></g></svg>`;
    const companyIcon = L.icon({
        iconUrl: 'data:image/svg+xml,' + encodeURIComponent(companyMarkerSvg),
        iconSize: [32, 40],
        iconAnchor: [16, 40],
        popupAnchor: [0, -36]
    });

    // ============================================
    // State Management
    // ============================================

    const state = {
        currentView: 'workload',
        contacts: [],
        mapContacts: [],
        sortField: 'name',
        sortOrder: 'ASC',
        searchQuery: '',
        editingContactId: null,
        viewingContactId: null,
        viewingContact: null,
        map: null,
        markers: null,
        mapBaseLayer: null,
        mapLabelLayer: null,
        theme: 'light',
        // The contacts tab: 'companies' (the companies, their people folded
        // under them), 'people' (everyone, or by tag) or 'map'. Kept in this browser.
        contactsView: (() => {
            try {
                const v = localStorage.getItem('crm.contacts.view');
                return v === 'people' || v === 'map' ? v : 'companies';
            } catch (e) {
                return 'companies';
            }
        })(),
        groupBy: 'company', // 'company' (Companies), 'people' or 'tags' (People)
        peopleGroup: 'people',
        // The companies view: who to show, a product, the order.
        companyKind: 'all',
        companyProduct: '',
        companySort: 'name',
        // Per company id, what our invoices say (admins): { net, overdue, count }.
        companyMoney: null,
        allTags: [],
        taggedData: null,
        selectedImportFile: null,
        // Calendar state
        logDays: 30, // how many days back the log reaches; "Show earlier" adds more
        calendarNotes: [],
        calendarSearch: '',
        calendarTagFilter: '',
        // Project state
        projects: [],
        allProjects: [],
        projectSortField: 'stage',
        // 'cards' or 'list', as this person last chose it (index.php reads
        // it from includes/UserPrefs.php into data-project-view).
        projectView: (document.getElementById('projectsView') || { dataset: {} }).dataset.projectView === 'list' ? 'list' : 'cards',
        projectSortOrder: 'ASC',
        projectSearchQuery: '',
        editingProjectId: null,
        viewingProjectId: null,
        viewingProject: null,
        // Project to-dos opened in the detail sheet, kept across redraws
        expandedProjectTodos: new Set(),
        // Whether the project sheet shows all notes or only the latest
        showAllProjectNotes: false,
        // Whether the project sheet lists completed to-dos too
        showCompletedProjectTodos: false,
        // The to-do shown in the to-do detail sheet
        viewingTodoId: null,
        viewingTodo: null,
        // To-do state
        todos: [],
        todoSearchQuery: '',
        todoStatusFilter: 'open',
        todoContactFilterId: '',
        todoProjectFilterId: '',
        // '' (anyone), 'me', 'owner', 'unassigned' or a users.id
        todoAssignedFilter: '',
        todoSortBy: 'default',
        todoFilterOptionsInitialized: false,
        // A project being created: what is added to its sheet before it
        // exists, applied right after (saveProjectEdit). null otherwise.
        projectDraft: null,
        // How the to-do sheet was opened for a new to-do (openNewTodo).
        todoSheetContext: null,
        // The project sheet was opened just to edit, and closes after it.
        projectCloseAfterEdit: false,
        // Links added to a new to-do, saved once it is created: [{ key, url, title }].
        newTodoLinks: []
    };

    // ============================================
    // DOM Elements
    // ============================================

    const elements = {
        // Views
        workloadView: document.getElementById('workloadView'),
        mapView: document.getElementById('mapView'),
        bookkeepingView: document.getElementById('bookkeepingView'),
        financialsView: document.getElementById('financialsView'),
        insightsView: document.getElementById('insightsView'),
        reviewView: document.getElementById('reviewView'),
        composeView: document.getElementById('composeView'),
        usersView: document.getElementById('usersView'),
        listView: document.getElementById('listView'),
        // The team calendar (team-calendar.js); only there with the calendar right.
        calendarView: document.getElementById('calendarView'),
        // The activity log (admins only, so absent for everyone else). It was
        // the Calendar tab; the cal* elements and calendar* functions are its.
        logView: document.getElementById('logView'),
        todoView: document.getElementById('todoView'),
        mapContainer: document.getElementById('map'),

        // Calendar elements
        calendarBody: document.getElementById('calendarBody'),
        calSearchInput: document.getElementById('calSearchInput'),
        calTagFilter: document.getElementById('calTagFilter'),
        calFilterToggle: document.getElementById('calFilterToggle'),
        calendarFilters: document.getElementById('calendarFilters'),

        // Toggle buttons
        toggleBtns: document.querySelectorAll('.toggle-btn'),
        themeToggleBtn: document.getElementById('themeToggleBtn'),

        // List controls
        searchInput: document.getElementById('searchInput'),
        sortField: document.getElementById('sortField'),
        sortOrderBtn: document.getElementById('sortOrderBtn'),
        sortOrderIcon: document.getElementById('sortOrderIcon'),
        contactsList: document.getElementById('contactsList'),
        groupBtns: document.querySelectorAll('.group-btn'),

        // To-do view
        todosList: document.getElementById('todosList'),
        searchTodosInput: document.getElementById('searchTodosInput'),
        todoAssignedFilter: document.getElementById('todoAssignedFilter'),
        todoContactFilter: document.getElementById('todoContactFilter'),
        todoProjectFilter: document.getElementById('todoProjectFilter'),
        todoStatusFilter: document.getElementById('todoStatusFilter'),
        todoSort: document.getElementById('todoSort'),
        addTodoBtn: document.getElementById('addTodoBtn'),

        // Tag elements in overview modal
        contactTags: document.getElementById('contactTags'),
        newTagInput: document.getElementById('newTagInput'),
        tagSuggestions: document.getElementById('tagSuggestions'),
        addTagBtn: document.getElementById('addTagBtn'),

        // A contact: read, changed and created in its sheet (#overviewModal)
        addContactBtn: document.getElementById('addContactBtn'),
        contactEditName: document.getElementById('contactEditName'),
        contactEditCompany: document.getElementById('contactEditCompany'),
        contactEditEmail: document.getElementById('contactEditEmail'),
        contactEditPhone: document.getElementById('contactEditPhone'),
        contactEditLocation: document.getElementById('contactEditLocation'),
        contactEditWebsite: document.getElementById('contactEditWebsite'),
        contactEditAddress: document.getElementById('contactEditAddress'),
        contactEditNote: document.getElementById('contactEditNote'),
        cancelContactEditBtn: document.getElementById('cancelContactEditBtn'),
        saveContactEditBtn: document.getElementById('saveContactEditBtn'),
        deleteContactBtn: document.getElementById('deleteContactBtn'),
        openContactTagBtn: document.getElementById('openContactTagBtn'),
        contactTagPicker: document.getElementById('contactTagPicker'),
        openContactNoteBtn: document.getElementById('openContactNoteBtn'),
        contactNoteForm: document.getElementById('contactNoteForm'),
        cancelContactNoteBtn: document.getElementById('cancelContactNoteBtn'),


        // Overview modal
        overviewModal: document.getElementById('overviewModal'),
        overviewName: document.getElementById('overviewName'),
        overviewCompany: document.getElementById('overviewCompany'),
        overviewEdited: document.getElementById('overviewEdited'),
        overviewAssignee: document.getElementById('overviewAssignee'),
        overviewDetails: document.getElementById('overviewDetails'),
        contactProjects: document.getElementById('contactProjects'),
        contactTodosList: document.getElementById('contactTodosList'),
        addContactTodoBtn: document.getElementById('addContactTodoBtn'),
        notesTimeline: document.getElementById('notesTimeline'),
        newNoteContent: document.getElementById('newNoteContent'),
        addNoteBtn: document.getElementById('addNoteBtn'),
        closeOverviewModal: document.getElementById('closeOverviewModal'),
        editContactBtn: document.getElementById('editContactBtn'),

        // Company notes modal

        // Import/Export modal
        importExportBtn: document.getElementById('importExportBtn'),
        importExportModal: document.getElementById('importExportModal'),
        closeImportExportModal: document.getElementById('closeImportExportModal'),
        closeImportExportBtn: document.getElementById('closeImportExportBtn'),
        exportBtn: document.getElementById('exportBtn'),
        downloadTemplateBtn: document.getElementById('downloadTemplateBtn'),
        fileUploadArea: document.getElementById('fileUploadArea'),
        importFileInput: document.getElementById('importFileInput'),
        uploadFileInfo: document.getElementById('uploadFileInfo'),
        uploadFileName: document.getElementById('uploadFileName'),
        removeFileBtn: document.getElementById('removeFileBtn'),
        importBtn: document.getElementById('importBtn'),
        importResults: document.getElementById('importResults'),
        importProgress: document.getElementById('importProgress'),
        importSuccess: document.getElementById('importSuccess'),
        importSuccessText: document.getElementById('importSuccessText'),
        importErrors: document.getElementById('importErrors'),
        importErrorList: document.getElementById('importErrorList'),

        // Projects view
        projectsView: document.getElementById('projectsView'),
        projectsList: document.getElementById('projectsList'),
        searchProjectsInput: document.getElementById('searchProjectsInput'),
        projectSortField: document.getElementById('projectSortField'),
        completedProjects: document.getElementById('completedProjects'),
        completedProjectsList: document.getElementById('completedProjectsList'),
        completedProjectsCount: document.getElementById('completedProjectsCount'),
        projectSortOrderBtn: document.getElementById('projectSortOrderBtn'),
        projectSortOrderIcon: document.getElementById('projectSortOrderIcon'),
        addProjectBtn: document.getElementById('addProjectBtn'),

        // Delete project modal

        // Project overview modal
        projectOverviewModal: document.getElementById('projectOverviewModal'),
        projectOverviewName: document.getElementById('projectOverviewName'),
        projectOverviewCompany: document.getElementById('projectOverviewCompany'),
        projectOverviewEdited: document.getElementById('projectOverviewEdited'),
        projectOverviewAssignee: document.getElementById('projectOverviewAssignee'),
        projectOverviewStartDate: document.getElementById('projectOverviewStartDate'),
        projectOverviewStage: document.getElementById('projectOverviewStage'),
        projectOverviewBudget: document.getElementById('projectOverviewBudget'),
        projectOverviewPayments: document.getElementById('projectOverviewPayments'),
        projectOverviewPaymentsList: document.getElementById('projectOverviewPaymentsList'),
        projectPaymentsEditor: document.getElementById('projectPaymentsEditor'),
        projectOverviewSuccessChance: document.getElementById('projectOverviewSuccessChance'),
        projectOverviewEstCompletion: document.getElementById('projectOverviewEstCompletion'),
        projectOverviewDescription: document.getElementById('projectOverviewDescription'),
        projectTags: document.getElementById('projectTags'),
        newProjectTagInput: document.getElementById('newProjectTagInput'),
        projectTagSuggestions: document.getElementById('projectTagSuggestions'),
        addProjectTagBtn: document.getElementById('addProjectTagBtn'),
        projectContacts: document.getElementById('projectContacts'),
        projectTodosList: document.getElementById('projectTodosList'),
        addProjectTodoBtn: document.getElementById('addProjectTodoBtn'),
        projectNotesTimeline: document.getElementById('projectNotesTimeline'),
        newProjectNoteContent: document.getElementById('newProjectNoteContent'),
        addProjectNoteBtn: document.getElementById('addProjectNoteBtn'),
        newProjectContactInput: document.getElementById('newProjectContactInput'),
        projectContactSuggestions: document.getElementById('projectContactSuggestions'),
        addProjectContactBtn: document.getElementById('addProjectContactBtn'),
        projectTagPicker: document.getElementById('projectTagPicker'),
        projectContactPicker: document.getElementById('projectContactPicker'),
        projectNoteForm: document.getElementById('projectNoteForm'),
        openProjectNoteFormBtn: document.getElementById('openProjectNoteFormBtn'),
        cancelProjectNoteBtn: document.getElementById('cancelProjectNoteBtn'),
        closeProjectOverviewModal: document.getElementById('closeProjectOverviewModal'),
        deleteProjectOverviewBtn: document.getElementById('deleteProjectOverviewBtn'),
        editProjectBtn: document.getElementById('editProjectBtn'),
        cancelProjectEditBtn: document.getElementById('cancelProjectEditBtn'),
        saveProjectEditBtn: document.getElementById('saveProjectEditBtn'),
        projectEditName: document.getElementById('projectEditName'),
        projectEditCompany: document.getElementById('projectEditCompany'),
        projectEditCompanySuggestions: document.getElementById('projectEditCompanySuggestions'),
        projectEditStartDate: document.getElementById('projectEditStartDate'),
        projectEditStage: document.getElementById('projectEditStage'),
        projectEditBudgetMin: document.getElementById('projectEditBudgetMin'),
        projectEditBudgetMax: document.getElementById('projectEditBudgetMax'),
        projectEditSuccessChance: document.getElementById('projectEditSuccessChance'),
        projectEditEstCompletion: document.getElementById('projectEditEstCompletion'),
        projectEditDescription: document.getElementById('projectEditDescription'),

        // To-do detail sheet
        todoDetailModal: document.getElementById('todoDetailModal'),
        todoDetailTitle: document.getElementById('todoDetailTitle'),
        todoDetailContext: document.getElementById('todoDetailContext'),
        todoDetailEdited: document.getElementById('todoDetailEdited'),
        todoDetailAssignee: document.getElementById('todoDetailAssignee'),
        todoDetailStatus: document.getElementById('todoDetailStatus'),
        todoDetailDue: document.getElementById('todoDetailDue'),
        todoDetailPriority: document.getElementById('todoDetailPriority'),
        todoDetailDescription: document.getElementById('todoDetailDescription'),
        todoLinksList: document.getElementById('todoLinksList'),
        todoLinkForm: document.getElementById('todoLinkForm'),
        todoLinkUrl: document.getElementById('todoLinkUrl'),
        todoLinkTitle: document.getElementById('todoLinkTitle'),
        addTodoLinkBtn: document.getElementById('addTodoLinkBtn'),
        cancelTodoLinkBtn: document.getElementById('cancelTodoLinkBtn'),
        saveTodoLinkBtn: document.getElementById('saveTodoLinkBtn'),
        closeTodoDetail: document.getElementById('closeTodoDetail'),
        deleteTodoDetailBtn: document.getElementById('deleteTodoDetailBtn'),
        toggleTodoDetailDoneBtn: document.getElementById('toggleTodoDetailDoneBtn'),
        editTodoDetailBtn: document.getElementById('editTodoDetailBtn'),
        cancelTodoEditBtn: document.getElementById('cancelTodoEditBtn'),
        saveTodoEditBtn: document.getElementById('saveTodoEditBtn'),
        todoEditTitle: document.getElementById('todoEditTitle'),
        todoEditDescription: document.getElementById('todoEditDescription'),
        todoEditDueDate: document.getElementById('todoEditDueDate'),
        todoEditPriority: document.getElementById('todoEditPriority'),
        todoEditAssignType: document.getElementById('todoEditAssignType'),
        todoEditAssigneeId: document.getElementById('todoEditAssigneeId')
    };

    // ============================================
    // CSRF Token Helper
    // ============================================

    function getCsrfToken() {
        const meta = document.querySelector('meta[name="csrf-token"]');
        return meta ? meta.getAttribute('content') : '';
    }

    function encodeUtf8Base64(value) {
        const bytes = new TextEncoder().encode(value);
        let binary = '';
        const chunkSize = 0x8000;

        for (let index = 0; index < bytes.length; index += chunkSize) {
            const chunk = bytes.subarray(index, index + chunkSize);
            binary += String.fromCharCode(...chunk);
        }

        return btoa(binary);
    }

    function buildContactTransportPayload(data) {
        return {
            payload: encodeUtf8Base64(JSON.stringify({
                n: data.name ?? '',
                c: data.company ?? '',
                l: data.location ?? '',
                lat: data.latitude ?? null,
                lng: data.longitude ?? null,
                o: data.note ?? '',
                e: data.email ?? '',
                p: data.phone ?? '',
                w: data.website ?? '',
                a: data.address ?? ''
            }))
        };
    }

    async function parseApiResponse(response, fallbackMessage = 'Request failed') {
        const responseText = await response.text();
        const contentType = response.headers.get('content-type') || '';

        if (responseText === '') {
            return response.ok ? { success: true } : { error: fallbackMessage };
        }

        if (contentType.includes('application/json')) {
            try {
                return JSON.parse(responseText);
            } catch (error) {
                throw new Error(`${fallbackMessage}: server returned invalid JSON.`);
            }
        }

        if (response.status === 403) {
            throw new Error(`${fallbackMessage}: the web server blocked this request before the app could process it.`);
        }

        throw new Error(`${fallbackMessage}: server returned ${response.status}.`);
    }

    // ============================================
    // Theme Functions
    // ============================================

    const THEME_STORAGE_KEY = 'crm-theme';

    function getStoredTheme() {
        try {
            const stored = localStorage.getItem(THEME_STORAGE_KEY);
            return stored === 'light' || stored === 'dark' ? stored : 'light';
        } catch (e) {
            return 'light';
        }
    }

    function getThemeToggleMarkup(theme) {
        // Outline icons in the same 1.75 stroke as the rest of the navigation,
        // and a nav-item shaped label so the toggle sits in the sidebar like
        // any other entry. The label names where the button takes you.
        if (theme === 'light') {
            return `
                <svg class="nav-icon theme-toggle-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M20 14.2A8 8 0 1 1 9.8 4a6.4 6.4 0 0 0 10.2 10.2z"/>
                </svg>
                <span class="nav-label theme-toggle-label">Dark mode</span>
            `;
        }

        return `
            <svg class="nav-icon theme-toggle-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4"/>
                <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>
            </svg>
            <span class="nav-label theme-toggle-label">Light mode</span>
        `;
    }

    function updateThemeToggleButton() {
        if (!elements.themeToggleBtn) {
            return;
        }

        const nextTheme = state.theme === 'light' ? 'dark' : 'light';
        elements.themeToggleBtn.innerHTML = getThemeToggleMarkup(state.theme);
        elements.themeToggleBtn.setAttribute('aria-label', `Switch to ${nextTheme} mode`);
        elements.themeToggleBtn.setAttribute('title', `Switch to ${nextTheme} mode`);
    }

    function applyTheme(theme, persist = true) {
        state.theme = theme === 'light' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', state.theme);

        if (persist) {
            try {
                localStorage.setItem(THEME_STORAGE_KEY, state.theme);
            } catch (e) {
                // Ignore storage errors; theme still works for current session
            }
        }

        updateThemeToggleButton();
        updateMapTheme();
    }

    function toggleTheme() {
        applyTheme(state.theme === 'light' ? 'dark' : 'light');
    }
    // ============================================
    // API Functions
    // ============================================

    const CONTACT_API_ENDPOINT = 'api/directory.php';

    const api = {
        async getContacts(search = '', sort = 'name', order = 'ASC') {
            const params = new URLSearchParams({ search, sort, order });
            const response = await fetch(`${CONTACT_API_ENDPOINT}?${params}`);
            return response.json();
        },

        async getMapContacts() {
            const response = await fetch(`${CONTACT_API_ENDPOINT}?action=map`);
            return response.json();
        },

        async getContact(id) {
            const response = await fetch(`${CONTACT_API_ENDPOINT}?id=${id}`);
            return response.json();
        },

        async createContact(data) {
            const response = await fetch(CONTACT_API_ENDPOINT, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify(buildContactTransportPayload(data))
            });
            return parseApiResponse(response, 'Error creating contact');
        },

        async updateContact(id, data) {
            const response = await fetch(`${CONTACT_API_ENDPOINT}?id=${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify(buildContactTransportPayload(data))
            });
            return parseApiResponse(response, 'Error updating contact');
        },

        async deleteContact(id) {
            const response = await fetch(`${CONTACT_API_ENDPOINT}?id=${id}`, {
                method: 'DELETE',
                headers: { 'X-CSRF-Token': getCsrfToken() }
            });
            return response.json();
        },

        async togglePin(id) {
            const response = await fetch(`${CONTACT_API_ENDPOINT}?id=${id}`, {
                method: 'PATCH',
                headers: { 'X-CSRF-Token': getCsrfToken() }
            });
            return response.json();
        },

        // Notes API
        async getNotes(contactId) {
            const response = await fetch(`api/notes.php?contact_id=${contactId}`);
            return response.json();
        },

        async getCompanyNotes(company) {
            const response = await fetch(`api/notes.php?company=${encodeURIComponent(company)}`);
            return response.json();
        },

        async createNote(contactId, content) {
            const response = await fetch('api/notes.php', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify({ contact_id: contactId, content })
            });
            return response.json();
        },

        async deleteNote(id) {
            const response = await fetch(`api/notes.php?id=${id}`, {
                method: 'DELETE',
                headers: { 'X-CSRF-Token': getCsrfToken() }
            });
            return response.json();
        },

        // Tags API
        async getAllTags() {
            const response = await fetch('api/tags.php');
            return response.json();
        },

        async getContactTags(contactId) {
            const response = await fetch(`api/tags.php?action=contact&contact_id=${contactId}`);
            return response.json();
        },

        async getTaggedContacts() {
            const response = await fetch('api/tags.php?action=grouped');
            return response.json();
        },

        async createTag(name, color = '#3b82f6') {
            const response = await fetch('api/tags.php', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify({ name, color })
            });
            return response.json();
        },

        async assignTag(contactId, tagId) {
            const response = await fetch('api/tags.php?action=assign', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify({ contact_id: contactId, tag_id: tagId })
            });
            return response.json();
        },

        async unassignTag(contactId, tagId) {
            const response = await fetch('api/tags.php?action=unassign', {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify({ contact_id: contactId, tag_id: tagId })
            });
            return response.json();
        },

        async updateTag(id, data) {
            const response = await fetch(`api/tags.php?id=${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify(data)
            });
            return response.json();
        },

        async deleteTag(id) {
            const response = await fetch(`api/tags.php?id=${id}`, {
                method: 'DELETE',
                headers: { 'X-CSRF-Token': getCsrfToken() }
            });
            return response.json();
        },

        // Log API (the activity stream; admins only)
        async getCalendarNotes(start, end, search = '', tagId = '') {
            const params = new URLSearchParams();
            if (start) params.set('start', start);
            if (end) params.set('end', end);
            if (search) params.set('search', search);
            if (tagId) params.set('tag_id', tagId);
            const response = await fetch(`api/log.php?${params}`);
            return response.json();
        },

        // Projects API
        async getProjects(search = '', sort = 'name', order = 'ASC') {
            const params = new URLSearchParams({ search, sort, order });
            const response = await fetch(`api/projects.php?${params}`);
            return response.json();
        },

        async getProject(id) {
            const response = await fetch(`api/projects.php?id=${id}`);
            return response.json();
        },

        async getProjectsByContact(contactId) {
            const response = await fetch(`api/projects.php?action=contact&contact_id=${contactId}`);
            return response.json();
        },

        async getProjectsByCompany(company) {
            const response = await fetch(`api/projects.php?action=company&company=${encodeURIComponent(company)}`);
            return response.json();
        },

        async getProjectContacts(projectId) {
            const response = await fetch(`api/projects.php?action=contacts&id=${projectId}`);
            return response.json();
        },

        async getProjectTags(projectId) {
            const response = await fetch(`api/projects.php?action=tags&id=${projectId}`);
            return response.json();
        },

        async getProjectNotes(projectId) {
            const response = await fetch(`api/projects.php?action=notes&id=${projectId}`);
            return response.json();
        },

        async createProjectNote(projectId, content) {
            const response = await fetch('api/projects.php?action=add-note', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify({ project_id: projectId, content })
            });
            return response.json();
        },

        async deleteProjectNote(noteId) {
            const response = await fetch(`api/projects.php?action=delete-note&id=${noteId}`, {
                method: 'DELETE',
                headers: { 'X-CSRF-Token': getCsrfToken() }
            });
            return response.json();
        },
        async getDeletedProjects() {
            const response = await fetch('api/projects.php?action=deleted');
            return response.json();
        },

        async restoreProject(archiveId) {
            const response = await fetch('api/projects.php?action=restore', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify({ id: archiveId })
            });
            return response.json();
        },

        async setArchiveReason(archiveId, reason) {
            const response = await fetch('api/projects.php?action=archive-reason', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify({ id: archiveId, reason: reason || null })
            });
            return response.json();
        },

        async purgeProject(archiveId) {
            const response = await fetch('api/projects.php?action=purge', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify({ id: archiveId })
            });
            return response.json();
        },

        async createProject(data) {
            const response = await fetch('api/projects.php', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify(data)
            });
            return response.json();
        },

        async updateProject(id, data) {
            const response = await fetch(`api/projects.php?id=${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify(data)
            });
            return response.json();
        },

        async deleteProject(id, reason) {
            const response = await fetch(`api/projects.php?id=${id}${reason ? '&reason=' + encodeURIComponent(reason) : ''}`, {
                method: 'DELETE',
                headers: { 'X-CSRF-Token': getCsrfToken() }
            });
            return response.json();
        },

        async assignProjectContact(projectId, contactId) {
            const response = await fetch('api/projects.php?action=assign-contact', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify({ project_id: projectId, contact_id: contactId })
            });
            return response.json();
        },

        async unassignProjectContact(projectId, contactId) {
            const response = await fetch('api/projects.php?action=unassign-contact', {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify({ project_id: projectId, contact_id: contactId })
            });
            return response.json();
        },

        async assignProjectTag(projectId, tagId) {
            const response = await fetch('api/projects.php?action=assign-tag', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify({ project_id: projectId, tag_id: tagId })
            });
            return response.json();
        },

        async unassignProjectTag(projectId, tagId) {
            const response = await fetch('api/projects.php?action=unassign-tag', {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify({ project_id: projectId, tag_id: tagId })
            });
            return response.json();
        },

        // To-dos API
        async getTodos(params = {}) {
            const query = new URLSearchParams();
            if (params.contact_id) query.set('contact_id', params.contact_id);
            if (params.project_id) query.set('project_id', params.project_id);
            if (params.assigned_to) query.set('assigned_to', params.assigned_to);
            if (params.status) query.set('status', params.status);
            if (params.search) query.set('search', params.search);
            if (params.sort) query.set('sort', params.sort);

            const url = query.toString() ? `api/todos.php?${query}` : 'api/todos.php';
            const response = await fetch(url);
            return response.json();
        },

        async getTodo(id) {
            const response = await fetch(`api/todos.php?id=${id}`);
            return response.json();
        },

        async createTodo(data) {
            const response = await fetch('api/todos.php', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify(data)
            });
            return response.json();
        },

        async updateTodo(id, data) {
            const response = await fetch(`api/todos.php?id=${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify(data)
            });
            return response.json();
        },

        async deleteTodo(id) {
            const response = await fetch(`api/todos.php?id=${id}`, {
                method: 'DELETE',
                headers: { 'X-CSRF-Token': getCsrfToken() }
            });
            return response.json();
        },

        async addTodoLink(todoId, url, title) {
            const response = await fetch('api/todos.php?action=add-link', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify({ todo_id: todoId, url, title })
            });
            return response.json();
        },

        async deleteTodoLink(linkId) {
            const response = await fetch('api/todos.php?action=delete-link', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
                body: JSON.stringify({ id: linkId })
            });
            return response.json();
        }
    };

    // ============================================
    // Map Functions
    // ============================================

    /**
     * Put the base map on the page.
     *
     * The tiles come from OpenStreetMap. The app used CARTO's basemaps before,
     * but CARTO now stamps "API KEY REQUIRED" across every tile served without
     * a key. OSM needs no key for light use like this, as long as it is
     * credited - which the attribution in the corner does.
     *
     * There is one layer for both themes: the colours are set by a CSS filter
     * on the tile pane (see .contacts-map in design.css), so switching theme
     * costs no tile reload at all.
     */
    function updateMapTheme() {
        if (!state.map) {
            return;
        }

        if (state.mapLabelLayer) {
            state.map.removeLayer(state.mapLabelLayer);
            state.mapLabelLayer = null;
        }

        if (!state.mapBaseLayer) {
            state.mapBaseLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
                maxZoom: 19,
                attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
            });
            state.mapBaseLayer.addTo(state.map);
        }
    }

    function initMap() {
        // Initialize the map centered on a world view
        // Explicitly enable all interaction options for mobile and desktop
        state.map = L.map(elements.mapContainer, {
            center: [30, 0],
            zoom: 2,
            zoomControl: true,
            // OpenStreetMap asks to be credited wherever its tiles are shown.
            attributionControl: true,
            scrollWheelZoom: true,
            doubleClickZoom: true,
            touchZoom: true,
            dragging: true,
            tap: true,
            boxZoom: true,
            keyboard: true
        });

        // Apply themed map tile layers
        updateMapTheme();

        // Add zoom control to bottom right for better mobile UX
        state.map.zoomControl.setPosition('bottomright');

        // Credit the map data, without Leaflet's own flag-and-link prefix.
        state.map.attributionControl.setPrefix(false);
        state.map.attributionControl.setPosition('bottomleft');

        // Initialize marker cluster group with smooth zoom animation
        state.markers = L.markerClusterGroup({
            chunkedLoading: true,
            spiderfyOnMaxZoom: true,
            showCoverageOnHover: false,
            zoomToBoundsOnClick: false, // We'll handle this manually for smooth animation
            maxClusterRadius: 50,
            animate: true,
            animateAddingMarkers: true
        });

        // Handle cluster click with smooth zoom animation
        state.markers.on('clusterclick', function(event) {
            const cluster = event.layer;
            const bounds = cluster.getBounds();

            // Smoothly zoom to the cluster's bounds with animation
            state.map.fitBounds(bounds, {
                padding: [40, 40],
                animate: true,
                duration: 0.5
            });
        });

        state.map.addLayer(state.markers);

        // Load initial markers
        loadMapMarkers();
    }

    async function loadMapMarkers() {
        try {
            const [result, companies] = await Promise.all([
                api.getMapContacts(),
                fetch('api/companies.php?action=map').then(r => r.json()).catch(() => ({ data: [] }))
            ]);

            if (result.success) {
                // The companies where they are; people only when they have no company.
                state.mapCompanies = (companies && companies.data) || [];
                state.mapContacts = result.data.filter(contact => !(contact.company || '').trim());
                updateMapMarkers();
            }
        } catch (error) {
            console.error('Error loading map contacts:', error);
        }
    }

    function updateMapMarkers() {
        // Clear existing markers
        state.markers.clearLayers();

        // Add markers for each contact with coordinates
        state.mapContacts.forEach(contact => {
            if (contact.latitude && contact.longitude) {
                const marker = L.marker([contact.latitude, contact.longitude], { icon: customIcon });

                // Create popup content
                const popupContent = createPopupContent(contact);
                marker.bindPopup(popupContent);

                // Store contact ID on marker
                marker.contactId = contact.id;

                state.markers.addLayer(marker);
            }
        });

        (state.mapCompanies || []).forEach(company => {
            const marker = L.marker([company.map_lat, company.map_lng], { icon: companyIcon });
            const where = company.map_from === 'address' ? (company.address || '') : 'Where one of its contacts is';
            marker.bindPopup(`<div class="map-popup">
                <h4>${escapeHtml(company.name)}</h4>
                ${where ? `<p class="popup-location">${escapeHtml(where)}</p>` : ''}
                <p class="popup-company">${company.contacts === 1 ? '1 contact' : company.contacts + ' contacts'}, ${company.projects === 1 ? '1 project' : company.projects + ' projects'}</p>
                <div class="popup-buttons"><button type="button" class="popup-btn popup-details-btn" data-open-company="${company.id}" data-company-name="${escapeHtml(company.name)}">Open</button></div>
            </div>`);
            state.markers.addLayer(marker);
        });

        // Fit map to markers if there are any. Measure first: fitting into a
        // stale (e.g. zero) size picks a nonsense zoom level.
        if (state.mapContacts.length > 0 || (state.mapCompanies || []).length > 0) {
            const bounds = state.markers.getBounds();
            if (bounds.isValid()) {
                state.map.invalidateSize();
                state.map.fitBounds(bounds, { padding: [50, 50], maxZoom: 13 });
            }
        }
    }

    function createPopupContent(contact) {
        let html = `<div class="map-popup">`;
        html += `<h4>${escapeHtml(contact.name)}</h4>`;

        if (contact.company) {
            html += `<p class="popup-company">${escapeHtml(contact.company)}</p>`;
        }

        if (contact.location) {
            html += `<p class="popup-location">${escapeHtml(contact.location)}</p>`;
        }

        if (contact.note) {
            html += `<p class="popup-note">${escapeHtml(contact.note)}</p>`;
        }

        // Buttons carry their target in data-* attributes and are handled by a
        // delegated listener (see bindCspSafeDelegates). Inline onclick= would be
        // blocked by the Content-Security-Policy.
        html += `<div class="popup-buttons">`;
        html += `<button type="button" class="popup-btn popup-details-btn" data-crm-action="open-overview" data-contact-id="${contact.id}">Details</button>`;
        html += `<button type="button" class="popup-btn popup-edit-btn" data-crm-action="edit-contact" data-contact-id="${contact.id}">Edit</button>`;
        html += `</div>`;
        html += `</div>`;

        return html;
    }

    // ============================================
    // List Functions
    // ============================================

    /**
     * The company list as it will look, with placeholders: the column heads
     * and a row per company, in the list's own markup. People and tags show
     * the same rows; they are lists of names too.
     */
    function contactsSkeleton() {
        const S = window.Skel;
        const t = S.text;
        const row = i => `
            <div class="company-group">
                <div class="company-header company-row">
                    <span class="company-chevron-space"></span>
                    <span class="company-mark">${''}</span>
                    <span class="company-main">
                        <span class="company-name">${t(S.width(i, 0.5))}</span>
                        <span class="company-meta"><span class="company-kind">${t('52px')}</span></span>
                    </span>
                    <span class="company-cell company-last">${t('70px')}</span>
                    <span class="company-cell company-pipeline">${i % 3 ? t('52px') : ''}</span>
                    <span class="company-cell company-revenue">${i % 2 ? t('52px') : ''}</span>
                    <span class="company-count">${t('18px')}</span>
                </div>
            </div>`;
        return `<div class="is-skeleton" aria-busy="true">${S.label('Loading companies and people')}
            <div aria-hidden="true">
                <div class="company-columns">
                    <span>${t('60px')}</span><span class="company-cell company-last">${t('70px')}</span>
                    <span class="company-cell company-pipeline">${t('50px')}</span>
                    <span class="company-cell company-revenue">${t('50px')}</span><span class="company-count-head"></span>
                </div>
                ${S.rows(8, row)}
            </div></div>`;
    }

    async function loadContacts() {
        // The first time only: later loads keep the list until the new one is in.
        if (elements.contactsList && !elements.contactsList.children.length && window.Skel) {
            elements.contactsList.classList.add('has-money');
            elements.contactsList.innerHTML = contactsSkeleton();
        }
        try {
            if (state.groupBy === 'tags') {
                // Load tag-grouped contacts
                const result = await api.getTaggedContacts();
                if (result.success) {
                    state.taggedData = result.data;
                    renderContactsListByTags();
                }
            } else {
                // Load company-grouped contacts
                const result = await api.getContacts(
                    state.searchQuery,
                    state.sortField,
                    state.sortOrder
                );

                if (result.success) {
                    state.contacts = result.data;
                    if (state.groupBy === 'people') renderContactsListFlat();
                    else {
                        renderContactsListByCompany();
                        loadCompanyMoney();
                    }
                }
            }
        } catch (error) {
            console.error('Error loading contacts:', error);
            elements.contactsList.innerHTML = '<div class="error-message">Error loading contacts</div>';
        }
    }

    // Load all contacts without rendering (for autocomplete in projects)
    async function loadAllContacts() {
        try {
            const result = await api.getContacts('', 'name', 'ASC');
            if (result.success) {
                state.contacts = result.data;
                populateTodoOwnerFilters();
            }
        } catch (error) {
            console.error('Error loading all contacts:', error);
        }
    }

    /** The pin in the contact sheet's head: on when the contact is pinned. */
    function setPinButton(pinned) {
        const btn = document.getElementById('pinContactBtn');
        if (!btn) return;
        btn.classList.toggle('is-on', pinned);
        btn.setAttribute('aria-pressed', String(pinned));
        btn.title = pinned ? 'Unpin' : 'Pin';
        btn.setAttribute('aria-label', btn.title);
    }

    async function togglePinFromSheet() {
        const id = state.viewingContactId;
        if (!id) return;
        try {
            const result = await api.togglePin(id);
            const pinned = result && result.data ? result.data.pinned == 1 : !(state.viewingContact && state.viewingContact.pinned == 1);
            if (state.viewingContact) state.viewingContact.pinned = pinned ? 1 : 0;
            setPinButton(pinned);
            if (state.currentView === 'list') loadContacts();
        } catch (error) {
            CRMDialog.alert('The contact could not be pinned: ' + error.message);
        }
    }

    /**
     * The pinned people as small cards above the list: initials, name,
     * company. A click opens the contact; the pin on the card unpins it.
     */
    function renderPinnedCards(contacts) {
        const box = document.getElementById('pinnedContacts');
        if (!box) return;
        const list = contacts || [];
        box.hidden = list.length === 0;
        const initials = name => String(name || '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w.charAt(0)).join('').toUpperCase();
        box.innerHTML = list.map(c => `
            <div class="pinned-card" data-id="${c.id}" role="button" tabindex="0" title="${escapeHtml(c.name)}">
                <span class="pinned-card-avatar" aria-hidden="true">${escapeHtml(initials(c.name))}</span>
                <span class="pinned-card-text">
                    <span class="pinned-card-name">${escapeHtml(c.name)}</span>
                    <span class="pinned-card-sub">${escapeHtml((c.company || c.location || '').trim())}</span>
                </span>
                <button type="button" class="pin-btn pin-btn--active pinned-card-pin" data-id="${c.id}" title="Unpin" aria-label="Unpin ${escapeHtml(c.name)}">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3.5h6"/><path d="M10 3.5v6l-3 3.5h10l-3-3.5v-6"/><path d="M12 13v7.5"/></svg>
                </button>
            </div>`).join('');
        box.querySelectorAll('.pinned-card').forEach(card => {
            const open = () => openOverviewModal(parseInt(card.dataset.id, 10));
            card.addEventListener('click', e => { if (!e.target.closest('.pin-btn')) open(); });
            card.addEventListener('keydown', e => {
                if (e.target === card && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(); }
            });
        });
        box.querySelectorAll('.pin-btn').forEach(btn => {
            btn.addEventListener('click', async e => {
                e.stopPropagation();
                await api.togglePin(parseInt(btn.dataset.id, 10));
                loadContacts();
            });
        });
    }

    /** People: everyone in one list, the pinned ones first. */
    function renderContactsListFlat() {
        if (state.contacts.length === 0) {
            renderPinnedCards([]);
            elements.contactsList.innerHTML = `
                <div class="empty-state">
                    <h3>No contacts found</h3>
                    <p>${state.searchQuery ? 'Try a different search' : 'Add your first contact'}</p>
                </div>`;
            return;
        }
        const pinned = state.contacts.filter(c => c.pinned == 1);
        const rest = state.contacts.filter(c => !c.pinned || c.pinned == 0);
        renderPinnedCards(pinned);
        let html = '';
        html += `<div class="company-group people-group">${rest.map(c => createContactCard(c, false)).join('')}</div>`;
        elements.contactsList.innerHTML = html;
        addContactListEventHandlers();
        triggerContactDeckAnimation();
    }

    /**
     * What our invoices say per company, for admins (financials.js): read
     * once a visit, then the rows show revenue and what is overdue.
     */
    let companyMoneyLoading = false;
    async function loadCompanyMoney() {
        if (state.companyMoney || companyMoneyLoading || !window.CompanyInvoices || !window.CompanyInvoices.all) return;
        companyMoneyLoading = true;
        try {
            const map = await window.CompanyInvoices.all();
            if (map) {
                state.companyMoney = map;
                if (state.currentView === 'list' && state.contactsView === 'companies') renderContactsListByCompany();
            }
        } catch (e) {
            // The rows stand without it.
        } finally {
            companyMoneyLoading = false;
        }
    }

    const QUIET_DAYS = 90;
    const DAY_MS = 86400000;

    /** Who a company is to us: 'customer' (invoiced or won), 'prospect' (open projects) or 'other'. */
    function companyKind(c, money) {
        if ((money && money.count) || c.won > 0) return 'customer';
        return c.open > 0 ? 'prospect' : 'other';
    }

    /** Days since the last note about a company, or null without one. */
    function daysSince(iso) {
        const d = iso ? window.CRMFormat.toDate(iso) : null;
        return d ? Math.floor((Date.now() - d.getTime()) / DAY_MS) : null;
    }

    function renderContactsListByCompany() {
        const pinnedContacts = state.contacts.filter(c => c.pinned == 1);
        const unpinnedContacts = state.contacts.filter(c => !c.pinned || c.pinned == 0);
        renderPinnedCards(pinnedContacts);
        const companies = window.CRMCompany ? window.CRMCompany.cached() : [];
        const byKey = new Map(companies.map(c => [c.name.toLowerCase(), c]));
        const money = state.companyMoney;
        const query = (state.searchQuery || '').trim().toLowerCase();

        // Every company: its people from the list (the search applied), and
        // the companies the search finds by name even without people in it.
        const people = new Map();
        const noCompany = [];
        unpinnedContacts.forEach(contact => {
            const key = (contact.company || '').trim().toLowerCase();
            if (!key) { noCompany.push(contact); return; }
            if (!people.has(key)) people.set(key, []);
            people.get(key).push(contact);
        });
        const rows = [];
        const seen = new Set();
        companies.forEach(c => {
            const key = c.name.toLowerCase();
            const mine = people.get(key) || [];
            seen.add(key);
            if (query && !mine.length && !key.includes(query)) return;
            rows.push({ company: c, name: c.name, contacts: mine });
        });
        // Contacts whose company text has no record (should not happen; kept visible).
        people.forEach((mine, key) => {
            if (!seen.has(key)) rows.push({ company: { id: '', name: mine[0].company, contacts: mine.length, won: 0, open: 0, pipeline: 0, products: [] }, name: mine[0].company, contacts: mine });
        });

        // Who to show and in which order.
        const kind = state.companyKind;
        const filtered = rows.filter(r => {
            const m = money && money.get(Number(r.company.id));
            const k = companyKind(r.company, m);
            if (state.companyProduct && !(r.company.products || []).includes(state.companyProduct)) return false;
            if (kind === 'customers') return k === 'customer';
            if (kind === 'prospects') return k === 'prospect';
            if (kind === 'others') return k === 'other';
            if (kind === 'quiet') {
                const days = daysSince(r.company.last_note);
                return k === 'customer' && (days === null || days >= QUIET_DAYS);
            }
            return true;
        });
        const revenue = r => { const m = money && money.get(Number(r.company.id)); return m ? m.net : 0; };
        const sorters = {
            name: (a, b) => a.name.localeCompare(b.name, 'de', { sensitivity: 'base' }),
            revenue: (a, b) => revenue(b) - revenue(a) || a.name.localeCompare(b.name, 'de'),
            pipeline: (a, b) => (b.company.pipeline || 0) - (a.company.pipeline || 0) || a.name.localeCompare(b.name, 'de'),
            // The longest silence first: who to call.
            last: (a, b) => String(a.company.last_note || '').localeCompare(String(b.company.last_note || '')) || a.name.localeCompare(b.name, 'de')
        };
        filtered.sort(sorters[state.companySort] || sorters.name);
        const showNoCompany = noCompany.length && kind === 'all' && !state.companyProduct;

        if (!filtered.length && !showNoCompany) {
            elements.contactsList.innerHTML = `
                <div class="empty-state">
                    <h3>${query ? 'Nothing found' : 'No companies here'}</h3>
                    <p>${query ? 'Try a different search' : 'Try another filter'}</p>
                </div>`;
            return;
        }

        const ICON_CHEVRON = '<svg class="company-chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
        const ICON_PERSON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-3.9 3.1-7 7-7s7 3.1 7 7"/></svg>';
        const ICON_PEOPLE = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8.5" r="3"/><path d="M3.5 19c0-3.2 2.5-5.5 5.5-5.5s5.5 2.3 5.5 5.5"/><path d="M15.5 6a3 3 0 0 1 0 5.6M17.5 13.8c1.8.7 3 2.6 3 5.2"/></svg>';
        const euroShort = n => window.CRMFormat.amount(n, { cents: 'never' });
        const initials = name => String(name || '').split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w)).slice(0, 2).map(w => w.charAt(0)).join('').toUpperCase();

        const lastText = c => {
            const days = daysSince(c.last_note);
            if (days === null) return { text: 'No note', quiet: false };
            const text = days < 1 ? 'Today' : days < 2 ? 'Yesterday' : days < 31 ? `${days} days ago`
                : days < 365 ? `${Math.round(days / 30)} months ago` : `${Math.round(days / 365)} years ago`;
            return { text, quiet: days >= QUIET_DAYS };
        };

        let html = '';
        filtered.forEach(r => {
            const c = r.company;
            const key = r.name.toLowerCase();
            const count = r.contacts.length;
            const open = count > 0 && (query ? true : openCompanyGroups().has(key));
            const m = money && money.get(Number(c.id));
            const k = companyKind(c, m);
            const last = lastText(c);
            const quiet = k === 'customer' && (last.quiet || !c.last_note);
            const dots = (c.products || []).map(p => `<span class="company-product-dot" data-product="${escapeHtml(p)}" title="${escapeHtml(p)}"></span>`).join('');
            // A company Claude proposed: tinted and marked, as a proposed contact is.
            const isProposed = c.review_status === 'pending';
            html += `<div class="company-group${open ? ' is-open' : ''}">
                <div class="company-header company-row${count ? ' is-foldable' : ''}${isProposed ? ' is-proposed' : ''}" data-company-fold="${escapeHtml(key)}"
                    ${count ? `role="button" tabindex="0" aria-expanded="${open}"` : ''}>
                    ${count ? ICON_CHEVRON : '<span class="company-chevron-space"></span>'}
                    <span class="company-mark is-${k}" aria-hidden="true">${escapeHtml(initials(r.name))}</span>
                    <span class="company-main">
                        <button type="button" class="company-name" data-open-company="${escapeHtml(c.id)}" data-company-name="${escapeHtml(r.name)}" title="Open ${escapeHtml(r.name)}">${escapeHtml(r.name)}</button>${isProposed ? ' ' + reviewBadge(c) : ''}
                        <span class="company-meta">
                            <span class="company-kind is-${k}">${k === 'customer' ? 'Customer' : k === 'prospect' ? 'Prospect' : 'No project'}</span>
                            ${dots ? `<span class="company-products">${dots}</span>` : ''}
                        </span>
                    </span>
                    <span class="company-cell company-last${quiet ? ' is-quiet' : ''}" title="${quiet ? 'A customer without a note for ' + QUIET_DAYS + ' days or more' : 'Last note'}">${escapeHtml(last.text)}</span>
                    <span class="company-cell company-pipeline" title="Open projects, budget × chance">${c.pipeline ? escapeHtml(euroShort(c.pipeline)) : ''}</span>
                    ${money ? `<span class="company-cell company-revenue" title="Invoiced, net">${m && m.net ? escapeHtml(euroShort(m.net)) : ''}${m && m.overdue > 0.005 ? `<span class="company-overdue" title="${escapeHtml(euroShort(m.overdue))} overdue"></span>` : ''}</span>` : ''}
                    <span class="company-count" title="${count === 1 ? '1 contact' : count + ' contacts'}">${ICON_PEOPLE}${count}</span>
                </div>`;
            if (open) html += r.contacts.map(contact => createContactCard(contact, true)).join('');
            html += `</div>`;
        });

        if (showNoCompany) {
            const open = query ? true : openCompanyGroups().has('__none');
            html += `<div class="company-group company-group--ungrouped${open ? ' is-open' : ''}">
                <div class="company-header company-header--muted is-foldable" data-company-fold="__none" role="button" tabindex="0" aria-expanded="${open}">
                    ${ICON_CHEVRON}${ICON_PERSON}
                    <span class="company-name">No company</span>
                    <span class="company-count">${ICON_PEOPLE}${noCompany.length}</span>
                </div>
                ${open ? noCompany.map(contact => createContactCard(contact, false)).join('') : ''}
            </div>`;
        }

        // Column heads above the companies, so the figures read without labels in every row.
        const head = filtered.length ? `
            <div class="company-columns" aria-hidden="true">
                <span>Company</span><span class="company-cell company-last">Last note</span>
                <span class="company-cell company-pipeline" title="Open projects, budget × chance">Forecast</span>
                ${money ? '<span class="company-cell company-revenue">Revenue</span>' : ''}<span class="company-count-head"></span>
            </div>` : '';

        elements.contactsList.innerHTML = head + html;
        elements.contactsList.classList.toggle('has-money', !!money);
        addContactListEventHandlers();
        triggerContactDeckAnimation();
    }

    /**
     * Sort an array of contacts client-side using state.sortField / state.sortOrder
     */
    function sortContacts(contacts) {
        const field = state.sortField;
        const desc = state.sortOrder === 'DESC';

        return contacts.slice().sort((a, b) => {
            const valA = (a[field] || '').toString().toLowerCase();
            const valB = (b[field] || '').toString().toLowerCase();
            let cmp = valA.localeCompare(valB);
            return desc ? -cmp : cmp;
        });
    }

    function contactMatchesSearch(contact, query) {
        if (!query) return true;
        const q = query.toLowerCase();
        return (contact.name || '').toLowerCase().includes(q)
            || (contact.company || '').toLowerCase().includes(q)
            || (contact.location || '').toLowerCase().includes(q)
            || (contact.email || '').toLowerCase().includes(q)
            || (contact.phone || '').toLowerCase().includes(q);
    }

    function renderContactsListByTags() {
        const data = state.taggedData;
        if (!data) return;

        const query = state.searchQuery;

        // Filter contacts within each tag group by search query
        // If the tag name itself matches, show all its contacts
        const q = query ? query.toLowerCase() : '';
        const filteredTags = data.tags.map(tag => {
            const tagNameMatches = q && tag.name.toLowerCase().includes(q);
            return {
                ...tag,
                contacts: tagNameMatches ? tag.contacts : tag.contacts.filter(c => contactMatchesSearch(c, query))
            };
        });
        const filteredUntagged = data.untagged.filter(c => contactMatchesSearch(c, query));

        const totalContacts = filteredTags.reduce((sum, t) => sum + t.contacts.length, 0) + filteredUntagged.length;

        if (totalContacts === 0) {
            renderPinnedCards([]);
            elements.contactsList.innerHTML = `
                <div class="empty-state">
                    <svg viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-3.9 3.1-7 7-7s7 3.1 7 7"/></svg>
                    <h3>No contacts found</h3>
                    <p>${query ? 'Try a different search' : 'Add your first contact'}</p>
                </div>
            `;
            return;
        }

        // Collect all pinned contacts (deduplicated by id)
        const pinnedIds = new Set();
        const pinnedContacts = [];
        [...filteredTags.flatMap(t => t.contacts), ...filteredUntagged].forEach(c => {
            if (c.pinned == 1 && !pinnedIds.has(c.id)) {
                pinnedIds.add(c.id);
                pinnedContacts.push(c);
            }
        });

        let html = '';
        renderPinnedCards(pinnedContacts);

        // Render tagged groups, excluding pinned contacts
        filteredTags.forEach(tag => {
            const unpinned = tag.contacts.filter(c => !pinnedIds.has(c.id));
            if (unpinned.length > 0) {
                const sorted = sortContacts(unpinned);
                html += `<div class="tag-group">`;
                html += `<div class="tag-header" style="border-left-color: ${tag.color}">
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="${tag.color}">
                        <path d="M21.41 11.58l-9-9C12.05 2.22 11.55 2 11 2H4c-1.1 0-2 .9-2 2v7c0 .55.22 1.05.59 1.42l9 9c.36.36.86.58 1.41.58.55 0 1.05-.22 1.41-.59l7-7c.37-.36.59-.86.59-1.41 0-.55-.23-1.06-.59-1.42zM5.5 7C4.67 7 4 6.33 4 5.5S4.67 4 5.5 4 7 4.67 7 5.5 6.33 7 5.5 7z"/>
                    </svg>
                    <span>${escapeHtml(tag.name)}</span>
                    <span class="tag-count">${unpinned.length}</span>
                    <span class="tag-actions">
                        <button class="tag-action-btn tag-edit-btn" data-tag-id="${tag.id}" data-tag-name="${escapeHtml(tag.name)}" data-tag-color="${tag.color}" title="Tag bearbeiten">
                            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 5.5l4 4"/><path d="M4 20l1-4.5L16 4.5a1.4 1.4 0 0 1 2 0l1.5 1.5a1.4 1.4 0 0 1 0 2L8.5 19z"/></svg>
                        </button>
                        <button class="tag-action-btn tag-delete-btn" data-tag-id="${tag.id}" data-tag-name="${escapeHtml(tag.name)}" title="Tag l&ouml;schen">
                            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 7h15"/><path d="M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2"/><path d="M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12"/></svg>
                        </button>
                    </span>
                </div>`;
                html += sorted.map(contact => createContactCard(contact, true)).join('');
                html += `</div>`;
            }
        });

        // Render untagged contacts (excluding pinned)
        const unpinnedUntagged = filteredUntagged.filter(c => !pinnedIds.has(c.id));
        if (unpinnedUntagged.length > 0) {
            html += `<div class="tag-group untagged-group">`;
            html += `<div class="tag-header tag-header-untagged">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3a1.5 1.5 0 0 1 0 2.1l-6.6 6.6a1.5 1.5 0 0 1-2.1 0z"/><circle cx="8" cy="8" r="1.3"/></svg>
                <span>Ohne Tag</span>
                <span class="tag-count">${unpinnedUntagged.length}</span>
            </div>`;
            html += sortContacts(unpinnedUntagged).map(contact => createContactCard(contact, true)).join('');
            html += `</div>`;
        }

        elements.contactsList.innerHTML = html;
        addContactListEventHandlers();
        triggerContactDeckAnimation();
    }

    function triggerContactDeckAnimation() {
        if (!elements.contactsList) {
            return;
        }

        const cards = elements.contactsList.querySelectorAll('.contact-card');
        if (!cards || cards.length === 0) {
            return;
        }

        cards.forEach((card, index) => {
            card.style.setProperty('--deck-order', Math.min(index, 24));
            card.classList.remove('contact-card--deck-enter');
        });

        // Reflow ensures animation restarts during fast search/filter updates.
        void elements.contactsList.offsetWidth;

        requestAnimationFrame(() => {
            cards.forEach((card) => {
                card.classList.add('contact-card--deck-enter');
            });
        });
    }
    function addContactListEventHandlers() {
        // Add click handlers to contact cards - open overview modal
        elements.contactsList.querySelectorAll('.contact-card').forEach(card => {
            card.addEventListener('click', () => {
                const id = parseInt(card.dataset.id, 10);
                openOverviewModal(id);
            });
        });

        // A company's row folds its people in and out; its name opens the
        // company (companies.js handles [data-open-company]).
        elements.contactsList.querySelectorAll('.company-header.is-foldable').forEach(header => {
            const toggle = () => {
                const key = header.dataset.companyFold;
                const set = openCompanyGroups();
                if (set.has(key)) set.delete(key); else set.add(key);
                saveOpenCompanyGroups(set);
                renderContactsListByCompany();
                const again = elements.contactsList.querySelector(`[data-company-fold="${CSS.escape(key)}"]`);
                if (again) again.focus();
            };
            header.addEventListener('click', (e) => {
                if (e.target.closest('[data-open-company]')) return;
                e.stopPropagation();
                toggle();
            });
            header.addEventListener('keydown', (e) => {
                if (e.target !== header || (e.key !== 'Enter' && e.key !== ' ')) return;
                e.preventDefault();
                toggle();
            });
        });

        // Pin buttons
        elements.contactsList.querySelectorAll('.pin-btn').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const id = parseInt(btn.dataset.id, 10);
                await api.togglePin(id);
                loadContacts();
            });
        });

        // Tag edit buttons
        elements.contactsList.querySelectorAll('.tag-edit-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const tagId = parseInt(btn.dataset.tagId, 10);
                const tagName = btn.dataset.tagName;
                const tagColor = btn.dataset.tagColor;
                openTagEditInline(btn.closest('.tag-header'), tagId, tagName, tagColor);
            });
        });

        // Tag delete buttons
        elements.contactsList.querySelectorAll('.tag-delete-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const tagId = parseInt(btn.dataset.tagId, 10);
                const tagName = btn.dataset.tagName;
                confirmDeleteTag(tagId, tagName);
            });
        });
    }

    // Which companies' people are unfolded in the contacts list, kept in
    // this browser: lower-case names, '__none' for the contacts without one.
    const OPEN_COMPANIES_KEY = 'crm.contacts.openCompanies';
    let openCompaniesCache = null;
    function openCompanyGroups() {
        if (!openCompaniesCache) {
            try {
                openCompaniesCache = new Set(JSON.parse(localStorage.getItem(OPEN_COMPANIES_KEY) || '[]'));
            } catch (e) {
                openCompaniesCache = new Set();
            }
        }
        return openCompaniesCache;
    }
    function saveOpenCompanyGroups(set) {
        openCompaniesCache = set;
        try { localStorage.setItem(OPEN_COMPANIES_KEY, JSON.stringify(Array.from(set))); } catch (e) { /* this visit only */ }
    }

    function createContactCard(contact, inGroup = false) {
        const company = (contact.company || '').trim();
        const location = (contact.location || '').trim();
        const fallbackText = inGroup ? 'No location set' : 'No company set';
        const subtitleText = (!inGroup && company) ? company : (location || fallbackText);

        // The "Email / Phone / Web" pills that used to sit here said only that a
        // field was filled in, not what was in it. The row shows who and where;
        // the contact details themselves are one click away.
        const isPinned = contact.pinned == 1;
        const isProposed = contact.review_status === 'pending';

        return `
            <div class="contact-card${inGroup ? ' in-group' : ''}${isPinned ? ' contact-card--pinned' : ''}${isProposed ? ' is-proposed' : ''}" data-id="${contact.id}">
                <div class="contact-card-main">
                    <div class="contact-card-content">
                        <h3 class="contact-card-name">${escapeHtml(contact.name)} ${reviewBadge(contact)}</h3>
                        <p class="contact-card-subtitle">${escapeHtml(subtitleText)}</p>
                    </div>
                </div>
                ${assigneeChip(contact)}
                <button class="pin-btn${isPinned ? ' pin-btn--active' : ''}" data-id="${contact.id}" title="${isPinned ? 'Unpin contact' : 'Pin contact'}">
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3.5h6"/><path d="M10 3.5v6l-3 3.5h10l-3-3.5v-6"/><path d="M12 13v7.5"/></svg>
                </button>
            </div>
        `;
    }

    // ============================================
    // View Toggle Functions
    // ============================================

    // Every tab that can be opened. Used to vet what comes back out of
    // storage, so a stale or hand-edited value cannot leave the app with no
    // panel showing at all.
    const VIEWS = ['workload', 'projects', 'todos', 'compose', 'list', 'calendar', 'log', 'bookkeeping', 'financials', 'insights', 'review', 'users'];
    const HOME_VIEW = 'workload';
    const VIEW_STORAGE_KEY = 'crm.currentView';

    /**
     * The tab to open on load: the one last used on this device, else home.
     */
    function readStoredView() {
        let stored = null;
        try {
            stored = localStorage.getItem(VIEW_STORAGE_KEY);
        } catch (e) {
            // Private mode or blocked storage: just open the home tab.
        }

        // The map used to be a tab of its own; it is now a mode of Contacts.
        if (stored === 'map') return 'list';

        // Bookkeeping, Financials, Users and the Log are only on the page for
        // admins, the Calendar for people with the calendar right, Quick add
        // only while it is switched on.
        if ((stored === 'financials' || stored === 'insights' || stored === 'bookkeeping' || stored === 'users' || stored === 'log' || stored === 'calendar' || stored === 'compose') && !document.getElementById(stored + 'View')) return HOME_VIEW;

        return VIEWS.includes(stored) ? stored : HOME_VIEW;
    }

    function storeView(view) {
        try {
            localStorage.setItem(VIEW_STORAGE_KEY, view);
        } catch (e) {
            // Not remembering the tab is not worth failing over.
        }
    }

    function switchView(view) {
        // Anything still asking for the old map tab gets Contacts in map mode.
        if (view === 'map') {
            switchView('list');
            setContactsMode('map');
            return;
        }

        state.currentView = view;
        storeView(view);
        closeSidebarDrawer();

        // Update toggle buttons
        elements.toggleBtns.forEach(btn => {
            btn.classList.toggle('active', btn.dataset.view === view);
        });

        // On Home, the sidebar lights the teammate whose work is shown
        // instead of Home itself (workload.js).
        if (window.CRMWorkload && window.CRMWorkload.syncNav) {
            window.CRMWorkload.syncNav(view);
        }

        // Update view panels
        if (elements.workloadView) {
            elements.workloadView.classList.toggle('active', view === 'workload');
        }
        elements.listView.classList.toggle('active', view === 'list');
        if (elements.calendarView) {
            elements.calendarView.classList.toggle('active', view === 'calendar');
        }
        if (elements.logView) {
            elements.logView.classList.toggle('active', view === 'log');
        }
        elements.todoView.classList.toggle('active', view === 'todos');
        elements.projectsView.classList.toggle('active', view === 'projects');
        if (elements.bookkeepingView) {
            elements.bookkeepingView.classList.toggle('active', view === 'bookkeeping');
        }
        if (elements.financialsView) {
            // "Financials (new)" is the same page in its new layout, side by
            // side with the current one until it replaces it.
            elements.financialsView.classList.toggle('active', view === 'financials');
        }
        if (elements.insightsView) {
            elements.insightsView.classList.toggle('active', view === 'insights');
        }
        if (elements.reviewView) {
            elements.reviewView.classList.toggle('active', view === 'review');
        }
        if (elements.composeView) {
            elements.composeView.classList.toggle('active', view === 'compose');
        }
        if (elements.usersView) {
            elements.usersView.classList.toggle('active', view === 'users');
        }

        // Refresh data for the active view
        if (view === 'workload') {
            if (window.CRMWorkload) {
                // Opening Home always starts at the signed-in person.
                window.CRMWorkload.open();
            }
        } else if (view === 'log') {
            loadCalendarNotes();
        } else if (view === 'calendar') {
            // The team calendar (assets/js/team-calendar.js).
            if (window.CRMCalendar) {
                window.CRMCalendar.open();
            }
        } else if (view === 'todos') {
            loadTodos();
        } else if (view === 'projects') {
            loadProjects();
            // Also load contacts for autocomplete in project assignment
            if (!state.contacts || state.contacts.length === 0) {
                loadAllContacts();
            }
        } else if (view === 'bookkeeping') {
            if (window.Bookkeeping) {
                window.Bookkeeping.load();
            }
        } else if (view === 'financials') {
            if (window.Financials) {
                window.Financials.load();
            }
        } else if (view === 'insights') {
            if (window.Insights) {
                window.Insights.load();
            }
        } else if (view === 'review') {
            if (window.CRMReview) {
                window.CRMReview.load();
            }
        } else if (view === 'compose') {
            if (window.CRMCompose) {
                window.CRMCompose.open();
            }
        } else if (view === 'users') {
            if (window.CRMUsers) {
                window.CRMUsers.open();
            }
        } else {
            // Contacts opens as the list last chosen; the map is one tap away.
            setContactsMode('list');
        }
    }

    /**
     * Contacts can be looked at as a list or on the map.
     *
     * The map is a way of seeing the same people, not a separate place, so it
     * lives inside the Contacts view with a switch to go back - rather than as
     * a tab of its own that you have to remember is there.
     */
    function setContactsMode(mode) {
        // 'list' is the list the person last chose, companies or people.
        if (mode === 'list') mode = state.contactsView === 'people' ? 'people' : 'companies';
        if (mode !== 'map' && mode !== 'people') mode = 'companies';
        const isMap = mode === 'map';
        state.contactsMode = isMap ? 'map' : 'list';
        if (!isMap) {
            state.contactsView = mode;
            state.groupBy = mode === 'companies' ? 'company' : state.peopleGroup;
        } else {
            state.contactsView = 'map';
        }
        try { localStorage.setItem('crm.contacts.view', state.contactsView === 'map' ? (state.lastListView || 'companies') : state.contactsView); } catch (e) { /* this visit only */ }
        if (!isMap) state.lastListView = mode;
        if (elements.listView) {
            elements.listView.classList.toggle('is-companies', mode === 'companies');
            elements.listView.classList.toggle('is-people', mode === 'people');
        }
        if (elements.addContactBtn) {
            const label = mode === 'companies' ? 'New company' : 'New contact';
            elements.addContactBtn.title = label;
            elements.addContactBtn.setAttribute('aria-label', label);
        }

        if (elements.listView) {
            elements.listView.classList.toggle('is-map', isMap);
        }
        if (elements.mapView) {
            elements.mapView.hidden = !isMap;
        }
        if (elements.contactsList) {
            elements.contactsList.hidden = isMap;
        }

        document.querySelectorAll('[data-contacts-mode]').forEach(btn => {
            const active = btn.getAttribute('data-contacts-mode') === mode;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
        });

        if (isMap) {
            // Leaflet caches its container size, and it was measured while
            // hidden - as zero. Re-measure now, synchronously: the markers can
            // arrive before any timer fires, and fitting them into a zero-sized
            // map zooms all the way in.
            if (state.map) state.map.invalidateSize();
            loadMapMarkers();
        } else {
            loadContacts();
        }
    }

    // ------------------------------------------------------------
    // Phone drawer
    // ------------------------------------------------------------

    function openSidebarDrawer() {
        const sidebar = document.getElementById('sidebar');
        const scrim = document.getElementById('sidebarScrim');
        const more = document.getElementById('tabbarMoreBtn');
        if (!sidebar) return;

        sidebar.classList.add('is-open');
        if (scrim) scrim.hidden = false;
        if (more) more.setAttribute('aria-expanded', 'true');
        document.body.classList.add('drawer-open');
    }

    function closeSidebarDrawer() {
        const sidebar = document.getElementById('sidebar');
        const scrim = document.getElementById('sidebarScrim');
        const more = document.getElementById('tabbarMoreBtn');
        if (!sidebar || !sidebar.classList.contains('is-open')) return;

        sidebar.classList.remove('is-open');
        if (scrim) scrim.hidden = true;
        if (more) more.setAttribute('aria-expanded', 'false');
        document.body.classList.remove('drawer-open');
    }

    // ------------------------------------------------------------
    // Desktop: collapse the sidebar into the icon rail
    // ------------------------------------------------------------

    const SIDEBAR_COLLAPSED_KEY = 'crm-sidebar-collapsed';

    function setSidebarCollapsed(collapsed, persist = true) {
        document.documentElement.classList.toggle('sidebar-collapsed', collapsed);

        const btn = document.getElementById('sidebarCollapseBtn');
        if (btn) {
            const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
            btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
            btn.setAttribute('aria-label', label);
            btn.setAttribute('title', label);
        }

        if (persist) {
            try {
                localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0');
            } catch (e) {
                // Ignore storage errors; the choice still holds for this page
            }
        }

        // The content column changed width without the window resizing; the
        // map and the charts only re-measure on a resize.
        window.dispatchEvent(new Event('resize'));
    }

    function bindShell() {
        const collapseBtn = document.getElementById('sidebarCollapseBtn');
        if (collapseBtn) {
            // The inline script in index.php already set the class; sync the button to it.
            setSidebarCollapsed(document.documentElement.classList.contains('sidebar-collapsed'), false);
            collapseBtn.addEventListener('click', () => {
                setSidebarCollapsed(!document.documentElement.classList.contains('sidebar-collapsed'));
            });
        }

        const more = document.getElementById('tabbarMoreBtn');
        if (more) {
            more.addEventListener('click', () => {
                const sidebar = document.getElementById('sidebar');
                if (sidebar && sidebar.classList.contains('is-open')) {
                    closeSidebarDrawer();
                } else {
                    openSidebarDrawer();
                }
            });
        }

        const scrim = document.getElementById('sidebarScrim');
        if (scrim) scrim.addEventListener('click', closeSidebarDrawer);

        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') closeSidebarDrawer();
        });

        document.querySelectorAll('[data-contacts-mode]').forEach(btn => {
            btn.addEventListener('click', () => setContactsMode(btn.getAttribute('data-contacts-mode')));
        });
    }

    /**
     * Open the Bookkeeping tab on one row.
     *
     * The home page lists bookkeeping rows somebody has been handed, and those
     * rows live in a table of their own - so following one means switching tab
     * first and then letting that view find the row.
     */
    function openBookkeepingRow(rowId) {
        // Admins only: for anyone else the tab is not on the page.
        if (!elements.bookkeepingView) return;
        switchView('bookkeeping');

        if (window.Bookkeeping && window.Bookkeeping.focusRow) {
            window.Bookkeeping.focusRow(rowId);
        }
    }

    // ============================================
    // To-Do Functions
    // ============================================

    async function loadAllProjectsForAssignment() {
        try {
            const result = await api.getProjects('', 'name', 'ASC');
            if (result.success) {
                state.allProjects = result.data || [];
                populateTodoOwnerFilters();
            }
        } catch (error) {
            console.error('Error loading projects for to-do assignment:', error);
        }
    }

    /**
     * The To-dos list as it will look, with placeholders: group headings and
     * their one-line to-dos, in the page's own markup.
     */
    function todosSkeleton() {
        const S = window.Skel;
        const t = S.text;
        const item = i => `
            <div class="todo-item ptodo">
                <div class="ptodo-row">
                    <span class="todo-check"><span class="todo-check-indicator"></span></span>
                    <span class="ptodo-title">${t(S.width(i, 0.75))}</span>
                    <span class="ptodo-meta">${t('44px')}${S.round('22px')}</span>
                </div>
            </div>`;
        const group = (n, offset) => `
            <div class="todo-group">
                <div class="todo-group-header">
                    <div class="todo-group-title-wrap">
                        <span class="todo-group-kind">${S.block('14px', '14px')}</span>
                        <span class="todo-group-title">${t(S.width(offset, 0.4))}</span>
                    </div>
                    <span class="todo-group-count">${t('10px')}</span>
                </div>
                <div class="todo-group-items">${S.rows(n, i => item(i + offset))}</div>
            </div>`;
        return `<div class="is-skeleton" aria-busy="true">${S.label('Loading to-dos')}
            <div aria-hidden="true">${group(2, 0)}${group(4, 2)}${group(3, 6)}</div></div>`;
    }

    async function loadTodos() {
        if (!elements.todosList) {
            return;
        }

        // The first time only: later loads keep the list until the new one is in.
        if (!elements.todosList.children.length && window.Skel) {
            elements.todosList.innerHTML = todosSkeleton();
        }

        try {
            if (!state.todoFilterOptionsInitialized) {
                await ensureTodoAssignmentData(true);
                state.todoFilterOptionsInitialized = true;
            } else {
                await ensureTodoAssignmentData();
            }
            // The assigned-to filter lists the team, which loads separately.
            if (window.CRMPeople && !window.CRMPeople.ready()) {
                await window.CRMPeople.reload();
            }
            populateTodoOwnerFilters();

            const result = await api.getTodos({
                status: state.todoStatusFilter,
                search: state.todoSearchQuery,
                contact_id: state.todoContactFilterId || '',
                project_id: state.todoProjectFilterId || '',
                assigned_to: todoAssignedFilterKey(),
                sort: state.todoSortBy || 'default'
            });

            if (result.success) {
                state.todos = result.data || [];
                renderGroupedTodosList(elements.todosList, state.todos);
            } else {
                elements.todosList.innerHTML = '<div class="empty-state">Error loading to-dos</div>';
            }
        } catch (error) {
            console.error('Error loading to-dos:', error);
            elements.todosList.innerHTML = '<div class="empty-state">Error loading to-dos</div>';
        }
    }

    async function loadContactTodos(contactId) {
        if (!elements.contactTodosList) {
            return;
        }

        try {
            const result = await api.getTodos({ contact_id: contactId, status: 'all' });
            const todos = result.success ? (result.data || []) : [];
            // One line each, as in the project sheet; a click opens the to-do.
            // Open ones first, the completed ones after them, struck through.
            const open = todos.filter(todo => Number(todo.is_completed) !== 1);
            const done = todos.filter(todo => Number(todo.is_completed) === 1);
            const shown = open.concat(done);
            elements.contactTodosList.innerHTML = shown.length
                ? `<div class="ptodo-card">${shown.map(todo => createProjectTodoMarkup(todo, { opensSheet: true })).join('')}</div>`
                : '';
        } catch (error) {
            console.error('Error loading contact to-dos:', error);
        }
    }

    async function loadProjectTodos(projectId) {
        if (!elements.projectTodosList) {
            return;
        }

        try {
            const result = await api.getTodos({ project_id: projectId, status: 'all' });
            renderProjectTodos(result.success ? (result.data || []) : []);
        } catch (error) {
            console.error('Error loading project to-dos:', error);
        }
    }

    /**
     * The assigned_to value for the API. "Me" is kept as 'me' in the state and
     * resolved here, so it keeps meaning whoever is signed in.
     */
    function todoAssignedFilterKey() {
        const value = state.todoAssignedFilter;
        if (value !== 'me') return value || '';
        const meKey = window.CRMPeople ? window.CRMPeople.meKey() : null;
        return meKey || '';
    }

    function populateTodoOwnerFilters() {
        // Same shape as the person picker on Home: Me first, then everyone
        // else, then the work nobody has picked up.
        if (elements.todoAssignedFilter) {
            const people = window.CRMPeople ? window.CRMPeople.list() : [];
            const meKey = window.CRMPeople ? window.CRMPeople.meKey() : null;

            let assignedOptions = '<option value="">Assigned to anyone</option>';
            // The owner login cannot be assigned work, so "me" would always be empty for it.
            if (meKey && meKey !== 'owner') assignedOptions += '<option value="me">Assigned to me</option>';
            people.forEach(person => {
                const key = person.id === null ? 'owner' : String(person.id);
                if (key === meKey) return;
                assignedOptions += `<option value="${escapeHtml(key)}">${escapeHtml(person.name)}</option>`;
            });
            assignedOptions += '<option value="unassigned">Unassigned</option>';

            elements.todoAssignedFilter.innerHTML = assignedOptions;
            elements.todoAssignedFilter.value = state.todoAssignedFilter;
            // The person may have left the directory since it was picked.
            if (elements.todoAssignedFilter.value !== state.todoAssignedFilter) {
                state.todoAssignedFilter = '';
                elements.todoAssignedFilter.value = '';
            }
        }

        if (elements.todoContactFilter) {
            const contacts = (state.contacts || []).slice().sort((a, b) => {
                return (a.name || '').localeCompare((b.name || ''), undefined, { sensitivity: 'base' });
            });

            let contactOptions = '<option value="">All contacts</option>';
            contacts.forEach(contact => {
                const label = contact.company
                    ? `${contact.name} (${contact.company})`
                    : contact.name;
                contactOptions += `<option value="${contact.id}">${escapeHtml(label)}</option>`;
            });

            elements.todoContactFilter.innerHTML = contactOptions;
            elements.todoContactFilter.value = state.todoContactFilterId ? String(state.todoContactFilterId) : '';
        }

        if (elements.todoProjectFilter) {
            const projects = (state.allProjects || []).slice().sort((a, b) => {
                return (a.name || '').localeCompare((b.name || ''), undefined, { sensitivity: 'base' });
            });

            let projectOptions = '<option value="">All projects</option>';
            projects.forEach(project => {
                projectOptions += `<option value="${project.id}">${escapeHtml(project.name || `Project #${project.id}`)}</option>`;
            });

            elements.todoProjectFilter.innerHTML = projectOptions;
            elements.todoProjectFilter.value = state.todoProjectFilterId ? String(state.todoProjectFilterId) : '';
        }
    }

    function renderTodoCollection(container, todos, options = {}) {
        if (!container) {
            return;
        }

        const showContext = options.showContext === true;
        const emptyMessage = options.emptyMessage || 'No to-dos yet';

        if (!todos || todos.length === 0) {
            container.innerHTML = `<p class="empty-hint">${escapeHtml(emptyMessage)}</p>`;
            return;
        }

        const html = todos.map(todo => createTodoItemMarkup(todo, { showContext })).join('');
        container.innerHTML = html;
    }

    function getTodoGroupMeta(todo) {
        const hasProject = !!todo.project_id;
        const hasContact = !!todo.contact_id;

        const projectLabel = todo.project_name || `Project #${todo.project_id}`;
        const contactLabel = todo.contact_name || `Contact #${todo.contact_id}`;

        if (hasProject && hasContact) {
            return {
                key: `project:${todo.project_id}|contact:${todo.contact_id}`,
                title: projectLabel,
                entity: todo.project_entity || null,
                subtitle: contactLabel,
                kind: 'project-contact',
                projectId: Number(todo.project_id),
                contactId: Number(todo.contact_id)
            };
        }

        if (hasProject) {
            return {
                key: `project:${todo.project_id}`,
                title: projectLabel,
                entity: todo.project_entity || null,
                subtitle: 'Project',
                kind: 'project',
                projectId: Number(todo.project_id),
                contactId: null
            };
        }

        return {
            key: `contact:${todo.contact_id}`,
            title: contactLabel,
            subtitle: 'Contact',
            kind: 'contact',
            projectId: null,
            contactId: Number(todo.contact_id)
        };
    }

    // The same glyphs as Projects and Contacts in the sidebar.
    const TODO_GROUP_ICONS = {
        project: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M8.5 7V5.5a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2V7"/><path d="M3 12.5h18"/></svg>',
        contact: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6.5 6.5-6.5s6.5 2.9 6.5 6.5"/><path d="M16 4.8a3.5 3.5 0 0 1 0 6.4"/><path d="M18.5 14c1.9.8 3 2.9 3 6"/></svg>'
    };

    function renderGroupedTodosList(container, todos) {
        if (!container) {
            return;
        }

        if (!todos || todos.length === 0) {
            renderTodoCollection(container, [], {
                showContext: false,
                emptyMessage: 'No to-dos found'
            });
            triggerTodoDeckAnimation(container);
            return;
        }

        const groupMap = new Map();
        todos.forEach(todo => {
            const meta = getTodoGroupMeta(todo);
            if (!groupMap.has(meta.key)) {
                groupMap.set(meta.key, {
                    meta,
                    items: []
                });
            }
            groupMap.get(meta.key).items.push(todo);
        });

        const groups = Array.from(groupMap.values());

        // A group's name opens its project or contact; with both, the
        // contact's name beside it opens the contact.
        const html = groups.map(group => {
            const { meta, items } = group;

            const opens = meta.projectId
                ? `data-todo-open-project="${meta.projectId}" title="Open project"`
                : `data-todo-open-contact="${meta.contactId}" title="Open contact"`;
            // What the group is - project or contact - is said by its icon.
            const subtitle = meta.kind === 'project-contact'
                ? `<button type="button" class="todo-group-subtitle todo-group-link" data-todo-open-contact="${meta.contactId}" title="Open contact">${escapeHtml(meta.subtitle)}</button>`
                : '';
            const kindIcon = meta.projectId ? TODO_GROUP_ICONS.project : TODO_GROUP_ICONS.contact;

            return `
                <div class="todo-group">
                    <div class="todo-group-header">
                        <div class="todo-group-title-wrap">
                            <span class="todo-group-kind" role="img" aria-label="${meta.projectId ? 'Project' : 'Contact'}" title="${meta.projectId ? 'Project' : 'Contact'}">${kindIcon}</span>
                            <button type="button" class="todo-group-title todo-group-link" ${opens}>${escapeHtml(meta.title)}</button>${meta.entity && window.CRMScope ? window.CRMScope.chip(meta.entity) : ''}
                            ${subtitle}
                        </div>
                        <span class="todo-group-count">${items.length}</span>
                    </div>
                    <div class="todo-group-items">
                        ${items.map(todo => createProjectTodoMarkup(todo, { opensSheet: true })).join('')}
                    </div>
                </div>
            `;
        }).join('');

        container.innerHTML = html;
        triggerTodoDeckAnimation(container);
    }

    function triggerTodoDeckAnimation(container = elements.todosList) {
        if (!container) {
            return;
        }

        const animTargets = container.querySelectorAll('.todo-group, .todo-item, .notes-empty');
        if (!animTargets || animTargets.length === 0) {
            return;
        }

        animTargets.forEach((el, index) => {
            el.style.setProperty('--todo-deck-order', Math.min(index, 24));
            el.classList.remove('todo-deck-enter');
        });

        // Reflow ensures animation restarts during rapid filter/search updates.
        void container.offsetWidth;

        requestAnimationFrame(() => {
            animTargets.forEach((el) => {
                el.classList.add('todo-deck-enter');
            });
        });
    }

    function createTodoItemMarkup(todo, options = {}) {
        const showContext = options.showContext === true;
        const isCompleted = Number(todo.is_completed) === 1;
        const dueDate = parseTodoDueDate(todo.due_date);
        const priorityMeta = getTodoPriorityMeta(todo.priority);
        const now = new Date();
        const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const isOverdue = dueDate && !isCompleted && dueDate < startOfToday;

        let dueText = 'No due date';
        if (dueDate) {
            dueText = `Due ${window.CRMFormat.date(dueDate)}`;
        }

        let contextLabel = '';
        let contextClass = '';
        if (todo.contact_id) {
            contextLabel = `Contact: ${todo.contact_name || `#${todo.contact_id}`}`;
            contextClass = 'todo-context--contact';
        } else if (todo.project_id) {
            contextLabel = `Project: ${todo.project_name || `#${todo.project_id}`}`;
            contextClass = 'todo-context--project';
        }

        const openButtons = showContext ? `
            <div class="todo-open-links">
                ${todo.contact_id ? `<button type="button" class="btn btn-secondary btn-small" data-todo-open-contact="${todo.contact_id}">Open Contact</button>` : ''}
                ${todo.project_id ? `<button type="button" class="btn btn-secondary btn-small" data-todo-open-project="${todo.project_id}">Open Project</button>` : ''}
            </div>
        ` : '';

        // A to-do Claude proposed carries the mark on every copy; the decision
        // is about the to-do itself, which a mirrored copy points to.
        const isProposed = todo.review_status === 'pending';
        const proposalId = todo.parent_todo_id ? todo.parent_todo_id : todo.id;

        return `
            <div class="todo-item${isCompleted ? ' todo-completed' : ''}${isProposed ? ' is-proposed' : ''}" data-todo-id="${todo.id}">
                <div class="todo-main">
                    <label class="todo-check" title="${isCompleted ? 'Mark as open' : 'Mark as completed'}">
                        <input type="checkbox" data-todo-toggle="${todo.id}" ${isCompleted ? 'checked' : ''}>
                        <span class="todo-check-indicator"></span>
                    </label>
                    <div class="todo-content">
                        <div class="todo-title-row">
                            <h4 class="todo-title">${escapeHtml(todo.title || '')}</h4>
                            ${isProposed ? reviewPill(todo, 'todo', proposalId) : reviewChangeBadge(todo)}
                            ${showContext && contextLabel ? `<span class="todo-context ${contextClass}">${escapeHtml(contextLabel)}</span>` : ''}
                        </div>
                        ${todo.description ? `<p class="todo-description">${escapeHtml(todo.description)}</p>` : ''}
                        <div class="todo-meta">
                            ${priorityMeta ? window.CRMFormat.priorityMark(priorityMeta.key) : ''}
                            <span class="todo-due${isOverdue ? ' todo-due-overdue' : ''}">${escapeHtml(dueText)}</span>
                            ${assigneeChip(todo)}
                            ${window.TodoLinks ? window.TodoLinks.quickLink(todo) : ''}
                        </div>
                        ${openButtons}
                    </div>
                    <div class="todo-actions">
                        <button type="button" class="btn btn-secondary btn-small todo-edit-btn" data-todo-edit="${todo.id}">
                            Edit
                        </button>
                        <button type="button" class="btn btn-icon btn-small todo-delete-btn" data-todo-delete="${todo.id}" title="Delete to-do">
                            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 7h15"/><path d="M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2"/><path d="M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12"/></svg>
                        </button>
                    </div>
                </div>
            </div>
        `;
    }

    /**
     * The to-dos in a project's detail sheet: open ones only, one line each
     * (title, priority, due date, assignee). A row opens in place to show the
     * description and the edit and delete buttons. The To-dos page uses the
     * same line (opensSheet), but a click there opens the to-do's sheet.
     */
    function renderProjectTodos(todos) {
        const container = elements.projectTodosList;
        if (!container) {
            return;
        }

        const all = todos || [];
        const open = all.filter(todo => Number(todo.is_completed) !== 1);
        const done = all.filter(todo => Number(todo.is_completed) === 1);
        const showDone = state.showCompletedProjectTodos;
        const noun = done.length === 1 ? 'to-do' : 'to-dos';
        const doneHint = done.length === 0 ? '' : `
            <p class="ptodo-done-hint">
                ${done.length} completed ${noun} ${showDone ? 'shown' : 'hidden'}.
                <button type="button" class="ov-link-btn" data-ptodo-show-done>${showDone ? 'Hide' : 'Show'}</button>
            </p>`;

        // Open ones first; completed ones after them, when asked for.
        const shown = showDone ? open.concat(done) : open;
        if (shown.length === 0) {
            container.innerHTML = `<p class="empty-hint">No open to-dos</p>${doneHint}`;
            return;
        }

        container.innerHTML = `
            <div class="ptodo-card">${shown.map(createProjectTodoMarkup).join('')}</div>
            ${doneHint}
        `;
    }

    function createProjectTodoMarkup(todo, { opensSheet = false } = {}) {
        const isCompleted = Number(todo.is_completed) === 1;
        const dueDate = parseTodoDueDate(todo.due_date);
        const priorityMeta = getTodoPriorityMeta(todo.priority);
        const now = new Date();
        const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const isOverdue = dueDate && !isCompleted && dueDate < startOfToday;
        const dueText = dueDate ? window.CRMFormat.date(dueDate) : '';

        const isProposed = todo.review_status === 'pending';
        const proposalId = todo.parent_todo_id ? todo.parent_todo_id : todo.id;
        const expanded = !opensSheet && state.expandedProjectTodos.has(Number(todo.id));

        if (opensSheet) {
            return `
            <div class="todo-item ptodo${isCompleted ? ' todo-completed' : ''}${isProposed ? ' is-proposed' : ''}" data-todo-id="${todo.id}">
                <div class="ptodo-row">
                    <label class="todo-check" title="${isCompleted ? 'Mark as open' : 'Mark as completed'}">
                        <input type="checkbox" data-todo-toggle="${todo.id}" ${isCompleted ? 'checked' : ''}>
                        <span class="todo-check-indicator"></span>
                    </label>
                    <span class="ptodo-title" title="${escapeHtml(todo.title || '')}">${escapeHtml(todo.title || '')}</span>
                    ${isProposed ? reviewPill(todo, 'todo', proposalId) : reviewChangeBadge(todo)}
                    <span class="ptodo-meta">
                        ${priorityMeta ? window.CRMFormat.priorityMark(priorityMeta.key) : ''}
                        ${dueText ? `<span class="todo-due${isOverdue ? ' todo-due-overdue' : ''}" title="Due ${escapeHtml(dueText)}">${escapeHtml(dueText)}</span>` : ''}
                        ${window.TodoLinks ? window.TodoLinks.quickLink(todo, { compact: true }) : ''}
                        ${assigneeChip(todo) || '<span class="ptodo-no-assignee" aria-hidden="true"></span>'}
                    </span>
                </div>
            </div>
        `;
        }

        return `
            <div class="todo-item ptodo${expanded ? ' is-expanded' : ''}${isCompleted ? ' todo-completed' : ''}${isProposed ? ' is-proposed' : ''}" data-todo-id="${todo.id}">
                <div class="ptodo-row" data-todo-expand>
                    <label class="todo-check" title="${isCompleted ? 'Mark as open' : 'Mark as completed'}">
                        <input type="checkbox" data-todo-toggle="${todo.id}" ${isCompleted ? 'checked' : ''}>
                        <span class="todo-check-indicator"></span>
                    </label>
                    <button type="button" class="ptodo-title" data-todo-expand-btn aria-expanded="${expanded}">${escapeHtml(todo.title || '')}</button>
                    ${isProposed ? reviewBadge(todo) : reviewChangeBadge(todo)}
                    <span class="ptodo-meta">
                        ${priorityMeta ? window.CRMFormat.priorityMark(priorityMeta.key) : ''}
                        ${dueText ? `<span class="todo-due${isOverdue ? ' todo-due-overdue' : ''}" title="Due ${escapeHtml(dueText)}">${escapeHtml(dueText)}</span>` : ''}
                        ${window.TodoLinks ? window.TodoLinks.quickLink(todo, { compact: true }) : ''}
                        ${assigneeChip(todo) || '<span class="ptodo-no-assignee" aria-hidden="true"></span>'}
                    </span>
                    <svg class="ptodo-chevron" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9.5 6 6 6-6"/></svg>
                </div>
                <div class="ptodo-detail">
                    ${todo.description ? `<p class="todo-description">${escapeHtml(todo.description)}</p>` : ''}
                    <div class="ptodo-actions">
                        ${isProposed ? reviewInline('todo', proposalId) : ''}
                        <button type="button" class="btn btn-secondary btn-small" data-todo-edit="${todo.id}">Edit</button>
                        <button type="button" class="btn btn-icon btn-small todo-delete-btn" data-todo-delete="${todo.id}" title="Delete to-do">
                            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 7h15"/><path d="M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2"/><path d="M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12"/></svg>
                        </button>
                    </div>
                </div>
            </div>
        `;
    }

    function getTodoPriorityMeta(priorityValue) {
        if (!priorityValue || typeof priorityValue !== 'string') {
            return null;
        }

        const normalized = priorityValue.trim().toLowerCase();
        if (normalized === 'high') {
            return { key: 'high', label: 'High Priority' };
        }

        if (normalized === 'medium') {
            return { key: 'medium', label: 'Medium Priority' };
        }

        if (normalized === 'low') {
            return { key: 'low', label: 'Low Priority' };
        }

        return null;
    }

    function parseTodoDueDate(value) {
        if (!value || typeof value !== 'string') {
            return null;
        }

        const parsed = new Date(`${value}T00:00:00`);
        if (Number.isNaN(parsed.getTime())) {
            return null;
        }

        return parsed;
    }

    async function ensureTodoAssignmentData(forceReload = false) {
        const tasks = [];

        if (forceReload || !state.contacts || state.contacts.length === 0) {
            tasks.push(loadAllContacts());
        }

        if (forceReload || !state.allProjects || state.allProjects.length === 0) {
            tasks.push(loadAllProjectsForAssignment());
        }

        if (tasks.length > 0) {
            await Promise.all(tasks);
        }
    }

    function populateTodoAssigneeOptions(assignType, selectedId = null) {
        if (!elements.todoEditAssigneeId) {
            return;
        }

        const safeType = assignType === 'project' ? 'project' : 'contact';
        // A to-do can only be put on a project this person may change.
        const options = safeType === 'project'
            ? (state.allProjects || []).filter(p => !window.CRMScope || window.CRMScope.canWriteProject(p))
            : (state.contacts || []);
        const placeholder = safeType === 'project' ? 'Select project...' : 'Select contact...';

        let html = `<option value="">${placeholder}</option>`;
        options.forEach(item => {
            const label = safeType === 'project'
                ? (item.name || `Project #${item.id}`)
                : (item.company ? `${item.name} (${item.company})` : item.name);
            html += `<option value="${item.id}">${escapeHtml(label)}</option>`;
        });

        if (selectedId && !options.some(item => Number(item.id) === Number(selectedId))) {
            html += `<option value="${selectedId}">Selected item not found</option>`;
        }

        elements.todoEditAssigneeId.innerHTML = html;
        elements.todoEditAssigneeId.value = selectedId ? String(selectedId) : '';
    }

    async function setTodoCompletion(todoId, completed) {
        try {
            const result = await api.updateTodo(todoId, { is_completed: completed ? 1 : 0 });
            if (result.success) {
                await refreshVisibleTodoLists();
                return true;
            }

            CRMDialog.alert(result.error || 'Error updating to-do');
            return false;
        } catch (error) {
            console.error('Error updating to-do:', error);
            CRMDialog.alert('Error updating to-do');
            return false;
        }
    }

    async function removeTodo(todoId) {
        if (!(await CRMDialog.confirm('Delete this to-do?', { confirm: 'Delete', danger: true }))) {
            return false;
        }

        try {
            const result = await api.deleteTodo(todoId);
            if (result.success) {
                await refreshVisibleTodoLists();
                return true;
            }

            CRMDialog.alert(result.error || 'Error deleting to-do');
            return false;
        } catch (error) {
            console.error('Error deleting to-do:', error);
            CRMDialog.alert('Error deleting to-do');
            return false;
        }
    }

    // ---- To-do detail sheet --------------------------------------------------

    /**
     * A to-do's own sheet: facts, description and links. Edit turns the same
     * sheet into its form, as on the project sheet; { edit: true } opens it
     * that way.
     */
    async function openTodoDetail(todoId, { edit = false } = {}) {
        if (!Number.isInteger(todoId) || todoId <= 0 || !elements.todoDetailModal) {
            return;
        }

        try {
            const result = await api.getTodo(todoId);
            if (!result.success) {
                CRMDialog.alert(result.error || 'Error loading to-do');
                return;
            }

            if (state.viewingTodoId !== todoId) {
                closeTodoLinkForm();
            }
            exitTodoEdit();
            elements.todoDetailModal.classList.remove('is-new');
            state.viewingTodoId = todoId;
            state.viewingTodo = result.data;
            renderTodoDetail(result.data);
            elements.todoDetailModal.classList.add('active');
            if (edit) {
                await enterTodoEdit();
            }
        } catch (error) {
            console.error('Error opening to-do:', error);
            CRMDialog.alert('Error loading to-do');
        }
    }

    async function refreshTodoDetail() {
        const todoId = state.viewingTodoId;
        if (!todoId) return;

        try {
            const result = await api.getTodo(todoId);
            if (state.viewingTodoId !== todoId) return;
            if (result.success) {
                state.viewingTodo = result.data;
                renderTodoDetail(result.data);
            } else {
                // Gone (deleted elsewhere): nothing left to show.
                closeTodoDetail();
            }
        } catch (error) {
            console.error('Error refreshing to-do:', error);
        }
    }

    /** A to-do on a project this person may only read: shown, not changed (ticking off one's own aside). */
    function isReadOnlyTodo(todo) {
        return !!(window.CRMScope && todo && todo.project_entity && !window.CRMScope.canWrite(todo.project_entity));
    }

    function renderTodoDetail(todo) {
        const isCompleted = Number(todo.is_completed) === 1;
        elements.todoDetailModal.classList.toggle('is-readonly', isReadOnlyTodo(todo));

        elements.todoDetailTitle.textContent = todo.title || 'To-do';

        // What the to-do belongs to, one click away.
        const parts = [];
        if (todo.project_id) {
            parts.push(`<button type="button" class="tdetail-context-link" data-todo-detail-project="${todo.project_id}">${escapeHtml(todo.project_name || `Project #${todo.project_id}`)}</button>`);
        }
        if (todo.contact_id) {
            parts.push(`<button type="button" class="tdetail-context-link" data-todo-detail-contact="${todo.contact_id}">${escapeHtml(todo.contact_name || `Contact #${todo.contact_id}`)}</button>`);
        }
        elements.todoDetailContext.innerHTML = parts.join('<span class="tdetail-context-sep">·</span>');

        setEditedLine(elements.todoDetailEdited, todo);
        setAssigneeControl(elements.todoDetailAssignee, 'todo', todo);

        elements.todoDetailStatus.innerHTML = isCompleted
            ? '<span class="tdetail-status is-done">Done</span>'
            : '<span class="tdetail-status">Open</span>';

        const dueDate = parseTodoDueDate(todo.due_date);
        const now = new Date();
        const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const isOverdue = dueDate && !isCompleted && dueDate < startOfToday;
        elements.todoDetailDue.innerHTML = dueDate
            ? `<span class="${isOverdue ? 'todo-due-overdue' : ''}">${escapeHtml(window.CRMFormat.date(dueDate))}${isOverdue ? ' (overdue)' : ''}</span>`
            : '<span class="detail-empty">—</span>';

        const priorityMeta = getTodoPriorityMeta(todo.priority);
        elements.todoDetailPriority.innerHTML = priorityMeta
            ? `<span class="prio-word">${window.CRMFormat.priorityMark(priorityMeta.key)}${escapeHtml(priorityMeta.label.replace(/ Priority$/, ''))}</span>`
            : '<span class="detail-empty">—</span>';

        elements.todoDetailDescription.innerHTML = todo.description
            ? escapeHtml(todo.description)
            : '<span class="detail-empty">—</span>';

        renderTodoDetailLinks(todo.links || []);

        // What Claude proposes about this to-do, if anything; proposals are
        // about the to-do itself, which a mirrored copy points to.
        if (window.CRMReview) {
            window.CRMReview.renderRecordPanel('todo', todo.parent_todo_id || todo.id, document.getElementById('todoDetailReview'));
        }

        // An icon in the header: the tick, filled while the to-do is done.
        const doneLabel = isCompleted ? 'Reopen' : 'Mark as done';
        elements.toggleTodoDetailDoneBtn.title = doneLabel;
        elements.toggleTodoDetailDoneBtn.setAttribute('aria-label', doneLabel);
        elements.toggleTodoDetailDoneBtn.classList.toggle('is-on', isCompleted);
    }

    function renderTodoDetailLinks(links) {
        if (!elements.todoLinksList) return;

        elements.todoLinksList.innerHTML = links.length === 0
            ? '<p class="empty-hint">No links yet</p>'
            : `<div class="tlink-card">${links.map(link => window.TodoLinks.row(link)).join('')}</div>`;
    }

    function closeTodoDetail() {
        if (!elements.todoDetailModal) return;
        elements.todoDetailModal.classList.remove('active', 'is-editing', 'is-new');
        closeTodoLinkForm();
        state.todoSheetContext = null;
        state.viewingTodoId = null;
        state.viewingTodo = null;
        state.newTodoLinks = [];
    }

    // ---- Editing and creating a to-do in its sheet ---------------------------

    function isEditingTodo() {
        return elements.todoDetailModal.classList.contains('is-editing');
    }

    function isNewTodo() {
        return elements.todoDetailModal.classList.contains('is-new');
    }

    /**
     * Fill the sheet's fields from a to-do, or empty for a new one (with
     * what it belongs to taken from the context), and show them.
     */
    async function showTodoEditFields(todo, context = null) {
        elements.todoDetailModal.classList.add('is-editing');
        await ensureTodoAssignmentData(true);
        if (!elements.todoDetailModal.classList.contains('active') || !isEditingTodo()) return;

        let assignType = 'contact';
        let assigneeId = null;
        if (todo) {
            if (todo.project_id) {
                assignType = 'project';
                assigneeId = todo.project_id;
            } else if (todo.contact_id) {
                assigneeId = todo.contact_id;
            }
        } else if (context && (context.type === 'project' || context.type === 'contact')) {
            assignType = context.type;
            assigneeId = context.id || null;
        }

        elements.todoEditTitle.value = todo ? (todo.title || '') : '';
        elements.todoEditDescription.value = todo ? (todo.description || '') : '';
        elements.todoEditDueDate.value = todo ? (todo.due_date || '') : '';
        elements.todoEditPriority.value = todo ? (todo.priority || '') : '';
        elements.todoEditAssignType.value = assignType;
        populateTodoAssigneeOptions(assignType, assigneeId);
        if (!todo && context && context.draft) {
            // For a project still being created: it has no id to choose yet.
            elements.todoEditAssigneeId.innerHTML = `<option value="draft">${escapeHtml(elements.projectEditName.value.trim() || 'New project')}</option>`;
        }

        // Created from a contact or project sheet: it belongs there.
        const locked = !todo && !!(context && context.locked);
        elements.todoEditAssignType.disabled = locked;
        elements.todoEditAssigneeId.disabled = locked;

        elements.todoDetailModal.querySelectorAll('.is-invalid').forEach(node => node.classList.remove('is-invalid'));
        elements.saveTodoEditBtn.textContent = todo ? 'Save' : 'Create';
        elements.todoEditTitle.focus();
    }

    async function enterTodoEdit() {
        if (!state.viewingTodo || isReadOnlyTodo(state.viewingTodo)) return;
        closeTodoLinkForm();
        await showTodoEditFields(state.viewingTodo);
    }

    /**
     * A new to-do: the sheet in edit mode with empty fields. Links added now
     * are held (state.newTodoLinks) and saved right after the to-do is created.
     */
    async function openNewTodo(context = null) {
        if (!elements.todoDetailModal) return;
        if (elements.todoDetailModal.classList.contains('active')) {
            closeTodoDetail();
        }

        state.viewingTodoId = null;
        state.viewingTodo = null;
        state.todoSheetContext = context;
        state.newTodoLinks = [];
        renderTodoDetailLinks([]);

        elements.todoDetailTitle.textContent = 'New To-Do';
        elements.todoDetailContext.innerHTML = '';
        setEditedLine(elements.todoDetailEdited, null);
        // No record id yet: choosing someone only marks the sheet;
        // saveTodoEdit() applies it once the to-do exists. From the home
        // page (assignToMe) it starts with whoever is creating it.
        const me = context && context.assignToMe && window.CRMPeople ? window.CRMPeople.me() : null;
        const preset = me ? { assigned_to: me.is_owner ? 0 : me.id, assigned_to_name: me.name } : null;
        elements.todoDetailAssignee.innerHTML = assigneeControl('todo', preset);
        elements.todoDetailAssignee.style.display = '';

        elements.todoDetailModal.classList.add('active', 'is-new');
        elements.todoDetailModal.querySelector('.modal-body').scrollTop = 0;
        await showTodoEditFields(null, context);
    }

    /** Cancel leaves edit mode; for a to-do not yet created, it closes the sheet. */
    function cancelTodoEdit() {
        if (isNewTodo()) {
            closeTodoDetail();
        } else {
            exitTodoEdit();
        }
    }

    function exitTodoEdit() {
        if (!elements.todoDetailModal) return;
        elements.todoDetailModal.classList.remove('is-editing');
    }

    async function saveTodoEdit() {
        const creating = isNewTodo();
        const todoId = state.viewingTodoId;
        if (!isEditingTodo() || (!creating && !todoId)) return;

        const title = elements.todoEditTitle.value.trim();
        const assignType = elements.todoEditAssignType.value === 'project' ? 'project' : 'contact';
        const assigneeId = parseInt(elements.todoEditAssigneeId.value, 10);
        const forDraftProject = creating && !!(state.todoSheetContext && state.todoSheetContext.draft);

        const missing = [];
        if (!title) missing.push(elements.todoEditTitle);
        if (!forDraftProject && (!Number.isInteger(assigneeId) || assigneeId <= 0)) missing.push(elements.todoEditAssigneeId);
        [elements.todoEditTitle, elements.todoEditAssigneeId].forEach(input => input.classList.toggle('is-invalid', missing.includes(input)));
        if (missing.length > 0) {
            missing[0].focus();
            return;
        }

        const payload = {
            title,
            description: elements.todoEditDescription.value.trim() || null,
            due_date: elements.todoEditDueDate.value || null,
            priority: elements.todoEditPriority.value || null,
            contact_id: assignType === 'contact' ? assigneeId : null,
            project_id: assignType === 'project' ? assigneeId : null
        };

        // For a project still being created: held with the project and
        // created right after it (applyProjectDraft).
        if (forDraftProject) {
            const assignSelect = elements.todoDetailAssignee.querySelector('select.assignee-select');
            const assignOption = assignSelect && assignSelect.value ? assignSelect.options[assignSelect.selectedIndex] : null;
            stageProjectTodo({
                ...payload,
                assign_to: assignOption ? assignSelect.value : '',
                assigned_to_name: assignOption ? assignOption.textContent : '',
                links: state.newTodoLinks.slice()
            });
            closeTodoDetail();
            return;
        }

        elements.saveTodoEditBtn.disabled = true;
        try {
            const result = creating
                ? await api.createTodo(payload)
                : await api.updateTodo(todoId, payload);
            if (!result.success) {
                CRMDialog.alert(result.error || (creating ? 'Error creating to-do' : 'Error updating to-do'));
                return;
            }

            if (creating) {
                const newId = Number(result.data && result.data.id);

                // Apply the assignee chosen in the sheet now that there is a
                // record. Through api/assign.php, like any later reassignment,
                // so it gets the same account checks and log entry.
                const assignSelect = elements.todoDetailAssignee.querySelector('select.assignee-select');
                const assignTo = assignSelect ? assignSelect.value : '';
                if (assignTo && newId) {
                    try {
                        const saved = await saveAssignment('todo', newId, assignTo);
                        showAssignmentToast(saved.assigned_to_name);
                        if (window.CRMWorkload) window.CRMWorkload.refreshBadge();
                    } catch (error) {
                        // The to-do itself was created; only the assignment failed.
                        CRMDialog.alert('The to-do was created, but it could not be assigned: ' + error.message);
                    }
                }

                // The links added while creating it, now that it exists. The
                // server reads a document's name where none was given.
                const links = state.newTodoLinks.slice();
                const failedLinks = [];
                for (const link of newId ? links : []) {
                    try {
                        const added = await api.addTodoLink(newId, link.url, link.title);
                        if (!added.success) failedLinks.push(link.url);
                    } catch (error) {
                        failedLinks.push(link.url);
                    }
                }
                state.newTodoLinks = [];
                if (failedLinks.length > 0) {
                    CRMDialog.alert('The to-do was created, but these links could not be added:\n' + failedLinks.join('\n'));
                }

                // A created to-do opens as itself, with its links.
                exitTodoEdit();
                elements.todoDetailModal.classList.remove('is-new');
                if (newId) await openTodoDetail(newId);
            } else {
                exitTodoEdit();
            }

            await refreshVisibleTodoLists();
        } catch (error) {
            console.error(creating ? 'Error creating to-do:' : 'Error updating to-do:', error);
            CRMDialog.alert(creating ? 'Error creating to-do' : 'Error updating to-do');
        } finally {
            elements.saveTodoEditBtn.disabled = false;
        }
    }

    function openTodoLinkForm() {
        elements.todoLinkForm.hidden = false;
        elements.addTodoLinkBtn.setAttribute('aria-expanded', 'true');
        elements.todoLinkUrl.focus();
    }

    function closeTodoLinkForm() {
        if (!elements.todoLinkForm) return;
        elements.todoLinkForm.hidden = true;
        elements.addTodoLinkBtn.setAttribute('aria-expanded', 'false');
        elements.todoLinkForm.reset();
        elements.todoLinkUrl.classList.remove('is-invalid');
    }

    async function saveTodoLink(e) {
        e.preventDefault();
        const todoId = state.viewingTodoId;
        const url = elements.todoLinkUrl.value.trim();
        if (!url) {
            elements.todoLinkUrl.classList.add('is-invalid');
            elements.todoLinkUrl.focus();
            return;
        }

        if (isNewTodo()) {
            holdNewTodoLink(url, elements.todoLinkTitle.value.trim());
            return;
        }
        if (!todoId) return;

        // Reading a document's name from Google can take a moment.
        elements.saveTodoLinkBtn.disabled = true;
        elements.saveTodoLinkBtn.textContent = 'Adding…';
        try {
            const result = await api.addTodoLink(todoId, url, elements.todoLinkTitle.value.trim());
            if (result.success) {
                closeTodoLinkForm();
                await refreshVisibleTodoLists();
            } else {
                elements.todoLinkUrl.classList.add('is-invalid');
                CRMDialog.alert(result.error || 'Error adding link');
            }
        } catch (error) {
            console.error('Error adding link:', error);
            CRMDialog.alert('Error adding link');
        } finally {
            elements.saveTodoLinkBtn.disabled = false;
            elements.saveTodoLinkBtn.textContent = 'Add link';
        }
    }

    /**
     * A link for a to-do not created yet: checked like the server does
     * (TodoLink::normalizeUrl - http(s), an address without a scheme taken as
     * https) and listed until the to-do is created.
     */
    function holdNewTodoLink(rawUrl, title) {
        const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl) ? rawUrl : 'https://' + rawUrl;
        let valid = false;
        try {
            const parsed = new URL(url);
            // The browser would quietly encode a space in the host ("a%20b");
            // the server refuses such an address, so it is refused here too.
            valid = (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !!parsed.hostname
                && !/\s/.test(url) && !parsed.hostname.includes('%') && url.length <= 2000;
        } catch (error) {
            valid = false;
        }
        if (!valid) {
            elements.todoLinkUrl.classList.add('is-invalid');
            elements.todoLinkUrl.focus();
            return;
        }

        state.newTodoLinks.push({ key: 'new-' + (++newTodoLinkSeq), url, title });
        closeTodoLinkForm();
        renderNewTodoLinks();
    }

    let newTodoLinkSeq = 0;

    /** The held links, as the sheet's ordinary link rows. */
    function renderNewTodoLinks() {
        renderTodoDetailLinks(state.newTodoLinks.map(link => {
            const kind = window.TodoLinks.kindOf(link.url);
            return {
                id: link.key,
                url: link.url,
                kind,
                // Without a name of its own, the kind stands in until the
                // server reads the document's name on creation.
                title: link.title || window.TodoLinks.kindLabel({ kind, url: link.url })
            };
        }));
    }

    async function deleteTodoLink(linkId) {
        if (!(await CRMDialog.confirm('Remove this link?', { confirm: 'Remove', danger: true }))) return;

        try {
            const result = await api.deleteTodoLink(linkId);
            if (result.success) {
                await refreshVisibleTodoLists();
            } else {
                CRMDialog.alert(result.error || 'Error removing link');
            }
        } catch (error) {
            console.error('Error removing link:', error);
            CRMDialog.alert('Error removing link');
        }
    }

    function bindTodoDetail() {
        if (!elements.todoDetailModal) return;

        elements.closeTodoDetail.addEventListener('click', closeTodoDetail);
        elements.todoDetailModal.querySelector('.modal-backdrop').addEventListener('click', closeTodoDetail);

        elements.editTodoDetailBtn.addEventListener('click', enterTodoEdit);
        bindClickToEdit(elements.todoDetailModal, elements.editTodoDetailBtn, isEditingTodo, enterTodoEdit);
        elements.cancelTodoEditBtn.addEventListener('click', cancelTodoEdit);
        elements.saveTodoEditBtn.addEventListener('click', saveTodoEdit);
        elements.todoEditAssignType.addEventListener('change', () => {
            populateTodoAssigneeOptions(elements.todoEditAssignType.value);
        });

        // Enter in a one-line field saves; Cmd/Ctrl+Enter in the description
        elements.todoDetailModal.querySelector('.modal-content').addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' || !isEditingTodo()) return;
            const field = e.target.closest('[data-ov="edit"], [data-ov="edit"] *');
            if (!field || !e.target.matches('input, textarea')) return;
            if (e.target.tagName === 'TEXTAREA' && !(e.ctrlKey || e.metaKey)) return;
            e.preventDefault();
            saveTodoEdit();
        });
        elements.todoDetailModal.addEventListener('input', (e) => {
            if (e.target.classList.contains('is-invalid') && e.target.value.trim()) {
                e.target.classList.remove('is-invalid');
            }
        });
        elements.todoDetailModal.addEventListener('change', (e) => {
            if (e.target === elements.todoEditAssigneeId && e.target.value) {
                e.target.classList.remove('is-invalid');
            }
        });

        elements.toggleTodoDetailDoneBtn.addEventListener('click', async () => {
            const todo = state.viewingTodo;
            if (!todo) return;
            elements.toggleTodoDetailDoneBtn.disabled = true;
            await setTodoCompletion(Number(todo.id), Number(todo.is_completed) !== 1);
            elements.toggleTodoDetailDoneBtn.disabled = false;
        });

        elements.deleteTodoDetailBtn.addEventListener('click', async () => {
            const todoId = state.viewingTodoId;
            if (!todoId) return;
            // Closed first, so the lists redrawn after the delete do not try
            // to reload a to-do that is gone.
            if (await removeTodo(todoId)) {
                closeTodoDetail();
            }
        });

        elements.todoDetailContext.addEventListener('click', (e) => {
            const project = e.target.closest('[data-todo-detail-project]');
            const contact = e.target.closest('[data-todo-detail-contact]');
            if (project) {
                closeTodoDetail();
                openProjectOverview(Number(project.dataset.todoDetailProject));
            } else if (contact) {
                closeTodoDetail();
                openOverviewModal(Number(contact.dataset.todoDetailContact));
            }
        });

        elements.addTodoLinkBtn.addEventListener('click', () => {
            if (elements.todoLinkForm.hidden) {
                openTodoLinkForm();
            } else {
                closeTodoLinkForm();
            }
        });
        elements.cancelTodoLinkBtn.addEventListener('click', closeTodoLinkForm);
        elements.todoLinkForm.addEventListener('submit', saveTodoLink);
        elements.todoLinkForm.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                // Close the form, not the whole sheet
                e.stopPropagation();
                closeTodoLinkForm();
                elements.addTodoLinkBtn.focus();
            }
        });
        elements.todoLinkUrl.addEventListener('input', () => {
            elements.todoLinkUrl.classList.remove('is-invalid');
        });

        elements.todoLinksList.addEventListener('click', (e) => {
            const remove = e.target.closest('[data-link-delete]');
            if (!remove) return;
            if (isNewTodo()) {
                state.newTodoLinks = state.newTodoLinks.filter(link => link.key !== remove.dataset.linkDelete);
                renderNewTodoLinks();
            } else {
                deleteTodoLink(Number(remove.dataset.linkDelete));
            }
        });
    }

    /**
     * The home page lists to-dos and projects; redrawn in place, without a
     * loading state, so a change made in a sheet shows up behind it.
     */
    function refreshHome() {
        if (state.currentView === 'workload' && window.CRMWorkload && window.CRMWorkload.refresh) {
            return window.CRMWorkload.refresh();
        }
        return null;
    }

    async function refreshVisibleTodoLists() {
        const tasks = [];

        if (state.currentView === 'todos') {
            tasks.push(loadTodos());
        }

        if (state.viewingContactId) {
            tasks.push(loadContactTodos(state.viewingContactId));
        }

        if (state.viewingProjectId) {
            tasks.push(loadProjectTodos(state.viewingProjectId));
        }

        if (state.viewingTodoId) {
            tasks.push(refreshTodoDetail());
        }

        // The home page lists to-dos too.
        const home = refreshHome();
        if (home) tasks.push(home);

        if (tasks.length > 0) {
            await Promise.all(tasks);
        }
    }

    function bindTodoListInteractions(container) {
        if (!container) {
            return;
        }

        container.addEventListener('change', async (e) => {
            const checkbox = e.target.closest('[data-todo-toggle]');
            if (!checkbox) {
                return;
            }

            const todoId = parseInt(checkbox.dataset.todoToggle, 10);
            if (!Number.isInteger(todoId)) {
                return;
            }

            const previousState = !checkbox.checked;
            const success = await setTodoCompletion(todoId, checkbox.checked);
            if (!success) {
                checkbox.checked = previousState;
            }
        });

        container.addEventListener('click', async (e) => {
            // A compact row (project sheet) opens in place; its check and
            // review buttons keep their own meaning.
            const expandRow = e.target.closest('[data-todo-expand]');
            if (expandRow) {
                const control = e.target.closest('button, a, input, label, select, textarea');
                if (!control || control.hasAttribute('data-todo-expand-btn')) {
                    const item = expandRow.closest('.todo-item[data-todo-id]');
                    const todoId = Number(item.dataset.todoId);
                    const expanded = item.classList.toggle('is-expanded');
                    if (expanded) {
                        state.expandedProjectTodos.add(todoId);
                    } else {
                        state.expandedProjectTodos.delete(todoId);
                    }
                    const btn = item.querySelector('[data-todo-expand-btn]');
                    if (btn) btn.setAttribute('aria-expanded', String(expanded));
                    return;
                }
            }

            const editBtn = e.target.closest('[data-todo-edit]');
            if (editBtn) {
                const todoId = parseInt(editBtn.dataset.todoEdit, 10);
                if (Number.isInteger(todoId)) {
                    await openTodoDetail(todoId, { edit: true });
                }
                return;
            }

            const deleteBtn = e.target.closest('[data-todo-delete]');
            if (deleteBtn) {
                const todoId = parseInt(deleteBtn.dataset.todoDelete, 10);
                if (Number.isInteger(todoId)) {
                    await removeTodo(todoId);
                }
                return;
            }

            const openContactBtn = e.target.closest('[data-todo-open-contact]');
            if (openContactBtn) {
                const contactId = parseInt(openContactBtn.dataset.todoOpenContact, 10);
                if (Number.isInteger(contactId)) {
                    openOverviewModal(contactId);
                }
                return;
            }

            const openProjectBtn = e.target.closest('[data-todo-open-project]');
            if (openProjectBtn) {
                const projectId = parseInt(openProjectBtn.dataset.todoOpenProject, 10);
                if (Number.isInteger(projectId)) {
                    openProjectOverview(projectId);
                }
                return;
            }

            // Anywhere else on a to-do row opens it: the row is the way in,
            // as a contact row or a project card is. The check, buttons and
            // links inside the row keep their own meaning.
            if (e.target.closest('button, a, input, label, select, textarea')) {
                return;
            }
            const row = e.target.closest('.todo-item[data-todo-id]');
            if (row) {
                const todoId = parseInt(row.dataset.todoId, 10);
                if (Number.isInteger(todoId)) {
                    await openTodoDetail(todoId);
                }
            }
        });
    }

    // ============================================
    // Modal Functions
    // ============================================

    /** Old entry point, kept for callers: a contact to change, or a new one. */
    function openContactModal(contact = null) {
        if (contact && contact.id) {
            openOverviewModal(contact.id, { edit: true });
        } else {
            openNewContact();
        }
    }

    async function openDeleteModal() {
        const contact = state.viewingContact;
        if (!contact) return;
        const ok = await CRMDialog.confirm(`Delete ${contact.name}?`, { text: 'This cannot be undone.', confirm: 'Delete', danger: true });
        if (!ok) return;
        state.editingContactId = contact.id;
        await deleteContact();
    }

    // ============================================
    // Overview Modal Functions
    // ============================================

    async function openOverviewModal(contactId, { edit = false } = {}) {
        try {
            const result = await api.getContact(contactId);

            if (!result.success) {
                CRMDialog.alert('Error loading contact');
                return;
            }

            const contact = result.data;
            state.viewingContactId = contactId;
            state.viewingContact = contact;
            elements.overviewModal.classList.remove('is-new');
            exitContactEdit();
            closeContactPickers();

            // Populate header
            elements.overviewName.textContent = contact.name;
            elements.overviewCompany.innerHTML = contact.company
                ? `<button type="button" class="ov-company-link" data-open-company="${escapeHtml(contact.company_id || '')}" data-company-name="${escapeHtml(contact.company)}" title="${escapeHtml(contact.company)}">${escapeHtml(contact.company)}</button>`
                : '';
            elements.overviewCompany.style.display = contact.company ? 'block' : 'none';
            setEditedLine(elements.overviewEdited, contact);
            setAssigneeControl(elements.overviewAssignee, 'contact', contact);
            setPinButton(contact.pinned == 1);

            // Populate details
            renderOverviewDetails(contact);

            // What Claude proposes about this contact, if anything
            if (window.CRMReview) {
                window.CRMReview.renderRecordPanel('contact', contactId, document.getElementById('overviewReview'));
            }

            // Load and render tags
            await loadContactTags(contactId);

            // Load and render notes
            await loadNotes(contactId);

            // Load and render related projects
            await loadContactProjects(contactId);

            // Load and render to-dos
            await loadContactTodos(contactId);

            // Appointments linked to the contact (team calendar, if allowed)
            if (window.CRMCalendar && window.CRMCalendar.renderLinked) {
                window.CRMCalendar.renderLinked('contact', contactId, document.getElementById('contactAppointments'));
            }

            // Show modal
            elements.overviewModal.classList.add('active');
            if (edit) enterContactEdit();

        } catch (error) {
            console.error('Error opening overview:', error);
            CRMDialog.alert('Error loading contact');
        }
    }

    /** The contact's details while reading; an empty one is not shown (CSS). */
    function renderOverviewDetails(contact) {
        const link = (node, href, text, external) => {
            if (!text) {
                setDetailValue(node, null);
                return;
            }
            node.classList.remove('detail-empty');
            node.innerHTML = `<a class="detail-link" href="${escapeHtml(href)}"${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${escapeHtml(text)}</a>`;
        };
        link(document.getElementById('overviewEmail'), 'mailto:' + (contact.email || ''), contact.email, false);
        link(document.getElementById('overviewPhone'), 'tel:' + (contact.phone || ''), contact.phone, false);
        link(document.getElementById('overviewWebsite'), contact.website ? normalizeUrl(contact.website) : '', contact.website, true);
        setDetailValue(document.getElementById('overviewLocation'), contact.location);
        setDetailValue(document.getElementById('overviewAddress'), contact.address);
        setDetailValue(document.getElementById('overviewNote'), contact.note);
        // Somewhere given that the map could not find.
        const warning = document.getElementById('overviewGeoWarning');
        if (warning) warning.hidden = !(contact.location || contact.address) || !!(contact.latitude && contact.longitude);
    }

    // ---- Changing and creating a contact in its sheet -----------------------

    const CONTACT_FIELDS = ['name', 'company', 'email', 'phone', 'location', 'website', 'address', 'note'];

    function contactField(key) {
        return elements['contactEdit' + key.charAt(0).toUpperCase() + key.slice(1)];
    }

    function isEditingContact() {
        return elements.overviewModal.classList.contains('is-editing');
    }

    function isNewContact() {
        return elements.overviewModal.classList.contains('is-new');
    }

    function enterContactEdit() {
        const contact = state.viewingContact;
        if (!contact) return;
        CONTACT_FIELDS.forEach(key => { contactField(key).value = contact[key] || ''; });
        contactField('name').classList.remove('is-invalid');
        elements.saveContactEditBtn.textContent = 'Save';
        elements.overviewModal.classList.add('is-editing');
        contactField('name').focus();
    }

    function exitContactEdit() {
        elements.overviewModal.classList.remove('is-editing');
    }

    /** A new contact: the sheet in edit mode with empty fields; the rest comes once it is saved. */
    function openNewContact() {
        if (elements.overviewModal.classList.contains('active')) closeOverviewModal();
        state.viewingContactId = null;
        state.viewingContact = null;
        elements.overviewName.textContent = 'New contact';
        setEditedLine(elements.overviewEdited, null);
        // No record yet: the choice is applied right after it is created.
        elements.overviewAssignee.innerHTML = assigneeControl('contact', null);
        elements.overviewAssignee.style.display = '';
        const review = document.getElementById('overviewReview');
        if (review) review.hidden = true;
        closeContactPickers();
        CONTACT_FIELDS.forEach(key => { contactField(key).value = ''; });
        contactField('name').classList.remove('is-invalid');
        elements.saveContactEditBtn.textContent = 'Create contact';
        elements.overviewModal.classList.add('active', 'is-editing', 'is-new');
        elements.overviewModal.querySelector('.modal-body').scrollTop = 0;
        contactField('name').focus();
    }

    /** Cancel leaves edit mode; a contact not yet created closes. */
    function cancelContactEdit() {
        if (isNewContact()) {
            closeOverviewModal();
        } else {
            exitContactEdit();
        }
    }

    async function saveContact() {
        if (!isEditingContact()) return;
        const creating = isNewContact();
        const contactId = state.viewingContactId;
        if (!creating && !contactId) return;

        const data = {};
        CONTACT_FIELDS.forEach(key => { data[key] = contactField(key).value.trim(); });
        const nameField = contactField('name');
        nameField.classList.toggle('is-invalid', !data.name);
        if (!data.name) {
            nameField.focus();
            return;
        }
        // A company that does not exist yet is created in full first.
        if (data.company && window.CRMCompany && !window.CRMCompany.byName(data.company)) {
            const created = await window.CRMCompany.create({ name: data.company });
            if (!created) {
                elements.contactEditCompany.focus();
                return;
            }
            data.company = created.name;
            elements.contactEditCompany.value = created.name;
        }

        elements.saveContactEditBtn.disabled = true;
        try {
            const result = creating ? await api.createContact(data) : await api.updateContact(contactId, data);
            if (!result.success) {
                CRMDialog.alert(result.error || 'Error saving contact');
                return;
            }
            const savedId = creating ? Number(result.data && result.data.id) : contactId;
            if (creating && savedId) {
                const assignSelect = elements.overviewAssignee.querySelector('select.assignee-select');
                if (assignSelect && assignSelect.value) {
                    try {
                        const saved = await saveAssignment('contact', savedId, assignSelect.value);
                        showAssignmentToast(saved.assigned_to_name);
                        if (window.CRMWorkload) window.CRMWorkload.refreshBadge();
                    } catch (error) {
                        CRMDialog.alert('The contact was created, but the assignment could not be saved: ' + error.message);
                    }
                }
            }
            refreshData();
            updateContactCount();
            if (window.CRMCompany) window.CRMCompany.refresh();
            if (savedId) {
                await openOverviewModal(savedId);
            } else {
                closeOverviewModal();
            }
        } catch (error) {
            console.error('Error saving contact:', error);
            CRMDialog.alert(error.message || 'Error saving contact');
        } finally {
            elements.saveContactEditBtn.disabled = false;
        }
    }

    function closeContactPickers() {
        if (elements.contactTagPicker) elements.contactTagPicker.hidden = true;
        if (elements.openContactTagBtn) elements.openContactTagBtn.setAttribute('aria-expanded', 'false');
        if (elements.contactNoteForm) elements.contactNoteForm.hidden = true;
        if (elements.openContactNoteBtn) elements.openContactNoteBtn.setAttribute('aria-expanded', 'false');
        if (elements.newNoteContent) elements.newNoteContent.value = '';
        if (elements.newTagInput) elements.newTagInput.value = '';
    }

    async function loadNotes(contactId) {
        try {
            const result = await api.getNotes(contactId);

            if (result.success) {
                renderNotesTimeline(result.data);
            }
        } catch (error) {
            console.error('Error loading notes:', error);
        }
    }

    function renderNotesTimeline(notes) {
        if (!notes || notes.length === 0) {
            elements.notesTimeline.innerHTML = '<p class="empty-hint">No notes yet</p>';
            return;
        }

        let html = '';

        notes.forEach(note => {
            const formattedDate = formatDate(window.CRMFormat.toDate(note.created_at));
            const isCompanyNote = note.source === 'company';
            const contactName = note.contact_name || '';

            const isProposed = note.review_status === 'pending';

            html += `
                <div class="note-item ${isCompanyNote ? 'note-company' : ''}${isProposed ? ' is-proposed' : ''}">
                    <div class="note-header">
                        <span class="note-date">${formattedDate}</span>
                        ${byLine(note.author_name, note.author_id)}
                        ${isCompanyNote ? `<span class="note-source">von ${escapeHtml(contactName)}</span>` : ''}
                        ${isProposed ? reviewPill(note, 'contact_note', note.id) : ''}
                        <button class="note-delete-btn" data-note-id="${note.id}" title="Delete note">
                            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 7h15"/><path d="M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2"/><path d="M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12"/></svg>
                        </button>
                    </div>
                    <div class="note-content">${escapeHtml(note.content)}</div>
                </div>
            `;
        });

        elements.notesTimeline.innerHTML = html;

        // Add delete handlers
        elements.notesTimeline.querySelectorAll('.note-delete-btn').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const noteId = parseInt(btn.dataset.noteId, 10);
                await deleteNote(noteId);
            });
        });
    }

    /** "Just now", "5 minutes ago", "Yesterday", then the date (format.js). */
    function formatDate(date) {
        return window.CRMFormat.ago(date);
    }

    async function addNote() {
        const content = elements.newNoteContent.value.trim();

        if (!content) {
            return;
        }

        if (!state.viewingContactId) {
            return;
        }

        elements.addNoteBtn.disabled = true;
        elements.addNoteBtn.innerHTML = 'Adding...';

        try {
            const result = await api.createNote(state.viewingContactId, content);

            if (result.success) {
                closeContactPickers();
                await loadNotes(state.viewingContactId);
            } else {
                CRMDialog.alert(result.error || 'Error adding note');
            }
        } catch (error) {
            console.error('Error adding note:', error);
            CRMDialog.alert('Error adding note');
        } finally {
            elements.addNoteBtn.disabled = false;
            elements.addNoteBtn.textContent = 'Add note';
        }
    }

    async function deleteNote(noteId) {
        if (!(await CRMDialog.confirm('Delete this note?', { confirm: 'Delete', danger: true }))) {
            return;
        }

        try {
            const result = await api.deleteNote(noteId);

            if (result.success) {
                await loadNotes(state.viewingContactId);
            } else {
                CRMDialog.alert(result.error || 'Error deleting note');
            }
        } catch (error) {
            console.error('Error deleting note:', error);
            CRMDialog.alert('Error deleting note');
        }
    }

    async function loadContactProjects(contactId) {
        try {
            const result = await api.getProjectsByContact(contactId);

            if (result.success) {
                renderContactProjects(result.data);
            }
        } catch (error) {
            console.error('Error loading contact projects:', error);
        }
    }

    function renderContactProjects(projects) {
        if (!projects || projects.length === 0) {
            elements.contactProjects.innerHTML = '<p class="empty-hint">No projects yet</p>';
            return;
        }

        const html = projects.map(project => `
            <div class="project-mini-card" data-crm-action="open-project-overview" data-project-id="${project.id}">
                <div class="project-mini-header">
                    <h4 class="project-mini-name">${escapeHtml(project.name)}</h4>
                    <span class="project-stage-badge stage-${project.stage.toLowerCase().replace(' ', '-')}">${escapeHtml(window.CRMFormat.stage(project.stage))}</span>
                </div>
                ${project.company ? `<p class="project-mini-company">${escapeHtml(project.company)}</p>` : ''}
                <p class="project-mini-desc">${escapeHtml(project.description).substring(0, 100)}${project.description.length > 100 ? '...' : ''}</p>
            </div>
        `).join('');

        elements.contactProjects.innerHTML = html;
    }

    function closeOverviewModal() {
        elements.overviewModal.classList.remove('active', 'is-editing', 'is-new');
        closeContactPickers();
        state.viewingContactId = null;
        state.viewingContact = null;
        elements.newNoteContent.value = '';
        if (elements.contactTodosList) {
            elements.contactTodosList.innerHTML = '';
        }
    }

    function openEditFromOverview() {
        if (state.viewingContact) enterContactEdit();
    }

    // ============================================
    // Tag Functions
    // ============================================

    async function loadAllTags() {
        try {
            const result = await api.getAllTags();
            if (result.success) {
                state.allTags = result.data;
            }
        } catch (error) {
            console.error('Error loading tags:', error);
        }
    }

    async function loadContactTags(contactId) {
        try {
            const result = await api.getContactTags(contactId);
            if (result.success) {
                renderContactTags(result.data);
            }
        } catch (error) {
            console.error('Error loading contact tags:', error);
        }
    }

    function renderContactTags(tags) {
        if (!tags || tags.length === 0) {
            elements.contactTags.innerHTML = '<p class="empty-hint">No tags yet</p>';
            return;
        }

        let html = '';
        tags.forEach(tag => {
            html += `
                <span class="tag" style="--tag-color: ${escapeHtml(tag.color)}">
                    ${escapeHtml(tag.name)}
                    <button class="tag-remove" data-tag-id="${tag.id}" title="Remove tag">
                        <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M6 6l12 12M18 6 6 18"/></svg>
                    </button>
                </span>
            `;
        });

        elements.contactTags.innerHTML = html;

        // Add remove handlers
        elements.contactTags.querySelectorAll('.tag-remove').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const tagId = parseInt(btn.dataset.tagId, 10);
                await removeTagFromContact(tagId);
            });
        });
    }

    async function removeTagFromContact(tagId) {
        if (!state.viewingContactId) return;

        try {
            const result = await api.unassignTag(state.viewingContactId, tagId);
            if (result.success) {
                await loadContactTags(state.viewingContactId);
            }
        } catch (error) {
            console.error('Error removing tag:', error);
        }
    }

    function showTagSuggestions(query) {
        const filtered = state.allTags.filter(tag =>
            tag.name.toLowerCase().includes(query.toLowerCase())
        );

        let html = '';

        // Show matching existing tags
        filtered.forEach(tag => {
            html += `
                <div class="tag-suggestion" data-tag-id="${tag.id}">
                    <span class="tag-dot" style="background-color: ${tag.color}"></span>
                    ${escapeHtml(tag.name)}
                </div>
            `;
        });

        // Show create option if query doesn't match exactly
        if (query && !state.allTags.some(t => t.name.toLowerCase() === query.toLowerCase())) {
            html += `
                <div class="tag-suggestion tag-create" data-create="true">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>
                    New tag: "${escapeHtml(query)}"
                </div>
            `;
        }

        elements.tagSuggestions.innerHTML = html;
        elements.tagSuggestions.classList.toggle('visible', html.length > 0);

        // Add click handlers
        elements.tagSuggestions.querySelectorAll('.tag-suggestion').forEach(item => {
            item.addEventListener('click', async () => {
                if (item.dataset.create) {
                    await createAndAssignTag(query);
                } else {
                    const tagId = parseInt(item.dataset.tagId, 10);
                    await assignTagToContact(tagId);
                }
            });
        });
    }

    async function createAndAssignTag(name) {
        if (!state.viewingContactId || !name.trim()) return;

        try {
            // Create the tag
            const createResult = await api.createTag(name.trim());
            if (createResult.success) {
                const tag = createResult.data;
                // Assign to contact
                await api.assignTag(state.viewingContactId, tag.id);
                // Refresh
                await loadAllTags();
                populateCalendarTagFilter();
                await loadContactTags(state.viewingContactId);
                elements.newTagInput.value = '';
                elements.tagSuggestions.classList.remove('visible');
            }
        } catch (error) {
            console.error('Error creating tag:', error);
        }
    }

    async function assignTagToContact(tagId) {
        if (!state.viewingContactId) return;

        try {
            const result = await api.assignTag(state.viewingContactId, tagId);
            if (result.success) {
                await loadContactTags(state.viewingContactId);
                elements.newTagInput.value = '';
                elements.tagSuggestions.classList.remove('visible');
            }
        } catch (error) {
            console.error('Error assigning tag:', error);
        }
    }

    // ============================================
    // Tag Edit / Delete Functions
    // ============================================

    function openTagEditInline(headerEl, tagId, tagName, tagColor) {
        // Prevent double-opening
        if (headerEl.querySelector('.tag-edit-form')) return;

        const originalHTML = headerEl.innerHTML;

        headerEl.innerHTML = `
            <form class="tag-edit-form" data-tag-id="${tagId}">
                <input type="color" class="tag-edit-color" value="${tagColor}" title="Colour">
                <input type="text" class="tag-edit-name" value="${escapeHtml(tagName)}" maxlength="100" required placeholder="Tag name">
                <button type="submit" class="tag-edit-save" title="Save">
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>
                </button>
                <button type="button" class="tag-edit-cancel" title="Cancel">
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M6 6l12 12M18 6 6 18"/></svg>
                </button>
            </form>
        `;

        const form = headerEl.querySelector('.tag-edit-form');
        const nameInput = headerEl.querySelector('.tag-edit-name');
        nameInput.focus();
        nameInput.select();

        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const newName = nameInput.value.trim();
            const newColor = headerEl.querySelector('.tag-edit-color').value;
            if (!newName) return;

            try {
                const result = await api.updateTag(tagId, { name: newName, color: newColor });
                if (result.success) {
                    await loadAllTags();
                    populateCalendarTagFilter();
                    await loadContactsList();
                }
            } catch (error) {
                console.error('Error updating tag:', error);
                headerEl.innerHTML = originalHTML;
            }
        });

        headerEl.querySelector('.tag-edit-cancel').addEventListener('click', () => {
            headerEl.innerHTML = originalHTML;
            addContactListEventHandlers();
        });
    }

    async function confirmDeleteTag(tagId, tagName) {
        if (!(await CRMDialog.confirm(`Delete the tag "${tagName}"?`, { text: 'It is removed from every contact.', confirm: 'Delete', danger: true }))) {
            return;
        }

        try {
            const result = await api.deleteTag(tagId);
            if (result.success) {
                await loadAllTags();
                populateCalendarTagFilter();
                await loadContactsList();
            }
        } catch (error) {
            console.error('Error deleting tag:', error);
        }
    }

    // ============================================
    // Import/Export Functions
    // ============================================

    function openImportExportModal() {
        // Reset the modal state
        resetImportState();
        elements.importExportModal.classList.add('active');
    }

    function closeImportExportModal() {
        elements.importExportModal.classList.remove('active');
        resetImportState();
    }

    function resetImportState() {
        state.selectedImportFile = null;
        elements.importFileInput.value = '';
        elements.fileUploadArea.querySelector('.upload-content').style.display = 'flex';
        elements.uploadFileInfo.style.display = 'none';
        elements.importBtn.disabled = true;
        elements.importResults.style.display = 'none';
        elements.importProgress.style.display = 'none';
        elements.importSuccess.style.display = 'none';
        elements.importErrors.style.display = 'none';
        elements.fileUploadArea.classList.remove('drag-over', 'has-file');
    }

    function handleFileSelect(file) {
        if (!file) return;

        const validExtensions = ['.xlsx', '.xls'];
        const fileName = file.name.toLowerCase();
        const isValid = validExtensions.some(ext => fileName.endsWith(ext));

        if (!isValid) {
            CRMDialog.alert('Please select an Excel file (.xlsx or .xls)');
            return;
        }

        state.selectedImportFile = file;
        elements.uploadFileName.textContent = file.name;
        elements.fileUploadArea.querySelector('.upload-content').style.display = 'none';
        elements.uploadFileInfo.style.display = 'flex';
        elements.fileUploadArea.classList.add('has-file');
        elements.importBtn.disabled = false;
    }

    function removeSelectedFile() {
        state.selectedImportFile = null;
        elements.importFileInput.value = '';
        elements.fileUploadArea.querySelector('.upload-content').style.display = 'flex';
        elements.uploadFileInfo.style.display = 'none';
        elements.fileUploadArea.classList.remove('has-file');
        elements.importBtn.disabled = true;
    }

    async function exportContacts() {
        elements.exportBtn.disabled = true;
        elements.exportBtn.innerHTML = `
            <div class="spinner-small"></div>
            Exporting...
        `;

        try {
            // Trigger download by navigating to the export endpoint
            window.location.href = 'api/import-export.php?action=export';
        } catch (error) {
            console.error('Error exporting contacts:', error);
            CRMDialog.alert('Error exporting contacts');
        } finally {
            // Reset button after a short delay
            setTimeout(() => {
                elements.exportBtn.disabled = false;
                elements.exportBtn.innerHTML = `
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.5v11"/><path d="m7.5 11 4.5 4.5 4.5-4.5"/><path d="M4.5 19.5h15"/></svg>
                    Export all
                `;
            }, 1000);
        }
    }

    function downloadTemplate() {
        window.location.href = 'api/import-export.php?action=template';
    }

    async function importContacts() {
        if (!state.selectedImportFile) {
            CRMDialog.alert('Please select a file first');
            return;
        }

        // Show progress
        elements.importResults.style.display = 'block';
        elements.importProgress.style.display = 'flex';
        elements.importSuccess.style.display = 'none';
        elements.importErrors.style.display = 'none';
        elements.importBtn.disabled = true;

        const formData = new FormData();
        formData.append('file', state.selectedImportFile);

        try {
            const response = await fetch('api/import-export.php?action=import', {
                method: 'POST',
                headers: { 'X-CSRF-Token': getCsrfToken() },
                body: formData
            });

            const result = await response.json();

            elements.importProgress.style.display = 'none';

            if (result.success) {
                elements.importSuccess.style.display = 'flex';
                elements.importSuccessText.textContent = `Successfully imported ${result.imported} of ${result.total_rows} contacts`;

                // Show errors if any
                if (result.errors && result.errors.length > 0) {
                    elements.importErrors.style.display = 'block';
                    elements.importErrorList.innerHTML = result.errors
                        .map(err => `<li>Row ${err.row}: ${escapeHtml(err.error)}</li>`)
                        .join('');
                }

                // Refresh data
                refreshData();
                updateContactCount();
            } else {
                elements.importErrors.style.display = 'block';
                elements.importErrorList.innerHTML = `<li>${escapeHtml(result.error)}</li>`;
            }

        } catch (error) {
            console.error('Error importing contacts:', error);
            elements.importProgress.style.display = 'none';
            elements.importErrors.style.display = 'block';
            elements.importErrorList.innerHTML = '<li>Error uploading file. Please try again.</li>';
        } finally {
            elements.importBtn.disabled = false;
        }
    }

    function initImportExportEvents() {
        // Open modal
        elements.importExportBtn.addEventListener('click', openImportExportModal);

        // Close modal
        elements.closeImportExportModal.addEventListener('click', closeImportExportModal);
        elements.closeImportExportBtn.addEventListener('click', closeImportExportModal);
        elements.importExportModal.querySelector('.modal-backdrop').addEventListener('click', closeImportExportModal);

        // Export button
        elements.exportBtn.addEventListener('click', exportContacts);

        // Download template
        elements.downloadTemplateBtn.addEventListener('click', downloadTemplate);

        // File input change
        elements.importFileInput.addEventListener('change', (e) => {
            if (e.target.files.length > 0) {
                handleFileSelect(e.target.files[0]);
            }
        });

        // Click on upload area to browse
        elements.fileUploadArea.addEventListener('click', (e) => {
            if (!elements.uploadFileInfo.contains(e.target)) {
                elements.importFileInput.click();
            }
        });

        // Drag and drop
        elements.fileUploadArea.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.stopPropagation();
            elements.fileUploadArea.classList.add('drag-over');
        });

        elements.fileUploadArea.addEventListener('dragleave', (e) => {
            e.preventDefault();
            e.stopPropagation();
            elements.fileUploadArea.classList.remove('drag-over');
        });

        elements.fileUploadArea.addEventListener('drop', (e) => {
            e.preventDefault();
            e.stopPropagation();
            elements.fileUploadArea.classList.remove('drag-over');

            if (e.dataTransfer.files.length > 0) {
                handleFileSelect(e.dataTransfer.files[0]);
            }
        });

        // Remove file button
        elements.removeFileBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            removeSelectedFile();
        });

        // Import button
        elements.importBtn.addEventListener('click', importContacts);
    }

    // ============================================
    // Contact CRUD Functions
    // ============================================

    async function editContact(id) {
        await openOverviewModal(id, { edit: true });
    }

    async function deleteContact() {
        if (!state.editingContactId) return;
        try {
            const result = await api.deleteContact(state.editingContactId);
            if (result.success) {
                closeOverviewModal();
                refreshData();
                updateContactCount();
            } else {
                CRMDialog.alert(result.error || 'Error deleting contact');
            }
        } catch (error) {
            console.error('Error deleting contact:', error);
            CRMDialog.alert('Error deleting contact');
        } finally {
            state.editingContactId = null;
        }
    }

    // ============================================
    // Calendar Functions
    // ============================================

    // The Log: everything that changed, as a list by day, newest first. It
    // starts with the last LOG_STEP_DAYS days; "Show earlier" reaches further
    // back a step at a time.
    const LOG_STEP_DAYS = 30;
    const logDayFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });

    // Local time, not UTC, so the days do not shift.
    function toLocalDatetime(dt) {
        const pad = n => String(n).padStart(2, '0');
        return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
    }

    function getLogRange() {
        const start = new Date();
        start.setHours(0, 0, 0, 0);
        start.setDate(start.getDate() - (state.logDays - 1));
        const end = new Date();
        end.setHours(23, 59, 59, 0);
        return { start: toLocalDatetime(start), end: toLocalDatetime(end), startDate: start };
    }

    async function loadCalendarNotes() {
        const range = getLogRange();
        try {
            const result = await api.getCalendarNotes(
                range.start,
                range.end,
                state.calendarSearch,
                state.calendarTagFilter
            );
            if (result.success) {
                state.calendarNotes = result.data;
                renderCalendar();
            }
        } catch (error) {
            console.error('Error loading the log:', error);
        }
    }

    function renderCalendar() {
        const byDay = groupNotesByDate(state.calendarNotes);
        const days = Object.keys(byDay).sort().reverse();
        const filtered = state.calendarSearch || state.calendarTagFilter;

        let html = days.length
            ? days.map(key => `<section class="log-day">
                    <h2 class="log-day-head">${logDayLabel(key)}<span class="log-day-count">${byDay[key].length}</span></h2>
                    <div class="log-day-list">${byDay[key].map(renderLogEntry).join('')}</div>
                </section>`).join('')
            : `<div class="cal-day-empty"><p>${filtered ? 'Nothing matches' : 'Nothing happened'} in the last ${state.logDays} days.</p></div>`;

        html += `<div class="log-more">
                <span>Since ${escapeHtml(logDayFmt.format(getLogRange().startDate))}</span>
                <button type="button" class="btn btn-secondary btn-small" data-log-more>Show ${LOG_STEP_DAYS} days earlier</button>
            </div>`;
        elements.calendarBody.innerHTML = html;
    }

    /** "Today", "Yesterday" or the weekday, each with its date. */
    function logDayLabel(key) {
        const date = new Date(key + 'T12:00:00');
        const today = new Date();
        const yesterday = new Date();
        yesterday.setDate(today.getDate() - 1);
        const full = escapeHtml(logDayFmt.format(date));
        const near = key === toLocalDateKey(today) ? 'Today' : (key === toLocalDateKey(yesterday) ? 'Yesterday' : '');
        return near
            ? `<span class="log-day-name">${near}</span><span class="log-day-date">${full}</span>`
            : `<span class="log-day-name">${full}</span>`;
    }

    function renderLogEntry(entry) {
        const time = entry.created_at ? entry.created_at.substring(11, 16) : '--:--';
        const context = getCalendarEntryContext(entry);
        const name = escapeHtml(context.primary || '');
        const company = context.secondary ? escapeHtml(context.secondary) : '';
        const typeClass = getCalendarEntryTypeClass(entry);
        const typeLabel = escapeHtml(getCalendarEntryTypeLabel(entry));
        const completedClass = isCalendarTodoCompleted(entry) ? ' is-completed' : '';
        const content = escapeHtml(getCalendarEntryText(entry));
        const navAttrs = getCalendarEntryNavigationAttrs(entry);
        const tagBadges = getCalendarEntryTags(entry).map(tag =>
            `<span class="cal-day-tag" style="--tag-color: ${escapeHtml(tag.color)}">${escapeHtml(tag.name)}</span>`
        ).join('');
        const todoMeta = getCalendarEntryType(entry) === 'todo'
            ? `<span class="cal-day-note-extra">${Number(entry.is_completed) === 1 ? 'Done' : 'Open'}${entry.due_date ? ` · Due ${escapeHtml(window.CRMFormat.date(entry.due_date))}` : ''}</span>`
            : '';

        return `<div class="cal-day-note cal-day-note--${typeClass}${completedClass}" ${navAttrs}>
                <div class="cal-day-note-time">${time}</div>
                <div class="cal-day-note-body">
                    <div class="cal-day-note-meta">
                        <span class="cal-day-note-name">${name}</span>
                        ${company ? `<span class="cal-day-note-company">${company}</span>` : ''}
                        <span class="cal-day-note-type cal-day-note-type--${typeClass}">${typeLabel}</span>
                        ${byLine(entry.actor_name, entry.actor_id)}
                        ${todoMeta}
                        ${tagBadges ? `<div class="cal-day-note-tags">${tagBadges}</div>` : ''}
                    </div>
                    <div class="cal-day-note-content">${content}</div>
                </div>
            </div>`;
    }

    function toLocalDateKey(date) {
        const y = date.getFullYear();
        const m = String(date.getMonth() + 1).padStart(2, '0');
        const d = String(date.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }

    function groupNotesByDate(entries) {
        const grouped = {};
        entries.forEach(entry => {
            if (!entry || !entry.created_at) {
                return;
            }
            const dateKey = entry.created_at.substring(0, 10);
            if (!grouped[dateKey]) {
                grouped[dateKey] = [];
            }
            grouped[dateKey].push(entry);
        });
        return grouped;
    }

    function getCalendarEntryType(entry) {
        const type = entry && entry.entry_type ? String(entry.entry_type) : '';
        if (type === 'project_note' || type === 'todo' || type === 'contact_activity'
            || type === 'project_activity' || type === 'account_activity') {
            return type;
        }
        return 'contact_note';
    }

    function getCalendarEntryTypeClass(entry) {
        const type = getCalendarEntryType(entry);
        if (type === 'project_note') return 'project-note';
        if (type === 'todo') return 'todo';
        if (type === 'contact_activity') return 'contact-activity';
        if (type === 'project_activity') return 'project-activity';
        if (type === 'account_activity') return 'account-activity';
        return 'contact-note';
    }

    function getCalendarEntryTypeLabel(entry) {
        const type = getCalendarEntryType(entry);
        if (type === 'project_note') return 'Project note';
        if (type === 'todo') return 'To-do';
        if (type === 'contact_activity') return 'Contact update';
        if (type === 'project_activity') return 'Project update';
        if (type === 'account_activity') return 'Account';
        return 'Contact note';
    }

    function getCalendarEntryTags(entry) {
        return Array.isArray(entry && entry.tags) ? entry.tags : [];
    }

    function getCalendarEntryContext(entry) {
        const type = getCalendarEntryType(entry);

        // Account events belong to no contact or project - they are about the
        // team itself, so the actor is the whole context.
        if (type === 'account_activity') {
            return {
                primary: entry.actor_name || 'Account',
                secondary: 'User management'
            };
        }

        if (type === 'project_note' || type === 'project_activity') {
            return {
                primary: entry.project_name || 'Project',
                secondary: entry.project_company || ''
            };
        }

        if (type === 'todo') {
            if (entry.project_name) {
                const secondary = entry.contact_name
                    ? `${entry.contact_name}${entry.contact_company ? ` (${entry.contact_company})` : ''}`
                    : (entry.project_company || '');
                return {
                    primary: entry.project_name,
                    secondary: secondary
                };
            }

            return {
                primary: entry.contact_name || 'Contact',
                secondary: entry.contact_company || ''
            };
        }

        return {
            primary: entry.contact_name || 'Contact',
            secondary: entry.contact_company || ''
        };
    }

    function getCalendarEntryText(entry, maxLength = null) {
        const type = getCalendarEntryType(entry);
        let text = '';

        if (type === 'todo') {
            const title = (entry.title || '').trim();
            const description = (entry.description || '').trim();

            if (title && description) {
                text = `${title}: ${description}`;
            } else {
                text = title || description || (entry.content || '');
            }
        } else {
            text = (entry.content || '').trim();
        }

        if (!text) {
            if (type === 'todo') {
                text = 'To-do';
            } else if (type === 'contact_activity' || type === 'project_activity') {
                text = 'Activity';
            } else {
                text = 'Note';
            }
        }

        if (typeof maxLength === 'number' && maxLength > 0 && text.length > maxLength) {
            return `${text.substring(0, maxLength)}...`;
        }

        return text;
    }

    function getCalendarEntryNavigationAttrs(entry) {
        const attrs = ['data-calendar-entry="1"'];
        const contactId = parseInt(entry.contact_id, 10);
        const projectId = parseInt(entry.project_id, 10);

        if (Number.isInteger(contactId) && contactId > 0) {
            attrs.push(`data-contact-id="${contactId}"`);
        }
        if (Number.isInteger(projectId) && projectId > 0) {
            attrs.push(`data-project-id="${projectId}"`);
        }

        return attrs.join(' ');
    }

    function isCalendarTodoCompleted(entry) {
        return getCalendarEntryType(entry) === 'todo' && Number(entry.is_completed) === 1;
    }

    function populateCalendarTagFilter() {
        const select = elements.calTagFilter;
        // Only admins have the log, and with it the tag filter.
        if (!select) return;
        // Keep the first "all" option
        while (select.options.length > 1) {
            select.remove(1);
        }
        state.allTags.forEach(tag => {
            const opt = document.createElement('option');
            opt.value = tag.id;
            opt.textContent = tag.name;
            select.appendChild(opt);
        });
    }

    function initCalendarEvents() {
        // The log's controls are only on the page for admins.
        if (!elements.logView) return;

        // An entry opens its project or contact; "Show earlier" reaches back.
        elements.calendarBody.addEventListener('click', (e) => {
            if (e.target.closest('[data-log-more]')) {
                state.logDays += LOG_STEP_DAYS;
                loadCalendarNotes();
                return;
            }
            const el = e.target.closest('[data-calendar-entry]');
            if (!el) return;
            const projectId = parseInt(el.dataset.projectId, 10);
            const contactId = parseInt(el.dataset.contactId, 10);
            if (Number.isInteger(projectId) && projectId > 0) {
                openProjectOverview(projectId);
            } else if (Number.isInteger(contactId) && contactId > 0) {
                openOverviewModal(contactId);
            }
        });

        const debouncedCalSearch = debounce(() => {
            state.calendarSearch = elements.calSearchInput.value.trim();
            loadCalendarNotes();
        }, 300);
        elements.calSearchInput.addEventListener('input', debouncedCalSearch);

        elements.calTagFilter.addEventListener('change', () => {
            state.calendarTagFilter = elements.calTagFilter.value;
            loadCalendarNotes();
        });

        // Mobile filter toggle
        elements.calFilterToggle.addEventListener('click', () => {
            elements.calendarFilters.classList.toggle('filters-open');
            elements.calFilterToggle.classList.toggle('active');
        });
    }

    // ============================================
    // Project Functions
    // ============================================

    /**
     * Placeholders in the shape of the list, shown until the first projects
     * arrive: a stage heading and its cards (or rows), with the cards' own
     * markup so nothing moves when they come.
     */
    function projectsSkeleton() {
        const S = window.Skel;
        const t = S.text;
        const card = i => `
            <article class="project-card">
                <div class="project-card-head">
                    <div class="project-card-title-wrap">
                        <h3 class="project-card-title">${t(S.width(i, 0.95))}</h3>
                        <p class="project-card-company">${t(S.width(i + 3, 0.6))}</p>
                    </div>
                </div>
                <div class="project-card-bottom">
                    <div class="project-card-foot">
                        <div class="project-stat project-stat--budget"><span class="project-stat-value">${t('64px')}</span></div>
                        <div class="project-stat project-stat--chance"><span class="project-stat-value">${t('40px')}</span></div>
                    </div>
                </div>
            </article>`;
        const row = i => `
            <article class="project-row">
                <div class="project-row-main">
                    <span class="project-row-title">${t(S.width(i, 0.7))}</span>
                    <span class="project-row-company">${t(S.width(i + 3, 0.45))}</span>
                </div>
                <div class="project-row-when">${t('90px')}</div>
                <span class="project-row-budget">${t('60px')}</span>
                <div class="project-row-pay"></div>
                <span class="project-row-chance">${t('32px')}</span>
                <span class="project-row-assignee"></span>
            </article>`;
        const group = (n, offset) => `
            <section class="project-group is-by-stage">
                <header class="project-group-head">
                    <div class="project-group-pill is-skel">
                        <h2 class="project-group-title">${t('76px')}</h2>
                    </div>
                </header>
                ${state.projectView === 'list'
                    ? `<div class="project-rows">${S.rows(n, i => row(i + offset))}</div>`
                    : `<div class="project-grid">${S.rows(n, i => card(i + offset))}</div>`}
            </section>`;
        return `<div class="is-skeleton" aria-busy="true">${S.label('Loading projects')}
            <div aria-hidden="true">${group(3, 0)}${group(3, 3)}</div></div>`;
    }

    async function loadProjects() {
        // The first time only: later loads keep the list until the new one is in.
        if (elements.projectsList && !elements.projectsList.children.length && window.Skel) {
            elements.projectsList.innerHTML = projectsSkeleton();
        }
        try {
            const result = await api.getProjects(
                state.projectSearchQuery,
                state.projectSortField,
                state.projectSortOrder
            );

            if (result.success) {
                state.projects = result.data;
                renderProjects(state.projects);
                loadDeletedProjects();
                if (window.CRMTimeline) window.CRMTimeline.refresh();
            } else {
                console.error('Failed to load projects:', result.error);
            }
        } catch (error) {
            console.error('Error loading projects:', error);
        }
    }

    // ---- Deleted projects ----------------------------------------------------

    // Why a project was archived (ProjectArchive::REASONS), in the order offered.
    const ARCHIVE_REASONS = [
        ['done', 'Done'], ['no_budget', 'No budget'], ['no_answer', 'No answer'], ['went_elsewhere', 'Went elsewhere'],
        ['postponed', 'Postponed'], ['not_a_fit', 'Not a fit'], ['mistake', 'Test or duplicate']
    ];

    async function loadDeletedProjects() {
        const section = document.getElementById('deletedProjects');
        if (!section) return;

        try {
            const result = await api.getDeletedProjects();
            renderDeletedProjects(result.success ? (result.data || []) : []);
        } catch (error) {
            console.error('Error loading deleted projects:', error);
        }
    }

    function renderDeletedProjects(entries) {
        const section = document.getElementById('deletedProjects');
        const list = document.getElementById('deletedProjectsList');
        const count = document.getElementById('deletedProjectsCount');

        section.hidden = entries.length === 0;
        count.textContent = String(entries.length);

        const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
        list.innerHTML = entries.map(entry => {
            // "Just now" / "Yesterday" read mid-sentence in lower case.
            const when = (entry.deleted_at ? formatDate(new Date(entry.deleted_at.replace(' ', 'T') + 'Z')) : '')
                .replace(/^(Just|Yesterday|Today)/, word => word.toLowerCase());
            const holds = [
                entry.counts.todos ? plural(entry.counts.todos, 'to-do', 'to-dos') : '',
                entry.counts.notes ? plural(entry.counts.notes, 'note', 'notes') : '',
                entry.counts.documents ? plural(entry.counts.documents, 'document', 'documents') : ''
            ].filter(Boolean).join(' · ');
            const meta = [entry.company, `Archived ${when}${entry.deleted_by_name ? ` by ${entry.deleted_by_name}` : ''}`, holds]
                .filter(Boolean).map(escapeHtml).join(' · ');

            return `
                <div class="deleted-project">
                    <div class="deleted-project-body">
                        <span class="deleted-project-name">${escapeHtml(entry.name)}</span>
                        <span class="deleted-project-meta">${meta}</span>
                    </div>
                    <select class="form-select deleted-project-reason${entry.reason ? '' : ' is-empty'}" data-deleted-reason="${entry.id}" aria-label="Why ${escapeHtml(entry.name)} was archived">
                        <option value="">Why?</option>
                        ${ARCHIVE_REASONS.map(([value, label]) => `<option value="${value}"${entry.reason === value ? ' selected' : ''}>${label}</option>`).join('')}
                    </select>
                    <button type="button" class="btn btn-secondary btn-small" data-deleted-restore="${entry.id}">Restore</button>
                    <button type="button" class="btn btn-small deleted-project-purge" data-deleted-purge="${entry.id}" data-name="${escapeHtml(entry.name)}">Delete permanently</button>
                </div>`;
        }).join('');
    }

    function bindDeletedProjects() {
        const list = document.getElementById('deletedProjectsList');
        if (!list) return;

        list.addEventListener('change', async (e) => {
            const select = e.target.closest('[data-deleted-reason]');
            if (!select) return;
            select.disabled = true;
            try {
                const result = await api.setArchiveReason(Number(select.dataset.deletedReason), select.value);
                if (!result.success) CRMDialog.alert(result.error || 'The reason could not be saved.');
                select.classList.toggle('is-empty', !select.value);
            } catch (error) {
                CRMDialog.alert('The reason could not be saved.');
            } finally {
                select.disabled = false;
            }
        });

        list.addEventListener('click', async (e) => {
            const restore = e.target.closest('[data-deleted-restore]');
            const purge = e.target.closest('[data-deleted-purge]');
            if (!restore && !purge) return;

            const button = restore || purge;
            if (purge && !(await CRMDialog.confirm(`Delete "${purge.dataset.name}" permanently?`, { text: 'Its to-dos, notes and documents are gone for good.', confirm: 'Delete', danger: true }))) {
                return;
            }

            button.disabled = true;
            try {
                const result = restore
                    ? await api.restoreProject(Number(restore.dataset.deletedRestore))
                    : await api.purgeProject(Number(purge.dataset.deletedPurge));
                if (!result.success) {
                    CRMDialog.alert(result.error || 'Something went wrong');
                    button.disabled = false;
                    return;
                }
                await loadProjects();
                if (restore && result.data && result.data.id) {
                    openProjectOverview(Number(result.data.id));
                }
            } catch (error) {
                console.error('Error with archived project:', error);
                CRMDialog.alert('Something went wrong');
                button.disabled = false;
            }
        });
    }

    /**
     * A project nobody is working on any more.
     */
    function isCompletedProject(project) {
        return (project.stage || '') === 'Complete';
    }

    function renderProjects(projects) {
        const all = projects || [];

        // Completed work is history: it sits in its own folded section under
        // the list, the way archived projects do, so the list shows what
        // still needs attention.
        const visible = all.filter(p => !isCompletedProject(p));
        const completed = all.filter(isCompletedProject);
        renderCompletedProjects(completed, visible.length === 0);

        if (visible.length === 0) {
            elements.projectsList.innerHTML = completed.length
                ? '<div class="empty-state">No open projects</div>'
                : '<div class="empty-state">No projects found</div>';
            return;
        }

        elements.projectsList.innerHTML = state.projectSortField === 'stage'
            ? renderProjectsByStage(visible)
            : state.projectSortField === 'product'
                ? renderProjectsByProduct(visible)
                : projectCollection(visible);

        bindProjectCards(elements.projectsList);
        triggerProjectDeckAnimation();
    }

    /**
     * The completed projects, folded under the list with their count - like
     * the archived ones below them. A search that finds only completed
     * projects opens the section, so its results are not hidden.
     */
    function renderCompletedProjects(completed, nothingElse) {
        const section = elements.completedProjects;
        if (!section) return;
        section.hidden = completed.length === 0;
        elements.completedProjectsCount.textContent = String(completed.length);
        elements.completedProjectsList.innerHTML = completed.length ? projectCollection(completed) : '';
        bindProjectCards(elements.completedProjectsList);
        if (completed.length && nothingElse && state.projectSearchQuery) section.open = true;
    }

    function bindProjectCards(container) {
        // Cards and rows open on click, and on Enter / Space for keyboard users.
        container.querySelectorAll('.project-card, .project-row').forEach(card => {
            const open = () => openProjectOverview(parseInt(card.dataset.id, 10));
            card.addEventListener('click', open);
            card.addEventListener('keydown', (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    open();
                }
            });
        });
    }

    /**
     * Projects under a heading per stage, in pipeline order.
     *
     * The server already returns them sorted by stage rank (In Progress first,
     * Complete last - or reversed), so grouping consecutive runs keeps that
     * order exactly; there is no second ordering here to drift out of step.
     */
    function renderProjectsByStage(projects) {
        const groups = [];
        projects.forEach(project => {
            const stage = project.stage || 'Lead';
            const last = groups[groups.length - 1];
            if (last && last.stage === stage) {
                last.items.push(project);
            } else {
                groups.push({ stage, items: [project] });
            }
        });

        return groups.map(group => {
            const stageClass = group.stage.toLowerCase().replace(/ /g, '-');
            return `
                <section class="project-group is-by-stage">
                    <header class="project-group-head">
                        <div class="project-group-pill stage-${escapeHtml(stageClass)}">
                            <h2 class="project-group-title">${escapeHtml(window.CRMFormat.stage(group.stage))}</h2>
                            <span class="project-group-count" title="${group.items.length === 1 ? '1 project' : group.items.length + ' projects'}">${group.items.length}</span>
                        </div>
                    </header>
                    ${projectCollection(group.items)}
                </section>
            `;
        }).join('');
    }

    /**
     * Projects under a heading per product, in the products' order and
     * those without one last - the server sorts them so (Project::getAll),
     * so consecutive runs are the groups, as by stage.
     */
    function renderProjectsByProduct(projects) {
        const groups = [];
        projects.forEach(project => {
            const product = project.product || '';
            const last = groups[groups.length - 1];
            if (last && last.product === product) {
                last.items.push(project);
            } else {
                groups.push({ product, items: [project] });
            }
        });

        return groups.map(group => `
                <section class="project-group is-by-product">
                    <header class="project-group-head">
                        <div class="project-group-pill is-product"${group.product ? ` data-product="${escapeHtml(group.product)}"` : ''}>
                            <h2 class="project-group-title">${escapeHtml(group.product || 'No product')}</h2>
                            <span class="project-group-count" title="${group.items.length === 1 ? '1 project' : group.items.length + ' projects'}">${group.items.length}</span>
                        </div>
                    </header>
                    ${projectCollection(group.items)}
                </section>
            `).join('');
    }

    /** The Stage / Product switch shows which grouping is on; neither for another order. */
    function syncProjectGroupSwitch() {
        document.querySelectorAll('[data-project-group]').forEach(btn => {
            const on = btn.dataset.projectGroup === state.projectSortField;
            btn.classList.toggle('active', on);
            btn.setAttribute('aria-pressed', String(on));
        });
    }

    /** A project's product as a small chip, or nothing. */
    function productChip(product) {
        return product ? `<span class="product-chip" data-product="${escapeHtml(product)}">${escapeHtml(product)}</span>` : '';
    }

    /**
     * Where a project has no product yet: a dashed gold chip that says it is
     * missing; a click edits the project with the product field ready.
     * The same chip in the meeting and Claude windows (meeting.js).
     */
    const PRODUCT_MISSING = '<button type="button" class="product-missing" data-product-missing title="No product yet - pick one">No product</button>';

    /**
     * The small tag after a project's title: its product, short ("WS"), the
     * full name in the tooltip - or, while the projects are grouped by
     * product, its stage, as the group heading names the product already.
     */
    /** Whose project, while both organisations are in view: the association's carry "DA", in the line of marks under the name. */
    function entityMark(project) {
        return window.CRMScope ? window.CRMScope.chip(project.entity) : '';
    }

    /**
     * Under a project's name, where the customer used to stand (the name
     * mostly says what it is about): its product in full - or, with the
     * list grouped by product, its stage.
     */
    function titleTag(project) {
        if (state.projectSortField === 'product') {
            const stage = project.stage || 'Lead';
            return `<span class="title-tag is-stage stage-${escapeHtml(stage.toLowerCase().replace(/ /g, '-'))}">${escapeHtml(window.CRMFormat.stage(stage))}</span>`;
        }
        if (!project.product) return '';
        return `<span class="title-tag" data-product="${escapeHtml(project.product)}">${escapeHtml(project.product)}</span>`;
    }

    /** Claude's mark, as the sidebar draws it (index.php): read from there, kept in one place. */
    function claudeLogo() {
        if (claudeLogo.path === undefined) {
            const path = document.querySelector('.nav-icon--claude path');
            claudeLogo.path = path ? path.getAttribute('d') : '';
        }
        return claudeLogo.path
            ? `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${claudeLogo.path}"/></svg>`
            : '';
    }

    /**
     * What Claude has waiting on a project, as one small chip: its mark and
     * "NEW" for a project it proposed, its mark and how many for changes it
     * proposes to one that exists. Deciding happens in the project's sheet.
     */
    function claudeChip(project) {
        if (project.review_status === 'pending') {
            return `<span class="claude-chip" title="Proposed by Claude - not accepted yet">${claudeLogo()}<span>NEW</span></span>`;
        }
        const count = Array.isArray(project.pending_changes) ? project.pending_changes.length : 0;
        if (count === 0) return '';
        const words = count === 1 ? 'a change' : count + ' changes';
        return `<span class="claude-chip" title="Claude proposes ${words} here - open it to accept or reject" aria-label="Claude proposes ${words}">${claudeLogo()}<span>${count}</span></span>`;
    }

    /** The line under the name: the tag, whose project it is, Claude's chip; nothing when there is none of them. */
    function projectSubline(project) {
        const parts = titleTag(project) + entityMark(project) + claudeChip(project);
        return parts ? `<p class="project-card-sub">${parts}</p>` : '';
    }

    /** Projects as cards in a grid, or as rows of one list - per state.projectView. */
    function projectCollection(projects) {
        return state.projectView === 'list'
            ? `<div class="project-rows">${projects.map(createProjectRow).join('')}</div>`
            : `<div class="project-grid">${projects.map(createProjectCard).join('')}</div>`;
    }

    /** Switch between cards and the list, and keep the choice for this account. */
    function setProjectView(view) {
        const next = view === 'list' ? 'list' : 'cards';
        if (next === state.projectView) {
            return;
        }
        state.projectView = next;
        document.querySelectorAll('[data-project-view-btn]').forEach(btn => {
            const on = btn.dataset.projectViewBtn === next;
            btn.classList.toggle('active', on);
            btn.setAttribute('aria-pressed', String(on));
        });
        if (elements.projectsView) {
            elements.projectsView.dataset.projectView = next;
        }
        renderProjects(state.projects);

        fetch('api/profile.php?action=pref', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
            body: JSON.stringify({ name: 'project_view', value: next })
        }).catch(error => console.error('Could not save the project view:', error));
    }

    function triggerProjectDeckAnimation() {
        if (!elements.projectsList) {
            return;
        }

        const cards = elements.projectsList.querySelectorAll('.project-card');
        if (!cards || cards.length === 0) {
            return;
        }

        cards.forEach((card, index) => {
            card.style.setProperty('--deck-order', Math.min(index, 18));
            card.classList.remove('project-card--deck-enter');
        });

        // Reflow ensures animation restarts consistently after fast filter updates.
        void elements.projectsList.offsetWidth;

        requestAnimationFrame(() => {
            cards.forEach((card) => {
                card.classList.add('project-card--deck-enter');
            });
        });
    }

    /**
     * A project's budget exactly as entered: "18.000 – 24.000 €" for a range,
     * "26.000 €" for a fixed amount, '' when unknown. Cents only when there
     * are any. Shared by the card and the detail view, so both always agree.
     */
    function formatProjectValue(project) {
        const toNumber = (value) => (value === null || value === '' || value === undefined)
            ? null
            : parseFloat(value);

        const min = toNumber(project.budget_min);
        const max = toNumber(project.budget_max);

        if (min === null && max === null) return '';
        if ((min || 0) === 0 && (max || 0) === 0) return '';
        return window.CRMFormat.amountRange(min, max);
    }

    /**
     * When a project runs, as one quiet line: the span on the left, how it
     * stands on the right - "Aug 17 – Sep 26     5 days overdue". Dates as
     * everywhere (format.js): the year only when it is not this one; a lone
     * date says which it is ("From Nov 13", "Until Nov 27"). Kept below the budget
     * in weight - it is reference, not the headline. The status only takes a
     * colour when it needs attention: overdue, or a week or less to go.
     */
    function projectTimelineMarkup(project, isComplete) {
        const parse = (value) => {
            if (!value) return null;
            const date = new Date(value + 'T00:00:00');
            return isNaN(date.getTime()) ? null : date;
        };
        const DAY = 86400000;
        const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

        const start = parse(project.start_date);
        const end = parse(project.estimated_completion);
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const late = !isComplete && end && end < today;

        // "Sep 1 – Nov 13", "From Nov 13", "Until Nov 27" (format.js).
        let span;
        if (start && end) {
            span = start.getTime() === end.getTime()
                ? window.CRMFormat.date(end)
                : window.CRMFormat.dateRange(start, end);
        } else if (start || end) {
            span = window.CRMFormat.dateRange(start, end);
        } else {
            span = 'No dates yet';
        }

        let status = '';
        if (isComplete) {
            status = '<span class="project-when-status is-done">Completed</span>';
        } else if (late) {
            status = `<span class="project-when-status is-late">${plural(Math.round((today - end) / DAY), 'day')} overdue</span>`;
        } else if (start && start > today) {
            status = `<span class="project-when-status">starts in ${plural(Math.round((start - today) / DAY), 'day')}</span>`;
        } else if (end) {
            const left = Math.round((end - today) / DAY);
            status = left === 0
                ? '<span class="project-when-status is-soon">ends today</span>'
                : `<span class="project-when-status${left <= 7 ? ' is-soon' : ''}">${plural(left, 'day')} left</span>`;
        }

        return `
            <p class="project-when">
                <span class="project-when-span${start || end ? '' : ' is-empty'}">${escapeHtml(span)}</span>
                ${status}
            </p>`;
    }

    /**
     * One project, as a card: what it is, for whom and who has it on top;
     * budget and chance at the foot (no dates: they are in the sheet), and with expected
     * payments, a thin bar of what is paid under them. The description,
     * notes, contacts and the rest live in the detail view.
     */
    function createProjectCard(project) {
        const stageLabel = project.stage || 'Lead';
        const stageClass = stageLabel.toLowerCase().replace(/ /g, '-');
        const isComplete = stageClass === 'complete';

        const value = formatProjectValue(project);

        const chanceRaw = project.success_chance !== null && project.success_chance !== ''
            ? parseFloat(project.success_chance)
            : null;
        const chance = Number.isFinite(chanceRaw) ? Math.round(Math.max(0, Math.min(100, chanceRaw))) : null;

        const isProposed = project.review_status === 'pending';

        const budgetStat = `
            <div class="project-stat project-stat--budget">
                <span class="project-stat-value${value ? '' : ' is-empty'}" title="${escapeHtml(value ? 'Budget ' + value : 'No budget set')}">${escapeHtml(value || 'No budget')}${window.ProjectPayments ? window.ProjectPayments.overBudgetMark(project) : ''}</span>
            </div>`;
        // A finished project has no chance left to estimate.
        const chanceStat = chance !== null && !isComplete ? `
            <div class="project-stat project-stat--chance">
                <span class="project-stat-value" title="${chance}% chance"><span class="project-chance-ring" style="--chance:${chance}" aria-hidden="true"></span>${chance}%</span>
            </div>` : '';

        return `
            <article class="project-card stage-${escapeHtml(stageClass)}${isProposed ? ' is-proposed' : ''}" data-id="${project.id}" tabindex="0" role="button"
                     aria-label="${escapeHtml(project.name)}">
                <div class="project-card-head">
                    <div class="project-card-title-wrap">
                        <h3 class="project-card-title">${escapeHtml(project.name)}</h3>
                        ${projectSubline(project)}
                    </div>
                    ${claudeSlot(project)}
                </div>
                <div class="project-card-bottom">
                    <div class="project-card-foot">
                        ${state.projectSortField === 'stage' || state.projectSortField === 'product' ? '' : `<span class="project-stage-badge stage-${escapeHtml(stageClass)}">${escapeHtml(window.CRMFormat.stage(stageLabel))}</span>`}
                        ${budgetStat}
                        ${chanceStat}
                    </div>
                    ${window.ProjectPayments ? window.ProjectPayments.cardSummary(project) : ''}
                </div>
            </article>
        `;
    }

    /**
     * One project as a row of the list view: name and company, when it
     * ends, budget, what is still open, chance, and who has it - the same
     * facts as the card, side by side. The row opens the project sheet.
     */
    function createProjectRow(project) {
        const stageClass = (project.stage || 'Lead').toLowerCase().replace(/ /g, '-');
        const isComplete = stageClass === 'complete';
        const value = formatProjectValue(project);
        const chanceRaw = project.success_chance !== null && project.success_chance !== ''
            ? parseFloat(project.success_chance)
            : null;
        const chance = Number.isFinite(chanceRaw) ? Math.round(Math.max(0, Math.min(100, chanceRaw))) : null;
        const isProposed = project.review_status === 'pending';

        return `
            <article class="project-row${isProposed ? ' is-proposed' : ''}" data-id="${project.id}" tabindex="0" role="button"
                     aria-label="${escapeHtml(project.name)}">
                <div class="project-row-main">
                    <span class="project-row-title">${escapeHtml(project.name)}</span>${titleTag(project)}${entityMark(project)}${claudeChip(project)}
                </div>
                <div class="project-row-when">${projectTimelineMarkup(project, isComplete)}</div>
                <span class="project-row-budget${value ? '' : ' is-empty'}">${escapeHtml(value || 'No budget')}${window.ProjectPayments ? window.ProjectPayments.overBudgetMark(project) : ''}</span>
                <div class="project-row-pay">${window.ProjectPayments ? window.ProjectPayments.cardSummary(project) : ''}</div>
                <span class="project-row-chance">${chance !== null && !isComplete
                    ? `<span class="project-chance-ring" style="--chance:${chance}" aria-hidden="true"></span>${chance}%`
                    : ''}</span>
                <span class="project-row-assignee">${claudeSlot(project)}</span>
            </article>
        `;
    }

    /**
     * The assignee in a card's corner. With the meeting assistant on, a
     * Claude button lies over it and shows on hover (meeting.js), to tell
     * Claude what to change on just this project.
     */
    function claudeSlot(project) {
        const chip = assigneeChip(project);
        const button = window.CRMMeeting ? window.CRMMeeting.cardButton(project) : '';
        if (!button) return chip;
        return `<span class="project-card-assignee${chip ? '' : ' is-empty'}">${chip}${button}</span>`;
    }

    async function deleteProject(reason) {
        try {
            const result = await api.deleteProject(state.editingProjectId, reason);

            if (result.success) {
                state.editingProjectId = null;
                loadProjects();
                refreshHome();
            } else {
                CRMDialog.alert('Error: ' + result.error);
            }
        } catch (error) {
            console.error('Error archiving project:', error);
            CRMDialog.alert('An error occurred while archiving the project');
        }
    }

    /**
     * Open a project's sheet. { edit: true } opens it straight in edit mode;
     * with { closeAfterEdit: true } saving or cancelling then closes it again,
     * for callers that only open it to change something (the meeting).
     */
    /** The product select, once the edit form shows. */
    function focusProjectProduct() {
        requestAnimationFrame(() => {
            const select = document.getElementById('projectEditProduct');
            if (select) select.focus();
        });
    }

    async function openProjectOverview(projectId, { edit = false, closeAfterEdit = false, focus = null } = {}) {
        try {
            state.projectDraft = null;
            state.viewingProjectId = projectId;
            state.projectCloseAfterEdit = closeAfterEdit;

            // Ensure contacts are loaded for autocomplete
            if (!state.contacts || state.contacts.length === 0) {
                await loadAllContacts();
            }

            const [projectResult, contactsResult, tagsResult, notesResult, todosResult] = await Promise.all([
                api.getProject(projectId),
                api.getProjectContacts(projectId),
                api.getProjectTags(projectId),
                api.getProjectNotes(projectId),
                api.getTodos({ project_id: projectId, status: 'all' })
            ]);

            if (projectResult.success) {
                state.viewingProject = projectResult.data;
                renderProjectOverview(
                    projectResult.data,
                    contactsResult.data || [],
                    tagsResult.data || [],
                    notesResult.success ? (notesResult.data || []) : [],
                    todosResult.success ? (todosResult.data || []) : []
                );
                // Appointments linked to the project (team calendar, if allowed)
                if (window.CRMCalendar && window.CRMCalendar.renderLinked) {
                    window.CRMCalendar.renderLinked('project', projectId, document.getElementById('projectAppointments'));
                }
                elements.projectOverviewModal.classList.add('active');
                if (edit) enterProjectEdit();
                if (edit && focus === 'product') focusProjectProduct();
            } else {
                CRMDialog.alert('Error: ' + projectResult.error);
            }
        } catch (error) {
            console.error('Error opening project overview:', error);
            CRMDialog.alert('An error occurred while loading the project');
        }
    }

    /**
     * Whose project it is, as its chip in front of the company (the name in
     * the chip's tooltip) - and whether this person may only read it: then
     * the sheet shows everything and offers no way to change it (the server
     * refuses the changes either way, see includes/Rights.php).
     */
    function renderProjectEntity(project) {
        const Scope = window.CRMScope;
        const chip = document.getElementById('projectOverviewEntity');
        const note = document.getElementById('projectOverviewReadOnly');
        const readOnly = !!(Scope && project && !Scope.canWriteProject(project));
        elements.projectOverviewModal.classList.toggle('is-readonly', readOnly);
        if (note) note.hidden = !readOnly;
        if (!chip) return;
        const known = Scope && project && Scope.name(project.entity);
        // Worth showing while there is more than one organisation to tell apart.
        chip.hidden = !known || Scope.entities.length < 2;
        chip.innerHTML = known ? Scope.chip(project.entity, true) : '';
    }

    /**
     * A project's sheet shows what the project has. A section with nothing
     * in it yet (contacts, to-dos, appointments, documents, notes) stays out
     * of the way while reading and is offered in one line at the end of the
     * sheet instead; choosing it there brings it back, ready to add to.
     * Editing and a new project show every section, as before.
     */
    let projectSectionWatch = null;
    const ICON_PLUS_SMALL = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';

    function syncProjectSections() {
        const modal = elements.projectOverviewModal;
        const bar = document.getElementById('projectAddBar');
        if (!modal || !bar) return;

        const sections = Array.from(modal.querySelectorAll('[data-empty-section]'));
        const lists = sections.map(section => document.getElementById(section.getAttribute('data-empty-list')));

        // The lists fill in their own time (documents, appointments): follow them.
        if (!projectSectionWatch && window.MutationObserver) {
            projectSectionWatch = new MutationObserver(syncProjectSections);
            lists.forEach(list => { if (list) projectSectionWatch.observe(list, { childList: true }); });
        }

        const offers = [];
        sections.forEach((section, i) => {
            const list = lists[i];
            const empty = !!list && Array.from(list.children).every(child => child.matches('.empty-hint, .tcal-linked-empty'));
            const tucked = empty && !section.hasAttribute('data-shown');
            section.classList.toggle('is-tucked', tucked);
            // Only offered where something can be added (appointments need the right to).
            const add = section.querySelector('.ov-add-btn');
            if (tucked && !(add && add.hidden)) {
                offers.push(`<button type="button" class="ov-add-btn" data-add-section="${escapeHtml(list.id)}">${ICON_PLUS_SMALL}${escapeHtml(section.getAttribute('data-empty-section'))}</button>`);
            }
        });
        const html = offers.join('');
        if (bar.innerHTML !== html) bar.innerHTML = html;
        bar.hidden = offers.length === 0;
    }

    /** A sheet opened afresh: every empty section tucked away again. */
    function resetProjectSections() {
        elements.projectOverviewModal.querySelectorAll('[data-empty-section][data-shown]')
            .forEach(section => section.removeAttribute('data-shown'));
        syncProjectSections();
    }

    function bindProjectSections() {
        const bar = document.getElementById('projectAddBar');
        if (!bar) return;
        bar.addEventListener('click', event => {
            const button = event.target.closest('[data-add-section]');
            if (!button) return;
            const list = document.getElementById(button.getAttribute('data-add-section'));
            const section = list && list.closest('[data-empty-section]');
            if (!section) return;
            section.setAttribute('data-shown', '');
            syncProjectSections();
            section.scrollIntoView({ block: 'center', behavior: 'smooth' });
            // Straight to adding: the section's own button does what it always did.
            const add = section.querySelector('.ov-add-btn:not([hidden])');
            if (add) add.click();
        });
    }

    function renderProjectOverview(project, contacts, tags, notes = [], todos = []) {
        elements.projectOverviewName.textContent = project.name;
        renderProjectEntity(project);
        elements.projectOverviewCompany.innerHTML = companyLinks(project);
        setEditedLine(elements.projectOverviewEdited, project);
        setAssigneeControl(elements.projectOverviewAssignee, 'project', project);

        // Format dates as absolute dates
        setDetailValue(elements.projectOverviewStartDate, project.start_date
            ? window.CRMFormat.date(project.start_date)
            : '');
        // The stage as a chip in its colour, like the product next to it.
        if (elements.projectOverviewStage) {
            const stage = project.stage || 'Lead';
            const stageKey = String(stage).toLowerCase().replace(/ /g, '-');
            elements.projectOverviewStage.innerHTML = `<span class="product-chip stage-chip" data-stage="${escapeHtml(stageKey)}">${escapeHtml(window.CRMFormat.stage(stage))}</span>`;
            elements.projectOverviewStage.classList.remove('detail-empty');
        }
        const productView = document.getElementById('projectOverviewProduct');
        if (productView) {
            productView.innerHTML = project.product ? productChip(project.product) : PRODUCT_MISSING;
            const missing = productView.querySelector('[data-product-missing]');
            if (missing) missing.addEventListener('click', () => {
                enterProjectEdit();
                focusProjectProduct();
            });
        }

        // Same exact figures as the card. Both zero means "not decided yet".
        const ovBMin = (project.budget_min !== null && project.budget_min !== '' && project.budget_min !== undefined) ? parseFloat(project.budget_min) : null;
        const ovBMax = (project.budget_max !== null && project.budget_max !== '' && project.budget_max !== undefined) ? parseFloat(project.budget_max) : null;
        setDetailValue(elements.projectOverviewBudget, (ovBMin === null && ovBMax === null)
            ? ''
            : (formatProjectValue(project) || 'Undetermined'));
        if (window.ProjectPayments) {
            window.ProjectPayments.renderView(project, elements.projectOverviewPayments, elements.projectOverviewPaymentsList);
            loadProjectInvoices(project);
        }

        setDetailValue(elements.projectOverviewSuccessChance, project.success_chance ? `${project.success_chance}%` : '');
        setDetailValue(elements.projectOverviewEstCompletion, project.estimated_completion
            ? window.CRMFormat.date(project.estimated_completion)
            : '');
        setDetailValue(elements.projectOverviewDescription, project.description);

        // How its chance and stage developed (project-history.js)
        if (window.ProjectHistory) {
            window.ProjectHistory.load(project.id, document.getElementById('projectHistorySection'));
        }

        // Claude's summary of the description and notes, written again when
        // either changed since (project-summary.js)
        if (window.CRMProjectSummary) {
            window.CRMProjectSummary.show(project.id);
        }

        // What Claude proposes about this project, if anything
        if (window.CRMReview) {
            window.CRMReview.renderRecordPanel('project', project.id, document.getElementById('projectOverviewReview'));
        }

        // Render tags
        renderProjectTags(tags);

        // Render contacts
        renderProjectContacts(contacts);

        // Render to-dos
        renderProjectTodos(todos);

        // The files attached to this project (documents.js)
        if (window.ProjectDocuments) {
            window.ProjectDocuments.load(project.id, project.name);
        }

        // Render notes
        renderProjectNotesTimeline(notes);

        resetProjectSections();
    }

    function renderProjectTags(tags) {
        // What is already on the project is not suggested again.
        state.viewingProjectTagIds = new Set((tags || []).map(tag => Number(tag.id)));

        if (!tags || tags.length === 0) {
            elements.projectTags.innerHTML = '<p class="empty-hint">No tags yet</p>';
            return;
        }

        const html = tags.map(tag => `
            <span class="tag" style="--tag-color: ${escapeHtml(tag.color)}">
                ${escapeHtml(tag.name)}
                <button class="tag-remove" data-remove-tag="${tag.id}" title="Remove tag">&times;</button>
            </span>
        `).join('');

        elements.projectTags.innerHTML = html;
    }

    function renderProjectContacts(contacts) {
        state.viewingProjectContactIds = new Set((contacts || []).map(contact => Number(contact.id)));

        if (!contacts || contacts.length === 0) {
            elements.projectContacts.innerHTML = '<p class="empty-hint">No contacts yet</p>';
            return;
        }

        // Small chips side by side; the company is in the tooltip.
        const html = contacts.map(contact => `
            <span class="pcontact-chip" data-open-contact="${contact.id}" title="${escapeHtml(contact.company ? `${contact.name} · ${contact.company}` : contact.name)}">
                <button type="button" class="pcontact-name" data-open-contact="${contact.id}">${escapeHtml(contact.name)}</button>
                <button type="button" class="pcontact-remove" data-remove-contact="${contact.id}" title="Remove contact" aria-label="Remove ${escapeHtml(contact.name)}">&times;</button>
            </span>
        `).join('');

        elements.projectContacts.innerHTML = html;
    }

    /**
     * The "Add" button of a section head opens a search field under it; the
     * field is the whole add form - pick a suggestion or press Enter.
     */
    function openProjectPicker(picker, button, input) {
        if (!picker) return;
        picker.hidden = false;
        if (button) button.setAttribute('aria-expanded', 'true');
        if (input) input.focus();
    }

    function closeProjectPicker(picker, button, input, suggestions) {
        if (!picker) return;
        picker.hidden = true;
        if (button) button.setAttribute('aria-expanded', 'false');
        if (input) input.value = '';
        if (suggestions) suggestions.style.display = 'none';
    }

    function closeProjectPickers() {
        closeProjectPicker(elements.projectTagPicker, elements.addProjectTagBtn,
            elements.newProjectTagInput, elements.projectTagSuggestions);
        closeProjectPicker(elements.projectContactPicker, elements.addProjectContactBtn,
            elements.newProjectContactInput, elements.projectContactSuggestions);
    }

    async function loadProjectNotes(projectId) {
        if (!elements.projectNotesTimeline) {
            return;
        }

        try {
            const result = await api.getProjectNotes(projectId);
            if (result.success) {
                renderProjectNotesTimeline(result.data || []);
            } else {
                renderProjectNotesTimeline([]);
            }
        } catch (error) {
            console.error('Error loading project notes:', error);
        }
    }

    /** How many notes the project sheet shows before "Show older notes". */
    const PROJECT_NOTES_SHOWN = 3;

    function renderProjectNotesTimeline(notes) {
        if (!elements.projectNotesTimeline) {
            return;
        }

        if (!notes || notes.length === 0) {
            elements.projectNotesTimeline.innerHTML = '<p class="empty-hint">No notes yet</p>';
            return;
        }

        // Newest first. Proposed notes always show, so their decision is
        // never hidden behind "Show older notes".
        let hiddenCount = 0;
        let html = '';
        notes.forEach((note, index) => {
            const formattedDate = formatDate(window.CRMFormat.toDate(note.created_at));

            const isProposed = note.review_status === 'pending';
            const isHidden = !state.showAllProjectNotes && index >= PROJECT_NOTES_SHOWN && !isProposed;
            if (isHidden) {
                hiddenCount++;
                return;
            }

            html += `
                <div class="note-item${isProposed ? ' is-proposed' : ''}">
                    <div class="note-header">
                        <span class="note-date">${formattedDate}</span>
                        ${byLine(note.author_name, note.author_id)}
                        ${isProposed ? reviewPill(note, 'project_note', note.id) : ''}
                        <button class="note-delete-btn project-note-delete-btn" data-note-id="${note.id}" title="Delete note">
                            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 7h15"/><path d="M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2"/><path d="M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12"/></svg>
                        </button>
                    </div>
                    <div class="note-content">${escapeHtml(note.content)}</div>
                    <button type="button" class="ov-link-btn note-more-btn" hidden>Show more</button>
                </div>
            `;
        });

        if (hiddenCount > 0) {
            html += `<button type="button" class="ov-link-btn notes-older-btn" data-notes-show-all>Show ${hiddenCount} older ${hiddenCount === 1 ? 'note' : 'notes'}</button>`;
        } else if (state.showAllProjectNotes && notes.length > PROJECT_NOTES_SHOWN) {
            html += '<button type="button" class="ov-link-btn notes-older-btn" data-notes-show-less>Show fewer notes</button>';
        }

        elements.projectNotesTimeline.innerHTML = html;

        // Long notes are clamped to a few lines; "Show more" only where the
        // clamp actually cut something off. Measured after layout.
        requestAnimationFrame(() => {
            elements.projectNotesTimeline.querySelectorAll('.note-item').forEach(item => {
                const content = item.querySelector('.note-content');
                const more = item.querySelector('.note-more-btn');
                if (content && more && content.scrollHeight > content.clientHeight + 1) {
                    more.hidden = false;
                }
            });
        });

        elements.projectNotesTimeline.querySelectorAll('.project-note-delete-btn').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const noteId = parseInt(btn.dataset.noteId, 10);
                await deleteProjectNote(noteId);
            });
        });
    }

    function openProjectNoteForm() {
        if (!elements.projectNoteForm) return;
        elements.projectNoteForm.hidden = false;
        if (elements.openProjectNoteFormBtn) {
            elements.openProjectNoteFormBtn.setAttribute('aria-expanded', 'true');
        }
        if (elements.newProjectNoteContent) {
            elements.newProjectNoteContent.focus();
        }
    }

    function closeProjectNoteForm() {
        if (!elements.projectNoteForm) return;
        elements.projectNoteForm.hidden = true;
        if (elements.openProjectNoteFormBtn) {
            elements.openProjectNoteFormBtn.setAttribute('aria-expanded', 'false');
        }
        if (elements.newProjectNoteContent) {
            elements.newProjectNoteContent.value = '';
        }
    }

    async function addProjectNote() {
        if (!elements.newProjectNoteContent || (!state.viewingProjectId && !state.projectDraft)) {
            return;
        }

        const content = elements.newProjectNoteContent.value.trim();
        if (!content) {
            return;
        }

        if (state.projectDraft) {
            state.projectDraft.notes.unshift({ id: draftId(), content, created_at: new Date().toISOString() });
            closeProjectNoteForm();
            renderProjectNotesTimeline(state.projectDraft.notes);
            return;
        }

        if (elements.addProjectNoteBtn) {
            elements.addProjectNoteBtn.disabled = true;
            elements.addProjectNoteBtn.innerHTML = 'Adding...';
        }

        try {
            const result = await api.createProjectNote(state.viewingProjectId, content);
            if (result.success) {
                closeProjectNoteForm();
                await loadProjectNotes(state.viewingProjectId);
                if (window.CRMProjectSummary) window.CRMProjectSummary.show(state.viewingProjectId);
            } else {
                CRMDialog.alert(result.error || 'Error adding note');
            }
        } catch (error) {
            console.error('Error adding project note:', error);
            CRMDialog.alert('Error adding note');
        } finally {
            if (elements.addProjectNoteBtn) {
                elements.addProjectNoteBtn.disabled = false;
                elements.addProjectNoteBtn.innerHTML = 'Add Note';
            }
        }
    }

    async function deleteProjectNote(noteId) {
        if (state.projectDraft) {
            state.projectDraft.notes = state.projectDraft.notes.filter(note => note.id !== noteId);
            renderProjectNotesTimeline(state.projectDraft.notes);
            return;
        }

        if (!(await CRMDialog.confirm('Delete this note?', { confirm: 'Delete', danger: true }))) {
            return;
        }

        try {
            const result = await api.deleteProjectNote(noteId);
            if (result.success) {
                if (state.viewingProjectId) {
                    await loadProjectNotes(state.viewingProjectId);
                    if (window.CRMProjectSummary) window.CRMProjectSummary.show(state.viewingProjectId);
                }
            } else {
                CRMDialog.alert(result.error || 'Error deleting note');
            }
        } catch (error) {
            console.error('Error deleting project note:', error);
            CRMDialog.alert('Error deleting note');
        }
    }

    function closeProjectOverview() {
        if (window.CRMProjectSummary) window.CRMProjectSummary.show(null);
        state.projectDraft = null;
        state.projectCloseAfterEdit = false;
        elements.projectOverviewModal.classList.remove('active');
        exitProjectEdit();
        elements.projectOverviewModal.classList.remove('is-new');
        closeProjectPickers();
        closeProjectNoteForm();
        state.viewingProjectId = null;
        state.viewingProject = null;
        state.expandedProjectTodos.clear();
        state.showAllProjectNotes = false;
        state.showCompletedProjectTodos = false;

        if (elements.projectNotesTimeline) {
            elements.projectNotesTimeline.innerHTML = '';
        }

        if (elements.projectTodosList) {
            elements.projectTodosList.innerHTML = '';
        }

        if (window.ProjectDocuments) {
            window.ProjectDocuments.reset();
        }
    }

    /**
     * A contact chip in the project sheet opens that contact. The contact
     * sheet takes the project sheet's place; its related projects lead back.
     */
    function openContactFromProject(contactId) {
        if (!Number.isInteger(contactId)) return;
        closeProjectOverview();
        openOverviewModal(contactId);
    }

    // ---- Editing a project in place ----------------------------------------

    function isEditingProject() {
        return elements.projectOverviewModal.classList.contains('is-editing');
    }

    function enterProjectEdit() {
        const project = state.viewingProject;
        if (!project) return;
        // A project this person may only read stays as it is.
        if (window.CRMScope && !window.CRMScope.canWriteProject(project)) return;
        bindProjectEntityPick(project.entity || null);

        elements.projectEditName.value = project.name || '';
        state.projectEditCompanies = (project.companies || []).map(c => ({ id: Number(c.id), name: c.name }));
        elements.projectEditCompany.value = '';
        renderProjectCompanyChips();
        elements.projectEditStartDate.value = project.start_date || '';
        elements.projectEditStage.value = project.stage || 'Lead';
        document.getElementById('projectEditProduct').value = project.product || '';
        elements.projectEditBudgetMin.value = window.CRMAmount ? window.CRMAmount.format(project.budget_min) : (project.budget_min ?? '');
        elements.projectEditBudgetMax.value = window.CRMAmount ? window.CRMAmount.format(project.budget_max) : (project.budget_max ?? '');
        elements.projectEditSuccessChance.value = project.success_chance ?? '';
        elements.projectEditEstCompletion.value = project.estimated_completion || '';
        elements.projectEditDescription.value = project.description || '';
        if (window.ProjectPayments) {
            window.ProjectPayments.edit(project);
        }

        elements.projectOverviewModal.querySelectorAll('.is-invalid').forEach(node => node.classList.remove('is-invalid'));
        elements.saveProjectEditBtn.textContent = 'Save';
        elements.projectOverviewModal.classList.add('is-editing');
        elements.projectEditName.focus();
    }

    /** The "whose project" choice of the sheet being edited (scope.js). */
    function bindProjectEntityPick(selected) {
        const box = document.getElementById('projectEditEntity');
        state.projectEntityPick = null;
        if (!box || !window.CRMScope) return;
        if (window.CRMScope.entities.length < 2) {
            box.hidden = true;
            return;
        }
        state.projectEntityPick = window.CRMScope.pick(box, selected);
    }

    function isNewProject() {
        return elements.projectOverviewModal.classList.contains('is-new');
    }

    /**
     * Click a value in a sheet to change it: the sheet turns to editing with
     * that value's field in focus - no trip to the Edit button first. Links
     * and buttons inside a value keep doing what they do, and selecting text
     * to copy it does not count as a click.
     */
    function bindClickToEdit(modal, editButton, isEditing, enter) {
        const content = modal && modal.querySelector('.modal-content');
        if (!content || !editButton) return;

        content.addEventListener('click', async (e) => {
            if (isEditing() || modal.classList.contains('is-new')) return;
            if (editButton.disabled || editButton.offsetParent === null) return;
            if (e.target.closest('a, button, input, select, textarea, label')) return;
            if (String(window.getSelection ? window.getSelection() : '').trim()) return;

            const value = e.target.closest('[data-ov="view"]');
            if (!value || !content.contains(value)) return;

            // The value's field is the next sibling meant for editing.
            let field = value.nextElementSibling;
            while (field && field.getAttribute('data-ov') !== 'edit') {
                field = field.nextElementSibling;
            }
            if (!field) return;
            const input = field.matches('input, select, textarea')
                ? field
                : field.querySelector('input, select, textarea');
            if (!input) return;

            await enter();
            if (!isEditing()) return;
            input.focus();
            if (input.matches('input[type="text"], input:not([type]), textarea')) {
                input.setSelectionRange(input.value.length, input.value.length);
            }
        });
    }

    /**
     * A new project: the sheet in edit mode with empty fields. Tags, contacts,
     * to-dos, documents and notes belong to a saved project, so they appear
     * once it has been created.
     */
    function openNewProject() {
        if (elements.projectOverviewModal.classList.contains('active')) {
            closeProjectOverview();
        }

        state.viewingProjectId = null;
        state.viewingProject = null;
        if (window.CRMProjectSummary) window.CRMProjectSummary.show(null);
        state.projectDraft = { tags: [], contacts: [], notes: [], todos: [] };
        state.expandedProjectTodos.clear();
        if (window.ProjectDocuments) {
            window.ProjectDocuments.startDraft();
        }
        if (!state.contacts || state.contacts.length === 0) {
            loadAllContacts();
        }

        elements.projectOverviewName.textContent = 'New Project';
        renderProjectEntity(null);
        // The organisation in view; with both in view it has to be chosen.
        bindProjectEntityPick(window.CRMScope ? window.CRMScope.defaultEntity() : null);
        setEditedLine(elements.projectOverviewEdited, null);
        // No record id yet: choosing someone only marks the sheet;
        // saveProjectEdit() applies it once the project exists.
        elements.projectOverviewAssignee.innerHTML = assigneeControl('project', null);
        elements.projectOverviewAssignee.style.display = '';
        closeProjectPickers();
        closeProjectNoteForm();
        renderProjectTags([]);
        renderProjectContacts([]);
        renderDraftProjectTodos();
        renderProjectNotesTimeline([]);
        const review = document.getElementById('projectOverviewReview');
        if (review) review.hidden = true;

        state.projectEditCompanies = [];
        renderProjectCompanyChips();
        [elements.projectEditName, elements.projectEditCompany, elements.projectEditBudgetMin,
         elements.projectEditBudgetMax, elements.projectEditSuccessChance,
         elements.projectEditEstCompletion, elements.projectEditDescription].forEach(input => { input.value = ''; });
        elements.projectEditStartDate.value = new Date().toISOString().split('T')[0];
        elements.projectEditStage.value = 'Lead';
        document.getElementById('projectEditProduct').value = '';
        if (window.ProjectPayments) {
            window.ProjectPayments.edit(null);
        }

        elements.projectOverviewModal.querySelectorAll('.is-invalid').forEach(node => node.classList.remove('is-invalid'));
        elements.saveProjectEditBtn.textContent = 'Create project';
        elements.projectOverviewModal.classList.add('active', 'is-editing', 'is-new');
        elements.projectOverviewModal.querySelector('.modal-body').scrollTop = 0;
        elements.projectEditName.focus();
    }

    /** Cancel leaves edit mode; for a project not yet created, it closes the sheet. */
    function cancelProjectEdit() {
        if (isNewProject() || state.projectCloseAfterEdit) {
            closeProjectOverview();
        } else {
            exitProjectEdit();
        }
    }

    function exitProjectEdit() {
        elements.projectOverviewModal.classList.remove('is-editing');
        if (elements.projectEditCompanySuggestions) {
            elements.projectEditCompanySuggestions.classList.remove('visible');
        }
    }

    async function saveProjectEdit() {
        const creating = isNewProject();
        const projectId = state.viewingProjectId;
        if (!isEditingProject() || (!creating && !projectId)) return;

        // The same three fields the server insists on.
        const required = [elements.projectEditName, elements.projectEditStartDate, elements.projectEditDescription];
        const missing = required.filter(input => !input.value.trim());
        required.forEach(input => input.classList.toggle('is-invalid', missing.includes(input)));
        if (missing.length > 0) {
            missing[0].focus();
            return;
        }

        // Whose project: has to be said, with more than one to choose from.
        const entity = state.projectEntityPick ? state.projectEntityPick.get() : null;
        if (state.projectEntityPick && !entity) {
            const box = document.getElementById('projectEditEntity');
            box.classList.add('is-invalid');
            box.scrollIntoView({ block: 'center', behavior: 'smooth' });
            const first = box.querySelector('button');
            if (first) first.focus();
            return;
        }

        // Budgets as typed or pasted: "18.000", "18,000.00" and "18000" are all 18000.
        const budget = [elements.projectEditBudgetMin, elements.projectEditBudgetMax].map(input => {
            const n = window.CRMAmount ? window.CRMAmount.read(input) : (input.value === '' ? null : Number(input.value));
            input.classList.toggle('is-invalid', Number.isNaN(n) || (n !== null && n < 0));
            return n;
        });
        const badBudget = [elements.projectEditBudgetMin, elements.projectEditBudgetMax].find(input => input.classList.contains('is-invalid'));
        if (badBudget) {
            badBudget.focus();
            return;
        }

        let payments = window.ProjectPayments ? window.ProjectPayments.read() : { payments: undefined };
        if (payments.error) {
            return;
        }

        // Set to Complete just now: finished work can still be owed money,
        // so ask whether it has all come in before saving.
        const stage = elements.projectEditStage.value;
        const wasComplete = !creating && state.viewingProject && state.viewingProject.stage === 'Complete';
        const PP = window.ProjectPayments;
        if (stage === 'Complete' && !wasComplete && PP && PP.askOnComplete) {
            const draft = {
                name: elements.projectEditName.value.trim(),
                budget_min: budget[0],
                budget_max: budget[1],
                start_date: elements.projectEditStartDate.value,
                estimated_completion: elements.projectEditEstCompletion.value || null
            };
            if (PP.needsCompleteCheck(draft, payments.payments)) {
                const answer = await PP.askOnComplete(draft, payments.payments);
                if (!answer) {
                    elements.projectEditStage.focus();
                    return;
                }
                payments = answer;
            }
        }

        // A company typed but not created yet is created first, in full.
        const companies = await projectCompaniesToSave();
        if (companies === null) return;

        const data = {
            name: elements.projectEditName.value.trim(),
            start_date: elements.projectEditStartDate.value,
            description: elements.projectEditDescription.value.trim(),
            // The companies by id; the text is their names, for anything still reading it.
            companies: companies.map(c => c.id),
            company: companies.map(c => c.name).join(', ') || null,
            budget_min: budget[0],
            budget_max: budget[1],
            success_chance: elements.projectEditSuccessChance.value || null,
            stage: elements.projectEditStage.value,
            product: document.getElementById('projectEditProduct').value || null,
            estimated_completion: elements.projectEditEstCompletion.value || null,
            payments: payments.payments
        };
        if (entity) data.entity = entity;

        elements.saveProjectEditBtn.disabled = true;
        try {
            const result = creating
                ? await api.createProject(data)
                : await api.updateProject(projectId, data);
            if (result.success) {
                // A created project opens as itself, with everything added
                // to its sheet before it existed.
                const savedId = creating ? result.data.id : projectId;
                if (creating) {
                    const problems = await applyProjectDraft(Number(savedId));
                    if (problems.length > 0) {
                        CRMDialog.alert('The project was created, but not everything could be added:\n\n' + problems.join('\n'));
                    }
                }
                exitProjectEdit();
                elements.projectOverviewModal.classList.remove('is-new');
                if (window.CRMCompany) window.CRMCompany.refresh();
                loadProjects();
                refreshHome();
                // Opened only to change something: done once it is saved.
                if (!creating && state.projectCloseAfterEdit) {
                    closeProjectOverview();
                    return;
                }
                await openProjectOverview(savedId);
            } else {
                CRMDialog.alert('Error: ' + result.error);
            }
        } catch (error) {
            console.error('Error saving project:', error);
            CRMDialog.alert('An error occurred while saving the project');
        } finally {
            elements.saveProjectEditBtn.disabled = false;
        }
    }

    // ---- A project being created --------------------------------------------
    // Its sheet offers everything an existing project's does. What is added
    // before it exists is held in state.projectDraft and applied right after
    // it is created, in the order the sections appear.

    let draftSeq = 0;
    /** A temporary id for something held in a draft: negative, never a real row. */
    function draftId() {
        return -(++draftSeq);
    }

    function stageProjectTag(tagName) {
        const draft = state.projectDraft;
        const name = tagName.trim();
        if (!name || draft.tags.some(tag => tag.name.toLowerCase() === name.toLowerCase())) return;

        const existing = (state.allTags || []).find(tag => tag.name.toLowerCase() === name.toLowerCase());
        draft.tags.push(existing
            ? { id: Number(existing.id), name: existing.name, color: existing.color }
            : { id: draftId(), name, color: '#3b82f6', isNew: true });
        renderProjectTags(draft.tags);
        elements.newProjectTagInput.value = '';
        elements.projectTagSuggestions.style.display = 'none';
        elements.newProjectTagInput.focus();
    }

    function stageProjectContact(contactId) {
        const draft = state.projectDraft;
        const contact = (state.contacts || []).find(c => Number(c.id) === Number(contactId));
        if (!contact || draft.contacts.some(c => Number(c.id) === Number(contactId))) return;

        draft.contacts.push(contact);
        renderProjectContacts(draft.contacts);
        elements.newProjectContactInput.value = '';
        elements.projectContactSuggestions.style.display = 'none';
        elements.newProjectContactInput.focus();
    }

    /** A to-do made in the to-do sheet for a project not yet created. */
    function stageProjectTodo(todo) {
        if (!state.projectDraft) return;
        state.projectDraft.todos.push({ ...todo, id: draftId() });
        renderDraftProjectTodos();
    }

    /** The draft's to-dos: the project sheet's rows, minus what needs a saved to-do. */
    function renderDraftProjectTodos() {
        const container = elements.projectTodosList;
        const todos = state.projectDraft ? state.projectDraft.todos : [];
        if (!container) return;

        if (todos.length === 0) {
            container.innerHTML = '<p class="empty-hint">No open to-dos</p>';
            return;
        }

        const now = new Date();
        container.innerHTML = `<div class="ptodo-card">${todos.map(todo => {
            const dueDate = parseTodoDueDate(todo.due_date);
            const dueText = dueDate
                ? window.CRMFormat.date(dueDate)
                : '';
            const priorityMeta = getTodoPriorityMeta(todo.priority);
            return `
                <div class="ptodo ptodo-draft">
                    <div class="ptodo-row">
                        <span class="ptodo-title">${escapeHtml(todo.title)}</span>
                        <span class="ptodo-meta">
                            ${priorityMeta ? window.CRMFormat.priorityMark(priorityMeta.key) : ''}
                            ${dueText ? `<span class="todo-due">${escapeHtml(dueText)}</span>` : ''}
                            ${todo.assigned_to_name ? `<span class="ptodo-draft-assignee">${escapeHtml(todo.assigned_to_name)}</span>` : ''}
                        </span>
                        <button type="button" class="pcontact-remove" data-draft-todo-remove="${todo.id}" title="Remove to-do" aria-label="Remove ${escapeHtml(todo.title)}">&times;</button>
                    </div>
                </div>`;
        }).join('')}</div>`;
    }

    /**
     * Apply everything held for a project just created. Each part is tried
     * on its own, so one failure does not lose the rest; returns what failed.
     */
    async function applyProjectDraft(projectId) {
        const draft = state.projectDraft;
        state.projectDraft = null;
        const problems = [];
        if (!draft || !projectId) return problems;

        const attempt = async (what, fn) => {
            try {
                const result = await fn();
                if (result && result.success === false) problems.push(`${what}: ${result.error || 'failed'}`);
                return result;
            } catch (error) {
                problems.push(`${what}: ${error.message}`);
                return null;
            }
        };

        const assignSelect = elements.projectOverviewAssignee.querySelector('select.assignee-select');
        const assignTo = assignSelect ? assignSelect.value : '';
        if (assignTo) {
            await attempt('Assignment', async () => {
                const saved = await saveAssignment('project', projectId, assignTo);
                showAssignmentToast(saved.assigned_to_name);
                if (window.CRMWorkload) window.CRMWorkload.refreshBadge();
            });
        }

        for (const tag of draft.tags) {
            await attempt(`Tag "${tag.name}"`, async () => {
                let tagId = tag.id;
                if (tag.isNew) {
                    const created = await api.createTag(tag.name);
                    if (!created.success) return created;
                    tagId = created.data.id;
                }
                return api.assignProjectTag(projectId, tagId);
            });
        }
        if (draft.tags.some(tag => tag.isNew)) {
            loadAllTags();
        }

        for (const contact of draft.contacts) {
            await attempt(`Contact "${contact.name}"`, () => api.assignProjectContact(projectId, Number(contact.id)));
        }

        for (const todo of draft.todos) {
            await attempt(`To-do "${todo.title}"`, async () => {
                const created = await api.createTodo({
                    title: todo.title,
                    description: todo.description,
                    due_date: todo.due_date,
                    priority: todo.priority,
                    contact_id: null,
                    project_id: projectId
                });
                if (created.success && todo.assign_to && created.data && created.data.id) {
                    await saveAssignment('todo', created.data.id, todo.assign_to);
                }
                if (created.success && created.data && created.data.id) {
                    for (const link of todo.links || []) {
                        await attempt(`Link on "${todo.title}"`, () => api.addTodoLink(created.data.id, link.url, link.title));
                    }
                }
                return created;
            });
        }

        if (window.ProjectDocuments) {
            problems.push(...await window.ProjectDocuments.commitDraft(projectId));
        }

        // Oldest first, so they keep the order they were written in.
        for (const note of draft.notes.slice().reverse()) {
            await attempt('Note', () => api.createProjectNote(projectId, note.content));
        }

        return problems;
    }

    async function addProjectTag(tagName) {
        if (tagName && state.projectDraft) {
            stageProjectTag(tagName);
            return;
        }
        if (!tagName || !state.viewingProjectId) return;

        try {
            // First, create or get the tag
            const tagResult = await api.createTag(tagName);
            if (!tagResult.success) {
                CRMDialog.alert('Error: ' + tagResult.error);
                return;
            }

            const tag = tagResult.data;

            // Then assign it to the project
            const assignResult = await api.assignProjectTag(state.viewingProjectId, tag.id);
            if (assignResult.success) {
                const tagsResult = await api.getProjectTags(state.viewingProjectId);
                if (tagsResult.success) {
                    renderProjectTags(tagsResult.data);
                }
                elements.newProjectTagInput.value = '';
                elements.projectTagSuggestions.style.display = 'none';
                elements.newProjectTagInput.focus();
            } else {
                CRMDialog.alert('Error: ' + assignResult.error);
            }
        } catch (error) {
            console.error('Error adding tag to project:', error);
        }
    }

    async function removeProjectTag(tagId) {
        if (state.projectDraft) {
            state.projectDraft.tags = state.projectDraft.tags.filter(tag => Number(tag.id) !== tagId);
            renderProjectTags(state.projectDraft.tags);
            return;
        }
        if (!state.viewingProjectId) return;

        try {
            const result = await api.unassignProjectTag(state.viewingProjectId, tagId);
            if (result.success) {
                const tagsResult = await api.getProjectTags(state.viewingProjectId);
                if (tagsResult.success) {
                    renderProjectTags(tagsResult.data);
                }
            } else {
                CRMDialog.alert('Error: ' + result.error);
            }
        } catch (error) {
            console.error('Error removing tag from project:', error);
        }
    }

    async function addProjectContact(contactId) {
        if (contactId && state.projectDraft) {
            stageProjectContact(contactId);
            return;
        }
        if (!contactId || !state.viewingProjectId) return;

        try {
            const result = await api.assignProjectContact(state.viewingProjectId, contactId);
            if (result.success) {
                const contactsResult = await api.getProjectContacts(state.viewingProjectId);
                if (contactsResult.success) {
                    renderProjectContacts(contactsResult.data);
                }
                elements.newProjectContactInput.value = '';
                elements.projectContactSuggestions.style.display = 'none';
                elements.newProjectContactInput.focus();
            } else {
                CRMDialog.alert('Error: ' + result.error);
            }
        } catch (error) {
            console.error('Error assigning contact to project:', error);
        }
    }

    async function removeProjectContact(contactId) {
        if (state.projectDraft) {
            state.projectDraft.contacts = state.projectDraft.contacts.filter(contact => Number(contact.id) !== contactId);
            renderProjectContacts(state.projectDraft.contacts);
            return;
        }
        if (!state.viewingProjectId) return;

        try {
            const result = await api.unassignProjectContact(state.viewingProjectId, contactId);
            if (result.success) {
                const contactsResult = await api.getProjectContacts(state.viewingProjectId);
                if (contactsResult.success) {
                    renderProjectContacts(contactsResult.data);
                }
            } else {
                CRMDialog.alert('Error: ' + result.error);
            }
        } catch (error) {
            console.error('Error removing contact from project:', error);
        }
    }

    function showProjectTagSuggestions(query) {
        const lowerQuery = query.toLowerCase();
        const assigned = state.viewingProjectTagIds || new Set();
        const filtered = (state.allTags || []).filter(tag =>
            tag.name.toLowerCase().includes(lowerQuery) && !assigned.has(Number(tag.id))
        ).slice(0, 10);

        if (filtered.length === 0) {
            // Show "create new" option when no match
            elements.projectTagSuggestions.innerHTML = `
                <div class="tag-suggestion" data-tag-name="${escapeHtml(query)}">
                    <span>Create "${escapeHtml(query)}"</span>
                </div>
            `;
            elements.projectTagSuggestions.style.display = 'block';
            return;
        }

        const html = filtered.map(tag => `
            <div class="tag-suggestion" data-tag-name="${escapeHtml(tag.name)}">
                <span class="tag-color" style="background-color: ${tag.color};"></span>
                <span>${escapeHtml(tag.name)}</span>
            </div>
        `).join('');

        elements.projectTagSuggestions.innerHTML = html;
        elements.projectTagSuggestions.style.display = 'block';
    }

    function showProjectContactSuggestions(query) {
        if (!state.contacts || state.contacts.length === 0) {
            elements.projectContactSuggestions.style.display = 'none';
            return;
        }

        const lowerQuery = query.toLowerCase();
        const assigned = state.viewingProjectContactIds || new Set();
        const filtered = state.contacts.filter(contact =>
            !assigned.has(Number(contact.id)) && (
                contact.name.toLowerCase().includes(lowerQuery) ||
                (contact.company && contact.company.toLowerCase().includes(lowerQuery))
            )
        ).slice(0, 10);

        if (filtered.length === 0) {
            elements.projectContactSuggestions.style.display = 'none';
            return;
        }

        // Use data-contact-id attributes instead of inline onclick (avoids pointer-event issues)
        const html = filtered.map(contact => `
            <div class="contact-suggestion" data-contact-id="${contact.id}">
                <div class="contact-info">
                    <div class="contact-name">${escapeHtml(contact.name)}</div>
                    ${contact.company ? `<div class="contact-company">${escapeHtml(contact.company)}</div>` : ''}
                </div>
            </div>
        `).join('');

        elements.projectContactSuggestions.innerHTML = html;
        elements.projectContactSuggestions.style.display = 'block';
    }

    /** Company suggestions under a company field. */
    function showCompanySuggestions(query, box) {
        if (!box) {
            return;
        }

        const lowerQuery = query.toLowerCase();
        // Get unique companies from contacts
        const companies = [...new Set((state.contacts || [])
            .filter(c => c.company && c.company.toLowerCase().includes(lowerQuery))
            .map(c => c.company)
        )].slice(0, 10);

        if (companies.length === 0) {
            box.classList.remove('visible');
            return;
        }

        // Use data-company attributes instead of inline onclick
        box.innerHTML = companies.map(company => `
            <div class="autocomplete-suggestion" data-company="${escapeHtml(company)}">
                ${escapeHtml(company)}
            </div>
        `).join('');
        box.classList.add('visible');
    }

    // ---- A project's companies ---------------------------------------------
    // Reading: the names, each opening its company. Editing: a chip per
    // company and a field to find one, or to add a new one with Enter.

    /** The companies of a project as links, or a quiet line without any. */
    function companyLinks(project) {
        const list = project.companies && project.companies.length
            ? project.companies
            : (project.company ? [{ id: '', name: project.company }] : []);
        if (!list.length) return '<span class="detail-empty">No company assigned</span>';
        return list.map(c => `<button type="button" class="ov-company-link" data-open-company="${escapeHtml(c.id)}" data-company-name="${escapeHtml(c.name)}" title="${escapeHtml(c.name)}">${escapeHtml(c.name)}</button>`)
            .join('<span class="ov-company-sep">, </span>');
    }

    function renderProjectCompanyChips() {
        const box = document.getElementById('projectEditCompanyChips');
        if (!box) return;
        const list = state.projectEditCompanies || [];
        box.innerHTML = list.map((c, i) => `
            <span class="ov-company-chip">
                ${escapeHtml(c.name)}
                <button type="button" class="ov-company-chip-x" data-remove-company="${i}" aria-label="Remove ${escapeHtml(c.name)}">&times;</button>
            </span>`).join('');
        elements.projectEditCompany.placeholder = list.length ? 'Add another' : 'Company';
    }

    /**
     * Add a company by name: the known one of that name; a name that is no
     * company yet opens the company sheet to create it in full first.
     * Resolves to false when that was cancelled.
     */
    async function addProjectCompany(name, id) {
        const clean = String(name || '').trim().replace(/\s+/g, ' ');
        if (!clean) return true;
        const list = state.projectEditCompanies || (state.projectEditCompanies = []);
        let known = id ? { id: Number(id), name: clean } : (window.CRMCompany && window.CRMCompany.byName(clean));
        if (!known && window.CRMCompany) {
            known = await window.CRMCompany.create({ name: clean });
            if (!known) {
                elements.projectEditCompany.value = clean;
                elements.projectEditCompany.focus();
                return false;
            }
        }
        if (!known) return false;
        const entry = { id: Number(known.id), name: known.name };
        if (!list.some(c => c.name.toLowerCase() === entry.name.toLowerCase())) list.push(entry);
        elements.projectEditCompany.value = '';
        renderProjectCompanyChips();
        elements.projectEditCompany.focus();
        return true;
    }

    /** What the sheet will save: the chips, plus a name still in the field; null when that was not created. */
    async function projectCompaniesToSave() {
        const pending = elements.projectEditCompany.value.trim();
        if (pending && !(await addProjectCompany(pending))) return null;
        return state.projectEditCompanies || [];
    }

    function showProjectCompanySuggestions() {
        const box = elements.projectEditCompanySuggestions;
        const query = elements.projectEditCompany.value.trim().toLowerCase();
        const taken = new Set((state.projectEditCompanies || []).map(c => c.name.toLowerCase()));
        const all = window.CRMCompany && window.CRMCompany.cached ? window.CRMCompany.cached() : [];
        const matches = query
            ? all.filter(c => c.name.toLowerCase().includes(query) && !taken.has(c.name.toLowerCase())).slice(0, 8)
            : [];
        const exact = all.some(c => c.name.toLowerCase() === query);
        const rows = matches.map(c => `
            <div class="autocomplete-suggestion" data-company-id="${c.id}" data-company="${escapeHtml(c.name)}">${escapeHtml(c.name)}</div>`);
        if (query && !exact && !taken.has(query)) {
            rows.push(`<div class="autocomplete-suggestion is-new" data-company="${escapeHtml(elements.projectEditCompany.value.trim())}">Create company “${escapeHtml(elements.projectEditCompany.value.trim())}”…</div>`);
        }
        box.innerHTML = rows.join('');
        box.classList.toggle('visible', rows.length > 0);
    }

    /**
     * A contact's company: suggestions from the companies, and "Create
     * company" for a name there is none of, which opens the company sheet.
     */
    function bindContactCompanyField() {
        const input = elements.contactEditCompany;
        const box = document.getElementById('contactEditCompanySuggestions');
        if (!input || !box) return;
        const show = () => {
            const raw = input.value.trim();
            const query = raw.toLowerCase();
            const all = window.CRMCompany ? window.CRMCompany.cached() : [];
            const rows = query
                ? all.filter(c => c.name.toLowerCase().includes(query)).slice(0, 8)
                    .map(c => `<div class="autocomplete-suggestion" data-company="${escapeHtml(c.name)}">${escapeHtml(c.name)}</div>`)
                : [];
            if (query && !all.some(c => c.name.toLowerCase() === query)) {
                rows.push(`<div class="autocomplete-suggestion is-new" data-company-new="${escapeHtml(raw)}">Create company “${escapeHtml(raw)}”…</div>`);
            }
            box.innerHTML = rows.join('');
            box.classList.toggle('visible', rows.length > 0);
        };
        const createFrom = async name => {
            box.classList.remove('visible');
            const created = window.CRMCompany ? await window.CRMCompany.create({ name }) : null;
            if (created) input.value = created.name;
            input.focus();
        };
        input.addEventListener('focus', () => { if (window.CRMCompany) window.CRMCompany.list().catch(() => null); });
        input.addEventListener('input', show);
        input.addEventListener('blur', () => setTimeout(() => box.classList.remove('visible'), 150));
        input.addEventListener('keydown', e => {
            if (e.key !== 'Enter' || !box.classList.contains('visible')) return;
            e.preventDefault();
            const first = box.querySelector('[data-company], [data-company-new]');
            if (!first) return;
            if (first.dataset.companyNew) createFrom(first.dataset.companyNew);
            else { input.value = first.dataset.company; box.classList.remove('visible'); }
        });
        box.addEventListener('mousedown', e => {
            e.preventDefault();
            const item = e.target.closest('[data-company], [data-company-new]');
            if (!item) return;
            if (item.dataset.companyNew) createFrom(item.dataset.companyNew);
            else { input.value = item.dataset.company; box.classList.remove('visible'); }
        });
    }

    function bindProjectCompanyPicker() {
        const input = elements.projectEditCompany;
        const box = elements.projectEditCompanySuggestions;
        const chips = document.getElementById('projectEditCompanyChips');
        if (!input || !box) return;

        input.addEventListener('focus', () => { if (window.CRMCompany) window.CRMCompany.list().catch(() => null); });
        input.addEventListener('input', showProjectCompanySuggestions);
        input.addEventListener('blur', () => setTimeout(() => box.classList.remove('visible'), 150));
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                const first = box.classList.contains('visible') ? box.querySelector('[data-company]') : null;
                box.classList.remove('visible');
                addProjectCompany(first ? first.dataset.company : input.value, first ? first.dataset.companyId : null);
            } else if (e.key === 'Backspace' && !input.value && (state.projectEditCompanies || []).length) {
                state.projectEditCompanies.pop();
                renderProjectCompanyChips();
            }
        });
        box.addEventListener('mousedown', (e) => {
            e.preventDefault();
            const item = e.target.closest('[data-company]');
            if (!item) return;
            box.classList.remove('visible');
            addProjectCompany(item.dataset.company, item.dataset.companyId || null);
        });
        if (chips) {
            chips.addEventListener('click', (e) => {
                const x = e.target.closest('[data-remove-company]');
                if (!x) return;
                state.projectEditCompanies.splice(Number(x.dataset.removeCompany), 1);
                renderProjectCompanyChips();
                input.focus();
            });
        }
    }

    function bindCompanyAutocomplete(input, box) {
        if (!input || !box) {
            return;
        }

        input.addEventListener('input', () => {
            const query = input.value.trim();
            if (query.length > 0) {
                // Ensure contacts are loaded for company suggestions
                if (!state.contacts || state.contacts.length === 0) {
                    loadAllContacts().then(() => showCompanySuggestions(query, box));
                } else {
                    showCompanySuggestions(query, box);
                }
            } else {
                box.classList.remove('visible');
            }
        });

        input.addEventListener('blur', () => {
            // Small delay so mousedown on a suggestion can fire first
            setTimeout(() => box.classList.remove('visible'), 150);
        });

        // Mousedown fires before blur and bypasses overflow clipping
        box.addEventListener('mousedown', (e) => {
            e.preventDefault(); // prevent input blur
            const item = e.target.closest('[data-company]');
            if (item) {
                input.value = item.dataset.company;
                box.classList.remove('visible');
            }
        });
    }

    // ============================================
    // Helper Functions
    // ============================================

    function refreshData() {
        if (state.currentView === 'list' && state.contactsMode === 'map') {
            loadMapMarkers();
        } else if (state.currentView === 'log') {
            loadCalendarNotes();
        } else if (state.currentView === 'projects') {
            loadProjects();
        } else {
            loadContacts();
        }
    }

    function updateContactCount() {
        // Reload the page to update the contact count in the header
        // This is a simple approach; could be optimized with an API call
        api.getContacts().then(result => {
            if (result.success) {
                // The count shows in more than one place (the nav and the
                // Contacts header), and each supplies its own wording.
                const count = result.data.length;
                document.querySelectorAll('[data-contact-count]').forEach(node => {
                    node.textContent = String(count);
                });
            }
        });
    }

    /** The "Claude" mark on a proposed record (review.js). */
    function reviewBadge(record) {
        return window.CRMReview ? window.CRMReview.badge(record) : '';
    }

    /** The quieter mark on a record Claude proposes to change (review.js). */
    function reviewChangeBadge(record, entityType) {
        return window.CRMReview ? window.CRMReview.changeBadge(record, entityType) : '';
    }

    /** Accept / reject buttons on a proposed note or to-do (review.js). */
    function reviewInline(entityType, id) {
        return window.CRMReview ? window.CRMReview.inlineActions(entityType, id) : '';
    }

    /** "Awaiting review" with its reject / accept buttons, as one pill (review.js). */
    function reviewPill(record, entityType, id) {
        return window.CRMReview ? window.CRMReview.pill(record, entityType, id) : '';
    }

    /**
     * After somebody decides on a proposal, show the CRM as it now is: the
     * current view, and any detail view that is open.
     */
    function bindReviewRefresh() {
        document.addEventListener('crm:review-changed', event => {
            const detail = event.detail || {};

            if (state.currentView === 'todos') {
                loadTodos();
            } else if (state.currentView === 'workload') {
                if (window.CRMWorkload) window.CRMWorkload.load();
            } else if (state.currentView === 'bookkeeping') {
                if (window.Bookkeeping) window.Bookkeeping.load();
            } else if (state.currentView === 'financials') {
                if (window.Financials) window.Financials.load();
            } else if (state.currentView !== 'review') {
                refreshData();
            }
            updateContactCount();

            // A company proposal: the company list is cached apart from the
            // contacts, so it is fetched again (and drawn on crm:companies-changed).
            if ((detail.entity_type === 'company' || detail.bulk) && window.CRMCompany) {
                window.CRMCompany.refresh();
                const rejected = detail.entity_type === 'company' && detail.action === 'reject' && (detail.kind || 'create') === 'create';
                if (rejected && window.CRMCompany.isOpen()) window.CRMCompany.close();
            }

            // The record on screen is gone when its proposal as a new record
            // was rejected, or a proposal to delete it accepted; everything
            // else just needs a fresh look. (No kind: a proposed record's own
            // buttons, which decide on it as new.)
            const kind = detail.kind || 'create';
            const gone = (detail.action === 'reject' && kind === 'create') || (detail.action === 'accept' && kind === 'delete');
            if (elements.overviewModal.classList.contains('active') && state.viewingContactId) {
                if (gone && detail.entity_type === 'contact' && Number(detail.entity_id) === Number(state.viewingContactId)) {
                    closeOverviewModal();
                } else {
                    openOverviewModal(state.viewingContactId);
                }
            }
            if (elements.projectOverviewModal.classList.contains('active') && state.viewingProjectId) {
                if (gone && detail.entity_type === 'project' && Number(detail.entity_id) === Number(state.viewingProjectId)) {
                    closeProjectOverview();
                } else {
                    openProjectOverview(state.viewingProjectId);
                }
            }
            // A to-do that is gone closes by itself when it fails to reload.
            if (elements.todoDetailModal && elements.todoDetailModal.classList.contains('active') && state.viewingTodoId && !isNewTodo()) {
                refreshTodoDetail();
            }
        });
    }

    /**
     * The project's own invoices (Financials, admins): each payment then
     * says how its invoice stands, and the sheet lists them. Drawn again
     * once they are there; without them the sheet stays as it was.
     */
    async function loadProjectInvoices(project) {
        const section = document.getElementById('projectOverviewInvoices');
        const PP = window.ProjectPayments;
        if (section) PP.renderInvoices(section, null);
        if (!section || !project || !project.id || !window.CompanyInvoices || !window.CompanyInvoices.items) return;
        try {
            const all = await window.CompanyInvoices.items();
            // Another project opened meanwhile: not ours to draw.
            if (state.viewingProjectId !== project.id) return;
            const mine = (all || []).filter(i => i.project && Number(i.project.id) === Number(project.id));
            // The payments editor offers them as what bills each payment.
            if (PP.setInvoices) PP.setInvoices(project.id, mine);
            if (!mine.length) return;
            PP.renderView(state.viewingProject || project, elements.projectOverviewPayments, elements.projectOverviewPaymentsList, mine);
            PP.renderInvoices(section, mine);
        } catch (error) {
            // The sheet stands without them.
        }
    }

    /**
     * One value in a sheet's details, or a quiet dash when there is none -
     * the same "empty" everywhere instead of "N/A", "None" or "No …".
     */
    function setDetailValue(node, value) {
        if (!node) return;
        const empty = value === null || value === undefined || String(value).trim() === '';
        node.textContent = empty ? '—' : String(value);
        node.classList.toggle('detail-empty', empty);
    }

    function escapeHtml(text) {
        // Keep the original falsy handling so nothing renders differently.
        if (!text) return '';
        // Escapes the five characters that can break out of either an HTML text
        // node or a quoted attribute value. The previous textContent/innerHTML
        // round-trip left " and ' untouched, which let a stored value such as a
        // contact name containing a double quote escape from attributes like
        // title="..." or data-company="..." and inject markup.
        return String(text)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function normalizeUrl(url) {
        if (!url) return url;
        url = url.trim();

        // Refuse script-bearing schemes outright. The server already rejects
        // them, but this href goes straight into the DOM, so it must not depend
        // on that. Note "javascript://x%0aalert(1)" satisfies the scheme test
        // below, which is why the deny list is checked first.
        if (/^\s*(?:javascript|data|vbscript|file|blob):/i.test(url)) return '';

        if (/^[a-z][a-z0-9+\-.]*:\/\//i.test(url)) return url;
        return 'https://' + url;
    }

    // ============================================
    // Assignment
    // ============================================

    /**
     * The key the assignment API uses for a record's current assignee.
     *
     * assigned_to is NULL when nobody owns the record and 0 for the owner
     * identity, which has no users row - so a plain falsy check would confuse
     * "the owner" with "nobody".
     */
    function assigneeKey(record) {
        if (!record) return '';
        const raw = record.assigned_to;
        if (raw === null || raw === undefined || raw === '') return '';
        return Number(raw) === 0 ? 'owner' : String(Number(raw));
    }

    /**
     * The small face shown on a card to say who is responsible.
     *
     * Renders nothing when a record is unassigned: an empty placeholder on
     * every card would be noise, and most records never get assigned at all.
     */
    function assigneeChip(record) {
        const name = record && record.assigned_to_name;
        if (!name) return '';

        const key = assigneeKey(record);
        const url = window.CRMPeople ? window.CRMPeople.avatarFor(key, name) : null;
        const inner = url ? `<img src="${escapeHtml(url)}" alt="">` : escapeHtml(getInitials(name));

        return `<span class="assignee-chip${url ? ' has-photo' : ''}"
                      data-actor-id="${escapeHtml(key)}"
                      data-actor-name="${escapeHtml(name)}"
                      title="Assigned to ${escapeHtml(name)}">${inner}</span>`;
    }

    /**
     * The "Assigned to" control for a detail view.
     *
     * A plain select, because it has to work on a phone and needs no styling
     * tricks to be usable. The face beside it is what makes the current value
     * readable at a glance.
     */
    function assigneeControl(type, record) {
        const people = window.CRMPeople ? window.CRMPeople.list() : [];
        const current = assigneeKey(record);
        const name = record && record.assigned_to_name;

        const url = name && window.CRMPeople ? window.CRMPeople.avatarFor(current, name) : null;
        const face = url
            ? `<img src="${escapeHtml(url)}" alt="">`
            : (name ? escapeHtml(getInitials(name)) : ASSIGN_EMPTY_ICON);

        const options = [`<option value="">Unassigned</option>`].concat(
            people.map(person => {
                const key = person.id === null ? 'owner' : String(person.id);
                return `<option value="${escapeHtml(key)}"${key === current ? ' selected' : ''}>${escapeHtml(person.name)}</option>`;
            })
        );

        // If the record points at somebody no longer in the directory (a
        // deleted account, say), keep them listed so the select does not
        // silently reset the value to Unassigned on the next save.
        if (current && !people.some(p => (p.id === null ? 'owner' : String(p.id)) === current)) {
            options.push(`<option value="${escapeHtml(current)}" selected>${escapeHtml(name || 'Unknown')}</option>`);
        }

        return `
            <div class="assignee-bar" tabindex="0" role="button" aria-haspopup="listbox" aria-label="${escapeHtml(name ? 'Assigned to ' + name : 'Unassigned')} - change">
                <span class="assignee-bar-face${url ? ' has-photo' : ''}${name ? '' : ' is-empty'}">${face}</span>
                <svg class="assignee-bar-chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6.5 9.5 5.5 5.5 5.5-5.5"/></svg>
                <div class="assignee-bar-body">
                    <span class="assignee-bar-label">Assigned to</span>
                    <select class="form-select assignee-select" tabindex="-1" aria-hidden="true"
                            data-previous="${escapeHtml(current)}"
                            title="${escapeHtml(name ? 'Assigned to ' + name : 'Unassigned')}"
                            data-assign-type="${escapeHtml(type)}"
                            data-assign-id="${escapeHtml(String(record && record.id ? record.id : ''))}">
                        ${options.join('')}
                    </select>
                </div>
            </div>
        `;
    }

    const ASSIGN_EMPTY_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-3.9 3.1-7 7-7s7 3.1 7 7"/></svg>';

    /**
     * Write the assignment control into a slot, or clear it.
     */
    function setAssigneeControl(node, type, record) {
        if (!node) return;

        if (!record || !record.id) {
            node.innerHTML = '';
            node.style.display = 'none';
            return;
        }

        node.innerHTML = assigneeControl(type, record);
        node.style.display = '';
    }

    /**
     * Persist an assignment change.
     *
     * The server re-checks that the target is a real, active account, so a
     * tampered option value cannot park work on a stranger.
     */
    async function saveAssignment(type, id, value) {
        const response = await fetch('api/assign.php', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': getCsrfToken() },
            body: JSON.stringify({ type: type, id: Number(id), assigned_to: value === '' ? null : value })
        });

        const result = await response.json().catch(() => ({}));
        if (!response.ok || result.error) {
            throw new Error(result.error || 'Could not save the assignment.');
        }

        return result.data;
    }

    /**
     * One delegated listener for every assignment select in the app.
     *
     * The controls are rendered into innerHTML as detail views open, so binding
     * per control would mean rebinding on every render - and inline handlers
     * are blocked by the Content-Security-Policy anyway.
     */
    // ---- Choosing who: a list with everyone's picture ------------------------
    // The pill opens the same kind of list as "Waiting on" in Bookkeeping.
    // The select stays underneath as the value; picking sets it and fires its
    // change, so saving works as before (bindAssignmentControls).

    const ICON_MENU_TICK = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

    function closeAssigneeMenu() {
        const open = document.getElementById('assigneeMenu');
        if (!open) return;
        const bar = open._bar;
        open.remove();
        if (bar) {
            bar.classList.remove('is-open');
            bar.setAttribute('aria-expanded', 'false');
        }
    }

    function openAssigneeMenu(bar) {
        const wasOpen = bar.classList.contains('is-open');
        closeAssigneeMenu();
        if (wasOpen) return;
        const select = bar.querySelector('select.assignee-select');
        if (!select || select.disabled) return;

        const items = Array.from(select.options).map(option => {
            const key = option.value;
            const name = option.textContent;
            const url = key && window.CRMPeople ? window.CRMPeople.avatarFor(key, name) : null;
            const face = !key
                ? `<span class="bk-menu-face is-none">${ASSIGN_EMPTY_ICON}</span>`
                : (url
                    ? `<span class="bk-menu-face has-photo"><img src="${escapeHtml(url)}" alt=""></span>`
                    : `<span class="bk-menu-face">${escapeHtml(getInitials(name))}</span>`);
            const on = key === select.value;
            return `<button type="button" class="bk-rowmenu-item bk-rowmenu-option${on ? ' is-current' : ''}" role="option" aria-selected="${on}" data-assignee-pick="${escapeHtml(key)}">
                    <span class="bk-rowmenu-item-icon">${face}</span>
                    <span class="bk-rowmenu-item-label">${escapeHtml(name)}</span>
                    <span class="bk-rowmenu-item-tick">${on ? ICON_MENU_TICK : ''}</span>
                </button>`;
        });

        const panel = document.createElement('div');
        panel.className = 'bk-rowmenu bk-rowmenu-sub assignee-menu';
        panel.id = 'assigneeMenu';
        panel.setAttribute('role', 'listbox');
        panel.setAttribute('aria-label', 'Assigned to');
        panel.innerHTML = `<p class="bk-rowmenu-subhead">Assigned to</p>${items.join('')}`;
        panel._bar = bar;
        document.body.appendChild(panel);

        const r = bar.getBoundingClientRect();
        const left = Math.min(Math.max(8, r.right - panel.offsetWidth), window.innerWidth - panel.offsetWidth - 8);
        const below = r.bottom + 6;
        const top = below + panel.offsetHeight > window.innerHeight - 8 ? Math.max(8, r.top - panel.offsetHeight - 6) : below;
        panel.style.left = `${left}px`;
        panel.style.top = `${top}px`;
        bar.classList.add('is-open');
        bar.setAttribute('aria-expanded', 'true');

        panel.addEventListener('click', event => {
            const pick = event.target.closest('[data-assignee-pick]');
            if (!pick) return;
            closeAssigneeMenu();
            bar.focus({ preventScroll: true });
            if (pick.dataset.assigneePick === select.value) return;
            select.value = pick.dataset.assigneePick;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        const current = panel.querySelector('.is-current') || panel.querySelector('.bk-rowmenu-item');
        if (current) current.focus();
    }

    function bindAssigneeMenu() {
        document.addEventListener('click', event => {
            const bar = event.target.closest('.assignee-bar');
            if (bar) {
                event.preventDefault();
                openAssigneeMenu(bar);
                return;
            }
            if (!event.target.closest('#assigneeMenu')) closeAssigneeMenu();
        });
        // Before the sheets' own Escape: only the list closes.
        document.addEventListener('keydown', event => {
            const menu = document.getElementById('assigneeMenu');
            const bar = event.target.closest && event.target.closest('.assignee-bar');
            if (!menu && bar && (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown')) {
                event.preventDefault();
                openAssigneeMenu(bar);
                return;
            }
            if (!menu) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopImmediatePropagation();
                const owner = menu._bar;
                closeAssigneeMenu();
                if (owner) owner.focus({ preventScroll: true });
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const options = Array.from(menu.querySelectorAll('[data-assignee-pick]'));
                const i = options.indexOf(document.activeElement);
                const next = options[(i + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length];
                if (next) next.focus();
            } else if (event.key === 'Tab') {
                closeAssigneeMenu();
            }
        }, true);
        window.addEventListener('resize', closeAssigneeMenu);
        document.addEventListener('scroll', event => {
            if (!(event.target.closest && event.target.closest('#assigneeMenu'))) closeAssigneeMenu();
        }, true);
    }

    function bindAssignmentControls() {
        bindAssigneeMenu();
        document.addEventListener('change', async function (event) {
            const select = event.target.closest('select.assignee-select');
            if (!select) return;

            const type = select.getAttribute('data-assign-type');
            const id = select.getAttribute('data-assign-id');
            if (!type) return;

            // No record yet (the new to-do form): nothing to save, just show
            // the chosen face. The form saves the choice with the record.
            if (!id) {
                const bar = select.closest('.assignee-bar');
                const face = bar && bar.querySelector('.assignee-bar-face');
                const option = select.options[select.selectedIndex];
                if (face) {
                    const key = select.value;
                    paintAssigneeFace(face, key === '' ? null : (key === 'owner' ? 0 : key), key === '' ? null : option.textContent);
                }
                return;
            }

            const previous = select.getAttribute('data-previous') || '';
            select.disabled = true;

            try {
                const saved = await saveAssignment(type, id, select.value);

                // Repaint the face next to the control.
                const bar = select.closest('.assignee-bar');
                if (bar) {
                    const face = bar.querySelector('.assignee-bar-face');
                    if (face) paintAssigneeFace(face, saved.assigned_to, saved.assigned_to_name);
                }

                select.setAttribute('data-previous', select.value);
                select.title = saved.assigned_to_name ? 'Assigned to ' + saved.assigned_to_name : 'Unassigned';
                applyAssignmentLocally(type, Number(id), saved);
                showAssignmentToast(saved.assigned_to_name);

                // Reassigned from the to-do sheet: the lists behind it move too.
                if (type === 'todo' && state.viewingTodoId === Number(id)) {
                    refreshVisibleTodoLists();
                }

                // The nav badge counts open to-dos assigned to me, so it can
                // change whether or not I was the one reassigned.
                if (window.CRMWorkload) {
                    window.CRMWorkload.refreshBadge();
                }
            } catch (error) {
                select.value = previous;
                CRMDialog.alert(error.message);
            } finally {
                select.disabled = false;
            }
        });
    }

    /**
     * Paint a face node for a given assignee, or the empty-state icon.
     */
    function paintAssigneeFace(node, assignedTo, assignedName) {
        const key = assignedTo === null || assignedTo === undefined
            ? ''
            : (Number(assignedTo) === 0 ? 'owner' : String(assignedTo));
        const url = assignedName && window.CRMPeople ? window.CRMPeople.avatarFor(key, assignedName) : null;

        node.classList.toggle('has-photo', !!url);
        node.classList.toggle('is-empty', !assignedName);

        if (url) {
            node.textContent = '';
            const img = document.createElement('img');
            img.src = url;
            img.alt = '';
            node.appendChild(img);
        } else if (assignedName) {
            node.textContent = getInitials(assignedName);
        } else {
            node.innerHTML = ASSIGN_EMPTY_ICON;
        }
    }

    /**
     * Keep the already-loaded lists in step, so the card behind the open detail
     * view shows the new face as soon as the dialog closes.
     */
    function applyAssignmentLocally(type, id, saved) {
        const collections = {
            contact: [state.contacts, state.allContacts],
            project: [state.projects, state.allProjects],
            todo: [state.todos]
        }[type] || [];

        collections.forEach(list => {
            if (!Array.isArray(list)) return;
            const hit = list.find(item => Number(item.id) === id);
            if (hit) {
                hit.assigned_to = saved.assigned_to;
                hit.assigned_to_name = saved.assigned_to_name;
            }
        });

        if (state.viewingContact && type === 'contact' && Number(state.viewingContact.id) === id) {
            state.viewingContact.assigned_to = saved.assigned_to;
            state.viewingContact.assigned_to_name = saved.assigned_to_name;
        }
    }

    function showAssignmentToast(name) {
        const toast = document.getElementById('bkToast');
        if (!toast) return;

        toast.textContent = name ? `Assigned to ${name}.` : 'Assignment cleared.';
        toast.classList.remove('bk-toast-error');
        toast.classList.add('visible');
        clearTimeout(showAssignmentToast._timer);
        showAssignmentToast._timer = setTimeout(() => toast.classList.remove('visible'), 3000);
    }

    /**
     * A quiet "by <name>" marker for anything a person authored.
     *
     * Attribution should be findable, never the first thing you read, so it
     * renders as small muted text rather than another badge. Returns an empty
     * string when nothing is recorded, which is the case for everything created
     * before multi-user existed.
     */
    function byLine(name, actorId) {
        if (!name) return '';

        // The face comes from the directory profile.js loads once per page.
        // Falls back to initials when the person has no picture, or when the
        // directory has not arrived yet.
        const url = window.CRMPeople ? window.CRMPeople.avatarFor(actorId, name) : null;
        const inner = url
            ? `<img src="${escapeHtml(url)}" alt="">`
            : escapeHtml(getInitials(name));

        // The data-* attributes let profile.js repaint these in place after
        // somebody changes their picture, without a reload.
        return `<span class="by-line"><span class="by-line-avatar${url ? ' has-photo' : ''}" data-actor-id="${actorId === null || actorId === undefined ? '' : escapeHtml(actorId)}" data-actor-name="${escapeHtml(name)}">${inner}</span><span class="by-line-name">${escapeHtml(name)}</span></span>`;
    }

    /**
     * A muted "Last edited by ..." line for a record's detail view.
     *
     * Falls back to the creator when nothing has been edited yet, and renders
     * nothing at all for records written before attribution existed.
     */
    /**
     * Write a "last edited by" line into a slot, or hide it when the record
     * predates attribution.
     */
    function setEditedLine(node, record) {
        if (!node) return;

        const html = lastEditedLine(record);
        node.innerHTML = html;
        node.style.display = html ? '' : 'none';
    }

    function lastEditedLine(record) {
        if (!record) return '';

        const edited = record.updated_by_name || null;
        const created = record.created_by_name || null;
        const name = edited || created;
        if (!name) return '';

        const actorId = edited ? record.updated_by : record.created_by;
        const label = edited ? 'Last edited by' : 'Created by';
        const when = record.updated_at || record.created_at;
        const stamp = when ? formatDate(new Date(when.replace(' ', 'T') + 'Z')) : '';

        return `<span class="edited-by">${label} ${byLine(name, actorId)}${stamp ? `<span class="edited-by-when">${escapeHtml(stamp)}</span>` : ''}</span>`;
    }

    /**
     * Two letters wherever a face has no photo: first and last initial, or the
     * first two letters of a one-word name. profile.js, users.js, workload.js,
     * bookkeeping.js, review.js and userInitials() in index.php do the same.
     */
    function getInitials(name) {
        if (!name) return '?';
        const parts = String(name).trim().split(/\s+/).filter(Boolean);
        if (parts.length === 0) return '?';
        if (parts.length === 1) return parts[0].substring(0, 2).toUpperCase();
        return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }

    function debounce(func, wait) {
        let timeout;
        return function executedFunction(...args) {
            const later = () => {
                clearTimeout(timeout);
                func(...args);
            };
            clearTimeout(timeout);
            timeout = setTimeout(later, wait);
        };
    }

    // ============================================
    // Event Listeners
    // ============================================

    function initEventListeners() {
        // View toggle
        elements.toggleBtns.forEach(btn => {
            btn.addEventListener('click', () => switchView(btn.dataset.view));
        });

        // Search input (debounced)
        const debouncedSearch = debounce(() => {
            state.searchQuery = elements.searchInput.value.trim();
            if (state.groupBy === 'tags' && state.taggedData) {
                renderContactsListByTags();
            } else {
                loadContacts();
            }
        }, 300);

        elements.searchInput.addEventListener('input', debouncedSearch);

        // Sort field
        elements.sortField.addEventListener('change', () => {
            state.sortField = elements.sortField.value;
            loadContacts();
        });

        // Sort order toggle
        elements.sortOrderBtn.addEventListener('click', () => {
            state.sortOrder = state.sortOrder === 'ASC' ? 'DESC' : 'ASC';
            elements.sortOrderIcon.style.transform = state.sortOrder === 'DESC' ? 'rotate(180deg)' : '';
            loadContacts();
        });

        // The companies view: who, a product, the order.
        document.querySelectorAll('[data-company-kind]').forEach(btn => {
            btn.addEventListener('click', () => {
                state.companyKind = btn.dataset.companyKind;
                document.querySelectorAll('[data-company-kind]').forEach(b => b.classList.toggle('active', b === btn));
                renderContactsListByCompany();
            });
        });
        const productFilter = document.getElementById('companyProductFilter');
        if (productFilter) {
            productFilter.addEventListener('change', () => {
                state.companyProduct = productFilter.value;
                renderContactsListByCompany();
            });
        }
        const companySort = document.getElementById('companySortField');
        if (companySort) {
            if (!document.getElementById('financialsView')) {
                companySort.querySelectorAll('[data-admin]').forEach(o => o.remove());
            }
            companySort.addEventListener('change', () => {
                state.companySort = companySort.value;
                renderContactsListByCompany();
            });
        }

        // Group by toggle (People: all, or by tag)
        elements.groupBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                state.groupBy = btn.dataset.group;
                state.peopleGroup = state.groupBy;
                elements.groupBtns.forEach(b => b.classList.toggle('active', b.dataset.group === state.groupBy));
                loadContacts();
            });
        });

        // To-do search (debounced)
        const debouncedTodoSearch = debounce(() => {
            state.todoSearchQuery = elements.searchTodosInput.value.trim();
            loadTodos();
        }, 300);

        if (elements.searchTodosInput) {
            elements.searchTodosInput.addEventListener('input', debouncedTodoSearch);
        }

        if (elements.todoAssignedFilter) {
            elements.todoAssignedFilter.addEventListener('change', () => {
                state.todoAssignedFilter = elements.todoAssignedFilter.value;
                loadTodos();
            });
        }

        if (elements.todoContactFilter) {
            elements.todoContactFilter.addEventListener('change', () => {
                state.todoContactFilterId = elements.todoContactFilter.value;
                loadTodos();
            });
        }

        if (elements.todoProjectFilter) {
            elements.todoProjectFilter.addEventListener('change', () => {
                state.todoProjectFilterId = elements.todoProjectFilter.value;
                loadTodos();
            });
        }

        if (elements.todoStatusFilter) {
            elements.todoStatusFilter.addEventListener('change', () => {
                state.todoStatusFilter = elements.todoStatusFilter.value;
                loadTodos();
            });
        }

        if (elements.todoSort) {
            elements.todoSort.addEventListener('change', () => {
                state.todoSortBy = elements.todoSort.value || 'default';
                loadTodos();
            });
        }

        if (elements.addTodoBtn) {
            elements.addTodoBtn.addEventListener('click', () => openNewTodo());
        }

        // Tag input - show suggestions
        elements.newTagInput.addEventListener('input', () => {
            const query = elements.newTagInput.value.trim();
            if (query.length > 0) {
                showTagSuggestions(query);
            } else {
                elements.tagSuggestions.classList.remove('visible');
            }
        });

        // Tag input - focus shows all tags
        elements.newTagInput.addEventListener('focus', () => {
            if (elements.newTagInput.value.trim().length === 0 && state.allTags.length > 0) {
                showTagSuggestions('');
            }
        });

        // Hide suggestions when clicking outside
        document.addEventListener('click', (e) => {
            if (!elements.newTagInput.contains(e.target) && !elements.tagSuggestions.contains(e.target)) {
                elements.tagSuggestions.classList.remove('visible');
            }
        });

        // Add tag button
        elements.addTagBtn.addEventListener('click', async () => {
            const query = elements.newTagInput.value.trim();
            if (query) {
                await createAndAssignTag(query);
            }
        });

        // Enter adds the tag too, as it already does on projects.
        elements.newTagInput.addEventListener('keydown', async (event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            const query = elements.newTagInput.value.trim();
            if (query) {
                await createAndAssignTag(query);
            }
        });

        // List filter toggle (mobile - collapsible controls)
        const listFilterToggle = document.getElementById('listFilterToggle');
        const listControls = document.getElementById('listControls');

        if (listFilterToggle && listControls) {
            listFilterToggle.addEventListener('click', () => {
                listControls.classList.toggle('open');
                listFilterToggle.classList.toggle('active');
            });
        }

        // To-do filter toggle (mobile - collapsible controls)
        const todoFilterToggle = document.getElementById('todoFilterToggle');
        const todoFilterControls = document.getElementById('todoFilterControls');

        if (todoFilterToggle && todoFilterControls) {
            todoFilterToggle.addEventListener('click', () => {
                todoFilterControls.classList.toggle('open');
                todoFilterToggle.classList.toggle('active');
            });
        }

        // Project controls toggle (mobile - collapsible controls)
        const projectFilterToggle = document.getElementById('projectFilterToggle');
        const projectControls = document.getElementById('projectControls');

        if (projectFilterToggle && projectControls) {
            projectFilterToggle.addEventListener('click', () => {
                projectControls.classList.toggle('open');
                projectFilterToggle.classList.toggle('active');
            });
        }

        if (elements.addContactBtn) {
            elements.addContactBtn.addEventListener('click', async () => {
                if (state.contactsView === 'companies' && window.CRMCompany) {
                    const company = await window.CRMCompany.create();
                    if (company) window.CRMCompany.open(company.id);
                    return;
                }
                openContactModal();
            });
        }

        if (elements.themeToggleBtn) {
            elements.themeToggleBtn.addEventListener('click', toggleTheme);
        }

        // The contact sheet's own form: Save / Cancel, Enter saves from a one-line field
        elements.saveContactEditBtn.addEventListener('click', saveContact);
        elements.cancelContactEditBtn.addEventListener('click', cancelContactEdit);
        elements.overviewModal.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && isEditingContact() && e.target.matches('input.form-input')) {
                e.preventDefault();
                saveContact();
            }
        });
        elements.deleteContactBtn.addEventListener('click', openDeleteModal);
        elements.openContactTagBtn.addEventListener('click', () => {
            const open = elements.contactTagPicker.hidden;
            elements.contactTagPicker.hidden = !open;
            elements.openContactTagBtn.setAttribute('aria-expanded', String(open));
            if (open) elements.newTagInput.focus();
        });
        elements.openContactNoteBtn.addEventListener('click', () => {
            const open = elements.contactNoteForm.hidden;
            elements.contactNoteForm.hidden = !open;
            elements.openContactNoteBtn.setAttribute('aria-expanded', String(open));
            if (open) elements.newNoteContent.focus();
        });
        elements.cancelContactNoteBtn.addEventListener('click', () => {
            elements.contactNoteForm.hidden = true;
            elements.openContactNoteBtn.setAttribute('aria-expanded', 'false');
            elements.newNoteContent.value = '';
        });


        // Overview modal
        elements.closeOverviewModal.addEventListener('click', closeOverviewModal);
        // The backdrop does not throw away what is being typed.
        elements.overviewModal.querySelector('.modal-backdrop').addEventListener('click', () => {
            if (!isEditingContact()) closeOverviewModal();
        });
        elements.editContactBtn.addEventListener('click', openEditFromOverview);
        // Click a value (not its mail, phone or web link) to change it.
        bindClickToEdit(elements.overviewModal, elements.editContactBtn, isEditingContact, async () => enterContactEdit());
        elements.addNoteBtn.addEventListener('click', addNote);
        if (elements.addContactTodoBtn) {
            elements.addContactTodoBtn.addEventListener('click', () => {
                if (!state.viewingContactId) {
                    return;
                }
                openNewTodo({ type: 'contact', id: state.viewingContactId, locked: true });
            });
        }

        // Company notes modal

        // Allow Enter key in note textarea to add note (with Ctrl/Cmd)
        elements.newNoteContent.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                addNote();
            }
        });

        // ===== Project Event Listeners =====

        // Project search input (debounced)
        const debouncedProjectSearch = debounce(() => {
            state.projectSearchQuery = elements.searchProjectsInput.value.trim();
            loadProjects();
        }, 300);

        if (elements.searchProjectsInput) {
            elements.searchProjectsInput.addEventListener('input', debouncedProjectSearch);
        }

        // Project sort field
        if (elements.projectSortField) {
            elements.projectSortField.value = state.projectSortField;
            elements.projectSortField.addEventListener('change', () => {
                state.projectSortField = elements.projectSortField.value;
                syncProjectGroupSwitch();
                loadProjects();
            });
        }

        // Stage / Product in the title bar: the two groupings, one click away.
        document.querySelectorAll('[data-project-group]').forEach(btn => {
            btn.addEventListener('click', () => {
                state.projectSortField = btn.dataset.projectGroup;
                if (elements.projectSortField) elements.projectSortField.value = state.projectSortField;
                syncProjectGroupSwitch();
                loadProjects();
            });
        });
        syncProjectGroupSwitch();


        // Project sort order toggle
        if (elements.projectSortOrderBtn) {
            elements.projectSortOrderBtn.addEventListener('click', () => {
                state.projectSortOrder = state.projectSortOrder === 'ASC' ? 'DESC' : 'ASC';
                elements.projectSortOrderIcon.style.transform = state.projectSortOrder === 'DESC' ? 'rotate(180deg)' : '';
                loadProjects();
            });
        }

        // Add project button
        bindProjectSections();
        if (elements.addProjectBtn) {
            elements.addProjectBtn.addEventListener('click', openNewProject);
            // Nobody without the right to change projects gets to start one.
            if (window.CRMScope && window.CRMScope.writable().length === 0) elements.addProjectBtn.hidden = true;
        }

        // Cards or list
        document.querySelectorAll('[data-project-view-btn]').forEach(btn => {
            btn.addEventListener('click', () => setProjectView(btn.dataset.projectViewBtn));
        });

        // Payments marked paid elsewhere (after a bookkeeping import): the
        // project cards, the forecast and an open sheet catch up.
        document.addEventListener('crm:projects-changed', () => {
            loadProjects();
            refreshHome();
            if (state.currentView === 'financials' && window.Financials) {
                window.Financials.load();
            }
            if (state.viewingProjectId && !isEditingProject()) {
                openProjectOverview(state.viewingProjectId);
            }
        });

        // Expected payments in the project sheet
        if (window.ProjectPayments) {
            window.ProjectPayments.init({
                editor: elements.projectPaymentsEditor,
                fields: {
                    start: elements.projectEditStartDate,
                    end: elements.projectEditEstCompletion,
                    min: elements.projectEditBudgetMin,
                    max: elements.projectEditBudgetMax
                }
            });
        }

        // Delete project modal

        // Project overview modal
        if (elements.closeProjectOverviewModal) {
            elements.closeProjectOverviewModal.addEventListener('click', closeProjectOverview);
        }
        if (elements.projectOverviewModal) {
            const backdrop = elements.projectOverviewModal.querySelector('.modal-backdrop');
            if (backdrop) {
                backdrop.addEventListener('click', closeProjectOverview);
            }
        }

        if (elements.addProjectNoteBtn) {
            elements.addProjectNoteBtn.addEventListener('click', addProjectNote);
        }

        if (elements.addProjectTodoBtn) {
            elements.addProjectTodoBtn.addEventListener('click', () => {
                if (!state.viewingProjectId && !state.projectDraft) {
                    return;
                }
                if (state.projectDraft) {
                    // The project does not exist yet: the to-do is held with it.
                    openNewTodo({ type: 'project', draft: true, locked: true });
                } else {
                    openNewTodo({ type: 'project', id: state.viewingProjectId, locked: true });
                }
            });
        }

        if (elements.newProjectNoteContent) {
            elements.newProjectNoteContent.addEventListener('keydown', (e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                    e.preventDefault();
                    addProjectNote();
                } else if (e.key === 'Escape') {
                    e.stopPropagation();
                    closeProjectNoteForm();
                }
            });
        }

        if (elements.openProjectNoteFormBtn) {
            elements.openProjectNoteFormBtn.addEventListener('click', () => {
                if (elements.projectNoteForm.hidden) {
                    openProjectNoteForm();
                } else {
                    closeProjectNoteForm();
                }
            });
        }
        if (elements.cancelProjectNoteBtn) {
            elements.cancelProjectNoteBtn.addEventListener('click', closeProjectNoteForm);
        }

        // Long notes open in place; older notes come in on request
        if (elements.projectNotesTimeline) {
            elements.projectNotesTimeline.addEventListener('click', (e) => {
                const more = e.target.closest('.note-more-btn');
                if (more) {
                    const item = more.closest('.note-item');
                    const open = item.classList.toggle('is-open');
                    more.textContent = open ? 'Show less' : 'Show more';
                    return;
                }
                if (e.target.closest('[data-notes-show-all], [data-notes-show-less]')) {
                    state.showAllProjectNotes = !!e.target.closest('[data-notes-show-all]');
                    if (state.viewingProjectId) {
                        loadProjectNotes(state.viewingProjectId);
                    }
                }
            });
        }

        // Delete from overview — opens the same confirmation modal
        if (elements.deleteProjectOverviewBtn) {
            elements.deleteProjectOverviewBtn.addEventListener('click', async () => {
                const project = state.viewingProject;
                if (!project) return;
                // Why it goes: finished work, a loss (and why), or a test - Insights counts it so.
                const reason = await CRMDialog.choose(`Archive ${project.name}?`, {
                    text: 'Why?',
                    choices: ARCHIVE_REASONS.map(([value, label]) => ({ value, label })),
                    value: project.stage === 'Complete' ? 'done' : null,
                    confirm: 'Archive', danger: true
                });
                if (!reason) return;
                // Set editingProjectId so deleteProject() knows which to archive
                state.editingProjectId = project.id;
                closeProjectOverview();
                await deleteProject(reason);
            });
        }

        // Editing happens in the sheet itself
        if (elements.editProjectBtn) {
            elements.editProjectBtn.addEventListener('click', enterProjectEdit);
            bindClickToEdit(elements.projectOverviewModal, elements.editProjectBtn,
                () => elements.projectOverviewModal.classList.contains('is-editing'), enterProjectEdit);
        }
        if (elements.cancelProjectEditBtn) {
            elements.cancelProjectEditBtn.addEventListener('click', cancelProjectEdit);
        }
        if (elements.saveProjectEditBtn) {
            elements.saveProjectEditBtn.addEventListener('click', saveProjectEdit);
        }
        if (elements.projectOverviewModal) {
            // Enter in a one-line field saves; Cmd/Ctrl+Enter in the description
            elements.projectOverviewModal.querySelector('.modal-content').addEventListener('keydown', (e) => {
                if (e.key !== 'Enter' || !isEditingProject()) return;
                const field = e.target.closest('[data-ov="edit"], [data-ov="edit"] *');
                if (!field || !e.target.matches('input, textarea')) return;
                if (e.target.tagName === 'TEXTAREA' && !(e.ctrlKey || e.metaKey)) return;
                e.preventDefault();
                saveProjectEdit();
            });
            elements.projectOverviewModal.addEventListener('input', (e) => {
                if (e.target.classList.contains('is-invalid') && e.target.value.trim()) {
                    e.target.classList.remove('is-invalid');
                }
            });
        }

        // Section-head "Add" buttons open a search field that is the whole form
        if (elements.addProjectTagBtn) {
            elements.addProjectTagBtn.addEventListener('click', () => {
                if (elements.projectTagPicker.hidden) {
                    openProjectPicker(elements.projectTagPicker, elements.addProjectTagBtn, elements.newProjectTagInput);
                } else {
                    closeProjectPicker(elements.projectTagPicker, elements.addProjectTagBtn,
                        elements.newProjectTagInput, elements.projectTagSuggestions);
                }
            });
        }

        if (elements.addProjectContactBtn) {
            elements.addProjectContactBtn.addEventListener('click', () => {
                if (elements.projectContactPicker.hidden) {
                    openProjectPicker(elements.projectContactPicker, elements.addProjectContactBtn, elements.newProjectContactInput);
                } else {
                    closeProjectPicker(elements.projectContactPicker, elements.addProjectContactBtn,
                        elements.newProjectContactInput, elements.projectContactSuggestions);
                }
            });
        }

        // Company autocomplete in the sheet's edit mode
        bindProjectCompanyPicker();
        const pinBtn = document.getElementById('pinContactBtn');
        if (pinBtn) pinBtn.addEventListener('click', togglePinFromSheet);
        bindContactCompanyField();

        // Project tag input
        if (elements.newProjectTagInput) {
            elements.newProjectTagInput.addEventListener('input', () => {
                const query = elements.newProjectTagInput.value.trim();
                if (query.length > 0) {
                    showProjectTagSuggestions(query);
                } else {
                    elements.projectTagSuggestions.style.display = 'none';
                }
            });

            elements.newProjectTagInput.addEventListener('blur', () => {
                // Delay so mousedown on a suggestion fires first
                setTimeout(() => {
                    elements.projectTagSuggestions.style.display = 'none';
                    if (document.activeElement !== elements.newProjectTagInput && !elements.newProjectTagInput.value.trim()) {
                        closeProjectPicker(elements.projectTagPicker, elements.addProjectTagBtn,
                            elements.newProjectTagInput, elements.projectTagSuggestions);
                    }
                }, 150);
            });

            elements.newProjectTagInput.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    // Close the field, not the whole sheet
                    e.stopPropagation();
                    closeProjectPicker(elements.projectTagPicker, elements.addProjectTagBtn,
                        elements.newProjectTagInput, elements.projectTagSuggestions);
                    elements.addProjectTagBtn.focus();
                }
            });

            elements.newProjectTagInput.addEventListener('keypress', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    const tagName = elements.newProjectTagInput.value.trim();
                    if (tagName) {
                        addProjectTag(tagName);
                    }
                }
            });
        }

        // Project contact input + suggestion selection via mousedown delegation
        if (elements.newProjectContactInput) {
            elements.newProjectContactInput.addEventListener('input', () => {
                const query = elements.newProjectContactInput.value.trim();
                if (query.length > 0) {
                    showProjectContactSuggestions(query);
                } else {
                    elements.projectContactSuggestions.style.display = 'none';
                }
            });

            elements.newProjectContactInput.addEventListener('blur', () => {
                setTimeout(() => {
                    elements.projectContactSuggestions.style.display = 'none';
                    if (document.activeElement !== elements.newProjectContactInput && !elements.newProjectContactInput.value.trim()) {
                        closeProjectPicker(elements.projectContactPicker, elements.addProjectContactBtn,
                            elements.newProjectContactInput, elements.projectContactSuggestions);
                    }
                }, 150);
            });

            elements.newProjectContactInput.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    e.stopPropagation();
                    closeProjectPicker(elements.projectContactPicker, elements.addProjectContactBtn,
                        elements.newProjectContactInput, elements.projectContactSuggestions);
                    elements.addProjectContactBtn.focus();
                    return;
                }
                if (e.key === 'Enter') {
                    e.preventDefault();
                    const first = elements.projectContactSuggestions.querySelector('[data-contact-id]');
                    if (first) {
                        addProjectContact(parseInt(first.dataset.contactId, 10));
                    }
                }
            });
        }

        // Mousedown on contact suggestions (fires before blur, bypasses overflow clipping)
        if (elements.projectContactSuggestions) {
            elements.projectContactSuggestions.addEventListener('mousedown', (e) => {
                e.preventDefault(); // prevent input blur
                const item = e.target.closest('[data-contact-id]');
                if (item) {
                    addProjectContact(parseInt(item.dataset.contactId, 10));
                }
            });
        }

        // Mousedown on tag suggestions (same pattern — prevents blur, works inside overflow)
        if (elements.projectTagSuggestions) {
            elements.projectTagSuggestions.addEventListener('mousedown', (e) => {
                e.preventDefault();
                const item = e.target.closest('[data-tag-name]');
                if (item) {
                    addProjectTag(item.dataset.tagName);
                }
            });
        }

        // Delegation for contact chips (rendered dynamically): the x removes,
        // anywhere else on the chip opens the contact
        if (elements.projectContacts) {
            elements.projectContacts.addEventListener('click', (e) => {
                const btn = e.target.closest('[data-remove-contact]');
                if (btn) {
                    removeProjectContact(parseInt(btn.dataset.removeContact, 10));
                    return;
                }
                const chip = e.target.closest('[data-open-contact]');
                // Not while creating: leaving the sheet would lose what is in it.
                if (chip && !state.projectDraft) {
                    openContactFromProject(parseInt(chip.dataset.openContact, 10));
                }
            });
        }

        // "Show" / "Hide" for completed to-dos in the project sheet
        if (elements.projectTodosList) {
            elements.projectTodosList.addEventListener('click', (e) => {
                const removeDraft = e.target.closest('[data-draft-todo-remove]');
                if (removeDraft && state.projectDraft) {
                    const id = Number(removeDraft.dataset.draftTodoRemove);
                    state.projectDraft.todos = state.projectDraft.todos.filter(todo => todo.id !== id);
                    renderDraftProjectTodos();
                    return;
                }
                if (e.target.closest('[data-ptodo-show-done]')) {
                    state.showCompletedProjectTodos = !state.showCompletedProjectTodos;
                    if (state.viewingProjectId) {
                        loadProjectTodos(state.viewingProjectId);
                    }
                }
            });
        }

        // Delegation for tag remove buttons (rendered dynamically)
        if (elements.projectTags) {
            elements.projectTags.addEventListener('click', (e) => {
                const btn = e.target.closest('[data-remove-tag]');
                if (btn) {
                    removeProjectTag(parseInt(btn.dataset.removeTag, 10));
                }
            });
        }

        // To-do list interactions
        bindTodoListInteractions(elements.todosList);
        bindTodoListInteractions(elements.contactTodosList);
        bindTodoListInteractions(elements.projectTodosList);
        bindTodoDetail();
        bindDeletedProjects();

        // Keyboard shortcuts
        document.addEventListener('keydown', (e) => {
            // Escape to close modals
            if (e.key === 'Escape') {
                // The company sheet closes itself (companies.js); a sheet
                // under it stays open.
                if (window.CRMCompany && window.CRMCompany.isOpen()) return;
                if (elements.todoDetailModal && elements.todoDetailModal.classList.contains('active')) {
                    // The to-do sheet opens on top of the project and contact sheets.
                    if (isEditingTodo()) {
                        cancelTodoEdit();
                    } else {
                        closeTodoDetail();
                    }
                } else if (elements.projectOverviewModal.classList.contains('active')) {
                    if (isEditingProject()) {
                        cancelProjectEdit();
                    } else {
                        closeProjectOverview();
                    }
                } else if (elements.importExportModal.classList.contains('active')) {
                    closeImportExportModal();
                } else if (elements.overviewModal.classList.contains('active')) {
                    if (isEditingContact()) {
                        cancelContactEdit();
                    } else {
                        closeOverviewModal();
                    }
                } else if (window.CRMTimeline && window.CRMTimeline.isOpen()) {
                    // Under every sheet: it closes last.
                    window.CRMTimeline.close();
                }
            }

            // Ctrl/Cmd + N to add new contact
            if ((e.ctrlKey || e.metaKey) && e.key === 'n') {
                e.preventDefault();
                openContactModal();
            }
        });
    }

    // ============================================
    // Initialization
    // ============================================

    /**
     * Delegated click handling for markup that is rendered into innerHTML.
     *
     * The Content-Security-Policy has no 'unsafe-inline' in script-src, which
     * means an inline onclick="..." attribute never fires. Elements declare
     * their intent with data-crm-action instead and are dispatched from here,
     * so the behaviour is identical while injected markup stays inert.
     */
    function bindCspSafeDelegates() {
        document.addEventListener('click', function (event) {
            const trigger = event.target.closest('[data-crm-action]');
            if (!trigger) return;

            const action = trigger.getAttribute('data-crm-action');
            const contactId = parseInt(trigger.getAttribute('data-contact-id'), 10);
            const projectId = parseInt(trigger.getAttribute('data-project-id'), 10);

            if (action === 'open-overview' && !isNaN(contactId)) {
                event.preventDefault();
                openOverviewModal(contactId);
            } else if (action === 'edit-contact' && !isNaN(contactId)) {
                event.preventDefault();
                editContact(contactId);
            } else if (action === 'open-project-overview' && !isNaN(projectId)) {
                event.preventDefault();
                openProjectOverview(projectId);
            }
        });
    }

    function init() {
        applyTheme(getStoredTheme(), false);

        bindCspSafeDelegates();
        bindAssignmentControls();
        bindReviewRefresh();
        bindShell();
        initEventListeners();
        initImportExportEvents();
        initCalendarEvents();
        initMap();

        // Load all tags for suggestions and calendar filter
        loadAllTags().then(() => {
            populateCalendarTagFilter();
        });

        // Open the tab this device was last on, falling back to home. Going
        // through switchView rather than repeating the per-view loading here
        // means the two can never disagree about what a tab needs - the copy
        // that used to live in this function knew nothing about My Work or
        // Bookkeeping, so those two never loaded their data on a fresh open.
        switchView(readStoredView());
    }

    /**
     * Open the To-dos tab on one person's open or completed to-dos - the
     * home page's "Completed" link. Other filters are
     * cleared, so the list is the whole of what was asked for.
     *
     * @param {{status?: string, assigned?: string}} options  status: open,
     *        completed or all; assigned: 'me', a user key, 'owner' or 'unassigned'.
     */
    function openTodos(options) {
        const opts = options || {};

        state.todoStatusFilter = opts.status || 'open';
        state.todoAssignedFilter = opts.assigned || '';
        state.todoContactFilterId = '';
        state.todoProjectFilterId = '';
        state.todoSearchQuery = '';

        if (elements.todoStatusFilter) elements.todoStatusFilter.value = state.todoStatusFilter;
        if (elements.searchTodosInput) elements.searchTodosInput.value = '';
        // The assigned, contact and project selects are refilled from state
        // when the list loads.

        switchView('todos');
    }

    // Expose functions globally for map popup buttons and onclick handlers
    // The companies arrived or changed: the contacts list shows them all.
    document.addEventListener('crm:companies-changed', () => {
        state.companyMoney = null;
        if (state.currentView === 'list' && state.contactsView === 'companies' && state.contacts) {
            renderContactsListByCompany();
            loadCompanyMoney();
        } else if (state.currentView === 'list' && state.contactsView === 'map') {
            loadMapMarkers();
        }
    });

    window.CRM = {
        closeOverview: closeOverviewModal,
        closeProjectOverview: closeProjectOverview,
        refreshContacts: () => loadContacts(),
        editContact: editContact,
        openOverview: openOverviewModal,
        openProjectOverview: openProjectOverview,
        openTodoDetail: openTodoDetail,
        openNewTodo: openNewTodo,
        openNewProject: openNewProject,
        openBookkeepingRow: openBookkeepingRow,
        switchView: switchView,
        openTodos: openTodos,
        addProjectTag: addProjectTag,
        removeProjectTag: removeProjectTag,
        addProjectContact: addProjectContact,
        removeProjectContact: removeProjectContact
    };

    // Initialize when DOM is ready
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

})();







