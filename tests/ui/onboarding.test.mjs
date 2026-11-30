/* The demo's shorter sitting (no core): the tips, a pointed-at New, the Guide tour, and the slow reveal's offers.
   Run: cd tests/ui && npm install && npm test */
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PORT = 8790 + Math.floor(Math.random() * 900);
let server, browser, page;

before(async () => {
  server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { await fetch(`http://127.0.0.1:${PORT}/`); break; } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.kill(); });

async function at(step, hash) {
  page = await browser.newPage({ acceptDownloads: true });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.errors = errors;
  await page.addInitScript(s => {
    if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('fuzz.onboarding.v1', JSON.stringify({ step: s, done: false, needed: true, tips: [], setup: {} })); }
  }, step);
  await page.goto(`http://127.0.0.1:${PORT}/${hash}`);
}
afterEach(async () => { assert.deepEqual(page.errors, []); await page.close(); });

test('how it works no longer asks for a daily slot', async () => {
  await at('how', '#/welcome');
  await page.locator('.onb-how').waitFor();
  assert.equal(await page.locator('#onb-caltime').count(), 0);
  assert.doesNotMatch(await page.locator('.onb-tips').textContent(), /once or twice a day/);
});

test('the three tips are one line each with no fold, and say nothing a lot of people find', async () => {
  await at('how', '#/welcome');
  await page.locator('.onb-how').waitFor();
  assert.equal(await page.locator('.onb-tip').count(), 3);
  assert.equal(await page.locator('.onb-tips details').count(), 0);
  const text = await page.locator('.onb-how').textContent();
  assert.match(text, /One queue, not a pile/);
  assert.match(text, /Missing a session loses nothing/);
  assert.doesNotMatch(text, /a lot of people|studies|proven/i);
});

test('the intro promises Undo only for what happens inside Fuzz', async () => {
  await at('intro', '#/welcome');
  await page.locator('.onb-promise').waitFor();
  assert.match(await page.locator('.onb-promise').textContent(), /Nothing goes out without your yes\. What you do in Fuzz, you can undo\./);
});

test('New is pointed at with why it helps, and the pointer clears when you use it', async () => {
  await at('dump', '#/welcome');
  await page.locator('.onb-ask').waitFor();
  const ptr = page.locator('#onb-pointer');
  await ptr.waitFor();
  assert.match(await ptr.textContent(), /Anything on your mind/);
  assert.match(await ptr.textContent(), /out of your head/);
  assert.equal(await page.locator('.onb-spot').count(), 1);
  assert.equal(await page.locator('.onb-pointer').count(), 1, 'one at a time');
  await page.evaluate(() => document.querySelector('.nav-cta, #fab').click());
  await page.waitForFunction(() => !document.getElementById('onb-pointer'));
  assert.equal(await page.locator('.onb-spot').count(), 0);
});

test('the demo sitting, end to end: type one task, the wait points at Triage, the card, then the Guide tour', async () => {
  await at('dump', '#/welcome');
  await page.locator('.onb-ask').waitFor();
  await page.keyboard.press('n');
  await page.locator('#cap-text').fill('Draft the agenda for the roadmap sync');
  assert.equal(await page.locator('#cap-dump').count(), 0, 'Dump mode needs a core: the demo has no toggle');
  await page.locator('#cap-go').click();
  await page.locator('.onb-wait').waitFor();   /* the demo's task is in Triage at once */
  assert.match(await page.locator('.onb-wait h1').textContent(), /in Triage/);
  assert.equal(await page.locator('#onb-show').count(), 0, 'no button that skips the Guide: Triage is on the Guide');
  /* the way there is the Guide: the Fuzz link, then Start with Triage picked */
  await page.locator('#onb-pointer').filter({ hasText: 'The Guide is home' }).waitFor();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('fuzz.onboarding.v1')).step), 'wait');
  await page.locator('.brand').click();
  assert.equal(await page.locator('.g-row[data-pick="triage"]').getAttribute('aria-checked'), 'true', 'the Guide has Triage picked');
  await page.locator('#onb-pointer').filter({ hasText: 'Start opens Triage' }).waitFor();
  await page.locator('#dw-go').click();
  await page.locator('.onb-guide').waitFor();
  assert.equal(await page.locator('.card [data-act="schedule"], .card [data-act="book"]').count(), 0, 'Later and Book time are not shown yet');
  /* the first card is walked part by part: the question first, and Skip ends only that walk */
  await page.locator('#onb-tour h2').filter({ hasText: 'The question' }).waitFor();
  await page.locator('#onb-tour [data-tour="skip"]').click();
  await page.locator('#onb-tour').waitFor({ state: 'detached' });
  await page.locator('.card .ca-lead-btn[data-act="assign"]').click();
  await page.locator('#onb-tour h2').filter({ hasText: 'Something else' }).waitFor();   /* deciding the card goes on to the Guide's tour */
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('fuzz.onboarding.v1')).step), 'tour');
});

