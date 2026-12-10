/**
 * User management panel
 *
 * Admin-only. Invite people, set each person's role and rights (in their
 * sheet, #userSheet), enable/disable and delete accounts.
 * Passwords never pass through here: an invite produces a one-time link and the
 * person on the other end chooses their own.
 *
 * Self-contained module drawing the Users page (#usersView), which index.php
 * only renders for administrators; app.js switches to it like any other view
 * and calls CRMUsers.open() to fill it.
 */
(function () {
    'use strict';

    const API = 'api/users.php';

    const state = {
        users: [],
        me: null,
        busy: false,
        // Meeting assistant (test): whether its permission is offered at all.
        meetingAvailable: false,
        // Whose sheet is open (a user id), or null.
        sheetUserId: null
    };

    const els = {};

    // ------------------------------------------------------------------
    // Utilities
    // ------------------------------------------------------------------

    function $(id) {
        return document.getElementById(id);
    }

    function getCsrfToken() {
        const meta = document.querySelector('meta[name="csrf-token"]');
        return meta ? meta.getAttribute('content') : '';
    }

    /**
     * Escape for both text nodes and quoted attribute values. Names and email
     * addresses are user-supplied and land in title="..." and data-* here.
     */
    function escapeHtml(value) {
        if (value === null || value === undefined) return '';
        return String(value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function getInitials(name) {
        if (!name) return '?';
        const parts = String(name).trim().split(/\s+/).filter(Boolean);
        if (parts.length === 0) return '?';
        if (parts.length === 1) return parts[0].substring(0, 2).toUpperCase();
        return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }

    function showToast(message, isError = false) {
        const toast = $('bkToast');
        if (!toast) {
            if (isError) window.CRMDialog.alert(message);
            return;
        }
        toast.textContent = message;
        toast.classList.toggle('bk-toast-error', isError);
        toast.classList.add('visible');
        clearTimeout(showToast._timer);
        showToast._timer = setTimeout(() => toast.classList.remove('visible'), 3500);
    }

    function formatDate(value) {
        return value ? (window.CRMFormat.date(value) || null) : null;
    }

    /**
     * Call the users API and unwrap the JSON envelope.
     */
    async function api(path, options = {}) {
        const headers = Object.assign(
            { 'X-CSRF-Token': getCsrfToken() },
            options.body ? { 'Content-Type': 'application/json' } : {},
            options.headers || {}
        );

        const response = await fetch(API + path, Object.assign({}, options, { headers }));
        const text = await response.text();

        let payload;
        try {
            payload = text ? JSON.parse(text) : {};
        } catch (e) {
            throw new Error('The server returned an unexpected response.');
        }

        if (!response.ok || payload.error) {
            throw new Error(payload.error || 'Request failed.');
        }

        return payload;
    }

    // ------------------------------------------------------------------
    // Rendering
    // ------------------------------------------------------------------

    function render() {
        if (!els.list) return;

        if (state.users.length === 0) {
            els.list.innerHTML =
                '<div class="users-empty">No users yet. Invite someone above to get started.</div>';
            return;
        }

        els.list.innerHTML = state.users.map(renderRow).join('');
    }

    function renderRow(user) {
        const isSelf = state.me && state.me.id !== null && Number(state.me.id) === Number(user.id);
        const isAdmin = user.role === 'admin';
        const isPending = user.status === 'invited';
        const isDisabled = user.status === 'disabled';

        const classes = ['user-row'];
        if (isAdmin) classes.push('is-admin');
        if (isDisabled) classes.push('is-disabled');

        const badges = [];
        if (isSelf) badges.push('<span class="user-badge user-badge-you">You</span>');
        if (isAdmin) badges.push('<span class="user-badge user-badge-admin">Admin</span>');
        if (isPending) badges.push('<span class="user-badge user-badge-pending">Invite pending</span>');
        if (isDisabled) badges.push('<span class="user-badge user-badge-disabled">Disabled</span>');

        const lastLogin = formatDate(user.last_login_at);
        const meta = isPending
            ? 'Has not signed in yet'
            : (lastLogin ? 'Last seen ' + escapeHtml(lastLogin) : 'Never signed in');

        const resendTitle = isPending ? 'Resend invite link' : 'Send a password reset link';

        const toggleBtn = isSelf
            ? ''
            : `<button type="button" class="user-action-btn" data-user-action="${isDisabled ? 'enable' : 'disable'}" data-user-id="${user.id}" title="${isDisabled ? 'Enable account' : 'Disable account'}">
                   ${isDisabled ? ICON_ENABLE : ICON_DISABLE}
               </button>`;

        const deleteBtn = isSelf
            ? ''
            : `<button type="button" class="user-action-btn is-danger" data-user-action="delete" data-user-id="${user.id}" data-user-name="${escapeHtml(user.name)}" title="Delete account">
                   ${ICON_DELETE}
               </button>`;

        // Reuse the directory profile.js already loaded rather than shipping
        // avatar URLs a second time through the users endpoint.
        const photo = window.CRMPeople ? window.CRMPeople.avatarFor(user.id, user.name) : null;
        const avatar = photo
            ? `<div class="user-row-avatar has-photo"><img src="${escapeHtml(photo)}" alt=""></div>`
            : `<div class="user-row-avatar">${escapeHtml(getInitials(user.name))}</div>`;

        return `
            <div class="${classes.join(' ')}" data-user-open="${user.id}" tabindex="0" role="button" aria-label="${escapeHtml(user.name)}">
                ${avatar}
                <div class="user-row-info">
                    <div class="user-row-name">
                        <span>${escapeHtml(user.name)}</span>
                        ${badges.join('')}
                    </div>
                    <div class="user-row-email" title="${escapeHtml(user.email)}">${escapeHtml(user.email)}</div>
                </div>
                <div class="user-row-meta">${meta}</div>
                <div class="user-row-actions">
                    <span class="user-row-rights">${rightsSummary(user)}</span>
                    <button type="button" class="user-action-btn" data-user-action="resend" data-user-id="${user.id}" title="${resendTitle}">
                        ${ICON_LINK}
                    </button>
                    ${toggleBtn}
                    ${deleteBtn}
                </div>
            </div>
        `;
    }

    // ------------------------------------------------------------------
    // Rights: what the list shows of them, and the person's sheet
    // ------------------------------------------------------------------

    /**
     * The rights, as the server keeps them (includes/Rights.php): each with
     * its levels, weakest first, and how the sheet words them.
     */
    const RIGHTS = {
        projects_dc: { group: 'projects', entity: 'dc', label: 'Disinfo Consulting', levels: ['none', 'read', 'write'] },
        projects_da: { group: 'projects', entity: 'da', label: 'Disinfo Awareness', levels: ['none', 'read', 'write'] },
        finance:     { group: 'money', label: 'Financials and Insights', levels: ['none', 'read', 'write'] },
        bookkeeping: { group: 'money', label: 'Bookkeeping', levels: ['none', 'write'] },
        calendar:    { group: 'tools', label: 'Team calendar', levels: ['none', 'read', 'write'] },
        claude:      { group: 'tools', label: 'Claude', levels: ['none', 'write'] }
    };

    /** An admin has these in full, whatever is stored. */
    const ADMIN_FULL = ['projects_dc', 'projects_da', 'finance', 'bookkeeping'];

    function levelWord(right, level) {
        const onOff = RIGHTS[right].levels.length === 2;
        if (level === 'none') return onOff ? 'Off' : 'None';
        if (level === 'read') return 'Read';
        return onOff ? 'On' : 'Write';
    }

    function effective(user) {
        return user.effective_rights || user.rights || {};
    }

    /** In the list: whose projects (outlined = read only), then the rest in a word each. */
    function rightsSummary(user) {
        const have = effective(user);
        const marks = [];
        ['dc', 'da'].forEach(entity => {
            const level = have['projects_' + entity] || 'none';
            if (level === 'none') return;
            const name = RIGHTS['projects_' + entity].label;
            marks.push(`<span class="entity-chip entity-chip--${entity}${level === 'read' ? ' is-read' : ''}" title="${escapeHtml(name)}: ${level === 'read' ? 'read' : 'read and write'}">${entity.toUpperCase()}</span>`);
        });
        const words = { finance: 'Finance', bookkeeping: 'Books', calendar: 'Calendar', claude: 'Claude' };
        Object.keys(words).forEach(right => {
            if (right === 'claude' && !state.meetingAvailable) return;
            const level = have[right] || 'none';
            if (level === 'none') return;
            marks.push(`<span class="right-mark" title="${escapeHtml(RIGHTS[right].label)}: ${escapeHtml(levelWord(right, level).toLowerCase())}">${words[right]}</span>`);
        });
        return marks.join('');
    }

    function rightLine(user, right) {
        const spec = RIGHTS[right];
        // Fixed for an admin: the role carries it.
        const fixed = user.role === 'admin' && ADMIN_FULL.includes(right);
        const current = fixed ? 'write' : ((user.rights || {})[right] || 'none');
        const chip = spec.entity ? `<span class="entity-chip entity-chip--${spec.entity}">${spec.entity.toUpperCase()}</span>` : '';
        const options = spec.levels.map(level => `
            <button type="button" class="segmented-btn${current === level ? ' active' : ''}" role="radio"
                    aria-checked="${current === level ? 'true' : 'false'}" data-right="${right}" data-level="${level}"${fixed ? ' disabled' : ''}>
                ${levelWord(right, level)}
            </button>`).join('');
        return `
            <div class="user-right">
                <span class="user-right-name">${chip}${escapeHtml(spec.label)}</span>
                <div class="segmented${fixed ? ' is-fixed' : ''}" role="radiogroup" aria-label="${escapeHtml(spec.label)}"${fixed ? ' title="Admins always have this"' : ''}>${options}</div>
            </div>`;
    }

    function renderSheet() {
        const user = state.users.find(u => Number(u.id) === Number(state.sheetUserId));
        if (!user) {
            closeSheet();
            return;
        }
        const isSelf = state.me && state.me.id !== null && Number(state.me.id) === Number(user.id);
        const isAdmin = user.role === 'admin';
        const isPending = user.status === 'invited';
        const isDisabled = user.status === 'disabled';

        els.sheetName.textContent = user.name;
        els.sheetEmail.textContent = user.email;
        const lastLogin = formatDate(user.last_login_at);
        els.sheetMeta.textContent = isDisabled ? 'Disabled'
            : (isPending ? 'Invite pending' : (lastLogin ? 'Last seen ' + lastLogin : 'Never signed in'));

        // The role. Nobody changes their own: demoting the account you are
        // standing in would take this page away, and the server refuses it.
        els.sheetRole.innerHTML = `
            <div class="user-right">
                <span class="user-right-name">Role</span>
                <div class="segmented${isSelf ? ' is-fixed' : ''}" role="radiogroup" aria-label="Role"${isSelf ? ' title="You cannot change your own role"' : ''}>
                    ${['member', 'admin'].map(role => `
                        <button type="button" class="segmented-btn${user.role === role ? ' active' : ''}" role="radio"
                                aria-checked="${user.role === role ? 'true' : 'false'}" data-role="${role}"${isSelf ? ' disabled' : ''}>
                            ${role === 'admin' ? 'Admin' : 'Member'}
                        </button>`).join('')}
                </div>
            </div>`;

        const lines = group => Object.keys(RIGHTS)
            .filter(right => RIGHTS[right].group === group && (right !== 'claude' || state.meetingAvailable))
            .map(right => rightLine(user, right)).join('');
        els.sheetProjects.innerHTML = lines('projects');
        els.sheetMoney.innerHTML = lines('money');
        els.sheetTools.innerHTML = lines('tools');

        els.sheetAccount.innerHTML = `
            <button type="button" class="btn btn-secondary btn-small" data-user-action="resend" data-user-id="${user.id}">
                ${isPending ? 'Resend invite' : 'Send password reset'}
            </button>
            ${isSelf ? '' : `
            <button type="button" class="btn btn-secondary btn-small" data-user-action="${isDisabled ? 'enable' : 'disable'}" data-user-id="${user.id}">
                ${isDisabled ? 'Enable account' : 'Disable account'}
            </button>
            <button type="button" class="btn btn-secondary btn-small btn-danger-text" data-user-action="delete" data-user-id="${user.id}" data-user-name="${escapeHtml(user.name)}">
                Delete account
            </button>`}`;
    }

    function openSheet(userId) {
        state.sheetUserId = Number(userId);
        renderSheet();
        els.sheet.classList.add('active');
    }

    function closeSheet() {
        state.sheetUserId = null;
        if (els.sheet) els.sheet.classList.remove('active');
    }

    /** One right of one person: saved at once, the sheet and the list drawn again. */
    async function setRight(userId, right, level) {
        try {
            await api('?id=' + encodeURIComponent(userId), {
                method: 'PATCH',
                body: JSON.stringify({ right, level })
            });
            await load();
        } catch (e) {
            showToast(e.message, true);
            await load();
        }
    }

    const ICON_LINK = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9"/><path d="M4.5 4.5V9H9"/></svg>';
    const ICON_DISABLE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M6 6l12 12"/></svg>';
    const ICON_ENABLE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="m8.5 12.5 2.5 2.5 5-5.5"/></svg>';
    const ICON_DELETE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 7h15"/><path d="M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2"/><path d="M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12"/></svg>';

    // ------------------------------------------------------------------
    // The one-time link callout
    // ------------------------------------------------------------------

    /**
     * Show the generated link.
     *
     * It is shown whether or not the email went out: shared hosting often
     * cannot send mail, and an admin who can copy the link can still finish
     * setting the account up by hand.
     */
    function showLink(result, name) {
        if (!els.linkBox) return;

        const isReset = result.purpose === 'reset';
        els.linkTitle.textContent = isReset ? 'Password reset link' : 'Invite link';

        const expires = result.invite_expires_at
            ? window.CRMFormat.dateTime(new Date(result.invite_expires_at * 1000))
            : null;

        let note = result.mail_sent
            ? 'Emailed to ' + name + '. You can also share this link directly.'
            : 'The email could not be sent - share this link with ' + name + ' instead.';
        if (expires) {
            note += ' It expires on ' + expires + ' and works once.';
        }

        els.linkNote.textContent = note;
        els.linkInput.value = result.invite_link || '';
        els.linkBox.hidden = false;
    }

    function hideLink() {
        if (els.linkBox) els.linkBox.hidden = true;
    }

    async function copyLink() {
        if (!els.linkInput || !els.linkInput.value) return;

        try {
            await navigator.clipboard.writeText(els.linkInput.value);
            showToast('Link copied.');
        } catch (e) {
            // Clipboard access is blocked in some browsers/contexts; selecting
            // the text lets the user copy it themselves.
            els.linkInput.select();
            showToast('Press Ctrl+C to copy.', false);
        }
    }

    // ------------------------------------------------------------------
    // Actions
    // ------------------------------------------------------------------

    async function load() {
        try {
            const result = await api('');
            state.users = result.data || [];
            state.me = result.me || null;
            state.meetingAvailable = !!result.meeting_available;
            render();
            if (state.sheetUserId !== null && state.sheetUserId !== undefined) renderSheet();
        } catch (e) {
            els.list.innerHTML =
                '<div class="users-empty">' + escapeHtml(e.message) + '</div>';
        }
    }

    async function invite(event) {
        event.preventDefault();
        if (state.busy) return;

        const name = els.inviteName.value.trim();
        const email = els.inviteEmail.value.trim();
        const role = els.inviteRole.value;

        if (!name || !email) return;

        state.busy = true;
        els.inviteSubmit.disabled = true;

        try {
            const result = await api('', {
                method: 'POST',
                body: JSON.stringify({ name, email, role })
            });

            els.inviteName.value = '';
            els.inviteEmail.value = '';
            els.inviteRole.value = 'member';

            showLink(result, name);
            showToast(result.mail_sent ? 'Invite sent to ' + email : 'User created - share the link below.');
            await load();
        } catch (e) {
            showToast(e.message, true);
        } finally {
            state.busy = false;
            els.inviteSubmit.disabled = false;
        }
    }

    async function changeRole(userId, role) {
        try {
            await api('?id=' + encodeURIComponent(userId), {
                method: 'PATCH',
                body: JSON.stringify({ role })
            });
            showToast(role === 'admin' ? 'Promoted to admin.' : 'Changed to member.');
            await load();
        } catch (e) {
            showToast(e.message, true);
            await load();
        }
    }

    async function setStatus(userId, status) {
        try {
            await api('?id=' + encodeURIComponent(userId), {
                method: 'PATCH',
                body: JSON.stringify({ status })
            });
            showToast(status === 'disabled' ? 'Account disabled.' : 'Account enabled.');
            await load();
        } catch (e) {
            showToast(e.message, true);
        }
    }

    async function resend(userId) {
        const user = state.users.find(u => Number(u.id) === Number(userId));

        try {
            const result = await api('?id=' + encodeURIComponent(userId) + '&action=resend', {
                method: 'PATCH'
            });
            showLink(result, user ? user.name : 'the user');
            showToast(result.mail_sent ? 'Link emailed.' : 'Link created - copy it below.');
        } catch (e) {
            showToast(e.message, true);
        }
    }

    async function remove(userId, userName) {
        const confirmed = await window.CRMDialog.confirm('Delete ' + userName + '?', {
            text: 'They lose access immediately. Everything they created stays, and keeps their name.',
            confirm: 'Delete', danger: true
        });
        if (!confirmed) return;

        try {
            await api('?id=' + encodeURIComponent(userId), { method: 'DELETE' });
            showToast(userName + ' deleted.');
            closeSheet();
            hideLink();
            await load();
        } catch (e) {
            showToast(e.message, true);
        }
    }

    // ------------------------------------------------------------------
    // Wiring
    // ------------------------------------------------------------------

    /** Fill the Users page; app.js calls this whenever it is switched to. */
    async function openPanel() {
        // app.js may switch to the page on load before this script's own
        // DOMContentLoaded handler has run.
        init();
        if (!els.page) return;
        hideLink();

        // Refresh faces first so the list paints with current pictures.
        if (window.CRMPeople) {
            try {
                await window.CRMPeople.reload();
            } catch (e) {
                // Falling back to initials is fine.
            }
        }

        load();
    }

    let initialised = false;

    function init() {
        if (initialised) return;
        initialised = true;
        els.page = $('usersView');
        if (!els.page) return; // Not an admin - the page is not in the DOM.

        els.list = $('usersList');
        els.inviteForm = $('inviteUserForm');
        els.inviteName = $('inviteName');
        els.inviteEmail = $('inviteEmail');
        els.inviteRole = $('inviteRole');
        els.inviteSubmit = $('inviteSubmitBtn');
        els.linkBox = $('usersLinkBox');
        els.linkTitle = $('usersLinkTitle');
        els.linkNote = $('usersLinkNote');
        els.linkInput = $('usersLinkInput');

        els.inviteForm.addEventListener('submit', invite);

        const copyBtn = $('usersLinkCopy');
        if (copyBtn) copyBtn.addEventListener('click', copyLink);

        const dismissBtn = $('usersLinkDismiss');
        if (dismissBtn) dismissBtn.addEventListener('click', hideLink);

        els.sheet = $('userSheet');
        els.sheetName = $('userSheetName');
        els.sheetEmail = $('userSheetEmail');
        els.sheetMeta = $('userSheetMeta');
        els.sheetRole = $('userSheetRole');
        els.sheetProjects = $('userSheetProjects');
        els.sheetMoney = $('userSheetMoney');
        els.sheetTools = $('userSheetTools');
        els.sheetAccount = $('userSheetAccount');

        function act(trigger) {
            const action = trigger.getAttribute('data-user-action');
            const userId = trigger.getAttribute('data-user-id');

            if (action === 'resend') resend(userId);
            else if (action === 'disable') setStatus(userId, 'disabled');
            else if (action === 'enable') setStatus(userId, 'active');
            else if (action === 'delete') remove(userId, trigger.getAttribute('data-user-name') || 'this user');
        }

        // Delegated, so rows re-rendered after every change stay live without
        // rebinding - and so no inline handler is needed under the CSP. A row
        // opens the person's sheet; its buttons do their own thing.
        els.list.addEventListener('click', function (event) {
            const trigger = event.target.closest('[data-user-action]');
            if (trigger) {
                act(trigger);
                return;
            }
            const row = event.target.closest('[data-user-open]');
            if (row) openSheet(row.getAttribute('data-user-open'));
        });
        els.list.addEventListener('keydown', function (event) {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            const row = event.target.closest('[data-user-open]');
            if (!row || event.target !== row) return;
            event.preventDefault();
            openSheet(row.getAttribute('data-user-open'));
        });

        if (els.sheet) {
            els.sheet.addEventListener('click', function (event) {
                const right = event.target.closest('[data-right]');
                if (right && !right.disabled) {
                    if (!right.classList.contains('active')) {
                        setRight(state.sheetUserId, right.getAttribute('data-right'), right.getAttribute('data-level'));
                    }
                    return;
                }
                const role = event.target.closest('[data-role]');
                if (role && !role.disabled) {
                    if (!role.classList.contains('active')) changeRole(state.sheetUserId, role.getAttribute('data-role'));
                    return;
                }
                const trigger = event.target.closest('[data-user-action]');
                if (trigger) act(trigger);
            });
            els.sheet.querySelector('.modal-backdrop').addEventListener('click', closeSheet);
            $('userSheetClose').addEventListener('click', closeSheet);
            document.addEventListener('keydown', function (event) {
                if (event.key === 'Escape' && els.sheet.classList.contains('active')
                    && !document.querySelector('.crm-dialog.active, .dialog-overlay')) {
                    closeSheet();
                }
            });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    window.CRMUsers = { open: openPanel };
})();
