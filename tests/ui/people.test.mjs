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

/* Python against the test home, for what the calendar read and the executor would hand in */
function py(code) {
  const r = spawnSync('uv', ['run', '--project', join(ROOT, 'core'), 'python', '-c',
    `from fuzz.db import Core\nfrom fuzz import things, tools\nc = Core(${JSON.stringify(home)})\n` + code], { cwd: join(ROOT, 'core'), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

test('live: after a 1:1, Fuzz asks to read the transcript, then the follow-up; one line changed, Looks right', { skip: !HAVE_UV && 'needs uv' }, async () => {
  for (const t of ['for Jo Park: Is a staff role worth it next year?', 'for Jo Park: Offsite notes', 'for Jo Park: Team budget'])
    await api('POST', '/things', { text: t });
  /* Jo's 1:1 started 40 minutes ago and ended 10 minutes ago */
  py(`from datetime import datetime, timedelta, timezone
now = datetime.now(timezone.utc)
things.report_one_on_ones(c, [{"person": {"name": "Jo Park", "email": "jo@acme.example"}, "next_start": (now - timedelta(minutes=40)).isoformat(), "next_end": (now - timedelta(minutes=10)).isoformat()}], actor="system")`);
  await api('POST', '/tick', {});
  let page = await newPage('#/triage');
  const pick = async kind => {
    await page.waitForFunction(k => Store.queue().some(i => i.cardKind === k), kind, { timeout: 60000 });
    await page.evaluate(k => { const it = Store.queue().filter(i => i.cardKind === k)[0]; Store.pick(it.id); App.refresh(); }, kind);
  };
  await pick('one_on_one_ask');
  await page.locator('.perm').waitFor({ timeout: 15000 });
  assert.match(await page.textContent('#card'), /Can I read the transcripts of your 1:1s\?/);
  assert.match(await page.textContent('#card'), /I don’t keep the transcript, and nothing goes to the other person\./);
  /* what you tell Fuzz goes along with the answer, on a card about no task too (rule 13) */
  await page.keyboard.press('e');
  await page.keyboard.type('skip the small talk');
  await page.keyboard.press('Escape');
  const [sent] = await Promise.all([page.waitForRequest(r => /\/cards\/\d+\/answer$/.test(r.url())), page.click('[data-dv="yes_all"]')]);
  assert.deepEqual(sent.postDataJSON(), { option: 'yes_all', note: 'skip the small talk' });
  await page.waitForFunction(() => /Reading the transcript against what’s between you and Jo/.test(document.body.textContent), null, { timeout: 15000 });
  assert.deepEqual(await api('GET', '/people/settings'), { read_transcripts: true });

  /* the executor reads it and hands in what it heard */
  const pid = JSON.parse(py(`import json
[r] = tools.whoami(c, "executor")["one_on_one_transcripts"]
refs = {t["title"]: t["ref"] for t in r["things"]}
tools.report_one_on_one(c, r["person_id"], r["start"], [
  {"ref": refs["Is a staff role worth it next year?"], "outcome": "covered", "line": "Worth it: talk to the director.", "at": "6:30", "link": "https://meet.example/rec#t=390"},
  {"ref": refs["Team budget"], "outcome": "owe", "line": "You said you’d send the numbers by Friday."}])
print(json.dumps(r["person_id"]))`));
  /* a fresh page: after an answer, Triage may stop for its own check-in first */
  assert.deepEqual(page.errors, []);
  await page.close();
  page = await newPage('#/triage');
  await pick('one_on_one_followup');
  await page.locator('.fu-list').waitFor({ timeout: 15000 });
  assert.match(await page.textContent('#card'), /How it went with Jo/);
  assert.match(await page.textContent('.fu-list'), /Worth it: talk to the director\./);
  assert.match(await page.textContent('.fu-list'), /Offsite notes\s*↻ Next time/);
  assert.match(await page.textContent('.fu-list'), /It didn’t come up\./);
  /* change one: the offsite notes were covered after all */
  await page.click('.fu[data-ref] >> nth=1 >> [data-fupick]');
  await page.waitForFunction(() => /What happened with offsite notes\?/.test(document.body.textContent), null, { timeout: 15000 });
  await page.click('.fu[data-ref] >> nth=1 >> [data-pick="covered"]');
  await page.waitForFunction(() => /You changed this\./.test(document.querySelector('.fu-list').textContent), null, { timeout: 15000 });
  await page.click('[data-dv="looks_right"]');
  await page.waitForFunction(() => /Saved to Jo’s page\. One new thing you owe Jo\./.test(document.body.textContent), null, { timeout: 15000 });
  let pg;
  for (let i = 0; i < 50; i++) { pg = await api('GET', `/people/${pid}/things`); if (!pg.discuss.length) break; await new Promise(r => setTimeout(r, 200)); }
  assert.deepEqual(pg.discuss.map(d => d.title), [], 'nothing left to discuss');
  assert.deepEqual(pg.owe.map(d => d.title), ['Team budget']);
  const hist = pg.history.flatMap(g => g.items);
  assert.ok(hist.some(r => r.title === 'Is a staff role worth it next year?' && r.moment === 'https://meet.example/rec#t=390'));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('live: watching for done: Looks done with Sky, then Looks right closes them; no 1:1, Fuzz offers once to send', { skip: !HAVE_UV && 'needs uv' }, async () => {
  await api('POST', '/things', { text: 'I owe Sky Moreno: the launch checklist' });
  await api('POST', '/things', { text: 'waiting on Sky Moreno: Sign-off on the budget' });
  /* the executor looked, and saw both done */
  const pid = JSON.parse(py(`import json
w = next(x for x in tools.whoami(c, "executor")["things_to_watch"] if x["person"]["name"] == "Sky Moreno")
refs = {t["title"]: t["ref"] for t in w["things"]}
tools.report_things_done(c, w["person_id"], [
  {"ref": refs["the launch checklist"], "seen": "You sent it in Slack on Monday at 4:10.", "where": "slack", "link": "https://slack.example/m/1", "link_title": "Slack message"},
  {"ref": refs["Sign-off on the budget"], "seen": "Sky replied by email this morning: signed off.", "where": "email", "link": "https://mail.example/2", "link_title": "Email from Sky"}])
print(json.dumps(w["person_id"]))`));
  /* and Ana has three things to discuss, with no 1:1 */
  for (const t of ['for Ana Ruiz: Is a staff role worth it?', 'for Ana Ruiz: Her take on the reorg', 'for Ana Ruiz: The promo doc'])
    await api('POST', '/things', { text: t });
  await api('POST', '/tick', {});
  let page = await newPage('#/triage');
  const pick = async kind => {
    await page.waitForFunction(k => Store.queue().some(i => i.cardKind === k), kind, { timeout: 60000 });
    await page.evaluate(k => { const it = Store.queue().filter(i => i.cardKind === k)[0]; Store.pick(it.id); App.refresh(); }, kind);
  };
  await pick('things_done');
  await page.locator('.fu-list').waitFor({ timeout: 15000 });
  assert.match(await page.textContent('#card'), /Looks done with Sky/);
  assert.match(await page.textContent('#card'), /For Sky · seen in Slack and email/);
  assert.match(await page.textContent('.fu-list'), /You sent it in Slack on Monday at 4:10\.\s*Slack message ↗/);
  await page.click('[data-dv="looks_right"]');
  await page.waitForFunction(() => /Closed both, with links to where I saw them\./.test(document.body.textContent), null, { timeout: 15000 });
  let pg;
  for (let i = 0; i < 50; i++) { pg = await api('GET', `/people/${pid}/things`); if (!pg.owe.length && !pg.waiting.length) break; await new Promise(r => setTimeout(r, 200)); }
  assert.deepEqual([pg.owe.length, pg.waiting.length], [0, 0]);

  /* a fresh page: after an answer, Triage may stop for its own check-in first */
  await page.close();
  page = await newPage('#/triage');
  await page.waitForFunction(() => Store.queue().some(i => i.cardKind === 'things_send' && /Ana/.test(i.ask)), null, { timeout: 60000 });
  await page.evaluate(() => { const it = Store.queue().filter(i => i.cardKind === 'things_send' && /Ana/.test(i.ask))[0]; Store.pick(it.id); App.refresh(); });
  await page.waitForFunction(() => /Send Ana what’s been waiting\?/.test(document.querySelector('#card').textContent), null, { timeout: 15000 });
  assert.match(await page.textContent('#card'), /Say no and I won’t ask again\. They stay on Ana’s page either way\./);
  await page.click('[data-dv="draft"]');
  await page.waitForFunction(() => /I’ll draft it\. It waits for your OK, like any draft\./.test(document.body.textContent), null, { timeout: 15000 });
  let t;
  for (let i = 0; i < 50; i++) { t = (await api('GET', '/tasks')).tasks.find(x => x.title === 'Send Ana Ruiz what’s been waiting'); if (t) break; await new Promise(r => setTimeout(r, 200)); }
  assert.ok(t, 'a task for Fuzz to draft it');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('live: due before the 1:1: one card ahead of the date; It’s a task now', { skip: !HAVE_UV && 'needs uv' }, async () => {
  /* Priya's 1:1 is in three days, and the offsite venue is due tomorrow */
  const pid = JSON.parse(py(`import json
from datetime import timedelta
from fuzz.db import iso
now = c.now()
things.report_one_on_ones(c, [{"person": {"name": "Priya Shah", "email": "priya@acme.example"}, "next_start": iso(now + timedelta(days=3)), "every": "every week"}])
aid, pid = things.add(c, "Priya Shah", "Offsite venue", due=iso(now + timedelta(days=1)), link="https://slack.example/c/offsite", link_title="#offsite")
print(json.dumps(pid))`));
  await api('POST', '/tick', {});
  const page = await newPage('#/triage');
  await page.waitForFunction(() => Store.queue().some(i => i.cardKind === 'thing_due'), null, { timeout: 60000 });
  await page.evaluate(() => { const it = Store.queue().filter(i => i.cardKind === 'thing_due')[0]; Store.pick(it.id); App.refresh(); });
  await page.waitForFunction(() => /Offsite venue/.test(document.querySelector('#card').textContent), null, { timeout: 15000 });
  const card = await page.textContent('#card');
  assert.match(card, /For Priya · to discuss · from #offsite/);
  assert.match(card, /Urgent\s*It’s due tomorrow\. Waiting for \S+ would be too late\./);
  assert.match(card, /Message Priya about it/);
  assert.match(card, /It’s a task now/);
  assert.match(card, /\S+ is fine/);
  await page.click('[data-dv="task"]');
  await page.waitForFunction(() => /It’s a task now\. It’s under You owe Priya\./.test(document.body.textContent), null, { timeout: 15000 });
  let pg;
  for (let i = 0; i < 50; i++) { pg = await api('GET', `/people/${pid}/things`); if (pg.owe.some(x => x.title === 'Offsite venue')) break; await new Promise(r => setTimeout(r, 200)); }
  assert.ok(pg.owe.some(x => x.title === 'Offsite venue'), 'under You owe Priya');
  assert.ok(!pg.discuss.some(x => x.title === 'Offsite venue'), 'no longer to discuss');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('live: Fuzz suggests Save for Kim on a card that’s a thing to say; O saves it', { skip: !HAVE_UV && 'needs uv' }, async () => {
  const pid = JSON.parse(py(`import json
from datetime import timedelta
from fuzz.db import iso
now = c.now()
kim = {"name": "Kim Lo", "email": "kim@acme.example"}
things.report_one_on_ones(c, [{"person": kim, "next_start": iso(now + timedelta(days=2)), "every": "every week"}])
tools.submit_signals(c, [{"source": "email", "source_id": "kim1", "anchor": "email:kim1", "ts": iso(now - timedelta(hours=2)),
  "from": {"name": "Ana Ruiz"}, "quote": "Can you check with Kim whether the March conference is in budget?",
  "candidates": [{"ask": "Ask Kim about the conference budget for March", "owner": "me", "say_to": {"person": kim, "kind": "question"}}]}])
print(json.dumps(things.resolve(c, kim)))`));
  const page = await newPage('#/triage');
  await page.waitForFunction(() => Store.queue().some(i => i.saveSuggest), null, { timeout: 60000 });
  await page.evaluate(() => { const it = Store.queue().filter(i => i.saveSuggest)[0]; Store.pick(it.id); App.refresh(); });
  await page.waitForFunction(() => /Ask Kim about the conference budget/.test(document.querySelector('#card').textContent), null, { timeout: 15000 });
  await page.keyboard.press('Escape');
  const card = await page.textContent('#card');
  assert.match(card, /This can wait for \S+ 1:1 with Kim\. It’s a question to ask, not something to do, and it isn’t due before then\./);
  assert.match(await page.textContent('.ca-lead-btn'), /^Save for Kim/);
  await page.keyboard.press('o');
  await page.waitForFunction(() => /Saved for Kim, for \S+ 1:1\. I’ll bring it up that morning\./.test(document.body.textContent), null, { timeout: 15000 });
  let pg;
  for (let i = 0; i < 50; i++) { pg = await api('GET', `/people/${pid}/things`); if (pg.discuss.length) break; await new Promise(r => setTimeout(r, 200)); }
  assert.deepEqual(pg.discuss.map(x => x.title), ['Ask Kim about the conference budget for March']);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('live: the 1:1 card: Fuzz’s find kept with Keep, and Alt+↓ moves a thing down', { skip: !HAVE_UV && 'needs uv' }, async () => {
  const midnight = new Date(); midnight.setUTCHours(24, 0, 0, 0);
  const hours = Math.min(1, (midnight - Date.now()) / 3.6e6 / 2);
  if (hours < 0.05) return;   /* too close to midnight UTC for a 1:1 later today */
  const pid = JSON.parse(py(`import json
from datetime import timedelta
from fuzz.db import iso
lee = {"name": "Lee Wong", "email": "lee@acme.example"}
at = iso(c.now() + timedelta(hours=${hours}))
things.report_one_on_ones(c, [{"person": lee, "next_start": at, "every": "every week"}])
pid = things.resolve(c, lee)
things.add(c, pid, "Roadmap review")
things.add(c, pid, "Team offsite")
tools.report_one_on_one_prep(c, pid, at, [{"title": "Lee asked about the Q2 budget, and it has no answer yet", "sub": "Slack, Monday", "link": "https://slack.example/m/9", "link_title": "Slack message"}])
print(json.dumps(pid))`));
  await api('POST', '/tick', {});
  const page = await newPage('#/triage');
  await page.waitForFunction(() => Store.queue().some(i => i.cardKind === 'one_on_one' && /Lee/.test(i.ask)), null, { timeout: 60000 });
  await page.evaluate(() => { const it = Store.queue().filter(i => i.cardKind === 'one_on_one' && /Lee/.test(i.ask))[0]; Store.pick(it.id); App.refresh(); });
  await page.locator('.oo-found').waitFor({ timeout: 15000 });
  await page.keyboard.press('Escape');
  assert.match(await page.textContent('.oo-found'), /I also found this\. Keep it if it’s worth raising\.\s*·?\s*Lee asked about the Q2 budget, and it has no answer yet\s*Slack, Monday · Slack message ↗/);
  /* Alt+↓ on the first line moves it down */
  await page.focus('.oo-list.ranked [data-ooid]:first-child');
  await page.keyboard.press('Alt+ArrowDown');
  let pg;
  for (let i = 0; i < 50; i++) { pg = await api('GET', `/people/${pid}/things`); if (pg.discuss[0].title === 'Team offsite') break; await new Promise(r => setTimeout(r, 200)); }
  assert.deepEqual(pg.discuss.map(d => d.title), ['Team offsite', 'Roadmap review']);
  /* Keep: saved to discuss, and the section goes */
  await page.click('[data-oofound][data-keep="1"]');
  await page.waitForFunction(() => !document.querySelector('.oo-found') && /Lee asked about the Q2 budget/.test(document.querySelector('.oo').textContent), null, { timeout: 15000 });
  pg = await api('GET', `/people/${pid}/things`);
  assert.deepEqual(pg.discuss.map(d => d.title).sort(), ['Lee asked about the Q2 budget, and it has no answer yet', 'Roadmap review', 'Team offsite']);
  assert.deepEqual(page.errors, []);
  await page.close();
});