test('the slow reveal offers Work in Claude on a handed-back card, once, and one idea a day', async () => {
  page = await browser.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  await page.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('fuzz.onboarding.v1', JSON.stringify({ step: 'done', done: true, needed: false, tips: [], setup: {} })); } });
  await page.goto(`http://127.0.0.1:${PORT}/#/triage`);
  await page.locator('#card [data-act]').first().waitFor();
  await page.evaluate(() => { Store.pick('agenda'); App.navigate('#/guide'); App.navigate('#/triage'); });
  const ptr = page.locator('#onb-pointer');
  await ptr.waitFor();
  assert.match(await ptr.textContent(), /Do it together/);
  await page.evaluate(() => document.querySelector('.onb-spot').click());
  await page.waitForFunction(() => !document.getElementById('onb-pointer'));
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('fuzz.onboarding.v1')).reveal.said), ['offer_claude']);
});

test('graduation: using Book time on your own means Fuzz never offers it, and the one-idea-a-day gate holds back later tips', async () => {
  page = await browser.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  /* an idea was already said today, so no pointer will be on the button when it is used */
  await page.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('fuzz.onboarding.v1', JSON.stringify({ step: 'done', done: true, needed: false, tips: [], setup: {}, reveal: { said: [], used: [], day: new Date().toDateString(), hours: [] } })); } });
  await page.goto(`http://127.0.0.1:${PORT}/#/triage`);
  await page.locator('#card [data-act]').first().waitFor();
  await page.evaluate(() => { Store.queue()[0].forceBig = true; App.navigate('#/guide'); App.navigate('#/triage'); });
  await page.locator('.card [data-act="book"]').waitFor();
  await page.locator('.card [data-act="book"]').click();
  assert.ok((await page.evaluate(() => JSON.parse(localStorage.getItem('fuzz.onboarding.v1')).reveal.used)).includes('book'), 'you found it yourself');
  /* so it is never offered, even on another day */
  await page.evaluate(() => { Reveal._day(null); App.navigate('#/guide'); App.navigate('#/triage'); });
  await page.waitForTimeout(1500);
  assert.equal(await page.locator('#onb-pointer').count(), 0);
  /* the gate: with an idea already said today, a later tip waits */
  await page.evaluate(() => Reveal._day(new Date().toDateString()));
  assert.equal(await page.evaluate(() => Onboard.tip('park')), null);
  await page.evaluate(() => Reveal._day(null));
  assert.match(await page.evaluate(() => Onboard.tip('park')), /Press T/);
});

test('the slow reveal points at the park control after a few cards, and says why', async () => {
  page = await browser.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  await page.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('fuzz.onboarding.v1', JSON.stringify({ step: 'done', done: true, needed: false, tips: [], setup: {} })); } });
  await page.goto(`http://127.0.0.1:${PORT}/#/triage`);
  await page.locator('#card [data-act]').first().waitFor();
  await page.evaluate(() => Onboard._cleared(3));
  const ptr = page.locator('#onb-pointer');
  await ptr.waitFor();
  assert.match(await ptr.textContent(), /Something pulled you away/);
  assert.match(await ptr.textContent(), /you keep your place/);
  assert.equal(await page.locator('#parkbtn.onb-spot').count(), 1);
});

test('Settings has "What else can Fuzz do?" as a plain reference, with no badges or counts', async () => {
  await at('dump', '#/settings');
  await page.evaluate(() => localStorage.setItem('fuzz.onboarding.v1', JSON.stringify({ step: 'done', done: true, needed: false, tips: [], setup: {} })));
  await page.goto(`http://127.0.0.1:${PORT}/#/settings`);
  const sec = page.locator('#sec-practices');
  await sec.waitFor();
  assert.equal(await sec.locator('li').count(), 17);
  assert.doesNotMatch(await sec.textContent(), /\d+ of \d+|streak|badge|progress/i);
});

