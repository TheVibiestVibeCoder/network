/**
 * Tests for assets/js/revenue-forecast.js - the numbers on the revenue
 * forecast card (Projects page).
 *
 * No framework and no build step. Two ways to run them:
 *   - in a browser: open tests/revenue-forecast.test.html straight from disk (file://)
 *   - in a terminal on macOS, with the JavaScriptCore shell:
 *       /System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc \
 *           assets/js/format.js assets/js/project-payments.js assets/js/revenue-forecast.js tests/revenue-forecast.test.js
 *
 * The current month is fixed at October 2026.
 */
(function (root) {
    'use strict';

    const RF = root.RevenueForecast;
    const PP = root.ProjectPayments;
    const NOW = { year: 2026, month: 9 };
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

    function near(actual, expected, label) {
        if (Math.abs(actual - expected) > 0.01) throw new Error(`${label || 'value'}: expected ~${expected}, got ${actual}`);
    }

    let nextId = 1;
    function project(stage, min, max, chance, start, end, extra) {
        return Object.assign({
            id: nextId++, name: 'Project ' + nextId, company: 'Client', stage,
            budget_min: min, budget_max: max, success_chance: chance,
            start_date: start, estimated_completion: end
        }, extra || {});
    }

    // The three worked examples from the brief.
    function examples() {
        nextId = 1;
        return [
            project('In Progress', 48000, 48000, 100, '2026-06-01', '2027-03-31'),   // A
            project('Proposal', 24000, 30000, 70, '2026-12-01', '2027-05-31'),       // B
            project('Negotiation', 3500, 5000, 40, '2026-11-01', '2026-11-30')       // C
        ];
    }

    // The mockup's "Busy" pipeline: ten projects across all four stages.
    function busy() {
        nextId = 1;
        return [
            project('In Progress', 48000, 48000, 100, '2026-06-01', '2027-03-31'),
            project('In Progress', 18000, 22000, 100, '2026-09-01', '2027-01-31'),
            project('In Progress', 9500, 9500, 100, '2026-10-01', '2026-11-30'),
            project('Proposal', 60000, 90000, 50, '2027-01-01', '2027-12-31'),
            project('Proposal', 24000, 30000, 70, '2026-12-01', '2027-05-31'),
            project('Proposal', 15000, 20000, 60, '2027-02-01', '2027-06-30'),
            project('Negotiation', 3500, 5000, 40, '2026-11-01', '2026-11-30'),
            project('Negotiation', 35000, 45000, 35, '2027-01-01', '2027-09-30'),
            project('Lead', 8000, 12000, 15, '2027-03-01', '2027-06-30'),
            project('Lead', 20000, 30000, 10, '2027-04-01', '2027-12-31')
        ];
    }

    const run = (rows, settings) => {
        const { items } = RF.prepare(rows, NOW);
        return RF.forecast(items, settings || RF.settingsFor('realistic'));
    };

    // ------------------------------------------------------------------
    // Worked examples
    // ------------------------------------------------------------------

    test('A: started in June, the full €48k comes in its end month, March', () => {
        const f = run([examples()[0]]);
        near(f.current.totals[0], 0, 'Oct');
        near(f.current.totals[4], 0, 'Feb');
        near(f.current.totals[5], 48000, 'Mar');
        near(f.current.totals[6], 0, 'Apr');
        near(f.current.total, 48000, 'total');
    });

    test('B: €27k x 0.7 = €18.9k, all of it in May', () => {
        const f = run([examples()[1]]);
        near(f.current.totals[2], 0, 'Dec');
        near(f.current.totals[6], 0, 'Apr');
        near(f.current.totals[7], 18900, 'May');
        near(f.current.totals[8], 0, 'Jun');
        near(f.current.total, 18900, 'total');
    });

    test('C: start = end is one month, €4.25k x 0.4 = €1.7k in November', () => {
        const f = run([examples()[2]]);
        near(f.current.totals[1], 1700, 'Nov');
        near(f.current.total, 1700, 'total');
    });

    test('A + B + C each count under their stage, in their own end month', () => {
        const f = run(examples());
        near(f.current.byStage['In Progress'][5], 48000, 'Mar in progress');
        near(f.current.byStage.Proposal[7], 18900, 'May proposal');
        near(f.current.byStage.Negotiation[1], 1700, 'Nov negotiation');
        near(f.current.byStage.Proposal[5], 0, 'Mar proposal');
        near(f.current.total, 48000 + 18900 + 1700, 'total');
    });

    // ------------------------------------------------------------------
    // Presets
    // ------------------------------------------------------------------

    test('preset totals for the worked examples', () => {
        const f = run(examples());
        // Worst: in progress only, low end -> A only.
        near(f.presets.worst.total, 48000, 'worst');
        near(f.presets.realistic.total, 68600, 'realistic');
        // Best: 100%, high end: A 48k + B 30k + C 5k.
        near(f.presets.best.total, 83000, 'best');
    });

    test('preset totals for the busy pipeline', () => {
        const f = run(busy());
        // Worst: the three in-progress budgets in full, 48k + 18k + 9.5k.
        near(f.presets.worst.total, 75500, 'worst');
        near(f.presets.realistic.total, 164100, 'realistic');
        near(f.presets.best.total, 311500, 'best');
        eq(RF.money(f.presets.realistic.total), '164.100 €', 'realistic label');
    });

    test('busiest month and hover readout numbers', () => {
        const f = run(busy());
        // Each budget in its end month: A's 48k in Mar 2027 is the biggest.
        eq(RF.monthName(f.busiest, NOW), 'Mar 2027', 'busiest');
        eq(RF.money(f.current.totals[f.busiest]), '48.000 €', 'busiest value');
        // Dec 2027 = offset 14: a 75k proposal x 0.5 and a 25k lead x 0.1.
        eq(RF.money(f.current.totals[14]), '40.000 €', 'Dec 2027 total');
        eq(RF.money(f.current.byStage.Proposal[14]), '37.500 €', 'Dec 2027 proposal');
        eq(RF.money(f.current.byStage.Lead[14]), '2.500 €', 'Dec 2027 lead');
        eq(RF.money(f.current.totals[4]), '0 €', 'Feb 2027: nothing ends then');
        // Best: both at the high end, every project won.
        eq(RF.money(f.ceiling.totals[14]), '120.000 €', 'Dec 2027 ceiling');
    });

    test('picking a preset gives exactly its controls and clears switches', () => {
        eq(RF.settingsFor('worst'), { chance: 'as', budget: 'low', stages: ['In Progress'], excluded: {} });
        eq(RF.settingsFor('best').chance, 'all');
        eq(RF.settingsFor('nonsense').budget, 'mid', 'unknown key falls back to realistic');
    });

    // ------------------------------------------------------------------
    // Custom scenario
    // ------------------------------------------------------------------

    test('controls matching a preset highlight it', () => {
        eq(RF.activePreset(RF.settingsFor('worst')), 'worst');
        eq(RF.activePreset(RF.settingsFor('realistic')), 'realistic');
        eq(RF.activePreset(RF.settingsFor('best')), 'best');
        // Stage order does not matter.
        const s = RF.settingsFor('realistic');
        s.stages = s.stages.slice().reverse();
        eq(RF.activePreset(s), 'realistic', 'reordered stages');
    });

    test('any change away from a preset is a custom scenario', () => {
        const s = RF.settingsFor('realistic');
        s.budget = 'high';
        eq(RF.activePreset(s), null, 'budget changed');

        const t = RF.settingsFor('best');
        t.stages = ['Proposal', 'In Progress'];
        eq(RF.activePreset(t), null, 'stage hidden');
    });

    test('a switched-off project makes it custom, even with preset controls', () => {
        const s = RF.settingsFor('realistic');
        s.excluded = { 3: true };
        eq(RF.activePreset(s), null);
        s.excluded = { 3: false };
        eq(RF.activePreset(s), 'realistic', 'a false entry is not a switch');
    });

    // ------------------------------------------------------------------
    // Stage toggles and project switches
    // ------------------------------------------------------------------

    test('switching a stage off drops its projects', () => {
        const s = RF.settingsFor('realistic');
        s.stages = ['In Progress', 'Negotiation'];
        const f = run(examples(), s);
        near(f.current.total, 48000 + 1700, 'total');
        eq(f.counted, 2, 'counted');
        eq(f.current.perProject[2].counted, false, 'B not counted');
    });

    test('switching one project off drops it from the scenario, not the presets', () => {
        const s = RF.settingsFor('realistic');
        s.excluded = { 1: true };
        const f = run(examples(), s);
        near(f.current.total, 18900 + 1700, 'scenario');
        near(f.presets.realistic.total, 68600, 'preset for comparison');
        eq(f.counted, 2, 'counted');
    });

    test('"All 100%" counts the full budget', () => {
        const s = RF.settingsFor('realistic');
        s.chance = 'all';
        near(run([examples()[1]], s).current.total, 27000);
    });

    // ------------------------------------------------------------------
    // Past months and the axis
    // ------------------------------------------------------------------

    test('a project still open past its end month is due now, all of it this month', () => {
        nextId = 1;
        const f = run([project('In Progress', 12000, 12000, 100, '2026-01-01', '2026-09-30')]);
        near(f.current.totals[0], 12000, 'Oct');
        near(f.current.total, 12000, 'total');
    });

    test('a project ending this month that started earlier counts its full budget now', () => {
        nextId = 1;
        const f = run([project('In Progress', 3000, 3000, 100, '2026-08-01', '2026-10-31')]);
        near(f.current.totals[0], 3000, 'Oct');
        near(f.current.total, 3000, 'total');
    });

    test('the start month does not matter: nothing comes before the end month', () => {
        const f = run([examples()[1]]);
        near(f.current.totals[2], 0, 'Dec, when it starts');
        near(f.current.totals[7], 18900, 'May, when it ends');
    });

    test('the axis runs at least 12 months, longer when a project ends later', () => {
        eq(run(examples()).months, 12, 'short pipeline');
        eq(run(busy()).months, 15, 'until Dec 2027');
    });

    // ------------------------------------------------------------------
    // Fixed y-scale
    // ------------------------------------------------------------------

    test('the y-scale rounds up to a clean step', () => {
        eq(RF.scale(950), { step: 1000, max: 1000 });
        eq(RF.scale(7400), { step: 2000, max: 8000 });
        eq(RF.scale(26300), { step: 10000, max: 30000 });
        eq(RF.scale(0), { step: 1000, max: 1000 });
    });

    test('the y-scale comes from the Best case, whatever the scenario', () => {
        const a = run(busy(), RF.settingsFor('worst')).scale;
        const b = run(busy(), RF.settingsFor('best')).scale;
        const s = RF.settingsFor('realistic');
        s.stages = ['Lead'];
        const c = run(busy(), s).scale;
        eq(a, b, 'worst vs best');
        eq(a, c, 'custom vs best');
    });

    // ------------------------------------------------------------------
    // Data edge cases
    // ------------------------------------------------------------------

    test('min > max is swapped and a missing end of the range copies the other', () => {
        nextId = 1;
        const { items } = RF.prepare([
            project('Proposal', 30000, 24000, 50, '2026-10-01', '2026-10-31'),
            project('Proposal', null, 5000, 50, '2026-10-01', '2026-10-31')
        ], NOW);
        eq([items[0].min, items[0].max], [24000, 30000], 'swapped');
        eq([items[1].min, items[1].max], [5000, 5000], 'fixed');
    });

    test('chance outside 0–100 is clamped', () => {
        nextId = 1;
        const { items } = RF.prepare([
            project('Lead', 1000, 1000, 140, '2026-10-01', '2026-10-31'),
            project('Lead', 1000, 1000, -5, '2026-10-01', '2026-10-31')
        ], NOW);
        eq(items.map(p => p.chance), [100, 0]);
    });

    test('projects missing a date, budget or chance are listed, not guessed', () => {
        nextId = 1;
        const { items, missing } = RF.prepare([
            project('Proposal', null, null, 50, '2026-10-01', '2026-12-31'),
            project('Proposal', 1000, 2000, 50, '2026-10-01', null),
            project('Lead', 1000, 2000, null, '', '2026-12-31'),
            project('Lead', 0, 0, 20, '2026-10-01', '2026-12-31'),
            project('Lead', 1000, 1000, 20, '2026-12-01', '2026-10-31'),
            project('Proposal', 1000, 2000, 50, '2026-10-01', '2026-12-31'),
            project('Lead', 1000, 2000, 50, null, null),
            project('Lead', 1000, 2000, 50, null, '2026-12-31')
        ], NOW);
        eq(items.map(p => p.id), [2, 6, 7, 8], 'usable');
        eq(items.map(p => p.undated), [true, false, true, false], 'no end date is undated');
        eq(missing.map(p => p.gaps), [
            ['budget'], ['chance'], ['budget'], ['end before start']
        ]);
    });

    test('no start date: the whole budget is due in the end month', () => {
        nextId = 1;
        const f = run([project('In Progress', 6000, 6000, 100, null, '2027-01-31')]);
        near(f.current.totals[2], 0, 'Dec');
        near(f.current.totals[3], 6000, 'Jan');
        near(f.current.total, 6000, 'total');
        eq(RF.periodLabel(null, 3, NOW), 'Ends Jan ’27');
    });

    test('no start date and an end month in the past: due now', () => {
        nextId = 1;
        const f = run([project('In Progress', 6000, 6000, 100, '', '2026-05-31')]);
        near(f.current.totals[0], 6000, 'Oct');
    });

    // ------------------------------------------------------------------
    // Projects without an end date
    // ------------------------------------------------------------------

    test('no end date: the whole budget x chance goes into the undated sum', () => {
        nextId = 1;
        const f = run(examples().concat([project('Proposal', 10000, 20000, 50, '2026-11-01', null)]));
        near(f.current.undated, 7500, 'undated');
        near(f.current.undatedByStage.Proposal, 7500, 'by stage');
        near(f.current.totals.reduce((a, b) => a + b, 0), 68600, 'months unchanged');
        near(f.current.total, 68600 + 7500, 'total');
        near(f.ceiling.undated, 20000, 'best');
        eq(f.hasUndated, true, 'bar shown');
        eq(f.months, 12, 'axis unchanged');
    });

    test('without undated projects there is no undated bar', () => {
        const f = run(examples());
        eq(f.hasUndated, false);
        near(f.current.undated, 0);
    });

    test('undated projects follow stages and switches', () => {
        nextId = 1;
        const rows = [project('Lead', 10000, 10000, 100, null, null)];
        const s = RF.settingsFor('realistic');
        s.excluded = { 1: true };
        const f = run(rows, s);
        near(f.current.undated, 0, 'switched off');
        eq(f.hasUndated, true, 'bar still shown');
        near(run(rows, RF.settingsFor('worst')).current.undated, 0, 'stage off');
    });

    test('the y-scale covers the undated bar', () => {
        nextId = 1;
        const f = run([project('Proposal', 100000, 100000, 50, null, null)]);
        eq(f.scale, { step: 25000, max: 100000 });
    });

    test('complete and pending projects are not part of the forecast', () => {
        nextId = 1;
        const { items, missing } = RF.prepare([
            project('Complete', 1000, 1000, 100, '2026-10-01', '2026-10-31'),
            project('Proposal', 1000, 1000, 50, '2026-10-01', '2026-10-31', { review_status: 'pending' }),
            project('Complete', null, null, null, null, null)
        ], NOW);
        eq(items.length + missing.length, 0);
    });

    test('stored settings are cleaned up', () => {
        eq(RF.normalizeSettings(null), RF.settingsFor('realistic'), 'nothing stored');
        eq(RF.normalizeSettings({ chance: 'x', budget: 'huge', stages: ['Lead', 'Bogus'], excluded: { 4: true, 5: 0 } }),
            { chance: 'as', budget: 'mid', stages: ['Lead'], excluded: { 4: true } });
    });

    // ------------------------------------------------------------------
    // Number formats
    // ------------------------------------------------------------------

    test('money: whole euros, German grouping, euro sign after', () => {
        eq(RF.money(18900), '18.900 €');
        eq(RF.money(48000), '48.000 €');
        eq(RF.money(141200), '141.200 €');
        eq(RF.money(950), '950 €');
        eq(RF.money(99960.4), '99.960 €');
        eq(RF.money(1250000), '1.250.000 €');
        eq(RF.moneyFull(48000), '48.000 €');
        eq(RF.moneyShort(57500), '57,5k €');
        eq(RF.moneyShort(60000), '60k €');
        eq(RF.moneyShort(-20000), '\u221220k €');
        eq(RF.moneyShort(1250000), '1,3M €');
    });

    test('budget and period labels', () => {
        eq(RF.budgetLabel(24000, 30000), '24.000 – 30.000 €');
        eq(RF.budgetLabel(48000, 48000), '48.000 €');
        eq(RF.budgetLabel(500, 2000), '500 – 2.000 €');
        eq(RF.periodLabel(2, 7, NOW), 'Dec ’26 – May ’27');
        eq(RF.periodLabel(1, 1, NOW), 'Nov ’26');
        eq(RF.periodLabel(2, null, NOW), 'From Dec ’26');
        eq(RF.periodLabel(null, null, NOW), 'No dates');
    });

    // ------------------------------------------------------------------
    // Expected payments
    // ------------------------------------------------------------------

    const pay = (month, amount, paid) => ({ month, amount, paid: !!paid });

    test('payments count in their month; the rest of the budget comes in the end month', () => {
        nextId = 1;
        // €12k over Oct-Jan, €5k expected in Nov: the €7k left comes in Jan.
        const f = run([project('In Progress', 12000, 12000, 100, '2026-10-01', '2027-01-31',
            { payments: JSON.stringify([pay('2026-11', 5000)]) })]);
        near(f.current.totals[0], 0, 'Oct');
        near(f.current.totals[1], 5000, 'Nov');
        near(f.current.totals[2], 0, 'Dec');
        near(f.current.totals[3], 7000, 'Jan');
        near(f.current.total, 12000, 'total');
    });

    test('payments covering the budget leave nothing for the end', () => {
        nextId = 1;
        const f = run([project('In Progress', 10000, 10000, 100, '2026-10-01', '2027-03-31',
            { payments: [pay('2026-12', 4000), pay('2027-03', 6000)] })]);
        near(f.current.totals[0], 0, 'Oct');
        near(f.current.totals[2], 4000, 'Dec');
        near(f.current.totals[5], 6000, 'Mar');
        near(f.current.total, 10000, 'total');
    });

    test('payments above the budget count in full', () => {
        nextId = 1;
        const f = run([project('In Progress', 10000, 10000, 100, '2026-10-01', '2026-12-31',
            { payments: [pay('2026-11', 12000)] })]);
        near(f.current.total, 12000);
    });

    test('a budget range: the rest depends on Low / Mid / High', () => {
        nextId = 1;
        const rows = [project('In Progress', 20000, 30000, 100, '2026-10-01', '2026-11-30',
            { payments: [pay('2026-10', 22000)] })];
        near(run(rows, RF.settingsFor('worst')).current.total, 22000, 'low: payments are above the min');
        near(run(rows).current.total, 25000, 'mid: 3k rest');
        near(run(rows, RF.settingsFor('best')).current.total, 30000, 'high: 8k rest');
    });

    test('paid payments are not forecast but still reduce the rest', () => {
        nextId = 1;
        // €10k Oct-Nov; €4k already paid, €2k expected in Nov: €4k rest, in Nov too.
        const f = run([project('In Progress', 10000, 10000, 100, '2026-10-01', '2026-11-30',
            { payments: [pay('2026-09', 4000, true), pay('2026-11', 2000)] })]);
        near(f.current.totals[0], 0, 'Oct');
        near(f.current.totals[1], 6000, 'Nov');
        near(f.current.total, 6000, 'total');
    });

    test('an unpaid payment in a past month is due now', () => {
        nextId = 1;
        const f = run([project('In Progress', 3000, 3000, 100, '2026-06-01', '2026-12-31',
            { payments: [pay('2026-07', 3000)] })]);
        near(f.current.totals[0], 3000);
    });

    test('payments are weighted by chance like the budget', () => {
        nextId = 1;
        const f = run([project('Proposal', 10000, 10000, 50, '2026-10-01', '2026-10-31',
            { payments: [pay('2026-10', 4000)] })]);
        near(f.current.total, 5000, 'as set');
        near(run([project('Proposal', 10000, 10000, 50, '2026-10-01', '2026-10-31',
            { payments: [pay('2026-10', 4000)] })], RF.settingsFor('best')).current.total, 10000, 'all 100%');
    });

    test('a payment after the end date stretches the axis', () => {
        nextId = 1;
        const f = run([project('In Progress', 5000, 5000, 100, '2026-10-01', '2026-12-31',
            { payments: [pay('2028-01', 5000)] })]);
        eq(f.months, 16);
        near(f.current.totals[15], 5000);
    });

    test('payments without a budget are forecast on their own', () => {
        nextId = 1;
        const { items, missing } = RF.prepare([project('In Progress', null, null, 100, '2026-10-01', '2026-12-31',
            { payments: [pay('2026-11', 2500)] })], NOW);
        eq(missing.length, 0, 'not missing');
        near(RF.forecast(items, RF.settingsFor('realistic')).current.total, 2500);
    });

    test('undated project: payments in their months, only the rest in the undated bar', () => {
        nextId = 1;
        const f = run([project('In Progress', 10000, 10000, 100, '2026-10-01', null,
            { payments: [pay('2026-12', 4000)] })]);
        near(f.current.totals[2], 4000, 'Dec');
        near(f.current.undated, 6000, 'undated');
        eq(f.hasUndated, true);
        const covered = run([project('In Progress', 10000, 10000, 100, '2026-10-01', null,
            { payments: [pay('2026-12', 10000)] })]);
        eq(covered.hasUndated, false, 'fully planned: no undated bar');
    });

    test('summary against the budget: above, below, unplanned and open', () => {
        const sum = PP.summarize({ budget_min: 24000, budget_max: 30000 },
            [pay('2026-11', 5000, true), pay('2027-01', 7000)]);
        eq([sum.count, sum.planned, sum.paid], [2, 12000, 5000], 'counts');
        eq(sum.below, 12000, 'below min');
        eq(sum.above, 0, 'not above');
        eq(sum.unplanned, { min: 12000, max: 18000 }, 'not planned yet');
        eq(sum.open, { min: 19000, max: 25000 }, 'still open');

        const over = PP.summarize({ budget_min: 10000, budget_max: 10000 }, [pay('2026-11', 12000, true)]);
        eq([over.above, over.open.min, over.open.max], [2000, 0, 0], 'above and fully paid');

        const none = PP.summarize({ budget_min: null, budget_max: null }, [pay('2026-11', 3000)]);
        eq([none.budget, none.open.min], [null, 3000], 'no budget');
    });

    test('payment months: the project range plus three months, 24 months without an end, outside months kept', () => {
        const r = PP.monthOptions('2026-10-15', '2027-01-31', ['2027-07'], '2026-10-09');
        eq(r.map(o => o.value), ['2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-07']);
        eq(r[7].outside, true, 'outside marked');
        eq(PP.monthOptions('2026-10-15', null, [], '2026-10-09').length, 25, 'no end date');
        eq(PP.isOutside('2027-04', '2026-10-15', '2027-01-31', '2026-10-09'), false, 'three months after the end');
        eq(PP.isOutside('2027-05', '2026-10-15', '2027-01-31', '2026-10-09'), true);
        eq(PP.monthRange('2026-01-01', '2026-03-31', '2026-10-09').to, PP.monthRange('2026-10-01', null, '2026-10-01').from, 'a long-finished project still reaches this month');
        eq(PP.monthName('2027-02'), 'Feb 2027');
    });

    test('stored payments are read leniently and junk is dropped', () => {
        eq(PP.parse('not json'), []);
        eq(PP.parse(null), []);
        eq(PP.parse([{ month: '2026-13', amount: 5 }, { month: '2026-11', amount: '1500.5', paid: 1 }, { month: '2026-12', amount: 0 }]),
            [{ month: '2026-11', amount: 1500.5, paid: true, full: false, invoice: null }]);
    });

    // ------------------------------------------------------------------
    // Payment in full, and complete projects still owed money
    // ------------------------------------------------------------------

    test('a payment in full is the whole value: no budget is left beside it', () => {
        nextId = 1;
        const rows = [project('In Progress', 10000, 20000, 100, '2026-08-01', '2026-11-30',
            { payments: [{ month: '2027-01', amount: 15000, paid: false, full: true }] })];
        const f = RF.forecast(RF.prepare(rows, NOW).items, RF.settingsFor('best'), 12);
        near(f.current.total, 15000, 'best case does not add the high end of the budget');
        near(f.current.totals[3], 15000, 'in January, two months after the end');
        eq(f.hasUndated, false);
    });

    test('a complete project still owed its payment in full counts in its month - this month once overdue - in every scenario', () => {
        nextId = 1;
        const rows = [
            project('Complete', 12000, 12000, null, '2026-05-01', '2026-08-31',
                { payments: [{ month: '2026-12', amount: 12000, paid: false, full: true }] }),
            project('Complete', 8000, 8000, null, '2026-03-01', '2026-06-30',
                { payments: [{ month: '2026-07', amount: 8000, paid: false, full: true }] }),
            project('Complete', 5000, 5000, null, '2026-03-01', '2026-06-30',
                { payments: [{ month: '2026-07', amount: 5000, paid: true, full: true }] })
        ];
        const { items, missing } = RF.prepare(rows, NOW);
        eq(items.length, 2, 'the paid one is not forecast');
        eq(missing.length, 0, 'no chance needed');
        ['worst', 'realistic', 'best'].forEach(key => {
            const f = RF.forecast(items, RF.settingsFor(key), 12);
            near(f.current.totals[0], 8000, key + ': the overdue one in this month');
            near(f.current.totals[2], 12000, key + ': the other in December, as expected');
            near(f.current.byStage.Complete[0], 8000, key + ': drawn as complete');
            near(f.current.byStage.Complete[2], 12000, key + ': drawn as complete');
        });
        const f = RF.forecast(items, RF.settingsFor('realistic'), 12);
        eq(f.current.parts[0].map(x => x.o), [-3], 'overdue since July');
    });

    test('a complete project can still be switched off by hand', () => {
        nextId = 1;
        const rows = [project('Complete', 12000, 12000, null, '2026-05-01', '2026-08-31',
            { payments: [{ month: '2026-09', amount: 12000, paid: false, full: true }] })];
        const items = RF.prepare(rows, NOW).items;
        const s = RF.settingsFor('realistic');
        s.excluded[items[0].id] = true;
        near(RF.forecast(items, s, 12).current.total, 0);
    });

    test('the months and the undated bar add up to the total', () => {
        const rows = examples().concat([project('Proposal', 10000, 10000, 50, '2026-10-01', null)]);
        const f = RF.forecast(RF.prepare(rows, NOW).items, RF.settingsFor('realistic'), 12);
        near(f.current.dated + f.current.undated, f.current.total);
        near(f.current.undated, 5000, 'the undated proposal');
    });

    test('payment mode and the check when a project is completed', () => {
        eq(PP.isFull(PP.parse([{ month: '2026-12', amount: 100, full: true }])), true);
        eq(PP.isFull(PP.parse([{ month: '2026-12', amount: 100 }])), false);
        const p = { budget_min: 10000, budget_max: 10000 };
        eq(PP.needsCompleteCheck(p, []), true, 'no payments: ask');
        eq(PP.needsCompleteCheck(p, [{ month: '2026-10', amount: 10000, paid: true }]), false, 'all paid and covered');
        eq(PP.needsCompleteCheck(p, [{ month: '2026-10', amount: 4000, paid: true }]), true, 'budget not covered');
        eq(PP.needsCompleteCheck(p, [{ month: '2026-10', amount: 10000, paid: false, full: true }]), true, 'payment in full open');
        const sum = PP.summarize(p, PP.parse([{ month: '2026-10', amount: 9000, paid: false, full: true }]));
        eq(sum.full, true);
        eq(sum.budget, null, 'a payment in full leaves nothing unplanned');
        near(sum.open.max, 9000);
    });

    test('euro formats as in the project sheet', () => {
        eq(PP.euro(18000).replace(/\s/g, ' '), '18.000 €');
        eq(PP.euro(18450.5).replace(/\s/g, ' '), '18.450,50 €');
        eq(PP.euroRange({ min: 4000, max: 10000 }).replace(/\s/g, ' '), '4.000 – 10.000 €');
        eq(PP.euroRange({ min: 4000, max: 4000 }).replace(/\s/g, ' '), '4.000 €');
    });

    test('each project says how its counted value comes about', () => {
        nextId = 1;
        const rows = [
            // Payments and a budget: one paid, one open; the rest of the budget comes at the end.
            project('Proposal', 20000, 20000, 50, '2026-10-01', '2027-03-31', {
                payments: [{ month: '2026-11', amount: 8000, paid: true }, { month: '2027-01', amount: 5000 }]
            }),
            // Budget only: the middle of it, times the chance.
            project('Proposal', 24000, 30000, 70, '2026-12-01', '2027-05-31'),
            // A payment after the last month on the axis.
            project('In Progress', 10000, 10000, 100, '2026-10-01', '2026-10-31', {
                payments: [{ month: '2026-10', amount: 4000 }, { month: '2028-01', amount: 6000 }]
            }),
            // No end date: the rest goes to the "No date" bar.
            project('Lead', 9000, 9000, 20, '2026-11-01', null)
        ];
        // A fixed year, as Financials' "months ahead" sets it.
        const f = RF.forecast(RF.prepare(rows, NOW).items, RF.settingsFor('realistic'), 12);
        const [a, b, c, d] = [1, 2, 3, 4].map(id => f.current.perProject[id]);

        eq([a.open, a.openCount, a.rest, a.budget, a.factor], [5000, 1, 7000, 20000, 0.5], 'payments + rest');
        near(a.value, (5000 + 7000) * 0.5, 'payments + rest value');

        eq([b.open, b.openCount, b.rest, b.budget], [0, 0, 27000, 27000], 'budget only');
        near(b.value, 27000 * 0.7, 'budget only value');

        eq([c.open, c.rest], [10000, 0], 'payments cover the budget');
        near(c.value, 4000, 'only the payment on the axis counts');
        near(c.after, 6000, 'the later payment is reported, not counted');

        near(d.undated, 9000 * 0.2, 'undated part');
        near(d.value, 9000 * 0.2, 'undated part is in the value');
    });

    test('the parts listed for each bar add up to the bar', () => {
        const rows = busy();
        rows[0].payments = [{ month: '2026-08', amount: 6000 }, { month: '2026-12', amount: 10000 }];
        rows.push(project('Lead', 5000, 5000, 20, '2026-11-01', null));
        ['worst', 'realistic', 'best'].forEach(key => {
            const f = RF.forecast(RF.prepare(rows, NOW).items, RF.settingsFor(key), 12);
            f.current.totals.forEach((total, i) => {
                near(f.current.parts[i].reduce((sum, x) => sum + x.amount, 0), total, key + ' month ' + i);
            });
            near(f.current.undatedParts.reduce((sum, x) => sum + x.amount, 0), f.current.undated, key + ' no date');
        });

        const f = RF.forecast(RF.prepare(rows, NOW).items, RF.settingsFor('realistic'), 12);
        const overdue = f.current.parts[0].find(x => x.id === 1 && x.kind === 'payment');
        eq([overdue.raw, overdue.o], [6000, -2], 'an overdue payment counts now and keeps its own month');
        // 48k less 16k of payments: the 32k left, in one share in its end month (Mar).
        const share = f.current.parts[5].find(x => x.id === 1 && x.kind === 'budget');
        eq([share.of, share.raw, share.months], [32000, 32000, 1], 'the budget left comes in one share, at the end');
        eq(f.current.parts[1].some(x => x.id === 1 && x.kind === 'budget'), false, 'nothing of it before');
    });

    test('split by product, the bars add up to the same totals', () => {
        const rows = busy();
        rows[0].product = 'SHIELD';
        rows.push(project('Lead', 5000, 5000, 20, '2026-11-01', null, { product: 'Workshop' }));
        rows.push(project('Proposal', 8000, 8000, 50, '2026-11-01', '2027-01-31', { product: 'Webinar' }));
        const f = RF.forecast(RF.prepare(rows, NOW).items, RF.settingsFor('realistic'), 12);
        f.current.totals.forEach((total, i) => {
            near(RF.PRODUCT_STACK.reduce((sum, k) => sum + f.current.byProduct[k][i], 0), total, 'month ' + i);
        });
        near(RF.PRODUCT_STACK.reduce((sum, k) => sum + f.current.undatedByProduct[k], 0), f.current.undated, 'no date');
        near(f.current.undatedByProduct.Workshop, 1000, 'the undated lead is a workshop');
        eq(f.current.byProduct[''].some(v => v > 0), true, 'an unknown product counts as none');
    });

    root.revenueForecastTestResults = results;

    if (typeof document === 'undefined') {
        const failed = results.filter(r => !r.ok);
        const out = typeof print === 'function' ? print : console.log;
        results.forEach(r => out((r.ok ? 'ok   ' : 'FAIL ') + r.name + (r.ok ? '' : '\n     ' + r.message)));
        out(`\n${results.length - failed.length}/${results.length} passed`);
        if (failed.length && typeof quit === 'function') quit(1);
    }
})(typeof window !== 'undefined' ? window : globalThis);
