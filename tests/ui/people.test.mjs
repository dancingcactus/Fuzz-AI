/* Things for someone (docs/one-on-ones.md), against a real core: New task's "for Dana:" goes on her page, not the
   queue; Your 1:1s lists her; her page adds, ticks (Undo unticks) and holds You owe Dana; Save for Dana under a
   card's Done ▾ takes the card off the queue and puts it on her page; on the day of a 1:1, one card with what's
   between you, which opens the meeting view, where ticking covers a thing. Needs uv, like live.test.mjs.
   Run: cd tests/ui && npm install && npm test */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { acquireCore, releaseCore } from './core-lock.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const LIVE_PORT = 9780 + Math.floor(Math.random() * 10);   /* clear of series.test's 9740–9779 */
const HAVE_UV = spawnSync('uv', ['--version']).status === 0;
let browser, home, core, tok, base;

before(async () => {
  browser = await chromium.launch();
  if (!HAVE_UV) return;
  await acquireCore();
  home = mkdtempSync(join(tmpdir(), 'fuzz-people-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ me: { names: ['Sam'], emails: ['sam@acme.example'], slack_ids: [], folders: {} }, embedder: 'hash', tz: 'UTC' }));
  core = spawn('uv', ['run', '--project', join(ROOT, 'core'), 'python', '-m', 'fuzz', '--home', home, 'serve', '--port', String(LIVE_PORT)], { cwd: join(ROOT, 'core'), stdio: 'ignore' });
  base = `http://127.0.0.1:${LIVE_PORT}`;
  for (let i = 0; i < 900; i++) {
    try { if ((await fetch(base + '/health')).ok) break; } catch { await new Promise(r => setTimeout(r, 200)); }
  }
  tok = Object.keys(JSON.parse(readFileSync(join(home, 'tokens.json'), 'utf8')))[0];
  await api('PUT', '/onboarding', { done: true });   /* past the first sitting: New is just New */
});
after(async () => { await browser?.close(); core?.kill(); if (home) rmSync(home, { recursive: true, force: true }); if (HAVE_UV) releaseCore(); });

function api(m, p, b) {
  return fetch(base + p, { method: m, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then(r => r.json());
}
async function newPage(hash) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  await page.goto(`${base}/?token=${tok}${hash}`);
  await page.waitForFunction(() => document.body.dataset.view && window.Live && Live.on(), null, { timeout: 60000 });
  return page;
}

test('live: for Dana goes on her page, ticks and Undo, and Your 1:1s lists her', { skip: !HAVE_UV && 'needs uv' }, async () => {
  const page = await newPage('#/capture');
  await page.fill('#cap-text', 'for Dana Lee: reorg timeline, when do teams hear?');
  await page.click('#cap-go');
  await page.waitForFunction(() => /That’s to discuss with Dana, so it’s on Dana’s page for next time you talk, not in your queue\./.test(document.body.textContent), null, { timeout: 15000 });
  const tasks = await api('GET', '/tasks');
  assert.equal(tasks.tasks.length, 0, 'nothing went into the queue');

  /* Your 1:1s, in the menu */
  await page.click('#menubtn');
  await page.click('#navmenu [data-menu="people"]');
  await page.waitForFunction(() => document.querySelector('.pp-card h2'), null, { timeout: 15000 });
  assert.equal(await page.textContent('.pp-card h2'), 'Dana Lee');
  assert.match(await page.textContent('.pp-card'), /No 1:1 · next time you talk/);
  assert.match(await page.textContent('.pp-card'), /1 to discuss/);

  /* her page: add one, then tick the first; Undo in the header unticks it */
  await page.click('.pp-card .btn');
  await page.locator('#pp-name').waitFor();
  assert.equal(await page.textContent('.pp-things'), 'Things for Dana');
  await page.fill('#pp-add-t', 'Conference budget for March');
  await page.press('#pp-add-t', 'Enter');
  await page.waitForFunction(() => document.querySelectorAll('.pp-list.ranked .pp-item').length === 2, null, { timeout: 15000 });
  const titles = await page.$$eval('.pp-list.ranked .pp-t', els => els.map(e => e.firstChild.textContent));
  assert.deepEqual(titles, ['reorg timeline, when do teams hear?', 'Conference budget for March']);
  await page.click('.pp-list.ranked .pp-item:first-child [data-act="tick"]');
  await page.waitForFunction(() => document.querySelectorAll('.pp-list.ranked .pp-item').length === 1 && /History/.test(document.querySelector('.pp-hist')?.textContent || ''), null, { timeout: 15000 });
  await page.locator('#undobtn:not([disabled])').waitFor();
  await page.click('#undobtn');
  await page.locator('#undopop [data-undo="0"]').click();
  for (let i = 0; i < 75; i++) { if ((await api('GET', '/people/things')).people[0]?.counts === '2 to discuss') break; await new Promise(r => setTimeout(r, 200)); }
  assert.equal((await api('GET', '/people/things')).people[0].counts, '2 to discuss', 'Undo unticked it');

  /* Alt+↓ moves the first one down */
  await page.evaluate(() => App.refresh && App.refresh());
  await page.waitForFunction(() => document.querySelectorAll('.pp-list.ranked .pp-item').length === 2, null, { timeout: 15000 });
  await page.focus('.pp-list.ranked .pp-item:first-child');
  await page.keyboard.press('Alt+ArrowDown');
  await page.waitForFunction(() => document.querySelector('.pp-list.ranked .pp-item:first-child .pp-t').firstChild.textContent === 'Conference budget for March', null, { timeout: 15000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('live: Save for Dana under Done takes the card off the queue', { skip: !HAVE_UV && 'needs uv' }, async () => {
  const r = await api('POST', '/tasks', { text: 'Ask Dana about the offsite date' });
  await api('POST', `/tasks/${r.task_id}/refs`, { people: [{ name: 'Dana Lee', role: 'about' }] });
  const page = await newPage('#/triage');
  await page.waitForFunction(() => Store.queue().some(i => i.title === 'Ask Dana about the offsite date'), null, { timeout: 60000 });
  await page.evaluate(() => { const it = Store.queue().filter(i => i.title === 'Ask Dana about the offsite date')[0]; Store.pick(it.id); App.refresh(); });
  await page.locator('[data-act="savefor"]').first().waitFor({ state: 'attached', timeout: 15000 });
  assert.match(await page.textContent('[data-act="savefor"]'), /^Save for Dana/);
  await page.evaluate(() => document.querySelector('[data-act="savefor"]').click());
  for (let i = 0; i < 75; i++) { if ((await api('GET', '/tasks/' + r.task_id)).state === 'letgo') break; await new Promise(res => setTimeout(res, 200)); }
  const t = await api('GET', '/tasks/' + r.task_id);
  assert.equal(t.state, 'letgo');
  assert.equal(t.for_person.name, 'Dana Lee');
  const pg = await api('GET', `/people/${t.for_person.id}/things`);
  assert.ok(pg.discuss.some(d => d.title === 'Ask Dana about the offsite date'));
  await page.waitForFunction(() => /Saved for Dana, for next time you talk\./.test(document.body.textContent), null, { timeout: 15000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});

/* A 1:1 later today, as the calendar read would report it */
function reportOneOnOne(who, hoursFromNow) {
  const r = spawnSync('uv', ['run', '--project', join(ROOT, 'core'), 'python', '-c', `
from datetime import datetime, timedelta, timezone
from fuzz.db import Core
from fuzz import things
c = Core(${JSON.stringify(home)})
at = datetime.now(timezone.utc) + timedelta(hours=${hoursFromNow})
things.report_one_on_ones(c, [{"person": ${JSON.stringify(who)}, "next_start": at.isoformat(), "every": "every week"}], actor="system")
`], { cwd: join(ROOT, 'core'), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

test('live: the morning of a 1:1, one card with what’s between you; it opens the meeting view', { skip: !HAVE_UV && 'needs uv' }, async () => {
  await api('POST', '/things', { text: 'for Priya Shah: promo packet, what’s still missing' });
  await api('POST', '/things', { text: 'I owe Priya Shah: feedback on her talk proposal' });
  const midnight = new Date(); midnight.setUTCHours(24, 0, 0, 0);   /* the test home's tz is UTC */
  reportOneOnOne({ name: 'Priya Shah', email: 'priya@acme.example' }, Math.min(1, (midnight - Date.now()) / 3.6e6 / 2));
  await api('POST', '/tick', {});
  const cardsNow = (await api('GET', '/cards')).cards.filter(c => c.kind === 'one_on_one');
  if (!cardsNow.length) return;   /* too close to midnight UTC for a 1:1 "later today" */
  assert.match(cardsNow[0].prompt, /^Your 1:1 with Priya is at [\d:]+\. Here’s what’s between you\.$/);
  const page = await newPage('#/triage');
  await page.waitForFunction(() => Store.queue().some(i => i.oneOnOne), null, { timeout: 60000 });
  await page.evaluate(() => { const it = Store.queue().filter(i => i.oneOnOne)[0]; Store.pick(it.id); App.refresh(); });
  await page.locator('.oo').waitFor({ timeout: 15000 });
  assert.match(await page.textContent('.oo'), /promo packet, what’s still missing/);
  assert.match(await page.textContent('.oo'), /You owe Priya\s*·?\s*feedback on her talk proposal/);
  /* add one to discuss, right on the card */
  await page.fill('#oo-add-t', 'Her April conference talk');
  await page.press('#oo-add-t', 'Enter');
  await page.waitForFunction(() => /Her April conference talk/.test(document.querySelector('.oo')?.textContent || ''), null, { timeout: 15000 });
  /* Open it for the meeting: the same lines, large; ticking covers one */
  await page.click('[data-dv="open_meeting"]');
  await page.waitForFunction(() => document.querySelector('.person-one.meeting'), null, { timeout: 15000 });
  await page.click('.meeting .pp-list.ranked .pp-item:first-child [data-act="tick"]');
  await page.waitForFunction(() => /Covered: promo packet/.test(document.body.textContent), null, { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('.meeting .pp-list.ranked .pp-item.done'), null, { timeout: 15000 });
  const pid = cardsNow[0].payload.person_id;
  const pg = await api('GET', `/people/${pid}/things`);
  assert.deepEqual(pg.discuss.map(d => d.title), ['Her April conference talk']);
  const c = (await api('GET', '/cards')).cards.filter(x => x.kind === 'one_on_one');
  assert.equal(c.length, 0, 'the card is answered');
  assert.deepEqual(page.errors, []);
  await page.close();
});
