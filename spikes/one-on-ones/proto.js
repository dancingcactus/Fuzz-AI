/* Things-for-someone spike: a rough, clickable build of the moments that teach it (docs/one-on-ones.md).
   Round 3 model: things belong to a person (to discuss, you owe them, waiting on them); a recurring 1:1 is one
   way Fuzz queues them up, and Fuzz watches Slack, email and meetings for when they're done.
   Invented data: you are Sam, Dana Lee is your manager, Jo Park is a mentor with no 1:1.
   Each screen is a state in S, reached by its hash (#t1-card). Buttons with data-go move between them. */
(function () {
  const $ = id => document.getElementById(id);
  $('pwrap').innerHTML = window.FUZZ_SVG;
  const URG = '<span class="urg"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v6l3 2"/></svg>Urgent</span>';
  const go = (to, label, cls = '') => `<button type="button" class="b ${cls}" data-go="${to}">${label}</button>`;

  /* What's between you and Dana */
  const DISCUSS = [
    { t: 'Q1 hiring plan slipped two weeks', s: 'Headcount form is due Wednesday', link: '#hiring thread', urg: true },
    { t: 'Conference budget for March', s: 'Finance needs a yes by 30 January', link: 'Email from Ana (Finance)' },
    { t: 'Reorg timeline: when do teams hear?', s: 'You said it on Monday', link: null },
    { t: 'Feedback on the Northwind kickoff', s: 'Part of Northwind', link: 'Northwind' },
    { t: 'FYI: offsite notes are up', s: 'From Ravi', link: 'Offsite notes (doc)' },
  ];
  const OWE = [{ t: 'Send Dana the Q1 risks doc', s: 'Due Friday · from your 1:1 on 10 December', link: 'Task' }];
  const WAIT = [{ t: 'Dana: sign-off on the Northwind budget', s: 'Asked 9 December · I’ll check her replies', link: 'Email thread' }];

  const line = (x, o = {}) => `<li class="item${o.cls ? ' ' + o.cls : ''}${o.done ? ' done' : ''}">
    <span class="tick${o.done ? ' on' : ''}" role="checkbox" aria-checked="${!!o.done}" aria-label="${o.task ? 'Done' : 'Covered'}"></span>${o.rank ? '<span class="num"></span>' : ''}
    <span class="t">${x.urg ? URG : ''}${x.t}<small>${x.s}</small></span>${x.link ? `<a class="go" href="#">${x.link} ↗</a>` : '<span></span>'}</li>`;
  const sec = (h, rows, o = {}) => `<h3>${h}</h3><ol class="list${o.rank ? ' ranked' : ''}">${rows.map((x, i) => line(x, { rank: o.rank, task: o.task, cls: o.mark && o.mark[i], done: o.done && o.done.includes(i) })).join('')}</ol>`;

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
      say: 'Things to say, not do, can wait till you talk. I’ll keep them on Dana’s page and bring them to your 1:1.',
      html: () => card(`<div class="src">✉ From Ana (Finance) · yesterday</div>
        <h2>Ask Dana about the conference budget for March</h2>
        <div class="quote">“Can you check with Dana whether the March conference is in budget? We need a yes by 30 January.”</div>`,
        { line: 'This can wait for Thursday’s 1:1 with Dana. It’s a question for her, and it isn’t due before then.',
          lead: to('t1-saved', 'Save for Dana', { key: 'O', icon: 'talk' }),
          row: [std('assign', 't1-card', { menu: { theme: 'who', items: ['helpstart', 'claude'] } }), { verb: 'book', menu: { theme: 'when', items: ['schedule', 'afterothers'] } }, { verb: 'done', menu: { theme: 'clear', items: ['park', 'waiting', 'theirs', 'letgo'] } }] }),
    },
    't1-saved': {
      step: 'suggest', when: 'Tuesday 15 December, 9:41', crumb: 'Triage', mood: 'happy',
      say: 'Saved for Dana, for Thursday’s 1:1. I’ll bring it up that morning.',
      undo: 't1-card', link: ['See Dana’s page', 't1-list'],
      html: NEXT,
    },
    't1-list': {
      step: 'suggest', when: 'Tuesday 15 December, 9:41', crumb: 'People › Dana Lee', mood: 'idle',
      say: 'Everything between you and Dana. Tick a thing when it’s done, here or in the meeting.',
      html: () => personPage({ newAt: 1 }),
    },

    /* ---- 2. Adding from New task ---- */
    'n1-type': {
      step: 'add', when: 'Tuesday 15 December, 11:05', crumb: 'New task', mood: 'eager',
      say: 'What’s on your mind?',
      html: () => `<section class="panel"><h2>New task</h2>
        <div class="add"><input value="for Dana: reorg timeline, when do teams hear?" aria-label="New task">${go('n1-saved', 'Add <kbd>↵</kbd>', 'primary')}</div>
        <p class="meta">“for Dana:” saves a thing to discuss with her. “I owe Dana:” and “waiting on Dana:” make a task linked to her.</p></section>`,
    },
    'n1-saved': {
      step: 'add', when: 'Tuesday 15 December, 11:05', crumb: 'New task', mood: 'happy',
      say: 'That’s to discuss with Dana, so it’s on her page for Thursday, not in your queue.',
      undo: 'n1-type', link: ['Put it in my queue', 'n1-type'],
      html: () => `<section class="panel"><h2>New task</h2>
        <div class="add"><input value="" placeholder="What’s on your mind?" aria-label="New task"></div></section>`,
    },

    /* ---- 3. Due before the 1:1 ---- */
    'd1-card': {
      step: 'due', when: 'Tuesday 15 December, 2:10', crumb: 'Triage', mood: 'rushed',
      say: 'This is due Wednesday, and your 1:1 with Dana is Thursday.',
      html: () => card(`<div class="src">For Dana · to discuss · from #hiring</div>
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
      say: 'Sent to Dana. It stays on her page for Thursday, in case you want to talk it through.',
      undo: 'd1-draft', html: NEXT,
    },
    'd1-fine': {
      step: 'due', when: 'Tuesday 15 December, 2:12', crumb: 'Triage', mood: 'chill',
      say: 'Okay, it stays at the top for Thursday. I won’t ask about it again.',
      undo: 'd1-card', html: NEXT,
    },

    /* ---- 4. Before and during the 1:1 ---- */
    'p1-card': {
      step: 'before', when: 'Thursday 17 December, 9:00', crumb: 'Triage', mood: 'eager',
      say: 'Your 1:1 with Dana is at 2. Here’s what’s between you.',
      html: () => card(`<div class="src">1:1 · Dana Lee · today at 2:00 · Google Meet</div>
        <h2>For your 1:1 with Dana</h2>
        ${sec('To discuss', DISCUSS, { rank: true })}
        <div class="add"><input placeholder="Add one to discuss" aria-label="Add one to discuss"></div>
        ${sec('You owe Dana', OWE, { task: true })}
        ${sec('Waiting on Dana', WAIT, { task: true })}
        <div class="found"><div class="meta">I also found this. Keep it if it’s worth raising.</div>
          <ol class="list"><li class="item"><span class="num">·</span><span class="t">Dana asked about the offsite date, and it has no answer yet<small>Slack, Monday</small></span><span>${go('p1-card', 'Keep', 'small')} ${go('p1-card', 'Skip', 'small')}</span></li></ol></div>`,
        { lead: to('p1-good', 'Looks good', { icon: 'check', hint: '↵' }),
          row: [to('m1-meeting', 'Open it for the meeting'), std('schedule', 'p1-card')] }),
    },
    'p1-good': {
      step: 'before', when: 'Thursday 17 December, 9:01', crumb: 'Triage', mood: 'happy',
      say: 'Ready for 2:00. Nothing was sent to Dana. Tick things off as you go, if you like.',
      undo: 'p1-card', link: ['Open it for the meeting', 'm1-meeting'], html: NEXT,
    },
    'm1-meeting': {
      step: 'before', when: 'Thursday 17 December, 2:00', crumb: 'People › Dana Lee › In the 1:1', mood: 'chill',
      say: 'Tick a thing when you’ve covered it. I’ll check the rest afterwards.',
      html: () => meeting([]),
    },
    'm1-ticked': {
      step: 'before', when: 'Thursday 17 December, 2:12', crumb: 'People › Dana Lee › In the 1:1', mood: 'happy',
      say: 'Covered: hiring plan, conference budget.',
      undo: 'm1-meeting', html: () => meeting([0, 1]),
    },

    /* ---- 5. Asking to read recordings (first time) ---- */
    'r1-ask': {
      step: 'recording', when: 'Thursday 17 December, 2:35', crumb: 'Triage', mood: 'caring',
      say: 'Your 1:1 with Dana ended. If I read the Meet transcript, I can fill in the rest.',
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
      say: 'Reading the transcript against what’s between you and Dana. The follow-up comes up when it’s ready.',
      html: NEXT,
    },

    /* ---- 6. The follow-up ---- */
    'f1-card': {
      step: 'followup', when: 'Thursday 17 December, 2:37', crumb: 'Triage', mood: 'proud',
      say: 'Here’s what I heard. If one’s wrong, tap it to change it.',
      html: () => followUp(false),
    },
    'f1-change': {
      step: 'followup', when: 'Thursday 17 December, 2:38', crumb: 'Triage', mood: 'idle',
      say: 'What happened with the reorg timeline?',
      html: () => followUp(true),
    },
    'f1-changed': {
      step: 'followup', when: 'Thursday 17 December, 2:38', crumb: 'Triage', mood: 'happy',
      say: 'Got it: you’re waiting on Dana for the reorg timeline. I’ll watch for it.',
      undo: 'f1-card', html: () => followUp(false, false, true),
    },
    'f1-done': {
      step: 'followup', when: 'Thursday 17 December, 2:39', crumb: 'Triage', mood: 'happy',
      say: 'Saved to Dana’s page. One new thing you owe her, and one you’re waiting on.',
      undo: 'f1-changed', link: ['See Dana’s page', 'x-person-after'], html: NEXT,
    },
    'f1-done-recap': {
      step: 'followup', when: 'Thursday 17 December, 2:39', crumb: 'Triage', mood: 'proud',
      say: 'Saved to Dana’s page. Here’s the recap you asked for after each 1:1.',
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
      step: 'followup', when: 'Thursday 17 December', crumb: 'Settings › People', mood: 'idle',
      say: 'Recaps are off unless you turn them on.',
      html: () => `<section class="panel"><h2>People</h2>
        <div class="set"><div><b>Read 1:1 transcripts from Google Meet</b><span class="meta">Fill in the follow-up from what was said. I keep a link and one line, never the transcript.</span></div><span class="tog on" role="switch" aria-checked="true"></span></div>
        <div class="set"><div><b>Watch for things being done</b><span class="meta">In Slack, email and meeting transcripts you’ve said yes to. I ask before closing anything.</span></div><span class="tog on" role="switch" aria-checked="true"></span></div>
        <div class="set"><div><b>Draft a recap after each 1:1</b><span class="meta">After you check the follow-up, I draft a short message to the other person with what you agreed. It waits for your OK, like any draft.</span></div><span class="tog" role="switch" aria-checked="false"></span></div>
      </section>`,
    },
    'f2-card': {
      step: 'followup', when: 'Thursday 17 December, 2:36', crumb: 'Triage', mood: 'idle',
      say: 'Okay. Without the transcript I only know what you ticked. How did the rest go?',
      html: () => followUp(false, true),
    },
    's1-card': {
      step: 'followup', when: 'Thursday 7 January, 2:40', crumb: 'Triage', mood: 'puzzled',
      say: 'This has come up a few times. Still worth raising?',
      html: () => card(`<div class="src">For Dana · to discuss since 3 December</div><h2>FYI: offsite notes are up</h2>`,
        { lead: { answer: { n: 1, label: 'Keep raising it', small: 'It stays on Dana’s page, where it is.', attrs: 'data-go="x-person"' } },
          row: [{ answer: { n: 2, label: 'Let it go', attrs: 'data-go="x-person"', also: 'L' } }, std('schedule', 's1-card', { label: 'Not sure yet' })] }),
    },

    /* ---- 7. Watching for done ---- */
    'w1-card': {
      step: 'watch', when: 'Tuesday 22 December, 10:15', crumb: 'Triage', mood: 'proud',
      say: 'I think these are done. Check me before I close them.',
      html: () => card(`<div class="src">For Dana · seen in Slack and email</div><h2>Looks done with Dana</h2>
        <div>${[
          ['You owe Dana', 'Send Dana the Northwind recap', 'You sent it in Slack on Monday at 4:10.', 'Slack message'],
          ['Waiting on Dana', 'Reorg timeline: when do teams hear?', 'She replied by email this morning: teams hear on 11 January.', 'Email from Dana'],
        ].map(([k, t, seen, link]) => `<div class="fu"><span class="t"><span class="kind">${k}</span>${t}</span>
          <button class="pick covered" data-go="w1-card">✓ Done <span class="chev">▾</span></button>
          <span class="heard">${seen} <a href="#">${link} ↗</a></span></div>`).join('')}</div>`,
        { lead: to('w1-done', 'Looks right', { icon: 'check', hint: '↵' }), row: [to('w1-card', 'Not now', { key: 'S' })] }),
    },
    'w1-done': {
      step: 'watch', when: 'Tuesday 22 December, 10:16', crumb: 'Triage', mood: 'happy',
      say: 'Closed both, with links to where I saw them.',
      undo: 'w1-card', link: ['See Dana’s page', 'x-person-after'], html: NEXT,
    },
    'j1-card': {
      step: 'watch', when: 'Monday 4 January, 9:30', crumb: 'Triage', mood: 'caring',
      say: 'You have three things for Jo, and no 1:1 to raise them in.',
      html: () => card(`<div class="src">For Jo Park · no 1:1 on your calendar</div><h2>Send Jo what’s been waiting?</h2>
        <ol class="list">${JO.map(x => `<li class="item"><span class="num">·</span><span class="t">${x.t}<small>${x.s}</small></span><span></span></li>`).join('')}</ol>`,
        { line: 'I’ll only ask this once. They stay on Jo’s page either way.',
          lead: to('j1-draft', 'Draft a message to Jo', { icon: 'send' }), row: [to('x-jo', 'Not now', { key: 'S' })] }),
    },

    /* ---- 8. Where it lives ---- */
    'x-person': {
      step: 'ideas', when: 'Tuesday 15 December', crumb: 'People › Dana Lee', mood: 'idle',
      say: 'Everything between you and Dana, with what you’ve closed underneath.',
      html: () => personPage({}),
    },
    'x-person-after': {
      step: 'ideas', when: 'Thursday 17 December, 2:41', crumb: 'People › Dana Lee', mood: 'happy',
      say: 'After the 1:1: what you covered moves to History, with links to the moment.',
      html: () => personPage({ after: true }),
    },
    'x-jo': {
      step: 'ideas', when: 'Monday 4 January', crumb: 'People › Jo Park', mood: 'idle',
      say: 'No 1:1 with Jo, so these wait for next time you talk.',
      html: () => `<section class="panel"><div class="phead"><div class="avatar">JP</div><div><h2 style="margin:0">Jo Park</h2><div class="meta">Mentor · no 1:1 on your calendar · next time you talk</div></div></div>
        <h3 class="big3">Things for Jo</h3>${sec('To discuss', JO, { rank: true })}${sec('You owe Jo', [{ t: 'Send Jo your promo doc draft', s: 'You offered on 2 December', link: 'Doc' }], { task: true })}</section>`,
    },
    'x-week': {
      step: 'ideas', when: 'Tuesday 15 December', crumb: 'Your 1:1s', mood: 'idle',
      say: 'Everyone you have things with, next 1:1 first. Open one for their page.',
      wide: true,
      html: () => `<h2 class="pagetitle">Your 1:1s</h2><div class="week">${[
        ['Priya Shah', 'Reports to you · Wednesday 10:30', [{ t: 'Promo packet: what’s still missing', urg: true }, { t: 'Feedback on the design review' }, { t: 'Her talk proposal for April' }], '3 to discuss · you owe 1'],
        ['Dana Lee', 'Your manager · Thursday 2:00', DISCUSS.slice(0, 3), '5 to discuss · you owe 1 · waiting on 1'],
        ['Marco Ruiz', 'Peer · every other Friday · next 8 January', [{ t: 'Who owns the on-call rota?' }], '1 to discuss'],
        ['Jo Park', 'Mentor · no 1:1 · next time you talk', JO.slice(0, 2), '3 to discuss · you owe 1'],
      ].map(([n, r, rows, all]) => `<section class="panel"><h2>${n}</h2><div class="meta">${r}</div>
        <ol class="list">${rows.map(x => `<li class="item"><span class="num">·</span><span class="t">${x.urg ? URG : ''}${x.t}</span></li>`).join('')}</ol>
        <div class="row left">${go(n === 'Jo Park' ? 'x-jo' : 'x-person', 'Open', 'small')}<span class="meta">${all}</span></div></section>`).join('')}</div>`,
    },
  };
  const JO = [
    { t: 'Is a staff role worth it next year?', s: 'You said it on 30 November' },
    { t: 'Her take on the platform team reorg', s: 'From the all-hands' },
    { t: 'Thanks for the intro to Ravi', s: 'From your email with Ravi' },
  ];
  S['j1-draft'] = { step: 'watch', when: 'Monday 4 January, 9:31', crumb: 'Triage', mood: 'proud',
    say: 'Here’s a draft. Nothing goes to Jo until you say yes.',
    html: () => card(`<div class="src">Email · to Jo Park</div><h2>Message Jo</h2><div class="draft">Hi Jo, a few things I've been meaning to ask you:
• Is a staff role worth going for next year?
• What do you make of the platform team reorg?
And thanks again for the intro to Ravi. Coffee soon?</div>`,
      { lead: to('x-jo', 'Approve and send', { icon: 'send' }), row: [to('j1-draft', 'Ask Fuzz to change it', { key: 'R' }), to('x-jo', 'Not now', { key: 'S' })] }) };

  function meeting(done) {
    return `<section class="panel big"><div class="src">1:1 · Dana Lee · now</div>
      ${sec('To discuss', DISCUSS, { rank: true, done })}
      ${sec('You owe Dana', OWE, { task: true })}${sec('Waiting on Dana', WAIT, { task: true })}
      <div class="row left">${go('m1-ticked', 'Tick the first two', 'small')}${go('p1-card', 'Back', 'small')}</div></section>`;
  }

  function personPage({ newAt = -1, after = false }) {
    const disc = after ? [DISCUSS[2], DISCUSS[4], { t: 'Northwind recap: did it land?', s: 'Added by Fuzz from the 1:1', link: null }] : DISCUSS;
    const owe = after ? [OWE[0], { t: 'Send Dana the Northwind recap', s: 'By Monday · from your 1:1 today', link: '▶ 14:20' }] : OWE;
    const wait = after ? [WAIT[0], { t: 'Dana: reorg timeline, she’ll check with Lee', s: 'From your 1:1 today', link: '▶ 18:02' }] : WAIT;
    return `<section class="panel">
      <div class="phead"><div class="avatar">DL</div><div><h2 style="margin:0">Dana Lee</h2><div class="meta">Your manager · 1:1 every Thursday at 2:00 · next: ${after ? 'Thursday 24 December' : 'Thursday 17 December'} · ${go('m1-meeting', 'Open for the meeting', 'small')}</div></div></div>
      <h3 class="big3">Things for Dana</h3>
      <div class="add"><input placeholder="Add something for Dana" aria-label="Add something for Dana"></div>
      ${sec('To discuss', disc, { rank: true, mark: newAt >= 0 ? { [newAt]: 'new' } : {} })}
      ${sec('You owe Dana', owe, { task: true, mark: after ? { 1: 'new' } : {} })}
      ${sec('Waiting on Dana', wait, { task: true, mark: after ? { 1: 'new' } : {} })}
      <div class="hist"><h3>History</h3>
        ${after ? `<details open><summary>1:1 · Thursday 17 December</summary><ul>
          <li>✓ Q1 hiring plan slipped: sending the form with new dates. <a href="#">▶ 3:10</a></li>
          <li>✓ Conference budget: it’s in budget. <a href="#">▶ 9:45</a></li></ul></details>` : ''}
        <details${after ? '' : ' open'}><summary>1:1 · Thursday 10 December</summary><ul>
          <li>✓ Promo packet timing: due end of January. <a href="#">▶ 6:30</a></li>
          <li>✓ You sent Dana the Q4 numbers. <a href="#">Slack ↗</a></li></ul></details>
        <details><summary>1:1 · Thursday 3 December</summary></details>
      </div></section>`;
  }

  function followUp(open, blank, changed) {
    const T = { covered: '✓ Covered', done: '✓ Done', next: '↻ Next time', owe: '→ You owe Dana', wait: '⧗ Waiting on Dana' };
    const rows = [
      [DISCUSS[0], 'covered', 'You ticked it. I heard: sending the form with the new dates.', '3:10'],
      [DISCUSS[1], 'covered', 'You ticked it. I heard: it’s in budget.', '9:45'],
      changed ? [DISCUSS[2], 'wait', 'You changed this: Dana will check with Lee.', '18:02']
        : [DISCUSS[2], 'next', 'I think this came up, but nothing was settled.', '18:02', true],
      [DISCUSS[3], 'owe', 'You said you’d send the Northwind recap by Monday.', '14:20'],
      [DISCUSS[4], 'next', 'It didn’t come up.', null],
      [Object.assign({ kind: 'You owe Dana' }, OWE[0]), 'next', 'Not mentioned. Still due Friday.', null],
    ];
    const pick = (k, i) => blank && i > 1
      ? `<button class="pick blank" data-go="f2-card">Choose <span class="chev">▾</span></button>`
      : `<button class="pick ${k}" data-go="${i === 2 && !open ? 'f1-change' : 'f1-card'}" aria-haspopup="menu">${T[k]} <span class="chev">▾</span></button>`;
    return `<section class="panel card"><div class="src">1:1 · Dana Lee · today 2:00–2:30${blank ? '' : ' · from the Meet transcript and your ticks'}</div>
      <h2>How it went with Dana</h2>
      <div>${rows.map(([x, k, heard, at, unsure], i) => `<div class="fu"><span class="t">${x.kind ? `<span class="kind">${x.kind}</span>` : ''}${x.urg ? URG : ''}${x.t}</span>
        ${pick(k, i)}
        <span class="heard ${unsure ? 'unsure' : ''}">${blank ? (i < 2 ? 'You ticked it in the meeting.' : '') : heard}${at && !blank ? ` <a href="#">▶ ${at}</a>` : ''}</span>
        ${open && i === 2 ? `<div class="menu1" role="menu">${['✓ Covered', '↻ Next time', '→ You owe Dana', '⧗ Waiting on Dana', 'Let it go'].map(l => go(l.includes('Waiting') ? 'f1-changed' : 'f1-card', l, 'small')).join('')}</div>` : ''}</div>`).join('')}</div>
      ${blank ? `<p class="meta">Pick one for each, or Not now to keep them for next Thursday.</p>` : ''}
      <div class="acts">${CA.render(blank
        ? { lead: to('f1-done', 'Save', { icon: 'check', hint: '↵' }), row: [to('p1-card', 'Not now', { key: 'S' })] }
        : { lead: to('f1-done', 'Looks right', { icon: 'check', hint: '↵' }), row: [to('p1-card', 'Not now', { key: 'S' })] })}</div>
    </section>`;
  }

  function show() {
    const id = location.hash.slice(1) || 't1-card';
    const s = S[id] || S['t1-card'];
    document.body.dataset.state = id; document.body.dataset.step = s.step;
    $('when').textContent = s.when; $('crumb').textContent = s.crumb; $('say').textContent = s.say;
    /* Undo lives in the header only (storyboard round 2); Fuzz's line may carry one link onward */
    $('bubtns').innerHTML = s.link ? `<button type="button" data-go="${s.link[1]}">${s.link[0]}</button>` : '';
    $('undo').disabled = !s.undo; $('undo').dataset.go = s.undo || '';
    $('undo').classList.toggle('fresh', !!s.undo);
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
