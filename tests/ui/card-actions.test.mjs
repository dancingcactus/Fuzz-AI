/* The card-action rules (docs/card-actions.md), checked on every card kind: one fill at most, four visible, a key means
   one verb, icons only on the lead, menus hold one theme, answers in their own area, S and the box for Fuzz on every card,
   and what you typed for Fuzz travels with the action.
   Run: cd tests/ui && npm install && npm test */
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PORT = 9590 + Math.floor(Math.random() * 100);
let server, browser, page;

before(async () => {
  server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { await fetch(`http://127.0.0.1:${PORT}/`); break; } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.kill(); });

beforeEach(async () => {
  page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.errors = errors;
  await page.goto(`http://127.0.0.1:${PORT}/#/triage`);
  await page.locator('#card [data-act]').first().waitFor();
});
afterEach(async () => { assert.deepEqual(page.errors, []); await page.close(); });

async function show(id, flags) {
  await page.evaluate(([id, flags]) => {
    const { __new, ...flags2 } = flags || {};
    if (__new && !Store.item(id)) Store.get().items.push(Object.assign({ id, state: 'triage', source: 'Test', who: 'Test', age: '1 day', sources: [], people: [], log: [] }, __new));
    const it = Store.item(id); const rest = flags2; Object.assign(it, rest);
    if (!Store.inQueue(id)) Store.enqueue(it, 'front');
    Store.pick(id); App.refresh();
  }, [id, flags]);
  await page.waitForFunction((id) => Store.shown() === id, id);
  await page.locator('#card .card-actions').first().waitFor({ timeout: 10000 });
}

/* Each card kind the doc names, as a way to bring one to the front */
const KINDS = [
  ['ordinary task', 'naming', { stage: 'fresh', handedBack: false, result: false, quick: null }],
  ['big task', 'naming', { stage: 'fresh', handedBack: false, result: false, forceBig: true, quick: null }],
  ['handback with answers', 'room'],
  ['handback with three answers', 'room', { quick: ['One', 'Two', 'Three'] }],
  ['result Fuzz found', 'naming', { stage: 'fresh', handedBack: true, result: true, quick: null }],
  ['result with a follow-up Fuzz suggests', 'naming', { stage: 'fresh', handedBack: true, result: true, quick: ['Draft a note to Sam sharing this'] }],
  ['entity question', 'dana'],
  ['parked check-in', 'vendor', { putOff: false, review: true }],
  ['waiting check-in', 'vendor', { putOff: false, checkBack: true, waitingOn: 'Dana' }],
  ['keeps coming back', 'vendor'],
  ['stale check-in', 'naming', { stage: 'stale', handedBack: false, result: false, quick: null }],
  ['booked time is over', 'naming', { stage: 'fresh', handedBack: false, result: false, quick: null, block: true, blockEnd: true }],
  ['join a waiting reply', 'naming', { stage: 'fresh', handedBack: false, result: false, quick: null, joinReply: true, joinReason: 'A reply to this thread is waiting for your OK.' }],
  ['parked check-in Fuzz leans to let go', 'vendor', { putOff: false, review: true, leansGo: true }],
  ['draft waiting for your OK', 'retro', {}],
  ['deliverable question', 'dv-test', { __new: { kind: 'deliv', cardKind: 'deliverable', title: 'Release notes', ask: 'Keep going on this?', cardOptions: ['keep_going', 'make_active', 'its_done', 'let_go', 'not_sure'], suggested: 'keep_going', payload: {} } }],
  ['part-of question', 'po-test', { __new: { kind: 'task', cardKind: 'part_of', title: 'Draft the intro', partOfPrompt: 'Is this part of Release notes?', cardOptions: ['yes', 'no', 'not_sure'], suggested: 'yes' } }],
  ['calendar hold', 'hold-test', { __new: { kind: 'task', cardKind: 'hold', title: 'Prepare the demo', holdPrompt: 'Add a hold for this to your calendar?', holdWhen: 'Tue 2 to 3 PM' } }],
  ['task that already went after the others', 'naming', { stage: 'fresh', handedBack: false, result: false, quick: null, afterOthers: true }],
  ['What’s in the way?', 'naming', { stage: 'fresh', handedBack: false, result: false, quick: null, inTheWay: true }],
  ['deliverable that looks done', 'dv-done', { __new: { kind: 'deliv', cardKind: 'deliverable', title: 'Billing cleanup', ask: 'Looks done. Close it?', cardOptions: ['its_done', 'keep_going', 'not_sure'], suggested: 'its_done', payload: {} } }],
  ['a new thing to track', 'dv-new', { __new: { kind: 'deliv', cardKind: 'deliverable_new', title: 'The March webinar', ask: 'Track these as one thing?', cardOptions: ['track', 'no', 'not_sure'], suggested: 'track', payload: { name: 'The March webinar', tasks: [] } } }],
  ['someone finished it', 'naming', { stage: 'fresh', handedBack: false, result: false, quick: null, looksDone: true }],
  ['booked time has started', 'naming', { stage: 'fresh', handedBack: false, result: false, quick: null, block: true, blockEnd: false }],
];