test('the slow reveal offers Book time once, on a big card, and says why', async () => {
  page = await browser.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  await page.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('fuzz.onboarding.v1', JSON.stringify({ step: 'done', done: true, needed: false, tips: [], setup: {} })); } });
  await page.goto(`http://127.0.0.1:${PORT}/#/triage`);
  await page.locator('#card [data-act]').first().waitFor();
  await page.evaluate(() => { Store.queue()[0].forceBig = true; App.navigate('#/guide'); App.navigate('#/triage'); });
  const ptr = page.locator('#onb-pointer');
  await ptr.waitFor();
  assert.match(await ptr.textContent(), /Give it a moment/);
  assert.match(await ptr.textContent(), /stops sitting in a pile/);
  assert.equal(await page.locator('.onb-spot[data-act="book"]').count(), 1);
  await page.evaluate(() => document.querySelector('.onb-spot').click());
  await page.waitForFunction(() => !document.getElementById('onb-pointer'));
  const rec = await page.evaluate(() => JSON.parse(localStorage.getItem('fuzz.onboarding.v1')).reveal);
  assert.deepEqual(rec.said, ['offer_book']);
  assert.equal(rec.day, new Date().toDateString(), 'one idea a day');
  /* and the log says it was taken, on which card, for calibrating the rule */
  assert.deepEqual(rec.log.map(e => [e.offer, e.what, !!e.card]), [['offer_book', 'took', true]]);
  /* where that card went next is logged too, however it left (a key, a click, Lineup) */
  await page.evaluate(card => Store.done(card), rec.log[0].card);
  await page.waitForFunction(() => (JSON.parse(localStorage.getItem('fuzz.onboarding.v1')).reveal.log || []).length > 1);
  const then = await page.evaluate(() => JSON.parse(localStorage.getItem('fuzz.onboarding.v1')).reveal.log[1]);
  assert.deepEqual([then.offer, then.what, then.card], ['offer_book', 'then:done', rec.log[0].card]);
});

test('the tour points at Something else, New task and the menu (Triage was taught on the way), with no count, then the onboarding is over', async () => {
  await at('tour', '#/guide');
  const tip = page.locator('#onb-tour');
  const seen = [];
  for (let i = 0; i < 3; i++) {
    await tip.locator('h2').waitFor();
    assert.doesNotMatch(await tip.textContent(), /\d+ of \d+/);
    await page.locator('.onb-spot').waitFor();   /* the spotlight follows the Guide's rows, which redraw: it lands within a beat */
    seen.push([(await tip.locator('h2').textContent()).trim(), await page.evaluate(() => { const e = document.querySelector('.onb-spot'); return e && (e.dataset.pick || e.id || e.textContent.trim()); })]);
    await tip.locator('[data-tour="next"]').click();
  }
  assert.deepEqual(seen, [['Something else', 'else'], ['New task', 'g-new'], ['Everything else', 'menubtn']]);
  await page.waitForFunction(() => !document.querySelector('#onb-tour') && !Onboard.active());
  assert.equal(await page.locator('.onb-spot').count(), 0);
});

test('Skip the tour ends it, and leaving the Guide hides the bubble until you come back', async () => {
  await at('tour', '#/guide');
  await page.locator('#onb-tour h2').waitFor();
  await page.evaluate(() => App.navigate('#/tasks'));
  await page.waitForFunction(() => !document.querySelector('#onb-tour'));
  await page.evaluate(() => App.navigate('#/guide'));
  await page.locator('#onb-tour h2').waitFor();
  await page.locator('[data-tour="skip"]').click();
  await page.waitForFunction(() => !document.querySelector('#onb-tour') && !Onboard.active());
});

test('a redraw of what is pointed at never flashes the pointer: the bubble stays, the ring moves, and the settle does not replay', async () => {
  await at('dump', '#/welcome');
  await page.locator('.nav-cta').click();
  await page.locator('#cap-text').fill('Plan the offsite agenda');
  await page.locator('#onb-pointer').filter({ hasText: 'Hand it over' }).waitFor();
  assert.equal(await page.locator('#cap-go.onb-spot.onb-new').count(), 1, 'the settle plays the first time');
  await page.evaluate(() => { document.querySelector('#onb-pointer').dataset.same = '1'; });
  /* the page redraws the button twice, as a live update does */
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => { const b = document.querySelector('#cap-go'); const c = b.cloneNode(true); c.classList.remove('onb-spot', 'onb-new'); b.replaceWith(c); });
    await page.waitForTimeout(900);
  }
  assert.equal(await page.locator('#onb-pointer[data-same="1"]').count(), 1, 'the same bubble, not a new one');
  assert.equal(await page.locator('#cap-go.onb-spot').count(), 1, 'the ring is on the new button');
  assert.equal(await page.locator('#cap-go.onb-new').count(), 0, 'and it does not settle again');
  /* a target gone for a moment (a redraw in progress) does not take the bubble away */
  await page.evaluate(() => { window.__b = document.querySelector('#cap-go'); window.__b.replaceWith(Object.assign(document.createElement('span'), { id: 'gone' })); });
  await page.waitForTimeout(900);
  assert.equal(await page.locator('#onb-pointer[data-same="1"]').count(), 1, 'the bubble waits a moment');
  await page.evaluate(() => { document.querySelector('#gone').replaceWith(window.__b); });
  await page.waitForTimeout(900);
  assert.equal(await page.locator('#onb-pointer[data-same="1"]').count(), 1, 'and is still the same one when the target is back');
});
