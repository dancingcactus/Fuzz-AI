/* Captures the first sitting as a storyboard: one screenshot per frame, plus what's on screen (Fuzz's words, the pointer,
   the buttons, the step the core says you're at). Walks the same path as first-sitting.test.mjs, on a throwaway core
   with invented data and a `claude` that does nothing. Not a test: run it by hand.
   Run: cd tests/ui && OUT=/some/dir node storyboard-capture.mjs   →  OUT/frames.json and OUT/NN-name.jpg */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { chromium } from 'playwright-core';
import { acquireCore, releaseCore } from './core-lock.mjs';
import { stubApps, SPLIT_ROLE } from './stub-apps.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const OUT = process.env.OUT || join(tmpdir(), 'fuzz-storyboard');
mkdirSync(OUT, { recursive: true });
const frames = [];
let browser, n = 0;

const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); s.on('error', rej); });

async function startCore(extra = {}) {
  await acquireCore();
  const home = mkdtempSync(join(tmpdir(), 'fuzz-story-'));
  const bin = join(home, 'bin'); mkdirSync(bin);
  stubApps(bin, ROOT);
  writeFileSync(join(home, 'config.json'), JSON.stringify(Object.assign({ me: { names: ['Sam'], emails: ['sam@acme.example'], slack_ids: [], folders: {} }, embedder: 'hash', tz: 'UTC', roles: SPLIT_ROLE }, extra)));
  const port = await freePort();
  const proc = spawn('uv', ['run', '--project', join(ROOT, 'core'), 'python', '-m', 'fuzz', '--home', home, 'serve', '--port', String(port)],
    { cwd: join(ROOT, 'core'), stdio: 'ignore', env: Object.assign({}, process.env, { PATH: bin + ':' + process.env.PATH }) });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 900; i++) { try { if ((await fetch(base + '/health')).ok) break; } catch { await new Promise(r => setTimeout(r, 200)); } }
  const tok = Object.keys(JSON.parse(readFileSync(join(home, 'tokens.json'), 'utf8')))[0];
  return {
    home, base, tok,
    api: (m, p, b) => fetch(base + p, { method: m, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then(r => r.json()),
    gather() {
      const code = 'import sys\nfrom fuzz.db import Core\nfrom fuzz import tools\nc = Core(sys.argv[1], 1)\nwhile True:\n r = tools.claim_next_task(c)\n if not r["task"]: break\n t = r["task"]["id"]\n tools.update_brief(c, t, context_md="Found the thread.", effort_mins=10, steps=2)\n tools.finish_gathering(c, t)\nc.close()\n';
      const r = spawnSync('uv', ['run', '--project', join(ROOT, 'core'), 'python', '-c', code, home], { cwd: join(ROOT, 'core'), encoding: 'utf8' });
      if (r.status) throw new Error('gather: ' + r.stderr);
    },
    done() { proc.kill(); rmSync(home, { recursive: true, force: true }); releaseCore(); }
  };
}

async function open(c, hash) {
  browser = browser || await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, acceptDownloads: true, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(60000);
  await page.goto(`${c.base}/?token=${c.tok}${hash}`);
  await page.waitForFunction(() => window.Live && Live.on() && window.Onboard, null, { timeout: 120000 });
  return page;
}
const step = c => c.api('GET', '/onboarding').then(v => v.step);
const waitStep = async (c, s) => { for (let i = 0; i < 400; i++) { if ((await step(c)) === s) return; await new Promise(r => setTimeout(r, 150)); } throw new Error('never reached ' + s + ', at ' + await step(c)); };

/* One frame: a screenshot and what the screen says */
async function snap(c, page, flow, name, did) {
  await page.waitForTimeout(700);   /* let the pointer settle */
  const file = `${String(++n).padStart(2, '0')}-${name}.jpg`;
  await page.screenshot({ path: join(OUT, file), type: 'jpeg', quality: 72 });
  const seen = await page.evaluate(() => {
    const vis = e => e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const txt = s => { const e = document.querySelector(s); return vis(e) ? e.innerText.trim().replace(/\s+\n/g, '\n') : null; };
    const spot = document.querySelector('.onb-spot');
    return {
      hash: location.hash,
      pointer: txt('#onb-pointer'),
      pointsAt: spot ? (spot.innerText || spot.getAttribute('aria-label') || spot.id || spot.className).trim().slice(0, 60) : null,
      bubble: txt('#bubble'),
      walk: txt('#onb-tour'),
      copy: (() => { const e = [...document.querySelectorAll('#setupcard, #card, .onb, main')].find(vis); return e ? e.innerText.trim().replace(/\n{2,}/g, '\n').slice(0, 900) : null; })(),
      headings: [...document.querySelectorAll('main h1, main h2, .onb h1, .onb h2, #setupcard h2, #card h2, .card h2')].filter(vis).map(e => e.innerText.trim()).filter((t, i, a) => t && a.indexOf(t) === i).slice(0, 6),
      buttons: [...document.querySelectorAll('main button, .onb button, #card button, #setupcard button, .card button, #onb-tour button')].filter(vis).map(e => e.innerText.trim().replace(/\s+/g, ' ')).filter((t, i, a) => t && a.indexOf(t) === i).slice(0, 14),
    };
  });
  frames.push({ file, flow, name, did, step: await step(c), ...seen });
  console.log(file, '·', frames.at(-1).step, '·', seen.pointer || seen.headings[0] || '');
}

/* Walks a part-by-part walk (#onb-tour), one frame per part */
async function walk(c, page, flow, name) {
  for (let i = 1; ; i++) {
    await page.locator('#onb-tour h2').waitFor();
    const next = page.locator('#onb-tour [data-tour="next"]');
    const last = /Got it/.test(await next.textContent());
    await snap(c, page, flow, `${name}-${i}`, i === 1 ? 'The walk starts' : 'Next');
    await next.click();
    if (last) break;
    await page.waitForTimeout(250);
  }
}

const CAL = { engine: { client: 'claude-code', model: null }, send: { tools: { 'claude-code': ['mcp__gcal__create_event'] } } };

async function main() {
  /* ---------------- the main path, with a calendar tool */
  let c = await startCore(CAL);
  try {
    const F = 'main';
    let page = await open(c, '#/welcome');
    await page.waitForTimeout(1200);
    await snap(c, page, F, 'intro', 'Opens Fuzz for the first time');
    await c.api('PUT', '/onboarding', { ack: 'intro' });
    await page.reload(); await page.waitForTimeout(1200);
    await snap(c, page, F, 'form', 'Past the intro');
    await c.api('PUT', '/onboarding', { app: 'claude-code', name: 'Sam' });
    await page.goto(`${c.base}/#/welcome`); await page.reload();
    await page.locator('.onb-ask').waitFor();
    await page.locator('.onb-pointer').waitFor();
    await snap(c, page, F, 'ask', 'Filled in the form (name Sam, app Claude Code)');
    await page.keyboard.press('n');
    await page.locator('#cap-text').waitFor();
    await snap(c, page, F, 'ask-new', 'Opened New');
    await page.locator('#cap-go').click();
    await waitStep(c, 'hours');
    await page.waitForFunction(() => location.hash.indexOf('#/guide') === 0);
    await page.locator('.onb-pointer').waitFor();
    await snap(c, page, F, 'hours-guide', 'Handed over the ask');
    if (await page.locator('.g-row[data-pick="triage"]').getAttribute('aria-checked') !== 'true') await page.locator('.g-row[data-pick="triage"]').click();
    await page.locator('#dw-go').click();
    await page.locator('#setupcard [data-hq]').first().waitFor();
    await walk(c, page, F, 'hours-walk');
    await page.locator('#onb-tour').waitFor({ state: 'detached' });
    await snap(c, page, F, 'hours-card', 'Finished the walk');
    await page.locator('#setupcard [data-hq]').first().click();
    await waitStep(c, 'triage_time');
    await page.locator('.onb-guide[data-ob="tt"]').waitFor();
    await snap(c, page, F, 'triage-time', 'Picked usual hours, weekdays');
    await page.locator('.card [data-quick="0"]').click();
    await waitStep(c, 'booked');
    await page.locator('.onb h1').waitFor(); await page.locator('.onb-pointer').waitFor();
    await snap(c, page, F, 'booked', 'Picked the first time');
    await page.locator('[data-onb="bookeddone"]').click();
    await waitStep(c, 'dump');
    await page.locator('.onb-pointer').waitFor();
    await snap(c, page, F, 'dump', 'Pressed the button on the booked page');
    await page.keyboard.press('n');
    await page.locator('#cap-dumpmode').waitFor();
    await page.locator('.onb-pointer').filter({ hasText: 'Got a lot?' }).waitFor().catch(() => {});
    await snap(c, page, F, 'dump-new', 'Opened New');
    await page.locator('#cap-text').fill('- Reply to Dana about the venue\n- Book the offsite hotel\nNote: the printer is out of toner\nAlready sent the invoice to Riverbend\nsomeday learn to bake bread');
    await snap(c, page, F, 'dump-typed', 'Typed a dump');
    await page.locator('#cap-go').click();
    await page.locator('#dump-review .dump-item').first().waitFor({ timeout: 120000 });
    await snap(c, page, F, 'review', 'Handed over the dump');
    await page.locator('#dump-go').click();
    await waitStep(c, 'wait');
    await page.locator('.g-row[data-pick="triage"]').waitFor();
    await page.locator('.onb-pointer').waitFor().catch(() => {});
    await snap(c, page, F, 'wait-guide', 'Made the tasks');
    await page.locator('#dw-go').click();
    /* the colour card, Fuzz's "what gets in your way?" task and maybe the check-in, in whichever order Triage brings them */
    for (let i = 1; i <= 4; i++) {
      await page.locator('#setupcard h2:visible, #card h2:visible, #checkin h2:visible, .empty h2:visible').first().waitFor({ timeout: 30000 });
      await page.waitForTimeout(900);
      if (await page.locator('.empty h2').filter({ hasText: 'looking into' }).isVisible()) break;
      await snap(c, page, F, `wait-card-${i}`, i === 1 ? 'Pressed Start' : 'Answered the card before');
      if (await page.locator('#checkin:not([hidden])').count()) await page.locator('#checkin button', { hasText: 'Okay' }).first().click();
      else if (await page.locator('#setupcard:not([hidden])').count()) await page.locator('#setupcard [data-sc="yes"]').click();
      else await page.locator('#card [data-quick="0"]').click();
      await page.waitForTimeout(2500);   /* the answered card leaves before the next comes in */
    }
    await page.locator('.empty h2').waitFor();
    await snap(c, page, F, 'wait-empty', 'Answered the last get-to-know-you card');
    c.gather();
    await page.evaluate(() => Live.sync());
    await waitStep(c, 'first_cards');
    await page.locator('#card .ca-lead-btn[data-act="assign"]').waitFor();
    await walk(c, page, F, 'first-card-walk');
    await page.locator('#onb-tour').waitFor({ state: 'detached' });
    await snap(c, page, F, 'first-card', 'Finished the walk');
    await page.locator('#card .ca-lead-btn[data-act="assign"]').click();
    await waitStep(c, 'tour');
    for (let i = 1; i <= 4; i++) {
      await page.locator('#onb-tour h2').waitFor();
      await snap(c, page, F, `tour-${i}`, i === 1 ? 'Handed the first card to Fuzz' : 'Next');
      await page.locator('#onb-tour [data-tour="next"]').click(); await page.waitForTimeout(300);
    }
    await waitStep(c, 'sources');
    await page.locator('#card').filter({ hasText: 'Let me find your asks' }).waitFor();
    await snap(c, page, F, 'sources', 'Finished the Guide tour');
    await page.locator('#card .ca-lead-btn[data-act="assign"]').click();
    /* whatever's left in Triage: one frame each, then D, until the sitting says it's done */
    let did = 'Handed "find your asks" to Fuzz';
    for (let i = 1; i <= 8 && (await step(c)) !== 'done'; i++) {
      await page.waitForTimeout(2500);
      if ((await step(c)) === 'done') break;
      if (await page.locator('#checkin:not([hidden])').count()) await page.locator('#onb-tour h2').waitFor({ timeout: 5000 }).catch(() => {});   /* the first check-in's bubble */
      await snap(c, page, F, `sources-after-${i}`, did);
      if (/How are you doing/.test(frames.at(-1).headings.join(' '))) { await page.locator('button', { hasText: 'Okay' }).first().click(); did = 'Answered the check-in: Okay'; }
      else { await page.keyboard.press('d'); did = 'Pressed D (Done / put off) on the card before'; }
    }
    await waitStep(c, 'done');
    await page.waitForTimeout(1500);
    await snap(c, page, F, 'done', 'Put the handback off');
  } finally { c.done(); }

  /* ---------------- branch 5a: no calendar tool */
  c = await startCore();
  try {
    const F = 'no-calendar';
    const page = await open(c, '#/welcome');
    await c.api('PUT', '/onboarding', { ack: 'intro', app: 'claude-code', name: 'Sam' });
    await page.goto(`${c.base}/#/welcome`); await page.reload();
    await page.locator('.onb-ask').waitFor();
    await page.keyboard.press('n'); await page.locator('#cap-text').waitFor();
    await page.locator('#cap-go').click();
    await waitStep(c, 'hours');
    await page.waitForFunction(() => location.hash.indexOf('#/guide') === 0);
    if (await page.locator('.g-row[data-pick="triage"]').getAttribute('aria-checked') !== 'true') await page.locator('.g-row[data-pick="triage"]').click();
    await page.locator('#dw-go').click();
    await page.locator('#setupcard [data-hq]').first().waitFor();
    for (;;) { await page.locator('#onb-tour h2').waitFor(); const nx = page.locator('#onb-tour [data-tour="next"]'); const last = /Got it/.test(await nx.textContent()); await nx.click(); if (last) break; }
    await page.locator('#setupcard [data-hq]').first().click();
    await waitStep(c, 'triage_time');
    await page.locator('.card [data-quick="0"]').click();
    await waitStep(c, 'calendar');
    await page.locator('.onb h1').waitFor();
    await snap(c, page, F, 'calendar', 'Picked a time, with no calendar tool');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('[data-onb="calfile"]').click()]);
    await dl.path();
    await waitStep(c, 'booked');
    await page.locator('.onb h1').waitFor();
    await snap(c, page, F, 'booked-file', 'Took the calendar file');
  } finally { c.done(); }

  /* ---------------- branch: you say no to Triage time (Done on its card) */
  c = await startCore(CAL);
  try {
    const F = 'declined';
    const page = await open(c, '#/welcome');
    await c.api('PUT', '/onboarding', { ack: 'intro', app: 'claude-code', name: 'Sam' });
    await page.goto(`${c.base}/#/welcome`); await page.reload();
    await page.locator('.onb-ask').waitFor();
    await page.keyboard.press('n'); await page.locator('#cap-text').waitFor();
    await page.locator('#cap-go').click();
    await waitStep(c, 'hours');
    await c.api('PUT', '/onboarding', { ack: 'hours' });
    await page.goto(`${c.base}/#/triage`); await page.reload();
    await waitStep(c, 'triage_time');
    await page.locator('.onb-guide[data-ob="tt"]').waitFor();
    await page.keyboard.press('d');
    await waitStep(c, 'dump');
    await page.locator('.onb-ask').waitFor();
    await snap(c, page, F, 'declined-dump', 'Marked the Triage time card Done instead of picking a time');
    await page.locator('[data-onb="nodump"]').click();
    await waitStep(c, 'tour');
    await page.locator('#onb-tour h2').waitFor();
    await page.waitForTimeout(600);
    await snap(c, page, F, 'nodump-tour', 'Pressed “Nothing right now”');
  } finally { c.done(); }

  writeFileSync(join(OUT, 'frames.json'), JSON.stringify(frames, null, 2));
  console.log('wrote', frames.length, 'frames to', OUT);
}

main().catch(e => { console.error(e); writeFileSync(join(OUT, 'frames.json'), JSON.stringify(frames, null, 2)); process.exitCode = 1; }).finally(() => browser?.close());
