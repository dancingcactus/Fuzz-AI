/* Captures Fuzz's own questions as a storyboard: the setup cards, the check-in and the first permission question, on throwaway
   cores with invented data (docs/storyboarding.md). Cards that take days to come up are shown directly through a hook spliced
   into view-triage.js as it's served. Not a test: run it by hand, one part at a time.
   Run: cd tests/ui && OUT=/some/dir N=0 node storyboard-capture-questions.mjs hours|later|setup|checkin|permission
   →  OUT/NN-name.jpg, numbered from N, and OUT/<part>.json */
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
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, acceptDownloads: true, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(60000);
  await page.route('**/js/view-triage.js', async r => { let s = readFileSync(ROOT + 'js/view-triage.js', 'utf8'); const i = s.lastIndexOf('})();');
    await r.fulfill({ contentType: 'application/javascript', body: s.slice(0, i) + 'window.__setup=function(st){Pointer.clear();$("#dropbtn").hidden=true;lock(false);scOpen=true;scState=st;card.style.display="none";$("#checkin").hidden=true;ciOpen=false;var e=stack.querySelector(".empty");if(e)e.remove();var sc=$("#setupcard");sc.hidden=false;sc.className="card setupcard";paintSetup();$("#sc-h").focus({preventScroll:true});scrollTo(0,0);Fuzz.setMood("eager");Fuzz.say({ hours: "First, a quick question.", lookup: "One thing that would help me help you.", folder: "Quick one, while I think of it.", theme: "Fancy a change of scenery?" }[st.card.name],{type:false});};window.__ci=function(m){Pointer.clear();scrollTo(0,0);var o=ciModeNow;ciModeNow=function(){return m||null};showCheckin(false);ciModeNow=o;};\n' + s.slice(i) }); });
  page.on('pageerror', e => console.log('PAGE ERROR', e.message));
  await page.goto(`${c.base}/?token=${c.tok}${hash}`);
  await page.waitForFunction(() => window.Live && Live.on() && window.Onboard, null, { timeout: 120000 });
  return page;
}
const step = c => c.api('GET', '/onboarding').then(v => v.step);
const waitStep = async (c, s) => { for (let i = 0; i < 400; i++) { if ((await step(c)) === s) return; await new Promise(r => setTimeout(r, 150)); } throw new Error('never reached ' + s + ', at ' + await step(c)); };

/* One frame: a screenshot and what the screen says */
async function snap(c, page, flow, name, did, sid) {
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
      copy: (() => { const e = [...document.querySelectorAll('#setupcard, #checkin, #card, .onb, main')].find(vis); return e ? e.innerText.trim().replace(/\n{2,}/g, '\n').slice(0, 900) : null; })(),
      headings: [...document.querySelectorAll('main h1, main h2, .onb h1, .onb h2, #setupcard h2, #card h2, .card h2')].filter(vis).map(e => e.innerText.trim()).filter((t, i, a) => t && a.indexOf(t) === i).slice(0, 6),
      buttons: [...document.querySelectorAll('main button, .onb button, #card button, #setupcard button, .card button, #onb-tour button')].filter(vis).map(e => e.innerText.trim().replace(/\s+/g, ' ')).filter((t, i, a) => t && a.indexOf(t) === i).slice(0, 14),
    };
  });
  const bad = await page.evaluate(() => CardActions.violations.splice(0)); if (bad.length) console.log('FLAGS', bad);
  frames.push({ file, flow, name, did, step: sid || 'hours', ...seen });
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


const py = (c, code) => { const r = spawnSync(ROOT + 'core/.venv/bin/python', ['-c', 'import sys\nfrom fuzz.db import Core\nfrom fuzz import *\nc = Core(sys.argv[1], 1)\n' + code + '\nc.close()\n', c.home], { cwd: ROOT + 'core', encoding: 'utf8', env: Object.assign({}, process.env, { PYTHONPATH: ROOT + 'core', PYTHONDONTWRITEBYTECODE: '1' }) }); if (r.status) throw new Error(r.stderr); return r.stdout; };
const TASKS = ['Reply to Dana about the venue', 'Check the names on the pricing page', 'Book the offsite hotel', 'Send Marcus the survey notes', 'Tidy the onboarding checklist', 'Order the name badges'];
const seedTasks = 'from fuzz import tasks\nfor t in ' + JSON.stringify(TASKS) + ':\n i = tasks.capture(c, t)\n c.q("UPDATE tasks SET effort_mins=? WHERE id=?", (2 if i % 2 else 40, i))\n';
const quiet = page => page.evaluate(() => { document.querySelectorAll('.toast button[aria-label], .say-close').forEach(b => b.click()); });
async function type(page, t) { await page.keyboard.press('e'); await page.waitForTimeout(150); await page.keyboard.type(t); }

