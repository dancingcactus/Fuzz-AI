/* Fuzz's memory (#/inspect, js/memory.js; docs/memory-layers.md, "The memory page"). In the demo: plain words with no
   ids, search, links between people and decisions, Back, one pane at a time on a phone, and the debugging details
   behind a switch. Against a real core holding the first-week fixture: saying which source is right, fixing a fact,
   dropping one and adding one, each with Undo. The live half needs uv, like live.test.mjs.
   Run: cd tests/ui && npm install && npm test */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { chromium } from 'playwright-core';
import { acquireCore, releaseCore } from './core-lock.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); s.on('error', rej); });
const HAVE_UV = spawnSync('uv', ['--version']).status === 0;
const LIVE = { skip: !HAVE_UV && 'needs uv' };
let browser, server, demo, home, core, tok, base;

before(async () => {
  const port = await freePort();
  server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
  demo = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 50; i++) { try { await fetch(demo); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
  browser = await chromium.launch();
  if (!HAVE_UV) return;
  await acquireCore();
  home = mkdtempSync(join(tmpdir(), 'fuzz-memory-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ me: { names: ['Justin'], emails: ['justin@acme.example'], slack_ids: [], folders: {} }, embedder: 'hash', tz: 'UTC' }));
  const fuzz = ['run', '--project', join(ROOT, 'core'), 'python', '-m', 'fuzz', '--home', home];
  const seeded = spawnSync('uv', [...fuzz, 'run', 'extractor', '--scripted', '--signals', join(ROOT, 'core/tests/fixtures/memory_week1.json')], { cwd: join(ROOT, 'core'), encoding: 'utf8' });
  assert.equal(seeded.status, 0, seeded.stderr);
  const p = await freePort();
  core = spawn('uv', [...fuzz, 'serve', '--port', String(p)], { cwd: join(ROOT, 'core'), stdio: 'ignore' });
  base = `http://127.0.0.1:${p}`;
  for (let i = 0; i < 900; i++) { try { if ((await fetch(base + '/health')).ok) break; } catch { await new Promise(r => setTimeout(r, 200)); } }
  tok = Object.keys(JSON.parse(readFileSync(join(home, 'tokens.json'), 'utf8')))[0];
  await api('PUT', '/onboarding', { done: true });
});
after(async () => { await browser?.close(); server?.kill(); core?.kill(); if (home) rmSync(home, { recursive: true, force: true }); if (HAVE_UV) releaseCore(); });

function api(m, p, b) {
  return fetch(base + p, { method: m, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then(r => r.json());
}
async function open(url, viewport = { width: 1280, height: 860 }) {
  const page = await browser.newPage({ viewport });
  page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  await page.goto(url);
  await page.locator('.inspector #insp-body > *').first().waitFor({ timeout: 60000 });
  return page;
}
async function done(page) { assert.deepEqual(page.errors, []); await page.close(); }
const row = (page, name) => page.locator('.insp-row', { hasText: name });
const fact = (page, name) => page.locator('.insp-fact', { has: page.locator('dt', { hasText: name }) });

test('demo: people and what I know about them, in plain words', async () => {
  const page = await open(demo + '#/inspect');
  await row(page, 'Priya Shah').waitFor();
  assert.match(await row(page, 'Priya Shah').textContent(), /Billing lead/);
  await row(page, 'Priya Shah').click();
  await page.locator('#insp-h', { hasText: 'Priya Shah' }).waitFor();
  assert.equal(await page.evaluate(() => location.hash), '#/inspect/1');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'insp-h');
  assert.match(await fact(page, 'Role').textContent(), /Billing lead.*In their own words.*Priya Shah, in an email/);
  assert.match(await fact(page, 'Looks after').textContent(), /My guess.*Worked out from what Dana Reyes said on Slack/);
  /* nothing from the machine room, and nothing the demo can't do */
  assert.doesNotMatch(await page.locator('.inspector').innerText(), /#\d|provisional|\bthin\b|entit|how_met|half-life|fact\.added|JSON|T\d\d:\d\d/i);
  assert.equal(await page.locator('[data-open-fix], [data-add], [data-memask]').count(), 0);
  /* a message that names someone twice is one line */
  assert.equal(await page.locator('.insp-plain li', { hasText: 'Contract next week' }).count(), 1);
  await done(page);
});

test('demo: search, Worth checking, and names link from a decision, with Back', async () => {
  const page = await open(demo + '#/inspect');
  await row(page, 'Priya Shah').waitFor();
  await page.locator('[data-check]').click();
  assert.deepEqual(await page.locator('.insp-name').allTextContents(), ['Marcus Lee']);
  await page.locator('[data-check]').click();
  await page.fill('#insp-q', 'priya@');
  await page.waitForFunction(() => document.querySelectorAll('.insp-row').length === 1);
  await page.fill('#insp-q', 'zzz');
  await page.locator('#insp-list', { hasText: 'Nothing matches “zzz”.' }).waitFor();
  await page.press('#insp-q', 'Escape');
  await row(page, 'Dana Reyes').waitFor();
  await page.locator('#insp-tabs a', { hasText: 'Decisions' }).click();
  await page.locator('.insp-cards a', { hasText: 'Priya Shah' }).first().click();
  await page.locator('#insp-h', { hasText: 'Priya Shah' }).waitFor();
  assert.equal(await page.locator('#insp-tabs [aria-current]').textContent(), 'People');
  await page.goBack();
  await page.locator('.insp-cards', { hasText: 'Go with vendor B' }).waitFor();
  assert.equal(await page.locator('#insp-tabs [aria-current]').textContent(), 'Decisions');
  /* an address opened cold lands on the right list */
  await page.evaluate(() => App.navigate('#/inspect/3'));
  await page.locator('#insp-h', { hasText: 'ORN' }).waitFor();
  assert.equal(await page.locator('#insp-tabs [aria-current]').textContent(), 'Words and tools');
  await done(page);
});

test('demo: labels say what they mean, by mouse, keyboard and tap', async () => {
  const page = await open(demo + '#/inspect/1');
  await page.locator('#insp-h').waitFor();
  const tip = page.locator('#insp-tip'), guess = page.locator('.insp-card .pill', { hasText: 'My guess' });
  await guess.hover();
  assert.match(await tip.textContent(), /^Nobody said this outright/);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '/tip.png' });
  await tip.hover();   /* moving onto it keeps it, so it can be read zoomed in */
  assert.equal(await tip.count(), 1);
  await page.keyboard.press('Escape');
  assert.equal(await tip.count(), 0);
  await page.mouse.move(2, 400);
  await guess.focus();
  assert.equal(await guess.getAttribute('aria-describedby'), 'insp-tip');
  await page.evaluate(() => document.activeElement.blur());
  assert.equal(await tip.count(), 0);
  await row(page, 'Marcus Lee').locator('.pill').hover();
  assert.match(await tip.textContent(), /My sources told me different things/);
  /* every label on every tab has a meaning */
  for (const h of ['#/inspect/1', '#/inspect/6', '#/inspect/decisions']) {
    await page.evaluate(x => App.navigate(x), h);
    await page.locator('.insp-cards .pill').first().waitFor();
    assert.equal(await page.locator('.inspector .pill:not([data-means])').count(), 0);
  }
  await done(page);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }), phone = await ctx.newPage();
  await phone.goto(demo + '#/inspect/1');
  await phone.locator('.insp-card .pill', { hasText: 'In their own words' }).first().tap();
  await phone.waitForTimeout(300);   /* and it stays once the finger is up */
  const box = await phone.locator('#insp-tip').boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390);
  await phone.locator('#insp-h').tap();
  assert.equal(await phone.locator('#insp-tip').count(), 0);
  await ctx.close();
});

