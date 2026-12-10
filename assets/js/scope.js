/**
 * Whose data is on the page, and what the signed-in person may do with it.
 *
 * The CRM holds the work of two organisations: the company (dc, Disinfo
 * Consulting) and the association (da, Disinfo Awareness). Every project
 * belongs to one of them. The switch in the sidebar - the wordmark itself -
 * chooses which one is shown, or both; the server narrows every list to that
 * choice (includes/Rights.php) and the page is loaded again when it changes.
 *
 * window.CRMScope is what the other scripts ask:
 *
 *   entities              the entities this person may read: [{ key, name, word, short, write }]
 *   view                  'dc' | 'da' | 'both'
 *   active                the entities in view
 *   both                  more than one in view (then lists mark each project)
 *   money                 whose books Bookkeeping and Financials show
 *   hasVat(entity)        whether that organisation settles VAT (the association does not)
 *   can(right, level)     e.g. can('finance', 'write')
 *   canWrite(entity)      may this person change that entity's projects?
 *   name(entity)          'Disinfo Consulting'
 *   chip(entity, always)  the small "DA" mark in a list - only for what is not the company's and only
 *                         while both are in view, unless `always`
 *   mark(entity)          the same for a list that always shows both (Home's to-dos)
 *   defaultEntity()       the entity a new project starts in, or null when it has to be chosen
 *   pick(container, selected, onChange)   the two-way choice in a project's sheet
 */
