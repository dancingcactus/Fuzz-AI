/* A draft waiting for your OK (docs/card-actions.md, rule 13): correcting it yourself and telling Fuzz what to change
   are different things, and nothing you typed is ever dropped.
   Run: cd tests/ui && npm install && npm test */
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PORT = 9890 + Math.floor(Math.random() * 100);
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
  await show('retro');
});
afterEach(async () => { assert.deepEqual(page.errors, []); await page.close(); });

async function show(id) {
  await page.evaluate((id) => { if (!Store.inQueue(id)) Store.queueUp(Store.item(id), 'front'); Store.pick(id); App.refresh(); }, id);
  await page.waitForFunction((id) => Store.shown() === id && document.querySelector('#card .card-actions'), id);
}
const lead = () => page.locator('#card .ca-lead-btn').textContent();
const item = () => page.evaluate(() => { const i = Store.item('retro'); return { state: i.state, draft: i.draft, note: i.revisedNote || '', notes: i.notes || '', log: i.log.map(l => l.text).join('\n') }; });
const stateIs = (s) => page.waitForFunction((s) => s.includes(Store.item('retro').state), s);

test('left alone, or corrected by you, it goes out with your words', async () => {
  assert.match(await lead(), /Approve and send/);
  await page.locator('#draft').fill('My own words.');
  assert.match(await lead(), /Approve and send/, 'correcting it needs no second approval');
  await page.locator('#card .ca-lead-btn').click();
  await stateIs(['sending', 'done']);
  assert.equal((await item()).draft, 'My own words.');
});

test('a change typed for Fuzz turns the lead into Send back to Fuzz, and clearing it turns it back', async () => {
  await page.keyboard.press('e');
  await page.keyboard.type('Make it shorter');
  assert.match(await lead(), /Send back to Fuzz/);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'revise-text', 'you can keep typing');
  await page.locator('#revise-text').fill('');
  assert.match(await lead(), /Approve and send/);
});

test('with a change typed, the lead sends nothing: the draft goes back with your change and your corrections', async () => {
  await page.locator('#draft').fill('My own words.');
  await page.locator('#card .addnote').click();
  await page.keyboard.type('Make it shorter');
  await page.locator('#card .ca-lead-btn').click();
  await stateIs(['working', 'queued']);
  const it = await item();
  assert.equal(it.note, 'Make it shorter');
  assert.equal(it.draft, 'My own words.');
  assert.doesNotMatch(it.log, /You approved/);
});

test('Undo after sending it back: the draft is back with your change still typed', async () => {
  await page.keyboard.press('e');
  await page.keyboard.type('Make it shorter');
  await page.locator('#card .ca-lead-btn').click();
  await stateIs(['working', 'queued']);
  await page.evaluate(() => Say.lastUndo().run());
  await stateIs(['review']);
  await show('retro');
  assert.equal(await page.locator('#revise-text').inputValue(), 'Make it shorter');
  assert.match(await lead(), /Send back to Fuzz/);
});

test('Not now keeps the change: it is still typed when the draft comes back', async () => {
  await page.keyboard.press('e');
  await page.keyboard.type('Make it shorter');
  await page.keyboard.press('Escape');
  await page.keyboard.press('s');
  await page.locator('[data-when="0"]').click();
  await stateIs(['scheduled']);
  assert.match((await item()).notes, /Make it shorter/);
  await page.evaluate(() => { Store.item('retro').state = 'review'; });
  await show('retro');
  assert.equal(await page.locator('#revise-text').inputValue(), 'Make it shorter');
  assert.match(await lead(), /Send back to Fuzz/);
});

test('Done takes the note along', async () => {
  await page.keyboard.press('e');
  await page.keyboard.type('I rang them instead');
  await page.keyboard.press('Escape');
  await page.keyboard.press('d');
  await stateIs(['done']);
  assert.match((await item()).notes, /I rang them instead/);
});

test('the task’s page follows the same rule', async () => {
  await page.evaluate(() => { Store.leave('retro'); location.hash = '#/tasks'; });
  await page.locator('[data-open="retro"]').first().click();
  const first = page.locator('dialog[open] .dlg-actions .primary').first();
  assert.match(await first.textContent(), /Approve and send/);
  await page.locator('dialog[open] [data-revise]').click();
  await page.locator('#dlg-revise-text').fill('Make it shorter');
  assert.match(await first.textContent(), /Send back to Fuzz/);
  await first.click();
  await stateIs(['working', 'queued']);
  assert.equal((await item()).note, 'Make it shorter');
});

test('a question: Not sure yet takes your note along, and can be undone', async () => {
  await show('dana');
  await page.keyboard.press('e');
  await page.keyboard.type('they met at the offsite');
  await page.keyboard.press('Escape');
  await page.keyboard.press('s');
  await page.waitForFunction(() => /they met at the offsite/.test(Store.item('dana').notes || ''));
  await page.evaluate(() => Say.lastUndo().run());
  await show('dana');
  assert.equal(await page.locator('#note').inputValue(), 'they met at the offsite');
});