for (const [name, id, flags] of KINDS) {
  test(`${name}: at most one lead and three sub-actions, S, the box for Fuzz, and no rule the component flags`, async () => {
    await page.evaluate(() => { CardActions.violations.length = 0; });
    await show(id, flags);
    const r = await page.evaluate(() => {
      const ca = document.querySelector('#card .card-actions');
      const lead = ca.querySelector(':scope > .btn, :scope > .split'), answers = document.querySelectorAll('#card .card-answers [data-num]');
      const box = document.querySelector('#card .addnote, #card #plan, #card #planedit');
      const row = [...ca.querySelectorAll(':scope > .ca-row > *')];
      return {
        answers: answers.length, mixed: ca.querySelectorAll('[data-num], [data-quick], .ans').length, picks: document.querySelectorAll('#card .ca-pick').length,
        boxFirst: !!box && !!(box.compareDocumentPosition(ca) & Node.DOCUMENT_POSITION_FOLLOWING),
        boxAfterAnswers: !answers.length || !!(answers[0].compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING),
        s: ca.querySelectorAll('[data-key="s"]:not([role="menuitem"])').length,
        fills: ca.querySelectorAll('.primary:not(.more-btn)').length,
        row: row.length,
        leadIsFirst: lead === ca.querySelector(':scope > :not(.ca-line)'),
        icons: [...ca.querySelectorAll('.ca-row svg, .menu svg')].length - [...ca.querySelectorAll('.ca-row .more-btn svg')].length,
        menus: [...ca.querySelectorAll('.menu')].map(m => m.querySelectorAll('[role="menuitem"]').length),
        violations: CardActions.violations.slice(),
      };
    });
    if (r.answers) assert.ok(r.fills <= 1, 'answers above: at most one filled button (rule 1)');
    else assert.equal(r.fills, 1, 'exactly one filled button (rule 1)');
    assert.equal(r.mixed, 0, 'no answer among the buttons (rule 16)');
    assert.ok(r.answers <= 6 && r.picks <= 1, 'up to six answers, and one pick (rule 16)');
    assert.equal(r.s, 1, 'S is a visible button (rule 6)');
    assert.ok(r.boxFirst && r.boxAfterAnswers, 'the box for Fuzz sits between the answers and the buttons (rule 13)');
    assert.ok(r.row <= 3, `at most three sub-actions, not ${r.row} (rules 2 and 12)`);
    assert.equal(r.icons, 0, 'icons only on the lead (rule 3)');
    assert.ok(r.menus.every(n => n <= 4), 'a menu holds at most four items (rule 15)');
    assert.deepEqual(r.violations, [], 'the component flagged nothing');
  });
}

test('a result keeps Send Fuzz further, with or without a follow-up Fuzz suggests', async () => {
  for (const quick of [null, ['Draft a note to Sam sharing this'], ['One', 'Two']]) {
    await show('naming', { stage: 'fresh', handedBack: true, result: true, quick });
    const row = await page.locator('#card .card-actions > .ca-row [data-act="assign"]:not([role="menuitem"])').allTextContents();
    assert.equal(row.length, 1, `Send Fuzz further is in the row (quick: ${JSON.stringify(quick)})`);
    assert.match(row[0], /Send Fuzz further/);
  }
});

test('a key means one verb across every card kind (rule 3)', async () => {
  const seen = {};
  for (const [name, id, flags] of KINDS) {
    await page.evaluate(() => { CardActions.violations.length = 0; });
    await show(id, flags);
    const pairs = await page.locator('#card .card-actions [aria-keyshortcuts]').evaluateAll(bs =>
      bs.map(b => [b.getAttribute('aria-keyshortcuts'), b.dataset.act || b.dataset.dv, b.textContent.replace(/[A-Z0-9]$/, '').trim()]));
    for (const [key, act, text] of pairs) {
      assert.doesNotMatch(key, /^\d$/, `numbers are answers, never buttons (rule 4): ${name}`);
      const verbOf = { keep: 'stillmatters', keepwaiting: 'schedule', 'ent-later': 'schedule', 'way-notnow': 'schedule', notnow: 'schedule', sentself: 'done', 'hold-later': 'schedule', not_sure: 'schedule', later: 'schedule', its_done: 'done', let_go: 'letgo' }[act] || act;
      if (seen[key] && seen[key] !== verbOf) assert.fail(`${key} is ${seen[key]} and ${verbOf} (${name})`);
      seen[key] = verbOf;
    }
  }
  assert.equal(seen.S, 'schedule');
  assert.equal(seen.A, 'assign');
  assert.equal(seen.D, 'done');
});

