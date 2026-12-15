/* Captures the 1:1 lists spike as a storyboard: one screenshot per frame, plus what's on screen.
   Not a test: run it by hand. Opens index.html from disk, so no server is needed.
   Run: OUT=/some/dir node spikes/one-on-ones/capture.cjs   →  OUT/frames/NN-name.jpg and OUT/frames.json */
const { chromium } = require('playwright');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const OUT = process.env.OUT || join(require('node:os').tmpdir(), 'fuzz-1on1-storyboard');
const DIR = join(OUT, 'frames'); mkdirSync(DIR, { recursive: true });
const URL = 'file://' + join(__dirname, 'index.html');
const frames = []; let n = 0;

async function snap(page, flow, name, did) {
  await page.waitForTimeout(400);
  const file = `${String(++n).padStart(2, '0')}-${name}.jpg`;
  await page.screenshot({ path: join(DIR, file), type: 'jpeg', quality: 74 });
  const seen = await page.evaluate(() => {
    const vis = e => e && e.getClientRects().length > 0;
    return {
      step: document.body.dataset.step,
      state: document.body.dataset.state,
      bubble: document.getElementById('say').innerText.trim() + (document.getElementById('bubtns').innerText.trim() ? '  [' + document.getElementById('bubtns').innerText.trim().replace(/\n+/g, '] [') + ']' : '') + (document.getElementById('undo').disabled ? '' : '  (Undo in the header)'),
      headings: [...document.querySelectorAll('#view h2')].filter(vis).map(e => e.innerText.trim()),
      buttons: [...document.querySelectorAll('#view button')].filter(vis).map(e => e.innerText.trim().replace(/\s+/g, ' ')).filter((t, i, a) => t && a.indexOf(t) === i).slice(0, 14),
      copy: document.getElementById('view').innerText.trim().replace(/\n{2,}/g, '\n').slice(0, 1200),
    };
  });
  frames.push({ file, flow, name, did, ...seen });
  console.log(file, '·', seen.step, '·', seen.bubble);
}
const press = (page, text) => page.getByRole('button', { name: text }).first().click();
const at = (page, id) => page.evaluate(h => { location.hash = h; }, id);

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, reducedMotion: 'reduce' });
  await page.goto(URL + '#t1-card');

  /* 1. First suggestion on a card */
  await snap(page, 'main', 'suggest-card', 'Reached a card from Finance that asks a question for Dana');
  await press(page, 'Save for Dana'); await snap(page, 'main', 'suggest-saved', 'Pressed Save for Dana');
  await press(page, 'See Dana’s page'); await snap(page, 'main', 'suggest-page', 'Pressed See Dana’s page in Fuzz’s line');

  /* 2. Adding from New task */
  await at(page, 'n1-type'); await snap(page, 'add', 'add-typed', 'Pressed N and typed “for Dana: …”');
  await press(page, 'Add'); await snap(page, 'add', 'add-saved', 'Pressed Enter');

  /* 3. Due before the 1:1 */
  await at(page, 'd1-card'); await snap(page, 'main', 'due-card', 'Reached a thing to discuss that’s due before Thursday');
  await press(page, 'Message Dana about it'); await snap(page, 'main', 'due-draft', 'Pressed Message Dana about it');
  await press(page, 'Approve and send'); await snap(page, 'main', 'due-sent', 'Approved and sent the message');
  await at(page, 'd1-card'); await press(page, 'Thursday is fine'); await snap(page, 'fine', 'due-fine', 'Pressed Thursday is fine instead');

  /* 4. Before and during the 1:1 */
  await at(page, 'p1-card'); await snap(page, 'main', 'before-card', 'Started Triage on Thursday morning');
  await press(page, 'Looks good'); await snap(page, 'main', 'before-good', 'Pressed Looks good');
  await at(page, 'm1-meeting'); await snap(page, 'main', 'meeting', 'Opened Dana’s page for the meeting at 2:00');
  await press(page, 'Tick the first two'); await snap(page, 'main', 'meeting-ticked', 'Ticked the first two as they came up');

  /* 5. Asking to read recordings */
  await at(page, 'r1-ask'); await snap(page, 'main', 'rec-ask', 'Reached the first card after the 1:1 ended');
  await press(page, 'Yes, for my 1:1s'); await snap(page, 'main', 'rec-reading', 'Pressed Yes, for my 1:1s');

  /* 6. Follow-up */
  await at(page, 'f1-card'); await snap(page, 'main', 'follow-card', 'A minute later, the follow-up came up as a card, filled in');
  await page.locator('.pick').nth(2).click(); await snap(page, 'main', 'follow-change', 'Tapped Next time ▾ on the reorg timeline');
  await press(page, '⧗ Waiting on Dana'); await snap(page, 'main', 'follow-changed', 'Picked Waiting on Dana');
  await press(page, 'Looks right'); await snap(page, 'main', 'follow-done', 'Pressed Looks right');
  await at(page, 'x-settings'); await snap(page, 'recap', 'recap-setting', 'Opened Settings › People');
  await at(page, 'f1-done-recap'); await snap(page, 'recap', 'recap-draft', 'With recaps turned on, pressed Looks right');
  await at(page, 'r1-ask'); await press(page, 'Not now'); await snap(page, 'norec', 'follow-blank', 'Pressed Not now on the transcript question');
  await at(page, 's1-card'); await snap(page, 'main', 'follow-stale', 'Weeks later: a thing said Next time a third time');

  /* 7. Watching for done */
  await at(page, 'w1-card'); await snap(page, 'main', 'watch-card', 'Days later: Fuzz saw the recap go out and Dana reply');
  await press(page, 'Looks right'); await snap(page, 'main', 'watch-done', 'Pressed Looks right');
  await at(page, 'j1-card'); await snap(page, 'no1on1', 'jo-card', 'Three things for Jo piled up, with no 1:1');
  await press(page, 'Draft a message to Jo'); await snap(page, 'no1on1', 'jo-draft', 'Pressed Draft a message to Jo');

  /* 8. Where it lives */
  await at(page, 'x-person-after'); await snap(page, 'ideas', 'person-after', 'Opened Dana after the 1:1');
  await at(page, 'x-jo'); await snap(page, 'no1on1', 'person-jo', 'Opened Jo, who has no 1:1');
  await at(page, 'x-week'); await snap(page, 'ideas', 'one-on-ones', 'Opened Your 1:1s');

  writeFileSync(join(OUT, 'frames.json'), JSON.stringify(frames, null, 1));
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
