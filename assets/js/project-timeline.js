/**
 * The projects on a timeline: one row per project, its bar from Start to End
 * across the months - opened from the Projects page's toolbar.
 *
 * Every open project is on it, whatever the page's search - completed ones
 * are history and stay off: the stages from the furthest on down (In
 * Progress, Proposal, Negotiation, Lead), by start within a stage. The
 * months run from the earliest start to the latest end, so nothing is cut
 * off.
 *
 * Each bar carries the project's name, stage and product; a bar too short
 * for them has them beside it. Its colour is the stage's or the product's,
 * by the switch in the header (kept in this browser). How it is drawn says
 * how sure the work is:
 *   In progress   solid - the work that runs now
 *   Proposal, Negotiation, Lead   hatched - not yet won
 * A project without an End runs on for three months and fades out.
 *
 * window.CRMTimeline:
 *   open()       fetch the projects and show the timeline
 *   close()
 *   isOpen()
 *   refresh()    fetch again if it is open (app.js, after projects change)
 */
(function () {
    'use strict';

    const STAGES = ['In Progress', 'Proposal', 'Negotiation', 'Lead'];
    const OPEN_END_MONTHS = 3;
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    const COLOR_KEY = 'crm.timelineColor';

    let modal = null;
    let body = null;
    let loading = null;
    let colorBy = 'stage';

    const esc = value => String(value == null ? '' : value)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

    function parse(value) {
        if (!value || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
        const d = new Date(String(value).slice(0, 10) + 'T00:00:00');
        return isNaN(d.getTime()) ? null : d;
    }

    /** Months since year 0, with the day as a fraction: 15 Mar 2026 → 2026*12 + 2 + 14/31. */
    function monthPos(d) {
        const days = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
        return d.getFullYear() * 12 + d.getMonth() + (d.getDate() - 1) / days;
    }

    const stageRank = stage => {
        const i = STAGES.indexOf(stage || 'Lead');
        return i < 0 ? STAGES.length : i;
    };
    const stageKey = stage => String(stage || 'Lead').toLowerCase().replace(/ /g, '-');
    const stageLabel = stage => (window.CRMFormat ? window.CRMFormat.stage(stage) : stage);

    function fmtDate(d) {
        return window.CRMFormat ? window.CRMFormat.date(d, { year: true }) : d.toDateString();
    }

    /** The projects with what the timeline needs, in the order shown. */
    function prepare(projects) {
        return projects
            .filter(p => p.stage !== 'Complete')
            .map(p => {
                const start = parse(p.start_date);
                if (!start) return null;
                let end = parse(p.estimated_completion);
                if (end && end < start) end = start;
                const from = monthPos(start);
                // An end day is part of the work: the bar reaches to its close.
                const to = end ? monthPos(end) + 1 / new Date(end.getFullYear(), end.getMonth() + 1, 0).getDate()
                    : from + OPEN_END_MONTHS;
                return { p, start, end, from, to, stage: p.stage || 'Lead' };
            })
            .filter(Boolean)
            .sort((a, b) => stageRank(a.stage) - stageRank(b.stage)
                || a.start - b.start
                || String(a.p.name).localeCompare(String(b.p.name)));
    }

    function render(projects) {
        const rows = prepare(projects);
        if (!rows.length) {
            body.innerHTML = '<div class="empty-state">No projects</div>';
            return;
        }

        const first = Math.floor(Math.min(...rows.map(r => r.from)));
        const last = Math.ceil(Math.max(...rows.map(r => r.to)));
        const count = Math.max(last - first, 1);

        const months = [];
        for (let m = first; m < first + count; m++) {
            const year = Math.floor(m / 12);
            const month = m - year * 12;
            months.push(`<div class="ptl-month${month === 0 ? ' is-year' : ''}">
                <span>${MONTHS[month]}</span>${month === 0 || m === first ? `<span class="ptl-year">${year}</span>` : ''}
            </div>`);
        }

        const pct = v => ((v - first) / count * 100).toFixed(3) + '%';
        const now = monthPos(new Date());
        // Today: drawn in the rows' background, so it is always under the bars.
        const today = now >= first && now <= first + count ? ` style="--ptl-today: ${pct(now)}"` : '';

        let previousStage = null;
        const lines = rows.map(r => {
            const p = r.p;
            const product = p.product || '';
            const breakBefore = previousStage !== null && previousStage !== r.stage;
            previousStage = r.stage;
            const kind = r.stage === 'In Progress' ? 'is-running' : 'is-pending';
            const when = r.end ? `${fmtDate(r.start)} – ${fmtDate(r.end)}` : `From ${fmtDate(r.start)}`;
            const company = p.company ? `${p.company}\n` : '';
            return `
                <div class="ptl-row${breakBefore ? ' is-new-stage' : ''}" role="button" tabindex="0" data-id="${esc(p.id)}"
                     aria-label="${esc(`${p.name}, ${stageLabel(r.stage)}${product ? ', ' + product : ''}, ${when}`)}">
                    <div class="ptl-bar ${kind}${r.end ? '' : ' is-open-end'}" data-stage="${esc(stageKey(r.stage))}" data-product="${esc(product)}"
                         style="left: ${pct(r.from)}; width: ${((r.to - r.from) / count * 100).toFixed(3)}%"
                         title="${esc(`${p.name}\n${company}${when}`)}">
                        <span class="ptl-fill"></span>
                        <span class="ptl-text">
                            <span class="ptl-name">${esc(p.name)}${window.CRMScope ? window.CRMScope.chip(p.entity) : ''}</span>
                            <span class="ptl-meta"><span>${esc(stageLabel(r.stage))}</span>${product ? `<span>${esc(product)}</span>` : ''}</span>
                        </span>
                    </div>
                </div>`;
        }).join('');

        body.innerHTML = `
            <div class="ptl-grid" data-color="${colorBy}" style="--ptl-months: ${count}">
                <div class="ptl-months">${months.join('')}</div>
                <div class="ptl-body${today ? ' has-today' : ''}"${today}>
                    ${lines}
                </div>
            </div>`;

        fitLabels();
        scrollToToday(now, first, count);
    }

    /** Wide timelines start with today in view, a little in from the left. */
    function scrollToToday(now, first, count) {
        const track = body.querySelector('.ptl-months');
        if (!track || body.scrollWidth <= body.clientWidth) return;
        const x = (now - first) / count * track.offsetWidth;
        body.scrollLeft = Math.max(0, x - track.offsetWidth / count * 2);
    }

    /**
     * Name, stage and product sit in the bar when they fit; otherwise beside
     * it - after it, or before it when the timeline ends too soon.
     */
    function fitLabels() {
        const grid = body.querySelector('.ptl-grid');
        if (!grid) return;
        const width = grid.clientWidth;
        grid.querySelectorAll('.ptl-bar').forEach(bar => {
            bar.classList.remove('is-outside', 'is-outside-left');
            const text = bar.querySelector('.ptl-text');
            const pad = 28;
            if (text.scrollWidth + pad <= bar.clientWidth) return;
            const after = bar.offsetLeft + bar.offsetWidth + 8 + text.scrollWidth <= width;
            bar.classList.add('is-outside');
            if (!after && bar.offsetLeft - 8 - text.scrollWidth >= 0) bar.classList.add('is-outside-left');
        });
        contrast();
    }

    /** Text on a solid bar: white on a dark colour, ink on a light one. */
    function contrast() {
        body.querySelectorAll('.ptl-bar.is-running').forEach(bar => {
            const rgb = parseColor(getComputedStyle(bar.querySelector('.ptl-fill')).backgroundColor);
            const light = rgb ? luminance(rgb) > 0.4 : false;
            bar.classList.toggle('on-light', light);
        });
    }

    /** "rgb(1, 2, 3)" or "color(srgb 0.1 0.2 0.3)" → [r, g, b] in 0..1 */
    function parseColor(value) {
        const n = String(value || '').match(/[\d.]+/g);
        if (!n || n.length < 3) return null;
        const v = n.slice(0, 3).map(Number);
        return /^color\(/.test(value) ? v : v.map(x => x / 255);
    }

    function luminance([r, g, b]) {
        const lin = c => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    }

    function setColorBy(next) {
        colorBy = next === 'product' ? 'product' : 'stage';
        try { localStorage.setItem(COLOR_KEY, colorBy); } catch (e) { /* private mode */ }
        modal.querySelectorAll('[data-ptl-color]').forEach(btn => {
            const on = btn.dataset.ptlColor === colorBy;
            btn.classList.toggle('active', on);
            btn.setAttribute('aria-pressed', String(on));
        });
        const grid = body.querySelector('.ptl-grid');
        if (grid) {
            grid.dataset.color = colorBy;
            contrast();
        }
    }

    async function load() {
        if (loading) return loading;
        loading = (async () => {
            try {
                const params = new URLSearchParams({ search: '', sort: 'start_date', order: 'ASC' });
                const response = await fetch(`api/projects.php?${params}`, { headers: { Accept: 'application/json' } });
                const result = await response.json();
                if (!result.success) throw new Error(result.error || 'failed');
                render(result.data || []);
            } catch (error) {
                console.error('Could not load the timeline:', error);
                body.innerHTML = '<div class="empty-state">The projects could not be loaded</div>';
            } finally {
                loading = null;
            }
        })();
        return loading;
    }

    const isOpen = () => !!modal && modal.classList.contains('active');

    function open() {
        if (!modal) return;
        if (!body.children.length) body.innerHTML = '<div class="empty-state">Loading…</div>';
        modal.classList.add('active');
        load();
    }

    function close() {
        if (modal) modal.classList.remove('active');
    }

    function refresh() {
        if (isOpen()) load();
    }

    function openRow(row) {
        const id = parseInt(row.dataset.id, 10);
        if (id && window.CRM && window.CRM.openProjectOverview) window.CRM.openProjectOverview(id);
    }

    function init() {
        modal = document.getElementById('projectTimelineModal');
        if (!modal) return;
        body = modal.querySelector('.ptl-scroll');

        const button = document.getElementById('projectTimelineBtn');
        if (button) button.addEventListener('click', open);
        modal.querySelectorAll('[data-ptl-close]').forEach(el => el.addEventListener('click', close));

        let saved = 'stage';
        try { saved = localStorage.getItem(COLOR_KEY) || 'stage'; } catch (e) { /* private mode */ }
        setColorBy(saved);
        modal.querySelectorAll('[data-ptl-color]').forEach(btn => {
            btn.addEventListener('click', () => setColorBy(btn.dataset.ptlColor));
        });

        let resizing = null;
        window.addEventListener('resize', () => {
            if (!isOpen()) return;
            cancelAnimationFrame(resizing);
            resizing = requestAnimationFrame(fitLabels);
        });

        body.addEventListener('click', event => {
            const row = event.target.closest('.ptl-row');
            if (row) openRow(row);
        });
        body.addEventListener('keydown', event => {
            const row = event.target.closest('.ptl-row');
            if (row && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault();
                openRow(row);
            }
        });
        // Product colours or names changed: the bars follow.
        document.addEventListener('crm:products-changed', refresh);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();

    window.CRMTimeline = { open, close, isOpen, refresh };
})();
