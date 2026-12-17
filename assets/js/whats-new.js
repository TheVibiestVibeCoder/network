/**
 * "What's new": what changed in the CRM, one page per change, each with a
 * short animation. Shown when the CRM opens until the person has gone through
 * it to "Done" (the whats_new preference, includes/UserPrefs.php); closing it
 * any other way brings it back next time.
 *
 * index.php only loads this file while there is something to show, and says
 * in <meta name="crm-whats-new"> which edition it is and which pages apply
 * to this person. A new release: a new edition there and in UserPrefs, and
 * its pages below.
 */
(function () {
    'use strict';

    const meta = document.querySelector('meta[name="crm-whats-new"]');
    if (!meta) return;
    let info = {};
    try {
        info = JSON.parse(meta.getAttribute('content') || '{}');
    } catch (e) {
        return;
    }

    function esc(text) {
        return String(text == null ? '' : text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    // ------------------------------------------------------------------
    // The pages
    // ------------------------------------------------------------------

    const mark = (keys, both) => `<span class="scope-mark${both ? ' is-both' : ''}">${keys.map(k =>
        `<span class="scope-mark-part entity-chip--${k}">${k.toUpperCase()}</span>`).join('')}</span>`;

    const pages = [];

    // First: what this is. The CRM's tiles settle into place; the changes follow.
    pages.push({
        intro: true,
        title: 'See what\'s new in our CRM',
        text: '',
        stage: `
            <div class="wn-intro">
                <svg class="wn-intro-mark" viewBox="0 0 28 28" aria-hidden="true">
                    <rect class="wn-tile wn-tile--navy" x="3.5" y="16.5" width="8.5" height="8.5" rx="2.4"/>
                    <rect class="wn-tile wn-tile--red" x="13" y="12.5" width="12" height="12" rx="3.2"/>
                    <rect class="wn-tile wn-tile--blue" x="3" y="3" width="13.5" height="13.5" rx="3.6"/>
                    <rect class="wn-tile wn-tile--green" x="16" y="3.5" width="9" height="9" rx="2.4"/>
                </svg>
                <span class="wn-intro-name"><b>Disinfo</b> CRM</span>
            </div>`
    });

    // Each edition its own pages; 2027-01 is tried out on the test admin first.
    if (info.edition === '2027-01') pages2027();
    else pages2026();

    function pages2027() {
        // Insights: the result of each month, profit up and loss down.
        if (info.finance) {
            const months = [['Jul', 42, 30], ['Aug', -18, 12], ['Sep', 64, 48], ['Oct', 30, -10], ['Nov', -26, 20], ['Dec', 52, 36]];
            pages.push({
                title: 'Net result per month',
                text: 'Insights now shows what each month left over: a profit in green, a loss in red, the same month a year before in grey beside it. Click a month to see what came in and went out.',
                stage: `
                    <div class="wn-net">
                        <div class="wn-net-plot">
                            <span class="wn-net-zero"></span>
                            ${months.map(([m, v, prev], i) => `<span class="wn-net-col" style="--i: ${i}">
                                <span class="wn-net-bar is-prev ${prev >= 0 ? 'is-up' : 'is-down'}" style="--h: ${Math.abs(prev)}%"></span>
                                <span class="wn-net-bar ${v >= 0 ? 'is-up' : 'is-down'}" style="--h: ${Math.abs(v)}%"></span>
                                <span class="wn-net-m">${m}</span>
                            </span>`).join('')}
                        </div>
                    </div>`
            });
        }

        // Projects: the budget as one bar, a segment per payment.
        pages.push({
            title: 'The budget at a glance',
            text: 'Every project card shows its budget as one bar, a part for each payment: received in green, invoiced in blue, overdue in red, still expected in grey.',
            stage: `
                <div class="wn-budget">
                    <span class="wn-card-title">Training for a ministry</span>
                    <span class="wn-budget-sum">12.000 €</span>
                    <span class="wn-budget-bar">
                        <span class="wn-seg is-paid" style="--w: 34%; --i: 0">4.000</span>
                        <span class="wn-seg is-billed" style="--w: 25%; --i: 1">3.000</span>
                        <span class="wn-seg is-overdue" style="--w: 16%; --i: 2">2.000</span>
                        <span class="wn-seg is-expected" style="--w: 25%; --i: 3">3.000</span>
                    </span>
                </div>`
        });

        // Meeting mode: a log of what Claude made of each project.
        if (info.meeting) {
            pages.push({
                title: 'Meeting log',
                text: 'In meeting mode a narrow log on the right lists every project you sent so far, with one line for each proposal Claude made. Click a project to go back to it.',
                stage: `
                    <div class="wn-log">
                        <span class="wn-log-head"><span class="wn-log-mark" aria-hidden="true"></span>Proposals</span>
                        <span class="wn-log-proj" style="--i: 0">Workshops at schools</span>
                        <span class="wn-log-line" style="--i: 1">Stage to Proposal</span>
                        <span class="wn-log-line" style="--i: 2">To-do: send the offer</span>
                        <span class="wn-log-proj" style="--i: 3">Monitoring the election</span>
                        <span class="wn-log-line" style="--i: 4">Budget 8.000 – 10.000 €</span>
                    </div>`
            });
        }
    }

    function pages2026() {
    // Consulting and Awareness: the mark at the top left switches between
    // them, and the projects follow.
    pages.push({
        title: 'Consulting and Awareness',
        text: info.entities > 1
            ? 'Every project now belongs to Disinfo Consulting or Disinfo Awareness. The mark at the top left shows whose projects you are looking at: click it to switch, or to see both. Bookkeeping and Financials are kept apart for each.'
            : `Every project now belongs to Disinfo Consulting or Disinfo Awareness. You see those of ${esc(info.entityName)}; the mark at the top left always says so.`,
        stage: `
            <div class="wn-entities">
                <div class="wn-brand">
                    <span class="wn-cycle">
                        <span class="wn-state wn-a">${mark(['dc'])}</span>
                        <span class="wn-state wn-b">${mark(['dc', 'da'], true)}</span>
                        <span class="wn-state wn-c">${mark(['da'])}</span>
                    </span>
                    <span class="wn-brand-name"><b>Disinfo</b> CRM</span>
                </div>
                <div class="wn-cards">
                    <div class="wn-card wn-dim-c">
                        <span class="wn-card-title">Training for a ministry</span>
                        <span class="wn-tags"><span class="wn-tag">Workshop</span></span>
                    </div>
                    <div class="wn-card wn-dim-a">
                        <span class="wn-card-title">Workshops at schools</span>
                        <span class="wn-tags"><span class="wn-tag">Workshop</span><span class="entity-chip entity-chip--da">DA</span></span>
                    </div>
                </div>
            </div>`
    });

    // Guests in the calendar: invited by mail, their answer comes back.
    if (info.calendar) {
        pages.push({
            title: 'Guests from outside',
            text: 'Add people from outside to an appointment. They get an invitation by mail, answer with one click, and their answer shows here.',
            stage: `
                <div class="wn-invite">
                    <div class="wn-sheet">
                        <span class="wn-sheet-title">Workshop planning</span>
                        <span class="wn-sheet-when">Thu, 14:00 – 15:30</span>
                        <span class="wn-sheet-label">Guests</span>
                        <span class="wn-guest"><span class="wn-guest-text">anna@partner.org</span><span class="wn-answer">Accepted</span></span>
                    </div>
                    <span class="wn-mail" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="m4 7 8 6 8-6"/></svg>
                    </span>
                </div>`
        });
    }

    // The timeline: every project across the months.
    pages.push({
        title: 'Timeline',
        text: 'All running and upcoming projects across the months, from their start to their end. Open it with the timeline button on Projects.',
        stage: `
            <div class="wn-timeline">
                <div class="wn-months"><span>Jan</span><span>Feb</span><span>Mar</span><span>Apr</span><span>May</span><span>Jun</span></div>
                <div class="wn-lane"><span class="wn-bar is-progress" style="--from: 2%; --to: 46%; --i: 0">Training for a ministry</span></div>
                <div class="wn-lane"><span class="wn-bar is-proposal" style="--from: 18%; --to: 78%; --i: 1">Monitoring the election</span></div>
                <div class="wn-lane"><span class="wn-bar is-lead" style="--from: 40%; --to: 96%; --i: 2">Workshops at schools</span></div>
                <span class="wn-today" aria-hidden="true"></span>
            </div>`
    });

    }

    const changes = pages.length - 1;
    pages[0].text = `${changes === 3 ? 'Three' : changes === 2 ? 'Two' : changes} changes from the last days, each in a few seconds.`;

    // ------------------------------------------------------------------
    // The popup
    // ------------------------------------------------------------------

    let index = 0;
    let root = null;

    function build() {
        root = document.createElement('div');
        root.className = 'modal whats-new';
        root.innerHTML = `
            <div class="modal-backdrop" data-wn-close></div>
            <div class="modal-content" role="dialog" aria-modal="true" aria-labelledby="wnTitle">
                <button type="button" class="modal-close wn-close" data-wn-close aria-label="Close">&times;</button>
                <div class="wn-stage" aria-hidden="true"></div>
                <div class="wn-body">
                    <h2 class="wn-title" id="wnTitle"></h2>
                    <p class="wn-text"></p>
                </div>
                <div class="wn-foot">
                    <div class="wn-dots">${pages.map((_, i) => `<span class="wn-dot" data-wn-dot="${i}"></span>`).join('')}</div>
                    <button type="button" class="btn btn-secondary" data-wn-back>Back</button>
                    <button type="button" class="btn btn-primary" data-wn-next></button>
                </div>
            </div>`;
        document.body.appendChild(root);

        root.addEventListener('click', event => {
            if (event.target.closest('[data-wn-close]')) close();
            else if (event.target.closest('[data-wn-back]')) show(index - 1);
            else if (event.target.closest('[data-wn-next]')) {
                if (index < pages.length - 1) show(index + 1);
                else done();
            }
        });
        document.addEventListener('keydown', onKey);
    }

    function onKey(event) {
        if (!root || !root.classList.contains('active')) return;
        if (event.key === 'Escape') close();
        else if (event.key === 'ArrowRight' && index < pages.length - 1) show(index + 1);
        else if (event.key === 'ArrowLeft' && index > 0) show(index - 1);
    }

    function show(next) {
        index = Math.max(0, Math.min(pages.length - 1, next));
        const page = pages[index];
        // Drawn afresh, so each page's animation starts from its beginning.
        root.querySelector('.wn-stage').innerHTML = page.stage;
        root.querySelector('.wn-title').textContent = page.title;
        root.querySelector('.wn-text').innerHTML = page.text;
        root.querySelectorAll('[data-wn-dot]').forEach((dot, i) => dot.classList.toggle('is-active', i === index));
        root.querySelector('[data-wn-back]').hidden = index === 0;
        const nextBtn = root.querySelector('[data-wn-next]');
        nextBtn.textContent = index === pages.length - 1 ? 'Done' : (page.intro ? 'Show me' : 'Next');
        root.querySelector('.modal-content').classList.toggle('is-intro', !!page.intro);
        nextBtn.focus();
    }

    function open() {
        if (!root) build();
        root.classList.add('active');
        show(0);
    }

    /** Closed without going through it: it comes back next time. */
    function close() {
        root.classList.remove('active');
    }

    /** Gone through to its end: not shown again (until the next edition). */
    function done() {
        close();
        const token = document.querySelector('meta[name="csrf-token"]');
        fetch('api/profile.php?action=pref', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token ? token.getAttribute('content') : '' },
            body: JSON.stringify({ name: 'whats_new', value: info.edition })
        }).catch(() => { /* then it shows once more next time */ });
    }

    function start() {
        // Not over something already open (a sheet a link went straight to).
        setTimeout(() => {
            if (document.querySelector('.modal.active')) return;
            open();
        }, 700);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }
})();
