/* The first sitting end to end, in a browser, against a real core in a throwaway folder (docs/onboarding-flow.md):
   hours, Fuzz's Triage time task (a calendar tool, or a calendar file), Dump mode, the wait, the first card, the tour,
   the sources task, and the Guide. Closing and reopening resumes at each step. Invented data only.
   The core runs with a `claude` that does nothing, so no real app is ever asked, except for Dump mode's split: for that it
   hands the dump to the scripted splitter through the real MCP tools, as tests/ui/dump-live.test.mjs does.
   Needs uv and sqlite3. Run: cd tests/ui && npm install && npm test */
import { test, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, chmodSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { chromium } from 'playwright-core';
import { acquireCore, releaseCore } from './core-lock.mjs';
import { stubApps, SPLIT_ROLE } from './stub-apps.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const HAVE = spawnSync('uv', ['--version']).status === 0 && spawnSync('sqlite3', ['-version']).status === 0;
const skip = !HAVE && 'needs uv and sqlite3';
const cores = [], ctxs = [];
let browser;

function freePort() {
  return new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); s.on('error', rej); });
}

/* A core on a fresh store: nobody has onboarded, and no app is installed that can run anything */
async function startCore(extra = {}, flags = []) {
  await acquireCore();
  const home = mkdtempSync(join(tmpdir(), 'fuzz-sitting-'));
  const bin = join(home, 'bin'); mkdirSync(bin);
  stubApps(bin, ROOT);
  /* the splitter runs on claude whatever the engine, so a store with no app set can still dump */
  writeFileSync(join(home, 'config.json'), JSON.stringify(Object.assign({ me: { names: ['Sam'], emails: ['sam@acme.example'], slack_ids: [], folders: {} }, embedder: 'hash', tz: 'UTC',
    roles: SPLIT_ROLE }, extra)));
  const port = await freePort();
  const proc = spawn('uv', ['run', '--project', join(ROOT, 'core'), 'python', '-m', 'fuzz', '--home', home, 'serve', '--port', String(port), ...flags],
    { cwd: join(ROOT, 'core'), stdio: 'ignore', env: Object.assign({}, process.env, { PATH: bin + ':' + process.env.PATH }) });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 900; i++) { try { if ((await fetch(base + '/health')).ok) break; } catch { await new Promise(r => setTimeout(r, 200)); } }
  const tok = Object.keys(JSON.parse(readFileSync(join(home, 'tokens.json'), 'utf8')))[0];
  const c = {
    home, base, tok, proc,
    api: (m, p, b) => fetch(base + p, { method: m, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then(r => r.json()),
    sql: q => { const r = spawnSync('sqlite3', [join(home, 'fuzz.db'), '.timeout 15000', q], { encoding: 'utf8' }); if (r.status) throw new Error('sqlite3: ' + r.stderr); return r.stdout.trim(); },
    /* What an executor run ends with: Fuzz has looked into each task waiting for him, so they come to Triage */
    gather() {
      const code = 'import sys\nfrom fuzz.db import Core\nfrom fuzz import tools\nc = Core(sys.argv[1], 1)\nwhile True:\n r = tools.claim_next_task(c)\n if not r["task"]: break\n t = r["task"]["id"]\n tools.update_brief(c, t, context_md="Found the thread.", effort_mins=10, steps=2)\n tools.finish_gathering(c, t)\nc.close()\n';
      const r = spawnSync('uv', ['run', '--project', join(ROOT, 'core'), 'python', '-c', code, home], { cwd: join(ROOT, 'core'), encoding: 'utf8' });
      if (r.status) throw new Error('gather: ' + r.stderr);
    },
    done() { proc.kill(); rmSync(home, { recursive: true, force: true }); releaseCore(); }
  };
  cores.push(c);
  return c;
}
/* One core at a time: each is stopped when its test ends, so this file never adds to the suite's load for long */
afterEach(async () => { await ctxs.splice(0).reduce((p, x) => p.then(() => x.close().catch(() => {})), Promise.resolve()); cores.splice(0).forEach(c => c.done()); });
after(async () => { await browser?.close(); cores.splice(0).forEach(c => c.done()); });

async function open(c, hash = '', opts = {}) {
  browser = browser || await chromium.launch();
  const ctx = opts.ctx || await browser.newContext({ acceptDownloads: true, reducedMotion: opts.reduced ? 'reduce' : 'no-preference' });
  ctxs.push(ctx);
  const page = await ctx.newPage();
  page.setDefaultTimeout(90000);   /* the whole suite starts its cores at once: pages can be slow to answer */
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  /* save() logs a refused write and carries on, so a step the core refuses would otherwise pass unseen */
  page.on('console', m => { if (m.type() === 'error' && /\[onboarding\]/.test(m.text())) page.errors.push(m.text()); });
  await page.goto(`${c.base}/?token=${c.tok}${hash}`);
  await page.waitForFunction(() => window.Live && Live.on() && window.Onboard, null, { timeout: 120000 });
  return page;
}
const step = c => c.api('GET', '/onboarding').then(v => v.step);
const waitStep = (c, s) => (async () => { for (let i = 0; i < 400; i++) { if ((await step(c)) === s) return; await new Promise(r => setTimeout(r, 150)); } assert.equal(await step(c), s); })();
/* Starts the sitting at a step the way a person gets there (core/fuzz/debug_steps.py): the core needs --debug-clock */
const DBG = ['--debug-clock'];
const jumpTo = (c, s) => c.api('POST', '/debug/onboarding', { step: s }).then(v => { assert.equal(v.step, s, (v.notes || []).join(' ')); return v; });
const CAL = { engine: { client: 'claude-code', model: null }, send: { tools: { 'claude-code': ['mcp__gcal__create_event'] } } };

/* Steps 3 and 4: you ask Fuzz for Triage time from New, the Guide shows the way to Triage, and the hours card comes first
   there, walked part by part. Ends at step 5, the Triage time card with Fuzz's times. */
async function toTriageTime(c, page) {
  await c.api('PUT', '/onboarding', { ack: 'intro', app: 'claude-code', name: 'Sam' });
  await page.goto(`${c.base}/#/welcome`); await page.reload();
  await page.locator('.onb-ask h2').filter({ hasText: 'A daily time to decide things' }).waitFor();
  await page.locator('.onb-pointer').filter({ hasText: 'Ask me for something' }).waitFor();
  await page.keyboard.press('n');
  await page.locator('#cap-text').waitFor();
  assert.equal(await page.locator('#cap-text').inputValue(), 'Find 20 minutes for my daily triage');
  assert.equal(await page.locator('#cap-dumpmode').count(), 0, 'no Dump mode yet');
  await page.locator('#cap-go').click();
  await waitStep(c, 'hours');
  await page.waitForFunction(() => location.hash.indexOf('#/guide') === 0);
  await page.locator('.onb-pointer').filter({ hasText: /Triage is first|Start opens Triage/ }).waitFor();
  /* Fuzz says what Triage is here, not the Guide's everyday line */
  await page.locator('#bubble').filter({ hasText: 'where I bring you things to decide' }).waitFor();
  if (await page.locator('.g-row[data-pick="triage"]').getAttribute('aria-checked') !== 'true') await page.locator('.g-row[data-pick="triage"]').click();
  await page.locator('#dw-go').click();
  await page.locator('#setupcard [data-hq]').first().waitFor();
  assert.match(await page.locator('#setupcard h2').textContent(), /When do you work/);
  /* the hours card is the first card, so it's the one walked part by part */
  const parts = [];
  for (;;) {
    await page.locator('#onb-tour h2').waitFor();
    parts.push((await page.locator('#onb-tour h2').textContent()).trim());
    const next = page.locator('#onb-tour [data-tour="next"]');
    const last = /Got it/.test(await next.textContent());
    await next.click();
    if (last) break;
  }
  assert.deepEqual(parts, ['The question', 'Why I’m asking', 'Your answers', 'Tell me anything', 'Not ready?']);
  await page.locator('#onb-tour').waitFor({ state: 'detached' });
  assert.ok((await c.api('GET', '/onboarding')).tips.includes('hourstour'), 'walked once, kept');
  await page.locator('#setupcard [data-hq]').first().click();   /* your usual hours, on weekdays */
  await waitStep(c, 'triage_time');
  await page.locator('.onb-guide[data-ob="tt"]').waitFor();
}

test('with a calendar tool: hours, Triage time, Dump mode, the first card, the tour, sources, and the Guide', { skip, timeout: 420000 }, async () => {
  const c = await startCore(CAL);
  const page = await open(c, '#/welcome');
  await toTriageTime(c, page);

  /* Step 5: your ask, back with Fuzz's times as the card's choices. The first time is the one pointed at, and Later and
     Book time aren't offered yet */
  assert.match(await page.locator('.card').first().textContent(), /Find 20 minutes for my daily triage/);
  assert.equal(await page.locator('.card [data-quick]').count(), 3, 'a few times to choose from');
  assert.equal(await page.locator('.card .card-answers [data-quick]:visible').count(), 3, 'each time is a numbered button, none behind a menu');
  /* step 4's line on the Guide said what Triage is (checked in toTriageTime) */
  await page.locator('.onb-pointer').waitFor();
  assert.match(await page.locator('.onb-pointer').textContent(), /Pick a time/);
  assert.equal(await page.locator('.onb-spot').count(), 1);
  assert.equal(await page.locator('.card [data-act="schedule"], .card [data-act="book"]').count(), 0);
  /* closing and reopening comes back to this card */
  await page.reload();
  await page.locator('.onb-guide[data-ob="tt"]').waitFor();
  await page.locator('.card [data-quick="0"]').click();

  /* the calendar event is booked in one command; the page shows Undo in use */
  await waitStep(c, 'booked');
  await page.locator('.onb h1').waitFor();
  assert.match(await page.locator('.onb h1').textContent(), /Triage time is on your calendar/);
  await page.locator('.onb-pointer').waitFor();
  assert.match(await page.locator('.onb-pointer').textContent(), /Changed your mind/);
  assert.ok(Number(c.sql("select count(*) from drafts where kind='calendar_hold' and status='approved'")) >= 9);
  await page.reload();
  await page.locator('[data-onb="bookeddone"]').waitFor();
  await page.locator('[data-onb="bookeddone"]').click();

  /* Step 6: New, in Dump mode, pointed at in turn */
  await waitStep(c, 'dump');
  await page.locator('.onb-pointer').waitFor();
  assert.match(await page.locator('.onb-pointer').textContent(), /Anything on your mind/);
  await page.keyboard.press('n');
  await page.locator('#cap-dumpmode').waitFor();
  assert.equal(await page.locator('#cap-dumpmode').getAttribute('aria-checked'), 'true', 'Dump mode is on while onboarding');
  /* the box starts empty (the starter was step 3's), so the toggle is the thing pointed at */
  assert.equal(await page.locator('#cap-text').inputValue(), '');
  await page.locator('.onb-pointer').filter({ hasText: 'Got a lot?' }).waitFor();
  await page.locator('#cap-text').fill('- Reply to Dana about the venue\n- Book the offsite hotel\nNote: the printer is out of toner\nAlready sent the invoice to Riverbend\nsomeday learn to bake bread');
  await page.locator('#cap-go').click();
  await page.locator('#dump-review .dump-item').first().waitFor();   /* the split is back, waiting for your review */
  assert.equal(await page.locator('#dump-review .dump-group').count(), 4);
  assert.equal(await page.locator('#dump-review input[type=checkbox]:checked').count(), 4, 'done items start unticked');
  assert.equal(await page.evaluate(() => Store.get().items.filter(i => /Dana/.test(i.title || '')).length), 0, 'nothing is made yet');
  /* closing the page mid-review comes back to the same list */
  await waitStep(c, 'review');
  await page.reload();
  await page.locator('#dump-review .dump-item').first().waitFor();
  assert.equal(await page.locator('#dump-review .dump-item').count(), 5);
  await page.locator('#dump-go').click();

  /* Step 7: Fuzz is on the dump (an app is set, so tasks go to him first). A few cards help him get to know you; the
     first two are one tap each, and Not now is an answer. The theme card is the one with a preview. */
  await waitStep(c, 'wait');
  assert.equal(await c.sql("select count(*) from tasks where title like '%Dana%'"), '1', 'the dump is made once');
  /* the way to Triage is the Guide: Triage is picked there, and Start is pointed at */
  await page.locator('.g-row[data-pick="triage"]').waitFor();
  await page.locator('.onb-pointer').filter({ hasText: 'Start opens Triage' }).waitFor();
  await page.locator('#dw-go').click();
  const asks = [];
  await page.locator('#setupcard h2').waitFor({ timeout: 15000 });
  asks.push((await page.locator('#setupcard h2').textContent()).trim().slice(0, 20));
  await page.keyboard.press('Escape');   /* skip the colour card: no harm */
  /* what gets in your way is a task of Fuzz's in Triage, made when the app was set up: its answers are numbered */
  await page.locator('#card').filter({ hasText: 'What usually gets in your way?' }).waitFor({ timeout: 15000 });
  assert.match(await page.locator('#card .tagrow').first().textContent(), /A question from Fuzz/);
  asks.push('What usually gets in');
  await page.locator('#card [data-quick="0"]').click();
  /* how Fuzz writes is held back until drafts use it; what you can do with a task is a bubble on the first card */
  assert.deepEqual(asks, ['Want a different col', 'What usually gets in']);
  await page.locator('.empty h2').filter({ hasText: 'looking into what you gave me' }).waitFor();
  assert.equal(await page.locator('.empty a[href="#/capture"]').filter({ hasText: 'New task' }).count(), 1, 'New task is there while you wait');
  assert.equal(await step(c), 'wait', 'the dump has not landed yet');
  await page.reload();   /* closing and reopening comes back to the wait, on the Guide: Start opens Triage, and the answered cards stay answered */
  await page.locator('.onb-pointer').filter({ hasText: 'Start opens Triage' }).waitFor();
  await page.locator('#dw-go').click();
  await page.locator('.empty h2').filter({ hasText: 'looking into what you gave me' }).waitFor();
  const mid = await c.api('GET', '/onboarding');
  assert.equal(mid.answers.blocker, 'starting');
  assert.equal(mid.setup.theme.status, 'later', 'the skipped one waits, and comes back once as a setup card');

  /* Step 8: the dump lands, and the first card is one to hand over, with the row pointed at once */
  c.gather();
  await page.evaluate(() => Live.sync());
  await waitStep(c, 'first_cards');
  await page.locator('#card .ca-lead-btn[data-act="assign"]').waitFor();
  /* the first card, part by part: the question, what Fuzz did, the plan, the details and last the decision, then it is over for good */
  const parts = [];
  for (;;) {
    await page.locator('#onb-tour h2').waitFor();
    assert.doesNotMatch(await page.locator('#onb-tour').textContent(), /\d+ of \d+/, 'no count');
    parts.push((await page.locator('#onb-tour h2').textContent()).trim());
    const next = page.locator('#onb-tour [data-tour="next"]');
    const last = /Got it/.test(await next.textContent());
    await next.click();
    if (last) break;
  }
  /* only what a task card adds (the hours card already showed the question), and last what you can do with it */
  assert.ok(parts.includes('Details'), parts.join(', '));
  assert.ok(!parts.includes('The question') && !parts.includes('Your decision'), parts.join(', '));
  assert.equal(parts[parts.length - 1], 'Every card is one choice');
  assert.doesNotMatch(await page.locator('#bubble').textContent(), /Reading the thread/, 'Fuzz talks about the card in front of you');
  await page.locator('#onb-tour').waitFor({ state: 'detached' });
  assert.ok((await c.api('GET', '/onboarding')).tips.includes('cardtour'), 'seen once, kept');
  assert.equal(await page.locator('.card [data-act="schedule"], .card [data-act="book"]').count(), 0);
  await page.reload();   /* and it does not come back */
  await page.locator('#card .ca-lead-btn[data-act="assign"]').waitFor();
  await page.waitForTimeout(1200);
  assert.equal(await page.locator('#onb-tour').count(), 0);
  await page.locator('#card .ca-lead-btn[data-act="assign"]').click();

  /* Step 9: the Guide, one part at a time, with no count of how many are left */
  await waitStep(c, 'tour');
  await page.locator('#onb-tour h2').waitFor();
  assert.doesNotMatch(await page.locator('#onb-tour').textContent(), /\d+ of \d+/);
  const stops = [];
  for (;;) {
    await page.locator('#onb-tour h2').waitFor();
    stops.push((await page.locator('#onb-tour h2').textContent()).trim());
    const next = page.locator('#onb-tour [data-tour="next"]');
    const last = /Got it/.test(await next.textContent());
    await next.click(); await page.waitForTimeout(150);
    if (last) break;
  }
  assert.deepEqual(stops, ['Something else', 'New task', 'Everything else', 'Back to the Guide'], 'it ends on the way back here');

  /* Step 10: Fuzz's own task, first in Triage. Closing here resumes here */
  await waitStep(c, 'sources');
  await page.locator('#card').filter({ hasText: 'Let me find your asks' }).waitFor();
  assert.match(await page.locator('#card .tagrow .src').first().textContent(), /A task for Fuzz/, 'Fuzz\u2019s own task is not "captured by you"');
  await page.reload();
  await page.locator('#card').filter({ hasText: 'Let me find your asks' }).waitFor();
  /* Tasks and cards are two requests: here the handback's card always comes one fetch after its task, as it can when Fuzz is
     quick. The sitting waits for the card, and doesn't take the gap for your answer. */
  let late = 0;
  await page.route(u => u.pathname === '/cards', async route => {
    const r = await route.fetch(), body = await r.json(), back = body.cards.filter(x => x.task && /handed_back/.test(JSON.stringify(x.task)));
    if (back.length && !late) { late = 1; body.cards = body.cards.filter(x => back.indexOf(x) < 0); }
    await route.fulfill({ response: r, json: body });
  });
  await page.locator('#card .ca-lead-btn[data-act="assign"]').click();
  await page.locator('#card').filter({ hasText: 'Book the offsite hotel' }).waitFor();
  await page.locator('#card [data-act]:enabled').first().waitFor();
  await page.keyboard.press('d');   /* the other dump card: done, so the question comes back to the front */
  /* he asks the app what it can reach, and the sitting is still open while he does: nothing here can run an app, so
     the question comes back to Triage as a handback */
  await page.locator('#card').filter({ hasText: 'couldn\u2019t ask' }).waitFor();
  assert.equal(late, 1, 'the card did come late');
  assert.equal(await step(c), 'sources', 'not over while a question is still open');
  await page.locator('#card [data-act]:enabled').first().waitFor();   /* keys do nothing while the last card is still leaving */
  await page.keyboard.press('d');   /* put it off: that answers it */

  /* Step 11: the sitting ends on the Guide, with nothing owed */
  await waitStep(c, 'done');
  await page.waitForFunction(() => /#\/guide|#\/$|^$/.test(location.hash) || location.hash === '');
  assert.equal(await page.evaluate(() => Onboard.active()), false);
  assert.equal(await page.evaluate(() => Onboard.setupCard(5, true)), null, 'no setup card on the visit the sitting ends');
  assert.equal((await c.api('GET', '/onboarding')).done, true);
  assert.deepEqual(page.errors, []);
});

test('with no calendar tool: Fuzz asks, and a calendar file with a weekday repeat is the way out', { skip, timeout: 300000 }, async () => {
  const c = await startCore();
  const page = await open(c, '#/welcome');
  await toTriageTime(c, page);
  await page.locator('.card [data-quick="0"]').click();
  await waitStep(c, 'calendar');
  await page.locator('.onb h1').filter({ hasText: 'Can I use your calendar?' }).waitFor();
  assert.equal(await c.sql('select count(*) from drafts'), '0', 'nothing is added until you say');
  await page.reload();   /* resumes at the question */
  await page.locator('[data-onb="calfile"]').waitFor();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('[data-onb="calfile"]').click()]);
  const ics = await readFile(await dl.path(), 'utf8');
  assert.match(ics, /SUMMARY:Triage time/);
  const days = /RRULE:FREQ=WEEKLY;BYDAY=([A-Z,]+)/.exec(ics)[1].split(',').sort();
  assert.deepEqual(days, ['FR', 'MO', 'TH', 'TU', 'WE'], 'one event that repeats on weekdays');
  assert.match(ics, /#\/triage\?until=/);
  await waitStep(c, 'booked');
  await page.locator('.onb h1').filter({ hasText: 'calendar file is ready' }).waitFor();
  await page.locator('[data-onb="bookeddone"]').click();
  await waitStep(c, 'dump');
  assert.deepEqual(page.errors, []);
});

test('a dump with nothing to act on is kept, and the sitting goes straight on to the Guide tour', { skip, timeout: 300000 }, async () => {
  const c = await startCore({}, DBG);
  const page = await open(c, '#/welcome');
  await jumpTo(c, 'dump');
  await page.reload();
  await page.locator('.onb-ask').waitFor();
  await page.keyboard.press('n');
  await page.locator('#cap-text').fill('Note: the garden gate sticks\nsomeday repaint the shed');
  await page.locator('#cap-go').click();
  await page.locator('#dump-go').click({ timeout: 120000 });   /* once the split is back */
  await waitStep(c, 'tour');
  await page.locator('#onb-tour h2').waitFor();
  assert.equal(await c.sql("select count(*) from tasks where state='parked'"), '1', 'the later item is parked');
  assert.equal(await c.sql("select count(*) from dump_items where grp='note' and task_id is null"), '1', 'the note is kept with the dump');
  assert.deepEqual(page.errors, []);
});

test('nothing to dump yet: "Nothing right now" goes on to the Guide tour', { skip, timeout: 300000 }, async () => {
  const c = await startCore({}, DBG);
  const page = await open(c, '#/welcome');
  await jumpTo(c, 'dump');
  await page.reload();
  await page.locator('[data-onb="nodump"]').click();
  await waitStep(c, 'tour');
  await page.locator('#onb-tour h2').filter({ hasText: 'Something else' }).waitFor();
  assert.deepEqual(page.errors, []);
});

test('a dump that is back at once (nothing gathers): part 2 comes with the first card, and the sitting goes on', { skip, timeout: 300000 }, async () => {
  const c = await startCore({}, DBG);
  const page = await open(c, '#/welcome');
  await jumpTo(c, 'dump');
  await page.reload();
  await page.locator('.onb-ask').waitFor();
  await page.keyboard.press('n');
  await page.locator('#cap-text').fill('- Reply to Dana about the venue\n- Book the offsite hotel');
  await page.locator('#cap-go').click();
  await page.locator('#dump-go').click({ timeout: 120000 });   /* once the split is back */
  await waitStep(c, 'first_cards');
  await page.locator('#card .ca-lead-btn[data-act="assign"]').waitFor();
  await page.locator('#onb-tour h2').waitFor();   /* the card's walk, which ends on what you can do with it */
  /* the questions it skipped over come back later, as setup cards, never now */
  assert.equal(await page.locator('#setupcard').isHidden(), true);
  await page.locator('#card .ca-lead-btn[data-act="assign"]').click();
  await waitStep(c, 'tour');
  assert.deepEqual(page.errors, []);
});

test('Undo on the booked page takes Triage time back, and the card is in Triage again', { skip, timeout: 300000 }, async () => {
  const c = await startCore(CAL);
  const page = await open(c, '#/welcome');
  await toTriageTime(c, page);
  await page.locator('.card [data-quick="0"]').click();
  await waitStep(c, 'booked');
  await page.locator('[data-onb="bookeddone"]').waitFor();
  await page.locator('#undobtn:not([disabled])').waitFor();
  await page.locator('#undobtn').click();
  await page.locator('#undopop [data-undo="0"]').click();
  await waitStep(c, 'triage_time');
  await page.locator('.onb-guide[data-ob="tt"]').waitFor();
  assert.equal(c.sql("select count(*) from drafts where status='approved'"), '0', 'nothing is left to send');
  assert.equal(c.sql("select state from tasks where title like 'Find 20 minutes%'"), 'triage');
  assert.deepEqual(page.errors, []);
});

test('saying no to Triage time some other way (Done) does not strand the sitting', { skip, timeout: 300000 }, async () => {
  const c = await startCore(CAL);
  const page = await open(c, '#/welcome');
  await toTriageTime(c, page);
  assert.match(await page.locator('.card .tagrow .src').first().textContent(), /A task for Fuzz/);
  assert.doesNotMatch(await page.locator('.card').first().textContent(), /Nothing yet\. Tell me what to do/);
  await page.keyboard.press('d');
  await waitStep(c, 'dump');
  await page.locator('.onb-ask').waitFor();
  assert.equal(c.sql("select count(*) from drafts"), '0', 'nothing was put on a calendar');
  await page.reload();
  await page.locator('.onb-ask').waitFor();   /* and closing the page comes back to the next step */
  assert.deepEqual(page.errors, []);
});

test('a plain capture on New (Dump mode off) is a dump of one, and Undo of a dump never strands the wait', { skip, timeout: 300000 }, async () => {
  const c = await startCore(CAL, DBG);
  const page = await open(c, '#/welcome');
  await jumpTo(c, 'dump');
  await page.reload();
  await page.locator('.onb-ask').waitFor();
  await page.keyboard.press('n');
  await page.locator('#cap-dumpmode').click();   /* Dump mode off */
  await page.locator('#cap-text').fill('Send Dana the venue shortlist');
  await page.locator('#cap-go').click();
  await waitStep(c, 'wait');
  await page.locator('#dw-go').click();   /* the Guide, with Triage picked: Start opens it */
  await page.locator('#setupcard h2').waitFor();   /* Fuzz has it: a few cards while he does */
  /* now a dump, undone */
  await jumpTo(c, 'dump');
  await page.reload();
  await page.locator('.onb-ask').waitFor();
  await page.keyboard.press('n');
  await page.locator('#cap-text').fill('- Reply to Dana about the venue\n- Book the offsite hotel');
  await page.locator('#cap-go').click();
  await page.locator('#dump-go').click({ timeout: 120000 });   /* once the split is back */
  await waitStep(c, 'wait');
  await page.locator('#dw-go').click();
  await page.locator('#setupcard h2').waitFor();   /* on Triage, with Fuzz's first question */
  await page.locator('#undobtn:not([disabled])').waitFor();
  await page.locator('#undobtn').click();
  await page.locator('#undopop [data-undo="0"]').click();
  await waitStep(c, 'review');   /* Undo of the dump puts its split back for review */
  await page.locator('#dump-review .dump-item').first().waitFor();
  await page.locator('#dump-back').click();   /* Edit my words: the dump is gone, the words are back */
  await waitStep(c, 'dump');
  assert.match(await page.locator('#cap-text').inputValue(), /Reply to Dana/);
  assert.deepEqual(page.errors, []);
});

test('with no calendar tool, "Yes, use my calendar" allows one create-event tool and books it', { skip, timeout: 300000 }, async () => {
  const c = await startCore({ engine: { client: 'claude-code', model: null } });
  const page = await open(c, '#/welcome');
  /* the app's discovery is the one thing this core can't do, so it is answered here: one calendar tool that creates events */
  await page.route('**/setup/discover', r => r.fulfill({ json: { ok: true } }));
  await page.route('**/setup?check=0', r => r.fulfill({ json: { tools: [{ client: 'claude-code', label: 'Claude Code', discovery: { state: 'done' }, read: [], send: [],
    tools: [{ allow: 'mcp__gcal__create_event', kind: 'send', does: 'Adds an event to your calendar', server: 'Google Calendar' }, { allow: 'mcp__gcal__delete_event', kind: 'send', does: 'Removes an event', server: 'Google Calendar' }] }] } }));
  await toTriageTime(c, page);
  await page.locator('.card [data-quick="0"]').click();
  await waitStep(c, 'calendar');
  assert.match(await page.locator('.onb-top .meta').textContent(), /I’ll still ask before I add anything else/);
  await page.locator('[data-onb="calyes"]').click();
  await waitStep(c, 'booked');
  await page.locator('.onb h1').filter({ hasText: 'Triage time is on your calendar' }).waitFor();
  const cfg = JSON.parse(readFileSync(join(c.home, 'config.json'), 'utf8'));
  assert.deepEqual(cfg.send.tools['claude-code'], ['mcp__gcal__create_event'], 'only the one that creates an event, never delete or edit');
  assert.ok(Number(c.sql("select count(*) from drafts where kind='calendar_hold' and status='approved'")) >= 9);
  assert.deepEqual(page.errors, []);
});

test('the slow reveal: with Triage clear, Fuzz offers Dump mode once, and says why', { skip, timeout: 300000 }, async () => {
  const c = await startCore();
  const page = await open(c, '#/welcome');
  await c.api('PUT', '/onboarding', { done: true });
  await page.goto(`${c.base}/#/triage`); await page.reload();
  await page.locator('.onb-pointer').filter({ hasText: 'Anything still on your mind?' }).waitFor();
  await page.evaluate(() => document.querySelector('.onb-spot').click());
  await page.waitForFunction(() => !document.getElementById('onb-pointer'));
  assert.ok((await c.api('GET', '/onboarding')).reveal.said.includes('offer_dump'), 'said once, kept');
  assert.equal((await c.api('GET', '/onboarding/reveal')).offers.offer_dump.took, 1, 'the log says it was used');
  assert.deepEqual(page.errors, []);
});

test('the slow reveal: after Triage is opened at three different hours, Fuzz says Triage time is already on the calendar, once', { skip, timeout: 300000 }, async () => {
  const c = await startCore(CAL);
  const page = await open(c, '#/welcome');
  await toTriageTime(c, page);
  await page.locator('.card [data-quick="0"]').click();
  await waitStep(c, 'booked');
  await c.api('PUT', '/onboarding', { done: true });
  await c.api('PUT', '/onboarding', { reveal: { hours: [9, 13, 16] } });   /* Triage opened at three hours, in another browser even */
  await page.goto(`${c.base}/#/triage`); await page.reload();
  await page.getByText(/Triage time is on your calendar at .*every working day\. You never have to decide when/).first().waitFor();
  assert.ok((await c.api('GET', '/onboarding')).reveal.said.includes('offer_fixed'), 'said once, kept');
  assert.deepEqual(page.errors, []);
});

test('Calm mode and reduced motion: the pointer and its ring never move', { skip, timeout: 300000 }, async () => {
  const c = await startCore({}, DBG);
  const page = await open(c, '#/welcome', { reduced: true });
  await jumpTo(c, 'dump');
  await page.reload();
  await page.locator('.onb-pointer').waitFor();
  const still = await page.evaluate(() => [getComputedStyle(document.querySelector('.onb-pointer')).animationName, getComputedStyle(document.querySelector('.onb-spot')).animationName]);
  assert.deepEqual(still, ['none', 'none']);
});

test('time travel is off on a normal server', { skip, timeout: 300000 }, async () => {
  const plain = await startCore();
  const p0 = await open(plain, '#/welcome');
  assert.equal(await p0.locator('.debug-clock').count(), 0, 'a normal server shows no clock');
  assert.equal((await plain.api('POST', '/debug/clock', { days: 1 })).error?.startsWith('Time travel is off'), true);
});

test('time travel: with --debug-clock, +1 day lets the one-idea-a-day gate open again, and the limit can be switched off', { skip, timeout: 300000 }, async () => {
  const c = await startCore({}, ['--debug-clock']);
  await c.api('PUT', '/onboarding', { done: true });
  const page = await open(c, '#/triage');
  await page.locator('.debug-clock').waitFor();
  /* an offer was made today: the gate holds */
  await page.evaluate(() => Reveal._day(Clock.now().toDateString()));
  assert.equal(await page.evaluate(() => Reveal._record().day === Clock.now().toDateString()), true);
  await page.locator('.debug-clock button', { hasText: '+1 day' }).click();
  await page.waitForFunction(() => /\+1d/.test(document.querySelector('.debug-clock output').textContent));
  assert.equal(await page.evaluate(() => Reveal._record().day === Clock.now().toDateString()), false, 'a new day, so one more idea may be offered');
  assert.equal((await (await fetch(c.base + '/health')).json()).debug_clock.offset_hours, 24);
  /* and the limit itself can be switched off, which survives a reload */
  assert.equal(await page.evaluate(() => Clock.noLimit()), false);
  await page.locator('.debug-clock [data-limit]').click();
  assert.equal(await page.evaluate(() => Clock.noLimit()), true);
  await page.reload(); await page.locator('.debug-clock').waitFor();
  assert.equal(await page.evaluate(() => Clock.noLimit()), true);
  await page.locator('.debug-clock [data-limit]').click();
  await page.locator('.debug-clock button', { hasText: 'Reset' }).click();
  await page.waitForFunction(() => document.querySelector('.debug-clock output').textContent === 'real time');
  assert.deepEqual(page.errors, []);
});

test('step 3: New starts with your ask for Triage time already in the box, Fuzz says so, and it is gone after', { skip, timeout: 300000 }, async () => {
  const c = await startCore({}, DBG);
  await jumpTo(c, 'ask');
  const page = await open(c, '#/welcome');
  await page.locator('.nav-cta').click();
  await page.locator('#cap-text').waitFor();
  assert.equal(await page.locator('#cap-text').inputValue(), 'Find 20 minutes for my daily triage');
  assert.equal(await page.locator('#cap-dumpmode').count(), 0, 'no Dump mode at step 3');
  assert.equal(await page.locator('#cap-go').isEnabled(), true, 'ready to send as it is');
  assert.equal(await page.locator('#cap-starter').count(), 0, 'no button: it is already there');
  await page.waitForFunction(() => /Let.s start with a simple task/.test(document.querySelector('#bubble').textContent));
  /* and the button is the one thing pointed at */
  await page.locator('.onb-pointer').waitFor();
  assert.match(await page.locator('.onb-pointer').textContent(), /Hand it over/);
  assert.equal(await page.locator('#cap-go.onb-spot').count(), 1);
  /* the user's to change: an edit turns Fuzz's line back to the ordinary one, and leaving and coming back doesn't put it back */
  await page.locator('#cap-text').fill('');
  await page.waitForFunction(() => !/simple task/.test(document.querySelector('#bubble').textContent));
  await page.evaluate(() => App.navigate('#/welcome')); await page.locator('.nav-cta').click();
  await page.locator('#cap-text').waitFor();
  assert.equal(await page.locator('#cap-text').inputValue(), '');
  await c.api('PUT', '/onboarding', { done: true });
  await page.goto(`${c.base}/#/triage`); await page.reload(); await page.locator('.nav-cta').click();
  await page.locator('#cap-text').waitFor();
  assert.equal(await page.locator('#cap-text').inputValue(), '', 'only during the first sitting');
  assert.deepEqual(page.errors, []);
});

test('step jumping (--debug-clock): the Steps menu starts the sitting at any step, with what it needs made, and again makes nothing twice', { skip, timeout: 420000 }, async () => {
  const c = await startCore(CAL, ['--debug-clock']);
  const page = await open(c, '#/welcome');
  const jump = async (step) => { await page.locator('#dbg-step').selectOption(step); await page.waitForLoadState('load'); await page.waitForFunction(() => window.Live && Live.on() && window.Onboard); };
  await page.locator('.debug-clock #dbg-step').waitFor();

  await jump('ask');
  await page.locator('.onb-ask h2').filter({ hasText: 'A daily time to decide things' }).waitFor();
  await jump('hours');
  await page.locator('.onb-pointer').filter({ hasText: /Triage is first|Start opens Triage/ }).waitFor();   /* the way to Triage is the Guide */
  await jump('intro');
  await page.locator('.onb-intro h1').filter({ hasText: 'Hi. I’m Fuzz.' }).waitFor();
  await jump('triage_time');
  await page.locator('.onb-guide[data-ob="tt"]').waitFor();
  await jump('review');
  await page.locator('#dump-review .dump-item').first().waitFor();
  await jump('wait');
  await page.locator('.g-row[data-pick="triage"]').waitFor();   /* the wait is on the Guide, as built */
  await jump('tour');
  await page.locator('#onb-tour h2').filter({ hasText: 'Something else' }).waitFor();

  /* step 8: the first card's walk plays (and plays again after another jump) */
  const firstCard = async () => {
    await page.locator('#onb-tour h2').filter({ hasText: /What I did|I’ll do this|Details/ }).waitFor();
  };
  await jump('first_cards');
  await firstCard();
  const made = Number(c.sql('select count(*) from tasks'));
  await jump('first_cards');
  await firstCard();
  assert.equal(Number(c.sql('select count(*) from tasks')), made, 'nothing is made twice');
  assert.deepEqual(page.errors.filter(e => !/Failed to load resource/.test(e)), []);
});
