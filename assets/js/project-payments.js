/**
 * Expected payments on a project: in which month money is expected, how
 * much, and whether it has come in.
 *
 * Two halves. The numbers (parse, summarize, the month list) have no DOM and
 * are shared with the revenue forecast (revenue-forecast.js), so the sheet
 * and the forecast always agree. The rest draws the payments: on a project
 * card (cardSummary, overBudgetMark), and in the project sheet a short summary under the
 * budget and the list while reading, an editor while editing. app.js calls
 * init() once, edit() when the sheet enters edit mode, read() when it saves
 * and renderView() when it draws.
 *
 * The budget stays the project's total. Payments plan it: what they do not
 * cover is "not planned yet", what has been paid is subtracted from what is
 * still open. Payments above the budget make the payments the total.
 *
 * Two ways to plan it: partial payments (any number), or one payment in
 * full - the whole project at once. Either can lie up to three months after
 * the project's end (invoices are paid late). A payment
 * in full is the project's value: no budget is "not planned yet" beside it.
 * It is stored as the one payment, marked { full: true }.
 *
 * When a project is set to Complete, askOnComplete() asks whether it has
 * all been paid - a finished project can still be owed its money.
 *
 * A payment and its invoice (09.12.2026): each payment can hold the number
 * of the invoice that bills it ({ invoice: "0015/2026" }; '' for "none, on
 * purpose"; missing while undecided - then the nearest fit is taken). With
 * an invoice the invoice decides: the payment is paid once its invoice is
 * paid in Bookkeeping (filed on the bank entry), and open again when it is
 * taken off. sync() writes that down (after Bookkeeping's links change and
 * when Financials loads), so the forecast and the cashflow, which read the
 * stored "paid", agree. Ticking off by hand is for payments without one.
 */