(function () {
    'use strict';

    const meta = document.querySelector('meta[name="crm-scope"]');
    let data = {};
    try {
        data = meta ? JSON.parse(meta.getAttribute('content') || '{}') : {};
    } catch (e) {
        data = {};
    }

    const entities = Array.isArray(data.entities) ? data.entities : [];
    const active = Array.isArray(data.active) ? data.active : [];
    const rights = data.rights || {};
    const RANK = { none: 0, read: 1, write: 2 };
    const byKey = Object.fromEntries(entities.map(e => [e.key, e]));
    const primary = data.primary || 'dc';

    function esc(text) {
        return String(text == null ? '' : text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function csrf() {
        const token = document.querySelector('meta[name="csrf-token"]');
        return token ? token.getAttribute('content') : '';
    }

    function savePref(name, value) {
        return fetch('api/profile.php?action=pref', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
            body: JSON.stringify({ name, value })
        }).then(response => {
            if (!response.ok) throw new Error('Could not save');
        });
    }

    const Scope = {
        entities,
        view: data.view || 'both',
        active,
        both: active.length > 1,
        money: data.money || active[0] || null,

        can(right, level = 'read') {
            const have = rights[right] || 'none';
            return have !== 'none' && RANK[have] >= RANK[level];
        },
        canWrite(entity) {
            return !!(byKey[entity] && byKey[entity].write);
        },
        /** May this person change the project? One without an entity yet (a new one) counts as theirs. */
        canWriteProject(project) {
            return !project || !project.entity || Scope.canWrite(project.entity);
        },
        name(entity) {
            return byKey[entity] ? byKey[entity].name : '';
        },
        /** Does that organisation settle VAT? The association does not. */
        hasVat(entity) {
            return !byKey[entity] || byKey[entity].vat !== false;
        },
        short(entity) {
            return byKey[entity] ? byKey[entity].short : '';
        },
        /**
         * In a list: only what is not the company's is marked (most is the
         * company's, so the mark stays the exception), and only while both
         * are in view. `always` draws it whatever the entity and the view.
         */
        chip(entity, always = false) {
            if (!byKey[entity]) return '';
            if (!always && (!Scope.both || entity === primary)) return '';
            return `<span class="entity-chip entity-chip--${esc(entity)}" title="${esc(byKey[entity].name)}">${esc(byKey[entity].short)}</span>`;
        },
        /**
         * The same mark where the list does not follow the view (the to-dos
         * on Home, which are always all of them): whenever it is not the company's.
         */
        mark(entity) {
            return entities.length > 1 && entity !== primary ? Scope.chip(entity, true) : '';
        },
        writable() {
            return entities.filter(e => e.write).map(e => e.key);
        },
        defaultEntity() {
            const writable = Scope.writable();
            if (writable.length === 1) return writable[0];
            // One organisation in view: a new project is that one's.
            if (active.length === 1 && writable.includes(active[0])) return active[0];
            return null;
        },

        /**
         * The choice in a project's sheet: one button per entity this person
         * may write to. Returns { get, set }.
         */
        pick(container, selected, onChange) {
            const writable = entities.filter(e => e.write || e.key === selected);
            let value = selected || null;
            const draw = () => {
                container.innerHTML = writable.map(e => `
                    <button type="button" class="segmented-btn entity-pick-option${value === e.key ? ' active' : ''}" role="radio"
                            aria-checked="${value === e.key ? 'true' : 'false'}" data-entity="${esc(e.key)}"${e.write ? '' : ' disabled'}>
                        <span class="entity-chip entity-chip--${esc(e.key)}">${esc(e.short)}</span>${esc(e.name)}
                    </button>`).join('');
                container.classList.remove('is-invalid');
            };
            container.onclick = event => {
                const button = event.target.closest('[data-entity]');
                if (!button || button.disabled) return;
                value = button.getAttribute('data-entity');
                draw();
                if (onChange) onChange(value);
            };
            draw();
            // Nothing to choose with one entity: the sheet shows it, fixed.
            container.hidden = false;
            container.classList.toggle('is-fixed', writable.filter(e => e.write).length <= 1);
            return {
                get: () => value,
                set: next => { value = next; draw(); }
            };
        }
    };

    window.CRMScope = Scope;

    // ------------------------------------------------------------------
    // The switch
    // ------------------------------------------------------------------

    function changeView(view) {
        if (view === Scope.view) return closeMenu();
        document.documentElement.classList.add('scope-changing');
        savePref('entity_view', view)
            .then(() => window.location.reload())
            .catch(() => {
                document.documentElement.classList.remove('scope-changing');
                if (window.CRMDialog) window.CRMDialog.alert('The view could not be changed. Please try again.');
            });
    }

    let menu = null;
    let opener = null;

    function closeMenu() {
        if (!menu || menu.hidden) return;
        menu.hidden = true;
        if (opener) opener.setAttribute('aria-expanded', 'false');
    }

    function openMenu(button) {
        opener = button;
        menu.hidden = false;
        button.setAttribute('aria-expanded', 'true');
        // Under whichever button opened it - the wordmark or, on the rail, the chips.
        const rect = button.getBoundingClientRect();
        menu.style.top = Math.round(rect.bottom + 6) + 'px';
        menu.style.left = Math.round(Math.max(8, rect.left)) + 'px';
        const first = menu.querySelector('.scope-option.is-active') || menu.querySelector('.scope-option');
        if (first) first.focus();
    }

    function bindSwitch() {
        menu = document.getElementById('scopeMenu');
        if (!menu) return;
        // Out of the sidebar, so neither its scrolling nor the rail's width clips it.
        document.body.appendChild(menu);

        [document.getElementById('scopeSwitch'), document.getElementById('scopeRail')].forEach(button => {
            if (!button || button.tagName !== 'BUTTON') return;
            button.addEventListener('click', event => {
                event.stopPropagation();
                menu.hidden ? openMenu(button) : closeMenu();
            });
        });
        menu.addEventListener('click', event => {
            const option = event.target.closest('[data-scope-set]');
            if (option) changeView(option.getAttribute('data-scope-set'));
        });
        document.addEventListener('click', event => {
            if (!menu.hidden && !menu.contains(event.target)) closeMenu();
        });
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && !menu.hidden) {
                closeMenu();
                if (opener) opener.focus();
            }
        });
        window.addEventListener('resize', closeMenu);
    }

    // ------------------------------------------------------------------
    // Bookkeeping, Financials and Insights: one organisation's books at a
    // time. With both in view, each of these pages carries the choice in its
    // head - one choice for all three.
    // ------------------------------------------------------------------

    function bindMoneyPick() {
        const slots = document.querySelectorAll('[data-money-pick]');
        if (!slots.length || !Scope.both) return;
        slots.forEach(slot => {
            slot.innerHTML = active.map(key => `
                <button type="button" class="segmented-btn money-pick-option${Scope.money === key ? ' active' : ''}"
                        aria-pressed="${Scope.money === key ? 'true' : 'false'}" data-money="${esc(key)}" title="${esc(Scope.name(key))}">
                    <span class="entity-chip entity-chip--${esc(key)}">${esc(byKey[key] ? byKey[key].short : key)}</span>${esc(byKey[key] ? byKey[key].word : key)}
                </button>`).join('');
            slot.hidden = false;
            slot.addEventListener('click', event => {
                const button = event.target.closest('[data-money]');
                if (!button || button.getAttribute('data-money') === Scope.money) return;
                document.documentElement.classList.add('scope-changing');
                savePref('money_entity', button.getAttribute('data-money'))
                    .then(() => window.location.reload())
                    .catch(() => document.documentElement.classList.remove('scope-changing'));
            });
        });
    }

    function init() {
        // Financials for somebody who may read it but not change it: the
        // page stays whole, its ways to change things go (design.css).
        document.documentElement.classList.toggle('fin-readonly', Scope.can('finance') && !Scope.can('finance', 'write'));
        bindSwitch();
        bindMoneyPick();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