test('every card has a free way out on S, in the visible row (rule 6)', async () => {
  for (const [name, id, flags] of KINDS) {
    await show(id, flags);
    const n = await page.locator('#card .card-actions [aria-keyshortcuts~="S"]:not([role="menuitem"])').count();
    assert.ok(n >= 1, `${name} has S`);
  }
});

test('the order is work on it, then time, then status (rule 5)', async () => {
  await show('naming', kind('ordinary task')[2]);
  const order = await page.locator('#card .card-actions > .ca-row > *').evaluateAll(els => els.map(e => (e.querySelector('[data-act]') || e).dataset.act));
  assert.deepEqual(order, ['claude', 'schedule', 'done']);   /* Later is on the time button's face, Book time behind its chevron */
});

test('a menu holds one theme: working on it, time, status (rule 15)', async () => {
  await show('naming', kind('ordinary task')[2]);
  const items = async (id) => page.locator(`#${id} [role="menuitem"]`).evaluateAll(b => b.map(x => x.dataset.act));
  assert.deepEqual(await items('timemenu'), ['book', 'afterothers']);
  assert.deepEqual(await items('statusmenu'), ['park', 'waiting', 'theirs']);
  assert.deepEqual(await items('workmenu'), ['helpstart', 'startfocus']);
});

test('Let it go is in Done’s menu on a check-in, and L still works (rules 9 and 15)', async () => {
  await show('naming', kind('keeps coming back')[2]);
  assert.ok((await page.locator('#statusmenu [data-act="letgo"]').count()) === 1);
  await page.keyboard.press('l');
  await page.waitForFunction(() => Store.item('naming').state === 'letgo');
});

test('H is Help me start, in the card where it is offered (rule 3)', async () => {
  await show('naming', kind('keeps coming back')[2]);
  assert.equal(await page.locator('#card [data-act="helpstart"]').getAttribute('aria-keyshortcuts'), 'H');
  assert.equal(await page.locator('#card [data-act="firststep"], #card [data-act="unclear"]').count(), 0, 'one action, not two');
});

/* Rule 13: what you typed for Fuzz goes with every action that closes or moves the card */
/* A kind by its name, so adding one to KINDS can't shift the others */
const kind = (name) => KINDS.find(k => k[0] === name);
const NOTED = [
  ['ordinary task', ['park', 'afterothers', 'theirs']],
  ['stale check-in', ['helpstart', 'letgo', 'keep', 'park']],
  ['keeps coming back', ['stillmatters', 'letgo', 'assign']],
  ['parked check-in', ['keepparked', 'clarify', 'letgo']],
  ['waiting check-in', ['keepwaiting', 'gotit', 'nudge', 'letgo']],
];
for (const [name, acts] of NOTED) {
  for (const act of acts) {
    test(`${name}: the note for Fuzz goes with ${act} (rule 13)`, async () => {
      const [, id, flags] = kind(name);
      await show(id, flags);
      await page.keyboard.press('e');
      await page.keyboard.type('and mention the budget');
      await page.keyboard.press('Escape');
      /* A hand-off takes the note as its instruction; every other action leaves it as a note on the task */
      const where = (id) => page.evaluate(([id, act]) => { const i = Store.item(id); return act === 'assign' ? (i.instr || '') : (i.notes || ''); }, [id, act]);
      const before = await where(id);
      await page.evaluate((act) => document.querySelector(`#card [data-act="${act}"]`).click(), act);
      let after = before;
      for (let i = 0; i < 50 && after === before; i++) { await page.waitForTimeout(100); after = await where(id); }
      assert.notEqual(after, before, 'it changed');
      assert.match(after, /and mention the budget/);
    });
  }
}

/* The setup cards (hours, folder, lookup) are private to the Triage view, so a test-only hook is spliced into
   the script as it is served. Nothing else about the page changes. */
