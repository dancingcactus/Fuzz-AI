/* 1:1 lists spike: a rough, clickable build of the moments that teach 1:1 lists (docs/one-on-ones.md),
   plus ideas for the list itself. Invented data: you are Sam, Dana Lee is your manager, Priya Shah reports to you.
   Each screen is a state in S, reached by its hash (#t1-card). Buttons with data-go move between them. */
(function () {
  const $ = id => document.getElementById(id);
  $('pwrap').innerHTML = window.FUZZ_SVG;
  const URG = '<span class="urg"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v6l3 2"/></svg>Urgent</span>';
  const go = (to, label, cls = '') => `<button type="button" class="b ${cls}" data-go="${to}">${label}</button>`;

  /* Dana's list, top first */
  const DANA = [
    { t: 'Q1 hiring plan slipped two weeks', s: 'Headcount form is due Wednesday', link: '#hiring thread', urg: true },
    { t: 'Conference budget for March', s: 'Finance needs a yes by 30 January', link: 'Email from Ana (Finance)' },
    { t: 'Reorg timeline: when do teams hear?', s: 'You said it on Monday', link: null },
    { t: 'Feedback on the Northwind kickoff', s: 'Part of Northwind', link: 'Northwind' },
    { t: 'FYI: offsite notes are up', s: 'From Ravi', link: 'Offsite notes (doc)' },
  ];
  const item = (x, extra = '') => `<li class="item ${extra}"><span class="grip" title="Drag to reorder">⋮⋮</span><span class="num"></span>
    <span class="t">${x.urg ? URG : ''}${x.t}<small>${x.s}</small></span>${x.link ? `<a class="go" href="#">${x.link} ↗</a>` : '<span></span>'}</li>`;
  const list = (rows, mark = {}) => `<ol class="list">${rows.map((x, i) => item(x, mark[i] || '')).join('')}</ol>`;

  const S = {
    /* ---- 1. The first suggestion on a card ---- */
    't1-card': {
      step: 'suggest', when: 'Tuesday 15 December, 9:40', crumb: 'Triage', mood: 'eager',
      say: 'You meet Dana every Thursday. Things to say, not do, can wait for that, and I’ll keep the list.',
      html: () => `<section class="panel">
        <div class="src">✉ From Ana (Finance) · yesterday</div>
        <h2>Ask Dana about the conference budget for March</h2>
        <div class="quote">“Can you check with Dana whether the March conference is in budget? We need a yes by 30 January.”</div>
        <div class="suggest">💡<div><b>This can wait for Thursday’s 1:1 with Dana.</b><br><span class="meta">It’s a question for Dana, and it isn’t due before then.</span></div></div>
        <div class="row">${go('t1-saved', 'Save for Dana’s 1:1 <kbd>O</kbd>', 'primary')}${go('t1-card', 'Hand it to Fuzz <kbd>A</kbd>')}${go('t1-card', 'Book time <kbd>B</kbd>')}${go('t1-card', 'Done ▾ <kbd>D</kbd>')}</div>
      </section>`,
    },
    't1-saved': {
      step: 'suggest', when: 'Tuesday 15 December, 9:41', crumb: 'Triage', mood: 'happy',
      say: 'Saved for your 1:1 with Dana on Thursday. I’ll bring the list up that morning.',
      html: () => `<section class="panel">
        <h2>Ask Dana about the conference budget for March</h2>
        <div class="undo"><span>✓ On Dana’s list for Thursday, second from the top.</span><span>${go('t1-card', 'Undo <kbd>U</kbd>', 'small')} ${go('t1-list', 'See Dana’s list', 'small')}</span></div>
        <p class="meta">The next card comes up in a moment.</p>
      </section>`,
    },
    't1-list': {
      step: 'suggest', when: 'Tuesday 15 December, 9:41', crumb: 'People › Dana Lee', mood: 'idle',
      say: 'This is Dana’s list. The top is what you cover first. Drag to change the order.',
      html: () => personPage({ newAt: 1 }),
    },

    /* ---- 2. Adding from New task ---- */
    'n1-type': {
      step: 'add', when: 'Tuesday 15 December, 11:05', crumb: 'New task', mood: 'eager',
      say: 'What’s on your mind?',
      html: () => `<section class="panel"><h2>New task</h2>
        <div class="add"><input value="for Dana: reorg timeline, when do teams hear?" aria-label="New task">${go('n1-saved', 'Add <kbd>↵</kbd>', 'primary')}</div>
        <p class="meta">Starting with “for Dana:” or “1:1 Dana:” puts it on Dana’s list.</p></section>`,
    },
    'n1-saved': {
      step: 'add', when: 'Tuesday 15 December, 11:05', crumb: 'New task', mood: 'happy',
      say: 'That’s for Dana, so it’s on Thursday’s list, not your queue.',
      html: () => `<section class="panel"><h2>New task</h2>
        <div class="add"><input value="" placeholder="What’s on your mind?" aria-label="New task"></div>
        <div class="undo"><span>✓ “Reorg timeline: when do teams hear?” is on Dana’s list.</span><span>${go('n1-type', 'Undo', 'small')} ${go('n1-type', 'Put it in my queue', 'small')}</span></div></section>`,
    },

    /* ---- 3. Due before the 1:1 ---- */
    'd1-card': {
      step: 'due', when: 'Tuesday 15 December, 2:10', crumb: 'Triage', mood: 'rushed',
      say: 'This is due Wednesday, and your 1:1 with Dana is Thursday.',
      html: () => `<section class="panel">
        <div class="src">On Dana’s list · from #hiring</div>
        <h2>${URG}Q1 hiring plan slipped two weeks</h2>
        <p>The headcount form is due Wednesday. Waiting for Thursday would be too late.</p>
        <div class="row">${go('d1-draft', 'Message Dana about it', 'primary')}${go('d1-card', 'It’s a task now')}${go('d1-fine', 'Thursday is fine')}</div>
      </section>`,
    },
    'd1-draft': {
      step: 'due', when: 'Tuesday 15 December, 2:11', crumb: 'Triage', mood: 'proud',
      say: 'Here’s a draft. Nothing goes to Dana until you say yes.',
      html: () => `<section class="panel"><div class="src">Slack · to Dana Lee</div><h2>Message Dana about the hiring plan</h2>
        <div class="draft">Hi Dana, a heads-up before Thursday: the Q1 hiring plan slipped two weeks. The headcount form is due Wednesday, so I'll send it with the new dates unless you'd rather talk first.</div>
        <div class="row">${go('d1-sent', 'Approve and send', 'primary')}${go('d1-draft', 'Ask Fuzz to change it <kbd>R</kbd>')}${go('d1-card', 'Not now <kbd>L</kbd>')}</div></section>`,
    },
    'd1-sent': {
      step: 'due', when: 'Tuesday 15 December, 2:12', crumb: 'Triage', mood: 'happy',
      say: 'Sent. It stays on Thursday’s list, in case you want to talk it through.',
      html: () => `<section class="panel"><h2>${URG}Q1 hiring plan slipped two weeks</h2>
        <div class="undo"><span>✓ Sent to Dana. Still on Thursday’s list.</span><span>${go('d1-card', 'Undo', 'small')} ${go('d1-card', 'Take it off the list', 'small')}</span></div></section>`,
    },
    'd1-fine': {
      step: 'due', when: 'Tuesday 15 December, 2:12', crumb: 'Triage', mood: 'chill',
      say: 'Okay. It stays at the top of Thursday’s list.',
      html: () => `<section class="panel"><h2>${URG}Q1 hiring plan slipped two weeks</h2>
        <div class="undo"><span>✓ Kept for Thursday. I won’t ask about this one again.</span><span>${go('d1-card', 'Undo', 'small')}</span></div></section>`,
    },

    /* ---- 4. Before the 1:1 ---- */
    'p1-card': {
      step: 'before', when: 'Thursday 17 December, 9:00', crumb: 'Triage', mood: 'eager',
      say: 'Your 1:1 with Dana is at 2. Here’s the list, top first.',
      html: () => `<section class="panel">
        <div class="src">1:1 · Dana Lee · today at 2:00 · Google Meet</div>
        <h2>Your list for Dana</h2>
        ${list(DANA)}
        <div class="add"><input placeholder="Add one for Dana" aria-label="Add one for Dana"></div>
        <div class="found"><div class="meta">I also found these. Keep the ones worth raising.</div>
          <ol class="list"><li class="item"><span class="num">·</span><span class="t">Dana is waiting on your Northwind recap<small>She asked on Monday</small></span><span>${go('p1-card', 'Keep', 'small')} ${go('p1-card', 'Skip', 'small')}</span></li></ol></div>
        <div class="row">${go('p1-good', 'Looks good <kbd>↵</kbd>', 'primary')}${go('x-meeting', 'Open it for the meeting')}</div>
      </section>`,
    },
    'p1-good': {
      step: 'before', when: 'Thursday 17 December, 9:01', crumb: 'Triage', mood: 'happy',
      say: 'Okay. After the meeting I’ll go through it with you.',
      html: () => `<section class="panel"><h2>Your list for Dana</h2>
        <div class="undo"><span>✓ Ready for 2:00. Nothing was sent to Dana.</span><span>${go('p1-card', 'Undo', 'small')}</span></div></section>`,
    },

    /* ---- 5. Asking to read recordings (first time) ---- */
    'r1-ask': {
      step: 'recording', when: 'Thursday 17 December, 2:35', crumb: 'Triage', mood: 'caring',
      say: 'Your 1:1 with Dana ended. If I read the Meet transcript, I can fill in what you covered.',
      html: () => `<section class="panel">
        <div class="src">1:1 · Dana Lee · ended 2:30</div>
        <h2>Can I read the transcripts of your 1:1s?</h2>
        <div class="perm">
          <div><b>What I read</b>The transcript Google Meet saves to your Drive for a 1:1, only after it ends.</div>
          <div><b>What I keep</b>A link to the moment each thing came up, and one line on it.</div>
          <div><b>What I don’t</b>I don’t keep the transcript, and nothing goes to the other person.</div>
        </div>
        <div class="row">${go('r1-reading', 'Yes, for my 1:1s', 'primary')}${go('r1-reading', 'Just this one')}${go('f2-card', 'Not now')}</div>
        <p class="meta">You can change this in Settings › Sources.</p>
      </section>`,
    },
    'r1-reading': {
      step: 'recording', when: 'Thursday 17 December, 2:35', crumb: 'Triage', mood: 'working',
      say: 'Reading the transcript against Dana’s list. This takes about a minute.',
      html: () => `<section class="panel"><h2>Checking what you covered with Dana</h2>
        <p class="meta">Your next card is below; I’ll bring this back when it’s ready.</p>
        <div class="row left">${go('f1-card', 'Show it when it’s ready')}</div></section>`,
    },

    /* ---- 6. The follow-up ---- */
    'f1-card': {
      step: 'followup', when: 'Thursday 17 December, 2:37', crumb: 'Triage', mood: 'proud',
      say: 'Here’s what I heard. Check my answers, or change any one with a tap.',
      html: () => followUp(false),
    },
    'f1-change': {
      step: 'followup', when: 'Thursday 17 December, 2:38', crumb: 'Triage', mood: 'idle',
      say: 'What happened with the reorg timeline?',
      html: () => followUp(true),
    },
    'f1-changed': {
      step: 'followup', when: 'Thursday 17 December, 2:38', crumb: 'Triage', mood: 'happy',
      say: 'Got it: Dana will check the reorg timeline. I’ll watch for it.',
      html: () => followUp(false, false, true),
    },
    'f1-done': {
      step: 'followup', when: 'Thursday 17 December, 2:39', crumb: 'Triage', mood: 'happy',
      say: 'All sorted. Want me to draft a short recap for Dana?',
      html: () => `<section class="panel"><h2>Your 1:1 with Dana</h2>
        <div class="undo"><span>✓ Saved to Dana’s history. One task is in your queue.</span><span>${go('f1-card', 'Undo', 'small')}</span></div>
        <div class="row">${go('f1-recap', 'Draft a recap', 'primary')}${go('x-person-after', 'Not now')}</div></section>`,
    },
    'f1-recap': {
      step: 'followup', when: 'Thursday 17 December, 2:40', crumb: 'Triage', mood: 'proud',
      say: 'Here’s a draft. Nothing goes to Dana until you say yes.',
      html: () => `<section class="panel"><div class="src">Slack · to Dana Lee</div><h2>Recap for Dana</h2>
        <div class="draft">Thanks for today. What I took away:
• Hiring plan: sending the headcount form with the new dates.
• Conference: in budget, I'll book it.
• I'll send the Northwind recap by Monday.
• You'll check the reorg timeline with Lee.</div>
        <div class="row">${go('x-person-after', 'Approve and send', 'primary')}${go('f1-recap', 'Ask Fuzz to change it')}${go('x-person-after', 'Not now')}</div></section>`,
    },
    'f2-card': {
      step: 'followup', when: 'Thursday 17 December, 2:36', crumb: 'Triage', mood: 'idle',
      say: 'Okay. Without the transcript I can’t fill these in. How did it go?',
      html: () => followUp(false, true),
    },
    's1-card': {
      step: 'followup', when: 'Thursday 7 January, 2:40', crumb: 'Triage', mood: 'puzzled',
      say: 'This has come up a few times. Still worth raising?',
      html: () => `<section class="panel"><div class="src">On Dana’s list since 3 December</div>
        <h2>FYI: offsite notes are up</h2>
        <div class="row">${go('s1-card', 'Keep it <kbd>K</kbd>', 'primary')}${go('s1-card', 'Let it go <kbd>L</kbd>')}</div></section>`,
    },

    /* ---- Ideas for the list itself ---- */
    'x-person': {
      step: 'ideas', when: 'Tuesday 15 December', crumb: 'Idea A · People › Dana Lee', mood: 'idle',
      say: 'Idea A: the list lives on Dana’s page, with the history under it.',
      html: () => personPage({}),
    },
    'x-person-after': {
      step: 'ideas', when: 'Thursday 17 December, 2:41', crumb: 'Idea A · People › Dana Lee', mood: 'happy',
      say: 'After the 1:1: what you covered moves to History, with links to the moment.',
      html: () => personPage({ after: true }),
    },
    'x-week': {
      step: 'ideas', when: 'Tuesday 15 December', crumb: 'Idea B · Your 1:1s', mood: 'idle',
      say: 'Idea B: everyone you meet this week on one page, the top few things each.',
      wide: true,
      html: () => `<div class="week">${[
        ['Dana Lee', 'Your manager · Thursday 2:00', DANA.slice(0, 3)],
        ['Priya Shah', 'Reports to you · Wednesday 10:30', [{ t: 'Promo packet: what’s still missing', urg: true }, { t: 'Feedback on the design review' }, { t: 'Her talk proposal for April' }]],
        ['Marco Ruiz', 'Peer · every other Friday · next 8 Jan', [{ t: 'Who owns the on-call rota?' }]],
      ].map(([n, r, rows]) => `<section class="panel"><h2>${n}</h2><div class="meta">${r}</div>
        <ol class="list">${rows.map(x => `<li class="item"><span class="num"></span><span class="t">${x.urg ? URG : ''}${x.t}</span></li>`).join('')}</ol>
        <div class="row left">${go('x-person', 'Open the list', 'small')}</div></section>`).join('')}</div>`,
    },
    'x-file': {
      step: 'ideas', when: 'Tuesday 15 December', crumb: 'Idea C · Artifacts › 1on1s/Dana Lee.md', mood: 'idle',
      say: 'Idea C: the file I write for you, one per person, like the files you kept before.',
      wide: true,
      html: () => `<div class="files"><section class="panel"><div class="meta">1on1s/Dana Lee.md</div><pre class="md">${esc(MD)}</pre></section>
        <section class="panel rendered">${RENDERED}</section></div>`,
    },
    'x-meeting': {
      step: 'ideas', when: 'Thursday 17 December, 2:00', crumb: 'Idea D · In the meeting', mood: 'chill',
      say: 'Idea D: during the 1:1, just the list, big enough to read at a glance.',
      html: () => `<section class="panel big"><div class="src">1:1 · Dana Lee · now</div>
        <ol class="list">${DANA.map(x => `<li class="item"><span class="num"></span><span class="t">${x.urg ? URG : ''}${x.t}<small>${x.s}</small></span>${x.link ? '<a class="go" href="#">details ↗</a>' : '<span></span>'}</li>`).join('')}</ol>
        <div class="row left">${go('p1-card', 'Back')}</div></section>`,
    },
  };

  function personPage({ newAt = -1, after = false }) {
    const rows = after ? [DANA[2], DANA[4], { t: 'Northwind recap: did it land?', s: 'Added by Fuzz from the 1:1', link: null }] : DANA;
    const mark = newAt >= 0 ? { [newAt]: 'new' } : {};
    return `<section class="panel">
      <div class="phead"><div class="avatar">DL</div><div><h2 style="margin:0">Dana Lee</h2><div class="meta">Your manager · 1:1 every Thursday at 2:00 · next: ${after ? 'Thursday 24 December' : 'Thursday 17 December'}</div></div></div>
      <h3>To bring up${after ? ' next time' : ''}</h3>
      <div class="add"><input placeholder="Add one for Dana" aria-label="Add one for Dana"></div>
      ${list(rows, mark)}
      <div class="hist"><h3>History</h3>
        ${after ? `<details open><summary>Thursday 17 December</summary><ul>
          <li>✓ Q1 hiring plan slipped: sending the form with new dates. <a href="#">▶ 3:10</a></li>
          <li>✓ Conference budget: it’s in budget. <a href="#">▶ 9:45</a></li>
          <li>→ Task: Send Dana the Northwind recap by Monday. <a href="#">▶ 14:20</a></li>
          <li>⧗ Waiting on Dana: reorg timeline, she’ll check with Lee. <a href="#">▶ 18:02</a></li></ul></details>` : ''}
        <details${after ? '' : ' open'}><summary>Thursday 10 December</summary><ul>
          <li>✓ Promo packet timing: due end of January. <a href="#">▶ 6:30</a></li>
          <li>→ Task: Share the Q1 risks doc. <a href="#">▶ 21:15</a></li></ul></details>
        <details><summary>Thursday 3 December</summary></details>
      </div></section>`;
  }

  function followUp(open, blank, changed) {
    const rows = [
      [DANA[0], 'covered', '✓ Covered', 'Sending the form with the new dates.', '3:10'],
      [DANA[1], 'covered', '✓ Covered', 'It’s in budget.', '9:45'],
      changed ? [DANA[2], 'wait', '⧗ Waiting on Dana', 'You changed this: Dana will check with Lee.', '18:02']
        : [DANA[2], 'next', '↻ Next time', 'I think this came up, but nothing was settled.', '18:02', true],
      [DANA[3], 'task', '→ Task for you', 'You said you’d send the Northwind recap by Monday.', '14:20'],
      [DANA[4], 'next', '↻ Next time', 'It didn’t come up.', null],
    ];
    return `<section class="panel"><div class="src">1:1 · Dana Lee · today 2:00–2:30${blank ? '' : ' · from the Meet transcript'}</div>
      <h2>How it went with Dana</h2>
      <div>${rows.map(([x, k, lab, heard, at, unsure], i) => `<div class="fu"><span class="t">${x.urg ? URG : ''}${x.t}</span>
        ${blank ? `<button class="pick blank" data-go="f2-card">Choose…</button>` : `<button class="pick ${k === 'covered' ? 'covered' : k === 'task' ? 'task' : k === 'wait' ? 'wait' : ''}" data-go="f1-change">${i === 2 && open ? '↻ Next time ▾' : lab}</button>
        <span class="heard ${unsure ? 'unsure' : ''}">${heard}${at ? ` <a href="#">▶ ${at}</a>` : ''}</span>`}
        ${open && i === 2 ? `<div class="menu1">${['✓ Covered', '↻ Next time', '→ Task for you', '⧗ Waiting on Dana', 'Let it go'].map(l => go(l.includes('Waiting') ? 'f1-changed' : 'f1-card', l, 'small')).join('')}</div>` : ''}</div>`).join('')}</div>
      ${blank ? `<p class="meta">Pick one for each, or Not now to keep them all for next Thursday.</p>
        <div class="row">${go('f1-done', 'Save', 'primary')}${go('p1-card', 'Not now <kbd>L</kbd>')}</div>`
      : `<div class="row">${go('f1-done', 'Looks right <kbd>↵</kbd>', 'primary')}${go('p1-card', 'Not now <kbd>L</kbd>')}</div>`}
    </section>`;
  }

  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const MD = `# 1:1s with Dana Lee
_Fuzz writes this file. Change the list in Fuzz; edits here aren't read back._

Your manager · every Thursday at 2:00

## Next: Thursday 17 December
1. **Urgent** · Q1 hiring plan slipped two weeks: headcount form due Wednesday. [#hiring thread](https://…)
2. Conference budget for March: Finance needs a yes by 30 January. [Email from Ana](https://…)
3. Reorg timeline: when do teams hear?
4. Feedback on the Northwind kickoff. [Northwind](fuzz://series/12)
5. FYI: offsite notes are up. [Offsite notes](https://…)

## History
### Thursday 10 December
- ✓ Promo packet timing: due end of January. [6:30 in the recording](https://…)
- → Task: Share the Q1 risks doc. [Task](fuzz://task/88)
`;
  const RENDERED = `<h1>1:1s with Dana Lee</h1><p class="meta"><i>Fuzz writes this file. Change the list in Fuzz; edits here aren’t read back.</i></p>
    <p>Your manager · every Thursday at 2:00</p><h2>Next: Thursday 17 December</h2><ol>
    <li><b>Urgent</b> · Q1 hiring plan slipped two weeks: headcount form due Wednesday. <a href="#">#hiring thread</a></li>
    <li>Conference budget for March: Finance needs a yes by 30 January. <a href="#">Email from Ana</a></li>
    <li>Reorg timeline: when do teams hear?</li><li>Feedback on the Northwind kickoff. <a href="#">Northwind</a></li>
    <li>FYI: offsite notes are up. <a href="#">Offsite notes</a></li></ol>
    <h2>History</h2><h3>Thursday 10 December</h3><ul><li>✓ Promo packet timing: due end of January. <a href="#">6:30 in the recording</a></li>
    <li>→ Task: Share the Q1 risks doc. <a href="#">Task</a></li></ul>`;

  function show() {
    const id = location.hash.slice(1) || 't1-card';
    const s = S[id] || S['t1-card'];
    document.body.dataset.state = id; document.body.dataset.step = s.step;
    $('when').textContent = s.when; $('crumb').textContent = s.crumb; $('say').textContent = s.say;
    const bot = document.getElementById('bot'); if (bot) bot.dataset.mood = s.mood || 'idle';
    document.querySelector('.stage').classList.toggle('wide', !!s.wide);
    $('view').innerHTML = s.html();
  }
  document.addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (b) { e.preventDefault(); location.hash = b.dataset.go; } });
  window.addEventListener('hashchange', show);
  window.SPIKE = { states: Object.keys(S) };
  show();
})();
