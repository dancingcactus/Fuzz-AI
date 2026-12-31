/* Live mode: the same screens, driven by the Fuzz core (`fuzz serve`) instead of the demo data.
   Open the link `fuzz serve` prints (http://127.0.0.1:8765/?token=…) once; the token is kept in this
   browser. When the core serves the page, js/account.js asks who's using it (Me or Demo) until one is
   picked; the pick is remembered. A page the core doesn't serve runs the demo.

   How it fits on the demo's Store:
   - Store keeps its in-memory model, so the views stay synchronous. Each decision still changes it at
     once (the card leaves, Fuzz reacts) and is also sent to the core, one write at a time, in order.
   - The core is the truth. After every write, and whenever its event stream says something changed
     (Fuzz worked, a draft is ready, the CLI did something), Store is brought in line with GET /tasks
     and GET /cards. A refresh never jumps the card you are looking at.
   - Undo is the core's: each change remembers its undo group and POST /undo reverses just that one.
   - Assigning a task starts the executor for it (POST /engine/run), so Fuzz starts right away. */
(function () {
  var KEY = 'fuzz.token', WHO = 'fuzz.account', NOTE = 'fuzz.account.note';
  var token = null, on = false, quiet = 0, gen = 0, pending = 0, chain = Promise.resolve(), recording = null;
  var unpin = false, extra = null, syncing = false, again = false, syncTimer = 0, detail = {}, sig = '', undoBlocked = {}, lastId = 0, said = {};
  var base = {}, listeners = [], served = false, collected = null;

  var STATE = { merged: 'resolved' };   /* the core's states are the UI's, except a merged task */
  var VIA = { email: 'Email', slack: 'Slack', calendar: 'Calendar invite', nudge: 'The same thread' };
  var ROLE = { origin: 'Source', update: 'Update', context: 'Context', attachment: 'File', output: 'Saved file', link: 'Link', person: 'Person', artifact: 'Fuzz made' };

  /* ---------- Talking to the core ---------- */
  function readToken() {
    var m = /[?&]token=([^&#]+)/.exec(location.search);
    if (m) {
      token = decodeURIComponent(m[1]);
      try { localStorage.setItem(KEY, token); localStorage.setItem(WHO, 'me'); } catch (e) {}
      var q = location.search.replace(/([?&])token=[^&#]*&?/, '$1').replace(/[?&]$/, '');
      history.replaceState(null, '', location.pathname + q + location.hash);
      return token;
    }
    try { token = localStorage.getItem(KEY); } catch (e) { token = null; }
    return token;
  }
  function forget() { try { localStorage.removeItem(KEY); } catch (e) {} token = null; }
  function who() { try { return localStorage.getItem(WHO); } catch (e) { return null; } }
  function pick(v) { try { if (v) localStorage.setItem(WHO, v); else localStorage.removeItem(WHO); } catch (e) {} }
  /* Back to the account screen, with a line saying why */
  function signOut(note) {
    pick(null);
    try { if (note) sessionStorage.setItem(NOTE, note); } catch (e) {}
    location.reload();
  }
  function takeNote() {
    try { var n = sessionStorage.getItem(NOTE); sessionStorage.removeItem(NOTE); return n; } catch (e) { return null; }
  }

  /* A file opens in the viewer, in a new tab (artifact.html), which reads it with this browser's token */
  function fileUrl(sid) { return 'artifact.html?id=' + sid; }
  /* A source's link opens where it lives (the email, the Slack thread), but only a web address */
  function webUrl(link) { return /^https?:\/\//i.test(link || '') ? link : null; }
  function api(method, path, body) {
    var o = { method: method, headers: { Authorization: 'Bearer ' + token } };
    if (body !== undefined) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(body); }
    return fetch(path, o).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) { var e = new Error(j.error || ('HTTP ' + r.status)); e.status = r.status; e.field = j.field; throw e; }
        return j;
      });
    });
  }

  /* Writes go one at a time, in the order you made them. A failed write says why, about which task, and
     puts the screen back the way the core has it. It stays on screen until you dismiss it, since the
     card coming back on its own is otherwise all you'd see. */
  function failed(e, title) {
    var what = title ? 'Your change to “' + title + '” didn’t go through' : 'That didn’t go through';
    if (e instanceof TypeError) return what + ': Fuzz’s server isn’t answering. Check that fuzz serve is running, then try again.';
    if (e.status === 404 && /^No route /.test(e.message)) return what + ': Fuzz’s server is running older code than this page. Restart fuzz serve, then try again.';
    return what + ': ' + e.message.replace(/\.?$/, '.') + ' It’s back the way Fuzz has it.';
  }
  function write(fn, title) {
    pending++;
    var p = chain.then(fn);
    chain = p.catch(function (e) {
      Say.tell(failed(e, title), { stay: true });
      console.error('[fuzz live]', e);
    }).then(function () { pending--; soon(0); });
    if (recording) recording.push(p);
    return p;
  }
  /* A task waiting on a permission card can't be claimed, so starting a run for it only spends credits */
  function kick(it) { return it.needsPermission ? null : run(it.coreId); }
  function run(tid) {
    return api('POST', '/engine/run', { role: 'executor', task_id: tid }).catch(function (e) {
      if (!said.engine) { said.engine = true; Say.tell('Fuzz can’t start work yet: ' + e.message + ' Run `fuzz doctor` to check.'); }
    });
  }

  /* A session in Terminal, started on the task. Off a Mac the core writes the script but can't open it. */
  function openSession(it) {
    return api('POST', '/tasks/' + it.coreId + '/open').then(function (r) {
      if (!r.opened) Say.tell('To start working on “' + it.title + '” in ' + r.label + ', run ' + r.script + ' in a terminal.', { stay: true });
      return r;
    });
  }

  /* Answer the task's open card when it offers this option; otherwise act on the task directly
     (from Lineup there is often no card). */
  function decide(it, option, value, action, body) {
    var cardId = it.cardId, opts = it.cardOptions || [], tid = it.coreId;
    var note = it.noteAlong; delete it.noteAlong;   /* a card about no task: what you typed for Fuzz goes with the answer */
    return function () {
      /* the last card of a group comes back with Fuzz's plan for it ("Got all 4. …"), for Triage to say */
      if (cardId && opts.indexOf(option) > -1) return api('POST', '/cards/' + cardId + '/answer', Object.assign({ option: option }, value === undefined ? {} : { value: value }, note ? { note: note } : {}))
        .then(function (r) { if (r && r.collected) collected = r.collected; return r; });
      if (!action) throw new Error('This card can’t do that any more. Refresh the page.');
      return api('POST', '/tasks/' + tid + '/' + action, body || {});
    };
  }
  /* A draft you changed is saved as an edit first, so what you approve is what goes out. */
  function editFirst(it, text) {
    var cardId = it.cardId, changed = text != null && text !== it.draft;
    return function () { return changed && cardId ? api('POST', '/cards/' + cardId + '/answer', { option: 'edit', value: text }) : null; };
  }
  function then() { var fns = arguments; return function () { var p = Promise.resolve(); Array.prototype.forEach.call(fns, function (f) { p = p.then(f); }); return p; }; }

  /* ---------- From the core's shapes to the demo's ---------- */
  function ts(s) { var t = s ? Date.parse(s) : NaN; return isNaN(t) ? null : t; }
  function ago(s) {
    var t = ts(s); if (!t) return '';
    var m = (Date.now() - t) / 60000;
    if (m < 2) return 'Just now';
    if (m < 60) return Math.round(m) + ' minutes';
    if (m < 120) return '1 hour';
    if (m < 1440) return Math.round(m / 60) + ' hours';
    if (m < 2880) return '1 day';
    return Math.round(m / 1440) + ' days';
  }
  function agoText(s) { var a = ago(s); return !a ? '' : a === 'Just now' ? a : a + ' ago'; }
  function clockOf(s) {
    var t = ts(s); if (!t) return '';
    var d = new Date(t), now = new Date(), y = new Date(); y.setDate(now.getDate() - 1);
    var time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return time;
    if (d.toDateString() === y.toDateString()) return 'Yesterday';
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }
  /* A source's own time, to the minute: "Today, 9:14 AM", "Oct 27, 4:12 PM" */
  function stampOf(s) {
    var t = ts(s); if (!t) return '';
    var d = new Date(t), now = new Date(), y = new Date(); y.setDate(now.getDate() - 1);
    var time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return 'Today, ' + time;
    if (d.toDateString() === y.toDateString()) return 'Yesterday, ' + time;
    return d.toLocaleDateString([], d.getFullYear() === now.getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' }) + ', ' + time;
  }
  function whenText(fire) {
    var t = ts(fire); if (!t) return 'when you’re back at your desk';
    /* Human terms first: later this week reads as "Friday afternoon", not a date and a minute */
    var d = new Date(t), now = new Date(), day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var days = Math.floor((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - day0) / 864e5);
    if (days >= 2 && days < 7) return d.toLocaleDateString(undefined, { weekday: 'long' }) + ' ' + (d.getHours() < 12 ? 'morning' : d.getHours() < 17 ? 'afternoon' : 'evening');
    if (days >= 7) return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    return Sched.hint({ anchor: {}, fire_at: new Date(t).toISOString() }).replace(/^Today, /, 'today at ').replace(/^Tomorrow, /, 'tomorrow at ');
  }
  /* The brief is Markdown; the finding on the card shows it as plain lines, the Context tab as Markdown */
  function lines(md) {
    return (md || '').split('\n').map(function (l) { return l.replace(/^\s*(#+|>|[-*]\s*(\[[ xX]\])?|\d+\.)\s*/, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*|__|`/g, '').trim(); }).filter(function (l) { return l && !/^(```|~~~|[-*_]{3,})/.test(l); });
  }
  function brief(md) { var l = lines(md), s = l.join(' '); return s.length > 320 ? s.slice(0, 317) + '…' : s; }
  /* A brief too long for the finding gets the Context tab, and the finding says what Fuzz did or found
     instead: the summary it wrote, or for an older task its latest research or action step */
  function fullBrief(md) { return lines(md).length > 1 || brief(md).length > 316; }
  function finding(t) {
    if (t.summary) return t.summary;
    if (!fullBrief(t.context_md)) return brief(t.context_md) || null;
    var step = (t.log || []).filter(function (l) { return l.type === 'task.step' && l.kind !== 'guidance'; })[0];
    return step ? step.text : null;
  }

  /* Question and approval cards that aren't about routing a task: the views draw them as an "entity"
     card with up to three answers. which -> the core's option. */
  var QUESTION = {
    is_task: { primary: ['mine', 'Yes, it’s mine'], secondary: ['not_task', 'Not a task'], third: ['someone_else', 'Someone else’s'], dismissed: 'not_task' },
    entity_person: { primary: ['same', 'Same person'], secondary: ['different', 'Different people'], dismissed: 'not_sure' },
    entity_term: { primary: ['define', 'Save definition'], dismissed: 'not_sure', note: true },
    duplicate: { primary: ['merge', 'Merge'], secondary: ['keep_separate', 'Keep separate'], dismissed: 'not_sure' },
    permission: { primary: ['allow_once', 'Allow once'], secondary: ['always_allow', 'Always allow'], third: ['deny', 'Don’t allow'], dismissed: 'deny' },
    /* Fuzz missed this: the message it found for an ask you told it about */
    missed: { primary: ['yes', 'That’s the one'], secondary: ['not_quite', 'Not that one'], third: ['skip', 'Keep it as I wrote it'], dismissed: 'skip' }
  };
  var MISSED_FROM = { email: 'Email', slack: 'Slack', meeting: 'Meeting' };

  /* Fuzz's memory asks about people, words, decisions and facts that disagree: cards with no task */
  var MEMORY_KINDS = FuzzVocab.memoryKinds;   /* js/vocab.js, from the core */
  /* Fuzz checking its own work, a few a week: drawn like memory's cards, with no task */
  var CHECK_KINDS = FuzzVocab.checkKinds || [];

  /* Memory's events, from the stream: the ask box's answers. Each taken once (the stream replays the log when
     it connects). */
  var askWaiting = {}, memSaid = {};
  function memoryEvent(e) {
    if (!e || memSaid[e.id]) return;
    memSaid[e.id] = true;
    var d = e.data || {};
    if (e.type === 'memory.answered') {
      var w = askWaiting[d.ask_id];
      if (w) { delete askWaiting[d.ask_id]; w(d); }
    }
  }

  /* The onboarding's "find your asks" task asks one card per source: reading only, so Yes or No */
  var KICKOFF_ASK = { primary: ['always_allow', 'Yes, read it'], secondary: ['deny', 'Not this one'], dismissed: 'deny' };
  function isKickoff(c) { return c.kind === 'permission' && !!(c.payload && c.payload.kickoff); }

  /* How a draft goes out: "Email", or "Email reply in “Eurobet - Go fwd Strategy”" when it answers a source */
  function via(d, t) {
    var how = VIA[(d.kind || '').split('.')[0]] || 'Its own app';
    var src = d.reply_to && (t.sources || []).filter(function (s) { return s.id === d.reply_to; })[0];
    if (!src) return how;
    return (d.kind === 'email.reply' ? 'Email reply' : how) + (src.title ? ' in “' + src.title + '”' : '');
  }

  /* Who or where a draft goes, and how. A wiki draft goes to a page, not a person: verb says what
     approving does (create, edit, comment), change is Fuzz's one line on what an edit changes. */
  var WIKI_VERB = { 'wiki.create': 'create', 'wiki.update': 'edit', 'wiki.comment': 'comment' };
  var WIKI_VIA = { create: 'Wiki, new page', edit: 'Wiki, edits the page', comment: 'Wiki comment' };
  function sendToOf(d, t) {
    if (!d || d.kind === 'note') return null;
    var verb = WIKI_VERB[d.kind];
    if (!verb) return { to: d.target || 'its recipient', via: via(d, t) };
    var m = d.meta;
    if (typeof m === 'string') { try { m = JSON.parse(m); } catch (e) { m = null; } }
    var page = (m && m.page) || {};
    return { to: (verb === 'create' ? page.title : '') || d.target || page.title || 'the page', via: WIKI_VIA[verb],
      verb: verb, where: verb === 'create' ? page.parent || d.target || '' : '', change: page.change || '', link: page.link || '' };
  }

  /* The last "Where I left off: …" in a task's notes (Pause, or Done for now in Deep Work) */
  function leftOffOf(notes) {
    var m = String(notes || '').match(/Where I left off: (.+)/g);
    return m ? m[m.length - 1].replace('Where I left off: ', '').trim() : '';
  }

  function toItem(t, c, it) {
    it = it || {};
    var tags = t.variant_tags || [], src = (t.sources || []).filter(function (s) { return !s.withdrawn && s.role !== 'ignored'; });
    var origin = src.filter(function (s) { return s.role === 'origin'; })[0];
    var draft = (c && c.draft) || (t.drafts || []).filter(function (d) { return d.status === 'pending' || d.status === 'approved'; })[0] || null;
    var state = STATE[t.state] || t.state;
    var f = {
      id: 't' + t.id, coreId: t.id, kind: 'task', state: state, title: t.title || t.ask || 'Untitled',
      source: origin ? (origin.title || 'Found by Fuzz') : tags.indexOf('gets_in_the_way') > -1 ? 'A question from Fuzz' : tags.indexOf('kickoff') > -1 || tags.indexOf('triage_time') > -1 ? 'A task for Fuzz' : 'Captured by you', who: '',
      age: ago(t.created_at) || 'Just now', stage: tags.indexOf('stale') > -1 ? 'stale' : 'fresh',
      mins: t.effort_mins || 5, energy: t.energy || 'normal',
      /* its categories from the core (priority.py), and its estimate for momentum: 15 minutes when there's none */
      cats: c && c.categories ? c.categories : null, estMins: t.effort_mins || 15, checkinHold: tags.indexOf('checkin_hold') > -1,
      incoming: t.reason || (t.ask && t.ask !== t.title ? t.ask : origin ? '' : 'You captured this.'),
      ask: ((tags.indexOf('review') > -1 || tags.indexOf('check_back') > -1) && t.reason) || (c && c.prompt) || t.question || 'What should happen to this?',
      hint: tags.indexOf('triage_time') > -1 ? 'Put 30 minutes of Triage time on your calendar, every working day.' : '', instr: it.instr && it.coreId === t.id ? it.instr : '',
      aiHeading: 'What Fuzz found', aiNote: finding(t),
      context: [], contextMd: fullBrief(t.context_md) ? t.context_md : '',
      log: (t.log || []).map(function (l) { return { kind: l.kind, time: clockOf(l.ts), text: l.text }; }),
      sources: src.map(function (s) { return { id: s.id, mine: s.role === 'attachment' && !!s.has_file, type: ROLE[s.role] || 'Source', title: s.title || '', quote: s.quote || '', when: stampOf(s.ts), at: s.ts || '', url: (s.role === 'output' || s.role === 'attachment') && s.has_file ? fileUrl(s.id) : webUrl(s.link) }; }),
      people: (t.people || []).map(function (p) { return { name: p.name, email: p.email || '', did: p.contributions.map(function (c) { return { text: c.text, via: c.via || '', quote: c.quote || '', when: stampOf(c.ts), at: c.ts || '', url: webUrl(c.link) }; }) }; }),
      conversation: [], code: [],
      handedBack: tags.indexOf('handed_back') > -1 && state === 'triage',
      result: tags.indexOf('result') > -1 && state === 'triage',
      askBack: tags.indexOf('handed_back') > -1 ? t.question : null,
      /* a handback's answers, or the ones Fuzz offered for a gathered question: numbered answers on the card */
      quick: t.quick_answers && t.quick_answers.length ? t.quick_answers : null,
      updated: tags.indexOf('returning') > -1 || tags.indexOf('reopened') > -1 || tags.indexOf('woke') > -1,
      woke: tags.indexOf('woke') > -1, gathering: tags.indexOf('gather') > -1, kickoff: tags.indexOf('kickoff') > -1 || tags.indexOf('triage_time') > -1,
      ttime: tags.indexOf('triage_time') > -1,   /* Triage time: its times are the choices, each a numbered button */
      askOnly: tags.indexOf('triage_time') > -1 || tags.indexOf('gets_in_the_way') > -1,   /* the answers are the whole choice */
      blockerQ: tags.indexOf('gets_in_the_way') > -1,   /* "What usually gets in your way?": the sitting holds it until the wait */
      /* A parked task back to ask if you still want it; after a few keeps the card leans toward letting go */
      review: tags.indexOf('review') > -1 && state === 'triage', leansGo: !!(c && c.suggested === 'drop'),
      /* A waiting task back to ask if they got back to you; and one you said was someone else's */
      checkBack: tags.indexOf('check_back') > -1 && state === 'triage', theirs: tags.indexOf('theirs') > -1,
      /* A task you keep giving a new time, back to ask what's in the way */
      putOff: tags.indexOf('put_off') > -1 && state === 'triage',
      isNew: state === 'triage' && !origin && (Date.now() - (ts(t.created_at) || 0)) < 10 * 60000 && !(t.log || []).some(function (l) { return l.actor && l.actor.indexOf('fuzz') === 0; }),
      dueAt: null, due: null,
      waitingOn: t.waiting_on || 'Someone', waitedFor: ago(t.state_changed_at),
      nextCheck: t.state === 'waiting' && t.schedule_fire_at ? whenText(t.schedule_fire_at) : '',
      doneAgo: agoText(t.state_changed_at), parkedAgo: agoText(t.state_changed_at), changedAt: ts(t.state_changed_at) || 0,
      draft: draft ? draft.body : null, draftId: draft ? draft.id : null,
      afterApprove: (c && c.after_approve) || null, guessed: draft && c && c.payload && (c.payload.guessed || []).length ? c.reason : null, prep: !!(draft && draft.kind === 'note' && draft.final === 0),
      sendTo: sendToOf(draft, t),
      steps: t.steps_used || 0, needsPermission: tags.indexOf('needs_permission') > -1,
      cardId: c ? c.id : null, cardKind: c ? c.kind : null, cardOptions: c ? c.options : [], settles: c ? c.settles || null : null,
      scheduleOptions: c && c.schedule_options && c.schedule_options.length ? c.schedule_options : null,
      /* a late ask from a thread whose reply is waiting for your OK: it can join that reply */
      /* a thing to say to someone, not do: Fuzz suggests Save for Dana as the lead (docs/one-on-ones.md, 2) */
      saveSuggest: c && c.payload && c.payload.save_for && state === 'triage' ? c.payload.save_for : null,
      joinReply: !!(c && (c.options || []).indexOf('add_to_reply') > -1), joinReason: c && c.options && c.options.indexOf('add_to_reply') > -1 ? c.reason : '',
      /* its size, "≈ 1½ h · 6 steps", and whether it's big (the core's call) */
      effortMins: t.effort_mins || null, stepCount: t.step_count || null, gaps: t.gaps || [],
      /* I can't decide: Fuzz's options are in, at the top of the card (the core calls it found_out) */
      foundOut: tags.indexOf('found_out') > -1 && state === 'triage',
      /* working sessions: the size and whether it's big, Book time's options, the working card, "What's in the way?" */
      size: c && c.size || null, sizeLabel: c && c.size ? c.size.label : '', suggested: c ? c.suggested : null,
      bookOptions: c && c.book_options ? c.book_options : null,
      inTheWay: tags.indexOf('in_the_way') > -1 && state === 'triage', afterOthers: tags.indexOf('after_others') > -1,
      /* booked time: in the block, at its end ("How far did you get?"), and a hold for your OK */
      booked: tags.indexOf('booked') > -1 && state === 'scheduled',
      block: tags.indexOf('block') > -1 && state === 'triage', blockEnd: tags.indexOf('block_end') > -1 && state === 'triage',
      looksDone: tags.indexOf('looks_done') > -1 && state === 'triage', missedBlock: tags.indexOf('missed_block') > -1 && state === 'triage',
      holdPrompt: c && c.kind === 'hold' ? c.prompt : '', holdWhen: c && c.kind === 'hold' ? c.reason || '' : '',
      holdRemove: !!(c && c.kind === 'hold' && c.payload && c.payload.kind === 'calendar_remove'),
      /* its deliverable ("For …"), and a part_of card asking whether it belongs to one */
      deliverable: t.deliverable || null, partOfPrompt: c && c.kind === 'part_of' ? c.prompt : '',
      /* its series ("Part of …"), and the others it also touches (worked out by the core when read) */
      series: t.series || null, alsoTouches: t.also_touches || [],
      group: t.group_id ? 'g' + t.group_id : null,
      /* Deep Work: the next step and where you left off last time, for picking it up */
      nextStep: t.next_step || '', leftOff: leftOffOf(t.notes)
    };
    /* A change you typed for Fuzz and then put the draft off: it hasn't been made, so it comes back in the box (rule 13) */
    if (draft) {
      var said = (t.log || []).filter(function (l) { return l.kind === 'guidance' && /^You said: /.test(l.text || '') && (ts(l.ts) || 0) >= (ts(draft.created_at) || Infinity); })[0];
      f.changeAsked = said ? said.text.slice(10) : null;
    }
    /* the core's DECIDE question starts "What are my options"; an older one (Find out…, gone) is shown as asked */
    var decided = /^What are my options/.test(t.find_out || '');
    if (f.foundOut) f.aiHeading = decided ? 'Your options' : 'You asked: ' + (t.find_out || 'what you needed');
    if (tags.indexOf('finding_out') > -1) f.now = decided ? 'Laying out the options' : 'Looking into: ' + (t.find_out || '');
    /* Waiting on someone while Fuzz works out when to check back: it's already with them, not with Fuzz */
    if (tags.indexOf('plan_wait') > -1) { f.state = 'waiting'; f.gathering = false; f.nextCheck = 'Fuzz is picking a time'; }
    /* Time-sensitive tasks get the rush treatment; others with a date get the due bar */
    var due = ts(t.due);
    if (due && (t.deadline_level || 0) >= 1) f.dueAt = due;
    else if (due) {
      var left = due - Date.now(), span = Math.max(due - (ts(t.created_at) || Date.now()), 1);
      f.due = { label: 'Due ' + whenText(t.due), left: left <= 0 ? 'Past its time' : ago(new Date(Date.now() - left).toISOString()) + ' left', frac: Math.max(0, Math.min(1, left / span)) };
    }
    if (state === 'scheduled' || (f.gathering && t.schedule_anchor)) { f.scheduledFor = whenText(t.schedule_fire_at); f.now = 'Back ' + f.scheduledFor; }
    else if (state === 'review') f.now = 'Draft ready to review';
    else if (state === 'sending') f.now = 'Sending' + (f.sendTo ? ' to ' + f.sendTo.to : '');
    else if (state === 'session') f.now = t.next_step ? 'Next: ' + t.next_step : 'Open in ' + Store.workIn;
    else if (state === 'deepwork') f.now = f.leftOff ? 'Left off: ' + f.leftOff : t.next_step ? 'Next: ' + t.next_step : 'Ready for Focus time';
    else if (state === 'done') f.now = 'Done';
    else if (state === 'letgo') f.now = f.theirs ? 'Someone else’s' : 'Let go';
    else f.now = '';
    var q = c && (isKickoff(c) ? KICKOFF_ASK : QUESTION[c.kind]);
    /* A permission card's task stays queued for Fuzz in the core, but it is waiting on you */
    if (q && (state === 'triage' || c.kind === 'permission')) {
      f.state = 'triage';
      f.kind = c.kind === 'duplicate' ? 'dup' : 'entity';
      f.entity = c.kind === 'entity_person' ? 'person' : c.kind === 'entity_term' ? 'term' : c.kind;
      f.dupOf = c.other ? 't' + c.other.id : null;
      f.primary = q.primary[1]; f.secondary = q.secondary ? q.secondary[1] : 'Not sure yet'; f.third = q.third ? q.third[1] : null;
      f.kickoffAsk = isKickoff(c);
      f.answers = { primary: 'Got it. Next one.', secondary: 'Got it. Next one.', third: 'Got it. Next one.' };
      f.incoming = c.reason || f.incoming; f.boxLabel = q.note ? 'What is it?' : c.kind === 'permission' ? 'Anything else Fuzz needs?' : 'Anything that helps?'; f.placeholder = '';
      f.profiles = []; f.mentions = []; f.meta = '';
      /* Is it yours? needs what Fuzz found about the task itself; the reason already reads above the answers */
      if (c.kind !== 'is_task' && c.kind !== 'missed') { f.aiHeading = 'Why Fuzz asked'; f.aiNote = c.reason || f.aiNote; }
      /* Is it this one? You see what you said, then the message Fuzz found; Not that one takes a hint */
      if (c.kind === 'missed') {
        var mp = c.payload || {};
        f.incoming = 'I looked for the message you meant and found this.';
        f.found = { where: [MISSED_FROM[mp.source] || 'Message', mp.from, mp.title].filter(Boolean).join(' · '), quote: mp.quote || '',
                    link: mp.link || '', already: mp.already ? mp.already.title : '', ask: mp.ask || '' };
        f.boxLabel = 'Not that one? Say where it was'; f.placeholder = 'For example: it was on Slack, the week before';
      } else delete it.found;
      /* the reason reads once, as why he asked; above it, what he'll never do with it */
      if (isKickoff(c)) f.incoming = 'I only read with it. Nothing goes out without your yes, and Settings can turn it off.';
      /* Several asks from one message that may not be yours: one card, and you tick the ones that are */
      if (c.asks && c.asks.length > 1) {
        f.asks = c.asks.map(function (a) { return { id: a.id, title: a.title || a.ask || 'Untitled' }; });
        f.title = c.asks.length + ' asks in one message';
        f.primary = 'The ticked ones are mine'; f.secondary = 'None are mine';
      } else delete it.asks;
      /* The same ask that came in more than once: one card, and one answer settles them all */
      if (c.dupes && c.dupes.length > 1) {
        f.dupes = c.dupes.map(function (d) { return { id: d.id, title: d.title || d.ask || 'Untitled', at: agoText(d.created_at) }; });
        f.primary = 'Merge them all'; f.secondary = 'Keep them separate';
      } else delete it.dupes;
    } else {
      ['entity', 'dupOf', 'primary', 'secondary', 'third', 'answers', 'boxLabel', 'placeholder', 'profiles', 'mentions', 'asks', 'dupes', 'found'].forEach(function (k) { delete it[k]; });
    }
    /* What you typed but haven't sent stays; everything else is the core's */
    return Object.assign(it, f);
  }

  /* ---------- Bringing Store in line with the core ---------- */
  function soon(ms) { clearTimeout(syncTimer); syncTimer = setTimeout(sync, ms == null ? 250 : ms); }

  /* The full tasks in batches (GET /tasks/full?ids=…): the core builds its series index once per request,
     so a reload of 160 tasks one by one took seconds. A core from before batches answers 404: one by one. */
  var batchFull = true;
  function fetchOne(t) {
    return api('GET', '/tasks/' + t.id).then(function (full) { detail[t.id].full = full; }, function (e) { delete detail[t.id]; throw e; });
  }
  function fetchFull(need) {
    if (!need.length) return Promise.resolve();
    if (!batchFull) return Promise.all(need.map(fetchOne));
    var chunks = [];
    for (var i = 0; i < need.length; i += 100) chunks.push(need.slice(i, i + 100));
    return Promise.all(chunks.map(function (ts) {
      return api('GET', '/tasks/full?ids=' + ts.map(function (t) { return t.id; }).join(',')).then(function (r) {
        var got = {}; (r.tasks || []).forEach(function (full) { got[full.id] = full; });
        ts.forEach(function (t) { if (got[t.id]) detail[t.id].full = got[t.id]; else delete detail[t.id]; });
        if (ts.some(function (t) { return !got[t.id]; })) throw new Error('A task left while it loaded');
      }, function (e) {
        if (e.status === 404 && /^No route /.test(e.message)) { batchFull = false; return Promise.all(ts.map(fetchOne)); }
        ts.forEach(function (t) { delete detail[t.id]; });
        throw e;
      });
    }));
  }

  function sync() {
    if (!on) return Promise.resolve();
    if (syncing || pending) { again = true; return Promise.resolve(); }
    syncing = true; var g = gen;
    return Promise.all([api('GET', '/tasks'), api('GET', '/cards'), api('GET', '/undo'),
      /* A core from before groups has no /groups: the queue still loads, just without "From …" lines */
      api('GET', '/groups').catch(function () { return { groups: [] }; }),
      api('GET', '/deliverables').catch(function () { return { deliverables: [] }; }),
      /* A core from before series has no /series: the Series page just says there are none yet */
      api('GET', '/series').catch(function () { return null; })]).then(function (r) {
      Store.get().deliverables = r[4].deliverables || [];   /* the Lineup's Deliverables section and sheet */
      if (r[5]) Store.get().series = r[5];   /* the Series page: its sections, and the menu's line */
      var list = r[0].tasks, cards = r[1].cards, groups = r[3].groups;
      if (r[0].max_working) Store.setSlots(r[0].max_working);
      if (r[0].work_in) Store.workIn = r[0].work_in;
      undoBlocked = {}; (r[2].recent || []).forEach(function (u) { undoBlocked[u.group] = u.blocked; });
      offerFuzzUndo(r[2].recent || []);
      /* The full task (log, sources, drafts) only when something about it changed */
      var need = list.filter(function (t) { var k = JSON.stringify(t); if (detail[t.id] && detail[t.id].key === k) return false; detail[t.id] = { key: k }; return true; });
      return fetchFull(need).then(function () {
        if (g !== gen || pending) { again = true; return; }
        /* A task that left the list (finished more than two weeks ago) leaves the cache too */
        var listed = {}; list.forEach(function (t) { listed[t.id] = true; });
        Object.keys(detail).forEach(function (id) { if (!listed[id]) delete detail[id]; });
        Store.get().finishedOlder = r[0].finished_older || 0;
        Store.get().work = r[1].work || null;   /* the stuck thresholds and what counts as big */
        Store.get().focus = r[1].focus || null;   /* this session's focus (the core orders the cards by it) */
        Store.get().focusChips = r[1].focus_chips || [];
        Store.get().energy = r[1].energy || null;   /* your last check-in answer today (a core from before #9 has none) */
        apply(list, cards, r[1].moment, groups);
      });
    }).catch(function (e) {
      if (e.status === 401) { on = false; forget(); signOut('Fuzz didn’t accept this browser’s key any more. Paste the newest link fuzz serve printed.'); return; }
      console.error('[fuzz live] sync', e);
    }).then(function () {
      syncing = false;
      if (again) { again = false; soon(150); }
    });
  }

  /* Some of Fuzz's own changes can be taken back, like renaming a task after your instructions changed it.
     Each new one is offered once, like your own; the ones there when the page opened are not. */
  var offered = null;
  function offerFuzzUndo(recent) {
    var first = offered === null; offered = offered || {};
    recent.forEach(function (u) {
      if (u.by === 'human' || offered[u.group]) return;
      offered[u.group] = true;
      if (first) return;
      Say.offerUndo(u.text, function () {
        if (undoBlocked[u.group]) return undoBlocked[u.group];
        gen++;
        write(function () { return api('POST', '/undo', { group: u.group }); }).then(syncThenRefresh, syncThenRefresh);
        return null;
      }, null, function () { return undoBlocked[u.group] || null; });
    });
  }

  /* The tasks that came from the same place. A meeting's notes are a file, which a browser page can't open. */
  function toGroup(g) {
    return { id: 'g' + g.id, coreId: g.id, title: g.title, source: g.source, link: webUrl(g.link), closed: g.wrapped,
      closedLine: g.closed_line || null,
      members: (g.tasks || []).map(function (t) { return { id: 't' + t.id, state: STATE[t.state] || t.state }; }) };
  }

  /* Series cards about no single task: one you started, your part, a suggestion, season 2 */
  var SERIES_KINDS = ['series_new', 'series_role', 'series_next', 'series_season'];
  /* Focus time and Triage time: when you get things done, and the weekly plan for your calendar (core/fuzz/rhythm.py). No task. */
  var RHYTHM_KINDS = FuzzVocab.rhythmKinds || [];
  function apply(list, cards, moment, groups) {
    var st = Store.get(), byTask = {};
    cards.forEach(function (c) { if (c.task && !byTask[c.task.id]) byTask[c.task.id] = c; });
    var keep = {}, items = [];
    list.forEach(function (t) {
      var full = detail[t.id] && detail[t.id].full; if (!full) return;
      var id = 't' + t.id, old = Store.item(id);
      items.push(toItem(full, byTask[t.id], old));
      keep[id] = true;
    });
    /* Captures still on their way to the core stay */
    st.items.forEach(function (i) { if (!i.coreId && !keep[i.id] && i.kind !== 'deliv') items.push(i); });
    /* Cards about no single task: deliverables (last week, this week's pick and steps, a new one to track) and
       Fuzz's memory (same person?, what is this?, was this a decision?, which is right?) */
    cards.forEach(function (c) {
      var check = CHECK_KINDS.indexOf(c.kind) > -1, memory = check || MEMORY_KINDS.indexOf(c.kind) > -1;
      var series = SERIES_KINDS.indexOf(c.kind) > -1, rhythm = RHYTHM_KINDS.indexOf(c.kind) > -1, oneOnOne = ['one_on_one', 'one_on_one_ask', 'one_on_one_followup', 'thing_stale', 'things_done', 'things_send', 'thing_due'].indexOf(c.kind) > -1;
      if (c.task || (['deliverable', 'week_plan', 'deliverable_new'].indexOf(c.kind) < 0 && !memory && !series && !rhythm && !oneOnOne)) return;
      var id = 'c' + c.id;
      /* "Same as an existing one" needs a picker this card doesn't have yet; Not sure yet is the way out */
      var opts = (c.options || []).filter(function (o) { return !(memory && o === 'same_as'); });
      items.push({ id: id, kind: 'deliv', cardKind: c.kind, cardId: c.id, cardOptions: opts, state: 'triage', memory: memory, series: series, rhythm: rhythm, oneOnOne: oneOnOne,
        title: c.prompt, ask: c.prompt, incoming: c.reason || '', payload: c.payload || {}, suggested: c.suggested, settles: c.settles || null,
        source: check ? 'Fuzz’s spot check' : memory ? 'Fuzz’s memory' : series ? 'Your series' : rhythm ? 'Your Focus time' : oneOnOne ? (c.reason || 'Your 1:1') : 'Your deliverables', who: '', age: '', log: [], sources: [], people: [], context: [], conversation: [], code: [] });
      keep[id] = true;
    });
    var order = [], seen = {};
    cards.forEach(function (c) { var id = c.task ? 't' + c.task.id : 'c' + c.id; if (id && !seen[id] && keep[id]) { seen[id] = true; order.push(id); } });
    /* The first sitting holds back a card that isn't its turn yet (js/onboarding.js holds) */
    if (window.Onboard && Onboard.holds) {
      var byId = {}; items.forEach(function (x) { byId[x.id] = x; });
      order = order.filter(function (id) { if (!byId[id] || !Onboard.holds(byId[id])) return true; delete seen[id]; return false; });
    }
    /* The card on screen stays first, so nothing jumps while you read it */
    var restart = unpin, front = unpin ? null : (Store.shown() || st.queue[0]);
    if (unpin) st.shown = null;
    unpin = false;
    /* ...then one you picked from Lineup, as Store.sortQueue does: a re-sync after Start here (unpin) must not
       hand the front back to the core's order, which may have it last (you moved it to the end earlier) */
    var lead = front && seen[front] ? [front] : [];
    st.queue.forEach(function (id) { var x = Store.item(id); if (x && x.picked && seen[id] && lead.indexOf(id) < 0) lead.push(id); });
    if (lead.length) order = lead.concat(order.filter(function (id) { return lead.indexOf(id) < 0; }));
    var added = order.filter(function (id) { return st.queue.indexOf(id) < 0; });
    groups = (groups || []).map(toGroup);
    var next = JSON.stringify([items, order, moment, groups]);
    if (next === sig) return;
    sig = next;
    st.items = items;
    st.groups = groups;
    st.queue = order;
    Store.partition();   /* a long triage session's smaller cards wait behind the rest (js/view-triage.js) */
    st.queue.forEach(function (id, n) { Store.item(id).order = n; });
    st.maxOrder = order.length; st.minOrder = 0;
    st.totalEver = Math.max(st.totalEver + added.length, order.length);
    st.moment = moment || 'any';
    Store.emit({ type: added.length ? 'review' : 'work' });
    if (restart && window.App) App.refresh();
  }

  /* After an undo the card comes back, so the screen starts over from the core's queue */
  function syncThenRefresh() { unpin = true; sig = ''; return sync(); }

  /* The event stream: any event means something changed. Reconnects on its own.
     One tab per browser holds it and passes each new event id to the others. A stream keeps its connection
     open, and the browser allows only six to the core, so a stream per tab left nothing for the requests
     themselves once a few tabs were open. Whichever tab holds the lock streams; when it closes, another
     takes over from the last id it heard. */
  function moved() { soon(); listeners.slice().forEach(function (fn) { fn(); }); }
  function listen() {
    if (!on || !window.fetch || !window.ReadableStream) return setInterval(function () { soon(0); }, 5000);
    if (!navigator.locks || !window.BroadcastChannel) return stream(null);
    var ch = new BroadcastChannel('fuzz.events');
    ch.onmessage = function (e) { if (e.data > lastId) { lastId = e.data; moved(); } };
    navigator.locks.request('fuzz.events', function () {
      return new Promise(function () { stream(ch); });   /* held until this tab closes */
    });
  }
  function stream(ch) {
    var dec = new TextDecoder(), buf = '';
    fetch('/events/stream?after=' + lastId, { headers: { Authorization: 'Bearer ' + token } }).then(function (r) {
      if (!r.ok) throw new Error('stream ' + r.status);
      var rd = r.body.getReader();
      (function pump() {
        rd.read().then(function (x) {
          if (x.done) throw new Error('stream ended');
          buf += dec.decode(x.value, { stream: true });
          var frames = buf.split('\n\n'); buf = frames.pop();
          var was = lastId;
          frames.forEach(function (f) {
            var m = /^id: (\d+)/m.exec(f); if (m) lastId = Math.max(lastId, +m[1]);
            var t = /^event: (brief\.due|memory\.answered)$/m.exec(f), dt = /^data: (.*)$/m.exec(f);
            if (t && dt) { try { memoryEvent(JSON.parse(dt[1])); } catch (x) {} }
          });
          if (lastId > was) { moved(); if (ch) ch.postMessage(lastId); }
          pump();
        }).catch(retry);
      })();
    }).catch(retry);
    function retry() { if (on) setTimeout(function () { stream(ch); }, 3000); }
  }

  /* ---------- Store, wired to the core ---------- */
  function wrap(name, ops) {
    base[name] = Store[name];
    Store[name] = function () {
      var f = !quiet && ops.apply(null, arguments), it = f && Store.item(arguments[0]);
      var res = base[name].apply(Store, arguments);
      if (f) { gen++; write(f, it && it.title); }
      return res;
    };
  }

  function install() {
    var S = Store;
    /* An empty start: the core fills it */
    Demo.build = function () { return { items: [], queue: [], totalEver: 0, groups: [], captured: [] }; };
    S.startWork = function () {};
    S.scheduleOptions = function (it) { return it.scheduleOptions || Sched.options(it); };
    S.progress = function (it) { return { done: it.steps || 0, total: Math.max((it.steps || 0) + 1, 3) }; };
    S.live = true;

    /* A source not in the core yet (a file still uploading) goes by its name: the upload is ahead of this in line */
    wrap('assign', function (id, instr, read) {
      var it = S.item(id), text = (instr || '').trim(), v = { instructions: text };
      if (read && read.length) v.refs = read.map(function (s) { return s.id != null ? s.id : s.title; });
      return then(decide(it, 'assign', v, 'assign', v), function () { return kick(it); });
    });
    wrap('handToFuzz', function (id) { var it = S.item(id); return then(decide(it, 'assign', {}, 'assign'), function () { return kick(it); }); });
    wrap('attach', function (id, files) { var it = S.item(id); return function () { return upload(it.coreId, files); }; });
    wrap('removeSource', function (id, src) { var it = S.item(id); return src && src.id != null ? function () { return api('DELETE', '/tasks/' + it.coreId + '/files/' + src.id); } : null; });
    wrap('mine', function (id) { return decide(S.item(id), 'session', undefined, 'session'); });
    /* Work in Claude: the task moves to Current, then the core opens a Terminal session on it */
    wrap('session', function (id) { var it = S.item(id); return then(decide(it, 'session', undefined, 'session'), function () { return openSession(it); }); });
    /* Focus time starts on a task: it moves into the session. Wrapping up keeps where you left off, then books, postpones
       or hands the task on; stuck sends it back to Triage. */
    wrap('deepWork', function (id) { return decide(S.item(id), null, undefined, 'deep_work'); });   /* the verb, never a card's answer: Focus time starts on it */
    wrap('deepWorkLeftOff', function (id, note) { var it = S.item(id); return it && function () { return api('POST', '/tasks/' + it.coreId + '/deep_work', { left_off: (note || '').trim() }); }; });
    /* Tell Fuzz: the note goes first, so it's in the notes when the choice after it lands */
    wrap('tell', function (id, text) { var it = S.item(id); if (it && !it.coreId && it.cardId) it.noteAlong = (text || '').trim(); return it && it.coreId && (text || '').trim() ? function () { return api('POST', '/tasks/' + it.coreId + '/note', { text: text.trim() }); } : null; });
    wrap('done', function (id) { return decide(S.item(id), 'done', undefined, 'done'); });
    wrap('markDone', function (id) { return decide(S.item(id), 'done', undefined, 'done'); });
    wrap('park', function (id) { return decide(S.item(id), 'park', undefined, 'park'); });
    wrap('keepParked', function (id) { return decide(S.item(id), 'keep_parked'); });
    wrap('clarify', function (id) { return decide(S.item(id), 'now'); });
    wrap('wait', function (id, who) { return decide(S.item(id), 'wait', who, 'wait', { on: who }); });
    wrap('gotIt', function (id) { return decide(S.item(id), 'got_it'); });
    wrap('keepWaiting', function (id) { return decide(S.item(id), 'keep_waiting'); });
    wrap('nudgeThem', function (id) { var it = S.item(id); return then(decide(it, 'nudge'), function () { return kick(it); }); });
    wrap('unclear', function (id) { var it = S.item(id); return then(decide(it, 'unclear'), function () { return kick(it); }); });
    wrap('stillMatters', function (id) { return decide(S.item(id), 'now'); });
    wrap('theirs', function (id) { return decide(S.item(id), 'someone_else', undefined, 'theirs'); });
    wrap('letGo', function (id) { return decide(S.item(id), 'drop', undefined, 'letgo'); });
    wrap('drop', function (id) { return decide(S.item(id), 'drop', undefined, 'letgo'); });
    /* instr: what Fuzz should look into before it comes back */
    /* text: a draft you edited before Not now, saved first so it comes back as you left it */
    wrap('schedule', function (id, opt, instr, text) {
      var it = S.item(id), a = opt.anchor.type === 'exact' ? { type: 'exact', at: opt.fire_at || opt.anchor.at } : opt.anchor;
      var v = instr ? { anchor: a, instructions: instr } : { anchor: a };
      return then(editFirst(it, text), decide(it, 'schedule', v, 'schedule', v));
    });
    wrap('reopen', function (id) { return decide(S.item(id), null, undefined, 'reopen', { where: 'front' }); });
    wrap('bringBack', function (id, where) { return decide(S.item(id), null, undefined, 'reopen', { where: where === 'front' ? 'front' : 'back' }); });
    wrap('replied', function (id) { return decide(S.item(id), null, undefined, 'reopen', { where: 'front' }); });
    wrap('approve', function (id, text) { var it = S.item(id); return then(editFirst(it, text), decide(it, 'approve')); });
    wrap('accept', function (id, text) { var it = S.item(id); return then(editFirst(it, text), decide(it, 'approve')); });
    wrap('nudgeSent', function (id, text) { var it = S.item(id); return then(editFirst(it, text), decide(it, 'approve')); });
    wrap('revise', function (id, note, text, read) {
      var it = S.item(id);
      /* the core takes a note, so the sources you pointed to go in it as words */
      if (read && read.length) note += ' Read these first: ' + read.map(function (s) { return '“' + s.title + '”'; }).join(', ') + '.';
      return then(editFirst(it, text), decide(it, 'send_back', note), function () { return kick(it); });
    });
    /* Not now on a question: postpone it in the core too. A task (End of the list) goes to the back of the
       core's queue, a draft you edited saved first. */
    wrap('toBack', function (id, text) {
      var it = S.item(id);
      var o = (it && it.cardOptions) || [], way = o.indexOf('not_sure') > -1 ? 'not_sure' : o.indexOf('later') > -1 ? 'later' : null;
      if (it && QUESTION[it.cardKind] && way) return decide(it, way);
      return it && it.kind === 'task' && it.coreId ? then(editFirst(it, text), decide(it, null, undefined, 'back')) : null;
    });
    /* The group sheet: the core makes groups; renaming one, taking a task out and wrapping it up are yours */
    function groupCall(g, what, body) { var gid = g && g.coreId; return gid ? function () { return api('POST', '/groups/' + gid + '/' + what, body || {}); } : null; }
    wrap('renameGroup', function (id, title) { return groupCall(S.group(id), 'rename', { title: (title || '').trim() }); });
    wrap('takeOut', function (id) { var it = S.item(id); return groupCall(S.groupOf(it), 'take_out', { task_id: it && it.coreId }); });
    wrap('wrapUp', function (id) { return groupCall(S.group(id), 'wrap'); });
    /* A late ask joins the thread's reply waiting for your OK: Fuzz rewrites it to cover this too */
    wrap('joinReply', function (id) { var it = S.item(id); return it && decide(it, 'add_to_reply'); });
    /* Working sessions: Book time, Pause, After the others, Just the first step, and two
       answers to "What's in the way?" (lay out the options; draft it for my OK) */
    wrap('book', function (id, opt) { var it = S.item(id); return it && opt && decide(it, 'book', { anchor: opt.anchor }, 'book', { anchor: opt.anchor }); });
    wrap('pause', function (id, note) { var it = S.item(id); return it && decide(it, 'pause', (note || '').trim() || undefined); });
    wrap('afterOthers', function (id) { var it = S.item(id); return it && decide(it, 'after_others'); });
    wrap('firstStep', function (id) { var it = S.item(id); return it && decide(it, 'first_step'); });
    wrap('decideFor', function (id) { var it = S.item(id); return it && decide(it, 'decide'); });
    wrap('draftIt', function (id) { var it = S.item(id); return it && decide(it, 'draft_it'); });
    /* Focus: the core's instant pass for the preview, and setting it (the core reorders, then refines) */
    S.focusPreview = function (text) {
      return api('GET', '/focus/preview?q=' + encodeURIComponent(text)).then(function (m) {
        m.tasks = (m.tasks || []).map(function (x) { return { task_id: x.task_id, title: x.title, why: x.why }; });
        return m;
      }, function () { return { tasks: [], quick: false }; });
    };
    var setFocus = S.setFocus;
    S.setFocus = function (text, ids, skip) {
      setFocus.call(S, text, ids, skip);
      gen++;
      write(function () { return api('POST', '/focus', skip ? { skip: true } : { text: text, task_ids: ids || undefined }); }).then(syncThenRefresh, syncThenRefresh);
    };
    /* Booking time: the end of a block, and the hold on your calendar */
    wrap('keepGoing', function (id) { var it = S.item(id); return it && decide(it, 'keep_going'); });
    wrap('answerHold', function (id, opt) { var it = S.item(id); return it && decide(it, opt); });
    /* Deliverables: any of their cards' answers, and the sheet's actions */
    wrap('answerCard', function (id, opt, value) { var it = S.item(id); return it && decide(it, opt, value); });
    /* Series: the sheet (read when it opens), what you do on it, the preview of an anchor change, starting
       one from New task, and "Part of…" on a task */
    S.seriesSheet = function (coreId) { return api('GET', '/series/' + coreId); };
    /* undoLabel: the change, as the header's Undo list names it. With one, the change's undo group is offered
       there (and to the page, through Say.lastUndo) once its write is in. */
    /* Offer Undo for the change a series write made. r.undo_group names its group, or is null when the write
       changed nothing (a person it already had): then there's nothing to undo, and Undo mustn't take back an
       earlier change instead. A core from before undo_group says neither, so the newest of yours stands in. */
    function offerSeriesUndo(r, undoLabel) {
      if (!undoLabel || !r || r.undo_group === null) return Promise.resolve(r);
      return api('GET', '/undo').then(function (u) {
        var mine = (u.recent || []).filter(function (y) { return y.by === 'human'; });
        var x = r.undo_group === undefined ? mine[0] : mine.filter(function (y) { return y.group === r.undo_group; })[0];
        if (!x) return r;
        undoBlocked[x.group] = x.blocked;
        Say.offerUndo(undoLabel, function () {
          if (undoBlocked[x.group]) return undoBlocked[x.group];
          gen++;
          write(function () { return api('POST', '/undo', { group: x.group }); }).then(syncThenRefresh, syncThenRefresh);
          return null;
        }, null, function () { return undoBlocked[x.group] || null; });
        return r;
      }, function () { return r; });
    }
    S.seriesAction = function (coreId, what, body, undoLabel) {
      gen++;
      return write(function () { return api('POST', '/series/' + coreId + '/' + what, body || {}); }).then(function (r) {
        soon(0);
        return offerSeriesUndo(r, undoLabel);
      });
    };
    /* Dump mode's review (docs/dump-mode.md): make what you kept, as you changed it, as one change Undo takes back whole.
       how: {accept: [ids], changes: [{id, text?, group?}]}, or {oneTask: true} when the split never came. */
    S.dumpCommit = function (dumpId, how, undoLabel) {
      gen++;
      return write(function () {
        return how.oneTask ? api('POST', '/dumps/' + dumpId + '/one_task', {}) : api('POST', '/dumps/' + dumpId + '/commit', { accept: how.accept, changes: how.changes });
      }).then(function (r) { soon(0); return r.undo_group ? offerSeriesUndo(r, undoLabel) : r; });
    };
    S.seriesPreview = function (coreId, body) { return api('POST', '/series/' + coreId + '/preview', body || {}); };
    S.seriesChoices = function (taskCoreId) { return api('GET', '/tasks/' + taskCoreId + '/series').then(function (r) { return r.choices || []; }); };
    /* undoLabel: as seriesAction's; "Part of…" on a task undoes like the sheet's own changes */
    S.taskSeries = function (id, seriesId, undoLabel) {
      var tid = (S.item(id) || {}).coreId; if (!tid) return Promise.resolve();
      gen++;
      return write(function () { return api('POST', '/tasks/' + tid + '/series', { series_id: seriesId }); }).then(function (r) {
        return offerSeriesUndo(r, undoLabel).then(function () { return syncThenRefresh(); });
      });
    };
    /* A suggestion answered on the sheet: the same card Triage shows */
    S.answerSeriesCard = function (cardId, opt, value) {
      gen++;
      return write(function () { return api('POST', '/cards/' + cardId + '/answer', { option: opt, value: value }); }).then(syncThenRefresh);
    };
    S.deliverableAction = function (coreId, what, body) {
      gen++;
      return write(function () { return api('POST', '/deliverables/' + coreId + '/' + what, body || {}); }).then(syncThenRefresh);
    };
    /* Things for someone (docs/one-on-ones.md): Your 1:1s, a person's page, and what you do there. Each write
       returns the page as it is now, and offers Undo in the header for its change (undo_group). */
    S.thingsList = function () { return api('GET', '/people/things'); };
    S.thingsPage = function (pid) { return api('GET', '/people/' + pid + '/things'); };
    function thingsWrite(path, body, undoLabel) {
      gen++;
      return write(function () { return api('POST', path, body || {}); }).then(function (r) { soon(0); return offerSeriesUndo(r, undoLabel); });
    }
    /* Fuzz's memory (js/memory.js): a fact you gave, or one you say is right (confirm) or wrong (reject; also: the
       other sources of the same value, which go with it) */
    S.factEdit = function (entityId, attr, value, undoLabel) { return thingsWrite('/entities/' + entityId + '/facts', { attr: attr, value: value }, undoLabel); };
    S.factAction = function (fid, what, also, undoLabel) { return thingsWrite('/facts/' + fid + '/' + what, also && also.length ? { also: also } : {}, undoLabel); };
    /* The 1:1 card: keep (saved to discuss) or skip one Fuzz found */
    S.thingsFound = function (pid, key, keep, undoLabel) { return thingsWrite('/people/' + pid + '/found/' + encodeURIComponent(key) + '/' + (keep ? 'keep' : 'skip'), {}, undoLabel); };
    S.thingsAdd = function (pid, body, undoLabel) { return thingsWrite('/people/' + pid + '/things', body, undoLabel); };
    /* Ticking a task on a person's page: it's done, with Undo like any other */
    S.thingsTaskDone = function (tid, title) {
      gen++;
      return write(function () { return api('POST', '/tasks/' + tid + '/done', {}); }, title).then(function (r) { syncThenRefresh(); return offerSeriesUndo({}, 'Done: ' + title); });
    };
    S.thingsAction = function (itemId, what, body, undoLabel) { return thingsWrite('/things/' + itemId + '/' + what, body, undoLabel); };
    /* New task's "for Dana: …", "I owe Dana: …" and "waiting on Dana: …" */
    S.thingsCapture = function (text) {
      return thingsWrite('/things', { text: text }, null).then(function (r) { syncThenRefresh(); return r; });
    };
    S.isThing = function (text) { return /^\s*(for|i owe|owe|waiting on|wait on)\s+[^:\n]{1,60}:\s*\S/i.test(text || ''); };
    /* Save for Dana, from a card's Done menu: the card leaves; Fuzz says where it went once the core has it */
    var saveFor = S.saveFor;
    S.saveFor = function (id, name) {
      var it = S.item(id), tid = it && it.coreId;
      saveFor.apply(S, arguments);
      if (!tid) return Promise.resolve(null);
      gen++;
      return write(function () { return api('POST', '/tasks/' + tid + '/save_for', { person: name }); }, it.title).then(function (r) {
        syncThenRefresh();
        return api('GET', '/tasks/' + tid).then(function (t) { return t && t.for_person; }, function () { return null; });
      });
    };
    /* "Same as…": this task merges into the one you picked; Undo splits it back out */
    wrap('sameAs', function (id, otherCoreId) {
      var tid = (S.item(id) || {}).coreId;
      return tid && otherCoreId ? function () { return api('POST', '/tasks/' + tid + '/same_as', { other_id: otherCoreId }); } : null;
    });
    /* The demo's resolve acts out its own duplicates; here the card just leaves and the core decides */
    S.resolve = function (id, which) {
      var it = S.item(id), q = it.kickoffAsk ? KICKOFF_ASK : QUESTION[it.cardKind];
      var opt = q && (which === 'dismissed' ? q.dismissed : (q[which] || [])[0]), note = document.getElementById('note');
      var text = (note && note.value.trim()) || '', value = opt === 'define' || opt === 'not_quite' ? text || undefined : undefined;
      if (opt === 'mine' && it.asks) value = [].map.call(document.querySelectorAll('[data-ask]:checked'), function (b) { return +b.dataset.ask; });
      S.leave(id); it.state = 'resolved'; it.resolution = which;
      /* the onboarding's reading permissions finish in the core, which starts the first read itself */
      if (opt && !quiet) { gen++; write(then(decide(it, opt, value), it.cardKind === 'permission' && !it.kickoffAsk ? resume(it, opt === 'deny' ? '' : text) : null)); }
    };
    /* After a permission answer the task is Fuzz's again: what you typed goes with it, then Fuzz starts */
    function resume(it, text) {
      var tid = it.coreId;
      return then(text ? function () { return api('POST', '/tasks/' + tid + '/assign', { instructions: text }); } : null, function () { return run(tid); });
    }
    /* The core keeps the answer and, for hold_rest, schedules the rest itself */
    var checkin = S.checkin;
    S.checkin = function (answer, followUp) {
      extra = function () { return api('POST', '/checkin', followUp ? { answer: answer, follow_up: followUp } : { answer: answer }); };
      quiet++; try { return checkin.apply(S, arguments); } finally { quiet--; extra = null; }
    };
    /* "Sure, just a few more": the core moves you up a level and brings back what it held */
    var more = S.more;
    S.more = function () {
      extra = function () { return api('POST', '/checkin/more', {}); };
      quiet++; try { return more.apply(S, arguments); } finally { quiet--; extra = null; }
    };

    /* Capture: in the queue at once, then given its core id */
    var capture = S.capture;
    S.capture = function (text, docs, picked, series, refs) {
      var it = capture.apply(S, arguments);
      gen++;
      write(function () {
        return api('POST', '/tasks', { text: (text || '').trim() || undefined, docs: docs || [], uploading: !!(picked && picked.length) }).then(function (r) {
          rename(it, r.task_id); if (r.gathering) gathering(it);
          /* New task's + → Series: into one you picked, or a new one started from this note (it waits for your OK) */
          var into = !series ? null : series.start ? api('POST', '/series', { note: (text || '').trim(), task_id: r.task_id })
            : api('POST', '/tasks/' + r.task_id + '/series', { series_id: series.id });
          /* ...and the person, links and things Fuzz made you added with the + */
          var more = refs && (refs.people.length || refs.links.length || refs.artifacts.length) ? api('POST', '/tasks/' + r.task_id + '/refs',
            { people: refs.people, links: refs.links, artifacts: refs.artifacts.map(function (a) { return a.id; }) }) : null;
          return Promise.all([into, more]).then(function () { return upload(r.task_id, picked || []); });
        });
      });
      return it;
    };
    var captureDeep = S.captureDeep;
    S.captureDeep = function (text) {
      var it = captureDeep.apply(S, arguments);
      gen++;
      /* one call: straight into the pool, so it never waits as queued for Fuzz to gather */
      write(function () { return api('POST', '/tasks', { text: text.trim(), deep_work: true }).then(function (r) { rename(it, r.task_id); }); });
      return it;
    };
    var parkThought = S.parkThought;
    S.parkThought = function (text) {
      var it = parkThought.apply(S, arguments);
      gen++;
      write(function () { return api('POST', '/tasks', { text: text.trim() }).then(function (r) { rename(it, r.task_id); return api('POST', '/tasks/' + r.task_id + '/park', {}); }); });
      return it;
    };

    /* Undo is the core's. A change remembers its undo group once its writes are in. */
    var track = S.track;
    S.track = function (ids, fn) {
      var mine = [], outer = recording;
      recording = mine;
      try {
        track.call(S, ids, fn);
        /* a check-in's one write joins the change that holds the rest, so Undo reverses both */
        if (extra) { var e = extra; extra = null; gen++; write(e); }
      } finally { recording = outer; }
      if (outer) Array.prototype.push.apply(outer, mine);
      var group = null, failed = false, ready = Promise.all(mine).then(function () {
        return mine.length ? api('GET', '/undo').then(function (r) { var u = (r.recent || []).filter(function (x) { return x.by === 'human'; })[0]; group = u ? u.group : null; if (u) undoBlocked[u.group] = u.blocked; }) : null;
      }, function () { failed = true; });
      return {
        blocked: function () {
          if (failed) return 'That didn’t reach Fuzz, so there’s nothing to undo.';
          return group == null ? null : undoBlocked[group] || null;
        },
        undo: function () {
          if (failed) return 'That didn’t reach Fuzz, so there’s nothing to undo.';
          if (group == null && mine.length) return 'Still saving that. Try again in a moment.';
          if (group != null && undoBlocked[group]) return undoBlocked[group];
          gen++;
          write(function () {
            return ready.then(function () { return group != null ? api('POST', '/undo', { group: group }) : null; });
          }).then(syncThenRefresh, syncThenRefresh);
          return null;
        }
      };
    };
  }

  /* Fuzz looks it up before it reaches triage, so the card waits until the brief is in */
  function gathering(it) {
    var st = Store.get();
    it.state = 'queued'; it.gathering = true;
    /* It never reached you, so it doesn't count as a card you cleared; it counts when it lands */
    if (st.queue.indexOf(it.id) > -1) st.totalEver = Math.max(0, st.totalEver - 1);
    st.queue = st.queue.filter(function (q) { return q !== it.id; });
  }
  /* The files you captured it with, one at a time, each filling the name the task was captured with.
     One that fails doesn't stop the rest; the first failure is the one you hear about. */
  function upload(tid, picked) {
    var first = null;
    return picked.reduce(function (p, f) {
      return p.then(function () {
        return fetch('/tasks/' + tid + '/files?name=' + encodeURIComponent(f.name), { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: f }).then(function (r) {
          if (r.ok) return;
          return r.json().catch(function () { return {}; }).then(function (j) { var e = new Error(f.name + ' didn’t upload: ' + (j.error || 'HTTP ' + r.status)); e.status = r.status; throw e; });
        });
      }).catch(function (e) { first = first || e; });
    }, Promise.resolve()).then(function () { if (first) throw first; });
  }
  function rename(it, coreId) {
    var st = Store.get(), old = it.id, id = 't' + coreId;
    if (Store.item(id) && Store.item(id) !== it) { st.items = st.items.filter(function (i) { return i !== it; }); st.queue = st.queue.filter(function (q) { return q !== old; }); return; }
    it.id = id; it.coreId = coreId;
    st.queue = st.queue.map(function (q) { return q === old ? id : q; });
    (st.captured || []).forEach(function (c) { if (c.ref === old) c.ref = id; });
  }

  /* ---------- Start ---------- */
  var Live = {
    on: function () { return on; },
    sync: syncThenRefresh,
    look: sync,   /* fetch without redrawing Triage: a redraw drops the answer you're in the middle of giving */
    /* The account screen again. The token stays, so picking Me is one click. */
    switchAccount: function () { signOut(null); },
    canSwitch: function () { return served; },
    /* From the account screen: check the token (a new one, or the saved one when tok is null) with the core */
    signIn: function (tok) {
      var prev = token;
      if (tok) token = tok;
      return api('GET', '/me').then(function () {
        try { localStorage.setItem(KEY, token); } catch (e) {}
        pick('me');
      }, function (e) { token = prev; throw e; });
    },
    useDemo: function () { pick('demo'); },
    /* Only when the server runs with --debug-clock (js/debug-clock.js) */
    debugClock: function (body) { return api('POST', '/debug/clock', body); },
    debugStep: function (step) { return api('POST', '/debug/onboarding', { step: step }); },
    debugSteps: function () { return api('GET', '/debug/onboarding/steps'); },
    /* Lineup's Open again, for a task that's already in Claude */
    /* Dump mode (docs/dump-mode.md): the split is a short run, and the tasks are made as it comes back */
    dumpStart: function (text, deepWork, review) { return api('POST', '/dumps', { text: text, deep_work: !!deepWork, review: !!review }); },
    dumpGet: function (id) { return api('GET', '/dumps/' + id); },
    dumpDelete: function (id) { return api('DELETE', '/dumps/' + id); },
    /* Deep Work: when the free time you're in ends (your next meeting), from the calendar Fuzz last read */
    deepWorkInfo: function () { return api('GET', '/deepwork'); },
    /* How a Focus time session went, so the block it was in can be judged productive (core/fuzz/rhythm.py) */
    rhythm: function () { return api('GET', '/rhythm'); },
    rhythmSet: function (best) { return api('PUT', '/rhythm', { best: best }); },
    /* Settings › What I can do: whether Fuzz reads 1:1 transcripts (core/fuzz/things.py) */
    peopleSettings: function () { return api('GET', '/people/settings'); },
    peopleSet: function (body) { return api('PUT', '/people/settings', body); },
    /* What you answered "always" to; askAgain takes back your calendar's (core/fuzz/booking.py) */
    always: function () { return api('GET', '/always'); },
    askAgain: function () { return api('PUT', '/always', { calendar: false }); },
    rhythmSeen: function () { return api('POST', '/rhythm/seen', {}).catch(function () {}); },
    rhythmOutcome: function (minutes, finished) { return api('POST', '/rhythm/outcome', { minutes: minutes, finished: !!finished }); },
    /* The Guide: what Fuzz did on its own while you were away (at least the last two hours) */
    awaySummary: function () { return api('GET', '/away'); },
    openSession: function (id) { var it = Store.item(id); return openSession(it).catch(function (e) { Say.tell('It didn’t open: ' + e.message); }); },
    /* What's wrong with the card on screen, kept on this machine (js/feedback.js) */
    cardFeedback: function (body) { return api('POST', '/card-feedback', body); },
    /* Who you are: every email, name and Slack ID that is yours, so Fuzz uses either account without asking */
    saveMe: function (body) { return api('PUT', '/me', body); },
    /* Settings (js/view-settings.js): who you are, the tools Fuzz may use, the folder it may write to */
    setup: function (quick) { return api('GET', '/setup' + (quick ? '?check=0' : '')); },
    discover: function (client) { return api('POST', '/setup/discover', { client: client }); },
    saveTools: function (client, read, send) { return api('PUT', '/setup/tools', { client: client, read: read, send: send }); },
    chooseFolder: function (start) { return api('POST', '/setup/folder/choose', { start: start || null }); },
    saveFolder: function (folder) { return api('PUT', '/setup/folder', { folder: folder || null }); },
    /* The onboarding (js/onboarding.js): where you are in it, your hours, the app Fuzz works through,
       the setup cards after it, and the first read */
    onboarding: function () { return api('GET', '/onboarding'); },
    saveOnboarding: function (body) { return api('PUT', '/onboarding', body); },
    /* What you typed on one of Fuzz's own questions that isn't a card in the core */
    aside: function (about, answered, note) { return api('POST', '/cards/aside', { about: about, answered: answered, note: note }); },
    answerSetup: function (name, answer) { return api('POST', '/onboarding/setup/' + name, { answer: answer }); },
    me: function () { return api('GET', '/me'); },
    /* Your manager and a few more whose asks come first (#9); null on a core from before them */
    vips: function () { return api('GET', '/vips').catch(function () { return null; }); },
    saveVips: function (body) { return api('PUT', '/vips', body); },
    voice: function () { return api('GET', '/voice').catch(function () { return null; }); },   /* a core from before voice has none */
    setVoice: function (on) { return api('PUT', '/voice', { enabled: on }); },
    forgetVoice: function () { return api('POST', '/voice/forget', {}); },
    hours: function () { return api('GET', '/hours'); },
    saveHours: function (body) { return api('PUT', '/hours', body); },
    /* How many tasks Fuzz may work on at once: the Lineup's slots */
    slots: function () { return api('GET', '/slots'); },
    /* What Fuzz learned from your corrections: use one, or turn it off (Undo takes either back) */
    lessons: function () { return api('GET', '/lessons'); },
    lessonAction: function (id, what) { return api('POST', '/lessons/' + id + '/' + what, {}); },
    /* What the role runs used, per day (core/fuzz/usage.py); a 404 means the core predates it */
    usage: function (days) { return api('GET', '/usage?days=' + (days || 30)); },
    evals: function () { return api('GET', '/evals'); },
    evalRun: function (id, vs) { return api('GET', '/evals/' + id + (vs ? '?vs=' + vs : '')); },
    startEval: function (surface, set, model) { return api('POST', '/evals/run', { surface: surface, set: set || 'all', model: model || null }); },
    evalLabels: function (f) {
      var q = ['source', 'saw'].filter(function (k) { return f && f[k]; }).map(function (k) { return k + '=' + encodeURIComponent(f[k]); }).join('&');
      return api('GET', '/evals/labels' + (q ? '?' + q : ''));
    },
    evalLabel: function (signalKey, label, ask) { return api('POST', '/evals/labels', { signal_key: signalKey, label: label, ask: ask || null }); },
    evalLabelRemove: function (caseId) { return api('POST', '/evals/labels/' + caseId + '/remove', {}); },
    stopEval: function (jobId) { return api('POST', '/evals/jobs/' + jobId + '/stop', {}); },
    saveSlots: function (n) { return api('PUT', '/slots', { slots: n }).then(function (r) { Store.setSlots(r.slots); return r; }); },
    engine: function () { return api('GET', '/engine?start=0'); },
    checkEngine: function () { return api('POST', '/engine/check', {}); },
    models: function () { return api('GET', '/engine/models'); },
    saveModel: function (role, model) { return api('PUT', '/engine/models', { role: role, model: model || null }); },
    chooseEngine: function (client) { return api('PUT', '/engine', { client: client }); },
    clientAction: function (client, what) { return api('POST', '/engine/clients/' + client + '/' + what, {}); },
    /* Settings → Updates: this build, main's latest and what changed (core/fuzz/updates.py); moving to it restarts the server */
    updates: function (refresh) { return api('GET', '/updates' + (refresh ? '?refresh=1' : '')); },
    applyUpdate: function (target, build) { return api('POST', '/updates/apply', { target: target, build: build }); },
    firstRead: function () { return api('POST', '/engine/run', { role: 'extractor' }); },
    /* Fuzz's own task to find your asks; assigning it starts the listing and the permission cards */
    kickoff: function () { return api('POST', '/onboarding/kickoff', {}); },
    /* Step 5: Fuzz's own task, Triage time (made once). 5a: with no calendar tool, the time goes on the calendar or into a file */
    triageTime: function () { return api('POST', '/onboarding/triage-time', {}); },
    triageTimeAs: function (mode) { return api('POST', '/onboarding/triage-time', { mode: mode }); },
    triageTimeAsk: function (text) { return api('POST', '/onboarding/triage-time', { text: text }); },
    /* Step 7: what gets in your way, and how you like Fuzz to write */
    know: function (name, answer) { return api('POST', '/onboarding/know/' + name, { answer: answer }); },
    /* Dump mode: split what you wrote (nothing is made), then make what you kept */
    /* Which server answered: the id changes when it restarts (installing a client restarts it) */
    serverId: function () { return fetch('/health', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (h) { return h.ok ? h.boot || 'up' : null; }, function () { return null; }); },
    /* The Artifacts tab: what Fuzz wrote in your output folder, and a call whenever the core's events move */
    artifacts: function () { return api('GET', '/artifacts'); },
    /* New task's + → Person: the people Fuzz knows, by name or email */
    people: function (q) { return api('GET', '/people?q=' + encodeURIComponent(q || '')); },
    /* Finished work older than Lineup shows, by words in its title or summary, newest first */
    searchFinished: function (q) {
      return api('GET', '/tasks/search?q=' + encodeURIComponent(q)).then(function (r) { return r.tasks.map(function (t) { return toItem(t, null, null); }); });
    },
    /* How long a card was on screen and how long you were away: kept for tuning, not in the event log */
    screen: function (rec) { return api('POST', '/screen', rec).catch(function () {}); },
    /* Working through a group: the core's plan once it has every answer ("Got all 4. …"), said once */
    takeCollected: function () { var c = collected; collected = null; return c; },
    /* You stopped partway through a group: Fuzz goes ahead with the answers so far, and the rest of the
       group's cards go to the end of the list. Resolves to the core's plan line. */
    finishLater: function (coreGroupId) {
      gen++;
      return write(function () { return api('POST', '/groups/' + coreGroupId + '/finish_later', {}); })
        .then(function (r) { syncThenRefresh(); return r && r.collected; });
    },
    /* The open tasks one is most likely the same as, for "Same as…" in task detail: [{task_id, title, state, why}] */
    /* The times Book time offers a task with no card (the wrap-up's Book time to finish); none on an older core */
    bookOptions: function (coreId) { return api('GET', '/tasks/' + coreId + '/book_options').then(function (r) { return (r && r.options) || []; }, function () { return []; }); },
    sameAsChoices: function (coreId) { return api('GET', '/tasks/' + coreId + '/same_as').then(function (r) { return r.choices || []; }); },
    /* One of those, whole, so its dialog shows the log and sources */
    loadFinished: function (coreId) { return api('GET', '/tasks/' + coreId).then(function (t) { return Store.keepAside(toItem(t, null, null)); }); },
    onEvent: function (fn) { listeners.push(fn); return function () { listeners = listeners.filter(function (f) { return f !== fn; }); }; },
    /* Fuzz's memory (docs/memory-layers.md). Each resolves to null on a core from before memory, so a page
       newer than its server just shows nothing there. */
    inspect: function (path) { return api('GET', '/inspect' + (path || '')); },
    entity: function (id) { return api('GET', '/entities/' + id); },
    /* The ask box: the answer comes back on the event stream. Resolves to {text, sources}, or rejects. */
    ask: function (question) {
      return api('POST', '/ask', { question: question }).then(function (r) {
        return new Promise(function (resolve, reject) {
          askWaiting[r.ask_id] = resolve;
          setTimeout(function () {
            if (askWaiting[r.ask_id]) { delete askWaiting[r.ask_id]; reject(new Error('Fuzz didn’t answer in time. Try again in a moment.')); }
          }, 180000);
        });
      });
    },
    /* start runs the app. Live mode waits for the first load so the queue isn't empty for a moment. */
    boot: function (start) {
      if (location.protocol === 'file:') return start();
      readToken();
      function live() {
        on = true; install(); Store.reset();
        return sync().then(function () { if (on) { start(); listen(); } });
      }
      fetch('/health').then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }).then(function (h) {
        if (!h || !h.ok) return start();
        served = true;
        var w = who();
        if (w === 'demo') return start();
        if (w === 'me' && token) return live();
        Account.choose({ hasToken: !!token, note: takeNote() }, function (p) { return p === 'me' ? live() : start(); });
      });
    }
  };
  window.Live = Live;
})();