test('demo: on a phone, the list or the person, never both', async () => {
  const page = await open(demo + '#/inspect', { width: 390, height: 844 });
  await row(page, 'Priya Shah').click();
  await page.locator('#insp-h').waitFor();
  assert.equal(await page.locator('.insp-side').isVisible(), false);
  await page.locator('.insp-back').click();
  await row(page, 'Priya Shah').waitFor();
  assert.equal(await page.locator('#insp-detail').isVisible(), false);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await done(page);
});

test('demo: debugging details are behind a switch that is kept, and take their tabs with them', async () => {
  const page = await open(demo + '#/inspect/1');
  await page.locator('#insp-h').waitFor();
  assert.equal(await page.locator('#insp-tabs a').count(), 5);
  await page.locator('#insp-debug').check();
  await page.locator('#insp-counts > *').first().waitFor();
  await page.locator('.insp-card', { hasText: 'base Authoritative (stated, owner)' }).waitFor();
  await page.reload();
  await page.locator('.insp-card [data-copy="entity"]').waitFor();
  await page.locator('#insp-tabs a', { hasText: 'Runs' }).click();
  await page.locator('[data-run]').first().click();
  await page.locator('#insp-run', { hasText: 'Refused (1)' }).waitFor();
  await page.locator('#insp-tabs a', { hasText: 'Why not?' }).click();
  await page.fill('[name=a]', '9'); await page.fill('[name=b]', '10');
  await page.locator('[data-whynot] button').click();
  await page.locator('#insp-why li').first().waitFor();
  await page.locator('#insp-debug').uncheck();
  await row(page, 'Priya Shah').waitFor();
  assert.equal(await page.locator('#insp-tabs a').count(), 5);
  assert.equal(await page.locator('.insp-raw, [data-copy]').count(), 0);
  await done(page);
});

