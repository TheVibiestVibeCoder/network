/**
 * Tests for assets/js/project-payments.js - a project's invoices against
 * its expected payments.
 *
 * No framework and no build step. In a terminal on macOS, with the
 * JavaScriptCore shell:
 *   /System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc \
 *       assets/js/format.js assets/js/project-payments.js tests/project-payments.test.js
 */
(function (root) {
    'use strict';

    const PP = root.ProjectPayments;
    const results = [];

    function test(name, fn) {
        try {
            fn();
            results.push({ name, ok: true });
        } catch (e) {
            results.push({ name, ok: false, message: e && e.message ? e.message : String(e) });
        }
    }

    function eq(actual, expected, label) {
        const a = JSON.stringify(actual);
        const b = JSON.stringify(expected);
        if (a !== b) throw new Error(`${label || 'value'}: expected ${b}, got ${a}`);
    }

    const pay = (month, amount, paid) => ({ month, amount, paid: !!paid });
    const inv = (number, date, net, more) => Object.assign({ number, date, net, gross: net * 1.2, credit: false, outstanding: 0, outstandingNet: 0 }, more || {});
    const numbers = list => list.map(i => (i ? i.number : null));

    test('an invoice goes to the payment of its amount, the nearest month first', () => {
        const payments = [pay('2026-06', 6000, true), pay('2026-08', 6000, true), pay('2026-10', 4500)];
        const invoices = [
            inv('10/2025', '2025-10-16', 6000), inv('16/2025', '2026-02-13', 6000),
            inv('15/2026', '2026-06-23', 6000), inv('17/2026', '2026-09-21', 6000)
        ];
        eq(numbers(PP.matchInvoices(payments, invoices)), ['15/2026', '17/2026', null],
            'last year\'s invoices of the same amount do not take this year\'s payments; none fits the 4.500');
    });

    test('another amount fits only within two months; credit notes never', () => {
        const payments = [pay('2026-11', 3000), pay('2027-03', 5000)];
        eq(numbers(PP.matchInvoices(payments, [inv('1/2026', '2026-12-02', 3200)])), ['1/2026', null], 'a month apart');
        eq(numbers(PP.matchInvoices(payments, [inv('1/2026', '2026-06-02', 3200)])), [null, null], 'five months apart');
        eq(numbers(PP.matchInvoices(payments, [inv('1/2026', '2026-11-02', -3000, { credit: true })])), [null, null], 'a credit note');
        eq(numbers(PP.matchInvoices(payments, [])), [null, null], 'no invoices');
    });

    test('each invoice and each payment only once', () => {
        const payments = [pay('2026-11', 3000), pay('2026-12', 3000)];
        eq(numbers(PP.matchInvoices(payments, [inv('1/2026', '2026-11-20', 3000)])), ['1/2026', null]);
        eq(numbers(PP.matchInvoices(payments, [inv('1/2026', '2026-11-20', 3000), inv('2/2026', '2026-12-18', 3000)])), ['1/2026', '2/2026']);
    });

    test('invoiced and open: the net still owed, credit notes and paid ones left out', () => {
        eq(PP.invoicedOpen([
            inv('1/2026', '2026-11-01', 3000, { outstanding: 3600, outstandingNet: 3000 }),
            inv('2/2026', '2026-11-02', 2000, { outstanding: 1200, outstandingNet: 1000 }),
            inv('3/2026', '2026-11-03', 5000),
            inv('4/2026', '2026-11-04', -500, { credit: true, outstanding: 0 })
        ]), 4000);
        eq(PP.invoicedOpen(null), 0);
    });

    // ---- A payment and its invoice (09.12.2026) ----

    const paidInv = (number, date, net) => inv(number, date, net, { status: 'paid' });
    const openInv = (number, date, net) => inv(number, date, net, { status: 'open', outstanding: net * 1.2, outstandingNet: net });

    test('a payment holds its invoice by number; none on purpose stays none', () => {
        const list = PP.parse(JSON.stringify([
            { month: '2026-06', amount: 6000, paid: false, invoice: '17/2026' },
            { month: '2026-08', amount: 6000, paid: false, invoice: '' }
        ]));
        eq([list[0].invoice, list[1].invoice], ['17/2026', ''], 'kept as stored');
        const invoices = [openInv('15/2026', '2026-08-03', 6000), paidInv('17/2026', '2026-06-20', 6000)];
        eq(numbers(PP.linkInvoices(list, invoices)), ['17/2026', null], 'the held one; none for the other, though one would fit');
    });

    test('an undecided payment takes the nearest fit no other payment holds', () => {
        const list = [Object.assign(pay('2026-06', 6000), { invoice: '15/2026' }), pay('2026-07', 6000)];
        const invoices = [paidInv('15/2026', '2026-06-20', 6000), openInv('16/2026', '2026-07-10', 6000)];
        eq(numbers(PP.linkInvoices(list, invoices)), ['15/2026', '16/2026']);
    });

    test('a payment ticked off by hand does not take an unpaid invoice', () => {
        eq(numbers(PP.linkInvoices([pay('2026-06', 6000, true)], [openInv('15/2026', '2026-06-20', 6000)])), [null]);
        eq(numbers(PP.linkInvoices([pay('2026-06', 6000, true)], [paidInv('15/2026', '2026-06-20', 6000)])), ['15/2026'], 'a paid one it takes');
    });

    test('reconcile: the invoice decides whether a payment is paid', () => {
        const projects = [
            { id: 1, name: 'Website', payments: JSON.stringify([{ month: '2026-06', amount: 6000, paid: false }, { month: '2026-09', amount: 4000, paid: true, invoice: '20/2026' }]) },
            { id: 2, name: 'Workshop', payments: JSON.stringify([{ month: '2026-10', amount: 2000, paid: false, invoice: '' }]) },
            { id: 3, name: 'Proposed', review_status: 'pending', payments: JSON.stringify([{ month: '2026-10', amount: 2000, paid: false }]) }
        ];
        const of = (id, list) => list.map(i => Object.assign({ project: { id } }, i));
        const invoices = of(1, [paidInv('15/2026', '2026-06-20', 6000), openInv('20/2026', '2026-09-02', 4000)])
            .concat(of(2, [paidInv('22/2026', '2026-10-05', 2000)]))
            .concat(of(3, [paidInv('23/2026', '2026-10-05', 2000)]));
        const changes = PP.reconcile(projects, invoices);
        eq(changes.map(c => [c.project_id, c.month, c.invoice, c.paid, c.was]), [
            [1, '2026-06', '15/2026', true, false],
            [1, '2026-09', '20/2026', false, true]
        ], 'paid by its invoice; open again when its invoice was taken off the bank entry; none on purpose and proposals left alone');
        eq(PP.reconcile([{ id: 1, payments: JSON.stringify([{ month: '2026-06', amount: 6000, paid: true, invoice: '15/2026' }]) }], invoices), [], 'nothing when it already agrees');
        eq(PP.syncMessage(changes), 'Expected payment paid: Website, Jun 2026 (invoice 15/2026)');
    });

    test('a card shows one bar by amount, and no text', () => {
        const project = {
            budget_min: 18000, budget_max: 18000,
            payments: JSON.stringify([pay('2026-09', 4000, true), pay('2026-10', 3000), pay('2027-02', 6000)])
        };
        const html = PP.cardSummary(project, '2026-12-11');
        const segs = (html.match(/ppay-seg is-[a-z]+/g) || []).map(x => x.slice(12));
        eq(segs, ['paid', 'late', 'due', 'rest'], 'received, overdue, expected, then the budget not planned yet');
        eq(/flex-basis:22\.22%/.test(html), true, 'a payment is as wide as its share of the budget');
        eq(/<span class="ppay-track"[^>]*>(<span[^>]*><\/span>)*<\/span>\s*<\/div>/.test(html), true, 'nothing but the bar, overdue or not');
        eq(/·/.test(html), false, 'no middle points');
        eq(PP.overBudgetMark(project), '', 'no mark within the budget');

        const over = { budget_min: 8000, budget_max: 8000, payments: JSON.stringify([pay('2027-03', 6000), pay('2027-06', 4000)]) };
        eq(/ppay-over-mark/.test(PP.overBudgetMark(over)), true, 'a mark beside the budget when the payments go past it');
        eq(/is-rest/.test(PP.cardSummary(over, '2026-12-11')), false, 'nothing left unplanned past the budget');
    });

    test('the sheet draws one segment per payment with its amount, invoiced blue, and the range hatched', () => {
        const el = () => ({ innerHTML: '', hidden: false });
        const summary = el(), list = el();
        const project = {
            budget_min: 15000, budget_max: 20000,
            payments: JSON.stringify([pay('2020-01', 5000, true), Object.assign(pay('2099-01', 4000), { invoice: '30/2026' }), pay('2099-06', 3000), pay('2020-02', 2000)])
        };
        PP.renderView(project, summary, list, null);
        const tones = (list.innerHTML.match(/ppay-bar-seg is-[a-z-]+( is-range)?/g) || []).map(x => x.slice(16));
        eq(tones, ['paid', 'late', 'invoiced', 'due', 'rest is-range'], 'month order; a month gone by is overdue; the rest one segment, hatched past the min');
        eq(/--plain:16\.67%/.test(list.innerHTML), true, 'plain up to the min budget, 1.000 of the 6.000 € not planned');
        const labels = (list.innerHTML.match(/ppay-bar-label">([^<]*)</g) || []).map(x => x.slice(16, -1));
        eq(labels.length, 5, 'every payment carries its amount, and the rest what is not planned');
        eq(labels[4], PP.euroRange({ min: 1000, max: 6000 }) + ' not planned', 'the rest says how much is not planned');
        eq(/ppay-legend|Planned|of 15\.000/.test(list.innerHTML), false, 'no legend, no planned line, no budget repeated');
        eq(/ppay-sum-open">[^]*still open/.test(list.innerHTML), true, 'what is still open, over several segments');

        const full = { budget_min: 7000, budget_max: 7000, payments: JSON.stringify([Object.assign(pay('2099-01', 7000), { full: true })]) };
        PP.renderView(full, summary, list, null);
        eq(/ppay-sum-open/.test(list.innerHTML), false, 'a payment in full: its one segment says it, no line repeats it');
        const one = { budget_min: 30000, budget_max: 30000, payments: JSON.stringify([pay('2020-01', 500, true), pay('2099-01', 29500)]) };
        PP.renderView(one, summary, list, null);
        eq(/ppay-sum-open/.test(list.innerHTML), false, 'one open segment: no line repeats it');
        const done = { budget_min: 8000, budget_max: 8000, payments: JSON.stringify([pay('2020-01', 4000, true), pay('2020-03', 4000, true)]) };
        PP.renderView(done, summary, list, null);
        eq(/ppay-sum-open is-done[^]*Fully paid/.test(list.innerHTML), true, 'nothing open: Fully paid');

        const over = { budget_min: 5000, budget_max: 5000, payments: JSON.stringify([pay('2099-01', 4000), pay('2099-03', 3000)]) };
        PP.renderView(over, summary, list, null);
        eq(/ppay-bar-mark" style="left:71\.43%/.test(list.innerHTML), true, 'past the budget, a mark where it ends');
    });

    const failed = results.filter(r => !r.ok);
    results.forEach(r => print((r.ok ? '  ok   ' : '  FAIL ') + r.name + (r.ok ? '' : '\n         ' + r.message)));
    print('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
})(typeof window !== 'undefined' ? window : globalThis);