test('the setup cards: answers in their own area, one filled button at most, the way out on S and a box for Fuzz', async () => {
  const { readFileSync } = await import('node:fs');
  const p2 = await browser.newPage();
  await p2.route('**/js/view-triage.js', async route => {
    let src = readFileSync(ROOT + 'js/view-triage.js', 'utf8');
    const i = src.lastIndexOf('})();');
    src = src.slice(0, i) + 'window.__setup=function(st){scOpen=true;scState=st;card.style.display="none";var sc=$("#setupcard");sc.hidden=false;sc.className="card setupcard";paintSetup();};\n' + src.slice(i);
    await route.fulfill({ contentType: 'application/javascript', body: src });
  });
  await p2.goto(`http://127.0.0.1:${PORT}/#/triage`);
  await p2.locator('#card [data-act]').first().waitFor();
  const seen = {};
  for (const [name, st] of [['hours', { card: { name: 'hours', hours: { hours: [8, 18.5] } }, step: 'ask' }],
    ['hours, other', { card: { name: 'hours', hours: { hours: [8, 18.5] } }, step: 'other' }],
    ['style', { card: { name: 'style' }, step: 'ask' }],
    ['folder', { card: { name: 'folder' }, step: 'ask' }], ['lookup', { card: { name: 'lookup', engine: 'claude' }, step: 'ask' }],
    ['lookup, waiting', { card: { name: 'lookup', engine: 'claude' }, step: 'looking' }]]) {
    await p2.evaluate((st) => window.__setup(Object.assign({ tools: [] }, st)), st);
    seen[name] = await p2.evaluate(() => ({
      fills: document.querySelectorAll('#setupcard .card-actions .primary:not(.more-btn)').length,
      row: document.querySelectorAll('#setupcard .ca-row > *').length,
      out: !!document.querySelector('#setupcard [data-sc="later"], #setupcard [data-sc="back"]'),
      loose: document.querySelectorAll('#setupcard button[data-sc]:not(.card-actions *, .card-answers *)').length,
      answers: document.querySelectorAll('#setupcard .card-answers .ans').length,
      mixed: document.querySelectorAll('#setupcard .card-actions .ans').length,
      s: !!document.querySelector('#setupcard .card-actions [data-key="s"]'), tell: !!document.querySelector('#setupcard .aside'),
    }));
  }
  const bad = await p2.evaluate(() => CardActions.violations.slice());
  await p2.close();
  assert.deepEqual(bad, []);
  for (const [name, r] of Object.entries(seen)) {
    const asks = ['hours', 'style'].includes(name);
    assert.equal(r.fills, asks || name === 'lookup, waiting' ? 0 : 1, `${name}: one filled button, or none where you pick an answer or only wait`);
    assert.equal(r.answers, asks ? 4 : 0, `${name}: all its answers in the answer area`);
    assert.equal(r.mixed, 0, `${name}: no answers among the buttons`);
    assert.equal(r.s, name !== 'hours, other', `${name}: the way out is S`);
    assert.equal(r.tell, true, `${name}: a box for Fuzz`);
    assert.ok(r.row <= 3, `${name}: at most three in the row`);
    assert.equal(r.out, true, `${name}: a way out`);
    assert.equal(r.loose, 0, `${name}: no button outside the component`);
  }
});

/* Rule 13 for the actions that open a small form first (Pause, Waiting on someone), and for a question's own note */
test('Pause (when booked time is over): the note for Fuzz goes with it, and so does where you left off (rule 13)', async () => {
  await show('naming', kind('booked time is over')[2]);
  await page.keyboard.press('e');
  await page.keyboard.type('and mention the budget');
  await page.keyboard.press('Escape');
  await page.evaluate(() => document.querySelector('#card [data-act="pause"]').click());
  await page.locator('#pause-q').waitFor();
  await page.locator('#pause-q').fill('numbers next');
  await page.locator('#pause-form button[type="submit"]').click();
  await page.waitForFunction(() => /and mention the budget/.test(Store.item('naming').notes || '') && /numbers next/.test(JSON.stringify(Store.item('naming').log)));
});

test('Waiting on someone: a note typed first goes with it (rule 13)', async () => {
  await show('naming', kind('ordinary task')[2]);
  await page.keyboard.press('e');
  await page.keyboard.type('and mention the budget');
  await page.keyboard.press('Escape');
  await page.evaluate(() => document.querySelector('#card [data-act="waiting"]').click());
  await page.locator('#wait-who').fill('Dana');
  await page.locator('#wait-form button[type="submit"]').click();
  await page.waitForFunction(() => /and mention the budget/.test(Store.item('naming').notes || ''));
});

test('an entity question: the note goes along with the answer (rule 13)', async () => {
  await show('dana');
  await page.keyboard.press('e');
  await page.keyboard.type('they met at the offsite');
  await page.keyboard.press('Escape');
  await page.keyboard.press('2');
  await page.waitForFunction(() => !Store.inQueue('dana'));
  assert.match(JSON.stringify(await page.evaluate(() => Store.item('dana'))), /they met at the offsite/);
});

