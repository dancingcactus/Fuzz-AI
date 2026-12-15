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

  /* Cards use the app's own action area (js/card-actions.js): a full-width lead, then one row of up to three.
     A press takes the card away: the next card comes up, Fuzz says what happened, and Undo is in the header. */
  const CA = window.CardActions;
  CA.ICON.talk = CA.ICON.check.replace(/<path[^]*$/, '<path d="M4 5h16v11H9l-5 4z"/></svg>');
  const to = (go, label, o = {}) => Object.assign({ verb: 'go-' + go + '-' + label.length, label, act: '', attrs: `data-go="${go}"` }, o);
  const std = (verb, go, o = {}) => Object.assign({ verb, attrs: `data-go="${go}"` }, o);
  const card = (inner, spec) => `<section class="panel card">${inner}<div class="acts">${CA.render(spec)}</div></section>`;
  /* The card after this one, so a press visibly moves on */
  const NEXT = () => card(`<div class="src">💬 Slack · Marco Ruiz · 20 min ago</div>
      <h2>Reply to Marco about the on-call rota</h2><p class="meta">He asked who covers the week of 4 January.</p>`,
    { lead: std('assign', location.hash.slice(1), { menu: { theme: 'who', items: ['helpstart'] } }),
      row: ['claude', { verb: 'book', menu: { theme: 'when', items: ['schedule', 'afterothers'] } }, { verb: 'done', menu: { theme: 'clear', items: ['park', 'waiting', 'theirs', 'letgo'] } }] });

  const S = {
    /* ---- 1. The first suggestion on a card ---- */
    't1-card': {
      step: 'suggest', when: 'Tuesday 15 December, 9:40', crumb: 'Triage', mood: 'eager',
      say: 'You meet Dana every Thursday. Things to say, not do, can wait for that, and I’ll keep the list.',
      html: () => card(`<div class="src">✉ From Ana (Finance) · yesterday</div>
        <h2>Ask Dana about the conference budget for March</h2>
        <div class="quote">“Can you check with Dana whether the March conference is in budget? We need a yes by 30 January.”</div>`,
        { line: 'This can wait for Thursday’s 1:1 with Dana. It’s a question for her, and it isn’t due before then.',
          lead: to('t1-saved', 'Save for Dana’s 1:1', { key: 'O', icon: 'talk' }),
          row: [std('assign', 't1-card', { menu: { theme: 'who', items: ['helpstart', 'claude'] } }), { verb: 'book', menu: { theme: 'when', items: ['schedule', 'afterothers'] } }, { verb: 'done', menu: { theme: 'clear', items: ['park', 'waiting', 'theirs', 'letgo'] } }] }),
    },
    't1-saved': {
      step: 'suggest', when: 'Tuesday 15 December, 9:41', crumb: 'Triage', mood: 'happy',
      say: 'Saved for your 1:1 with Dana on Thursday. I’ll bring the list up that morning.',
      undo: 't1-card', link: ['See Dana’s list', 't1-list'],
      html: NEXT,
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
      html: () => card(`<div class="src">On Dana’s list · from #hiring</div>
        <h2>${URG}Q1 hiring plan slipped two weeks</h2>
        <p>The headcount form is due Wednesday. Waiting for Thursday would be too late.</p>`,
        { lead: to('d1-draft', 'Message Dana about it', { icon: 'send' }),
          row: [to('d1-card', 'It’s a task now'), to('d1-fine', 'Thursday is fine', { key: 'S' })] }),
    },
    'd1-draft': {
      step: 'due', when: 'Tuesday 15 December, 2:11', crumb: 'Triage', mood: 'proud',
      say: 'Here’s a draft. Nothing goes to Dana until you say yes.',
      html: () => card(`<div class="src">Slack · to Dana Lee</div><h2>Message Dana about the hiring plan</h2>
        <div class="draft">Hi Dana, a heads-up before Thursday: the Q1 hiring plan slipped two weeks. The headcount form is due Wednesday, so I'll send it with the new dates unless you'd rather talk first.</div>`,
        { lead: to('d1-sent', 'Approve and send', { icon: 'send' }),
          row: [to('d1-draft', 'Ask Fuzz to change it', { key: 'R' }), to('d1-card', 'Not now', { key: 'S' })] }),
    },
    'd1-sent': {
      step: 'due', when: 'Tuesday 15 December, 2:12', crumb: 'Triage', mood: 'happy',
      say: 'Sent to Dana. It stays on Thursday’s list, in case you want to talk it through.',
      undo: 'd1-draft', html: NEXT,
    },
    'd1-fine': {
      step: 'due', when: 'Tuesday 15 December, 2:12', crumb: 'Triage', mood: 'chill',
      say: 'Okay, it stays at the top of Thursday’s list. I won’t ask about it again.',
      undo: 'd1-card', html: NEXT,
    },

    /* ---- 4. Before the 1:1 ---- */
    'p1-card': {
      step: 'before', when: 'Thursday 17 December, 9:00', crumb: 'Triage', mood: 'eager',
      say: 'Your 1:1 with Dana is at 2. Here’s the list, top first.',
      html: () => card(`<div class="src">1:1 · Dana Lee · today at 2:00 · Google Meet</div>
        <h2>Your list for Dana</h2>
        ${list(DANA)}
        <div class="add"><input placeholder="Add one for Dana" aria-label="Add one for Dana"></div>
        <div class="found"><div class="meta">I also found these. Keep the ones worth raising.</div>
          <ol class="list"><li class="item"><span class="num">·</span><span class="t">Dana is waiting on your Northwind recap<small>She asked on Monday</small></span><span>${go('p1-card', 'Keep', 'small')} ${go('p1-card', 'Skip', 'small')}</span></li></ol></div>`,
        { lead: to('p1-good', 'Looks good', { icon: 'check', hint: '↵' }),
          row: [to('x-meeting', 'Open it for the meeting'), std('schedule', 'p1-card')] }),
    },
    'p1-good': {
      step: 'before', when: 'Thursday 17 December, 9:01', crumb: 'Triage', mood: 'happy',
      say: 'Ready for 2:00. Nothing was sent to Dana. After the meeting I’ll go through it with you.',
      undo: 'p1-card', html: NEXT,
    },

    /* ---- 5. Asking to read recordings (first time) ---- */
    'r1-ask': {
      step: 'recording', when: 'Thursday 17 December, 2:35', crumb: 'Triage', mood: 'caring',
      say: 'Your 1:1 with Dana ended. If I read the Meet transcript, I can fill in what you covered.',
      html: () => card(`<div class="src">1:1 · Dana Lee · ended 2:30</div>
        <h2>Can I read the transcripts of your 1:1s?</h2>
        <dl class="perm">
          <dt>What I read</dt><dd>The transcript Google Meet saves to your Drive for a 1:1, only after it ends.</dd>
          <dt>What I keep</dt><dd>A link to the moment each thing came up, and one line on it.</dd>
          <dt>What I don’t</dt><dd>I don’t keep the transcript, and nothing goes to the other person.</dd>
        </dl>
        <p class="meta">You can change this in Settings › Sources.</p>`,
        { lead: to('r1-reading', 'Yes, for my 1:1s', { icon: 'check' }),
          row: [to('r1-reading', 'Just this one'), to('f2-card', 'Not now', { key: 'S' })] }),
    },
    'r1-reading': {
      step: 'recording', when: 'Thursday 17 December, 2:35', crumb: 'Triage', mood: 'working',
      say: 'Reading the transcript against Dana’s list. Your follow-up comes up when it’s ready.',
      html: NEXT,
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
      say: 'Saved to Dana’s history. One task is in your queue, and one is waiting on Dana.',
      undo: 'f1-changed', link: ['See Dana’s page', 'x-person-after'], html: NEXT,
    },
    'f1-done-recap': {
      step: 'followup', when: 'Thursday 17 December, 2:39', crumb: 'Triage', mood: 'proud',
      say: 'Saved to Dana’s history. Here’s the recap you asked for after each 1:1.',
      undo: 'f1-changed',
      html: () => card(`<div class="src">Slack · to Dana Lee · recaps are on in Settings</div><h2>Recap for Dana</h2>
        <div class="draft">Thanks for today. What I took away:
• Hiring plan: sending the headcount form with the new dates.
• Conference: in budget, I'll book it.
• I'll send the Northwind recap by Monday.
• You'll check the reorg timeline with Lee.</div>`,
        { lead: to('x-person-after', 'Approve and send', { icon: 'send' }),
          row: [to('f1-done-recap', 'Ask Fuzz to change it', { key: 'R' }), to('f1-done', 'Not now', { key: 'S' })] }),
    },
    'x-settings': {
      step: 'followup', when: 'Thursday 17 December', crumb: 'Settings › 1:1s', mood: 'idle',
      say: 'Recaps are off unless you turn them on.',
      html: () => `<section class="panel"><h2>1:1s</h2>
        <div class="set"><div><b>Read 1:1 transcripts from Google Meet</b><span class="meta">Fill in the follow-up from what was said. I keep a link and one line, never the transcript.</span></div><span class="tog on" role="switch" aria-checked="true"></span></div>
        <div class="set"><div><b>Draft a recap after each 1:1</b><span class="meta">After you check the follow-up, I draft a short message to the other person with what you agreed. It waits for your OK, like any draft.</span></div><span class="tog" role="switch" aria-checked="false"></span></div>
      </section>`,
    },
    'f2-card': {
      step: 'followup', when: 'Thursday 17 December, 2:36', crumb: 'Triage', mood: 'idle',
      say: 'Okay. Without the transcript I can’t fill these in. How did it go?',
      html: () => followUp(false, true),
    },
    's1-card': {
      step: 'followup', when: 'Thursday 7 January, 2:40', crumb: 'Triage', mood: 'puzzled',
      say: 'This has come up a few times. Still worth raising?',
      html: () => card(`<div class="src">On Dana’s list since 3 December</div><h2>FYI: offsite notes are up</h2>`,
        { lead: { answer: { n: 1, label: 'Keep raising it', small: 'It stays on Dana’s list, where it is.', attrs: 'data-go="x-person"' } },
          row: [{ answer: { n: 2, label: 'Let it go', attrs: 'data-go="x-person"', also: 'L' } }, std('schedule', 's1-card', { label: 'Not sure yet' })] }),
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
      say: 'Idea B as the 1:1s page: everyone you keep a list for, next 1:1 first. Open one for their page.',
      wide: true,
      html: () => `<h2 class="pagetitle">Your 1:1s</h2><div class="week">${[
        ['Priya Shah', 'Reports to you · Wednesday 10:30', [{ t: 'Promo packet: what’s still missing', urg: true }, { t: 'Feedback on the design review' }, { t: 'Her talk proposal for April' }], 3],
        ['Dana Lee', 'Your manager · Thursday 2:00', DANA.slice(0, 3), 5],
        ['Marco Ruiz', 'Peer · every other Friday · next 8 January', [{ t: 'Who owns the on-call rota?' }], 1],
        ['Jo Park', 'Mentor · no 1:1 on your calendar · next time you talk', [{ t: 'Is a staff role worth it next year?' }], 1],
      ].map(([n, r, rows, all]) => `<section class="panel"><h2>${n}</h2><div class="meta">${r}</div>
        <ol class="list">${rows.map(x => `<li class="item"><span class="num"></span><span class="t">${x.urg ? URG : ''}${x.t}</span></li>`).join('')}</ol>
        <div class="row left">${go('x-person', all > rows.length ? `Open the list (${all})` : 'Open the list', 'small')}</div></section>`).join('')}</div>`,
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
    return `<section class="panel card"><div class="src">1:1 · Dana Lee · today 2:00–2:30${blank ? '' : ' · from the Meet transcript'}</div>
      <h2>How it went with Dana</h2>
      <div>${rows.map(([x, k, lab, heard, at, unsure], i) => `<div class="fu"><span class="t">${x.urg ? URG : ''}${x.t}</span>
        ${blank ? `<button class="pick blank" data-go="f2-card">Choose…</button>` : `<button class="pick ${k === 'covered' ? 'covered' : k === 'task' ? 'task' : k === 'wait' ? 'wait' : ''}" data-go="f1-change">${i === 2 && open ? '↻ Next time ▾' : lab}</button>
        <span class="heard ${unsure ? 'unsure' : ''}">${heard}${at ? ` <a href="#">▶ ${at}</a>` : ''}</span>`}
        ${open && i === 2 ? `<div class="menu1">${['✓ Covered', '↻ Next time', '→ Task for you', '⧗ Waiting on Dana', 'Let it go'].map(l => go(l.includes('Waiting') ? 'f1-changed' : 'f1-card', l, 'small')).join('')}</div>` : ''}</div>`).join('')}</div>
      ${blank ? `<p class="meta">Pick one for each, or Not now to keep them all for next Thursday.</p>` : ''}
      <div class="acts">${CA.render(blank
        ? { lead: to('f1-done', 'Save', { icon: 'check', hint: '↵' }), row: [to('p1-card', 'Not now', { key: 'S' })] }
        : { lead: to('f1-done', 'Looks right', { icon: 'check', hint: '↵' }), row: [to('p1-card', 'Not now', { key: 'S' })] })}</div>
    </section>`;
  }

  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  function show() {
    const id = location.hash.slice(1) || 't1-card';
    const s = S[id] || S['t1-card'];
    document.body.dataset.state = id; document.body.dataset.step = s.step;
    $('when').textContent = s.when; $('crumb').textContent = s.crumb; $('say').textContent = s.say;
    $('bubtns').innerHTML = (s.undo ? `<button type="button" data-go="${s.undo}">Undo</button>` : '') + (s.link ? `<button type="button" data-go="${s.link[1]}">${s.link[0]}</button>` : '');
    $('undo').disabled = !s.undo; $('undo').dataset.go = s.undo || '';
    const bot = document.getElementById('bot'); if (bot) bot.dataset.mood = s.mood || 'idle';
    document.querySelector('.stage').classList.toggle('wide', !!s.wide);
    $('view').innerHTML = s.html();
  }
  document.addEventListener('click', e => {
    const m = e.target.closest('[data-act="more"]');
    if (m) { const menu = document.getElementById(m.dataset.menu); menu.hidden = !menu.hidden; m.setAttribute('aria-expanded', String(!menu.hidden)); return; }
    const b = e.target.closest('[data-go]'); if (b && b.dataset.go) { e.preventDefault(); location.hash = b.dataset.go; }
  });
  window.addEventListener('hashchange', show);
  window.SPIKE = { states: Object.keys(S) };
  show();
})();
