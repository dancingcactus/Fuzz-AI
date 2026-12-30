/* Live mode against a real core (#9): categories from the core, Settings → Who comes first, a tired
   check-in holding the rest, and "a few more". The core runs from this checkout in a throwaway folder.
   Needs uv (the core's tests use it too). Run: cd tests/ui && npm install && npm test */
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
/* A free port from the OS, so parallel test files and other running cores never collide */
const PORT = await new Promise((res, rej) => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => res(port)); }); srv.on('error', rej); });
const HAVE_UV = spawnSync('uv', ['--version']).status === 0;
let home, core, browser, page, tok, base;

before(async () => {
  if (!HAVE_UV) return;
  await acquireCore();   /* one core at a time across the UI test files */
  home = mkdtempSync(join(tmpdir(), 'fuzz-live-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ me: { names: ['Sam'], emails: ['sam@acme.example'], slack_ids: [], folders: {} }, embedder: 'hash', tz: 'UTC' }));
  core = spawn('uv', ['run', '--project', join(ROOT, 'core'), 'python', '-m', 'fuzz', '--home', home, 'serve', '--port', String(PORT)], { cwd: join(ROOT, 'core'), stdio: 'ignore' });
  base = `http://127.0.0.1:${PORT}`;
  for (let i = 0; i < 900; i++) {   /* up to three minutes: the suite starts every file at once */
    try { if ((await fetch(base + '/health')).ok) break; } catch { await new Promise(r => setTimeout(r, 200)); }
  }
  tok = Object.keys(JSON.parse(readFileSync(join(home, 'tokens.json'), 'utf8')))[0];
  for (const t of ['Plan the offsite agenda', 'Write the quarterly review', 'Book the team dinner', 'Sort the shared drive']) await api('POST', '/tasks', { text: t });
  browser = await chromium.launch();
  page = await browser.newPage();
  page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  /* Settings checks for updates: answer here, so test runs never spend this IP's GitHub limit */
  await page.route(/\/updates(\?|$)/, r => r.fulfill({ json: { installed: { version: '0.0.0', kind: 'git', build: 1 }, latest: { commit: 'a'.repeat(40), build: 1 }, behind: 0, changes: [], error: null, can_update: true, last: null } }));
  await page.goto(`${base}/?token=${tok}#/triage`);
  await page.waitForFunction(() => window.Live && Live.on() && Store.queue().length >= 4, null, { timeout: 180000 });
});
after(async () => { await browser?.close(); core?.kill(); if (home) rmSync(home, { recursive: true, force: true }); if (HAVE_UV) releaseCore(); });

function api(m, p, b) {
  return fetch(base + p, { method: m, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then(r => r.json());
}

test('live cards carry the core’s categories', { skip: !HAVE_UV && 'needs uv' }, async () => {
  assert.ok(await page.evaluate(() => Store.queue().every(i => Array.isArray(i.cats))));
});

test('Settings → Who comes first saves to the core', { skip: !HAVE_UV && 'needs uv' }, async () => {
  await page.evaluate(() => App.navigate('#/settings/know'));
  await page.locator('#vip-manager').waitFor({ timeout: 15000 });
  await page.fill('#vip-manager', 'Priya Raman');
  await page.fill('#vip-people', 'Marcus, elena@acme.example');
  await page.locator('#sec-vips button[type=submit]').click();
  await page.waitForFunction(() => /Saved/.test(document.querySelector('#said-vips').textContent), null, { timeout: 10000 });
  assert.deepEqual(await api('GET', '/vips'), { manager: 'Priya Raman', people: ['Marcus', 'elena@acme.example'] });
  await page.evaluate(() => App.navigate('#/'));
});

test('Settings → Focus time says what is tracked, and saves when you get things done to the core', { skip: !HAVE_UV && 'needs uv' }, async () => {
  await page.evaluate(() => App.navigate('#/settings'));   /* Your day is the first room */
  await page.locator('#sec-rhythm').waitFor({ timeout: 15000 });
  const text = await page.locator('#sec-rhythm').textContent();
  assert.match(text, /What I keep track of/);
  assert.match(text, /not a mark against you/);
  assert.match(text, /Every one asks first, until you say always/);
  await page.locator('#sec-rhythm [data-rbest="afternoon"]').click();
  await page.waitForFunction(() => document.querySelector('#sec-rhythm [data-rbest="afternoon"]').getAttribute('aria-checked') === 'true', null, { timeout: 10000 });
  assert.equal((await api('GET', '/rhythm')).best, 'afternoon');
  await page.evaluate(() => App.navigate('#/'));
});

test('Settings → Under the hood picks a model for each role, kept for that app', { skip: !HAVE_UV && 'needs uv' }, async () => {
  const cfgPath = join(home, 'config.json'), was = readFileSync(cfgPath, 'utf8');
  writeFileSync(cfgPath, JSON.stringify({ ...JSON.parse(was), engine: { client: 'claude-code', model: null } }));
  try {
    await page.evaluate(() => App.navigate('#/settings/hood'));
    await page.locator('#model-extractor').waitFor({ timeout: 15000 });
    assert.match(await page.locator('#sec-models').textContent(), /Reading your sources for new asks/);
    assert.equal(await page.locator('#model-executor option[value="opus"]').textContent(), 'Opus (recommended)');
    assert.equal(await page.locator('#model-split option[value=""]').textContent(), 'Default (Haiku)');
    await page.selectOption('#model-extractor', 'sonnet');
    await page.selectOption('#model-split', '__other');
    await page.fill('#model-other-split', 'claude-haiku-5-5');
    await page.locator('#sec-models button[type=submit]').click();
    await page.waitForFunction(() => /Saved/.test(document.querySelector('#said-models').textContent), null, { timeout: 10000 });
    const r = await api('GET', '/engine/models');
    assert.deepEqual(r.roles.map(x => [x.role, x.model]), [['executor', ''], ['extractor', 'sonnet'], ['sender', ''], ['ask', ''], ['split', 'claude-haiku-5-5']]);
    assert.equal(JSON.parse(readFileSync(cfgPath, 'utf8')).roles.extractor.models['claude-code'], 'sonnet');
    assert.equal(await page.locator('#model-split').inputValue(), '__other');   /* a name not on the list stays under Other */
    assert.equal(await page.locator('#model-other-split').inputValue(), 'claude-haiku-5-5');
    assert.deepEqual(page.errors, []);
  } finally {
    writeFileSync(cfgPath, was);
    await page.evaluate(() => App.navigate('#/'));
  }
});

test('Settings: moving between rooms keeps what you typed, and a pick of slots or transcripts saves at once', { skip: !HAVE_UV && 'needs uv' }, async () => {
  await page.evaluate(() => App.navigate('#/settings/know'));
  await page.locator('#me-names').waitFor({ timeout: 15000 });
  await page.fill('#me-names', 'Sam, half-typed');
  await page.click('.set-nav [data-room="hood"]');
  await page.locator('#sec-slots').waitFor();
  assert.equal(await page.locator('#me-names').isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'room-hood-h');
  await page.click('#sec-slots [data-more]');
  await page.click('#sec-slots [data-slots="6"]');
  await page.waitForFunction(() => /Saved/.test(document.querySelector('#said-slots').textContent));
  assert.equal((await api('GET', '/slots')).slots, 6);
  await page.click('#sec-slots [data-slots="2"]');
  await page.waitForFunction(() => /up to 2/.test(document.querySelector('#said-slots').textContent));
  await page.click('.set-nav [data-room="do"]');
  await page.check('#set-transcripts');
  await page.waitForFunction(() => /^On/.test(document.querySelector('#said-transcripts').textContent));
  assert.deepEqual(await api('GET', '/people/settings'), { read_transcripts: true });
  await page.uncheck('#set-transcripts');
  await page.waitForFunction(() => /^Off/.test(document.querySelector('#said-transcripts').textContent));
  await page.click('.set-nav [data-room="know"]');
  assert.equal(await page.inputValue('#me-names'), 'Sam, half-typed');
  await page.evaluate(() => App.navigate('#/'));
  assert.deepEqual(page.errors, []);
});

test('Settings: what you said always to is listed, and Ask me again takes it back; a waiting lesson puts a dot on its room', { skip: !HAVE_UV && 'needs uv' }, async () => {
  const p = await browser.newPage();
  const errors = []; p.on('pageerror', e => errors.push(e.message));
  let always = true, waiting = 'proposed';
  await p.route('**/always', r => { if (r.request().method() === 'PUT') { assert.deepEqual(r.request().postDataJSON(), { calendar: false }); always = false; } r.fulfill({ json: { calendar: always } }); });
  await p.route('**/lessons', r => r.fulfill({ json: { lessons: [{ id: 1, kind: 'skip', surface: 'extract', rule: 'Build alerts aren’t asks', status: waiting }, { id: 2, kind: 'rule', surface: 'draft', rule: 'No sign-off in Slack', status: 'active' }] } }));
  await p.route('**/lessons/1/use', r => { waiting = 'active'; r.fulfill({ json: {} }); });
  await p.goto(`${base}/?token=${tok}#/settings/do`);
  await p.locator('[data-always]').waitFor({ timeout: 30000 });
  assert.match(await p.textContent('#sec-rhythm'), /You said always/);
  await p.click('[data-always]');
  await p.waitForFunction(() => /Nothing yet/.test(document.querySelector('#sec-always').textContent));
  assert.match(await p.textContent('#sec-rhythm'), /Every one asks first/);
  assert.equal(await p.locator('.set-nav .set-dot').count(), 1);
  await p.click('.set-nav [data-room="know"]');
  assert.equal(await p.locator('[data-in="know"] .set-sec').first().getAttribute('id'), 'sec-learned');   /* what waits comes first */
  assert.match(await p.textContent('#sec-voice'), /No sign-off in Slack/);
  assert.doesNotMatch(await p.textContent('#sec-learned'), /No sign-off in Slack/);
  await p.click('#sec-learned [data-lesson="use"]');
  await p.waitForFunction(() => !document.querySelector('.set-nav .set-dot'));
  assert.deepEqual(errors, []);
  await p.close();
});

test('a tired check-in holds the rest in the core, and a few more brings a stretch back', { skip: !HAVE_UV && 'needs uv' }, async () => {
  await page.evaluate(() => Store.checkin('tired'));
  await page.waitForFunction(() => Store.queue().length === 0, null, { timeout: 10000 });
  /* the page moves first and the core hears a moment later */
  let cards;
  for (let i = 0; i < 50; i++) { cards = await api('GET', '/cards'); if (cards.energy === 'tired') break; await new Promise(r => setTimeout(r, 100)); }
  assert.equal(cards.energy, 'tired');
  assert.equal(cards.cards.length, 0, 'plain cards wait for tomorrow');
  await page.evaluate(() => Store.more());
  await new Promise(r => setTimeout(r, 1500));
  cards = await api('GET', '/cards');
  assert.equal(cards.energy, 'okay');
  assert.equal(cards.cards.length, 4, 'one okay stretch back');
  assert.deepEqual(page.errors, []);
});

test('a calendar link opens the Guide on the task, and Start moves it into Focus time in the core', { skip: !HAVE_UV && 'needs uv' }, async () => {
  const made = await api('POST', '/tasks', { text: 'Draft the launch email' });
  const tid = made.task_id;
  assert.ok(tid, 'the core made the task');
  const p = await browser.newPage();
  const errors = []; p.on('pageerror', e => errors.push(e.message));
  /* opened cold, as from the invite: the first sync lands before the Guide looks the task up */
  await p.goto(`${base}/?token=${tok}#/work/${tid}`);
  await p.waitForFunction((id) => { const r = document.querySelector('.g-row[aria-checked="true"]'); return r && r.dataset.pick === 'else' && /Start: Draft the launch/.test(document.getElementById('dw-go').textContent); }, tid, { timeout: 30000 });
  assert.equal(await p.locator('#dw-step').count(), 0, 'one tap from Start, not started');
  await p.click('#dw-go');
  await p.locator('#dw-step').waitFor();
  let state;
  for (let i = 0; i < 50 && state !== 'deepwork'; i++) {
    state = (await api('GET', '/tasks/' + tid)).state;
    if (state !== 'deepwork') await new Promise(r => setTimeout(r, 200));
  }
  assert.equal(state, 'deepwork');
  assert.deepEqual(errors, []);
  await p.close();
});

test('a calendar link inside its block starts Focus time by itself, with no tap, and the core task moves into the session', { skip: !HAVE_UV && 'needs uv' }, async () => {
  const made = await api('POST', '/tasks', { text: 'Write the launch plan' });
  const tid = made.task_id;
  const p = await browser.newPage();
  const errors = []; p.on('pageerror', e => errors.push(e.message));
  /* the block ends an hour from now (or at 23:59 close to midnight): the link carries only the time of day */
  const end = new Date(Date.now() + 60 * 60000); if (end.getDate() !== new Date().getDate()) end.setHours(23, 59, 0, 0);
  const until = String(end.getHours()).padStart(2, '0') + ':' + String(end.getMinutes()).padStart(2, '0');
  await p.goto(`${base}/?token=${tok}#/work/${tid}?until=${until}`);
  await p.locator('#dw-step').waitFor({ timeout: 30000 });
  let state;
  for (let i = 0; i < 50 && state !== 'deepwork'; i++) {
    state = (await api('GET', '/tasks/' + tid)).state;
    if (state !== 'deepwork') await new Promise(r => setTimeout(r, 200));
  }
  assert.equal(state, 'deepwork');
  assert.deepEqual(errors, []);
  await p.close();
});

test('Public GitHub issue has the page’s details, and no query values', { skip: !HAVE_UV && 'needs uv' }, async () => {
  await page.evaluate(() => App.navigate('#/work?until=15:00&what=Secret%20task%20title'));
  /* a failed load with a token in its URL, and a logged header: neither may reach a public issue */
  await page.evaluate(() => new Promise(res => {
    const img = new Image(); img.onerror = res; img.src = '/files/999?token=sekrit123'; document.body.appendChild(img);
    console.error('[fuzz live]', new Error('call failed: Bearer sekrit456'), { title: 'Secret card data' });
  }));
  let opened;
  const asked = new Promise(res => { opened = res; });
  await page.context().route('https://github.com/**', r => { opened(r.request().url()); r.abort(); });
  await page.locator('#fbbtn').hover();
  await page.waitForFunction(() => /server `/.test(decodeURIComponent(Feedback.url())), null, { timeout: 5000 });
  await page.locator('#fbbtn').click();
  const [popup] = await Promise.all([page.context().waitForEvent('page'), page.locator('.fb-dlg [data-issue]').click()]);
  const url = new URL(await asked);
  await popup.close();
  await page.context().unroute('https://github.com/**');
  assert.equal(url.origin + url.pathname, 'https://github.com/dancingcactus/Fuzz-AI/issues/new');
  const body = url.searchParams.get('body');
  assert.match(url.searchParams.get('title'), /^\[(Guide|My work)\] $/);
  assert.match(body, /\*\*View:\*\* .*`#\/work\?until&what`/);
  assert.match(body, /\*\*Fuzz:\*\* 0\.\d+\.\d+ · tree /);
  assert.match(body, /\*\*Data:\*\* Live · \d+ in triage/);
  assert.doesNotMatch(body, /Secret task title|15:00|sekrit|Secret card data/);
  assert.match(body, /failed to load .*\/files\/999\?…/);
  assert.match(body, /console: \[fuzz live\] call failed: Bearer …/);
  await page.evaluate(() => App.navigate('#/'));
});

test('the feedback button saves what’s wrong with the card on this machine, with its context', { skip: !HAVE_UV && 'needs uv' }, async () => {
  /* a browser of its own, past the first run, with a card nothing before it has touched */
  await api('PUT', '/onboarding', { skipped: true });
  await api('POST', '/tasks', { text: 'Compare the two venues' });
  const ctx = await browser.newContext(), page = await ctx.newPage();
  await page.goto(`${base}/?token=${tok}#/triage`);
  await page.waitForFunction(() => window.Live && Live.on() && TriageView.shown());
  const it = await page.evaluate(() => { const i = Store.item(TriageView.shown().id); return { title: i.title, cardId: i.cardId, coreId: i.coreId }; });
  await page.locator('#fbbtn').click();
  assert.match(await page.locator('.fb-dlg').textContent(), /What’s wrong with this card\?/);
  assert.ok((await page.locator('.fb-dlg .dlg-what').textContent()).includes(it.title));
  /* a failed save keeps the box and the words */
  await page.route('**/card-feedback', r => r.abort());
  await page.fill('#fb-text', 'Wrong due date');
  await page.locator('.fb-dlg [type=submit]').click();
  await page.locator('#fb-err:not([hidden])').waitFor();
  assert.equal(await page.inputValue('#fb-text'), 'Wrong due date');
  await page.unroute('**/card-feedback');
  await page.locator('#fb-text').press('Control+Enter');
  await page.locator('.fb-dlg').waitFor({ state: 'detached' });
  const rec = JSON.parse(readFileSync(join(home, 'feedback', 'u1', '0001.json'), 'utf8'));
  assert.equal(rec.text, 'Wrong due date');
  assert.deepEqual([rec.card_id, rec.task_id], [it.cardId, it.coreId]);
  assert.equal(rec.context.card.id, it.cardId);
  assert.ok(rec.page.text.includes(it.title) && rec.page.item.title === it.title);
  assert.ok(!JSON.stringify(rec).includes(tok));
  await ctx.close();
});

test('Settings → What I know about you ends with a link that opens Fuzz’s memory', { skip: !HAVE_UV && 'needs uv' }, async () => {
  await page.evaluate(() => App.navigate('#/settings/know'));
  const link = page.locator('[data-in="know"] > :last-child a[href="#/inspect"]');
  await link.waitFor({ timeout: 15000 });
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '/know.png', fullPage: true });
  await link.click();
  await page.locator('.inspector #insp-list > *').first().waitFor({ timeout: 10000 });
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '/inspect.png' });
  assert.equal(await page.locator('.inspector h1').textContent(), 'Fuzz’s memory');
  await page.locator('.inspector a[href="#/settings/know"]').click();
  await link.waitFor({ timeout: 15000 });
  await page.evaluate(() => App.navigate('#/'));
  assert.deepEqual(page.errors, []);
});