test('a task sent to the end of the list once leads with Help me start, under one neutral line, said once (rule 14)', async () => {
  await show('naming', { stage: 'fresh', handedBack: false, result: false, quick: null, afterOthers: true });
  assert.equal(await page.locator('#card .card-actions > .ca-lead-btn').getAttribute('data-act'), 'helpstart');
  const line = await page.locator('#card .ca-line').textContent();
  assert.match(line, /smaller first step/);
  assert.doesNotMatch(line, /\d|times|again and again/, 'it never counts or accuses');
  assert.equal(await page.locator('#card [data-act="assign"]').count(), 1, 'handing it over is still one move away');
  await page.evaluate(() => { App.refresh(); });
  await page.locator('#card .card-actions').first().waitFor();
  assert.equal(await page.locator('#card .ca-line').count(), 0, 'the line is said once');
});

test('answers: a number picks one, up to six fit, and Hand it to Fuzz with nothing typed goes with Fuzz’s pick (rule 16)', async () => {
  const quick = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'];
  await show('room', { quick });
  assert.equal(await page.locator('#card .card-answers [data-num]').count(), 6);
  assert.deepEqual(await page.evaluate(() => CardActions.violations.slice()), []);
  await page.keyboard.press('a');
  await page.waitForFunction(() => !Store.inQueue('room'));
  assert.match(await page.evaluate(() => Store.item('room').instr), /One/);
});

test('the answers step aside while a picker has the buttons’ place, and come back', async () => {
  await show('room');
  await page.keyboard.press('s');
  await page.locator('.sched-panel').waitFor();
  assert.equal(await page.locator('#card .card-answers').count(), 0, 'so 1 to 6 are times here');
  await page.keyboard.press('Escape');
  await page.locator('#card .card-answers').waitFor();
});

test('S on a question decides nothing, and says when Fuzz will ask again (rule 6)', async () => {
  await show('dv-test', kind('deliverable question')[2]);
  await page.keyboard.press('s');
  await page.waitForFunction(() => !Store.inQueue('dv-test'));
  await page.waitForFunction(() => /ask again tomorrow/.test(document.body.textContent));
});

test('the press that would settle a question says so first (rule 6)', async () => {
  await show('dv-test', { ...kind('deliverable question')[2], settles: 'keep_going' });
  assert.match(await page.locator('#card .ca-line').textContent(), /If you’re still not sure, I’ll leave it as it is\./);
});

test('D and L keep their meaning on a deliverable (rule 4)', async () => {
  await show('dv-test', kind('deliverable question')[2]);
  assert.equal(await page.locator('#card [data-dv="its_done"]').getAttribute('aria-keyshortcuts'), 'D');
  await page.keyboard.press('l');
  await page.waitForFunction(() => !Store.inQueue('dv-test'));
});

test('two people on a task: Save for someone asks who, by number', async () => {
  await show('naming', { ...kind('ordinary task')[2], people: [{ name: 'Dana Kim' }, { name: 'Sam Lee' }] });
  /* saving is only offered with Fuzz running; opening and closing the time picker redraws the buttons */
  await page.evaluate(() => { window.__live = Store.live; Store.live = true; });
  await page.keyboard.press('s');
  await page.locator('.sched-panel').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#card .card-actions').waitFor();
  await page.keyboard.press('o');
  await page.locator('[data-savewho]').first().waitFor();
  assert.deepEqual(await page.locator('[data-savewho]').evaluateAll(b => b.map(x => x.dataset.savewho)), ['Dana Kim', 'Sam Lee']);
  await page.keyboard.press('Escape');
  await page.locator('#card .card-actions').waitFor();
  await page.evaluate(() => { Store.live = window.__live; });
});

test('Fuzz’s first permission question: its two answers in the answer area with no pick, a box for Fuzz, and a way out on S', async () => {
  await show('dana', { kickoffAsk: true, primary: 'Yes', secondary: 'No', third: null });
  assert.deepEqual(await page.locator('#card .card-answers .ans b').allTextContents(), ['Yes', 'No']);
  assert.equal(await page.locator('#card .ca-pick').count(), 0, 'permission is yours to give: Fuzz has no pick');
  assert.equal(await page.locator('#card .card-actions .primary').count(), 0);
  assert.equal(await page.locator('#card .card-actions [data-key="s"]').count(), 1);
  assert.deepEqual(await page.evaluate(() => CardActions.violations.slice()), []);
  await page.keyboard.press('2');
  await page.waitForFunction(() => !Store.inQueue('dana'));
});
