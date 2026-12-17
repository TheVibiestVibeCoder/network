/**
 * The Insights tab (admins): how the company developed, from history only.
 *
 * Three views - Overview, Sales, Customers - over one period (a year, the
 * last 12 months or all). The figures come from insights-calc.js; here they
 * are drawn. Read: the projects (api/projects.php), their history and the
 * archived ones (api/insights.php), the companies (companies.js) and our
 * invoices as Financials matches them to companies and projects
 * (financials.js, CompanyInvoices.items).
 *
 * A customer's name opens the company's sheet. Every bar, slice, block and
 * month of a chart opens its details: the invoices, projects or customers
 * it is made of (InsightsCalc.drill), each opening its sheet.
 */
(function () {
    'use strict';

    const IC = window.InsightsCalc;
    const F = window.CRMFormat;
    const VIEWS = [['overview', 'Overview'], ['sales', 'Sales'], ['customers', 'Customers']];
    const VIEW_KEY = 'crm.insights.view';
    const PERIOD_KEY = 'crm.insights.period';
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const NONE_TONE = 'var(--product-none)';

    const state = {
        view: stored(VIEW_KEY, 'overview'),
        // A year is not kept: the page opens on the running one, also after New Year.
        period: /^(12m|all)$/.test(stored(PERIOD_KEY, '')) ? stored(PERIOD_KEY, '') : null,
        data: null,
        parts: null,
        reasons: {},
        loading: false,
        error: null
    };
    let els = null;

    function stored(key, fallback) {
        try {
            return localStorage.getItem(key) || fallback;
        } catch (e) {
            return fallback;
        }
    }

    function store(key, value) {
        try {
            localStorage.setItem(key, value);
        } catch (e) {
            // Not remembering it is fine.
        }
    }

    const esc = value => String(value == null ? '' : value)
        .replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const money = v => F.amountShort(v || 0);
    const pct = v => (v === null || v === undefined ? '—' : Math.round(v * 100) + '%');
    const P = v => (Math.round(v * 10000) / 100) + '%';
    const days = n => (n === null || n === undefined ? '—' : Math.round(n) + (Math.round(n) === 1 ? ' day' : ' days'));
    const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

    /**
     * What a click on a part of a chart opens: { title, sub, sections:
     * [{ label, q }] }, q as InsightsCalc.drill takes it. Kept per render;
     * the element carries its index.
     */
    let drills = [];
    function act(desc) {
        drills.push(desc);
        return ` data-drill="${drills.length - 1}" role="button" tabindex="0"`;
    }
    const range = (start, end) => ({ start, end });
    const periodRange = () => range(state.parts.period.start, state.parts.period.end);
    const clampTo = (r, outer) => range(r.start < outer.start ? outer.start : r.start, r.end > outer.end ? outer.end : r.end);
    function quarterRange(q) {
        const start = q.slice(0, 4) + '-' + String((+q.slice(6) - 1) * 3 + 1).padStart(2, '0') + '-01';
        const end = IC.lastDay(IC.addMonths(start.slice(0, 7), 2));
        return range(start, end < state.data.today ? end : state.data.today);
    }
    const monthRange = m => range(m + '-01', IC.lastDay(m) < state.data.today ? IC.lastDay(m) : state.data.today);
    const monthName = m => monthLabel(m) + ' ' + m.slice(0, 4);

    const ARROWS = {
        up: '<path d="M12 19V5"/><path d="M5.5 11.5L12 5l6.5 6.5"/>',
        down: '<path d="M12 5v14"/><path d="M5.5 12.5L12 19l6.5-6.5"/>'
    };

    /** A trend arrow: up or down, green when that is good, red when not. */
    function arrow(up, good) {
        return `<svg class="ins-arrow ${good ? 'is-good' : 'is-bad'}" viewBox="0 0 24 24" role="img" aria-label="${up ? 'Up' : 'Down'}">${ARROWS[up ? 'up' : 'down']}</svg>`;
    }

    /** A change as an arrow and its size: "↑ 338%". Down is good where lower is better. */
    function changeBadge(d, lowerIsBetter) {
        const n = Math.round(Math.abs(d) * 100);
        if (!n) return '<span class="ins-delta">0%</span>';
        const up = d > 0;
        return `<span class="ins-delta ${up !== !!lowerIsBetter ? 'is-good' : 'is-bad'}">${arrow(up, up !== !!lowerIsBetter)}${n}%</span>`;
    }

    /** Against the period before: the arrow, then "2025: 33%" (or another label for what came before). */
    function trend(cur, prev, fmt, lowerIsBetter, label) {
        if (prev === null || prev === undefined || cur === null || cur === undefined) return '';
        const p = state.parts.period;
        if (!p.prev && !label) return '';
        const name = label || (p.kind === 'year' ? String(p.year - 1) : 'Before');
        const same = fmt(cur) === fmt(prev);
        const up = cur > prev;
        return `<span class="ins-trend">${same ? '' : arrow(up, up !== !!lowerIsBetter)}<span class="ins-was">${esc(name)}: <b>${esc(fmt(prev))}</b></span></span>`;
    }

    function monthLabel(m) {
        return MONTHS[+m.slice(5, 7) - 1];
    }

    /** A clean top for an axis and its steps: 0 to max in 2 to 5 steps. */
    function scale(max, steps) {
        const top = Math.max(max, 1);
        const build = n => {
            const raw = top / n;
            const mag = Math.pow(10, Math.floor(Math.log10(raw)));
            const step = [1, 2, 2.5, 5, 10].map(f => f * mag).find(s => s >= raw) || 10 * mag;
            const ticks = [];
            for (let v = 0; v <= top + step * 0.001; v += step) ticks.push(v);
            if (ticks[ticks.length - 1] < top) ticks.push(ticks[ticks.length - 1] + step);
            return { max: ticks[ticks.length - 1], ticks };
        };
        // One line more when it brings the top closer to the data (22 days:
        // 0-10-20-30 rather than 0-20-40); otherwise the fewer lines.
        const few = build(steps || 4);
        const more = build((steps || 4) + 1);
        return more.max < few.max ? more : few;
    }

    /** Text on a coloured block: white on a dark one, navy on a light one. */
    function inkOn(hex) {
        const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
        if (!m) return 'is-dark';
        const n = parseInt(m[1], 16);
        const lum = (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
        return lum > 0.6 ? 'is-dark' : 'is-light';
    }

    // ------------------------------------------------------------------
    // Pieces every chart is made of
    // ------------------------------------------------------------------

    function grid(sc, fmt) {
        return sc.ticks.map(v => {
            const top = P(1 - v / sc.max);
            return `<span class="ins-gl${v === 0 ? ' is-base' : ''}" style="top:${top}"></span><span class="ins-yl" style="top:${top}">${esc(v === 0 ? '0' : fmt(v))}</span>`;
        }).join('');
    }

    function xLabels(list) {
        return list.map(x => `<span class="ins-xl${x.cls ? ' ' + x.cls : ''}" style="left:${x.left}">${esc(x.label)}</span>`).join('');
    }

    function path(points) {
        return points.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
    }

    function card(cls, head, body, note) {
        return `<section class="ins-card${cls ? ' ' + cls : ''}">${head}${body}${note ? `<p class="ins-note">${note}</p>` : ''}</section>`;
    }

    /** A card's title, a line below it (text, or { html }) and a legend on the right. */
    function head(title, sub, right) {
        const line = sub && sub.html ? sub.html : esc(sub);
        return `<div class="ins-head"><div><h2 class="ins-h">${esc(title)}</h2>${sub ? `<p class="ins-sub">${line}</p>` : ''}</div>${right || ''}</div>`;
    }

    function legend(items) {
        return `<div class="ins-legend">${items.map(([key, label]) => `<span>${key}${esc(label)}</span>`).join('')}</div>`;
    }

    const sw = color => `<span class="ins-sw" style="background:${color}"></span>`;
    const lk = color => `<span class="ins-lk" style="background:${color}"></span>`;

    function empty(text) {
        return `<p class="ins-empty">${esc(text)}</p>`;
    }

    function kpi(label, value, sub, extra, attrs) {
        return `<div class="ins-kpi${attrs ? ' is-act' : ''}"${attrs || ''}><span class="ins-kpi-l">${esc(label)}</span><span class="ins-kpi-v">${value}</span>${sub ? `<span class="ins-kpi-s">${sub}</span>` : ''}${extra || ''}</div>`;
    }

    // ------------------------------------------------------------------
    // Overview
    // ------------------------------------------------------------------

    const ICONS = {
        good: '<path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/>',
        warn: '<path d="M12 3.5l9.5 16.5h-19z"/><path d="M12 10v4.5"/><path d="M12 17.5h.01"/>',
        info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>'
    };

    /**
     * The findings as cards: what it is about, its value big, below it the
     * arrow and the value before, or a short note; a click goes where it is shown.
     */
    function highlights(list) {
        if (!list.length) return '';
        const FMT = { money, pct, count: String, text: String };
        return `<div class="ins-hls ins-span-12">${list.map(h => {
            const fmt = FMT[h.kind] || String;
            const below = h.prev !== null && h.prev !== undefined ? trend(h.value, h.prev, fmt, h.lower, h.prevLabel) : '';
            const inner = `<span class="ins-hl-top"><svg class="ins-hl-ic" viewBox="0 0 24 24" aria-hidden="true">${ICONS[h.tone] || ICONS.info}</svg>${esc(h.title)}</span>
                <span class="ins-hl-f">${esc(fmt(h.value))}${below || !h.note ? '' : `<small>${esc(h.note)}</small>`}</span>
                ${below ? `<span class="ins-hl-s">${below}</span>` : ''}`;
            // A finding without a card of its own to go to stays where it is.
            return h.view
                ? `<button type="button" class="ins-hl is-${h.tone}" data-goto="${esc(h.view)}">${inner}<svg class="ins-go" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button>`
                : `<div class="ins-hl is-${h.tone} is-static">${inner}</div>`;
        }).join('')}</div>`;
    }

    /** The period and the one before as two bars, the earlier one pale. */
    function compareBars(cur, prev) {
        const p = state.parts.period;
        if (!p.prev || prev === null || prev === undefined) return '';
        const max = Math.max(cur, prev, 1);
        const line = (label, v, cls) => `<span class="ins-cmp-y">${esc(label)}</span>
            <span class="ins-cmp-t">${v > 0 ? `<span class="ins-cmp-b${cls}" style="width:${P(v / max)}"></span>` : ''}</span>
            <span class="ins-cmp-v">${v}</span>`;
        const names = p.kind === 'year' ? [String(p.year - 1), p.running ? p.year + ' so far' : String(p.year)] : ['Before', '12 months'];
        return `<div class="ins-cmp" aria-hidden="true">${line(names[0], prev, ' is-prev')}${line(names[1], cur, '')}</div>`;
    }

    function overviewKpis(k) {
        const plain = (cur, prev) => {
            const p = state.parts.period;
            if (!p.prev || prev === null || !prev) return '';
            return ' ' + changeBadge((cur - prev) / prev);
        };
        return `<div class="ins-kpis is-two ins-span-12">
            ${kpi('Customers', String(k.customers), `${k.newCustomers} new, ${k.returning} returning${plain(k.customers, k.customersPrev)}`, compareBars(k.customers, k.customersPrev),
                act({ title: 'Customers', sections: [{ q: { what: 'customers', range: periodRange(), which: 'all' } }] }))}
            ${kpi('Won', `${k.won}<small>${k.won === 1 ? 'project' : 'projects'}</small>`, `${k.wonVolume ? esc(money(k.wonVolume)) + ' in orders' : 'No order yet'}${plain(k.won, k.wonPrev)}`, compareBars(k.won, k.wonPrev),
                act({ title: 'Won', sections: [{ q: { what: 'deals', by: 'decided', range: periodRange(), outcomes: ['won'] } }] }))}
        </div>`;
    }

    /** "+52% on 2025 to the same day": the period's revenue against the one before. */
    function revenueChange(k) {
        const p = state.parts.period;
        if (!p.prev || !k.revenuePrev) return '';
        const d = (k.revenue - k.revenuePrev) / Math.abs(k.revenuePrev);
        const vs = p.kind === 'year' ? 'on ' + (p.year - 1) + (p.running ? ' to the same day' : '') : 'on the 12 months before';
        return `<span class="ins-chg">${changeBadge(d)}</span> ${vs}`;
    }

    function revenueCard(c) {
        const p = state.parts.period;
        const n = c.months.length;
        const values = c.cur.map(x => x.value).concat(c.prev ? c.prev.map(x => x.value) : []);
        const sc = scale(Math.max.apply(null, values.concat([1])), 5);
        const pt = x => [x.x / n * 1000, 300 - Math.max(0, x.value) / sc.max * 300];
        const cur = c.cur.length ? [[0, 300]].concat(c.cur.map(pt)) : [];
        const prev = c.prev && c.prev.length ? [[0, 300]].concat(c.prev.map(pt)) : null;
        const last = c.cur[c.cur.length - 1];
        const prevLast = c.prev && c.prev[c.prev.length - 1];
        const every = n > 12 ? Math.ceil(n / 12) : 1;
        const labels = c.months.map((m, i) => ({ left: P((i + 0.5) / n), label: n > 12 ? monthLabel(m) + ' ' + m.slice(2, 4) : monthLabel(m) }))
            .filter((x, i) => i % every === 0);
        const prevName = p.kind === 'year' ? String(p.year - 1) : 'Before';
        const curName = p.kind === 'year' ? String(p.year) : (p.kind === '12m' ? 'Last 12 months' : 'All');
        // Each month a column to click: its invoices, and those of the same month before.
        const marks = c.cur.map((x, i) => {
            const sections = [{ label: p.kind === 'year' ? String(p.year) : null, q: { what: 'invoices', range: clampTo(monthRange(x.month), p) } }];
            if (c.prev && c.prev[i] && p.prev) {
                const m = IC.addMonths(x.month, -12);
                sections[0].label = sections[0].label || 'This period';
                sections.push({ label: prevName, q: { what: 'invoices', range: clampTo(range(m + '-01', IC.lastDay(m)), range(p.prev.start, IC.lastDay(c.prev[c.prev.length - 1].month))) } });
            }
            const desc = { title: monthName(x.month), sections };
            return `<span class="ins-xcol" style="left:${P(i / n)};width:${P(1 / n)}" title="${esc(monthName(x.month) + ': ' + money(x.value) + (c.prev && c.prev[i] ? ' (' + prevName + ': ' + money(c.prev[i].value) + ')' : ''))}"${act(desc)}>
                <span class="ins-xline" style="left:${P(x.x - i)}"></span>
                <span class="ins-xdot" style="left:${P(x.x - i)};top:${P(1 - Math.max(0, x.value) / sc.max)}"></span></span>`;
        }).join('');
        const body = !last ? empty('No invoices in this period.') : `
            <div class="ins-chart">
                <div class="ins-plot" style="height:250px" role="group" aria-label="${esc('Revenue added up: ' + money(last.value) + (prevLast ? ', ' + prevName + ' ' + money(prevLast.value) : ''))}">
                    ${grid(sc, money)}
                    <svg class="ins-svg" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
                        <path class="ins-area" d="${path(cur)} L${cur[cur.length - 1][0].toFixed(1)} 300 Z"/>
                        ${prev ? `<path class="ins-ln is-prev" d="${path(prev)}"/>` : ''}
                        <path class="ins-ln is-acc" d="${path(cur)}"/>
                    </svg>
                    ${marks}
                    ${prevLast ? `<span class="ins-pt is-prev" style="left:${P(prevLast.x / n)};top:${P(1 - prevLast.value / sc.max)}"></span>
                        <span class="ins-lab is-muted is-left" style="left:${P(prevLast.x / n)};top:${P(1 - prevLast.value / sc.max)}">${esc(prevName + ': ' + money(prevLast.value))}</span>` : ''}
                    <span class="ins-pt" style="left:${P(last.x / n)};top:${P(1 - last.value / sc.max)}"></span>
                    <span class="ins-lab${last.x / n > 0.85 ? ' is-left' : ''}" style="left:${P(last.x / n)};top:${P(1 - last.value / sc.max)}">${esc(money(last.value))}</span>
                    ${xLabels(labels)}
                </div>
            </div>`;
        const change = revenueChange(state.parts.kpis);
        return card('ins-span-8', head(p.kind === 'year' && p.running ? 'Revenue year to date' : 'Revenue added up', change ? { html: change } : '',
            prev ? legend([[lk('var(--c-accent)'), curName], [lk('var(--ins-prev)'), prevName]]) : ''), body);
    }

    function quartersCard(qs) {
        const sc = scale(Math.max.apply(null, qs.map(q => q.value).concat([1])), 3);
        const n = qs.length;
        const best = qs.reduce((b, q, i) => (q.value > qs[b].value ? i : b), 0);
        const years = [];
        qs.forEach((q, i) => {
            const y = years.find(x => x.year === q.year);
            if (y) y.to = i; else years.push({ year: q.year, from: i, to: i });
        });
        const body = `
            <div class="ins-chart is-two-rows">
                <div class="ins-plot" style="height:250px" role="group" aria-label="Revenue per quarter">
                    ${grid(sc, money)}
                    ${qs.map((q, i) => `<span class="ins-col${q.inPeriod ? '' : ' is-prev'}${q.partial ? ' is-part' : ''}" style="left:${P((i + 0.5) / n)};height:${P(Math.max(0, q.value) / sc.max)}" title="${esc(q.label + ' ' + q.year + ': ' + money(q.value) + (q.partial ? ' so far' : ''))}"${act({ title: q.label + ' ' + q.year, sections: [{ q: { what: 'invoices', range: quarterRange(q.quarter) } }] })}></span>`).join('')}
                    ${qs[best].value > 0 ? `<span class="ins-cap" style="left:${P((best + 0.5) / n)};bottom:${P(qs[best].value / sc.max)}">${esc(money(qs[best].value))}</span>` : ''}
                    ${qs[n - 1].partial && best !== n - 1 ? `<span class="ins-cap is-muted" style="left:${P((n - 0.5) / n)};bottom:${P(Math.max(0, qs[n - 1].value) / sc.max)}">so far</span>` : ''}
                    ${xLabels(qs.map((q, i) => ({ left: P((i + 0.5) / n), label: q.label })))}
                    ${xLabels(years.map(y => ({ left: P(((y.from + y.to) / 2 + 0.5) / n), label: y.year, cls: 'is-y2' })))}
                </div>
            </div>`;
        return card('ins-span-4', head('Revenue per quarter'), body);
    }

    /** "+1,2k €" / "−300 €": a result with its sign. */
    const signedMoney = v => (Math.round(v) > 0 ? '+' : '') + money(v);
    const toneOf = v => (Math.round(v) > 0 ? 'is-good' : Math.round(v) < 0 ? 'is-bad' : '');

    /**
     * The result of each month, from Bookkeeping: a profit rises green from
     * the zero line, a loss hangs red below it, the same month a year before
     * pale beside it. The month still running is lighter. A click lists the
     * month's payments in and out.
     */
    function netCard(nr) {
        const p = state.parts.period;
        const title = 'Net result per month';
        if (nr.unavailable) return card('ins-span-12', head(title), empty('Bookkeeping could not be read.'));
        if (nr.total === null) return card('ins-span-12', head(title), empty('No bank entries in this period.'));
        const n = nr.months.length;
        const values = [];
        nr.months.forEach(m => {
            if (m.result !== null) values.push(m.result);
            if (m.prev) values.push(m.prev.result);
        });
        const up = Math.max.apply(null, values.concat([0]));
        const down = -Math.min.apply(null, values.concat([0]));
        const step = scale(Math.max(up, down, 1), 4).ticks[1];
        // Room beyond the tallest bar for its figure, above and below.
        const top = up > 0 ? Math.ceil(up * 1.12 / step) * step : 0;
        const bottom = down > 0 ? Math.ceil(down * 1.2 / step) * step : 0;
        const span = Math.max(top + bottom, 1);
        const zero = bottom / span;
        const ticks = [];
        for (let v = -bottom; v <= top + step * 0.001; v += step) ticks.push(Math.round(v));
        const gridLines = ticks.map(v => {
            const t = P((top - v) / span);
            return `<span class="ins-gl${v === 0 ? ' is-base' : ''}" style="top:${t}"></span><span class="ins-yl" style="top:${t}">${esc(v === 0 ? '0' : signedMoney(v))}</span>`;
        }).join('');
        const bar = (v, left, cls) => (v >= 0
            ? `<span class="ins-nr-bar is-up${cls}" style="left:${left};bottom:${P(zero)};height:${P(v / span)}"></span>`
            : `<span class="ins-nr-bar is-down${cls}" style="left:${left};top:${P(1 - zero)};height:${P(-v / span)}"></span>`);
        const prevName = p.kind === 'year' ? String(p.year - 1) : 'Before';
        const hasPrev = nr.months.some(m => m.prev);
        const every = n > 12 ? Math.ceil(n / 12) : 1;
        const cols = nr.months.map((m, i) => {
            const mid = (i + 0.5) / n;
            const parts = [];
            if (m.prev) parts.push(bar(m.prev.result, `calc(${P(mid)} - 7px)`, ' is-prev'));
            if (m.result !== null) {
                parts.push(bar(m.result, m.prev ? `calc(${P(mid)} + 5px)` : P(mid), m.partial ? ' is-part' : ''));
                const at = m.result >= 0 ? `bottom:${P(zero + m.result / span)}` : `top:${P(1 - zero - m.result / span)}`;
                if (n <= 12) parts.push(`<span class="ins-nr-v ${m.result >= 0 ? 'is-up' : 'is-down'}" style="left:${m.prev ? `calc(${P(mid)} + 5px)` : P(mid)};${at}">${esc(signedMoney(m.result))}</span>`);
            }
            if (!parts.length) return '';
            const tip = monthName(m.month) + (m.partial ? ' so far' : '') + ': ' + (m.result !== null ? signedMoney(m.result) : 'no entries')
                + (m.prev ? ' (' + monthName(m.prev.month) + ': ' + signedMoney(m.prev.result) + ')' : '')
                + (m.open ? ', ' + plural(m.open, 'entry', 'entries') + ' without invoice' : '');
            const rows = m.result !== null ? IC.bankMonth(state.data, m.month) : null;
            const drill = rows ? act({
                title: monthName(m.month),
                when: 'Result ' + signedMoney(m.result) + (m.open ? ', ' + plural(m.open, 'entry', 'entries') + ' without invoice' : ''),
                sections: [
                    { label: 'In', list: rows.income, noun: ['payment', 'payments'] },
                    { label: 'Out', list: rows.costs, noun: ['payment', 'payments'] }
                ]
            }) : '';
            return `<span class="ins-nr-col" style="left:${P(i / n)};width:${P(1 / n)}" title="${esc(tip)}"${drill}></span>${parts.join('')}`;
        }).join('');
        const labels = nr.months.map((m, i) => ({ left: P((i + 0.5) / n), label: n > 12 ? monthLabel(m.month) + ' ' + m.month.slice(2, 4) : monthLabel(m.month) }))
            .filter((x, i) => i % every === 0);
        const totalName = p.kind === 'year' ? (p.running ? p.year + ' so far' : String(p.year)) : (p.kind === '12m' ? '12 months' : 'All');
        const sub = `<b class="ins-nr-total ${toneOf(nr.total)}">${esc(signedMoney(nr.total))}</b> ${esc(totalName)}`
            + (nr.prevTotal !== null ? ' ' + trend(nr.total, nr.prevTotal, signedMoney, false, p.kind === 'year' && p.running ? (p.year - 1) + ' to the same day' : null) : '');
        const keys = [[sw('var(--c-success)'), 'Profit'], [sw('var(--c-danger)'), 'Loss']];
        if (hasPrev) keys.push([sw('var(--ins-prev)'), prevName]);
        const body = `
            <div class="ins-chart">
                <div class="ins-plot" style="height:220px" role="group" aria-label="${esc(title + ': ' + signedMoney(nr.total) + ' ' + totalName)}">
                    ${gridLines}
                    ${cols}
                    ${xLabels(labels)}
                </div>
            </div>`;
        return card('ins-span-12', head(title, { html: sub }, legend(keys)), body,
            nr.open ? esc(plural(nr.open, 'bank entry', 'bank entries') + ' still without invoice: ' + (nr.open === 1 ? 'its' : 'their') + ' VAT, and so the result, is not final.') : '');
    }

    function mixRow(label, mix, within) {
        // The segments share the bar by their share (flex-grow); a small one
        // keeps a narrow stripe of its own instead of a sliver (design.css).
        const segs = mix.parts.map(part => {
            const color = part.color || NONE_TONE;
            const labelled = part.share >= 0.08;
            return `<span class="ins-mseg ${part.color ? inkOn(part.color) : 'is-dark'}${labelled ? '' : ' is-thin'}" style="flex-grow:${part.share.toFixed(4)};background:${color}" title="${esc(part.name + ': ' + pct(part.share) + ' (' + money(part.net) + ')')}"${act({ title: part.name, when: label, sections: [{ q: { what: 'invoices', range: within, product: part.name } }] })}>${labelled ? esc(pct(part.share)) : ''}</span>`;
        }).join('');
        return `<div class="ins-mix-row"><span class="ins-mix-y">${esc(label)}</span><div class="ins-mix-bar" role="group" aria-label="${esc(label + ': ' + mix.parts.map(x => x.name + ' ' + pct(x.share)).join(', '))}">${segs}</div><span class="ins-mix-t">${esc(money(mix.total))}</span></div>`;
    }

    // What became of a month's new projects, bottom to top: the surest first.
    const OUTCOMES = [
        ['won', 'Won', 'var(--c-success)'],
        ['open', 'Open', 'var(--c-accent)'],
        ['lost', 'Lost', 'var(--c-danger)'],
        ['unclear', 'Archived', 'var(--c-ink-4)']
    ];

    /**
     * New projects per month (Sales): one column a month, stacked by what
     * became of them - won, still open, lost, archived - with its number on
     * top. A column opens the month's new projects.
     */
    function inflowCard(list) {
        if (!list.some(x => x.leads)) return card('ins-span-12', head('New projects'), empty('No new projects in this period.'));
        const n = list.length;
        const sc = scale(Math.max.apply(null, list.map(x => x.leads).concat([1])), 3);
        const every = n > 12 ? Math.ceil(n / 12) : 1;
        const last3 = list.slice(-3);
        const before = list.slice(-6, -3);
        const s = arr => arr.reduce((t, x) => t + x.leads, 0);
        const note = before.length === 3
            ? `Last 3 months: <b>${plural(s(last3), 'new project', 'new projects')}</b>, against ${s(before)} in the 3 before.`
            : '';
        const drill = x => ({ title: 'New projects', when: monthName(x.month), sections: [{ q: { what: 'deals', by: 'created', range: range(x.month + '-01', IC.lastDay(x.month)) } }] });
        const width = n > 14 ? 10 : n > 8 ? 22 : 30;
        const cols = list.map((x, i) => {
            if (!x.leads) return '';
            const here = OUTCOMES.filter(([key]) => x[key] > 0);
            const parts = here.map(([key, , color]) => `<span class="ins-stack-part" style="flex-grow:${x[key]};background:${color}"></span>`).join('');
            const tip = monthName(x.month) + ': ' + plural(x.leads, 'new project', 'new projects') + ' (' + here.map(([key, word]) => x[key] + ' ' + word.toLowerCase()).join(', ') + ')';
            return `<span class="ins-stack" style="left:${P((i + 0.5) / n)};height:${P(x.leads / sc.max)};width:${width}px" title="${esc(tip)}"${act(drill(x))}>${parts}</span>
                <span class="ins-cap" style="left:${P((i + 0.5) / n)};bottom:${P(x.leads / sc.max)}">${x.leads}</span>`;
        }).join('');
        const body = `<div class="ins-chart">
                <div class="ins-plot" style="height:200px" role="group" aria-label="New projects per month">
                    ${grid(sc, String)}
                    ${cols}
                    ${xLabels(list.map((x, i) => ({ left: P((i + 0.5) / n), label: n > 12 ? monthLabel(x.month) + ' ' + x.month.slice(2, 4) : monthLabel(x.month) })).filter((x, i) => i % every === 0))}
                </div>
            </div>`;
        const shown = OUTCOMES.filter(([key]) => list.some(x => x[key] > 0));
        return card('ins-span-12', head('New projects', '', legend(shown.map(([, word, color]) => [lk(color), word]))), body, note);
    }

    function renderOverview(parts) {
        return `${highlights(parts.highlights)}
            ${overviewKpis(parts.kpis)}
            ${revenueCard(parts.cumulative)}
            ${quartersCard(parts.quarters)}
            ${netCard(parts.netResult)}
            ${productCard(parts.byProduct, parts.mix)}`;
    }

    // ------------------------------------------------------------------
    // Sales
    // ------------------------------------------------------------------

    /**
     * From lead to order as a sankey: each stage a block in its colour, as
     * tall as the projects that reached it, centred on one line. A block is
     * stacked: on top those that went on to the next stage, with the pale
     * stream and its share leading there; below them, lighter, those still
     * open; at the foot those archived in this stage - lost in red, without
     * a reason in grey. Counts sit in their part, or beside it when it is
     * too low.
     */
    function funnelCard(f) {
        if (!f.entered) return card('ins-span-12', head('From lead to order'), empty('No projects entered in this period.'));
        const TONES = ['var(--stage-lead)', 'var(--stage-negotiation)', 'var(--stage-proposal)', 'var(--stage-progress)'];
        // Archived: lost, or archived without a reason yet - one red part.
        const PARTS = [{ key: 'open', word: 'open', cls: 'is-open' }, { key: 'archived', word: 'archived', cls: 'is-lost' }];
        const NW = 196;
        const GAP = 2;
        const TOP = 8;
        const MAIN = 220;
        const MID = TOP + MAIN / 2;
        const k = MAIN / f.entered;
        const h = n => (n > 0 ? Math.max(3, n * k) : 0);
        const xs = [0, 1, 2, 3].map(i => i * (1000 - NW) / 3);
        const left = x => P(x / 1000);
        const f1 = n => n.toFixed(1);
        const cohort = extra => ({ what: 'deals', by: 'created', range: periodRange(), ...extra });

        // Each block's parts, the last stage first: a block is the next one plus what stopped here.
        const parts = f.steps.map((st, i) => {
            if (i === 3) return [];
            const stop = st.stopped || {};
            const n = { open: stop.open || 0, archived: (stop.lost || 0) + (stop.unclear || 0) };
            const why = stop.unclear ? ` (${stop.lost || 0} lost, ${stop.unclear} without a reason)` : '';
            return PARTS.map(x => Object.assign({ n: n[x.key], why: x.key === 'archived' ? why : '' }, x)).filter(x => x.n);
        });
        const hs = [];
        for (let i = 3; i >= 0; i--) hs[i] = (i === 3 ? h(f.steps[3].reached) : hs[i + 1]) + parts[i].reduce((t, x) => t + h(x.n), 0);
        const tops = hs.map(x => MID - x / 2);

        let svg = '';
        let html = '';
        let bottom = TOP + MAIN;
        f.steps.forEach((st, i) => {
            const x = xs[i];
            const on = i < 3 ? hs[i + 1] : hs[i];
            // The part that went on, in the stage's colour; name and count in it.
            svg += `<rect x="${f1(x)}" y="${f1(tops[i])}" width="${NW}" height="${f1(Math.max(1, on - (parts[i].length ? GAP : 0)))}" style="fill:${TONES[i]}"${act({ title: st.name, sections: [{ q: cohort({ minRank: i }) }] })}><title>${esc(i < 3 ? `${st.name}: ${st.reached}, ${f.steps[i + 1].reached} on to ${f.steps[i + 1].name}` : `${st.name}: ${st.reached}`)}</title></rect>`;
            const inside = on >= 44;
            html += `<span class="ins-sk-stage${inside ? '' : ' is-out'}${i >= 2 ? ' is-dark' : ''}" style="left:${left(inside ? x + NW / 2 : x + NW)};top:${f1(inside ? tops[i] + on / 2 : MID)}px">${esc(st.name)}<b>${st.reached}</b></span>`;

            // Below it: still open, then archived without a reason, then lost.
            let y = tops[i] + on;
            let besideY = -Infinity;
            parts[i].forEach((part, j) => {
                const hh = h(part.n);
                const last = j === parts[i].length - 1;
                svg += `<rect class="ins-sk-part ${part.cls}" x="${f1(x)}" y="${f1(y)}" width="${NW}" height="${f1(Math.max(1, hh - (last ? 0 : GAP)))}"${part.key === 'open' ? ` style="fill:${TONES[i]}"` : ''}${act({ title: st.name + ', ' + part.word, sections: [{ q: cohort({ rank: i, outcomes: part.key === 'open' ? ['open'] : ['lost', 'unclear'] }) }] })}><title>${esc(part.n + ' ' + part.word + ' at ' + st.name + part.why)}</title></rect>`;
                const label = `<b>${part.n}</b> ${esc(part.word)}`;
                if (hh >= 18) {
                    html += `<span class="ins-sk-in ${part.cls}" style="left:${left(x + NW / 2)};top:${f1(y + (hh - (last ? 0 : GAP)) / 2)}px">${label}</span>`;
                } else {
                    besideY = Math.max(y + hh / 2, besideY + 15);
                    html += `<span class="ins-sk-side ${part.cls}" style="left:${left(x + NW)};top:${f1(besideY)}px">${label}</span>`;
                    bottom = Math.max(bottom, besideY + 9);
                }
                y += hh;
            });
            if (i === 3) return;

            // The stream on, from the top part to the whole next block.
            const sx = x + NW;
            const nx = xs[i + 1];
            const mx = (sx + nx) / 2;
            const t0 = tops[i + 1];
            const t1 = tops[i + 1] + hs[i + 1];
            svg += `<path class="ins-sk-flow" d="M${f1(sx)} ${f1(tops[i])} C${f1(mx)} ${f1(tops[i])} ${f1(mx)} ${f1(t0)} ${f1(nx)} ${f1(t0)} L${f1(nx)} ${f1(t1)} C${f1(mx)} ${f1(t1)} ${f1(mx)} ${f1(tops[i] + on)} ${f1(sx)} ${f1(tops[i] + on)} Z" style="fill:${TONES[i]}"${act({ title: 'On to ' + f.steps[i + 1].name, sections: [{ q: cohort({ minRank: i + 1 }) }] })}><title>${esc(f.steps[i + 1].reached + ' on to ' + f.steps[i + 1].name)}</title></path>`;
            html += `<span class="ins-sk-rate" style="left:${left(mx)};top:${f1((tops[i] + t0) / 2 + on / 2)}px"><b>${st.next === null ? '—' : pct(st.next)}</b>${st.days === null ? '' : `<small>${esc(days(st.days))}</small>`}</span>`;
        });

        const H = Math.ceil(bottom + 10);
        return card('ins-span-12', head('From lead to order'),
            `<div class="ins-sk-wrap"><div class="ins-sk" style="height:${H}px" role="group" aria-label="${esc(f.steps.map(st => st.name + ' ' + st.reached).join(', '))}">
                <svg viewBox="0 0 1000 ${H}" preserveAspectRatio="none">${svg}</svg>
                ${html}
            </div></div>`);
    }

    /** A ring of shares, 2px apart: [{ share, color, title }]. */
    function donut(parts, center) {
        const shown = parts.filter(x => x.share > 0.0005);
        const gap = shown.length > 1 ? 0.6 : 0;
        let at = 0;
        const rings = shown.map(x => {
            const len = x.share * 100;
            const html = `<circle cx="70" cy="70" r="58" pathLength="100" stroke="${x.color}" stroke-dasharray="${Math.max(0.01, len - gap).toFixed(2)} 100" stroke-dashoffset="${(-at).toFixed(2)}"${x.attrs || ''}><title>${esc(x.title)}</title></circle>`;
            at += len;
            return html;
        }).join('');
        return `<div class="ins-donut" role="group" aria-label="${esc(shown.map(x => x.title).join(', '))}">
            <svg viewBox="0 0 140 140"><circle class="ins-donut-bg" cx="70" cy="70" r="58" pathLength="100"/>${rings}</svg>
            <span class="ins-donut-c">${center}</span>
        </div>`;
    }

    /**
     * By product (Overview): how the revenue splits between the products, as
     * bars - with the year before above for comparison - and under them each
     * product's card: revenue and share, won, median order, time to win.
     */
    function productCard(t, m) {
        const p = state.parts.period;
        if (!t.rows.length) return card('ins-span-12', head('By product'), empty('Nothing invoiced or decided in this period.'));
        const rows = t.rows.slice().sort((a, b) => (a.name === IC.NO_PRODUCT) - (b.name === IC.NO_PRODUCT) || b.revenue - a.revenue);
        const color = r => r.color || NONE_TONE;
        const pr = periodRange();
        const detail = r => ({ title: r.name, sections: [
            { label: 'Invoiced', q: { what: 'invoices', range: pr, product: r.name } },
            { label: 'Won', q: { what: 'deals', by: 'decided', range: pr, outcomes: ['won'], product: r.name } },
            { label: 'Lost', q: { what: 'deals', by: 'decided', range: pr, outcomes: ['lost'], product: r.name } }
        ] });
        const bars = m.cur.parts.length
            ? `<div class="ins-mix">${(m.prev && m.prev.parts.length ? mixRow(p.kind === 'year' ? String(p.year - 1) : 'Before', m.prev, range(p.prev.start, p.prev.end)) : '')
                + mixRow(p.kind === 'year' ? String(p.year) : (p.kind === '12m' ? '12 months' : 'All'), m.cur, pr)}</div>`
            : '';
        const facts = r => [
            r.decided ? `${r.won} of ${r.decided} won` : (r.won ? `${r.won} won` : ''),
            r.order ? `median order ${money(r.order)}` : '',
            r.days !== null ? `${Math.round(r.days)} days to win` : ''
        ].filter(Boolean).join(', ');
        // Each product's card is a pale wash of its own colour (design.css).
        const tiles = rows.map(r => `<li class="ins-pt-tile${r.name === IC.NO_PRODUCT ? ' is-none' : ''}" style="--pt-tone:${esc(color(r))}"${act(detail(r))}>
            <span class="ins-pt-n">${sw(color(r))}<span>${esc(r.name)}</span></span>
            <span class="ins-pt-v">${esc(money(r.revenue))}${r.revenue > 0 && r.share !== null ? `<small>${pct(r.share)}</small>` : ''}</span>
            ${facts(r) ? `<span class="ins-pt-s">${esc(facts(r))}</span>` : ''}
        </li>`).join('');
        return card('ins-span-12', head('By product'), `${bars}<ul class="ins-ptiles">${tiles}</ul>`);
    }

    /**
     * The average order per quarter as bars, each with its figure: how the
     * size of what we win changes. A quarter without an order has no bar.
     */
    function orderSizeCard(qs) {
        const sub = '';
        if (!qs.some(q => q.n)) return card('ins-span-12', head('Average order', sub), empty('No project won in these quarters.'));
        const sc = scale(Math.max.apply(null, qs.map(q => q.value || 0).concat([1])), 3);
        const n = qs.length;
        const years = [];
        qs.forEach((q, i) => {
            const y = years.find(x => x.year === q.year);
            if (y) y.to = i; else years.push({ year: q.year, from: i, to: i });
        });
        const cur = qs.filter(q => q.inPeriod && q.n);
        const prev = qs.filter(q => !q.inPeriod && q.n);
        const mean = list => {
            const count = list.reduce((s, q) => s + q.n, 0);
            return count ? list.reduce((s, q) => s + q.value * q.n, 0) / count : null;
        };
        const now = mean(cur);
        const before = mean(prev);
        // The period's own average, with the one before as everywhere: arrow, then "2025: 9k €".
        const right = now !== null
            ? `<span class="ins-order-now"><b>${esc(money(now))}</b>${trend(now, before, money)}</span>`
            : '';
        const body = `
            <div class="ins-chart is-two-rows">
                <div class="ins-plot" style="height:200px" role="group" aria-label="Average order per quarter">
                    ${grid(sc, money)}
                    ${qs.map((q, i) => (q.n ? `<span class="ins-col is-wide${q.inPeriod ? '' : ' is-prev'}${q.partial ? ' is-part' : ''}" style="left:${P((i + 0.5) / n)};height:${P(q.value / sc.max)}" title="${esc(q.label + ' ' + q.year + ': ' + money(q.value) + ' on average, ' + plural(q.n, 'order', 'orders') + (q.partial ? ' so far' : ''))}"${act({ title: 'Orders ' + q.label + ' ' + q.year, sections: [{ q: { what: 'deals', by: 'decided', range: quarterRange(q.quarter), order: true } }] })}></span>
                        <span class="ins-cap${q.inPeriod ? '' : ' is-muted'}" style="left:${P((i + 0.5) / n)};bottom:${P(q.value / sc.max)}">${esc(money(q.value))}</span>` : '')).join('')}
                    ${xLabels(qs.map((q, i) => ({ left: P((i + 0.5) / n), label: q.label })))}
                    ${xLabels(years.map(y => ({ left: P(((y.from + y.to) / 2 + 0.5) / n), label: y.year, cls: 'is-y2' })))}
                </div>
            </div>`;
        return card('ins-span-12', head('Average order', sub, right), body);
    }

    function renderSales(parts) {
        return `${funnelCard(parts.funnel)}
            ${inflowCard(parts.inflow)}
            ${orderSizeCard(parts.orderSizes)}`;
    }

    // ------------------------------------------------------------------
    // Customers
    // ------------------------------------------------------------------

    function customerKpis(c) {
        const p = state.parts.period;
        const prevName = p.kind === 'year' ? String(p.year - 1) : 'before';
        // Less of the revenue with the biggest customers is good: less depends on them.
        const shareSub = (cur, prev) => trend(cur, prev, pct, true);
        const custs = (title, which) => act({ title, sections: [{ q: { what: 'customers', range: periodRange(), which, prev: p.prev ? range(p.prev.start, p.prev.end) : null } }] });
        return `<div class="ins-kpis is-five ins-span-12">
            ${kpi('Customers', String(c.customers), trend(c.customers, c.customersPrev, String), '', custs('Customers', 'all'))}
            ${kpi('New', String(c.newCount), c.newShare !== null ? `${pct(c.newShare)} of revenue` : '', '', custs('New customers', 'new'))}
            ${kpi('Bought again', c.prevCount ? `${c.again}<small>of ${c.prevCount}</small>` : '—', c.prevCount ? `Customers from ${prevName}` : 'No customers before', '', c.prevCount ? custs('Bought again', 'again') : '')}
            ${kpi('Biggest customer', pct(c.shares.top1), shareSub(c.shares.top1, c.sharesPrev ? c.sharesPrev.top1 : null), '', custs('Customers by revenue', 'all'))}
            ${kpi('Top 3 customers', pct(c.shares.top3), shareSub(c.shares.top3, c.sharesPrev ? c.sharesPrev.top3 : null), '', custs('Customers by revenue', 'all'))}
        </div>`;
    }

    /**
     * Shares of a whole as a ring, the parts listed beside it: the biggest
     * in their own colour, the rest folded into one grey part - who is in it
     * is shown when it is clicked. slices: [{ name, net, share, nameHtml, after }].
     */
    const SLICES = ['var(--ins-c1)', 'var(--ins-c2)', 'var(--ins-c3)', 'var(--ins-c4)'];

    function shareRing(slices, rest, center, extra) {
        const total = slices.concat(rest ? [rest] : []).concat(extra ? [extra] : []);
        const ring = donut(total.map(x => ({ share: x.share || 0, color: x.color, title: x.name + ': ' + pct(x.share) + ' (' + money(x.net) + ')', attrs: x.drill ? act(x.drill) : '' })), center);
        const row = (x, cls) => `<li class="ins-sl${cls || ''}"${x.drill ? act(x.drill) : ''}>
            <span class="ins-sl-n">${sw(x.color)}${x.nameHtml || `<span>${esc(x.name)}</span>`}</span>
            <span class="ins-sl-v">${esc(money(x.net))}<small>${pct(x.share)}</small></span>
            ${x.after ? `<span class="ins-sl-a">${x.after}</span>` : ''}
        </li>`;
        return `<div class="ins-byp is-share">${ring}<ul class="ins-slist">${slices.map(x => row(x)).join('')}${rest ? row(rest, ' is-rest') : ''}${extra ? row(extra, ' is-none') : ''}</ul></div>`;
    }

    const companyName = (name, companyId) => (companyId
        ? `<button type="button" class="ins-name" data-company="${companyId}" title="${esc(name)}">${esc(name)}</button>`
        : `<span>${esc(name)}</span>`);

    function byCustomerCard(c) {
        const sub = '';
        const paying = c.list.filter(x => x.net > 0);
        if (!paying.length) return card('ins-span-6', head('Revenue by customer', sub), empty('No invoices in this period.'));
        const whole = paying.reduce((t, x) => t + x.net, 0);
        // A fifth customer gets no colour of its own: four, and the rest together.
        const own = paying.length <= SLICES.length + 1 ? paying.length : SLICES.length;
        const pr = periodRange();
        const ofCustomer = x => ({ title: x.name, sections: [{ q: { what: 'invoices', range: pr, customer: x.key } }] });
        const slices = paying.slice(0, Math.min(own, SLICES.length)).map((x, i) => ({
            name: x.name, net: x.net, share: x.net / whole, color: SLICES[i], drill: ofCustomer(x),
            nameHtml: companyName(x.name, x.companyId) + (x.isNew ? '<span class="ins-chip">New</span>' : '')
        }));
        const others = paying.slice(slices.length);
        const restNet = others.reduce((t, x) => t + x.net, 0);
        const rest = others.length ? {
            name: others.length === 1 ? others[0].name : plural(others.length, 'other', 'others'),
            nameHtml: others.length === 1 ? companyName(others[0].name, others[0].companyId) : null,
            net: restNet, share: restNet / whole, color: 'var(--ins-rest)',
            // Clicked: each of them with what they brought in - nothing more.
            drill: others.length === 1 ? ofCustomer(others[0]) : { title: plural(others.length, 'other customer', 'other customers'), sections: [{ q: { what: 'customers', range: pr, customers: others.map(x => x.key) } }] }
        } : null;
        return card('ins-span-6', head('Revenue by customer', sub),
            shareRing(slices, rest, `<b>${esc(money(whole))}</b><small>${plural(paying.length, 'customer', 'customers')}</small>`));
    }

    function newReturningCard(list) {
        if (!list.some(x => x.returning + x.fresh > 0)) return card('ins-span-4', head('New and returning'), empty('No invoices in this period.'));
        const n = list.length;
        const sc = scale(Math.max.apply(null, list.map(x => Math.max(0, x.returning) + Math.max(0, x.fresh)).concat([1])), 3);
        const total = list.reduce((s, x) => s + x.returning + x.fresh, 0);
        const fresh = list.reduce((s, x) => s + x.fresh, 0);
        const body = `<div class="ins-chart">
            <div class="ins-plot" style="height:250px" role="group" aria-label="Revenue per quarter from returning and new customers">
                ${grid(sc, money)}
                ${list.map((x, i) => {
                    const r = Math.max(0, x.returning) / sc.max;
                    const f = Math.max(0, x.fresh) / sc.max;
                    const qr = clampTo(quarterRange(x.quarter), periodRange());
                    const which = returning => act({ title: x.label + ', ' + (returning ? 'returning' : 'new'), sections: [{ q: { what: 'invoices', range: qr, returning, since: quarterRange(x.quarter).start } }] });
                    return `<span class="ins-col is-navy${f > 0 ? ' is-flat' : ''}" style="left:${P((i + 0.5) / n)};height:${P(r)};width:28px" title="${esc(x.label + ', returning: ' + money(x.returning))}"${r > 0 ? which(true) : ''}></span>`
                        + (f > 0 ? `<span class="ins-col is-light" style="left:${P((i + 0.5) / n)};bottom:calc(${P(r)} + ${r > 0 ? 2 : 0}px);height:calc(${P(f)} - ${r > 0 ? 2 : 0}px);width:28px" title="${esc(x.label + ', new: ' + money(x.fresh))}"${which(false)}></span>` : '');
                }).join('')}
                ${xLabels(list.map((x, i) => ({ left: P((i + 0.5) / n), label: x.label })))}
            </div></div>`;
        return card('ins-span-4', head('New and returning', '',
            legend([[sw('var(--ins-navy)'), 'Returning'], [sw('var(--ins-light)'), 'New']])), body,
            total > 0 ? `New customers brought <b>${pct(fresh / total)}</b> of revenue.` : '');
    }

    /** "+52%", "New" or "–": the last year against the one before. */
    function changeOf(r) {
        if (r.isNew) return '<span class="ins-chip">New</span>';
        if (r.change === null || r.change === undefined) return '<span class="ins-gr-x">—</span>';
        return changeBadge(r.change);
    }

    /**
     * How customers grew: per customer one bar per year, one above the
     * other on one scale, the years before pale, the last one dark; each
     * with its amount, the change on the right.
     */
    function growthCard(g) {
        const sub = '';
        const cls = 'ins-span-8 ins-rows-2';
        if (!g.rows.length) return card(cls, head('How customers grew', sub), empty('No invoices in these years.'));
        const n = g.years.length;
        const yearName = y => (y.running ? y.year + ' so far' : String(y.year));
        const max = Math.max.apply(null, g.rows.reduce((list, r) => list.concat(r.values), []).concat([1]));
        const bars = r => r.values.map((v, i) => {
            const zero = Math.abs(v) < 0.005;
            const y = g.years[i];
            return `<span class="ins-gr-line" title="${esc(r.name + ', ' + yearName(y) + ': ' + (zero ? 'nothing' : money(v)))}"${zero ? '' : act({ title: r.name, when: yearName(y), sections: [{ q: { what: 'invoices', range: range(y.start, y.end), customer: r.key } }] })}>
                ${zero ? '' : `<span class="ins-gr-b${i < n - 1 ? ' is-prev' : ''}" style="width:calc((100% - 72px) * ${(Math.max(0, v) / max).toFixed(4)})"></span>`}
                <span class="ins-gr-v${zero ? ' is-zero' : ''}${i < n - 1 ? ' is-prev' : ''}">${zero ? '—' : esc(money(v))}</span>
            </span>`;
        }).join('');
        const rows = g.rows.map(r => `<div class="ins-gr">
            <span class="ins-gr-n">${companyName(r.name, r.companyId)}</span>
            <div class="ins-gr-bars">${bars(r)}</div>
            ${n > 1 ? `<span class="ins-gr-c">${changeOf(r)}</span>` : ''}
        </div>`).join('');
        const lastYear = g.years[n - 1];
        const changeTitle = lastYear.running ? `${lastYear.year} so far against ${lastYear.year - 1} to the same day` : `${lastYear.year} against ${lastYear.year - 1}`;
        const total = `<div class="ins-gr is-total">
            <span class="ins-gr-n">${esc(g.more ? `All customers (${g.more} more)` : 'All customers')}</span>
            <span class="ins-gr-sum">${g.totals.map((v, i) => `<span${i < n - 1 ? ' class="is-prev"' : ''}${act({ title: 'All customers', when: yearName(g.years[i]), sections: [{ q: { what: 'invoices', range: range(g.years[i].start, g.years[i].end) } }] })}>${esc(yearName(g.years[i]))} <b>${esc(money(v))}</b></span>`).join('')}</span>
            ${n > 1 ? `<span class="ins-gr-c" title="${esc(changeTitle)}">${changeOf({ change: g.change })}</span>` : ''}
        </div>`;
        const keys = legend(g.years.map((y, i) => [sw(i < n - 1 ? 'var(--ins-prev)' : 'var(--c-accent)'), yearName(y)]));
        return card(cls, head('How customers grew', sub, keys), `<div class="ins-grs">${rows}${total}</div>`);
    }

    function paymentsCard(p) {
        const qs = p.perQuarter;
        const known = qs.filter(q => q.days !== null);
        if (!known.length) return card('ins-span-4', head('Days to payment', 'Median'), empty('No paid invoice yet.'));
        const sc = scale(Math.max.apply(null, known.map(q => q.days).concat([10])), 2);
        const n = qs.length;
        const years = [];
        qs.forEach((q, i) => {
            const y = years.find(x => x.year === q.year);
            if (y) y.to = i; else years.push({ year: q.year, from: i, to: i });
        });
        const last = qs.map((q, i) => [q, i]).filter(([q]) => q.days !== null).pop();
        const body = `<div class="ins-chart is-two-rows" style="margin-left:58px">
            <div class="ins-plot" style="height:150px" role="group" aria-label="Median days to payment per quarter">
                ${grid(sc, v => v + ' days')}
                ${qs.map((q, i) => q.days === null ? '' : `<span class="ins-col${q.inPeriod ? '' : ' is-prev'}" style="left:${P((i + 0.5) / n)};height:${P(q.days / sc.max)};width:16px" title="${esc(q.label + ' ' + q.year + ': ' + days(q.days) + ', ' + plural(q.n, 'invoice', 'invoices'))}"${act({ title: 'Paid ' + q.label + ' ' + q.year, sections: [{ q: { what: 'invoices', range: quarterRange(q.quarter), paid: true } }] })}></span>`).join('')}
                ${last ? `<span class="ins-cap" style="left:${P((last[1] + 0.5) / n)};bottom:${P(last[0].days / sc.max)}">${Math.round(last[0].days)}</span>` : ''}
                ${xLabels(qs.map((q, i) => ({ left: P((i + 0.5) / n), label: q.label })))}
                ${xLabels(years.map(y => ({ left: P(((y.from + y.to) / 2 + 0.5) / n), label: y.year, cls: 'is-y2' })))}
            </div></div>
            <ul class="ins-list">
                <li${p.late ? act({ title: 'Paid late or overdue', sections: [{ q: { what: 'invoices', range: periodRange(), late: true } }] }) : ''}><span>Paid late or overdue</span><span>${p.late} of ${p.count}</span></li>
                ${p.slowest.map((s, i) => `<li${act({ title: s.name, sections: [{ q: { what: 'invoices', range: periodRange(), customer: s.key, paid: true } }] })}><span>${i ? '' : 'Slowest: '}${s.companyId ? `<button type="button" class="ins-name" data-company="${s.companyId}">${esc(s.name)}</button>` : esc(s.name)}</span><span>${esc(days(s.days))}</span></li>`).join('')}
            </ul>`;
        return card('ins-span-4', head('Days to payment', 'Median'), body);
    }

    function sectorsCard(s) {
        const sub = '';
        if (!s.withSector) {
            return card('ins-span-6', head('By sector', sub), empty(s.anySector
                ? 'No revenue in this period from a company with a sector.'
                : 'No company has a sector yet. Add it in a company\'s sheet, under Edit.'));
        }
        const p = state.parts.period;
        const vs = p.prev ? (p.kind === 'year' ? (p.year - 1) + (p.running ? ' to the same day' : '') : 'the 12 months before') : '';
        const own = s.rows.length <= SLICES.length + 1 ? s.rows.length : SLICES.length;
        const pr = periodRange();
        // Clicked: the sector's customers with what each brought in, plain as the customers' popup.
        const ofSector = r => ({ title: r.name, sections: [{ q: { what: 'customers', range: pr, sector: r.name } }] });
        const slice = (r, color) => Object.assign({}, r, { color, after: p.prev ? changeOf(r) : '', drill: ofSector(r) });
        const slices = s.rows.slice(0, Math.min(own, SLICES.length)).map((r, i) => slice(r, SLICES[i]));
        const others = s.rows.slice(slices.length);
        const restNet = others.reduce((t, x) => t + x.net, 0);
        const rest = others.length === 1 ? slice(others[0], 'var(--ins-rest)')
            : others.length ? { name: plural(others.length, 'other sector', 'other sectors'), net: restNet, share: restNet / s.total, color: 'var(--ins-rest)',
                // Clicked: each sector with what it brought in, as the customers' rest shows them.
                drill: { title: plural(others.length, 'other sector', 'other sectors'), sections: [{ list: others.map(x => ({ name: x.name, net: x.net })), noun: ['sector', 'sectors'] }] } } : null;
        const none = s.none ? Object.assign({}, s.none, { color: NONE_TONE, drill: ofSector(s.none) }) : null;
        return card('ins-span-6', head('By sector', vs ? `Change on ${vs}` : ''),
            shareRing(slices, rest, `<b>${esc(money(s.total))}</b><small>${plural(s.rows.length, 'sector', 'sectors')}</small>`, none),
            none && none.share >= 0.2 ? `<b>${pct(none.share)}</b> of the revenue comes from companies without a sector.` : '');
    }

    function renderCustomers(parts) {
        // How customers grew is two rows high: New and returning and Days to payment beside it.
        return `${customerKpis(parts.customers)}
            ${byCustomerCard(parts.customers)}
            ${sectorsCard(parts.sectors)}
            ${growthCard(parts.growth)}
            ${newReturningCard(parts.newReturning)}
            ${paymentsCard(parts.payments)}`;
    }

    // ------------------------------------------------------------------
    // Details: what a part of a chart is made of
    // ------------------------------------------------------------------

    const DRILL_MAX = 60;
    let pop = null;

    function drillSummary(r) {
        const n = r.items.length;
        // Days to payment: how long they took is the point, not how much.
        if (r.what === 'invoices' && r.paid) return (n ? days(IC.median(r.items.map(x => x.days))) + ' median, ' : '') + plural(n, 'invoice', 'invoices');
        if (r.what === 'invoices') return plural(n, 'invoice', 'invoices') + (n ? ', ' + money(r.total) : '');
        if (r.what === 'deals') return plural(n, 'project', 'projects') + (r.total ? ', ' + money(r.total) : '');
        if (r.what === 'list') return plural(n, r.noun[0], r.noun[1]) + (n ? ', ' + money(r.total) : '');
        return plural(n, 'customer', 'customers') + (n ? ', ' + money(r.total) : '');
    }

    /**
     * What a popup lists, made plain: [{ name, net, open }] - who or what,
     * and how much, largest first. Invoices are added up per customer, or -
     * all of one customer's - per project (the invoice number without one).
     * Paid invoices (days to payment) stay one line each - the customer, its
     * number and amount beside it, and how long it took - slowest first.
     * open: the attribute that makes the line open a sheet.
     */
    function drillLines(r) {
        if (r.what === 'invoices' && r.paid) {
            return r.items.slice().sort((a, b) => b.days - a.days).map(x => ({
                name: x.customerName, note: [x.number, money(x.net)].filter(Boolean).join(', '), days: x.days,
                open: x.companyId ? ` data-company="${x.companyId}"` : ''
            }));
        }
        if (r.what === 'invoices') {
            const oneCustomer = new Set(r.items.map(x => x.customerName)).size <= 1;
            const groups = new Map();
            r.items.forEach(x => {
                const key = oneCustomer ? (x.projectId ? 'p' + x.projectId : 'n' + x.number) : (x.companyId ? 'c' + x.companyId : 'n' + x.customerName);
                let g = groups.get(key);
                if (!g) {
                    g = oneCustomer
                        ? { name: x.projectName || x.number, net: 0, open: x.projectLive ? ` data-project="${x.projectId}"` : '' }
                        : { name: x.customerName, net: 0, open: x.companyId ? ` data-company="${x.companyId}"` : '' };
                    groups.set(key, g);
                }
                g.net += x.net;
            });
            return Array.from(groups.values()).sort((a, b) => b.net - a.net);
        }
        if (r.what === 'deals') {
            return r.items.map(x => ({ name: x.name, net: x.budget, open: x.live ? ` data-project="${x.id}"` : '' }));
        }
        return r.items.map(x => ({ name: x.name, net: x.net, open: x.companyId ? ` data-company="${x.companyId}"` : '' }));
    }

    /** One line: who or what, and how much. A line that can open a sheet is a button. */
    function drillRow(x) {
        const note = x.note ? ` <span class="ins-pop-note">(${esc(x.note)})</span>` : '';
        const inner = `<span class="ins-pop-main"><span class="ins-pop-n">${esc(x.name)}${note}</span></span>
            <span class="ins-pop-v">${x.days !== undefined ? esc(days(x.days)) : x.net ? esc(money(x.net)) : F.EMPTY}</span>`;
        return x.open
            ? `<li><button type="button" class="ins-pop-row"${x.open}>${inner}</button></li>`
            : `<li><div class="ins-pop-row is-static">${inner}</div></li>`;
    }

    /**
     * The popup: its title, one line under it (the period it is about, where
     * the title does not say it, and how many and how much), then the lines.
     */
    function drillHtml(desc) {
        // A section is asked of InsightsCalc, or - the rest of a ring - given as
        // its list of names and amounts.
        const sections = desc.sections.map(sec => ({
            label: sec.label,
            r: sec.list
                ? { what: 'list', items: sec.list, total: sec.list.reduce((t, x) => t + x.net, 0), noun: sec.noun }
                : Object.assign(IC.drill(state.data, sec.q), { paid: !!sec.q.paid })
        }));
        const many = sections.length > 1;
        const shown = many ? sections.filter(x => x.r.items.length) : sections;
        const sub = [desc.when, many ? '' : drillSummary(sections[0].r)].filter(Boolean).join(', ');
        const body = !shown.length || shown.every(x => !x.r.items.length)
            ? '<p class="ins-pop-empty">Nothing here</p>'
            : shown.map(x => {
                const lines = drillLines(x.r);
                return `<section class="ins-pop-sec">
                ${many ? `<h4 class="ins-pop-h"><span>${esc(x.label || '')}</span><span>${esc(drillSummary(x.r))}</span></h4>` : ''}
                <ul class="ins-pop-list">${lines.slice(0, DRILL_MAX).map(drillRow).join('')}</ul>
                ${lines.length > DRILL_MAX ? `<p class="ins-pop-more">and ${lines.length - DRILL_MAX} more</p>` : ''}
            </section>`;
            }).join('');
        return `<div class="ins-pop-head">
                <div><h3 class="ins-pop-t" id="insPopTitle">${esc(desc.title)}</h3>${sub ? `<p class="ins-pop-s">${esc(sub)}</p>` : ''}</div>
                <button type="button" class="ins-pop-x" data-pop-close aria-label="Close">&times;</button>
            </div>
            <div class="ins-pop-body">${body}</div>`;
    }

    /** Shows the details of a part of a chart beside the point clicked (or the part itself). */
    function openDrill(el, point) {
        const desc = drills[Number(el.dataset.drill)];
        if (!desc || !state.data) return;
        closeDrill();
        pop = document.createElement('div');
        pop.className = 'ins-pop';
        pop.setAttribute('role', 'dialog');
        pop.setAttribute('aria-labelledby', 'insPopTitle');
        pop.innerHTML = drillHtml(desc);
        pop.origin = el;
        el.classList.add('is-picked');
        document.body.appendChild(pop);

        const box = el.getBoundingClientRect();
        const x = point ? point.x : box.left + box.width / 2;
        const y = point ? point.y : box.top + box.height / 2;
        const w = pop.offsetWidth;
        const h = pop.offsetHeight;
        const vw = document.documentElement.clientWidth;
        const vh = window.innerHeight;
        let left = Math.min(Math.max(8, x + 14), vw - w - 8);
        if (x + 14 + w > vw - 8 && x - 14 - w >= 8) left = x - 14 - w;
        let top = Math.min(Math.max(8, y - 24), vh - h - 8);
        pop.style.left = left + 'px';
        pop.style.top = Math.max(8, top) + 'px';
        const first = pop.querySelector('.ins-pop-row:not(.is-static), .ins-pop-x');
        if (first && !point) first.focus({ preventScroll: true });

        pop.addEventListener('click', e => {
            if (e.target.closest('[data-pop-close]')) {
                closeDrill(true);
                return;
            }
            const project = e.target.closest('[data-project]');
            const company = e.target.closest('[data-company]');
            if (project && window.CRM) {
                closeDrill();
                window.CRM.openProjectOverview(Number(project.dataset.project));
            } else if (company && window.CRMCompany) {
                closeDrill();
                window.CRMCompany.open(Number(company.dataset.company));
            }
        });
    }

    function closeDrill(focusBack) {
        if (!pop) return;
        const origin = pop.origin;
        pop.remove();
        pop = null;
        if (origin) {
            origin.classList.remove('is-picked');
            if (focusBack && origin.isConnected) origin.focus({ preventScroll: true });
        }
    }

    // Outside the details, Escape, scrolling or a new size: they close.
    document.addEventListener('mousedown', e => {
        if (pop && !pop.contains(e.target) && !(pop.origin && pop.origin.contains(e.target))) closeDrill();
    }, true);
    document.addEventListener('keydown', e => {
        if (pop && e.key === 'Escape') {
            e.stopPropagation();
            closeDrill(true);
        }
    }, true);
    document.addEventListener('scroll', e => {
        if (pop && !pop.contains(e.target)) closeDrill();
    }, true);
    window.addEventListener('resize', () => closeDrill());

    // ------------------------------------------------------------------
    // The page
    // ------------------------------------------------------------------

    function periodOptions() {
        const years = state.data ? IC.years(state.data) : [new Date().getFullYear().toString()];
        return years.slice(0, 3).map(y => ['year:' + y, y]).concat([['12m', '12 months'], ['all', 'All']]);
    }

    function renderTools() {
        const views = VIEWS.map(([key, label]) => `<button type="button" class="segmented-btn${state.view === key ? ' active' : ''}" data-ins-view="${key}" aria-pressed="${state.view === key}">${label}</button>`).join('');
        const periods = periodOptions().map(([key, label]) => `<button type="button" class="segmented-btn${state.period === key ? ' active' : ''}" data-ins-period="${key}" aria-pressed="${state.period === key}">${esc(label)}</button>`).join('');
        els.tools.innerHTML = `<div class="segmented ins-views" role="group" aria-label="Insights views">${views}</div>
            <div class="segmented ins-periods" role="group" aria-label="Period">${periods}</div>`;
    }

    function render() {
        if (!els) return;
        renderTools();
        if (state.error) {
            els.page.innerHTML = `<section class="ins-card ins-span-12">${empty('The figures could not be loaded: ' + state.error)}</section>`;
            return;
        }
        if (!state.data) return;
        const options = periodOptions().map(o => o[0]);
        if (!options.includes(state.period)) state.period = options[0];
        state.parts = IC.compute(state.data, state.period, state.reasons);
        renderTools();
        closeDrill();
        drills = [];
        const html = state.view === 'sales' ? renderSales(state.parts)
            : state.view === 'customers' ? renderCustomers(state.parts)
                : renderOverview(state.parts);
        els.page.innerHTML = html;
        els.page.removeAttribute('aria-busy');
    }

    function skeleton() {
        const S = window.Skel;
        if (!S) return;
        const block = (h, span) => `<section class="ins-card ${span}"><div class="ins-head">${S.text('34%')}</div>${S.block('100%', h + 'px')}</section>`;
        const tile = `<div class="ins-kpi">${S.text('50%')}${S.block('62%', '26px')}${S.text('70%')}</div>`;
        els.page.innerHTML = `${block(96, 'ins-span-12')}<div class="ins-kpis is-two ins-span-12">${tile.repeat(2)}</div>${block(260, 'ins-span-8')}${block(260, 'ins-span-4')}`;
        els.page.setAttribute('aria-busy', 'true');
    }

    async function getJson(url) {
        const response = await fetch(url, { headers: { Accept: 'application/json' } });
        const result = await response.json();
        if (!response.ok || result.error) throw new Error(result.error || 'Request failed');
        return result;
    }

    async function load() {
        if (!bind() || state.loading) return;
        state.loading = true;
        if (!state.data) skeleton();
        try {
            const CI = window.CompanyInvoices;
            let [projects, extra, companies, invoices, bank] = await Promise.all([
                getJson('api/projects.php?' + new URLSearchParams({ search: '', sort: 'name', order: 'ASC' })).then(r => r.data || []),
                getJson('api/insights.php?action=data').then(r => r.data),
                window.CRMCompany ? window.CRMCompany.list(true).catch(() => []) : Promise.resolve([]),
                CI && CI.items ? CI.items().catch(() => []) : Promise.resolve([]),
                // Bookkeeping's rows for the result per month; null when they cannot be read.
                CI && CI.bankRows ? CI.bankRows().catch(() => null) : Promise.resolve(null)
            ]);
            // One organisation's figures, as the invoices are: with both in
            // view, the one picked in the head (CRMScope.money) - its projects,
            // their history and its archived ones.
            const Scope = window.CRMScope;
            if (Scope && Scope.both && Scope.money) {
                const ours = p => (p.entity || 'dc') === Scope.money;
                projects = projects.filter(ours);
                const ids = new Set(projects.map(p => Number(p.id)));
                extra.history = (extra.history || []).filter(h => ids.has(Number(h.project_id)));
                extra.archived = (extra.archived || []).filter(ours);
            }
            const products = window.CRMProducts ? window.CRMProducts.list() : [];
            const today = new Date();
            const iso = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
            state.reasons = extra.reasons || {};
            state.data = IC.prepare({
                invoices, projects, history: extra.history || [], archived: extra.archived || [],
                companies: (companies || []).map(c => ({ id: Number(c.id), name: c.name, sector: c.sector || null })),
                products: products.map(p => ({ name: p.name, color: p.color })),
                bank,
                today: iso
            });
            if (!state.period) state.period = 'year:' + iso.slice(0, 4);
            state.error = null;
        } catch (error) {
            state.error = error.message || 'unknown error';
        } finally {
            state.loading = false;
        }
        render();
    }

    function goto(target) {
        if (target === 'archive') {
            if (window.CRM && window.CRM.switchView) window.CRM.switchView('projects');
            setTimeout(() => {
                const section = document.getElementById('deletedProjects');
                if (section) {
                    section.open = true;
                    section.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
            }, 400);
            return;
        }
        if (VIEWS.some(v => v[0] === target) && target !== state.view) {
            state.view = target;
            store(VIEW_KEY, target);
            render();
            els.page.scrollIntoView({ block: 'start' });
        }
    }

    function bind() {
        if (els) return true;
        const view = document.getElementById('insightsView');
        if (!view) return false;
        els = { view, tools: document.getElementById('insTools'), page: document.getElementById('insPage') };
        els.tools.addEventListener('click', e => {
            const v = e.target.closest('[data-ins-view]');
            const p = e.target.closest('[data-ins-period]');
            if (v) {
                state.view = v.dataset.insView;
                store(VIEW_KEY, state.view);
                render();
            } else if (p) {
                state.period = p.dataset.insPeriod;
                store(PERIOD_KEY, /^year:/.test(state.period) ? 'year' : state.period);
                render();
            }
        });
        // A part of a chart clicked with the mouse takes no focus: the
        // browser would draw its focus ring as a square around it (a ring's
        // whole box). From the keyboard it still does (design.css).
        els.page.addEventListener('mousedown', e => {
            const drill = e.target.closest('[data-drill]');
            if (drill && !e.target.closest('button, a, input, select')) e.preventDefault();
        });
        els.page.addEventListener('click', e => {
            const project = e.target.closest('[data-project]');
            const company = e.target.closest('[data-company]');
            const go = e.target.closest('[data-goto]');
            const drill = e.target.closest('[data-drill]');
            if (project && window.CRM) window.CRM.openProjectOverview(Number(project.dataset.project));
            else if (company && window.CRMCompany) window.CRMCompany.open(Number(company.dataset.company));
            else if (go) goto(go.dataset.goto);
            else if (drill) {
                // A second click on the same part closes it again.
                if (pop && pop.origin === drill) closeDrill();
                else openDrill(drill, { x: e.clientX, y: e.clientY });
            }
        });
        els.page.addEventListener('keydown', e => {
            const drill = e.target.closest('[data-drill]');
            if (drill && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                openDrill(drill, null);
            }
        });
        return true;
    }

    window.Insights = { load };
})();