(function (root) {
    'use strict';

    const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    // Months offered after the start when a project has no end date.
    const MONTHS_AHEAD = 24;
    // How long after the end a payment can still be expected (invoices are paid late).
    const MONTHS_AFTER_END = 3;

    // ------------------------------------------------------------------
    // Numbers
    // ------------------------------------------------------------------

    function number(v) {
        if (v === null || v === undefined || v === '') return null;
        const n = parseFloat(v);
        return Number.isFinite(n) ? n : null;
    }

    /** What someone typed or pasted into an amount field ("1.234,56", "1,234.56"); null when empty or unreadable. */
    function typed(v) {
        const n = root.CRMAmount ? root.CRMAmount.parse(v) : number(v);
        return n === null || Number.isNaN(n) ? null : n;
    }

    /** A project's payments (JSON text from the API, or a list) as [{ month, amount, paid, full }]. */
    function parse(raw) {
        let list = raw;
        if (typeof raw === 'string') {
            try { list = JSON.parse(raw); } catch (e) { list = null; }
        }
        if (!Array.isArray(list)) return [];
        return list
            .map(x => ({
                month: String((x && x.month) || ''), amount: number(x && x.amount), paid: !!(x && x.paid), full: !!(x && x.full),
                // The invoice that bills it; '' none on purpose, null undecided.
                invoice: x && typeof x.invoice === 'string' ? x.invoice : null
            }))
            .filter(x => /^\d{4}-(0[1-9]|1[0-2])$/.test(x.month) && x.amount !== null && x.amount > 0);
    }

    /** True when the payments are one payment in full. */
    function isFull(list) {
        return Array.isArray(list) && list.length === 1 && !!list[0].full;
    }

    /** 'full' or 'partial' - how a project's payments are planned. */
    function modeOf(project) {
        return isFull(parse(project && project.payments)) ? 'full' : 'partial';
    }

    /** The budget as { min, max }, a missing end copying the other; null when there is none. */
    function budgetOf(project) {
        let min = number(project && project.budget_min);
        let max = number(project && project.budget_max);
        if (min === null) min = max;
        if (max === null) max = min;
        if (min === null) return null;
        min = Math.max(0, min);
        max = Math.max(0, max);
        if (min > max) { const t = min; min = max; max = t; }
        return max > 0 ? { min, max } : null;
    }

    /**
     * Where the payments stand against the budget:
     *   planned    all payments, paid ones included
     *   above      how far they go past the (max) budget
     *   below      how far they stay under the (min) budget
     *   unplanned  budget no payment covers yet, as a range
     *   open       what is still to be paid: the larger of budget and
     *              payments, less what has been paid, as a range
     */
    function summarize(project, payments) {
        const list = payments || parse(project && project.payments);
        const planned = list.reduce((s, x) => s + x.amount, 0);
        const paid = list.filter(x => x.paid).reduce((s, x) => s + x.amount, 0);
        const full = isFull(list);
        // A payment in full is the project's value; the budget beside it is only for reference.
        const budget = full ? null : budgetOf(project);
        const out = { count: list.length, paidCount: list.filter(x => x.paid).length, planned, paid, budget, full, above: 0, below: 0, unplanned: null, open: null };
        if (budget) {
            out.above = Math.max(0, planned - budget.max);
            out.below = Math.max(0, budget.min - planned);
            out.unplanned = { min: Math.max(0, budget.min - planned), max: Math.max(0, budget.max - planned) };
            out.open = { min: Math.max(budget.min, planned) - paid, max: Math.max(budget.max, planned) - paid };
        } else {
            out.open = { min: planned - paid, max: planned - paid };
        }
        return out;
    }

    // Months as one number (year * 12 + month 0-11), so ranges are plain loops.
    function monthIndex(value) {
        const m = /^(\d{4})-(\d{2})/.exec(String(value || ''));
        return m ? Number(m[1]) * 12 + Number(m[2]) - 1 : null;
    }
    const monthKey = i => Math.floor(i / 12) + '-' + String((i % 12) + 1).padStart(2, '0');
    const monthLabel = i => MONTHS_SHORT[i % 12] + ' ' + Math.floor(i / 12);

    /** "2026-11" -> "Nov 2026". */
    function monthName(key) {
        const i = monthIndex(key);
        return i === null ? '' : monthLabel(i);
    }

    /**
     * The months a payment can be in: start month to three months after the
     * end month, partial payments and payments in full alike. Without an end
     * date, the start and the 24 months after it; without a start date (older
     * projects), from this month or the end month, whichever is first.
     */
    function monthRange(startDate, endDate, today) {
        const now = monthIndex(today) !== null ? monthIndex(today) : monthIndex(new Date().toISOString());
        const s = monthIndex(startDate);
        const e = monthIndex(endDate);
        const from = s !== null ? s : (e !== null ? Math.min(now, e) : now);
        let to = e !== null && e >= from ? e + MONTHS_AFTER_END : from + MONTHS_AHEAD;
        // Never short of this month: a finished project's money can still be due now.
        to = Math.max(to, now);
        return { from, to };
    }

    /** True when a "YYYY-MM" lies outside the project's months. */
    function isOutside(month, startDate, endDate, today) {
        const r = monthRange(startDate, endDate, today);
        const i = monthIndex(month);
        return i !== null && (i < r.from || i > r.to);
    }

    /** "at the end" / "2 months after the end" / '' - a month against the project's end. */
    function afterEndLabel(month, endDate) {
        const i = monthIndex(month);
        const e = monthIndex(endDate);
        if (i === null || e === null || i < e) return '';
        if (i === e) return 'at the end';
        const n = i - e;
        return n + (n === 1 ? ' month' : ' months') + ' after the end';
    }

    /**
     * The dropdown's months: the project's range plus any month already in
     * use outside it, so changing a date never silently moves a payment.
     */
    function monthOptions(startDate, endDate, used, today) {
        const r = monthRange(startDate, endDate, today);
        const options = [];
        for (let i = r.from; i <= r.to; i++) options.push({ value: monthKey(i), label: monthLabel(i), outside: false });
        (used || []).forEach(key => {
            const i = monthIndex(key);
            if (i === null || (i >= r.from && i <= r.to) || options.some(o => o.value === key)) return;
            options.push({ value: key, label: monthLabel(i), outside: true });
        });
        return options.sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
    }

    /** "18.000 €" and "18.450,50 €" (format.js), as amounts read everywhere. */
    const euro = n => root.CRMFormat.amount(n);

    /** "4.000 – 10.000 €", or one amount when both ends agree. */
    function euroRange(r) {
        return Math.round(r.min * 100) === Math.round(r.max * 100)
            ? euro(r.min)
            : root.CRMFormat.amountRange(r.min, r.max);
    }

    // ------------------------------------------------------------------
    // Drawing
    // ------------------------------------------------------------------

    function esc(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    const ICON_CHECK = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
    const ICON_TRASH = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 7h15"/><path d="M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2"/><path d="M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12"/></svg>';
    const ICON_PLUS = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
    const ICON_WARN = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>';

    const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

    /**
     * How each payment stands, for the bar: [{ month, amount, tone }] in
     * month order, tone paid, invoiced, late or due. `tones` (from the
     * reading view, which knows the invoices) wins; without it, the stored
     * tick and invoice number decide, and a month gone by is late.
     */
    function partsOf(list, tones) {
        const now = monthIndex(new Date().toISOString());
        return list.map((p, i) => ({
            month: p.month,
            amount: p.amount,
            tone: (tones && tones[i]) || (p.paid ? 'paid' : monthIndex(p.month) !== null && monthIndex(p.month) < now ? 'late' : p.invoice ? 'invoiced' : 'due')
        }))
            .filter(x => x.amount > 0.005)
            .sort((x, y) => (x.month < y.month ? -1 : x.month > y.month ? 1 : 0));
    }

    const TONE_WORD = { paid: 'received', invoiced: 'invoiced', late: 'overdue', due: 'expected' };

    /**
     * The sums under a list of payments, the same while reading and editing.
     *
     * A head line - planned against the budget, and what is still open - over
     * the bar of the budget (paymentBar), then a legend with each tone's sum.
     */
    function sumBlock(sum, ctx, parts) {
        if (sum.full) return fullBlock(sum, ctx, parts);
        const b = sum.budget;
        const open = openLabel(sum);
        const total = tone => parts.filter(x => x.tone === tone).reduce((t, x) => t + x.amount, 0);

        const key = (tone, label, value) =>
            `<li><span class="ppay-key is-${tone}" aria-hidden="true"></span>${esc(label)} <strong>${esc(value)}</strong></li>`;
        const keys = ['paid', 'invoiced', 'late', 'due']
            .map(t => (total(t) > 0.005 ? key(t, { paid: 'Paid', invoiced: 'Invoiced', late: 'Overdue', due: 'Expected' }[t], euro(total(t))) : ''))
            .join('')
            + (b && sum.unplanned.max > 0
                ? key('rest', 'Not planned yet', sum.unplanned.min > 0 ? euroRange(sum.unplanned) : 'up to ' + euro(sum.unplanned.max))
                : '');

        let note = '';
        if (!b) {
            note = '<p class="ppay-note">No budget set: the forecast uses the payments alone.</p>';
        } else if (sum.above > 0) {
            note = `<p class="ppay-note is-warn">${ICON_WARN}<span><strong>${esc(euro(sum.above))}</strong> above the ${b.min !== b.max ? 'max ' : ''}budget of ${esc(euro(b.max))}</span></p>`;
        }

        return `
            <div class="ppay-sum">
                <div class="ppay-sum-head">
                    <span class="ppay-sum-planned">Planned <strong>${esc(euro(sum.planned))}</strong>${b ? ` of ${esc(euroRange(b))}` : ''}</span>
                    <span class="ppay-sum-open${open.done ? ' is-done' : ''}">${open.html}</span>
                </div>
                ${paymentBar(sum, parts)}
                ${keys ? `<ul class="ppay-legend">${keys}</ul>` : ''}
                ${note}
            </div>`;
    }

    /**
     * Under a payment in full: whether it has come in, its bar, and the
     * budget for reference when it says something else.
     */
    function fullBlock(sum, ctx, parts) {
        const open = openLabel(sum);
        const b = budgetOf(ctx || {});
        const differs = b && (sum.planned < b.min - 0.005 || sum.planned > b.max + 0.005);
        return `
            <div class="ppay-sum">
                <div class="ppay-sum-head">
                    <span class="ppay-sum-planned">Payment in full <strong>${esc(euro(sum.planned))}</strong></span>
                    <span class="ppay-sum-open${open.done ? ' is-done' : ''}">${open.html}</span>
                </div>
                ${paymentBar(sum, parts)}
                ${differs ? `<p class="ppay-note">The budget is ${esc(euroRange(b))}; the forecast counts the payment.</p>` : ''}
            </div>`;
    }

    /**
     * The bar of the budget in the project sheet: each payment in month
     * order as wide as its amount, with its amount inside where it fits -
     * received green, invoiced blue, overdue red, expected grey. Budget no
     * payment covers yet follows in grey, the uncertain part of a range
     * (min to max) hatched. The bar scales to the budget, or to the payments
     * when they go past it, and then marks where the budget ends.
     */
    function paymentBar(sum, parts) {
        const b = sum.budget;
        const scale = Math.max(b ? b.max : 0, sum.planned) || 1;
        const pct = v => (Math.min(1, Math.max(0, v / scale)) * 100).toFixed(2) + '%';
        const line = x => `${monthName(x.month)}: ${euro(x.amount)}, ${TONE_WORD[x.tone]}`;

        const segs = parts.map(x =>
            `<span class="ppay-bar-seg is-${x.tone}" style="flex-basis:${pct(x.amount)}" title="${esc(line(x))}"><span class="ppay-bar-label">${esc(euro(x.amount))}</span></span>`).join('');
        let rest = '';
        if (b && sum.unplanned.max > 0.005) {
            const sure = sum.unplanned.min;
            const maybe = sum.unplanned.max - sum.unplanned.min;
            if (sure > 0.005) rest += `<span class="ppay-bar-seg is-rest" style="flex-basis:${pct(sure)}" title="${esc('Not planned yet: ' + euro(sure))}"></span>`;
            if (maybe > 0.005) rest += `<span class="ppay-bar-seg is-rest is-range" style="flex-basis:${pct(maybe)}" title="${esc('Up to the max budget: ' + euro(maybe))}"></span>`;
        }
        const mark = b && sum.above > 0 ? `<span class="ppay-bar-mark" style="left:${pct(b.max)}"></span>` : '';

        const label = parts.map(line);
        if (b && sum.unplanned.max > 0.005) label.push(`not planned yet ${euroRange(sum.unplanned)}`);
        if (b && sum.above > 0) label.push(`${euro(sum.above)} above the budget of ${euro(b.max)}`);
        if (b) label.push(`budget ${euroRange(b)}`);

        return `
            <div class="ppay-bar" role="img" aria-label="${esc(label.join('; '))}">
                ${segs}${rest}${mark}
            </div>`;
    }

    /** What is still open, or "Fully paid". */
    function openLabel(sum) {
        return sum.open.max <= 0.005
            ? { done: true, html: `${ICON_CHECK}Fully paid` }
            : { done: false, html: `<strong>${esc(euroRange(sum.open))}</strong> <span class="ppay-nowrap">still open</span>` };
    }

    // ---- A project card or list row: one bar ----

    /**
     * Under the card's figures (and in the list view's row): one thin bar of
     * the budget, each payment in month order as wide as its amount -
     * received green, overdue red, still expected grey - with a fine gap
     * between payments. Budget no payment covers yet is grey too, so the
     * bar reads as paid against the rest. The bar scales to the budget, or
     * to the payments when they go past it (overBudgetMark flags that by
     * the budget). No text: the tooltip lists every payment, the sheet
     * the rest. '' for a project without payments.
     */
    function cardSummary(project, today) {
        const list = parse(project && project.payments)
            .slice()
            .sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
        if (!list.length) return '';
        const sum = summarize(project, list);
        const now = monthIndex(today || new Date().toISOString());
        const isLate = x => !x.paid && monthIndex(x.month) !== null && monthIndex(x.month) < now;
        const unplanned = sum.budget && sum.unplanned.max > 0.005;
        const scale = Math.max(sum.budget ? sum.budget.max : 0, sum.planned) || 1;
        const pct = v => (Math.min(1, Math.max(0, v / scale)) * 100).toFixed(2) + '%';

        const segs = list.filter(x => x.amount > 0.005)
            .map(x => `<span class="ppay-seg ${x.paid ? 'is-paid' : isLate(x) ? 'is-late' : 'is-due'}" style="flex-basis:${pct(x.amount)}"></span>`)
            .join('')
            + (unplanned ? '<span class="ppay-seg is-rest"></span>' : '');

        const tip = list.map(x => `${sum.full ? 'Payment in full, ' : ''}${monthName(x.month)}: ${euro(x.amount)}, ${x.paid ? 'received' : isLate(x) ? 'overdue' : 'expected'}`);
        if (unplanned) tip.push(`Not planned yet: ${sum.unplanned.min > 0 ? euroRange(sum.unplanned) : 'up to ' + euro(sum.unplanned.max)}`);
        if (sum.above > 0) tip.push(`${euro(sum.above)} above the budget of ${euro(sum.budget.max)}`);
        tip.push(sum.open.max <= 0.005 ? 'Fully paid' : `Still open: ${euroRange(sum.open)}`);

        return `
            <div class="ppay-card" title="${esc(tip.join('\n'))}">
                <span class="ppay-track" aria-hidden="true">${segs}</span>
            </div>`;
    }

    /**
     * A small warning sign for beside a project's budget when its payments
     * add up to more than the budget; '' otherwise.
     */
    function overBudgetMark(project) {
        const list = parse(project && project.payments);
        if (!list.length) return '';
        const sum = summarize(project, list);
        if (!(sum.above > 0.005)) return '';
        const text = `Payments ${euro(sum.above)} above the budget of ${euro(sum.budget.max)}`;
        return `<span class="ppay-over-mark" title="${esc(text)}" aria-label="${esc(text)}">${ICON_WARN}</span>`;
    }

    // ---- Reading: the list, and the project's invoices ----

    /** How a payment stands by its invoice: the label and its tone. */
    const INVOICE_STATES = {
        paid: { label: 'Paid', tone: 'paid' },
        late: { label: 'Paid', tone: 'paid' },
        partial: { label: 'Part paid', tone: 'invoiced' },
        open: { label: 'Invoiced', tone: 'invoiced' },
        overdue: { label: 'Overdue', tone: 'overdue' },
        reminded: { label: 'Reminded', tone: 'overdue' }
    };

    const invoiceState = inv => INVOICE_STATES[inv.status] || INVOICE_STATES.open;
    const isOpen = inv => inv.outstanding > 0.005;
    const netOf = inv => (inv.net === null || inv.net === undefined ? inv.gross : inv.net) || 0;

    /** Net of the project's invoices that are out and not paid yet. */
    function invoicedOpen(invoices) {
        return (invoices || []).filter(i => !i.credit && isOpen(i))
            .reduce((sum, i) => sum + (Number(i.outstandingNet) || 0), 0);
    }

    /**
     * Which invoice belongs to which expected payment: one invoice each, the
     * nearest pair first. An invoice over the payment's amount (net, to the
     * euro) fits within half a year of its month; one over another amount
     * only within two months. Credit notes and invoices that fit nowhere
     * belong to no payment - they still show in the sheet's list. Returns
     * one invoice or null per payment.
     */
    function matchInvoices(list, invoices) {
        const out = list.map(() => null);
        const own = (invoices || []).filter(i => !i.credit && i.date);
        if (!own.length) return out;
        const pairs = [];
        list.forEach((p, pi) => own.forEach((inv, ii) => {
            const apart = Math.abs(monthIndex(p.month) - monthIndex(inv.date));
            const same = Math.abs(p.amount - netOf(inv)) <= 1;
            if (apart <= (same ? 6 : 2)) pairs.push({ pi, ii, same, apart });
        }));
        // The same amount before another one, then the nearer month, then the earlier invoice.
        pairs.sort((a, b) => (b.same - a.same) || (a.apart - b.apart)
            || (own[a.ii].date < own[b.ii].date ? -1 : own[a.ii].date > own[b.ii].date ? 1 : 0) || (a.pi - b.pi));
        const used = new Set();
        pairs.forEach(x => {
            if (out[x.pi] || used.has(x.ii)) return;
            out[x.pi] = own[x.ii];
            used.add(x.ii);
        });
        return out;
    }

    /** An invoice paid in full (on time or late) - a part payment leaves it open. */
    const invoicePaid = inv => !!inv && !inv.credit && (inv.status === 'paid' || inv.status === 'late');

    /**
     * Each payment's invoice, or null: the one it holds the number of; none
     * when it says so (''); else the nearest fit (matchInvoices) among the
     * invoices no other payment holds - but never an unpaid invoice for a
     * payment already ticked off by hand, which would open it again.
     */
    function linkInvoices(list, invoices) {
        const own = (invoices || []).filter(i => !i.credit && i.date);
        const out = list.map(() => null);
        const held = new Set();
        list.forEach((p, i) => {
            if (!p.invoice) return;
            const inv = own.find(x => x.number === p.invoice) || null;
            out[i] = inv;
            if (inv) held.add(inv.number);
        });
        const undecided = list.map((p, i) => ({ p, i })).filter(x => x.p.invoice === null || x.p.invoice === undefined);
        const guesses = matchInvoices(undecided.map(x => x.p), own.filter(inv => !held.has(inv.number)));
        guesses.forEach((inv, k) => {
            const { p, i } = undecided[k];
            if (inv && !(p.paid && !invoicePaid(inv))) out[i] = inv;
        });
        return out;
    }

    /** Whether a payment counts as paid: its invoice says so where it has one, else its tick. */
    const isPaid = (p, inv) => (inv ? invoicePaid(inv) : !!p.paid);

    /**
     * What sync() has to write: every payment whose invoice (held or found)
     * and paid state differ from what is stored. invoices: all of ours, each
     * with its project (CompanyInvoices). [{ project_id, name, month, amount,
     * invoice, paid, was }]
     */
    function reconcile(projects, invoices) {
        const byProject = new Map();
        (invoices || []).forEach(i => {
            if (!i.project) return;
            const id = Number(i.project.id);
            if (!byProject.has(id)) byProject.set(id, []);
            byProject.get(id).push(i);
        });
        const changes = [];
        (projects || []).forEach(p => {
            if (p.review_status === 'pending') return;
            const list = parse(p.payments);
            if (!list.length) return;
            const links = linkInvoices(list, byProject.get(Number(p.id)) || []);
            list.forEach((x, i) => {
                const inv = links[i];
                if (!inv) return;
                const paid = invoicePaid(inv);
                if (x.invoice !== inv.number || x.paid !== paid) {
                    changes.push({ project_id: Number(p.id), name: p.name || '', month: x.month, amount: x.amount, invoice: inv.number, paid, was: x.paid });
                }
            });
        });
        return changes;
    }

    // Changes sent once and still due (the server could not apply them) are
    // not sent again in this page: the reload they cause would ask again.
    const syncTried = new Set();
    let syncing = null;

    /**
     * Brings the payments in line with their invoices and saves what
     * changed. source: { items, projects } when the caller has them fresh
     * (Financials); else CompanyInvoices.fresh() reads them. Resolves with
     * the changes saved ([] for none, or when the invoices could not be read).
     */
    function sync(source) {
        if (syncing) return syncing;
        syncing = (async () => {
            let data = source;
            if (!data) {
                const CI = root.CompanyInvoices;
                if (!CI || !CI.fresh) return [];
                data = await CI.fresh();
            }
            if (!data || !Array.isArray(data.items) || !Array.isArray(data.projects)) return [];
            const key = c => [c.project_id, c.month, c.amount, c.invoice, c.paid].join('|');
            const changes = reconcile(data.projects, data.items).filter(c => !syncTried.has(key(c)));
            if (!changes.length) return [];
            changes.forEach(c => syncTried.add(key(c)));
            const response = await fetch('api/projects.php?action=link-payments', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken() },
                body: JSON.stringify({ payments: changes.map(c => ({ project_id: c.project_id, month: c.month, amount: c.amount, invoice: c.invoice, paid: c.paid })) })
            });
            const result = await response.json();
            if (!response.ok || !result.success) throw new Error(result.error || 'Request failed');
            if (result.linked > 0) document.dispatchEvent(new CustomEvent('crm:projects-changed'));
            return changes;
        })().catch(error => {
            console.error('Linking payments to their invoices failed:', error);
            return [];
        }).finally(() => { syncing = null; });
        return syncing;
    }

    /** "Paid: Website, Oct 2026 (0015/2026)" - for the payments a sync just marked paid; '' for none. */
    function syncMessage(changes) {
        const paid = (changes || []).filter(c => c.paid && !c.was);
        if (!paid.length) return '';
        if (paid.length === 1) return `Expected payment paid: ${paid[0].name}, ${monthName(paid[0].month)} (invoice ${paid[0].invoice})`;
        return `${paid.length} expected payments paid by their invoices`;
    }

    /**
     * The expected payments as a list, full width, with its sums. The line
     * under the budget that repeated them is gone (24.11.2026).
     *
     * `invoices`: the project's own invoices (Financials, admins), when they
     * are known. A payment then says how its invoice stands - invoiced,
     * overdue, reminded, paid - and carries its number; the sums show how
     * much of what is expected is invoiced.
     */
    function renderView(project, summaryEl, listEl, invoices) {
        if (!summaryEl || !listEl) return;
        const list = parse(project && project.payments);
        const sum = summarize(project, list);

        // Nothing under the budget any more: the list right below it carries
        // the count, what is still open and the warning above the budget.
        summaryEl.innerHTML = '';
        summaryEl.hidden = true;

        if (!list.length) {
            listEl.innerHTML = '';
            listEl.hidden = true;
            return;
        }

        const matched = linkInvoices(list, invoices);
        const tones = [];
        const startDate = project.start_date;
        const endDate = project.estimated_completion;
        const now = monthIndex(new Date().toISOString());
        const rows = list.map((p, i) => {
            const outside = isOutside(p.month, startDate, endDate, null);
            const after = afterEndLabel(p.month, endDate);
            const inv = matched[i];
            // With an invoice, the invoice says how it stands; without, the tick.
            const st = inv ? invoiceState(inv) : null;
            const paid = isPaid(p, inv);
            const late = !paid && (st ? st.tone === 'overdue' : monthIndex(p.month) < now);
            // Without the invoices (not an admin), the stored invoice number says it is out.
            const out = !paid && !late && (st ? st.tone === 'invoiced' : !invoices && !!p.invoice);
            const label = paid ? `${ICON_CHECK}Paid` : st ? esc(st.label) : late ? (p.invoice && !invoices ? 'Overdue' : 'Not invoiced') : out ? 'Invoiced' : 'Expected';
            tones[i] = paid ? 'paid' : late ? 'late' : out ? 'invoiced' : 'due';
            const hint = inv ? `Invoice ${inv.number}${inv.due && !paid ? `, due ${window.CRMFormat ? window.CRMFormat.date(inv.due) : inv.due}` : ''}` : '';
            return `
                <li class="ppay-item${paid ? ' is-paid' : ''}${late ? ' is-late' : ''}${out ? ' is-invoiced' : ''}">
                    <span class="ppay-num" aria-hidden="true">${sum.full ? '' : i + 1}</span>
                    <span class="ppay-item-month">${esc(monthName(p.month))}${inv ? `<span class="ppay-item-inv" title="${esc(hint)}">${esc(inv.number)}</span>` : ''}${after ? `<span class="ppay-item-after">${esc(after)}</span>` : ''}${outside ? '<span class="ppay-flag is-warn">outside project dates</span>' : ''}</span>
                    <span class="ppay-item-amount">${esc(euro(p.amount))}</span>
                    <span class="ppay-item-status"${hint ? ` title="${esc(hint)}"` : ''}>${label}</span>
                </li>`;
        }).join('');

        listEl.hidden = false;
        listEl.innerHTML = `
            <span class="detail-label">${sum.full ? 'Payment in full' : 'Expected payments'}</span>
            <ol class="ppay-items${sum.full ? ' is-full' : ''}">${rows}</ol>
            ${sumBlock(sum, project, partsOf(list, tones))}`;
    }

    /**
     * The project's invoices as a section of its sheet: number, date, what
     * it is for, how it stands, net. A row opens the invoice's PDF where
     * Bookkeeping has it. Empty and hidden without invoices.
     */
    function renderInvoices(sectionEl, invoices) {
        if (!sectionEl) return;
        const items = (invoices || []).slice().sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
        if (!items.length) {
            sectionEl.hidden = true;
            sectionEl.innerHTML = '';
            return;
        }
        const day = iso => (iso && window.CRMFormat ? window.CRMFormat.date(iso) : iso || '');
        const open = invoicedOpen(items);
        const rows = items.map(i => {
            const st = i.credit ? { label: 'Credit note', tone: 'plain' } : invoiceState(i);
            const label = st.tone === 'paid' && i.paid && i.paid.date ? `Paid ${day(i.paid.date)}`
                : st.label === 'Invoiced' && i.due ? `Due ${day(i.due)}` : st.label;
            const canOpen = !i.archived && i.id && window.Bookkeeping && window.Bookkeeping.preview;
            const no = canOpen
                ? `<button type="button" class="pinv-open" data-pinv-open="${i.id}" data-pinv-file="${esc(i.file || '')}" title="Open the invoice">${esc(i.number)}</button>`
                : esc(i.number);
            return `
                <li class="co-inv pinv is-${st.tone}">
                    <span class="co-inv-no">${no}</span>
                    <span class="co-inv-date">${esc(day(i.date))}</span>
                    <span class="co-inv-what" title="${esc(i.subject || '')}">${esc(i.subject || '')}</span>
                    <span class="co-inv-state">${esc(label)}</span>
                    <span class="co-inv-amount">${esc(euro(netOf(i)))}</span>
                </li>`;
        }).join('');
        sectionEl.hidden = false;
        sectionEl.innerHTML = `
            <div class="ov-section-head">
                <h3 class="overview-section-title">Invoices</h3>
                ${open > 0.005 ? `<span class="pinv-open-sum"><strong>${esc(euro(open))}</strong> open</span>` : ''}
            </div>
            <ul class="co-invoices">${rows}</ul>`;
        if (!sectionEl.dataset.bound) {
            sectionEl.dataset.bound = '1';
            sectionEl.addEventListener('click', e => {
                const btn = e.target.closest('[data-pinv-open]');
                if (btn && window.Bookkeeping && window.Bookkeeping.preview) {
                    window.Bookkeeping.preview(`api/bookkeeping.php?action=download-pdf&id=${btn.getAttribute('data-pinv-open')}`, btn.getAttribute('data-pinv-file'));
                }
            });
        }
    }

    // ---- Editing ----

    const editor = {
        el: null,
        fields: null,
        // The project's own invoices while it is edited (setInvoices), [] without.
        projectId: null,
        invoices: [],
        // 'partial': any number of rows; 'full': exactly one, the payment in full.
        mode: 'partial',
        rows: [],   // { key, month, amount (text as typed), paid, invoice (number, '' none, null undecided) }
        seq: 0
    };

    const MODES = [
        { key: 'partial', label: 'Partial', hint: 'Several payments, each in a month of the project' },
        { key: 'full', label: 'In full', hint: 'The whole project in one payment - also after it has ended' }
    ];

    function context() {
        const f = editor.fields;
        return {
            start: f.start.value,
            end: f.end.value,
            budget_min: typed(f.min.value),
            budget_max: typed(f.max.value)
        };
    }

    /** The rows as payments; rows without a usable amount are left out. */
    function currentPayments() {
        const full = editor.mode === 'full';
        return editor.rows
            .map(r => {
                const inv = rowInvoice(r);
                return Object.assign({ month: r.month, amount: typed(r.amount), paid: inv ? invoicePaid(inv) : r.paid },
                    r.invoice === null || r.invoice === undefined ? {} : { invoice: r.invoice }, full ? { full: true } : {});
            })
            .filter(p => p.amount !== null && p.amount > 0);
    }

    function monthOptionsHtml(row, ctx, used) {
        return monthOptions(ctx.start, ctx.end, used, null).map(o => {
            const after = afterEndLabel(o.value, ctx.end);
            return `<option value="${esc(o.value)}"${o.value === row.month ? ' selected' : ''}>${esc(o.label)}${after ? ' · ' + esc(after) : ''}${o.outside ? ' (outside dates)' : ''}</option>`;
        }).join('');
    }

    /** What a payment in full starts at: the budget (its middle for a range), else nothing. */
    function defaultFullAmount(ctx) {
        const b = budgetOf(ctx);
        if (!b) return '';
        const v = b.min === b.max ? b.max : (b.min + b.max) / 2;
        return root.CRMAmount ? root.CRMAmount.format(v) : String(Math.round(v * 100) / 100);
    }

    /** Where a payment in full starts: the end month, else this month - inside the months on offer. */
    function defaultFullMonth(ctx) {
        const r = monthRange(ctx.start, ctx.end, null);
        const e = monthIndex(ctx.end);
        const now = monthIndex(new Date().toISOString());
        const pick = e !== null ? e : now;
        return monthKey(Math.min(r.to, Math.max(r.from, pick)));
    }

    /**
     * Partial to full: the rows become one payment - what they add up to
     * (the budget when there are none), in the last of their months, paid
     * when all of them were. Full to partial: the payment stays, as the
     * first of the partial payments.
     */
    function switchMode(mode) {
        if (mode === editor.mode) return;
        const ctx = context();
        if (mode === 'full') {
            const amounts = editor.rows.map(r => typed(r.amount)).filter(n => n !== null && n > 0);
            const total = amounts.reduce((a, b) => a + b, 0);
            const months = editor.rows.map(r => r.month).sort();
            editor.rows = [{
                key: ++editor.seq,
                month: months.length ? months[months.length - 1] : defaultFullMonth(ctx),
                amount: total > 0 ? (root.CRMAmount ? root.CRMAmount.format(total) : String(total)) : defaultFullAmount(ctx),
                paid: editor.rows.length > 0 && editor.rows.every(r => r.paid)
            }];
        }
        editor.mode = mode;
        renderEditor(`[data-ppay-mode="${mode}"]`);
    }

    function modeSwitch() {
        return `<div class="segmented ppay-mode" role="group" aria-label="How the project is paid">${MODES.map(m => {
            const on = m.key === editor.mode;
            return `<button type="button" class="segmented-btn${on ? ' active' : ''}" aria-pressed="${on}" data-ppay-mode="${m.key}" title="${esc(m.hint)}">${esc(m.label)}</button>`;
        }).join('')}</div>`;
    }

    /** The invoice a row in the editor stands for: held, or found while undecided. */
    function rowInvoice(r) {
        const own = editor.invoices.filter(i => !i.credit && i.date);
        if (r.invoice) return own.find(i => i.number === r.invoice) || null;
        if (r.invoice === '') return null;
        const others = editor.rows.filter(x => x !== r && x.invoice).map(x => x.invoice);
        const guess = matchInvoices([{ month: r.month, amount: typed(r.amount) || 0 }], own.filter(i => !others.includes(i.number)))[0];
        return guess && !(r.paid && !invoicePaid(guess)) ? guess : null;
    }

    /**
     * A row's paid state. Without invoices on the project: the Paid tick.
     * With them, one select: not paid, paid (by hand), or one of the
     * invoices - which then says whether it is paid.
     */
    function paidControl(r, label) {
        const own = editor.invoices.filter(i => !i.credit && i.date);
        if (!own.length) {
            return `<button type="button" class="ppay-paid" data-ppay-paid role="checkbox" aria-checked="${r.paid}"
                title="${r.paid ? 'Mark as not paid' : 'Mark as paid'}">
                <span class="ppay-paid-box" aria-hidden="true">${ICON_CHECK}</span>Paid
            </button>`;
        }
        const inv = rowInvoice(r);
        const value = inv ? 'inv:' + inv.number : r.paid ? 'paid' : 'open';
        const opt = (v, text) => `<option value="${esc(v)}"${v === value ? ' selected' : ''}>${esc(text)}</option>`;
        return `<select class="form-select ov-field ppay-state${inv && invoicePaid(inv) ? ' is-paid' : ''}" data-ppay-state aria-label="${esc(label)}: paid or its invoice"
                title="With an invoice, the payment is paid when its invoice is paid in Bookkeeping">
            ${opt('open', 'Not paid')}${opt('paid', 'Paid')}
            ${own.map(i => opt('inv:' + i.number, `${i.number}${invoicePaid(i) ? ', paid' : ', open'}`)).join('')}
        </select>`;
    }

    function renderEditor(focusKey) {
        const el = editor.el;
        if (!el) return;
        const ctx = context();
        const used = editor.rows.map(r => r.month);
        const full = editor.mode === 'full';
        if (full && !editor.rows.length) {
            editor.rows = [{ key: ++editor.seq, month: defaultFullMonth(ctx), amount: defaultFullAmount(ctx), paid: false }];
        }

        if (full) {
            const r = editor.rows[0];
            el.innerHTML = `
                ${modeSwitch()}
                <ol class="ppay-rows is-full">
                    <li class="ppay-row${isPaid(r, rowInvoice(r)) ? ' is-paid' : ''}" data-ppay-row="${r.key}">
                        <select class="form-select ov-field ppay-month" data-ppay-month aria-label="Payment in full: expected in">
                            ${monthOptionsHtml(r, ctx, used)}
                        </select>
                        <span class="ppay-amount">
                            <input type="text" class="form-input ov-field" data-ppay-amount data-amount inputmode="decimal" autocomplete="off"
                                placeholder="Amount" aria-label="Payment in full: amount in euros" value="${esc(r.amount)}">
                            <span class="ppay-currency" aria-hidden="true">€</span>
                        </span>
                        ${paidControl(r, 'Payment in full')}
                    </li>
                </ol>
                <div class="ppay-foot">
                    <div class="ppay-status" data-ppay-status aria-live="polite"></div>
                </div>`;
            renderStatus();
            if (focusKey) {
                const target = el.querySelector(focusKey);
                if (target) target.focus();
            }
            return;
        }

        const rows = editor.rows.map((r, i) => {
            const n = i + 1;
            const outside = isOutside(r.month, ctx.start, ctx.end);
            return `
                <li class="ppay-row${isPaid(r, rowInvoice(r)) ? ' is-paid' : ''}" data-ppay-row="${r.key}">
                    <span class="ppay-num" aria-hidden="true">${n}</span>
                    <select class="form-select ov-field ppay-month${outside ? ' is-outside' : ''}" data-ppay-month aria-label="Payment ${n}: month">
                        ${monthOptionsHtml(r, ctx, used)}
                    </select>
                    <span class="ppay-amount">
                        <input type="text" class="form-input ov-field" data-ppay-amount data-amount inputmode="decimal" autocomplete="off"
                            placeholder="Amount" aria-label="Payment ${n}: amount in euros" value="${esc(r.amount)}">
                        <span class="ppay-currency" aria-hidden="true">€</span>
                    </span>
                    ${paidControl(r, 'Payment ' + n)}
                    <button type="button" class="ppay-remove" data-ppay-remove aria-label="Remove payment ${n}" title="Remove payment">${ICON_TRASH}</button>
                </li>`;
        }).join('');

        el.innerHTML = `
            ${modeSwitch()}
            ${editor.rows.length ? `<ol class="ppay-rows">${rows}</ol>` : ''}
            <div class="ppay-foot">
                <button type="button" class="ov-add-btn ppay-add" data-ppay-add>${ICON_PLUS}Add payment</button>
                <div class="ppay-status" data-ppay-status aria-live="polite"></div>
            </div>`;

        renderStatus();

        if (focusKey) {
            const target = el.querySelector(focusKey);
            if (target) target.focus();
        }
    }

    /** The lines under the rows; redrawn on every keystroke, the rows are not. */
    function renderStatus() {
        const box = editor.el && editor.el.querySelector('[data-ppay-status]');
        if (!box) return;
        const ctx = context();
        const payments = currentPayments();

        if (editor.mode === 'full') {
            const r = editor.rows[0];
            const after = r ? afterEndLabel(r.month, ctx.end) : '';
            box.innerHTML = (payments.length ? sumBlock(summarize(ctx, payments), ctx, partsOf(payments)) : '')
                + `<p class="ppay-note">The whole project in one payment${after ? ', expected ' + esc(after) : ''}. Pick a month after the end when the invoice is paid later.</p>`;
            return;
        }

        if (!editor.rows.length) {
            box.innerHTML = '<p class="ppay-note">Without payments, the forecast counts the budget at the project’s end.</p>';
            return;
        }

        box.innerHTML = sumBlock(summarize(ctx, payments), ctx, partsOf(payments));
    }

    /** The first month of the range no payment uses yet, else the last one used. */
    function nextMonth() {
        const ctx = context();
        const used = editor.rows.map(r => r.month);
        const free = monthOptions(ctx.start, ctx.end, []).find(o => used.indexOf(o.value) < 0);
        if (free) return free.value;
        const r = monthRange(ctx.start, ctx.end);
        return used.length ? used[used.length - 1] : monthKey(r.from);
    }

    function rowOf(target) {
        const li = target.closest('[data-ppay-row]');
        const key = li ? Number(li.getAttribute('data-ppay-row')) : null;
        return editor.rows.find(r => r.key === key) || null;
    }

    function init(options) {
        if (editor.el || !options || !options.editor) return;
        editor.el = options.editor;
        editor.fields = options.fields;
        const el = editor.el;

        el.addEventListener('click', e => {
            const btn = e.target.closest('button');
            if (!btn || !el.contains(btn)) return;
            if (btn.hasAttribute('data-ppay-mode')) {
                switchMode(btn.getAttribute('data-ppay-mode'));
                return;
            }
            if (btn.hasAttribute('data-ppay-add')) {
                const key = ++editor.seq;
                editor.rows.push({ key, month: nextMonth(), amount: '', paid: false });
                renderEditor(`[data-ppay-row="${key}"] [data-ppay-amount]`);
                return;
            }
            const row = rowOf(btn);
            if (!row) return;
            if (btn.hasAttribute('data-ppay-paid')) {
                row.paid = !row.paid;
                renderEditor(`[data-ppay-row="${row.key}"] [data-ppay-paid]`);
            } else if (btn.hasAttribute('data-ppay-remove')) {
                const i = editor.rows.indexOf(row);
                editor.rows.splice(i, 1);
                const next = editor.rows[Math.min(i, editor.rows.length - 1)];
                renderEditor(next ? `[data-ppay-row="${next.key}"] [data-ppay-remove]` : '[data-ppay-add]');
            }
        });

        el.addEventListener('input', e => {
            if (!e.target.hasAttribute('data-ppay-amount')) return;
            const row = rowOf(e.target);
            if (!row) return;
            row.amount = e.target.value;
            e.target.classList.remove('is-invalid');
            renderStatus();
        });

        el.addEventListener('change', e => {
            if (e.target.hasAttribute('data-ppay-state')) {
                const row = rowOf(e.target);
                if (!row) return;
                const v = e.target.value;
                // Picking one stops the guessing: an invoice, or none on purpose.
                if (v.indexOf('inv:') === 0) {
                    row.invoice = v.slice(4);
                } else {
                    row.invoice = '';
                    row.paid = v === 'paid';
                }
                renderEditor(`[data-ppay-row="${row.key}"] [data-ppay-state]`);
                return;
            }
            if (!e.target.hasAttribute('data-ppay-month')) return;
            const row = rowOf(e.target);
            if (!row) return;
            row.month = e.target.value;
            renderEditor(`[data-ppay-row="${row.key}"] [data-ppay-month]`);
        });

        // Dates change the months on offer, the budget changes the lines.
        const f = editor.fields;
        [f.start, f.end].forEach(input => input.addEventListener('change', () => renderEditor()));
        [f.min, f.max].forEach(input => input.addEventListener('input', renderStatus));
    }

    /** Edit mode: the editor with this project's payments (none for a new project). */
    function edit(project) {
        editor.mode = modeOf(project);
        editor.rows = parse(project && project.payments).map(p => ({
            key: ++editor.seq,
            month: p.month,
            amount: root.CRMAmount ? root.CRMAmount.format(p.amount) : String(Math.round(p.amount * 100) / 100),
            paid: p.paid,
            invoice: p.invoice
        }));
        if (editor.projectId !== (project && project.id)) editor.invoices = [];
        renderEditor();
    }

    /**
     * The invoices of the project being looked at (app.js, once Financials
     * has them): the editor offers them, and redraws when it is open on it.
     */
    function setInvoices(projectId, invoices) {
        editor.projectId = projectId;
        editor.invoices = invoices || [];
        if (editor.el && editor.el.querySelector('[data-ppay-row]')) renderEditor();
    }

    /**
     * What to save: { payments } or, when a row has no usable amount,
     * { error } with that row's field marked and focused.
     */
    function read() {
        let bad = null;
        editor.rows.forEach(r => {
            const amount = typed(r.amount);
            const field = editor.el.querySelector(`[data-ppay-row="${r.key}"] [data-ppay-amount]`);
            const invalid = amount === null || amount <= 0;
            if (field) field.classList.toggle('is-invalid', invalid);
            if (invalid && !bad) bad = field;
        });
        if (bad) {
            bad.focus();
            return { error: editor.mode === 'full' ? 'The payment in full needs an amount above 0.' : 'Every expected payment needs an amount above 0.' };
        }
        return { payments: currentPayments() };
    }

    // ---- After a bookkeeping import: which expected payments came in? ----

    const ask = { modal: null, open: [], selected: new Set(), resolve: null, busy: false, returnFocus: null };

    function csrfToken() {
        const meta = document.querySelector('meta[name="csrf-token"]');
        return meta ? meta.getAttribute('content') : '';
    }

    /** "2026-10-03" -> "Oct 3"; anything else as it came. */
    function dayName(iso) {
        return root.CRMFormat.date(iso) || String(iso || '');
    }

    const sameAmount = (a, b) => Math.abs(a - b) < 0.005;

    /**
     * Shows every open expected payment, across all projects, and asks which
     * of them the imported income paid. incomes: [{ amount, party, date }],
     * amounts above 0. Payments of the same amount as an income are listed
     * first and labelled, but nothing is ticked for the user. Resolves with
     * how many payments were marked paid (0 when there was nothing to ask,
     * or the user chose "Not now").
     */
    async function askAfterImport(incomes) {
        const modal = document.getElementById('ppayPaidModal');
        if (!modal || !incomes || !incomes.length || ask.resolve) return 0;

        // With the invoices: a payment that has one is settled by it, not here.
        let projects = null;
        let invoices = null;
        try {
            if (root.CompanyInvoices && root.CompanyInvoices.fresh) {
                const fresh = await root.CompanyInvoices.fresh();
                projects = fresh.projects;
                invoices = fresh.items;
            }
        } catch (e) {
            invoices = null;
        }
        if (!Array.isArray(projects)) {
            try {
                const response = await fetch('api/projects.php?' + new URLSearchParams({ search: '', sort: 'name', order: 'ASC', scope: 'money' }));
                const result = await response.json();
                projects = result && result.success ? result.data : null;
            } catch (e) {
                projects = null;
            }
        }
        if (!Array.isArray(projects)) return 0;

        const open = [];
        projects.forEach(p => {
            // A project Claude proposed and nobody accepted yet is not ours.
            if (p.review_status === 'pending') return;
            const list = parse(p.payments);
            const links = invoices ? linkInvoices(list, invoices.filter(i => i.project && Number(i.project.id) === Number(p.id))) : list.map(() => null);
            list.forEach((x, i) => {
                if (x.paid || links[i]) return;
                const match = incomes.find(inc => sameAmount(inc.amount, x.amount)) || null;
                open.push({ key: open.length, project: p, month: x.month, amount: x.amount, full: x.full, match });
            });
        });
        if (!open.length) return 0;

        // Matching amounts first, then by month, oldest first.
        open.sort((a, b) => (!!b.match - !!a.match) || (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));

        ask.modal = modal;
        ask.open = open;
        ask.selected = new Set();
        ask.returnFocus = document.activeElement;
        bindAsk(modal);
        renderAsk(incomes);
        modal.classList.add('active');
        const first = modal.querySelector('[data-ppaid-key]');
        if (first) first.focus();

        return new Promise(resolve => { ask.resolve = resolve; });
    }

    function renderAsk(incomes) {
        const modal = ask.modal;
        const total = incomes.reduce((s, x) => s + x.amount, 0);
        modal.querySelector('#ppayPaidSub').textContent = incomes.length === 1
            ? `This import has one incoming payment of ${euro(total)}. Tick the expected payments it covers.`
            : `This import has ${incomes.length} incoming payments, ${euro(total)} in all. Tick the expected payments they cover.`;

        const shown = incomes.slice(0, 6);
        const incomeList = `
            <ul class="ppaid-incomes" aria-label="Income in this import">
                ${shown.map(inc => `
                    <li class="ppaid-income">
                        <span class="ppaid-income-amount">+${esc(euro(inc.amount))}</span>
                        <span class="ppaid-income-text">${esc(inc.party || 'Unknown sender')}${inc.date ? `<span class="ppaid-income-date">${esc(dayName(inc.date))}</span>` : ''}</span>
                    </li>`).join('')}
                ${incomes.length > shown.length ? `<li class="ppaid-income is-more">and ${incomes.length - shown.length} more</li>` : ''}
            </ul>`;

        const row = item => {
            const p = item.project;
            const id = 'ppaid-' + item.key;
            return `
                <li>
                    <label class="ppaid-row${item.match ? ' is-match' : ''}" for="${id}">
                        <input type="checkbox" id="${id}" data-ppaid-key="${item.key}"${ask.selected.has(item.key) ? ' checked' : ''}>
                        <span class="ppaid-row-main">
                            <span class="ppaid-row-name">${esc(p.name || 'Untitled project')}</span>
                            <span class="ppaid-row-meta">${esc([p.company, p.stage, item.full ? 'Payment in full' : ''].filter(Boolean).join(' · '))}</span>
                            ${item.match ? `<span class="ppaid-row-match">${ICON_CHECK}Same amount as ${esc(item.match.party || 'an income')}${item.match.date ? ' on ' + esc(dayName(item.match.date)) : ''}</span>` : ''}
                        </span>
                        <span class="ppaid-row-month">${esc(monthName(item.month))}</span>
                        <span class="ppaid-row-amount">${esc(euro(item.amount))}</span>
                    </label>
                </li>`;
        };

        const matches = ask.open.filter(x => x.match);
        const others = ask.open.filter(x => !x.match);
        const group = (title, items) => items.length ? `
            <section class="ppaid-group">
                <h3 class="ppaid-group-title">${esc(title)} <span>${items.length}</span></h3>
                <ul class="ppaid-list">${items.map(row).join('')}</ul>
            </section>` : '';

        modal.querySelector('#ppayPaidBody').innerHTML = incomeList
            + group('Matching amounts', matches)
            + group(matches.length ? 'Other open payments' : 'Open expected payments', others);
        updateAskCount();
    }

    function updateAskCount() {
        const n = ask.selected.size;
        const sum = ask.open.filter(x => ask.selected.has(x.key)).reduce((s, x) => s + x.amount, 0);
        ask.modal.querySelector('#ppayPaidCount').textContent = n ? `${plural(n, 'payment')} · ${euro(sum)}` : '';
        const confirm = ask.modal.querySelector('#ppayPaidConfirm');
        confirm.disabled = n === 0 || ask.busy;
        confirm.textContent = n ? `Mark ${n} as paid` : 'Mark as paid';
    }

    function closeAsk(marked) {
        if (!ask.modal) return;
        ask.modal.classList.remove('active');
        const resolve = ask.resolve;
        ask.resolve = null;
        if (ask.returnFocus && ask.returnFocus.focus) ask.returnFocus.focus();
        if (resolve) resolve(marked || 0);
    }

    async function confirmAsk() {
        const chosen = ask.open.filter(x => ask.selected.has(x.key));
        if (!chosen.length || ask.busy) return;
        ask.busy = true;
        updateAskCount();
        try {
            const response = await fetch('api/projects.php?action=mark-payments-paid', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken() },
                body: JSON.stringify({ payments: chosen.map(x => ({ project_id: x.project.id, month: x.month, amount: x.amount })) })
            });
            const result = await response.json();
            if (!response.ok || !result.success) throw new Error(result.error || 'Request failed');
            // Projects on screen (cards, forecast, an open sheet) catch up.
            document.dispatchEvent(new CustomEvent('crm:projects-changed'));
            closeAsk(result.marked);
        } catch (e) {
            const count = ask.modal.querySelector('#ppayPaidCount');
            count.textContent = 'Could not save: ' + e.message;
            count.classList.add('is-error');
        } finally {
            ask.busy = false;
            if (ask.modal.classList.contains('active')) updateAskCount();
        }
    }

    let askBound = false;
    function bindAsk(modal) {
        if (askBound) return;
        askBound = true;
        modal.addEventListener('click', e => {
            if (e.target.closest('[data-ppaid-close]')) closeAsk(0);
        });
        modal.addEventListener('change', e => {
            const box = e.target.closest('[data-ppaid-key]');
            if (!box) return;
            const key = Number(box.getAttribute('data-ppaid-key'));
            if (box.checked) ask.selected.add(key); else ask.selected.delete(key);
            modal.querySelector('#ppayPaidCount').classList.remove('is-error');
            updateAskCount();
        });
        modal.addEventListener('keydown', e => {
            if (e.key === 'Escape') { e.stopPropagation(); closeAsk(0); }
        });
        modal.querySelector('#ppayPaidConfirm').addEventListener('click', confirmAsk);
    }

    // ---- Set to Complete: has it all been paid? ----

    /**
     * Whether completing a project with these payments needs asking: unless
     * every payment is already marked paid and they cover the budget, a
     * finished project may still be owed money.
     */
    function needsCompleteCheck(project, payments) {
        const list = parse(payments);
        if (!list.length || list.some(x => !x.paid)) return true;
        const sum = summarize(project, list);
        return !sum.full && !!sum.budget && sum.unplanned.max > 0.005;
    }

    const done = { modal: null, project: null, list: [], answer: null, ticked: new Set(), rest: false, resolve: null, returnFocus: null };

    /**
     * Asks, when a project is set to Complete, whether everything has been
     * paid. project: the project as it is about to be saved (budget, dates,
     * name); payments: what the sheet is about to save.
     *
     * Resolves with the payments to save instead:
     *   yes, all paid       every payment marked paid (none stay none)
     *   not yet, partial    the open payments stay open; the ones ticked as
     *                       received are marked paid. Budget no payment
     *                       covers can be added as one more payment.
     *   not yet, otherwise  one payment in full, unpaid, with the amount and
     *                       the month it is expected in
     * or with null when the user goes back to editing.
     */
    function askOnComplete(project, payments) {
        const modal = document.getElementById('ppayCompleteModal');
        const list = parse(payments);
        if (!modal || done.resolve) return Promise.resolve({ payments: list });

        done.modal = modal;
        done.project = project || {};
        done.list = list;
        done.answer = null;
        done.ticked = new Set();
        done.amount = undefined;
        done.month = null;
        done.restMonth = null;
        done.returnFocus = document.activeElement;
        const sum = summarize(done.project, list);
        // Budget the payments leave open: offered as a final payment.
        done.restAmount = !sum.full && sum.budget && sum.unplanned.max > 0.005 ? sum.unplanned.max : 0;
        done.rest = done.restAmount > 0 && list.every(x => x.paid);
        bindComplete(modal);
        renderComplete();
        modal.classList.add('active');
        const first = modal.querySelector('[data-pdone-answer]');
        if (first) first.focus();
        return new Promise(resolve => { done.resolve = resolve; });
    }

    /** "Nov 2026 · this month" etc: months from half a year back to three months after the end (or after now). */
    function completeMonthOptions(selected) {
        const now = monthIndex(new Date().toISOString());
        const end = monthIndex(done.project.estimated_completion);
        const from = Math.min(now - 6, end === null ? now : end);
        const to = Math.max(now, end === null ? now : end) + MONTHS_AFTER_END;
        const out = [];
        for (let i = from; i <= to; i++) {
            const key = monthKey(i);
            const notes = [];
            if (i === now) notes.push('this month');
            const after = afterEndLabel(key, done.project.estimated_completion);
            if (after) notes.push(after);
            out.push(`<option value="${key}"${key === selected ? ' selected' : ''}>${esc(monthLabel(i))}${notes.length ? ' · ' + esc(notes.join(', ')) : ''}</option>`);
        }
        return out.join('');
    }

    function renderComplete() {
        const modal = done.modal;
        const p = done.project;
        const list = done.list;
        const open = list.filter(x => !x.paid);
        const partial = list.length > 0 && !isFull(list);
        const existingFull = isFull(list) ? list[0] : null;
        const nowKey = monthKey(monthIndex(new Date().toISOString()));

        modal.querySelector('#ppayCompleteSub').textContent =
            `${p.name || 'This project'} is now complete. Finished work can still be owed money - say what has come in, so the forecast and the cashflow stay right.`;

        const option = (value, title, text) => `
            <label class="pdone-choice${done.answer === value ? ' is-on' : ''}">
                <input type="radio" name="pdoneAnswer" value="${value}" data-pdone-answer${done.answer === value ? ' checked' : ''}>
                <span class="pdone-choice-text"><strong>${esc(title)}</strong><span>${esc(text)}</span></span>
            </label>`;

        const openSum = open.reduce((t, x) => t + x.amount, 0);
        let html = `<div class="pdone-choices" role="radiogroup" aria-label="Has everything been paid?">
            ${option('yes', 'Yes, everything is paid', list.length ? 'Every payment is marked as received.' : 'Nothing is left to come in.')}
            ${option('no', 'Not yet', partial && open.length
                ? `${euro(openSum)} in ${plural(open.length, 'payment')} still open - they stay in the forecast and the cashflow.`
                : 'The money still to come stays in the forecast (this month) and the cashflow.')}
        </div>`;

        if (done.answer === 'no' && partial) {
            const rows = open.map((x, i) => `
                <li><label class="pdone-pay">
                    <input type="checkbox" data-pdone-tick="${i}"${done.ticked.has(i) ? ' checked' : ''}>
                    <span class="pdone-pay-month">${esc(monthName(x.month))}</span>
                    <span class="pdone-pay-amount">${esc(euro(x.amount))}</span>
                </label></li>`).join('');
            html += `<div class="pdone-detail">
                ${open.length ? `<p class="pdone-label">Already received? Tick them - the rest stays open.</p><ul class="pdone-pays">${rows}</ul>` : ''}
                ${done.restAmount > 0 ? `
                <label class="pdone-pay pdone-rest">
                    <input type="checkbox" data-pdone-rest${done.rest ? ' checked' : ''}>
                    <span class="pdone-pay-month">Expect the rest of the budget (${esc(euro(done.restAmount))}) as a final payment in</span>
                    <select class="form-select" data-pdone-rest-month aria-label="Final payment expected in">${completeMonthOptions(done.restMonth || nowKey)}</select>
                </label>` : ''}
            </div>`;
        } else if (done.answer === 'no') {
            const amount = done.amount !== undefined ? done.amount
                : existingFull ? (root.CRMAmount ? root.CRMAmount.format(existingFull.amount) : String(existingFull.amount))
                : defaultFullAmount({ budget_min: p.budget_min, budget_max: p.budget_max });
            html += `<div class="pdone-detail">
                <p class="pdone-label">The payment still to come, as one payment in full:</p>
                <div class="pdone-fields">
                    <label class="pdone-field"><span>Amount</span>
                        <span class="ppay-amount"><input type="text" class="form-input" data-pdone-amount data-amount inputmode="decimal" autocomplete="off" value="${esc(amount)}" placeholder="Amount"><span class="ppay-currency" aria-hidden="true">€</span></span></label>
                    <label class="pdone-field"><span>Expected in</span>
                        <select class="form-select" data-pdone-month>${completeMonthOptions(done.month || (existingFull ? existingFull.month : nowKey))}</select></label>
                </div>
                <p class="pdone-error" data-pdone-error role="alert" hidden></p>
            </div>`;
        }

        modal.querySelector('#ppayCompleteBody').innerHTML = html;
        const confirm = modal.querySelector('#ppayCompleteConfirm');
        confirm.disabled = !done.answer;
        confirm.textContent = done.answer === 'yes' ? 'Save as paid' : done.answer === 'no' ? 'Save as open' : 'Save';
    }

    function closeComplete(result) {
        if (!done.modal) return;
        done.modal.classList.remove('active');
        const resolve = done.resolve;
        done.resolve = null;
        if (done.returnFocus && done.returnFocus.focus) done.returnFocus.focus();
        if (resolve) resolve(result);
    }

    function confirmComplete() {
        const list = done.list;
        if (done.answer === 'yes') {
            closeComplete({ payments: list.map(x => Object.assign({}, x, { paid: true })) });
            return;
        }
        if (done.answer !== 'no') return;

        if (list.length && !isFull(list)) {
            const open = list.filter(x => !x.paid);
            const out = list.map(x => {
                const i = open.indexOf(x);
                return Object.assign({}, x, { paid: x.paid || (i >= 0 && done.ticked.has(i)) });
            });
            if (done.rest && done.restAmount > 0) {
                out.push({ month: done.restMonth || monthKey(monthIndex(new Date().toISOString())), amount: Math.round(done.restAmount * 100) / 100, paid: false });
                out.sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
            }
            closeComplete({ payments: out.map(x => ({ month: x.month, amount: x.amount, paid: x.paid })) });
            return;
        }

        const field = done.modal.querySelector('[data-pdone-amount]');
        const amount = typed(field ? field.value : '');
        if (amount === null || amount <= 0) {
            const err = done.modal.querySelector('[data-pdone-error]');
            err.textContent = 'Enter the amount still to come, e.g. 12.000';
            err.hidden = false;
            if (field) { field.classList.add('is-invalid'); field.focus(); }
            return;
        }
        const month = done.modal.querySelector('[data-pdone-month]').value;
        closeComplete({ payments: [{ month, amount: Math.round(amount * 100) / 100, paid: false, full: true }] });
    }

    let doneBound = false;
    function bindComplete(modal) {
        if (doneBound) return;
        doneBound = true;
        modal.addEventListener('click', e => {
            if (e.target.closest('[data-pdone-close]')) closeComplete(null);
        });
        modal.addEventListener('change', e => {
            const t = e.target;
            if (t.hasAttribute('data-pdone-answer')) {
                done.answer = t.value;
                renderComplete();
                const again = modal.querySelector(`[data-pdone-answer][value="${t.value}"]`);
                if (again) again.focus();
            } else if (t.hasAttribute('data-pdone-tick')) {
                const i = Number(t.getAttribute('data-pdone-tick'));
                if (t.checked) done.ticked.add(i); else done.ticked.delete(i);
            } else if (t.hasAttribute('data-pdone-rest')) {
                done.rest = t.checked;
            } else if (t.hasAttribute('data-pdone-rest-month')) {
                done.restMonth = t.value;
                done.rest = true;
                const box = modal.querySelector('[data-pdone-rest]');
                if (box) box.checked = true;
            } else if (t.hasAttribute('data-pdone-month')) {
                done.month = t.value;
            }
        });
        modal.addEventListener('input', e => {
            if (e.target.hasAttribute('data-pdone-amount')) {
                done.amount = e.target.value;
                e.target.classList.remove('is-invalid');
            }
        });
        modal.addEventListener('keydown', e => {
            if (e.key === 'Escape') { e.stopPropagation(); closeComplete(null); }
            if (e.key === 'Enter' && e.target.matches('input[type="text"]')) { e.preventDefault(); confirmComplete(); }
        });
        modal.querySelector('#ppayCompleteConfirm').addEventListener('click', confirmComplete);
    }

    root.ProjectPayments = {
        sync, syncMessage, reconcile, linkInvoices, setInvoices,
        // numbers
        parse, isFull, modeOf, budgetOf, summarize, monthRange, monthOptions, isOutside, afterEndLabel, monthName, euro, euroRange,
        // sheet
        init, edit, read, renderView, renderInvoices, matchInvoices, invoicedOpen, cardSummary, overBudgetMark,
        // set to Complete
        needsCompleteCheck, askOnComplete,
        // bookkeeping
        askAfterImport
    };
})(typeof window !== 'undefined' ? window : globalThis);