async function toHours(c) {
  const page = await open(c, '#/welcome');
  await c.api('PUT', '/onboarding', { ack: 'intro', app: 'claude-code', name: 'Sam' });
  await page.goto(`${c.base}/#/welcome`); await page.reload();
  await page.locator('.onb-ask').waitFor();
  await page.keyboard.press('n'); await page.locator('#cap-text').waitFor(); await page.locator('#cap-go').click();
  await waitStep(c, 'hours');
  await page.waitForFunction(() => location.hash.indexOf('#/guide') === 0);
  if (await page.locator('.g-row[data-pick="triage"]').getAttribute('aria-checked') !== 'true') await page.locator('.g-row[data-pick="triage"]').click();
  await page.locator('#dw-go').click();
  await page.locator('#setupcard [data-hq]').first().waitFor();
  return page;
}
const S = (name, st) => page => page.evaluate(x => window.__setup(x), Object.assign({ tools: [], step: 'ask', theme: 'cream' }, st, { card: Object.assign({ name, engine: 'claude-code', folder: '/home/sam/Documents/Fuzz', hours: { hours: [8, 18.5] } }, st.card) }));

const PARTS = {
  async hours() {
    let c = await startCore(CAL);
    try {
      const page = await toHours(c);
      await walk(c, page, 'main', 'hours-walk');
      await page.locator('#onb-tour').waitFor({ state: 'detached' });
      await snap(c, page, 'main', 'hours-card', 'Finished the walk', 'hours');
      await type(page, 'I start late on Mondays');
      await snap(c, page, 'main', 'hours-tell', 'Pressed E and typed', 'hours');
      await page.keyboard.press('Escape');
      await snap(c, page, 'main', 'hours-told', 'Esc: the box folds away', 'hours');
      await page.keyboard.press('4');
      await snap(c, page, 'other', 'hours-other', 'Pressed 4, Other hours…', 'hours');
      await page.keyboard.press('Escape');
      await page.locator('#setupcard [data-hq]').first().waitFor();
      await page.keyboard.press('1');
      await waitStep(c, 'triage_time'); await page.locator('.onb-guide[data-ob="tt"]').waitFor();
      await snap(c, page, 'main', 'hours-after', 'Pressed 1, the usual hours', 'hours');
      console.log('NOTES', py(c, 'from fuzz import answers\nprint(answers.notes_on_cards(c))'));
    } finally { c.done(); }
  },
  async later() {
    let c = await startCore(CAL);
    try {
      const page = await toHours(c);
      await page.locator('#onb-tour [data-tour="skip"]').click();
      await page.locator('#onb-tour').waitFor({ state: 'detached' });
      await page.keyboard.press('s');
      await waitStep(c, 'triage_time'); await page.locator('.onb-guide[data-ob="tt"]').waitFor();
      await snap(c, page, 'notsure', 'hours-notsure', 'Pressed S, Not sure yet, on the hours card', 'hours');
    } finally { c.done(); }
  },
  async setup() {
    let c = await startCore(CAL);
    try {
      py(c, seedTasks + 'from fuzz import onboarding\nonboarding.update(c, {"done": True})\nst = onboarding.load(c)\nst["setup"] = {k: {"status": "answered"} for k in onboarding.SETUP_CARDS}\nonboarding.save(c, st)');
      const page = await open(c, '#/triage'); await page.locator('#card .card-actions').waitFor();
      const f = async (name, did, step, flow, fn) => { await fn(page); await snap(c, page, flow, name, did, step); };
      await f('theme', 'Fuzz is still looking into the dump', 'theme', 'main', S('theme', {}));
      await page.locator('[data-sc-theme]').nth(2).click();
      await snap(c, page, 'main', 'theme-picked', 'Clicked a colour: it changes straight away', 'theme');
      await page.locator('[data-sc-theme]').first().click();
      await f('hours-again', 'A week after Not sure yet: it comes back once', 'hours', 'notsure', S('hours', { card: { again: true } }));
      await f('lookup', 'A later visit, after the sitting', 'lookup', 'main', S('lookup', {}));
      await f('lookup-looking', 'Pressed I’ve connected one', 'lookup', 'main', S('lookup', { step: 'looking' }));
      await f('lookup-found', 'Fuzz found some', 'lookup', 'main', S('lookup', { step: 'found', tools: [{ does: 'Search your email' }, { does: 'Read a message' }, { does: 'Search Slack' }, { does: 'See your calendar' }] }));
      await f('lookup-none', 'Fuzz found nothing', 'lookup', 'none', S('lookup', { step: 'none' }));
      await f('lookup-again', 'Pressed Not now last time: it’s back', 'lookup', 'again', S('lookup', { card: { again: true } }));
      await f('folder', 'Another visit', 'folder', 'main', S('folder', {}));
      await page.keyboard.press('e'); await page.keyboard.type('Ask me again when I have a shared drive');
      await page.keyboard.press('Escape');
      await snap(c, page, 'main', 'folder-told', 'Pressed E, typed, then Esc', 'folder');
    } finally { c.done(); }
  },
  async checkin() {
    let c = await startCore(CAL);
    try {
      py(c, seedTasks + 'from fuzz import onboarding\nonboarding.update(c, {"done": True})\nst = onboarding.load(c)\nst["setup"] = {k: {"status": "answered"} for k in onboarding.SETUP_CARDS}\nst["tips"] = []\nonboarding.save(c, st)');
      const page = await open(c, '#/triage'); await page.locator('#card .card-actions').waitFor();
      const ci = m => page.evaluate(m => window.__ci(m), m);
      await ci();
      await page.locator('#onb-tour h2').waitFor();
      await snap(c, page, 'main', 'checkin-walk', 'First check-in ever', 'checkin');
      await page.locator('#onb-tour [data-tour="next"]').click();
      await snap(c, page, 'main', 'checkin', 'Pressed Got it', 'checkin');
      await type(page, 'Slept badly, back to back calls until 3');
      await page.keyboard.press('Escape');
      await snap(c, page, 'main', 'checkin-told', 'Pressed E, typed, then Esc', 'checkin');
      await page.keyboard.press('3');
      await snap(c, page, 'tired', 'checkin-tired', 'Pressed 3, Tired', 'checkin');
      await page.keyboard.press('Enter');
      await snap(c, page, 'tired', 'checkin-break', 'Pressed Take 5', 'checkin');
      await page.locator('[data-ci="back"]').click(); await page.waitForTimeout(2200);
      await snap(c, page, 'tired', 'checkin-tired-after', 'Pressed I’m back', 'checkin');
      await page.evaluate(() => { Say.undoList()[0].run(); }); await page.waitForTimeout(800);
      await ci(); await page.waitForTimeout(400); await page.keyboard.press('4');
      await snap(c, page, 'over', 'checkin-over', 'Pressed 4, Overloaded', 'checkin');
      await ci(); await page.waitForTimeout(400); await page.keyboard.press('1'); await page.waitForTimeout(1500);
      await snap(c, page, 'good', 'checkin-good-after', 'Pressed 1, Good', 'checkin');
      await ci('more');
      await snap(c, page, 'more', 'checkin-more', 'A light stretch went quickly', 'checkin');
      await ci('lighter');
      await snap(c, page, 'lighter', 'checkin-lighter', 'Put off several cards in a row', 'checkin');
    } finally { c.done(); }
  },
  async permission() {
    let c = await startCore({ engine: { client: 'claude-code', model: null } });
    try {
      py(c, `from fuzz import onboarding, connectors, cards
onboarding.update(c, {"done": True})
st = onboarding.load(c)
st["setup"] = {k: {"status": "answered"} for k in onboarding.SETUP_CARDS}
onboarding.save(c, st)
T = lambda a, s, d: {"allow": a, "server": s, "kind": "lookup", "suggested": True, "does": d}
connectors._save(c, {"claude-code": {"tools": [T("mcp__claude_ai_Gmail__search", "Gmail", "Search your email."), T("mcp__claude_ai_Gmail__get", "Gmail", "Read a message."), T("mcp__claude_ai_Slack__search", "Slack", "Search Slack.")], "servers": [{"name": "Gmail"}, {"name": "Slack"}], "discovered_at": "2026-10-20T09:00:00Z"}})
tid = onboarding.kickoff(c)["kickoff_task"]
card = next(x for x in cards.open_cards(c, tid) if x["kind"] == "task")
onboarding.start_kickoff(c, tid, card)
onboarding.after_discovery(c, tid)`);
      const page = await open(c, '#/triage'); await page.locator('#card .card-answers').waitFor();
      await snap(c, page, 'main', 'perm-first', 'Handed “Let me find your asks” to Fuzz', 'permission');
      await page.keyboard.press('e'); await page.waitForTimeout(150); await page.keyboard.type('Only the team inbox, not my personal one');
      await snap(c, page, 'main', 'perm-tell', 'Pressed E and typed', 'permission');
      await page.keyboard.press('Escape');
      await page.keyboard.press('1'); await page.waitForTimeout(2500);
      await snap(c, page, 'main', 'perm-second', 'Pressed 1, Yes', 'permission');
      await page.keyboard.press('s'); await page.waitForTimeout(3000);
      await snap(c, page, 'notsure', 'perm-notsure', 'Pressed S, Not sure yet', 'permission');
      console.log('CARDS', py(c, 'from fuzz import cards, onboarding\ntid = onboarding.load(c)["kickoff_task"]\nprint([(x["kind"], x["payload"]) for x in cards.open_cards(c, tid)], onboarding.load(c)["first_read"], c.config["read"]["tools"])'));
    } finally { c.done(); }
  },
};
n = +(process.env.N || 0);
PARTS[process.argv[2]]().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => { writeFileSync(join(OUT, process.argv[2] + '.json'), JSON.stringify(frames, null, 1)); browser?.close(); });