test('live: say which is right, fix, drop and add a fact, and Undo', LIVE, async () => {
  const page = await open(`${base}/?token=${tok}#/inspect`);
  const undo = async () => { await page.click('#undobtn'); await page.locator('#undopop [data-undo="0"]').click(); };
  const shot = n => process.env.SHOT ? page.screenshot({ path: `${process.env.SHOT}/${n}.png`, fullPage: true }) : null;

  /* two sources disagree: one is right */
  await row(page, 'Marcus Lee').click();
  await fact(page, 'Role').locator('.pill', { hasText: 'Sources disagree' }).waitFor();
  await shot('live-disagree');
  await fact(page, 'Role').locator('.insp-val', { hasText: 'Payments PM' }).locator('[data-right]').click();
  await fact(page, 'Role').locator('.pill', { hasText: 'Confirmed by you' }).waitFor();
  assert.equal(await fact(page, 'Role').locator('.insp-val').count(), 1);
  assert.match(await fact(page, 'Role').textContent(), /Payments PM/);
  await page.waitForFunction(() => !/Sources disagree/.test(document.querySelector('.inspector').textContent));

  /* fix one: the new answer wins and the old one stays under Earlier answers */
  await row(page, 'Priya Shah').click();
  await page.locator('#insp-h', { hasText: 'Priya Shah' }).waitFor();
  await fact(page, 'Role').locator('[data-open-fix]').click();
  assert.equal(await page.inputValue('#insp-fixv'), 'Billing lead');
  await shot('live-fix');
  await page.press('#insp-fixv', 'Escape');
  await fact(page, 'Role').locator('[data-open-fix]').click();
  await page.fill('#insp-fixv', 'Director of Billing');
  await page.press('#insp-fixv', 'Enter');
  await fact(page, 'Role').locator('.pill', { hasText: 'Confirmed by you' }).waitFor();
  assert.match(await fact(page, 'Role').textContent(), /Director of Billing.*You told me/);
  assert.match(await page.locator('.insp-old').textContent(), /Billing lead/);

  /* drop one; Undo brings it back, here too */
  await fact(page, 'Looks after').locator('[data-open-fix]').click();
  assert.equal(await page.locator('#insp-fixv').count(), 0, 'several can stand, so there is nothing to replace');
  await fact(page, 'Looks after').locator('[data-wrong]').click();
  await fact(page, 'Looks after').waitFor({ state: 'detached' });
  await undo();
  await fact(page, 'Looks after').waitFor({ timeout: 15000 });

  /* tell me something */
  await page.locator('[data-add]').click();
  await page.selectOption('#insp-add', 'works_hours');
  await page.fill('[data-addfact] [name=value]', 'Mornings, UK time');
  await page.press('[data-addfact] [name=value]', 'Enter');
  await fact(page, 'Working hours').waitFor();
  await shot('live-added');
  await done(page);
});
