/* Triage: one card at a time, Fuzz on the perch.
   Layout and information architecture come from the Triage Queue mockup; Fuzz's reactions come from
   the Fuzz Triage motion prototype. */
(function () {
  var V = {};
  var ABORT = {};
  /* Check-ins count cards, not time (#9, docs/energy-and-priority.md). The first comes after 2 cleared cards;
     after that, how you answer sets the stretch to the next one, and the progress bar shows it as boxes.
     Work mode (one long card) still runs on time: 10 minutes, then 5, 10, 20… */
  var CI_FIRST = 2, CI_GAP_MIN = 5;
  var CI_STRETCH = Prio.STRETCH, CI_STRETCH_SKIP = 4;
  /* Short sessions: about 15 minutes into Triage, the smaller cards wait (Store.setDefer) so the session can end on
     All clear. Twenty minutes or more away from Triage starts a new session; Show them brings them back for this one. */
  var WRAP_MIN = 15, WRAP_GAP_MIN = 20;
  var trStart = 0, trLeft = 0, wrapAll = false, wrapSaid = false, wrapNote = false;
  /* The Fuzz mood lab is a design tool, not part of the product: open the app with ?lab to get it. */
  var LAB = /[?&]lab(=|&|$)/.test(location.search);
  var esc = UI.esc;

  var root, card, stack, stage, alive = false, busy = false, epoch = 0, unsub = null;
  var ciOpen = false, ciBusy = false, ciTimer = 0, ciSecs = 300, ciDemo = false, scOpen = false;
  /* Your answer and follow-up, kept by the core (Store.checkin; POST /checkin) once the check-in closes */
  var ciAnswer = null, ciFollow = null;
  var CI_ANSWER = { good: 'good', okay: 'okay', tired: 'tired', over: 'overloaded' };
  var ciCount = 0, ciNextAt = CI_FIRST, ciSize = CI_FIRST, ciLastAt = 0, sessionAt = Date.now();
  /* A momentum check-in (more, lighter) and the level it set; rested: you said you'd done the important stuff */
  var ciMode = null, ciLevel = null, pace = { n: 0, secs: 0, mins: 0, skips: 0, run: 0 }, rested = false;
  var shownCard = null, lastTask = null, streak = 0, rushTimer = 0, ambientTimer = 0;
  /* Cards whose box you opened (Tell Fuzz, E): it stays open through a redraw until you close it */
  var planOpen = {};
  var scheduling = false, askingWho = false, booking = false, pausing = false, wayOpen = false, schedMore = false, tab = null, keptStale = {}, edits = {}, greeted = false, refs = {}, refPick = {};
  var docClick = null, docKey = null, unhold = null, docDrag = null, booting = false, offSay = null, onScroll = null, echoTimer = 0, scrollHold = 0;

  function $(s) { return root.querySelector(s); }
  function cur() { return Store.front(); }

  /* ---------- Time helpers (principle 10: time is human) ---------- */
  function mins(t) { return (t.dueAt - Date.now()) / 60000; }
  function tierOf(m) { return m < 30 ? 3 : (m < 120 ? 2 : 1); }
  /* Rough, human amounts of time. Nothing ticks down in seconds at you (principle 11). */
  function fmtDue(m) {
    if (m >= 180) return 'about ' + Math.round(m / 60) + ' hours';
    if (m >= 120) return 'under 3 hours';
    if (m >= 60) return 'under 2 hours';
    if (m >= 30) return 'under an hour';
    if (m >= 10) return 'about ' + Math.round(m / 5) * 5 + ' minutes';
    return 'a few minutes';
  }
  /* Fuzz's screen shows whole minutes: it changes once a minute, not every second. */
  function fmtOsd(m) {
    if (m <= 0) return '0m';
    if (m >= 60) return Math.floor(m / 60) + 'h' + ('0' + Math.floor(m % 60)).slice(-2);
    return Math.ceil(m) + 'm';
  }

  /* ---------- Lifecycle ---------- */
  function sleep(ms) {
    var e = epoch;
    return new Promise(function (res, rej) {
      setTimeout(function () { (alive && e === epoch) ? res() : rej(ABORT); }, Fuzz.isCalm() ? ms * 0.6 : ms);
    });
  }
  function lock(on) {
    busy = on;
    if (!root) return;
    root.querySelectorAll('[data-act],[data-demo],[data-quick]').forEach(function (b) { b.disabled = on || (ciOpen && !!b.dataset.act); });
  }
  /* A moment holds the buttons only until the next card is on screen (release, from bringNext). Fuzz's
     reaction to the last card plays on, and stops the moment you act on the new one: starting a moment
     bumps the epoch, so the old moment's next sleep aborts. */
  var momentTok = 0;
  async function moment(fn) {
    if (busy || !alive) return;
    var mine = ++momentTok; epoch++;
    lock(true);
    try { await fn(); } catch (err) { if (err !== ABORT) console.error(err); }
    finally { if (alive && mine === momentTok) lock(false); }
  }
  function release() { if (busy) lock(false); }

  V.mount = function (container) {
    /* foOpen too: a focus question left open when you went elsewhere is gone from the new layout, and
       showNext would wait behind it forever (a blank card on coming back from Lineup) */
    alive = true; busy = false; epoch++; ciOpen = false; ciBusy = false; scOpen = false; foOpen = false; scState = null; scheduling = false; askingWho = false; booking = false; pausing = false; wayOpen = false; tab = null; streak = 0;
    if (!trLeft || Date.now() - trLeft >= WRAP_GAP_MIN * 60000) { trStart = Date.now(); wrapAll = false; wrapSaid = false; }
    root = container;
    root.innerHTML = layout();
    card = $('#card'); stack = $('#stack'); stage = $('#stage');
    Fuzz.mount(root, { isBusy: function () { return busy; } });
    wire();
    unsub = Store.on(onStore);
    Say.setBusyCheck(function () { return busy || ciOpen; });
    ambientTimer = setInterval(ambient, 45000);
    V.stuckTimer = setInterval(stuckCheck, 15000);
    /* The pill belongs to the card on screen, not whatever is at the front of the queue */
    V.tickTimer = setInterval(function () { var t = shownCard && Store.item(shownCard.id); if (t && t.dueAt && card.style.display !== 'none' && !ciOpen) paintDue(t); }, 1000);
    stats(); paintFocusLine();
    if (!greeted) { greeted = true; greet(); }
    else Fuzz.say('Back to the queue.', { type: false });
    booting = true; showNext(); booting = false;
    /* Triage opens on a card (#31), so you land on its heading and its keys work at once; the router leaves
       focus alone when the page already placed it */
    var l = landing(); if (l && card.style.display !== 'none') l.focus({ preventScroll: true });
  };
  V.unmount = function () {
    alive = false; epoch++; trLeft = Date.now(); Store.setDefer(null);
    clearTimeout(rushTimer); clearInterval(ciTimer); clearInterval(ambientTimer); clearInterval(V.tickTimer); clearInterval(V.stuckTimer);
    if (unsub) unsub(); unsub = null;
    Say.setBusyCheck(null);
    if (docClick) document.removeEventListener('click', docClick); docClick = null;
    if (unhold) unhold(); unhold = null; Dictate.abort();
    if (docKey) document.removeEventListener('keydown', docKey); docKey = null;
    if (docDrag) Object.keys(docDrag).forEach(function (n) { window.removeEventListener(n, docDrag[n]); }); docDrag = null;
    if (offSay) offSay(); offSay = null; clearTimeout(echoTimer);
    if (onScroll) window.removeEventListener('scroll', onScroll); onScroll = null;
    Fuzz.unmount(); root = null;
  };
  V.hardReset = function () { foAsked = true; foOpen = false; keptStale = {}; edits = {}; planOpen = {}; refs = {}; refPick = {}; ciCount = 0; ciNextAt = CI_FIRST; ciSize = CI_FIRST; ciLastAt = 0; ciMode = null; ciLevel = null; pace = newPace(); rested = false; sessionAt = Date.now(); lastTask = null; greeted = false; grun = null; Store.setRun(null);
    trStart = Date.now(); trLeft = 0; wrapAll = false; wrapSaid = false; wrapNote = false; Store.setDefer(null); };
  V.refresh = function () {
    if (!alive) return;
    paintFocusLine();
    epoch++; busy = false; ciOpen = false; ciBusy = false; scheduling = false; askingWho = false; booking = false; pausing = false; wayOpen = false; clearInterval(ciTimer); clearTimeout(rushTimer);
    lock(false); stats();
    if (!scOpen) showNext();   /* a setup card stays until you answer it */
  };

  function greet() {
    var h = new Date().getHours(), g;
    if (h < 5 || h >= 21) g = 'Still up? Late-night programming it is.';
    else if (h < 12) g = 'Morning! Warming up the tubes…';
    else if (h < 17) g = 'Afternoon. Let’s clear a few.';
    else g = 'Evening. Quick pass?';
    Fuzz.say(g);
  }

  /* A light, rare note while Fuzz works in the background. Presence, not nagging (principle 14). */
  function ambient() {
    if (!alive || busy || ciOpen) return;
    var w = Store.inState('working');
    if (!w.length || ['idle'].indexOf(Fuzz.mood()) < 0) return;
    Fuzz.say('Working on “' + w[Math.floor(Math.random() * w.length)].title + '” in the background.', { type: false });
  }

  function onStore(e) {
    if (!alive) return;
    /* The task in front now asks something else (Fuzz's task moving on to a permission card, say): the card
       on screen is out of date, so the new one comes in. Same card, new details: left alone, as ever. */
    var f = cur();
    if (f && shownCard && f.id === shownCard.id && (f.cardId !== shownCard.cardId || f.kind !== shownCard.kind) &&
        card.style.display !== 'none' && !busy && !ciOpen && !scOpen) { showNext(); return; }
    if (e.type === 'handback') {
      stats(); updateStack(true);
      /* No announcement: the handback waits as its own card at the back of the queue. */
      if (card.style.display === 'none' && !ciOpen && !scOpen) showNext();
    } else if (e.type === 'review') {
      /* A finished draft arrives as its own card at the back of the queue, with no announcement. It never takes
         the card you're on: a quiet line above says it's waiting. */
      stats(); updateStack(true);
      var rv = e.item || Store.queue().filter(function (i) { return i.state === 'review' && !(shownCard && i.id === shownCard.id); })[0];
      if (rv && card.style.display !== 'none' && shownCard && rv.id !== shownCard.id) {
        var un = $('#upnext'); un.innerHTML = Fuzz.mini('good', { cls: 'finding-av' }) + '<span><b>' + esc(rv.title) + '</b> is ready for your OK. It waits behind this one.</span>'; un.hidden = false;
      }
      if (card.style.display === 'none' && !ciOpen && !scOpen) showNext();
    } else if (e.type === 'attach') {
      var it = cur(); if (it && it.id === e.id && $('#rich')) { tab = 'sources'; $('#rich').innerHTML = richHTML(it); }
      if (it && it.id === e.id) paintRefs();
    } else if (e.type === 'capture') {
      stats(); updateStack(true);
      if (card.style.display === 'none' && !ciOpen && !scOpen) showNext();
    } else if (e.type === 'work') {
      stats();
      /* The 1:1 card's lists come from the core: one added (or let go) from the card shows once it's back */
      var oit = shownCard && Store.item(shownCard.id), oo = oit && oit.cardKind === 'one_on_one' && card.querySelector('.oo');
      if (oo) {
        var tmp = document.createElement('div'); tmp.innerHTML = oneOnOneHTML(oit);
        var typing = document.activeElement && document.activeElement.id === 'oo-add-t', left = typing ? $('#oo-add-t').value : '';
        oo.replaceWith(tmp.querySelector('.oo'));
        if (typing) { var ni = $('#oo-add-t'); ni.value = left; ni.focus(); }
        else if (ooFocus != null) { var fl = card.querySelector('[data-ooid="' + ooFocus + '"]'); if (fl) fl.focus(); ooFocus = null; }
      }
      if (card.style.display === 'none' && !ciOpen && !scOpen && !foOpen) renderEmpty();   /* the focus question hides the card, but the queue isn't empty */
    } else if (e.type === 'wrapped') {
      /* The last task in a group finished, so the thread is closed: a bigger moment than one task, and a line
         on what happened (the core's, in live mode). Calm mode keeps the line and drops the motion. */
      var line = e.group.closedLine || (e.group.title + ': every ask in it is done. That thread’s closed.');
      Fuzz.setMood('proud'); Fuzz.pAnim('spin'); Fuzz.confetti(card.style.display === 'none' ? stack : card);
      if (!Fuzz.isCalm()) { Fuzz.fxOn('star', 1350); Fuzz.hearts('★', 'var(--done)', 6); }
      if (!busy && !ciOpen) Fuzz.say(line, { type: false });
      Say.tell(line);
      setTimeout(function () { if (alive && Fuzz.mood() === 'proud') Fuzz.setMood('idle'); }, 3200);
    } else if (e.type === 'reset' || e.type === 'restore' || e.type === 'moment') {
      /* the caller refreshes */
    }
  }

  /* The key guide (press ? on Triage). It opens on the keys for the card in front of you; All keys is one
     tap further. One letter, one meaning (the ADHD pass, #6): numbers pick from whatever choice is showing. */
  function keyRows(list) { return '<dl class="keylist">' + list.map(function (k) { return '<div><dt><kbd>' + k[0] + '</kbd></dt><dd>' + k[1] + '</dd></div>'; }).join('') + '</dl>'; }
  function keysHTML() {
    var g = [
      ['On a task card', [['A', 'Hand it to Fuzz'], ['1 – 9', 'Answer the question on the card (each answer hands it over)'], ['I', 'Details: where it came from, people, sources'], ['C', 'Work in ' + Store.workIn], ['S', 'Later (pick a time by its number)'], ['H', 'Help me start'], ['D', 'Done'], ['P', 'Park it'], ['W', 'Waiting on someone'], ['X', 'Not mine'], ['O', 'Save for someone, to discuss next time you talk'], ['B', 'Book time (hold the time; Focus time opens then)'], ['Z', 'When booked time is over: Pause'], ['G', 'When booked time is over: Keep going']]],
      ['On a draft', [['E', 'Tell Fuzz what to change (he brings it back for your OK)'], ['S', 'Not now'], ['D', 'Done (you sent it yourself)']]],
      ['Choices on screen', [['1 – 9', 'Every choice on screen: an answer, a time (End of the list and Exact time too) or a mood'], ['E', 'Tell Fuzz: into the card’s box'], ['K', 'It still matters: on a card that comes back (quiet, parked, keeps coming back)'], ['S', 'The way out on every card: Later, Not sure yet, Not now or Check again later'], ['L', 'Let it go'], ['R', 'Bring it back'], ['Y', 'They got back to me'], ['U', 'Nudge them'], ['⌘ Enter', 'Send in a card you filled in'], ['Esc', 'Leave the text box, back out, close a menu, or skip a check-in']]],
      ['Anywhere', [['F', 'Say what we’re working on (this session’s focus)'], ['N', 'New (Esc goes back)'], [Dictate.key, 'Hold to dictate into the box for Fuzz'], ['T', 'Park a stray thought (Esc closes it)'], ['?', 'This list']]]
    ];
    return '<section id="keys-card"></section>' +
      '<details class="keys-all"><summary>All keys</summary>' + g.map(function (s) { return '<section><h3>' + s[0] + '</h3>' + keyRows(s[1]) + '</section>'; }).join('') + '</details>' +
      '<p class="meta">Send is never on a single key, so nothing goes out by accident.</p>';
  }
  /* The keys on the card in front of you, read from its buttons (menu items too: their keys work closed) */
  function cardKeys() {
    var seen = {}, rows = [];
    if (card && card.style.display !== 'none') card.querySelectorAll('[aria-keyshortcuts]').forEach(function (b) {
      if (b.disabled || b.closest('[hidden]:not(.menu)')) return;
      var k = b.getAttribute('aria-keyshortcuts').split(' ')[0];
      if (k === 'Escape' || seen[k]) return;
      var lab = (b.querySelector('b') || b.querySelector('span') || b).cloneNode(true);
      lab.querySelectorAll('kbd, svg, small').forEach(function (x) { x.remove(); });
      seen[k] = true; rows.push([k, esc(lab.textContent.trim())]);
    });
    if (!seen.E && card && card.style.display !== 'none' && theBox()) rows.push(['E', 'Tell Fuzz: into the card’s box']);
    return rows;
  }

  /* ---------- Layout ---------- */
  function layout() {
    var moods = [['good', 'Good'], ['okay', 'Okay'], ['tired', 'Tired'], ['over', 'Overloaded']];
    var MOOD_DOES = { good: 'We carry on, a longer stretch', okay: 'We carry on as we are', tired: 'Gentle ones first. The rest waits for tomorrow', over: 'Only what can’t wait, quickest first' };
    var moodBtns = CardActions.answers(moods.map(function (m) { return { act: '', label: m[1], small: MOOD_DOES[m[0]], cls: 'mood', face: Fuzz.mini(m[0], { cls: 'fz' }), attrs: 'data-pick="' + m[0] + '" aria-pressed="false"' }; }), { label: 'How are you doing?' });
    return '' +
    '<section class="triage" aria-labelledby="triage-h">' +
      '<div class="triage-top">' +
        '<h1 id="triage-h" class="sr">Triage</h1>' +
      '</div>' +
      '<section class="stage" id="stage">' +
        '<div class="fx" id="fx"></div>' +
        /* Fuzz and his bubble are for looking at. Screen readers hear outcomes from Say.announce instead of every quip. */
        '<div class="perch" id="perch"><div class="pwrap" id="pwrap" aria-hidden="true">' + window.FUZZ_SVG + '</div><div class="bubble" id="bubble"></div></div>' +
        '<div class="focusline" id="focusline" hidden></div>' +
        '<div class="echo" id="echo" aria-hidden="true" hidden>' + Fuzz.mini('good', { cls: 'echo-av' }) + '<span id="echo-t"></span></div>' +
        /* Working through a group: its name and how far along you are, above the card */
        '<div class="gband" id="gband" hidden></div>' +
        /* Outside the stack: inside it, the line pushed the card down while the ghost cards stayed put and covered it */
        '<p class="upnext" id="upnext" role="status" hidden></p>' +
        '<div class="stack" id="stack">' +
          '<article class="card" id="card"></article>' +
          '<article class="card checkin" id="checkin" hidden>' +
            '<div class="tagrow"><p class="eyebrow"><span class="eb-i"><span class="eb-sep" aria-hidden="true"></span><span class="tag tag--info">Quick pause</span></span></p></div>' +
            '<h2 id="ci-h" tabindex="-1">How are you doing?</h2><p class="meta">Totally optional. It takes about five seconds.</p>' +
            '<div id="ci-moods">' + moodBtns + '</div>' +
            '<div class="ci-follow" id="ci-follow"></div>' +
            '<div class="ci-break" id="ci-break" hidden><div class="breath" aria-hidden="true"></div><p class="ci-time" id="ci-time">5:00</p><p class="meta">Fuzz has the queue. Step away for a bit.</p><button class="btn primary" data-ci="back">I’m back</button></div>' +
            '<div id="ci-aside"></div><div id="ci-actions"></div>' +
          '</article>' +
          '<article class="card setupcard" id="setupcard" hidden aria-labelledby="sc-h"></article>' +
          '<article class="card focuscard" id="focuscard" hidden aria-labelledby="fo-h"></article>' +
        '</div>' +
        /* …and what you've answered so far, which Fuzz is collecting */
        '<div class="gtray" id="gtray" hidden></div>' +
      '</section>' +
      '<div class="triage-foot"><button type="button" class="linkbtn" id="dropbtn"></button><span aria-hidden="true">·</span><button type="button" class="linkbtn" id="parkbtn" aria-expanded="false" aria-controls="parkform" aria-keyshortcuts="T">Park a stray thought' + kbd('T') + '</button><span class="keys-sep" aria-hidden="true">·</span><button type="button" class="linkbtn keys-link" id="keysbtn" aria-keyshortcuts="?">Keys</button></div>' +
      '<dialog class="dlg keys-dlg" id="keysdlg" aria-labelledby="keys-h"><div class="dlg-in"><div class="dlg-top"><h2 id="keys-h">Keys</h2><button type="button" class="iconbtn" data-close aria-label="Close"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>' + keysHTML() + '</div></dialog>' +
      '<form class="parkform" id="parkform" hidden><label for="parktext">Park it without leaving this card</label><div class="parkrow"><input id="parktext" type="text" aria-describedby="parkhint" autocomplete="off" placeholder="A stray thought, in a few words"><button class="btn" type="submit">Park</button></div><p class="parkhint" id="parkhint">It goes to Parked and this card stays put. Fuzz brings a few parked things back each week, on days you have room, to ask if you still want them.</p></form>' +
      (LAB ? '<details class="playground"><summary>Fuzz mood lab <span>for refining the character</span></summary><div class="lab">' +
        '<div class="lab-row" role="group" aria-label="Moods">' + [['Idle', 'idle'], ['Eager', 'eager'], ['Thinking', 'thinking'], ['Working', 'working'], ['Happy', 'happy'], ['Proud', 'proud'], ['Grateful', 'grateful'], ['Sheepish', 'sheepish'], ['Puzzled', 'puzzled'], ['Worried', 'worried'], ['Bored', 'bored'], ['Sleepy', 'sleepy'], ['Caring', 'caring'], ['Stare', 'stare'], ['Screen off', 'chill']].map(function (m) { return '<button type="button" class="btn small" data-demo="mood" data-v="' + m[1] + '">' + m[0] + '</button>'; }).join('') + '</div>' +
        '<div class="lab-row" role="group" aria-label="Deadline levels">' + [['Due today', 1], ['Under 2 hours', 2], ['Under 30 min', 3]].map(function (m) { return '<button type="button" class="btn small" data-demo="rush" data-v="' + m[1] + '">' + m[0] + '</button>'; }).join('') + '</div>' +
        '<div class="lab-row" role="group" aria-label="Reactions">' + [['Hop', 'p:hop'], ['Spin', 'p:spin'], ['Bow', 'p:bow'], ['Wiggle', 'p:wiggle'], ['Wink', 'f:wink'], ['Stars', 'f:star'], ['Tip hat', 'f:tip'], ['Scan', 'f:scan'], ['Rev up', 'f:rev'], ['Dance', 'f:dance'], ['Confetti', 'confetti'], ['Hearts', 'hearts'], ['Check-in', 'checkin']].map(function (m) { return '<button type="button" class="btn small" data-demo="fx" data-v="' + m[1] + '">' + m[0] + '</button>'; }).join('') + '</div>' +
        '<div class="lab-row" role="group" aria-label="Speech">' + [['Short quip', 'short']].map(function (m) { return '<button type="button" class="btn small" data-demo="say" data-v="' + m[1] + '">' + m[0] + '</button>'; }).join('') + '</div>' +
        '<p class="note">Tap Fuzz for a boop, tug an antenna, or twist a knob. Calm mode (in Settings) removes flashes and gags.</p>' +
      '</div></details>' : '') +
    '</section>';
  }

  /* ---------- Stats, stack ---------- */
  function stats() {
    if (!root) return;
    var st = Store.get(), all = st.queue.length, cleared = Math.max(st.totalEver - all, 0), left = all - Store.deferredCount();
    Progress.render(cleared, cleared + boxes(left, cleared));
    /* count what's cleared, never what's left */
    document.getElementById('left').textContent = left === 0 ? 'All clear' : cleared ? '✓ ' + cleared : 'Ready';
  }
  /* The open boxes are the stretch to the next check-in (#9), never the whole queue: the cards still to come
     in it, or only what's left when that's fewer. Capped at the stretch, so cards an Undo puts back don't
     stretch it. While the check-in waits (something due, a group partway through), the card in front is one box. */
  function boxes(left, done) {
    var n = Math.min(Math.max(ciNextAt - done, 0), ciSize, left);
    return left && !n && !ciOpen ? 1 : n;
  }
  /* The cards underneath are only a stack: what's on them, or how many, stays out of view until each is the one
     in front. Except a group's: while you work through one, the rest of it shows bound together under the card. */
  function updateStack(arriveLast) {
    stack.querySelectorAll('.ghost').forEach(function (g) { g.remove(); });
    var q = Store.queue(), n = q[0] && q[0].block ? 0 : Math.min(Math.max(q.length - 1, 0), 3), r = q[0] && runFor(q[0]);
    for (var i = n; i >= 1; i--) {
      var g = document.createElement('div'); g.className = 'ghost' + (r && q[i] && r.ids.indexOf(q[i].id) > -1 ? ' bound' : '');
      g.style.transform = 'translateY(-' + (i * 9) + 'px) scale(' + (1 - i * 0.035) + ')';
      if (arriveLast && i === n && q.length - 1 <= 3) g.classList.add('arrive');
      stack.insertBefore(g, card);
    }
  }

  /* ---------- The card ---------- */
  function duePanel(it) {
    if (!it.due) return '';
    var d = it.due, tone = d.frac < 0.25 ? 'tight' : d.frac < 0.5 ? 'mid' : 'ok';
    return '<div class="duebox"><div class="duebox-top"><strong>' + esc(d.label) + '</strong><span class="due-' + tone + '">' + esc(d.left) + '</span></div><div class="dbar" aria-hidden="true"><div class="dbar-fill due-' + tone + '" style="width:' + Math.round(d.frac * 100) + '%"></div></div></div>';
  }
  /* The Schedule options are the core's (card.schedule_options; Store.scheduleOptions in this demo):
     moments the AI found come first, then times that fit how long is left. The panel only draws them. */
  function schedOpts(it) { return Store.scheduleOptions(it).filter(function (o) { return o.anchor.type !== 'exact'; }); }
  /* The visible key hint. Screen readers get aria-keyshortcuts on the button instead. */
  function kbd(k) { return '<kbd aria-hidden="true">' + k + '</kbd>'; }
  /* Close every open split menu, except the one in keep (the split just clicked) */
  function closeMenus(keep) {
    if (!root) return;
    root.querySelectorAll('.split').forEach(function (sp) {
      if (sp === keep) return;
      var m = sp.querySelector('.menu'); if (m) m.hidden = true;
      var b = sp.querySelector('.more-btn'); if (b) b.setAttribute('aria-expanded', 'false');
    });
  }
  var avoidSaid = {};   /* the neutral line of rule 14 is said once per card, not on every visit */
  function actionsHTML(it) {
    if (scheduling) {
      /* Three likely times first, then End of the list and an exact time. The rest wait behind More times,
         but only when there are at least two more: a single extra time just shows as a fourth tile. */
      var all = schedOpts(it), fold = !schedMore && all.length > 4, opts = fold ? all.slice(0, 3) : all;
      /* Every tile is a number, in order, so no letter here means something else on the card (E is Tell Fuzz,
         X is Not mine). M still opens More times. */
      var tiles = opts.map(function (o, n) { return { attrs: 'data-when="' + n + '"', label: esc(o.label), small: esc(Sched.hint(o)) }; });
      /* No time at all: it stays in triage and comes up after everything else */
      tiles.push({ attrs: 'data-sched="back"', label: 'End of the list', small: 'After everything else waiting here' });
      /* An exact time: opens the picker below the tiles */
      tiles.push({ attrs: 'data-sched="exact" aria-controls="exact" aria-expanded="false"', label: 'Exact time', small: 'Pick the day and time' });
      if (fold) tiles.push({ attrs: 'data-sched="more"', cls: ' when-more', label: 'More times', small: 'Later options', key: 'M' });
      tiles = tiles.map(function (x, n) {
        var keys = [n < 9 ? String(n + 1) : '', x.key || ''].filter(Boolean);
        return '<button type="button" class="when' + (x.cls || '') + '" ' + x.attrs + (keys.length ? ' aria-keyshortcuts="' + keys.join(' ') + '"' : '') + '><span>' + x.label + (n < 9 ? kbd(n + 1) : x.key ? kbd(x.key) : '') + '</span><small>' + x.small + '</small></button>';
      });
      var meta = it.state === 'review' ? 'Pick a rough time. The draft waits, unsent, and comes back then for your OK.'
        : it.result ? 'Pick a rough time. What Fuzz found waits, and comes back then to ask if it’s done.'
        : 'Pick a rough time. Fuzz finds the right moment around your day. Anything you told Fuzz on the card, he looks into before it comes back.';
      return '<div class="sched-panel"><h3 id="sched-h" tabindex="-1">When should this come back?</h3><p class="meta">' + meta + '</p>' +
        '<div class="when-grid">' + tiles.join('') + '</div>' +
        '<div class="exact" id="exact" role="group" aria-label="Exact time" hidden></div>' +
        '<div class="sched-links"><button type="button" class="linkbtn" data-sched="cancel" aria-keyshortcuts="Escape">Back to the card</button></div></div>';
    }
    if (askingWho === 'savefor') {
      var ppl = (it.people || []).filter(function (p) { return p.name; }).slice(0, 9);
      return '<div class="sched-panel"><h3 id="save-h" tabindex="-1">Who is it for?</h3><p class="meta">It goes on their page, for the next time you talk.</p>' +
        '<div class="quick" role="group" aria-label="People on this task">' + ppl.map(function (p, i) { return '<button type="button" class="chip" data-savewho="' + esc(p.name) + '" aria-keyshortcuts="' + (i + 1) + '">' + esc(p.name) + kbd(i + 1) + '</button>'; }).join('') + '</div>' +
        '<div class="sched-links"><button type="button" class="linkbtn" data-act="wait-cancel" aria-keyshortcuts="Escape">Back to the card</button></div></div>';
    }
    if (askingWho) {
      /* Waiting is for when you're blocked until someone gets back to you, so it names who. Their own work isn't yours to track. */
      var names = Store.waitNames(it);
      return '<form class="sched-panel" id="wait-form"><h3 id="wait-h"><label for="wait-who">Who are you waiting on?</label></h3>' +
        '<p class="meta">Only when you’re blocked until they get back to you. Fuzz checks back in a few days, sooner if they reply. If it’s their task, not yours, let it go instead.</p>' +
        (names.length ? '<div class="quick" role="group" aria-label="People on this task">' + names.map(function (nm, i) { return '<button type="button" class="chip" data-who="' + esc(nm) + '" aria-keyshortcuts="' + (i + 1) + '">' + esc(nm) + kbd(i + 1) + '</button>'; }).join('') + '</div>' : '') +
        '<div class="parkrow"><input id="wait-who" type="text" autocomplete="off" placeholder="A name" value="' + esc(edits[it.id + ':who'] || '') + '"><button class="btn primary" type="submit">Wait on them</button></div>' +
        '<div class="sched-links"><button type="button" class="linkbtn" data-act="wait-cancel" aria-keyshortcuts="Escape">Back to the card</button></div></form>';
    }
    if (booking) {
      /* Book time: you'll do it then, so the time is held. It comes back first in the list, in work mode. */
      var bo = Store.bookOptions(it);
      return '<div class="sched-panel"><h3 id="book-h" tabindex="-1">When will you do it?</h3><p class="meta">' + esc(it.sizeLabel ? it.sizeLabel + '. ' : '') + 'Fuzz holds the time, and the task opens first in the list when it starts.</p>' +
        '<div class="when-grid">' + (bo.length ? bo.map(function (o, n) { return '<button type="button" class="when" data-book="' + n + '" aria-keyshortcuts="' + (n + 1) + '"><span>' + esc(o.label) + kbd(n + 1) + '</span><small>' + esc(o.focus ? 'In a Focus time slot' : o.note || 'Not a focus slot') + '</small></button>'; }).join('') : '<p class="meta">No free time before it’s due. Try Later instead.</p>') + '</div>' +
        '<div class="sched-links"><button type="button" class="linkbtn" data-act="book-cancel" aria-keyshortcuts="Escape">Back to the card</button></div></div>';
    }
    if (pausing) {
      /* Pause the working card: a line on where you left off, for when you pick it up */
      return '<form class="sched-panel" id="pause-form"><h3><label for="pause-q">Where did you leave off?</label></h3><p class="meta">Optional. It goes in the notes, so picking it up again is quick.</p>' +
        '<div class="parkrow"><input id="pause-q" type="text" autocomplete="off" placeholder="Drafted the intro; numbers next"><button class="btn primary" type="submit">Pause</button></div>' +
        '<div class="sched-links"><button type="button" class="linkbtn" data-act="pause-cancel" aria-keyshortcuts="Escape">Back to it</button></div></form>';
    }
    if (wayOpen || it.inTheWay) {
      /* What's in the way? Asked once when a card sits in front a while, or after two trips to the end of the list.
         Each cause is an answer (wayAnswers), and picks the lead Fuzz would use (rule 14). */
      return '<div class="way" id="way">' + CardActions.render({ cls: 'way-actions', row: [{ verb: 'notnow', act: 'way-notnow' }] }) +
        (it.inTheWay ? '' : '<div class="sched-links"><button type="button" class="linkbtn" data-act="way-dismiss" aria-keyshortcuts="Escape">Never mind</button></div>') + '</div>';
    }
    /* The standing stacks (rule 15), the same moves in the same order wherever they appear. work() leaves out the one that leads. */
    var claude = { verb: 'claude', label: 'Work in ' + Store.workIn };
    var work = function (not) {
      return [].concat(not === 'helpstart' || it.handedBack ? [] : ['helpstart'], not === 'startfocus' || !canFocus(it) ? [] : ['startfocus']);
    };
    var ASSIGN = function (not) { return { verb: 'assign', menu: { theme: 'work', items: work(not).concat([claude]) } }; };
    var WORK = Object.assign({}, claude, work().length ? { menu: { theme: 'work', items: work() } } : {});
    var LATER = function (items) { return { verb: 'schedule', menu: { theme: 'time', items: items } }; };
    var DONE = { verb: 'done', menu: { theme: 'status', items: ['park', 'waiting', 'theirs'].concat(saveForItem(it)) } };
    if (it.blockEnd) {
      /* Booked time is over ("How far did you get?"): Done leads; Keep going runs it on; the rest is booked or paused */
      return CardActions.render({ cls: 'working-actions', lead: 'done', row: [{ verb: 'assign', menu: { theme: 'work', items: [claude] } }, 'keepgoing', LATER([{ verb: 'book', label: 'Book the rest' }, 'pause'])] });
    }
    if (it.block) {
      /* Booked time has started and you are in Triage: the calendar link starts Focus time, and so does this card */
      return CardActions.render({ cls: 'working-actions', lead: 'startfocus', row: [ASSIGN('startfocus'), LATER(['afterothers']), DONE] });
    }
    if (it.state === 'review') return reviewActionsHTML(it);
    /* A result: what Fuzz found is the thing you asked for, so Done leads and Send Fuzz further is the way to go on with it.
       Not sure yet? Later opens the Schedule picker, and the result comes back to ask again. What Fuzz could do next, when he
       has something, is in the answer area above. */
    if (it.result) return CardActions.render({ cls: 'result', lead: DONE, row: [{ verb: 'assign', label: 'Send Fuzz further' }, 'schedule'] });
    /* Someone said it's finished: Fuzz asks before closing it */
    if (it.looksDone) return CardActions.render({ lead: DONE, row: [ASSIGN(), LATER(['book', 'afterothers'])] });
    if (it.joinReply) {
      /* A late ask from a thread whose reply waits for your OK: joining that reply leads */
      return CardActions.render({ line: it.joinReason || 'A reply to this thread is waiting for your OK.', lead: 'joinreply', row: [ASSIGN(), LATER(['book', 'afterothers']), DONE] });
    }
    if (hasAnswers(it) && !it.forceBig) {
      /* The answers are above, one click each, so nothing here is filled (rule 1). Fuzz's own questions (Triage time, what gets
         in your way) are only their answers; on a handback, Hand it to Fuzz means "you choose", or takes what you typed. */
      return CardActions.render({ row: (it.askOnly ? [] : ['assign']).concat([it.askOnly ? 'schedule' : LATER(['book', 'afterothers']), DONE]) });
    }
    if (Store.isBig(it)) {
      /* A big one is booked or pushed, never ground through in Triage (docs/book-then-work.md): Book time leads with Fuzz's
         slot ready, Hand it to Fuzz sits beside it, and the other ways to take it wait behind its chevron */
      return CardActions.render({ cls: 'big-choice', line: (it.sizeLabel ? it.sizeLabel + '. ' : '') + 'A big one. Want a time for it?', lead: 'book', row: [ASSIGN(), LATER(['afterothers']), DONE] });
    }
    if (it.saveSuggest) {
      /* A thing to say to someone, not do, and not due before you'd talk: Save for Dana leads, with Fuzz's line on why
         (docs/one-on-ones.md, 2). You still decide: the rest is the ordinary card's. */
      var sf = it.saveSuggest;
      return CardActions.render({ cls: 'save-suggest', line: sf.line,
        lead: { verb: 'savefor', label: 'Save for ' + sf.first, attrs: 'data-person="' + esc(sf.name) + '"' },
        row: [ASSIGN(), LATER(['book', 'afterothers']), { verb: 'done', menu: { theme: 'status', items: ['park', 'waiting', 'theirs', 'letgo'] } }] });
    }
    /* Rule 14: a task already sent to the end of the list once leads with the cheapest way to start, under one short,
       neutral line that is said once. Same keys, same row shape; nothing is counted and nothing is red. */
    if (it.afterOthers) {
      return CardActions.render({ cls: 'avoided', line: avoidSaid[it.id] ? '' : 'This one has waited its turn. Want a smaller first step?', lead: 'helpstart', row: [ASSIGN('helpstart'), LATER(['book']), DONE] });
    }
    /* A task that waited in the old queue, one whose booked time went by, or one Fuzz thinks needs a time (ask_book): Book time leads, with Fuzz's slot ready */
    if (it.suggested === 'book') return CardActions.render({ lead: 'book', row: [ASSIGN(), LATER(['afterothers']), DONE] });
    /* An ordinary task: hand it to Fuzz leads. A small one you do yourself: do it, then press Done */
    return CardActions.render({ lead: 'assign', row: [WORK, LATER(['book', 'afterothers']), DONE] });
  }
  /* Start Focus time, on a task you could sit down and do now (rule 15). Never while Focus time is already running. */
  function canFocus(it) { return !!(window.DeepWork && DeepWork.canStart && DeepWork.canStart(it)) && !it.saveSuggest; }

  /* ---------- The answer area (rule 16): under the question, above the box for Fuzz and the buttons ---------- */
  /* A task card's answers: what's in the way, or the ones Fuzz offered. None while a picker has the buttons' place. */
  function answersHTML(it) {
    if (scheduling || askingWho || booking || pausing) return '';
    if (wayOpen || it.inTheWay) return CardActions.answers([
      { act: 'way-big', label: 'This is a big one', small: 'Book time, after the others, or help me start' },
      { act: 'way-decide', label: 'I can’t decide', small: 'Fuzz lays out the options with one it suggests' },
      { act: 'way-draft', label: 'I don’t want to write it', small: 'Fuzz drafts it for your OK' }], { label: 'What’s in the way', line: 'What’s in the way? No wrong answer. Pick the closest.' });
    if (!answersOnTask(it)) return '';
    return CardActions.answers(it.quick.map(function (q, i) { var a = answerParts(q); return { quick: i, label: a.label, small: a.instr, pick: !i && !it.askOnly && !it.result }; }),
      it.result ? { label: 'What Fuzz can do next', line: 'Or have me do this next:' } : {});
  }
  /* The answers are on the card: Fuzz offered some, and it isn't back to ask something else */
  function answersOnTask(it) {
    return it.kind === 'task' && it.state === 'triage' && !isComeback(it) && !it.block && !it.blockEnd && !it.joinReply && !it.looksDone && !it.forceBig && hasAnswers(it);
  }
  function isComeback(it) { return !!(it.review || it.checkBack || it.putOff || (it.stage === 'stale' && !keptStale[it.id])); }

  /* If you're still not sure (rule 6): the press that would settle it says what it will do */
  var SETTLES = { keep_separate: 'I’ll keep them separate', different: 'I’ll treat them as different people', mine: 'I’ll keep it on your list', no: 'I’ll take that as a no',
    keep_going: 'I’ll leave it as it is', looks_right: 'I’ll go with what’s here', help: 'I’ll put you down as helping', keep: 'I’ll keep it on their page', not_decision: 'I won’t save it as a decision' };
  function settleLine(it) { return it.settles ? 'If you’re still not sure, ' + (SETTLES[it.settles] || 'I’ll stop asking about this one') + '.' : ''; }
  /* The free way out on S (rule 6): Not sure yet on a question, Not now on an offer. Neither decides anything. */
  function wayOut(it) {
    var o = it.cardOptions || [];
    return o.indexOf('not_sure') > -1 ? { verb: 'notsure', dv: 'not_sure' } : { verb: 'notnow', dv: it.cardKind === 'one_on_one' || it.cardKind === 'rhythm_best' ? 'not_now' : 'later' };
  }
  /* The box for Fuzz on every card that isn't a task's or a draft's (rule 13): right above the buttons, on E, and it goes along
     with whatever you press. On a new word or a wrong message, what you type is the answer itself. */
  function noteHTML(it) {
    var nv = edits[it.id + ':note'] !== undefined ? edits[it.id + ':note'] : (it.hint || ''), open = !!planOpen[it.id], own = it.boxLabel && ['Anything that helps?', 'Anything else Fuzz needs?'].indexOf(it.boxLabel) < 0;
    return (nv.trim() ? '<div class="plan" id="plan"' + (open ? ' hidden' : '') + '><p class="lbl">' + esc(own ? it.boxLabel : 'You’re telling Fuzz') + '</p><p class="plantext" id="plantext">' + esc(nv) + '</p><button type="button" class="linkbtn inline" data-act="tellfuzz" aria-keyshortcuts="E">Change it' + kbd('E') + '</button></div>'
      : '<button type="button" class="linkbtn inline addnote" data-act="tellfuzz" aria-keyshortcuts="E"' + (open ? ' hidden' : '') + '>Tell Fuzz something' + kbd('E') + '</button>') +
      '<div class="instr" id="planedit"' + (open ? '' : ' hidden') + '><div class="instr-top"><label for="note">' + esc(own ? it.boxLabel : 'Tell Fuzz') + '</label><span class="instr-side"><span>It goes along with what you press.</span>' + Dictate.button('note', 'Dictate a note') + '</span></div><textarea id="note" rows="2" placeholder="' + esc(it.placeholder || '') + '">' + esc(nv) + '</textarea>' +
      Composer.typing([['Esc', 'Keep it, keys back']]) + '</div>';
  }
  /* A card about one question or one offer: its answers, the box, its buttons */
  function askCard(it, answers, spec, o) {
    var line = settleLine(it); if (line && !spec.line) spec.line = line;
    /* on a question it reads Not sure yet, whichever way the core knows it (rule 6) */
    if (answers && answers.length) spec.row = spec.row.map(function (s) { return s.verb === 'notnow' ? Object.assign({}, s, { verb: 'notsure', act: s.act }) : s; });
    return CardActions.answers(answers || [], o) + noteHTML(it) + '<div id="actions">' + CardActions.render(spec) + '</div>';
  }

  /* The drop zone shows only while a file is dragged onto the screen; + is the way in otherwise */
  function dropHTML() {
    return '<div class="drop" id="adrop" hidden><button type="button" class="dropbtn" id="adropbtn" tabindex="-1"><span class="dropicon" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg></span>' +
      '<span class="droptxt"><b>Drop files anywhere</b><small>Fuzz reads them with your instructions. They show up under Sources.</small></span></button>' +
      '<input type="file" id="afile" multiple hidden></div>';
  }
  function addFiles(list) {
    var it = cur(), picked = Array.prototype.slice.call(list || []);
    if (!it || !picked.length) return;
    /* A file you just added is part of what you're asking: it's picked to read with the instructions */
    picked.forEach(function (f) { setRef(it, { title: f.name }, true); });
    Store.attach(it.id, picked);
    var line = picked.length === 1 ? 'Got ' + picked[0].name + '. I’ll read it with the task.' : 'Got ' + picked.length + ' files. I’ll read them with the task.';
    Fuzz.say(line, { type: false }); Say.announce(line);
  }

  /* Sources you point Fuzz to with this ask. A source is known by its core id, or by its name until it has one
     (a file still uploading), so a pick made by name still holds once the core's copy arrives. */
  function srcKey(s) { return s.id != null ? 'id:' + s.id : 'name:' + s.title; }
  function isPicked(it, s) { var r = refs[it.id] || []; return r.indexOf(srcKey(s)) > -1 || r.indexOf('name:' + s.title) > -1; }
  function pickedRefs(it) { return it.sources.filter(function (s) { return isPicked(it, s); }); }
  function setRef(it, s, on) {
    var r = (refs[it.id] || []).filter(function (k) { return k !== srcKey(s) && k !== 'name:' + s.title; });
    if (on) r.push(srcKey(s));
    refs[it.id] = r;
  }
  function refChipsHTML(it) {
    var on = pickedRefs(it);
    if (!on.length) return '';
    return '<ul class="refchips" aria-label="Fuzz reads these first">' + on.map(function (s) {
      return '<li class="refchip"><span class="pill pill--muted">' + esc(s.type) + '</span><span class="refchip-t">' + esc(s.title) + '</span>' +
        '<button type="button" class="refx" data-unref="' + esc(srcKey(s)) + '" aria-label="Don’t point Fuzz to ' + esc(s.title) + '"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></li>';
    }).join('') + '</ul>';
  }
  /* + adds a source to this ask, as in a chat box: upload a file, or pick one the task already has */
  function refsHTML(it, micFor) {
    var n = it.sources.length, open = !!refPick[it.id] && n > 0;
    var menu = '<button type="button" role="menuitem" data-act="upload"><b>Upload files</b><span>Or drag them anywhere onto the screen.</span></button>' +
      (n ? '<button type="button" role="menuitem" data-act="refpick"><b>Pick from Sources</b><span>' + n + (n === 1 ? ' source' : ' sources') + ' on this task to point Fuzz to.</span></button>' : '');
    return Composer.bar({
      plus: Composer.plus({ act: 'plus', menuId: 'plusmenu', label: 'Add a source for Fuzz', title: 'Add a source', menuLabel: 'Add a source', body: menu }),
      mic: { for: micFor || 'instr', label: micFor === 'revise-text' ? 'Dictate what to change' : 'Dictate instructions' },
      after: '<div class="refchips-wrap" id="refchips">' + refChipsHTML(it) + '</div>' }) +
      '<fieldset class="refpick" id="refpick"' + (open ? '' : ' hidden') + '><legend>Point Fuzz to these sources</legend>' + it.sources.map(function (s) {
        return '<label class="refopt"><input type="checkbox" data-ref="' + esc(srcKey(s)) + '"' + (isPicked(it, s) ? ' checked' : '') + '><span class="pill pill--muted">' + esc(s.type) + '</span><span class="refopt-t">' + esc(s.title) + '</span></label>';
      }).join('') + '<button type="button" class="linkbtn refpick-done" data-act="refpick">Done</button></fieldset>';
  }
  function plusMenu(open, keepFocus) {
    var m = $('#plusmenu'), b = card.querySelector('[data-act="plus"]'); if (!m || !b) return;
    m.hidden = !open; b.setAttribute('aria-expanded', String(open));
    if (open) m.querySelector('button').focus(); else if (!keepFocus) b.focus();
  }
  function paintRefs() { var it = cur(), el = $('#refs'); if (it && el) el.innerHTML = refsHTML(it, el.dataset.for); }
  function paintRefChips() { var it = cur(), el = $('#refchips'); if (it && el) el.innerHTML = refChipsHTML(it); }

  function richAvail(it) {
    var a = [];
    if (it.conversation.length) a.push(['conversation', 'Conversation', it.conversation.length]);
    if (it.contextMd) a.push(['context', 'Context', null]);
    else if (it.context.length) a.push(['context', 'Context', it.context.length]);
    if (it.people && it.people.length) a.push(['people', 'People', it.people.length]);
    if (it.code && it.code.length) a.push(['code', 'Code', it.code.length]);
    if (it.log.length) a.push(['done', 'Done so far', it.log.length]);
    if (it.sources.length) a.push(['sources', 'Sources', it.sources.length]);
    return a;
  }
  function richHTML(it) {
    var avail = richAvail(it);
    if (!avail.length) return '';
    var t = avail.some(function (a) { return a[0] === tab; }) ? tab : avail[0][0];
    var tabs = avail.map(function (a) { var on = a[0] === t; return '<button type="button" role="tab" class="tabbtn" id="tab-' + a[0] + '" data-tab="' + a[0] + '" aria-selected="' + on + '" aria-controls="tabpanel" tabindex="' + (on ? 0 : -1) + '">' + a[1] + (a[2] == null ? '' : '<span>' + a[2] + '</span>') + '</button>'; }).join('');
    var body = '';
    if (t === 'conversation') body = '<ol class="convo">' + it.conversation.map(function (m) { var you = m.who === 'You'; return '<li class="' + (you ? 'you' : 'fuzz') + '"><span class="who">' + (you ? '' : Fuzz.mini('good', { cls: 'who-av' })) + esc(m.who) + ' · <span>' + esc(m.time) + '</span></span><span class="bub">' + esc(m.text) + '</span></li>'; }).join('') + '</ol>';
    else if (t === 'context' && it.contextMd) body = '<div class="md">' + UI.md(it.contextMd) + '</div>';
    else if (t === 'context') body = '<ul class="ctx">' + it.context.map(function (c) { return '<li><i aria-hidden="true"></i><span>' + esc(c) + '</span></li>'; }).join('') + '</ul>';
    else if (t === 'people') body = UI.peopleHTML(it.people);
    else if (t === 'code') body = CodeView.section(it.code, 'card:' + it.id);
    else if (t === 'done') body = UI.logHTML(it.log);
    else body = UI.sourcesHTML(it.sources);
    return '<div class="tabs" role="tablist" aria-label="More about this task">' + tabs + '</div><div class="tabbody" id="tabpanel" role="tabpanel" aria-labelledby="tab-' + t + '" tabindex="0">' + body + '</div>';
  }

  function showTab(name) {
    tab = name; $('#rich').innerHTML = richHTML(cur());
    var tb = $('#tab-' + name); if (tb) tb.focus();
  }

  /* The top line, one flowing line: what changed (Updated, Handed back…), where it came from, then (withMeta)
     its age, size, group and deliverable as quiet text, and the due time last. Nothing sits between the question
     and the decision. Each item carries its own separator, and the line hides the one that would start a row. */
  function ebItem(html, sep) { return '<span class="eb-i"><span class="eb-sep" aria-hidden="true">' + (sep ? '·' : '') + '</span>' + html + '</span>'; }
  function tagrow(it, extra, withMeta) {
    var tags = extra || '';
    if (it.handedBack) tags += '<span class="tag">Handed back</span>';
    if (it.updated) tags += '<span class="tag">Back again</span>';
    if (it.kind === 'dup') tags += '<span class="tag tag--info">Possible duplicate</span>';
    if (it.isNew) tags += '<span class="tag tag--ok">Just captured</span>';
    var h = tags.split('</span>').filter(Boolean).map(function (t) { return ebItem(t + '</span>'); }).join('');
    if (it.source) h += ebItem('<span class="src">' + esc(it.source + (it.who ? ' · ' + it.who : '')) + '</span>');
    h += withMeta ? metaHTML(it) : '';
    return '<div class="tagrow"><p class="eyebrow">' + h + ebItem('<span class="tag due" id="duetag" hidden></span>') + '</p></div>';
  }
  function metaHTML(it) {
    var h = '';
    /* how old it is, as a plain fact: no "Aging" or "Sitting", no warning dot (stale cards are asked about, not accused) */
    if (it.age) h += ebItem('<span class="eb" title="' + esc(it.age + ' old') + '">' + esc(it.age) + '</span>', true);
    if (it.sizeLabel) h += ebItem('<span class="eb' + (Store.isBig(it) ? ' eb-warn' : '') + '" title="' + esc(it.sizeLabel) + '">' + esc(it.sizeLabel.split(' · ')[0]) + '</span>', true);
    var g = Store.groupOf(it);
    if (g) h += ebItem('<button type="button" class="eb eb-link" data-act="group" title="' + esc(Store.partOf(it, true)) + '" aria-label="' + esc(Store.partOf(it, true)) + '. Open the group">' + esc(g.title) + '</button>', true);
    if (it.deliverable) h += ebItem('<button type="button" class="eb eb-link" data-act="forline" title="For ' + esc(it.deliverable.title) + '">For ' + esc(it.deliverable.title) + '</button>', true);
    if (it.series) h += ebItem('<button type="button" class="eb eb-link" data-act="serline" title="' + esc(Store.seriesLine(it)) + '">' + esc(Store.seriesLine(it)) + '</button>', true);
    /* a cross-series hint: this task also moves another series along */
    if ((it.alsoTouches || []).length) h += ebItem('<span class="eb" title="It also touches ' + esc(it.alsoTouches.map(function (s) { return s.name; }).join(', ')) + '">Helps ' + esc(it.alsoTouches[0].name) + ' too</span>', true);
    return h;
  }
  /* The question leads the card. "The one thing to decide" stays for screen readers only. */
  function askHTML(text) {
    return '<h2 class="ask" id="ask" tabindex="-1"><span class="sr">The one thing to decide: </span>' + esc(text) + '</h2>';
  }
  function titleHTML(it, asHeadline) {
    return asHeadline ? '' : '<div class="title-block"><h3 class="task-title">' + esc(it.title) + '</h3></div>';
  }
  /* ---------- Working through a group ----------
     A group's cards come one at a time, back to back. While you go through them a band above the card names
     the group with a dot per ask, and a tray under it shows what you've answered, which Fuzz is collecting:
     tap a chip to bring that card back and answer it again. After the last one the tray folds into Fuzz and
     he says what he'll do. The core holds what you hand Fuzz until then, and works it as one claim. */
  var grun = null;   /* {gid, title, source, ids, entered} */
  var GROUP_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="5" rx="1.5"/><rect x="3" y="13" width="18" height="5" rx="1.5"/></svg>';
  function inGroupQueue(gid) { return Store.queue().filter(function (i) { return i.group === gid && !i.atEnd; }); }
  /* The run this card belongs to: the one under way, or a new one when its group has two or more cards waiting */
  function runFor(it) {
    var g = it && Store.groupOf(it); if (!g) return null;
    var q = inGroupQueue(g.id);
    if (grun && grun.gid === g.id) { q.forEach(function (i) { if (grun.ids.indexOf(i.id) < 0) grun.ids.push(i.id); }); return grun; }
    if (q.length < 2 || q.indexOf(it) < 0) return null;
    return { gid: g.id, title: g.title, source: g.source, ids: q.map(function (i) { return i.id; }), entered: false };
  }
  function answeredIn(r) { return r.ids.filter(function (id) { return !Store.inQueue(id); }); }
  function runOver(r) { return r && r.ids.length && answeredIn(r).length === r.ids.length; }
  /* What you answered, as the chip says it */
  function saidOn(it) {
    if (!it) return 'Answered';
    if (it.state === 'waiting') return 'Waiting on ' + (it.waitingOn || 'someone');
    if (it.state === 'letgo') return it.theirs ? 'Not mine' : 'Let go';
    if (it.state === 'dropped') return 'Dropped';
    if (it.state === 'triage' || it.state === 'resolved') return 'Answered';
    return UI.status(it.state)[0] || 'Answered';
  }
  function whereFrom(r) { return r.source === 'email' ? 'This email' : r.source === 'meeting' ? 'That meeting' : r.source === 'slack' ? 'Those messages' : '“' + r.title + '”'; }
  function paintRun(it) {
    var band = $('#gband'), tray = $('#gtray'); if (!band) return;
    var r = it ? runFor(it) : grun;
    if (r && r !== grun) { grun = r; Store.setRun(r.gid); }
    if (!grun || (it && grun.ids.indexOf(it.id) < 0 && !runOver(grun))) { band.hidden = true; tray.hidden = true; return; }
    var done = answeredIn(grun), n = grun.ids.length, at = Math.min(done.length + 1, n);
    band.innerHTML = '<div class="gband-t">' + GROUP_SVG + '<span><span class="gband-k">Working through</span> ' + esc(grun.title) + '</span></div>' +
      '<ol class="gdots" aria-hidden="true">' + grun.ids.map(function (id) { var d = done.indexOf(id) > -1, now = it && it.id === id; return '<li class="' + (d ? 'on' : now ? 'now' : '') + '"></li>'; }).join('') + '</ol>' +
      '<span class="sr" aria-live="polite">' + esc(grun.title) + ', ask ' + at + ' of ' + n + '</span>' +
      '<button type="button" class="linkbtn" data-run="later">Finish later</button>';
    band.hidden = false;
    tray.innerHTML = done.length ? '<p class="gtray-h">' + Fuzz.mini('good', { cls: 'gtray-av' }) + 'Collecting your answers</p><ul class="gchips">' + done.map(function (id) {
      var x = Store.item(id), lab = saidOn(x), fixed = !x || x.state === 'resolved' || x.state === 'dropped';
      return '<li><button type="button" class="gchip" data-run-chip="' + esc(id) + '"' + (fixed ? ' disabled' : '') + ' aria-label="' + esc((x ? x.title : 'This ask') + ': ' + lab + (fixed ? '' : '. Bring it back to answer again')) + '"><span class="gchip-t">' + esc(x ? x.title : '') + '</span><span class="gchip-a">' + esc(lab) + '</span></button></li>';
    }).join('') + '</ul>' : '';
    tray.hidden = !done.length;
  }
  /* Fuzz's line once he has every answer: the core's plan in live mode, else worked out from the tray */
  function planLine(r) {
    var line = Live.on() && Live.takeCollected(); if (line) return line;
    var mine = r.ids.map(Store.item).filter(Boolean), k = mine.filter(function (x) { return x.state === 'working' || x.state === 'queued'; }).length;
    var num = ['', 'it', 'the two', 'the three', 'the four', 'the five'][k] || 'the ' + k;
    return 'Got all ' + r.ids.length + '.' + (k > 1 ? ' I’ll look into ' + num + ' together' + (r.source === 'email' || r.source === 'slack' ? ' and draft one reply' : '') + '.' : k ? ' I’ll get on it.' : ' Nothing for me this time.');
  }
  /* Starting a group: Fuzz says so, and starts collecting */
  function enterRun() {
    if (!grun || grun.entered) return false;
    grun.entered = true;
    Fuzz.setMood('eager'); if (!Fuzz.isCalm()) Fuzz.fxOn('scan', 900);
    var line = whereFrom(grun) + ' has ' + grun.ids.length + ' asks. Let’s go through them, then I’ll pull it together.';
    Fuzz.say(line, { type: false }); Say.announce(line);
    setTimeout(function () { if (alive && Fuzz.mood() === 'eager') Fuzz.setMood('thinking'); }, 2200);
    return true;
  }
  /* The last answer is in: the tray folds into Fuzz, he says the plan, and the band goes */
  async function exitRun() {
    var r = grun; grun = null; Store.setRun(null);
    var tray = $('#gtray'), band = $('#gband'), bot = root.querySelector('#bot');
    var chips = tray ? [].slice.call(tray.querySelectorAll('.gchip')) : [];
    if (chips.length && bot) await Promise.all(chips.map(function (c, i) { return sleep(i * 70).then(function () { return Fuzz.flyTo(c, bot, { scale: 0.12, rot: -10, dur: 520 }); }); }));
    if (tray) tray.hidden = true;
    if (band) band.hidden = true;
    var line = planLine(r);
    Fuzz.setMood('happy'); if (!Fuzz.isCalm()) Fuzz.fxOn('rev', 1000); Fuzz.pAnim('hop');
    Fuzz.say(line, { type: false }); Say.announce(line);
    await sleep(1400);
    if (Fuzz.mood() === 'happy') Fuzz.setMood('idle');
  }
  /* Finish later: Fuzz goes ahead with what you've answered; the rest go to the end of the list */
  function finishLater() {
    if (!grun || busy) return;
    var r = grun, g = Store.group(r.gid), rest = r.ids.filter(function (id) { return Store.inQueue(id); });
    grun = null; Store.setRun(null); paintRun(null);
    var say = function (line) { Fuzz.setMood('caring'); line = line || 'Okay. I’ll go ahead with what you’ve told me; the rest come back later.'; Fuzz.say(line, { type: false }); Say.announce(line); };
    if (Live.on() && g && g.coreId) Live.finishLater(g.coreId).then(say, function (e) { Say.tell('That didn’t work: ' + e.message, { stay: true }); });
    else { rest.forEach(function (id) { Store.toBack(id); }); say(); V.refresh(); }
  }
  /* A chip in the tray: bring that card back to the front to answer it again */
  function reopenAsk(id) {
    var it = Store.item(id); if (!it || busy) return;
    offer('Brought “' + it.title + '” back to answer again.', Store.track([id], function () { Store.bringBack(id, 'front'); }));
    Fuzz.setMood('idle'); Fuzz.say('Sure, let’s look at that one again.', { type: false });
    V.refresh();
  }
  function findingHTML(it) {
    return '<div class="finding"><span class="finding-tag">' + esc(it.aiHeading || 'What Fuzz did') + '</span>' + Fuzz.mini('good', { cls: 'finding-av' }) + '<p>' + UI.text(it.aiNote) + '</p></div>';
  }
  /* shownAbove: the finding already sits above the instructions, so it isn't repeated here */
  function contextHTML(it, isTask, shownAbove, rich) {
    var h = '';
    var last = it.log.filter(function (l) { return !l.undone && !l.undo; })[0];
    if (isTask && (it.handedBack || it.updated || it.log.length >= 3) && last) {
      h += '<p class="leftoff"><strong>Where you left off.</strong> ' + esc(last.text) + '</p>';
    }
    if (it.aiNote && !shownAbove) h += '<section class="ainote"><h3>' + esc(it.aiHeading || 'What Fuzz did') + '</h3><p>' + UI.text(it.aiNote) + '</p></section>';
    if (isTask && it.firstStep) h += '<section class="firststep"><h3>Smallest first step · two minutes</h3><p>' + esc(it.firstStep) + '</p></section>';
    if (it.effect) h += '<section class="effect"><h3>What this changes</h3><p>' + esc(it.effect) + '</p></section>';
    if (isTask || rich) h += '<section id="rich" class="rich">' + richHTML(it) + '</section>';
    return h;
  }
  function evidenceHTML(it) {
    var h = '';
    if (it.kind === 'entity' && it.entity === 'person') {
      h += '<div class="profiles">' + it.profiles.map(function (p) { return profileHTML(p.where, p.name, p.detail, p.seen); }).join('') + '</div>';
    }
    if (it.kind === 'entity' && it.entity === 'term') {
      h += '<ul class="mentions">' + it.mentions.map(function (m) { return '<li><span class="pill pill--muted">' + esc(m.where) + '</span><span>' + esc(m.text) + '</span></li>'; }).join('') + '</ul>';
    }
    /* Is it yours? shows what was actually said, and by whom, before you answer */
    if (it.kind === 'entity' && it.entity === 'is_task' && it.asks) {
      h += '<fieldset class="asks"><legend>Tick the ones that are yours</legend><ul class="mentions">' + it.asks.map(function (a) {
        return '<li><label class="check"><input type="checkbox" data-ask="' + a.id + '"' + (edits[it.id + ':ask' + a.id] ? ' checked' : '') + '> <span>' + esc(a.title) + '</span></label></li>';
      }).join('') + '</ul></fieldset>';
    }
    if (it.kind === 'entity' && it.entity === 'is_task') {
      var said = it.sources.filter(function (s) { return s.quote; });
      if (said.length) h += '<ul class="mentions">' + said.map(function (s) { return '<li><span class="pill pill--muted">' + esc(s.title || s.type) + '</span><span>' + esc(s.quote) + '</span></li>'; }).join('') + '</ul>';
    }
    /* Is it this one? The message Fuzz found, where and from whom, and whether you already have it */
    if (it.kind === 'entity' && it.entity === 'missed' && it.found) {
      var fd = it.found;
      h += '<ul class="mentions"><li><span class="pill pill--muted">' + esc(fd.where) + '</span><span>' + esc(fd.quote) + '</span></li></ul>';
      if (fd.link) h += '<p class="meta"><a href="' + esc(fd.link) + '" target="_blank" rel="noopener">Open the message</a></p>';
      if (fd.ask && !fd.already) h += '<p class="meta">That’s the one makes this task “' + esc(fd.ask) + '”, and Fuzz learns from having missed it.</p>';
      if (fd.already) h += '<p class="meta">You already have this as “' + esc(fd.already) + '”. That’s the one keeps that task and lets this one go.</p>';
    }
    /* A standing grant says what it commits you to before you choose it */
    if (it.kind === 'entity' && it.entity === 'permission' && !it.kickoffAsk) h += '<p class="sendnote">Allow once covers this task. Always allow means Fuzz won’t ask about this again.</p>';
    if (it.kind === 'dup') {
      var o = Store.item(it.dupOf);
      h += '<div class="profiles">' + profileHTML('Already in your queue', o ? o.title : '', o ? o.source + ' · ' + o.who : '', o ? o.age + ' old' : '');
      /* The same ask that came in more than once: each one, and one answer for them all */
      if (it.dupes) h += it.dupes.map(function (d) {
        return profileHTML('Came in again', d.title, '#' + d.id, d.at);
      }).join('') + '</div>';
      else h += profileHTML('New just now', it.title, it.source + ' · ' + it.who, it.age + ' old') + '</div>';
    }
    return h;
  }

  /* Reading order: the question, what it's about, then how to act on it, then the background.
     Entity and duplicate cards put their evidence before the answers, so you see it before choosing. */
  /* Every question card's answers are drawn by CardActions (js/card-actions.js): the suggested answer leads, the rest share the row. */
  /* One evidence box: who or what, where it was seen. Person, duplicate, memory and fact cards all use it. */
  function profileHTML(label, name, detail, seen, extra) {
    return '<div class="profile"><span class="plabel">' + esc(label || '') + '</span>' + (name ? '<span class="pname">' + esc(name) + '</span>' : '') +
      (detail ? '<span class="pdetail">' + esc(detail) + '</span>' : '') + (seen ? '<span class="pseen">' + esc(seen) + '</span>' : '') + (extra || '') + '</div>';
  }
  /* Why Fuzz asked: every question card says it once, in Fuzz's box above the evidence */
  function whyHTML(text) { return text ? findingHTML({ aiHeading: 'Why Fuzz asked', aiNote: text }) : ''; }
  function holdHTML(it) {
    return tagrow(it) + askHTML(it.holdPrompt || 'Add a hold for this to your calendar?') +
      '<div class="title-block"><h3 class="task-title">' + esc(it.title) + '</h3><div class="chips"><span class="meta">' + esc(it.holdWhen || '') + '</span></div></div>' +
      '<p class="meta">' + esc(it.holdRemove ? 'It’s done before its block, so the time can go back to you.' : 'Fuzz adds an event of your own in that time, named after the task. Your other events are never changed.') + '</p>' +
      askCard(it, [], it.holdRemove
        ? { lead: { verb: 'hold-approve', act: 'hold-approve', label: 'Remove it', theme: 'decide' }, row: [{ verb: 'hold-skip', act: 'hold-skip', label: 'Keep it', theme: 'decide' }, { verb: 'notnow', act: 'hold-later' }] }
        : { lead: { verb: 'hold-approve', act: 'hold-approve', label: 'Add the hold', theme: 'decide', menu: { theme: 'decide', items: [{ verb: 'hold-always', act: 'hold-always', label: 'Always allow for my calendar', theme: 'decide', what: 'Fuzz adds this one, and won’t ask before the next.' }] } },
          row: [{ verb: 'hold-skip', act: 'hold-skip', label: 'Don’t add it', theme: 'decide' }, { verb: 'notnow', act: 'hold-later' }] }) + UI.idTag(it);
  }
  /* Deliverable cards: one decision each, like any question card */
  var DV_LABEL = { morning: 'Mornings', afternoon: 'After lunch', late: 'Late afternoon', varies: 'It varies', not_now: 'Not now', approve: 'Put these on my calendar', always_allow: 'Always allow for my calendar', skip: 'Don’t add them', keep_going: 'Still going', make_active: 'Make it this week’s', its_done: 'It’s done', let_go: 'Let it go',
    not_sure: 'Not sure yet', reopen: 'Reopen it', new_one: 'Start a new one', keep_these: 'Keep these', keep_steps: 'Keep these steps',
    later: 'Not now', track: 'Track it', no: 'No', yes: 'Yes',
    /* Fuzz's memory */
    same: 'Same person', different: 'Different people', define: 'Save definition', record: 'It was a decision',
    not_decision: 'Not a decision', first: 'The first one', second: 'The second one', neither: 'Neither',
    /* Fuzz checking its own work */
    nothing: 'Nothing for me', had_ask: 'There was something', right: 'That was right', off: 'Something was off',
    /* series */
    looks_right: 'Looks right', not_series: 'Not a series', drive: 'I’m driving it', help: 'I’m helping', follow: 'Just keeping up',
    add: 'Add it', mine: 'I’ll do it', not_needed: 'Not needed', season2: 'Start season 2', not_part: 'Not part of it' };
  /* Asking leave, or checking his own work: Fuzz doesn't lean (rule 16) */
  var NO_PICK = { fact_conflict: 1, series_role: 1, spot_message: 1, spot_run: 1 };
  function dvButtons(it, opts) {
    var p = it.payload || {}, k = it.cardKind, out = wayOut(it), has = function (o) { return opts.indexOf(o) > -1; };
    var no = function (o, label) { return has(o) ? [{ verb: 'no', dv: o, label: label || DV_LABEL[o], theme: 'decide' }] : []; };
    var yes = function (o, label, items) { return { verb: 'yes', dv: o, label: label || DV_LABEL[o], theme: 'decide', hint: k === 'rhythm_plan' ? null : '⌘↵', menu: items && items.length ? { theme: 'decide', items: items } : null }; };
    var ans = function (list, small) {
      return list.filter(has).map(function (o) { return { dv: o, label: DV_LABEL[o] || o, small: small && small[o], pick: o === it.suggested && !NO_PICK[k] }; });
    };
    /* Ticks or fields to send in: a filled button named for what it does, and a plain no beside it */
    if (k === 'deliverable_new') return askCard(it, [], { lead: yes('track'), row: no('no', 'Don’t track it').concat([out]) });
    if (k === 'week_plan') return askCard(it, [], { lead: yes(p.steps ? 'keep_steps' : 'keep_these'), row: no('not_now', 'Skip this week').concat([out]) });
    if (k === 'entity_term') return askCard(it, [], { lead: yes('define'), row: [out] });
    if (k === 'rhythm_plan') return askCard(it, [], { lead: yes('approve', p.via === 'file' ? 'Download the calendar file' : null,
      has('always_allow') ? [{ verb: 'always', dv: 'always_allow', label: DV_LABEL.always_allow, theme: 'decide', what: 'Fuzz adds these, and won’t ask before next week’s.' }] : null), row: no('skip').concat([out]) });
    if (k === 'deliverable') {
      /* Done and Let it go stay D and L (rule 4); the rest answer the question. Done leads when Fuzz saw it finished. */
      var letgo = { verb: 'letgo', dv: 'let_go', what: 'You’re not delivering this any more. Its tasks stay where they are.' };
      var done = has('its_done') ? { verb: 'done', dv: 'its_done', menu: has('let_go') ? { theme: 'status', items: [letgo] } : null } : has('let_go') ? letgo : null;
      var leads = done && it.suggested === 'its_done';
      return askCard(it, ans(['keep_going', 'make_active', 'reopen', 'new_one']), { lead: leads ? done : null, row: [out].concat(done && !leads ? [done] : []) });
    }
    var cands = k === 'entity_person' && (p.profiles || []).slice(1);
    if (cands && (p.candidates || []).length) {
      /* Which Nick? One press on the person, and a full name typed for someone else */
      return askCard(it, cands.slice(0, 5).map(function (x, i) { return { dv: 'same', attrs: 'data-val="' + x.entity_id + '"', label: x.name, small: x.detail, pick: !i && it.suggested === 'same' }; })
        .concat([{ dv: 'different', label: 'Someone else', small: 'Type their full name above, if you know it' }]), { row: [out] });
    }
    var small = {};
    if (k === 'fact_conflict') { small.first = ((p.facts || [])[0] || {}).value; small.second = ((p.facts || [])[1] || {}).value; small.neither = 'Type what it is above'; }
    return askCard(it, ans(opts.filter(function (o) { return ['not_sure', 'later', 'not_now'].indexOf(o) < 0; }), small), { row: [out] });
  }
  /* Fuzz's memory: same person?, what is this?, was this a decision?, which is right? Evidence before answers. */
  var MEM_SOURCE = { email: 'email', slack: 'Slack', teams: 'Teams', meeting: 'a meeting', calendar: 'the calendar', doc: 'a document', directory: 'the directory', you: 'what you said' };
  var MEM_LEVEL = { confirmed: 'Confirmed', authoritative: 'Official', reported: 'Reported', inferred: 'Fuzz’s guess', stale: 'May be out of date' };
  /* Where a name came up: telling two people apart takes the conversations each one was in */
  function psourcesHTML(list) {
    if (!list || !list.length) return '';
    return '<ul class="psources">' + list.map(function (s) {
      var head = [s.where, s.role, s.ts ? String(s.ts).slice(0, 10) : ''].filter(Boolean).join(' · ');
      var text = s.quote ? '“' + esc(s.quote) + '”' : '';
      if (/^https?:/.test(s.link || '')) text = '<a href="' + esc(s.link) + '" target="_blank" rel="noopener">' + (text || 'Open') + '</a>';
      return '<li><span class="pseen">' + esc(head) + '</span>' + (text ? '<span class="pquote">' + text + '</span>' : '') + '</li>';
    }).join('') + '</ul>';
  }
  function memoryHTML(it) {
    var p = it.payload || {}, h = '';
    if (it.cardKind === 'entity_person' && (p.candidates || []).length) {
      /* Which Nick?: the messages that only said "Nick", then the people it could be, likeliest first */
      var held = (p.profiles || [])[0] || {}, cands = (p.profiles || []).slice(1);
      h += profileHTML('Where it said “' + (p.name || held.name) + '”', '', '', '', psourcesHTML(held.sources)) +
        '<fieldset class="asks"><legend>Who it could be</legend><div class="profiles">' + cands.map(function (x) {
          return '<div class="profile"><span class="plabel">' + esc(x.where) + '</span>' +
            '<span class="pname">' + esc(x.name) + '</span><span class="pdetail">' + esc(x.detail) + '</span>' +
            ((x.why || []).length ? '<span class="pseen">' + esc(x.why.join(' · ')) + '</span>' : '<span class="pseen">Nothing links them to these messages</span>') +
            psourcesHTML(x.sources) + '</div>';
        }).join('') + '</div></fieldset>' +
        '<div class="dv-new"><label for="mem-other">Someone else? Their full name</label><input id="mem-other" type="text" autocomplete="off" placeholder="First and last name"></div>';
    } else if (it.cardKind === 'entity_person') {
      h += '<div class="profiles">' + (p.profiles || []).map(function (x) { return profileHTML(x.where, x.name, x.detail, x.seen, psourcesHTML(x.sources)); }).join('') + '</div>';
    } else if (it.cardKind === 'entity_term') {
      if ((p.mentions || []).length) h += '<ul class="mentions">' + p.mentions.map(function (m) { return '<li><span class="pill pill--muted">' + esc(m.where) + '</span><span>' + esc(m.text) + '</span></li>'; }).join('') + '</ul>';
      h += '<div class="dv-new"><label for="mem-def">What is ' + esc(p.term || 'it') + '?</label><textarea id="mem-def" rows="2" placeholder="A short definition">' + esc(p.best_guess || '') + '</textarea></div>';
    } else if (it.cardKind === 'decision') {
      h += '<section class="dv-steps"><h3>' + esc(p.what || '') + '</h3>' +
        (p.why ? '<p class="meta">Why: ' + esc(p.why) + '</p>' : '') +
        ((p.alternatives || []).length ? '<p class="meta">Also considered: ' + esc(p.alternatives.join(', ')) + '</p>' : '') +
        '<p class="meta">' + esc([p.decided_by ? 'Decided by ' + p.decided_by : '', p.decided_at ? String(p.decided_at).slice(0, 10) : ''].filter(Boolean).join(' · ')) +
        (/^https?:/.test(p.link || '') ? ' · <a href="' + esc(p.link) + '" target="_blank" rel="noopener">Where it came from</a>' : '') + '</p></section>';
    } else if (it.cardKind === 'spot_message') {
      /* the message, as extraction saw it; the box says what the ask was, if there was one */
      var mwhere = [MEM_SOURCE[p.source] || 'A message', p.from, p.title, p.ts ? String(p.ts).slice(0, 10) : ''].filter(Boolean).join(' · ');
      var mq = p.quote ? '“' + esc(p.quote) + '”' : '';
      if (/^https?:/.test(p.link || '')) mq = '<a href="' + esc(p.link) + '" target="_blank" rel="noopener">' + (mq || 'Open it') + '</a>';
      /* a short label, and who, what and when in plain case underneath (not an 80-character capital line) */
      h += profileHTML(MEM_SOURCE[p.source] || 'A message', '', [p.from, p.title, p.ts ? String(p.ts).slice(0, 10) : ''].filter(Boolean).join(' · '), '', mq ? '<span class="pquote">' + mq + '</span>' : '') +
        '<div class="dv-new"><label for="spot-ask">If there was something, what was it?</label><input id="spot-ask" type="text" autocomplete="off" placeholder="For example: send Dana the venue contract"></div>';
    } else if (it.cardKind === 'spot_run') {
      h += '<section class="dv-steps"><h3>' + esc(p.title || '') + '</h3>' +
        (p.summary ? '<p class="meta">' + esc(p.summary) + '</p>' : '') +
        /* the steps and the "what was off" list fold away, so the answer sits near the question */
        ((p.steps || []).length ? '<details class="card-details"><summary>The steps Fuzz took <span class="meta">' + p.steps.length + '</span></summary><ul class="mentions">' + p.steps.map(function (s) { return '<li><span>' + esc(s) + '</span></li>'; }).join('') + '</ul></details>' : '') + '</section>' +
        '<details class="card-details spot-off"><summary>If something was off, what?</summary><fieldset class="asks"><legend class="sr">What was off</legend><ul class="mentions">' + Object.keys(p.off || {}).map(function (k) {
          return '<li><label class="check"><input type="checkbox" data-spotoff="' + esc(k) + '"> <span>' + esc(p.off[k]) + '</span></label></li>';
        }).join('') + '</ul></fieldset>' +
        '<div class="dv-new"><label for="spot-note">Anything else?</label><input id="spot-note" type="text" autocomplete="off"></div></details>';
    } else if (it.cardKind === 'fact_conflict') {
      h += '<div class="profiles">' + (p.facts || []).map(function (f, i) {
        return profileHTML((i ? 'Second' : 'First') + ' · ' + (MEM_LEVEL[f.level] || f.level), f.value,
          [f.said_by ? f.said_by + ' said' : '', MEM_SOURCE[f.source_kind] || f.source_kind].filter(Boolean).join(', in '), f.source_ts ? String(f.source_ts).slice(0, 10) : '');
      }).join('') + '</div>' +
        '<div class="dv-new"><label for="mem-neither">Neither? What is it?</label><input id="mem-neither" type="text" autocomplete="off"></div>';
    }
    return h;
  }
  /* The morning of a 1:1 (docs/one-on-ones.md, 5): what's between you, in the three kinds. You can add one to discuss
     or let one go here; nothing about the meeting is sent or changed. */
  function oneOnOneHTML(it) {
    if (it.cardKind === 'one_on_one_ask') return transcriptAskHTML(it);
    if (it.cardKind === 'one_on_one_followup' || it.cardKind === 'things_done') return followupHTML(it);
    if (it.cardKind === 'things_send') return sendThingsHTML(it);
    if (it.cardKind === 'thing_stale') return staleHTML(it);
    if (it.cardKind === 'thing_due') return dueHTML(it);
    var th = (it.payload || {}).things || {}, first = (it.payload || {}).first || 'them';
    function rows(list, ranked) {
      return '<ol class="oo-list' + (ranked ? ' ranked' : '') + '"' + (ranked ? ' aria-label="To discuss. Alt and the arrow keys move one up or down."' : '') + '>' + list.map(function (x, i) {
        return '<li' + (ranked ? ' data-ooid="' + x.id + '" data-ootitle="' + esc(x.title) + '" tabindex="0" draggable="true"' : '') + '><span class="oo-n" aria-hidden="true">' + (ranked ? i + 1 : '·') + '</span><span class="oo-t">' +
          (x.urgent ? '<span class="pp-urg">Urgent</span>' : '') + esc(x.title) + (x.sub ? '<small>' + esc(x.sub) + '</small>' : '') + '</span>' +
          (ranked ? '<button type="button" class="linkbtn small" data-oolg="' + x.id + '" aria-label="Let go: ' + esc(x.title) + '">Let go</button>' : '') + '</li>';
      }).join('') + '</ol>';
    }
    var h = '<section class="oo">';
    h += '<h3>To discuss</h3>' + ((th.discuss || []).length ? rows(th.discuss, true) : '<p class="meta">Nothing yet.</p>');
    h += '<form class="oo-add" id="oo-add" data-pid="' + esc((th.person || {}).id || '') + '"><label class="sr" for="oo-add-t">Add one to discuss</label>' +
      '<input id="oo-add-t" autocomplete="off" placeholder="Add one to discuss"><button class="btn small" type="submit">Add</button></form>';
    if ((th.owe || []).length) h += '<h3>You owe ' + esc(first) + '</h3>' + rows(th.owe, false);
    if ((th.waiting || []).length) h += '<h3>Waiting on ' + esc(first) + '</h3>' + rows(th.waiting, false);
    /* What Fuzz found that isn't saved: apart from what you saved, each with Keep or Skip (round 3, frame p1-card) */
    var found = th.found || [];
    if (found.length) h += '<div class="oo-found"><p class="meta">' + (found.length > 1 ? 'I also found these. Keep the ones worth raising.' : 'I also found this. Keep it if it’s worth raising.') + '</p>' +
      '<ol class="oo-list">' + found.map(function (f) {
        return '<li><span class="oo-n" aria-hidden="true">·</span><span class="oo-t">' + esc(f.title) +
          (f.sub || f.link ? '<small>' + esc(f.sub || '') + (f.link ? (f.sub ? ' · ' : '') + '<a href="' + esc(f.link) + '" target="_blank" rel="noopener">' + esc(f.link_title || 'Link') + ' ↗</a>' : '') + '</small>' : '') + '</span>' +
          '<span class="oo-fb"><button type="button" class="btn small" data-oofound="' + esc(f.key) + '" data-keep="1" aria-label="Keep: ' + esc(f.title) + '">Keep</button>' +
          '<button type="button" class="btn small" data-oofound="' + esc(f.key) + '" data-keep="0" aria-label="Skip: ' + esc(f.title) + '">Skip</button></span></li>';
      }).join('') + '</ol></div>';
    h += '</section>';
    return h + askCard(it, [], { lead: { verb: 'yes', dv: 'looks_good', label: 'Looks good', theme: 'decide' },
      row: [{ verb: 'openmeeting', dv: 'open_meeting', label: 'Open it for the meeting', theme: 'work' }, wayOut(it)] });
  }
  /* After a 1:1 (docs/one-on-ones.md, 6). First: may Fuzz read the transcripts Meet saves? */
  /* Reordering To discuss on the 1:1 card, as on the person's page: Alt+↑ / Alt+↓ on a line, or drag it */
  var ooFocus = null, ooDrag = null;
  function ooIds() { return Array.prototype.map.call(card.querySelectorAll('.oo-list.ranked [data-ooid]'), function (li) { return +li.dataset.ooid; }); }
  function ooMove(id, to, keep) {
    var li = card.querySelector('[data-ooid="' + id + '"]');
    if (keep) ooFocus = id;
    Store.thingsAction(id, 'move', { to: to }, 'Moved: ' + (li ? li.dataset.ootitle : ''))
      .then(null, function (er) { Fuzz.say(er.message, { type: false }); });
  }
  function ooKey(e) {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    var li = e.target.closest && e.target.closest('.oo-list.ranked [data-ooid]'); if (!li || !card.contains(li)) return;
    e.preventDefault(); e.stopPropagation();
    var ids = ooIds(), at = ids.indexOf(+li.dataset.ooid), to = at + (e.key === 'ArrowUp' ? -1 : 1);
    if (at < 0 || to < 0 || to >= ids.length) return;
    var other = card.querySelector('[data-ooid="' + ids[to] + '"]');   /* it moves on screen at once; the core's order follows */
    if (e.key === 'ArrowUp') other.before(li); else other.after(li);
    li.focus();
    ooMove(+li.dataset.ooid, to, true);
  }
  function ooDragStart(e) { var li = e.target.closest && e.target.closest('.oo-list.ranked [data-ooid]'); if (!li) return; ooDrag = +li.dataset.ooid; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', String(ooDrag)); } catch (er) { /* old browsers */ } }
  function ooDragOver(e) { if (ooDrag != null && e.target.closest && e.target.closest('.oo-list.ranked [data-ooid]')) e.preventDefault(); }
  function ooDrop(e) {
    if (ooDrag == null) return;
    var li = e.target.closest && e.target.closest('.oo-list.ranked [data-ooid]'); if (!li) return;
    e.preventDefault();
    var to = ooIds().filter(function (i) { return i !== ooDrag; }).indexOf(+li.dataset.ooid), id = ooDrag; ooDrag = null;
    if (to > -1) ooMove(id, to, false);
  }
  function transcriptAskHTML(it) {
    return '<dl class="perm"><dt>What I read</dt><dd>The transcript Google Meet saves to your Drive for a 1:1, only after it ends.</dd>' +
      '<dt>What I keep</dt><dd>A link to the moment each thing came up, and one line on it.</dd>' +
      '<dt>What I don’t</dt><dd>I don’t keep the transcript, and nothing goes to the other person.</dd></dl>' +
      '<p class="meta">You can change this in Settings › What I can do.</p>' +
      askCard(it, [{ dv: 'yes_all', label: 'Yes, for my 1:1s' }, { dv: 'just_this', label: 'Just this one' }, { dv: 'not_now', label: 'No', small: 'I’ll go by what you ticked.' }], { row: [wayOut(it)] });
  }
  /* The follow-up: each thing with Fuzz's answer filled in, a tap to change one, Looks right for all of them.
     Your changes stay here until you answer (fuPicks, by card). */
  var fuPicks = {};
  var FU = { covered: '✓ Covered', done: '✓ Done', next: '↻ Next time', owe: '→ You owe ', wait: '⧗ Waiting on ', let_go: 'Let it go' };
  var FU_OPTS = { discuss: ['covered', 'next', 'owe', 'wait', 'let_go'], owe: ['done', 'next', 'let_go'], wait: ['done', 'next', 'let_go'] };
  FU.not_yet = '↻ Not yet';
  /* "Looks done with Dana" (watching for done): the same lines, Done, Not yet or Let it go on each */
  var DONE_OPTS = ['done', 'not_yet', 'let_go'];
  function fuLabel(k, first) { return k === 'owe' || k === 'wait' ? FU[k] + first : FU[k]; }
  function fuPick(it, r) { var m = fuPicks[it.cardId] || {}; return m[r.ref] !== undefined ? m[r.ref] : r.pick; }
  function fuListHTML(it) {
    var p = it.payload || {}, first = p.first || 'them', m = fuPicks[it.cardId] || {};
    return '<div class="fu-list">' + (p.rows || []).map(function (r) {
      var pick = fuPick(it, r), changed = m[r.ref] !== undefined && m[r.ref] !== r.pick;
      var kind = r.kind === 'owe' ? 'You owe ' + first : r.kind === 'wait' ? 'Waiting on ' + first : '';
      var seen = it.cardKind === 'things_done';
      var heard = changed ? 'You changed this.' : (seen ? r.seen : r.line) || '';
      var at = seen ? (r.link ? ' <a href="' + esc(r.link) + '" target="_blank" rel="noopener">' + esc(r.link_title || 'Link') + ' ↗</a>' : '') : r.at ? (r.link ? ' <a href="' + esc(r.link) + '" target="_blank" rel="noopener">▶ ' + esc(r.at) + '</a>' : ' <span class="fu-at">▶ ' + esc(r.at) + '</span>') : '';
      return '<div class="fu" data-ref="' + esc(r.ref) + '"><span class="fu-t">' + (kind ? '<span class="fu-kind">' + esc(kind) + '</span>' : '') +
        (r.urgent ? '<span class="pp-urg">Urgent</span> ' : '') + esc(r.title) + '</span>' +
        '<button type="button" class="fu-pick ' + (pick ? 'is-' + pick : 'blank') + '" data-fupick="' + esc(r.ref) + '" aria-haspopup="menu" aria-expanded="false" aria-label="' + esc(r.title) + ': ' + esc(pick ? fuLabel(pick, first).replace(/^[^A-Za-z]+/, '') : 'Choose') + '. Change it">' +
        esc(pick ? fuLabel(pick, first) : 'Choose') + ' <span class="chev" aria-hidden="true">▾</span></button>' +
        ((heard || at) ? '<span class="fu-heard' + (r.unsure && !changed ? ' unsure' : '') + '">' + esc(heard) + (changed ? '' : at) + '</span>' : '') +
        '<div class="fu-menu" role="menu" hidden>' + (seen ? DONE_OPTS : FU_OPTS[r.kind]).map(function (k) {
          return '<button type="button" class="btn small' + (k === pick ? ' on' : '') + '" role="menuitemradio" aria-checked="' + (k === pick) + '" data-fuset="' + esc(r.ref) + '" data-pick="' + k + '">' + esc(fuLabel(k, first)) + '</button>';
        }).join('') + '</div></div>';
    }).join('') + '</div>';
  }
  function followupHTML(it) {
    var p = it.payload || {}, links = p.links || {};
    return fuListHTML(it) +
      (p.blank ? '<p class="meta">Pick one for each, or leave them all for ' + esc(p.next || 'next time') + '.</p>' : '') +
      (links.transcript || links.recording ? '<p class="meta">' + [links.transcript ? '<a href="' + esc(links.transcript) + '" target="_blank" rel="noopener">The transcript ↗</a>' : '',
        links.recording ? '<a href="' + esc(links.recording) + '" target="_blank" rel="noopener">The recording ↗</a>' : ''].filter(Boolean).join(' · ') + '</p>' : '') +
      askCard(it, [], { lead: { verb: 'yes', dv: 'looks_right', label: p.blank ? 'Save' : 'Looks right', theme: 'decide', hint: '⌘↵' },
        row: [{ verb: 'no', dv: 'not_now', label: it.cardKind === 'things_done' ? 'None are done' : 'Leave them all', theme: 'decide' }, wayOut(it)] });
  }
  /* No 1:1 with them, and things piling up: Fuzz offers once to draft a message */
  function sendThingsHTML(it) {
    var p = it.payload || {}, first = p.first || 'them';
    return '<ol class="oo-list">' + (p.items || []).map(function (x) {
      return '<li><span class="oo-n" aria-hidden="true">·</span><span class="oo-t">' + esc(x.title) + (x.sub ? '<small>' + esc(x.sub) + '</small>' : '') + '</span><span></span></li>';
    }).join('') + '</ol>' +
      askCard(it, [], { line: 'Say no and I won’t ask again. They stay on ' + first + '’s page either way.',
        lead: { verb: 'yes', dv: 'draft', label: 'Draft a message to ' + first, theme: 'decide', icon: 'arrow' }, row: [{ verb: 'no', dv: 'not_now', label: 'Leave them there', theme: 'decide' }, wayOut(it)] });
  }
  /* A thing carried to the next 1:1 three times */
  function staleHTML(it) {
    var first = (it.payload || {}).first || 'them';
    return '<p class="meta">Keep it and it stays on ' + esc(first) + '’s page, where it is.</p>' +
      askCard(it, [], { lead: { verb: 'stillmatters', dv: 'keep', label: 'Keep raising it' }, row: [wayOut(it), { verb: 'letgo', dv: 'let_go' }] });
  }
  /* Due before the next talk (docs/one-on-ones.md, 4): waiting for the 1:1 is too late */
  function dueFine(p) { var d = (p.talk || '').replace(/^on /, ''); return d ? d.charAt(0).toUpperCase() + d.slice(1) + ' is fine' : 'Next time is fine'; }
  function dueHTML(it) {
    var p = it.payload || {}, first = p.first || 'them';
    return '<p class="due-body"><span class="pp-urg">Urgent</span> ' + esc(p.body || '') + '</p>' +
      '<p class="meta">A message is a draft first. Nothing is sent until you say yes.</p>' +
      askCard(it, [], { lead: { verb: 'yes', dv: 'message', label: 'Message ' + first + ' about it', theme: 'decide', icon: 'arrow' },
        row: [{ verb: 'maketask', dv: 'task', label: 'It’s a task now', theme: 'decide' }, { verb: 'no', dv: 'fine', label: dueFine(p), theme: 'decide' }, wayOut(it)] });
  }
  function thingsLine(t) {
    var p = t.payload || {};
    if (t.cardKind === 'one_on_one_ask') return ['caring', 'Your 1:1 with ' + (p.first || 'them') + ' ended. If I read the Meet transcript, I can fill in the rest.'];
    if (t.cardKind === 'one_on_one_followup') return p.blank ? ['idle', (p.why || 'I only know what you ticked.') + ' How did the rest go?'] : ['proud', 'Here’s what I heard. If one’s wrong, tap it to change it.'];
    if (t.cardKind === 'thing_stale') return ['puzzled', 'This has come up a few times. Still worth raising?'];
    if (t.cardKind === 'things_done') return ['proud', (p.rows || []).length > 1 ? 'I think these are done. Check me before I close them.' : 'I think this is done. Check me before I close it.'];
    if (t.cardKind === 'things_send') return ['caring', p.said || 'There’s no 1:1 to raise these in.'];
    if (t.cardKind === 'thing_due') return ['rushed', p.said || 'This is due before you next talk.'];
    return null;
  }
  /* Focus time and Triage time: when you get things done, and the weekly plan for your calendar (core/fuzz/rhythm.py) */
  function rhythmHTML(it) {
    var p = it.payload || {};
    if (it.cardKind === 'rhythm_best') return '<p class="meta">I’ll look for open time on your calendar then. It’s a first guess, and I’ll adjust to what works.</p>' +
      '<p class="meta"><b>What I keep track of:</b> whether you opened Focus time or Triage time when it started, and how many minutes you worked and whether you finished something. Nothing else, and nothing leaves this Mac. I only use it to choose when to put the next week. It isn’t a score: a block you skip is not a mark against you.</p>';
    var lines = (p.lines || []).map(function (l) { return '<li>' + esc(l) + '</li>'; }).join('');
    return '<section class="dv-steps rhythm-plan"><h3>Coming up</h3><ul class="rhythm-lines">' + lines + '</ul>' +
      ((p.skipped || []).length ? '<p class="meta">No room for Triage time on ' + esc(p.skipped.length === 1 ? 'one day' : p.skipped.length + ' days') + '. I left those out rather than move it.</p>' : '') +
      '<p class="meta">' + (p.via === 'file' ? 'No calendar tool is set up, so this downloads as a calendar file. Opening an event from your calendar starts the work.' : 'Fuzz adds these to your calendar. Opening an event starts the work.') + '</p></section>';
  }
  function delivHTML(it) {
    var p = it.payload || {}, h = tagrow({ source: '' }, '<span class="tag tag--info">' + esc(it.source || 'Your deliverables') + '</span>') + askHTML(it.ask);
    h += whyHTML(it.incoming);
    if (it.memory) return h + memoryHTML(it) + dvButtons(it, it.cardOptions || []) + UI.idTag(it);
    if (it.series) return h + seriesHTML(it) + UI.idTag(it);
    if (it.oneOnOne) return tagrow({ source: '' }, '<span class="tag tag--info">' + esc(it.source) + '</span>') + askHTML(it.ask) + oneOnOneHTML(it) + UI.idTag(it);
    if (it.rhythm) return h + rhythmHTML(it) + dvButtons(it, (it.cardOptions || []).filter(function (o) { return !(o === 'always_allow' && (it.payload || {}).via === 'file'); })) + UI.idTag(it);   /* Always allow means nothing for a file you download */
    if (it.cardKind === 'week_plan' && p.steps) {
      h += (p.all || []).map(function (d) {
        return '<section class="dv-steps"><h3>' + esc(d.title) + '</h3>' + (d.open && d.open.length ? '<p class="meta">Open: ' + esc(d.open.slice(0, 4).join(' · ')) + '</p>' : '') +
          '<label class="sr" for="dv-s-' + d.id + '">Next tasks for ' + esc(d.title) + ', one per line</label><textarea id="dv-s-' + d.id + '" data-dvsteps="' + d.id + '" rows="2" placeholder="One per line"></textarea></section>';
      }).join('');
    } else if (it.cardKind === 'week_plan') {
      h += '<fieldset class="asks"><legend>This week’s active ones (up to three)</legend><ul class="mentions">' + (p.all || []).map(function (d) {
        return '<li><label class="check"><input type="checkbox" data-dvpick="' + d.id + '"' + ((p.suggested || []).indexOf(d.id) > -1 ? ' checked' : '') + '> <span>' + esc(d.title) + '</span></label></li>';
      }).join('') + '</ul></fieldset>';
    } else if (it.cardKind === 'deliverable_new') {
      h += '<div class="dv-new"><label for="dv-title">Name</label><input id="dv-title" type="text" value="' + esc(p.title || '') + '">' +
        '<label for="dv-dw">Done when</label><input id="dv-dw" type="text" value="' + esc(p.done_when || '') + '" placeholder="REP-118 is Done and in the release notes">' +
        '<p class="meta">A state Fuzz can check: a ticket’s status, a document, a sent message. Or tick the box and you’ll check it yourself.</p>' +
        '<label class="check"><input type="checkbox" id="dv-you"> <span>I’ll check it myself</span></label></div>';
    }
    return h + dvButtons(it, it.cardOptions || []) + UI.idTag(it);
  }
  /* Series cards (docs/series.md): one you started waits for your OK (its tasks, one unsure task explained, the
     ways Fuzz will spot new work as removable chips, your part, its done-when); your part the first time Fuzz names
     one; a suggested next step; new work on a wrapped one. */
  var SER_ROLE = [['drive', 'I’m driving it'], ['help', 'I’m helping'], ['follow', 'Just keeping up']];
  function seriesHTML(it) {
    var p = it.payload || {}, h = '';
    if (it.cardKind === 'series_new') {
      var tasks = (p.tasks || []).map(function (tid) { var x = Store.item('t' + tid); return { id: tid, title: x ? x.title : 'Task #' + tid }; });
      h += '<fieldset class="asks"><legend>The tasks Fuzz gathered</legend><ul class="mentions">' + tasks.map(function (t) {
        return '<li><label class="check"><input type="checkbox" data-sertask="' + t.id + '" checked> <span>' + esc(t.title) + '</span></label></li>';
      }).join('') + (p.unsure ? '<li><label class="check"><input type="checkbox" data-sertask="' + p.unsure.id + '"> <span>' + esc(p.unsure.title) + '</span></label><span class="meta">Not sure: ' + esc(p.unsure.why) + '</span></li>' : '') + '</ul></fieldset>';
      if ((p.anchors || []).length) h += '<fieldset class="asks"><legend>How Fuzz will spot new work for it</legend><p class="ser-chips">' + p.anchors.map(function (a) {
        return '<button type="button" class="chip" data-seranchor="' + esc(a.key) + '" aria-pressed="true" title="Click to remove; click again to keep">' + esc(a.label) + '<span aria-hidden="true"> ×</span></button>';
      }).join('') + '</p></fieldset>';
      h += '<fieldset class="asks"><legend>Your part</legend><p class="ser-roles">' + SER_ROLE.map(function (r, i) {
        return '<label class="check"><input type="radio" name="ser-role" value="' + r[0] + '"' + (i === 1 ? ' checked' : '') + '> <span>' + r[1] + '</span></label>';
      }).join('') + '</p></fieldset>' +
        '<div class="dv-new"><label for="ser-dw">Done when (if you know)</label><input id="ser-dw" type="text" autocomplete="off" placeholder="A state: the new tiers are live and the comms went out">' +
        ((p.people || []).length ? '<p class="meta">People: ' + esc(p.people.map(function (x) { return x.name; }).join(', ')) + '</p>' : '') + '</div>';
      return h + askCard(it, [], { lead: { verb: 'yes', dv: 'looks_right', label: 'Looks right', theme: 'decide', hint: '⌘↵' }, row: [{ verb: 'seriessheet', label: 'Adjust on its sheet', theme: 'decide' },
        { verb: 'no', dv: 'not_series', label: 'Not a series', theme: 'decide', menu: { theme: 'decide', items: [{ verb: 'ongoing', dv: 'not_series', label: 'It’s ongoing', theme: 'decide', what: 'Part of your job, with no finish line.', attrs: 'data-why="ongoing"' }] } }, wayOut(it)] });
    }
    if (it.cardKind === 'series_role') return h + askCard(it, SER_ROLE.map(function (r) { return { dv: r[0], label: r[1] }; }).concat([{ dv: 'not_series', label: 'Not a series' },
      { dv: 'not_series', label: 'It’s ongoing', small: 'Part of your job, with no finish line.', attrs: 'data-why="ongoing"' }]), { row: [wayOut(it)] });
    if (it.cardKind === 'series_next') {
      h += '<div class="dv-new"><label for="ser-title">The task</label><input id="ser-title" type="text" autocomplete="off" value="' + esc(p.title || '') + '"></div>';
      return h + askCard(it, [], { lead: { verb: 'yes', dv: 'add', label: 'Add it', theme: 'decide', hint: '⌘↵' },
        row: [{ verb: 'mine', dv: 'mine', label: 'I’ll do it', theme: 'decide' }, { verb: 'no', dv: 'not_needed', label: 'Not needed', theme: 'decide' }, wayOut(it)] });
    }
    if (it.cardKind === 'series_season') {
      h += '<ul class="mentions">' + (p.tasks || []).map(function (tid) { var x = Store.item('t' + tid); return '<li><span>' + esc(x ? x.title : 'Task #' + tid) + '</span></li>'; }).join('') + '</ul>';
      return h + askCard(it, [], { lead: { verb: 'yes', dv: 'season2', label: 'Start season 2', theme: 'decide' }, row: [{ verb: 'no', dv: 'not_part', label: 'Not part of it', theme: 'decide' }, wayOut(it)] });
    }
    return h + dvButtons(it, it.cardOptions || []);
  }
  function partOfQHTML(it) {
    return tagrow(it, '', true) + askHTML(it.partOfPrompt || 'Is this part of that deliverable?') + titleHTML(it) + dvButtons(it, it.cardOptions || ['yes', 'no', 'not_sure']) + UI.idTag(it);
  }
  function dvValue(it, opt, el) {
    if (it.series) {
      if (opt === 'looks_right') {
        var role = card.querySelector('input[name="ser-role"]:checked');
        return { tasks: [].map.call(card.querySelectorAll('[data-sertask]:checked'), function (b) { return +b.dataset.sertask; }),
          removed_anchors: [].map.call(card.querySelectorAll('[data-seranchor][aria-pressed="false"]'), function (b) { return b.dataset.seranchor; }),
          role: role ? role.value : undefined, done_when: (($('#ser-dw') || {}).value || '').trim() || undefined };
      }
      if (opt === 'add' || opt === 'mine') return { title: (($('#ser-title') || {}).value || '').trim() || (it.payload || {}).title };
      return undefined;
    }
    if (opt === 'keep_these') return [].map.call(card.querySelectorAll('[data-dvpick]:checked'), function (b) { return +b.dataset.dvpick; });
    if (opt === 'keep_steps') {
      var v = {}; card.querySelectorAll('[data-dvsteps]').forEach(function (ta) { var lines = ta.value.split('\n').map(function (x) { return x.trim(); }).filter(Boolean); if (lines.length) v[ta.dataset.dvsteps] = lines; }); return v;
    }
    if (opt === 'track') return { title: ($('#dv-title') || {}).value, done_when: ($('#dv-dw') || {}).value, checked_by: $('#dv-you') && $('#dv-you').checked ? 'you' : 'fuzz' };
    if (opt === 'define') return (($('#mem-def') || {}).value || '').trim();
    if (opt === 'neither') return (($('#mem-neither') || {}).value || '').trim();
    if (opt === 'had_ask') return (($('#spot-ask') || {}).value || '').trim() || undefined;
    if (opt === 'off') return { what: [].map.call(card.querySelectorAll('[data-spotoff]:checked'), function (b) { return b.dataset.spotoff; }),
      note: (($('#spot-note') || {}).value || '').trim() };
    if (it.cardKind === 'entity_person' && opt === 'same') return el && el.dataset.val ? +el.dataset.val : undefined;   /* the person you pressed */
    if (it.cardKind === 'entity_person' && opt === 'different') return (($('#mem-other') || {}).value || '').trim() || undefined;
    return undefined;
  }
  /* Cards that come back to ask (the ADHD pass, #6): waiting on someone, back from Parked, keeps coming back,
     quiet for a while. One layout and one set of keys: Fuzz's ways forward are numbered answers, and It still
     matters (K), Later (S) and Let it go (L) are the same row on every one. Each offers only what the core's
     card for it accepts. */
  var BACK_ICON = {
    checkback: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    parkrev: '<path d="M3 7h18M5 7v12h14V7M9 11h6M4 3h16v4H4z"/>',
    putoff: '<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/>',
    stale: '<path d="M6 3h12M6 21h12M7 3c0 5 5 6 5 9s-5 4-5 9M17 3c0 5-5 6-5 9s5 4 5 9"/>'
  };
  function comebackHTML(it, v) {
    var go = v === 'parkrev' && it.leansGo, who = esc(it.waitingOn || 'them');
    var why = {
      checkback: 'You’ve been waiting on ' + who + ' since ' + esc(it.waitedFor || 'a while') + '. Nothing from them yet that Fuzz could see.',
      parkrev: go ? 'You’ve kept this a few times. Letting it go is fine, and you can bring it back from Let go anytime.' : 'Parked tasks never nag, so now and then Fuzz asks.',
      putoff: 'It keeps getting a new time. Often that means the next step isn’t clear, or it doesn’t matter much anymore.',
      stale: 'Quiet for ' + esc(it.age || 'a while') + '. Nothing new has come up. Letting it go is fine, and you can bring it back anytime.'
    }[v];
    /* Every one of these is the same shape (rules 1, 5, 12, 15): a lead, then work on it, time and status. Hand it to Fuzz is the
       pressure valve (rule 10), so it leads or is in the row, never in a menu. Let it go is only the lead when Fuzz leans that way. */
    var claude = { verb: 'claude', label: 'Work in ' + Store.workIn }, ways = (canFocus(it) ? ['startfocus'] : []).concat([claude]);
    var STATUS = function (items) { return { verb: 'done', menu: { theme: 'status', items: items } }; };
    var LATER = { verb: 'schedule', menu: { theme: 'time', items: ['book'] } };
    var spec = {
      checkback: { lead: 'gotit', row: ['nudge', 'keepwaiting', STATUS(['park', 'theirs', 'letgo'])] },
      parkrev: go ? { lead: 'letgo', row: ['clarify', LATER, 'keepparked'] } : { lead: 'clarify', row: [LATER, 'keepparked', STATUS(['letgo', 'theirs'])] },
      putoff: { lead: 'helpstart', row: [{ verb: 'assign', menu: { theme: 'work', items: ways } }, LATER, STATUS(['stillmatters', 'letgo', 'park', 'theirs'])] },
      stale: { lead: 'assign', row: [{ verb: 'helpstart', menu: { theme: 'work', items: ways } }, LATER, STATUS(['keep', 'letgo', 'park', 'theirs'])] }
    }[v];
    return '<section class="stale comeback ' + v + '"' + (scheduling || askingWho || booking ? ' hidden' : '') + '>' +
      '<div class="stale-top"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + BACK_ICON[v] + '</svg><p>' + why + '</p></div>' +
      planHTML(it, true, v !== 'stale' && v !== 'putoff') + CardActions.render(spec) +
      '</section>' +
      '<div id="actions">' + (scheduling || booking || askingWho ? actionsHTML(it) : '') + '</div>';
  }
  /* Answers Fuzz offered (a handback's, or a gathered question's). Each is also the instruction it hands over. */
  function hasAnswers(it) { return !!(it.quick && it.quick.length); }
  function answerParts(q) {
    if (typeof q !== 'string') return { label: q.label || '', instr: q.instr || '' };
    var m = /^([^:]{2,60}):\s+(.+)$/.exec(q);   /* "16, count the maybes: tell the venue 16" */
    return m ? { label: m[1], instr: m[2] } : { label: q, instr: '' };
  }
  /* What Fuzz will do, as plain text: E (or the link) makes it editable, so the card never starts in a box.
     On a card with answers, the box is for a note that goes along with whichever answer you pick. */
  function planHTML(it, answersOn, noHand) {
    var typed = edits[it.id + ':instr'];
    var val = typed !== undefined ? typed : answersOn ? '' : (it.instr || it.hint || '');
    var open = !!planOpen[it.id];
    var plan = answersOn ? '<button type="button" class="linkbtn inline addnote" data-act="tellfuzz"' + (open ? ' hidden' : '') + '>Tell Fuzz something' + kbd('E') + '</button>'
      : '<div class="plan" id="plan"' + (open ? ' hidden' : '') + '><p class="lbl">I’ll do this</p><p class="plantext" id="plantext">' + (val.trim() ? esc(val) : '<span class="meta">I’ll work out the next step. Tell me if you want something in particular.</span>') + '</p>' +
        '<button type="button" class="linkbtn inline" data-act="tellfuzz">Change what I’ll do' + kbd('E') + '</button></div>';
    return plan + '<div class="instr" id="planedit"' + (open ? '' : ' hidden') + '><div class="instr-top"><label for="instr">' + (answersOn ? 'Tell Fuzz' : 'I’ll do this') + '</label><span>' + (answersOn ? 'It goes along with your answer.' : 'Suggested by Fuzz. Edit anything.') + '</span></div>' +
      Composer.box({ id: 'instr', rows: 3, value: val, placeholder: answersOn ? 'For example: and copy Ines' : '', tools: refsHTML(it), toolsId: 'refs', toolsFor: 'instr' , typing: [].concat(noHand ? [] : [['⌘ Enter', 'Hand it to Fuzz']], [['Esc', noHand ? 'Keep it, with your pick' : 'Keep it, keys back']]) }) + dropHTML() + '</div>';
  }
  /* The card's box for Fuzz: the task's, a draft's (what to change), or a question's */
  function theBox() { return $('#instr') || $('#revise-text') || $('#note'); }
  /* Open the card's box (Tell Fuzz, E); close it again with what you wrote kept */
  function revealBox() {
    var it = cur(), pe = $('#planedit');
    if (it && pe && pe.hidden) {
      planOpen[it.id] = true; pe.hidden = false;
      var p = $('#plan'); if (p) p.hidden = true;
      var l = card.querySelector('.addnote'); if (l) l.hidden = true;
    }
  }
  function openBox(select) {
    revealBox();
    var box = theBox(); if (!box) return null;
    if (box.id !== 'note') fit(box);
    box.focus();
    if (select) box.select(); else box.selectionStart = box.selectionEnd = box.value.length;
    return box;
  }
  function closeBox() {
    var it = cur(), pe = $('#planedit'), box = theBox();
    if (!it || !pe || pe.hidden || !box) return;
    var p = $('#plan'), v = box.value.trim();
    /* a note on a card with answers stays in view, so you can see it goes along */
    if (!p && v) return;
    planOpen[it.id] = false; pe.hidden = true;
    if (p) { p.hidden = false; $('#plantext').innerHTML = v ? esc(box.value) : '<span class="meta">I’ll work out the next step. Tell me if you want something in particular.</span>'; }
    var l = card.querySelector('.addnote'); if (l) l.hidden = false;
  }
  function cardHTML(it) {
    if (it.kind === 'deliv') return delivHTML(it);
    if (it.cardKind === 'part_of') return partOfQHTML(it);
    if (it.cardKind === 'hold') return holdHTML(it);
    if (it.state === 'review') return reviewHTML(it);
    var isTask = it.kind === 'task';
    /* The onboarding's first card carries its one lesson (js/onboarding.js) */
    var g = isTask && Onboard.guide(it);
    var parkrev = isTask && it.review, checkback = isTask && it.checkBack, putoff = isTask && it.putOff && !parkrev && !checkback;
    var stale = isTask && !parkrev && !checkback && !putoff && it.stage === 'stale' && !keptStale[it.id] && !scheduling;
    /* The ADHD pass (#3): a card with answers leads with its question and numbered answers. An ordinary task
       with nothing to choose between leads with the task itself, and the move is handing it over. */
    var ordinary = isTask && !parkrev && !checkback && !putoff && !stale && !it.block && !it.blockEnd && !it.looksDone && !it.missedBlock && !it.result;
    var answersOn = answersOnTask(it);   /* a result's follow-up too */
    var plain = ordinary && !answersOn && !it.handedBack && !it.joinReply;
    var back = checkback ? 'Has ' + (it.waitingOn || 'them') + ' gotten back to you?' : parkrev ? 'Still want this?' : putoff ? 'What’s in the way?' : stale ? 'Does this still matter?' : null;
    var h = (g ? g.html : '') + tagrow(it, '', true) + askHTML(plain ? it.title : back || it.ask) + titleHTML(it, plain) + duePanel(it);
    /* What Fuzz found comes before what you tell him to do, so you edit with the answer in view */
    if (isTask && !stale && it.aiNote) h += findingHTML(it);
    /* What Fuzz couldn't find: say where to look in the box when you hand it over */
    if (isTask && it.gaps && it.gaps.length && !it.foundOut) h += '<p class="gaps"><strong>Fuzz couldn’t find</strong> ' + esc(it.gaps.join(', ')) + '. Tell Fuzz where to look when you hand it over.</p>';

    if (checkback || parkrev || putoff || stale) {
      h += comebackHTML(it, checkback ? 'checkback' : parkrev ? 'parkrev' : putoff ? 'putoff' : 'stale');
    } else if (isTask) {
      /* The answers, the box for Fuzz, the buttons: the same order on every card (rules 13 and 16) */
      h += '<div id="answers">' + answersHTML(it) + '</div>' + planHTML(it, answersOn) + '<div id="actions">' + actionsHTML(it) + '</div>';
    } else {
      /* Why Fuzz asked sits in Fuzz's box above the evidence, once: the core's reason is often the same text */
      if (it.aiNote) h += findingHTML(it);
      if (it.incoming && it.incoming !== it.aiNote) h += '<p class="incoming">' + UI.text(it.incoming) + '</p>';
      h += evidenceHTML(it);
      h += entityAskHTML(it);
    }

    /* Where it came from, the first step, people and sources fold under Details (I), so the card holds one decision (#4) */
    var more = (isTask && !parkrev && !checkback && !putoff ? '<p class="incoming">' + UI.text(it.incoming) + '</p>' : '') + contextHTML(it, isTask, isTask ? !stale : !!it.aiNote, it.entity === 'is_task');
    h += (isTask && !it.block && !it.result ? '<details class="card-details" id="details"><summary>Details <span class="meta">where it came from, people, sources</span>' + kbd('I') + '</summary>' + more + '</details>' : more) + UI.idTag(it);
    h += '<div class="stamp" aria-hidden="true">DONE</div>';
    return h;
  }

  /* A question with its answers. Fuzz's pick is first, unless he is asking leave. */
  function entityAskHTML(it) {
    var pick = { same: 'primary', merge: 'primary', mine: 'primary', yes: 'primary', keep_separate: 'secondary', different: 'secondary', not_task: 'secondary', someone_else: 'third' }[it.suggested];
    var list = ['primary', 'secondary', 'third'].filter(function (w) { return it[w] && it[w] !== 'Not sure yet'; })
      .map(function (w) { return { act: 'ent-' + w, label: it[w], pick: w === pick && it.entity !== 'permission' }; });
    var out = { verb: 'notsure', act: 'ent-later' };
    /* Asks to tick, or a word to say in your own words: a filled button sends them in */
    if (it.asks || list.length === 1) {
      var no = list.slice(1).map(function (a) { return { verb: a.act, label: a.label, theme: 'decide' }; });
      return askCard(it, [], { cls: 'ent', lead: { verb: list[0].act, label: list[0].label, theme: 'decide', hint: '⌘↵' }, row: no.concat([out]) });
    }
    return askCard(it, list, { cls: 'ent', row: [out] });
  }

  /* A draft Fuzz finished, waiting for your OK. Once you approve it, Fuzz sends exactly these words with
     its connected tools, so the card says what goes to whom, lets you change it first, and keeps Send off
     the single-letter keys. */
  function reviewHTML(it) {
    var r = Store.recipient(it), w = Store.wording(r), val = edits[it.id + ':draft'] !== undefined ? edits[it.id + ':draft'] : (it.draft || '');
    var h = tagrow(it, '<span class="tag">' + UI.status('review')[0] + '</span>', true);
    h += askHTML(r ? w.ask : 'Does this look right?') + titleHTML(it);
    /* After you told Fuzz what to change, the draft says it was reworked and what you asked for */
    if (it.revisedNote) h += '<div class="finding"><span class="finding-tag">Updated from your note</span>' + Fuzz.mini('good', { cls: 'finding-av' }) + '<p>“' + esc(it.revisedNote) + '”</p></div>';
    /* Something in it is Fuzz's guess: said before you approve it */
    if (it.guessed) h += '<p class="gaps"><strong>Check this first.</strong> ' + esc(it.guessed) + '</p>';
    /* A page edit leads with what changes: the body below is the whole page as it will read */
    var page = r && r.verb && r.link ? '<a href="' + esc(r.link) + '" target="_blank" rel="noopener">' + esc(r.to) + '</a>' : esc(r ? r.to : '');
    /* A new or edited page is HTML (Confluence storage format): it opens as the page will look, Source to edit it */
    var html = !!(r && (r.verb === 'create' || r.verb === 'edit') && /<[a-z][^>]*>/i.test(val)), pv = html && (dview[it.id] || 'preview') === 'preview';
    h += '<section class="draft"><div class="draft-to">' + (r ? '<span>' + esc(w.toLabel) + '</span> <strong>' + page + '</strong><span class="via">' + esc(r.via) + '</span>' : '<strong>Just for you</strong><span class="via">Nothing is sent anywhere</span>') + '</div>' +
      (r && r.change ? '<p class="draft-change"><b>What changes:</b> ' + esc(r.change) + '</p>' : '') +
      (html ? '<div class="draft-view" role="group" aria-label="Show the page as">' +
        '<button type="button" class="seg" data-dview="preview" aria-pressed="' + pv + '">Preview</button>' +
        '<button type="button" class="seg" data-dview="source" aria-pressed="' + !pv + '">Source</button></div>' +
        '<iframe class="draft-preview" sandbox="" title="' + esc(w.field) + ', preview" srcdoc="' + esc(pageDoc(val)) + '"' + (pv ? '' : ' hidden') + '></iframe>' : '') +
      '<label class="sr" for="draft">' + (r ? esc(w.field) : 'Fuzz’s write-up') + '</label><textarea id="draft" rows="' + (r && r.verb && r.verb !== 'comment' ? 10 : 4) + '"' + (pv ? ' hidden' : '') + '>' + esc(val) + '</textarea></section>';
    h += changeHTML(it) + '<div id="actions">' + actionsHTML(it) + '</div>';
    h += '<details class="card-details" id="details"><summary>Details <span class="meta">where it came from, what Fuzz did</span>' + kbd('I') + '</summary><p class="incoming">' + UI.text(it.incoming) + '</p>' + contextHTML(it, true) + '</details>' + UI.idTag(it);
    h += '<div class="stamp" aria-hidden="true">OK</div>';
    return h;
  }
  /* The page as a document of its own, for a sandboxed frame: no scripts, forms or plugins (sandbox=""), and the
     CSP keeps it from loading anything, so a draft can't phone home. Confluence's ac:/ri: tags show their text;
     macro parameters are hidden and a macro gets a dashed box, so it reads as "something goes here". */
  var dview = {};
  function pageDoc(body) {
    return '<!doctype html><html><head><meta charset="utf-8">' +
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:">' +
      '<style>:root{color-scheme:light}body{margin:0;padding:16px 20px;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#172b4d;background:#fff;overflow-wrap:anywhere}' +
      'h1,h2,h3,h4{line-height:1.3;margin:1.2em 0 .5em}h1{font-size:1.6em}h2{font-size:1.35em}h3{font-size:1.15em}' +
      'table{border-collapse:collapse;margin:.8em 0}th,td{border:1px solid #c1c7d0;padding:6px 10px;vertical-align:top;text-align:left}th{background:#f4f5f7}' +
      'a{color:#0052cc}code,pre{font-family:ui-monospace,Menlo,monospace;font-size:.92em;background:#f4f5f7;border-radius:3px}pre{padding:10px;overflow:auto}' +
      'hr{border:0;border-top:1px solid #dfe1e6}img{max-width:100%}' +
      'ac\\:parameter{display:none}ac\\:structured-macro{display:block;border:1px dashed #c1c7d0;border-radius:4px;padding:6px 10px;margin:.6em 0}</style></head><body>' +
      body + '</body></html>';
  }
  function setDraftView(it, v) {
    var ta = card.querySelector('#draft'), fr = card.querySelector('.draft-preview'); if (!ta || !fr) return;
    dview[it.id] = v;
    card.querySelectorAll('[data-dview]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.dview === v)); });
    if (v === 'preview') fr.srcdoc = pageDoc(ta.value);   /* what you changed in Source */
    fr.hidden = v !== 'preview'; ta.hidden = v === 'preview';
    if (v === 'source') { fit(ta); ta.focus(); }
  }
  /* What you typed for Fuzz to change on this draft. A change that went along with Not now comes back with the draft
     (it.changeAsked), so it is still waiting to be made. */
  function changeText(it) {
    var v = edits[it.id + ':revise-text'];
    return (v !== undefined ? v : it.changeAsked || '').trim();
  }
  /* Tell Fuzz on a draft (rule 13), right above the buttons. While there is a change in it, the lead sends the draft back. */
  function changeHTML(it) {
    var v = edits[it.id + ':revise-text'] !== undefined ? edits[it.id + ':revise-text'] : it.changeAsked || '', open = !!planOpen[it.id] || !!v.trim();
    return '<button type="button" class="linkbtn inline addnote" data-act="tellfuzz" aria-keyshortcuts="E"' + (open ? ' hidden' : '') + '>Tell Fuzz what to change' + kbd('E') + '</button>' +
      '<div class="revise instr" id="planedit"' + (open ? '' : ' hidden') + '><div class="instr-top"><label for="revise-text">Tell Fuzz what to change</label><span>He changes it and brings it back for your OK.</span></div>' +
      Composer.box({ id: 'revise-text', rows: 2, value: v, placeholder: 'For example: shorter, and mention the two maybes', tools: refsHTML(it, 'revise-text'), toolsId: 'refs', toolsFor: 'revise-text', typing: [['⌘ Enter', 'Send back'], ['Esc', 'Keep it, keys back']] }) +
      dropHTML() + '</div>';
  }
  /* Not now opens the Schedule picker in their place: the draft waits and asks again then */
  function reviewActionsHTML(it) {
    var r = Store.recipient(it), w = Store.wording(r), change = !!changeText(it);
    /* A draft waiting for your OK: Approve leads, or Send back to Fuzz once you've typed a change (rule 13). Correcting the
       draft itself doesn't change the lead: those are your words, so approving sends them. */
    var lead = change ? { verb: 'sendback', act: 'send', label: 'Send back to Fuzz', key: null, theme: 'decide', icon: 'back' }
      : { verb: 'send', act: 'send', label: r ? w.btn : 'Looks good', key: null, theme: 'decide', icon: r ? 'send' : 'check', cls: r ? 'done-btn' : '' };
    var row = ['notnow'];
    if (r) row.push({ verb: 'sentself', act: 'sentself', label: 'Done', key: 'D', theme: 'status', attrs: 'title="' + (r.verb ? 'You made the change yourself. Fuzz won’t touch the page.' : 'You sent it yourself. Fuzz never sends the draft.') + '"' });
    return CardActions.render({ cls: 'review', lead: lead, row: row }) +
      (change ? '<p class="sendnote">Nothing goes out yet. Fuzz makes your change and brings it back for your OK.</p>'
        : r ? '<p class="sendnote">' + esc(w.note) + '</p>' : it.afterApprove ? '<p class="sendnote">' + esc(it.afterApprove) + '</p>' : '');
  }

  /* Text boxes grow to show all their text, so nothing is cut off on a narrow screen */
  function fit(ta) { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + ta.offsetHeight - ta.clientHeight + 'px'; }
  function renderCard(it) {
    lastTask = it; shownCard = { id: it.id, cardId: it.cardId, kind: it.kind }; Store.show(it.id); $('#checkin').hidden = true; $('#upnext').hidden = true;
    clearTimeout(rushTimer); card.getAnimations().forEach(function (a) { a.cancel(); });
    scheduling = false; askingWho = false; booking = false; pausing = false; wayOpen = false; if (tab && !richAvail(it).some(function (a) { return a[0] === tab; })) tab = null;
    card.className = 'card' + (it.block ? ' working' : ''); card.style.display = ''; card.style.visibility = '';
    seen(it);
    card.innerHTML = cardHTML(it);
    if (it.afterOthers) avoidSaid[it.id] = true;
    if (Dictate.active() && !document.contains(Dictate.field())) Dictate.abort();
    var ex = stack.querySelector('.empty'); if (ex) ex.remove();
    var dt = $('#drop-label');
    $('#dropbtn').textContent = it.state === 'review' ? 'Drop this draft' : it.kind === 'task' ? 'Drop this task' : 'Drop this question';
    $('#dropbtn').hidden = false;
    paintDue(it);
    card.querySelectorAll('#instr, #draft, #revise-text').forEach(fit);
    if (busy) card.querySelectorAll('[data-act],[data-quick]').forEach(function (b) { b.disabled = true; });
    paintRun(it);
  }

  function paintDue(t) {
    var dt = $('#duetag');
    if (!dt) return;
    if (!t || !t.dueAt) { dt.hidden = true; card.classList.remove('urgent'); return; }
    var m = mins(t), tr = tierOf(m);
    dt.hidden = false; dt.className = 'tag due t' + tr;
    dt.textContent = m <= 0 ? 'Past its time' : 'Due in ' + fmtDue(m);
    Fuzz.setOsd(fmtOsd(m));
    card.classList.toggle('urgent', tr >= 2);
    if (Fuzz.mood() === 'rushed') Fuzz.setUrgency(tr);
  }
  function rushLine(t) {
    var m = mins(t), tr = tierOf(m);
    if (m <= 0) return 'This one’s past its time. Assign me and I’ll start right now.';
    if (tr === 3) return 'Only ' + Math.max(1, Math.round(m)) + ' minutes! Assign me and I’ll start right now.';
    if (tr === 2) return 'Due in under 2 hours. Let’s move.';
    return 'Due later today. I’ll keep an eye on the clock.';
  }
  /* A rush lasts about five seconds, then Fuzz settles. He says it once: the due tag keeps the time,
     so nothing counts down at you (principle 11). */
  function rushBurst(t) {
    clearTimeout(rushTimer);
    if (!alive || cur() !== t || card.style.display === 'none' || ciOpen) return;
    /* You said you're tired or overloaded: the clock still matters, but Fuzz says so gently, with no flash. */
    var m = Store.get().moment;
    if (m === 'low' || m === 'quick') {
      Fuzz.setMood('caring');
      Fuzz.say('One with a deadline first, then ' + (m === 'low' ? 'gentle' : 'quick') + ' ones. I can take it if you like.', { type: false });
      return;
    }
    Fuzz.setMood('rushed'); Fuzz.setUrgency(tierOf(mins(t))); Fuzz.flash();
    Fuzz.say(rushLine(t), { type: false });
    rushTimer = setTimeout(function () {
      if (!alive || cur() !== t || card.style.display === 'none') return;
      if (Fuzz.mood() === 'rushed') { Fuzz.setMood('idle'); Fuzz.say('Ready when you are.', { type: false }); }
    }, 5000);
  }
  function settleSheepish() { setTimeout(function () { if (alive && Fuzz.mood() === 'sheepish') { Fuzz.setMood('idle'); Fuzz.setArm('none'); } }, 3500); }

  /* ---------- Short sessions ----------
     Smaller cards: Fuzz's own housekeeping (memory, checking its work, series, deliverables to track, same-as
     questions, setup) and tasks with nothing pressing about them. Never one with a time on it, the one you're
     doing, anything Fuzz is waiting on you for (a draft, a handback, a permission, is this yours?), Monday's
     deliverables, or the group you're working through. */
  var PRESSING = ['urgent', 'vip', 'returned', 'waiting', 'goal'];
  function smaller(it) {
    if (!it || it.dueAt || it.block || it.handedBack || it.kickoff || it.kickoffAsk || it.isNew || it.state === 'review' || it.needsPermission) return false;
    var g = grun && Store.groupOf(it); if (g && g.id === grun.gid) return false;
    if (it.kind === 'deliv') return !(it.payload && it.payload.monday);
    if (it.kind === 'dup') return true;
    if (it.kind === 'entity') return it.entity !== 'is_task' && it.entity !== 'permission';
    if (it.kind !== 'task') return false;
    var c = Prio.cats(it) || [];
    return !PRESSING.some(function (k) { return c.indexOf(k) > -1; });
  }
  function wrapping() { return !wrapAll && Date.now() - trStart >= WRAP_MIN * 60000; }
  /* Turn the waiting on (or off) as the clock says. Only between cards: the card on screen never moves. */
  function syncWrap() {
    if (!wrapping()) { Store.setDefer(null); return; }
    Store.setDefer(smaller);
    /* the first time any wait, Fuzz says so on the next card (if there is one; else All clear says it) */
    if (!wrapSaid && Store.deferredCount()) { wrapSaid = true; wrapNote = Store.queue().some(function (i) { return !Store.isDeferred(i); }); }
  }
  /* Only the smaller cards are left: Triage is clear for this session */
  function wrapClear() { var f = Store.front(); return !!f && Store.isDeferred(f); }
  function wrapMore() {
    wrapAll = true; Store.setDefer(null);
    var n = Store.queue().length;
    stack.querySelectorAll('.empty').forEach(function (e) { e.remove(); });
    Fuzz.setMood('happy'); Fuzz.say(n === 1 ? 'Okay, one more.' : 'Okay, the rest of them.', { type: false });
    stats(); showNext();
  }
  /* The next few ready to start, as the Guide lists them: each opens the Guide with it picked */
  function upNextHTML() {
    var DW = window.DeepWorkView, ts = DW && DW.upNext ? DW.upNext(3) : [];
    if (!ts.length) return '';
    return '<h3 class="ac-h">Ready to start</h3><ul class="g-list ac-next">' + ts.map(function (it, i) {
      return '<li style="--i:' + i + '"><a class="g-row" href="#/work/' + encodeURIComponent(it.id) + '"><span class="g-t"><b>' + esc(it.title) + '</b><small>' + esc(DW.rowSub(it)) + '</small></span><span class="g-m">~' + DW.dur(DW.est(it)) + '</span></a></li>';
    }).join('') + '</ul>';
  }

  /* ---------- Showing the next card ---------- */
  function cleared() { var st = Store.get(); return Math.max(st.totalEver - st.queue.length, 0); }
  /* Never mid-rush: wait until the time-sensitive cards are handled. */
  function shouldCheckin(next) {
    /* In work mode it runs on time, not on cleared cards: you may be on one card for a long while */
    if (next && next.block) return ciCount ? Date.now() - ciLastAt >= CI_GAP_MIN * Math.pow(2, ciCount - 1) * 60000 : Date.now() - sessionAt >= CI_GAP_MIN * 2 * 60000;
    /* Otherwise it comes when the boxes run out, or early when several in a row were put off */
    closeShown();
    /* nor while Fuzz is asking what he may read (the onboarding's last task): it waits until he's done */
    /* …nor partway through a group: it waits until you've been through all of it */
    return (cleared() >= ciNextAt || (pace.run >= SKIP_RUN && !!Store.energy() && Store.energy() !== 'overloaded')) && !Store.queue().some(function (i) { return i.dueAt; }) && !next.dueAt && !next.handedBack && !next.kickoff &&
      !(grun && !runOver(grun)) && !runFor(next);
  }
  function ciDone() {
    var answer = ciAnswer, level = answer || ciLevel, r = null;
    if (!ciDemo) asideSend('ci', $('#ci-h').textContent, answer || 'Not now');
    /* One call per answer: tired and overloaded move what's left out to tomorrow morning, in one change */
    if (ciAnswer && !ciDemo) r = Store.checkin(ciAnswer, ciFollow);
    ciAnswer = null; ciFollow = null; ciLevel = null; ciMode = null;
    if (ciDemo) { ciDemo = false; return; }
    if (r && r.held) offer('The rest can wait until tomorrow morning.', r.change);
    /* Your answer sets the next stretch; Skip keeps the last one (or a middling one if there wasn't one).
       Counted after the rest has moved out, so it doesn't use up the boxes. */
    ciSize = level ? CI_STRETCH[level] : ciCount ? ciSize : CI_STRETCH_SKIP;
    ciCount++; ciNextAt = cleared() + ciSize; ciLastAt = Date.now();
    pace = newPace();
  }
  /* Momentum (#9): this stretch's pace and put-offs, from the times kept for tuning (Live.screen, screen_times) */
  var SKIP_RUN = 3;
  function newPace() { return { n: 0, secs: 0, mins: 0, skips: 0, run: 0 }; }
  /* How the card on screen left: put off (Later, End of the list) counts against the stretch's momentum */
  function howLeft(id) {
    var it = Store.item(id); if (!it) return 'cleared';
    if (Store.inQueue(id)) return it.atEnd ? 'end' : 'moved';
    return it.state === 'scheduled' && !it.checkinHold ? 'later' : it.state;
  }
  /* Cards a check-in moved to tomorrow, still waiting there (a few more brings some back) */
  function heldWaiting() { return (Store.get().held || []).map(Store.item).some(function (i) { return i && i.state === 'scheduled' && i.checkinHold; }); }
  function ciModeNow() {
    var level = Store.energy();
    if (pace.run >= SKIP_RUN && level && level !== 'overloaded') return 'lighter';
    if ((level === 'tired' || level === 'overloaded') && pace.n && !pace.skips && pace.secs <= pace.mins * 60) return 'more';
    return null;
  }
  /* When what had focus is gone (the card was replaced) or sits in the stack, carry focus to the new
     heading, so keyboard and screen reader users land on what to decide next. */
  /* A card starts at its heading, never in a text box, so the letters on its buttons always do what they
     say (the ADHD pass, #2). E opens the box when you want to tell Fuzz something. */
  function landing() { return $('#ask'); }
  function forgetEdits(id) { ['instr', 'note', 'draft', 'revise-text'].forEach(function (b) { delete edits[id + ':' + b]; }); delete refs[id]; delete refPick[id]; delete planOpen[id]; }
  function refocus(el) {
    var a = document.activeElement;
    if (booting || !el || (a && a !== document.body && document.contains(a) && !stack.contains(a))) return;
    el.focus({ preventScroll: true });
    if (el.tagName === 'TEXTAREA') el.selectionStart = el.selectionEnd = el.value.length;
  }
  /* The bottom edge of the header: anything above it is out of view. */
  function topEdge() { var a = document.getElementById('appbar'); return a ? a.getBoundingClientRect().bottom : 0; }
  /* A new card starts at its question. If you had scrolled down the last one, bring the perch and the
     new card back into view (smoothly, unless Calm mode). */
  function toTop() {
    var y = stage.getBoundingClientRect().top - topEdge() - 8;
    if (booting || y >= 0) return;
    scrollHold = Date.now() + 700; hideEcho();
    window.scrollTo({ top: Math.max(0, window.scrollY + y), behavior: Fuzz.isCalm() ? 'auto' : 'smooth' });
  }
  /* When the perch is scrolled out of view, Fuzz's line also shows in a small bubble under the header,
     so you never miss "Sent to Marcus." Screen readers already hear outcomes from the announcer. */
  function perchHidden() { var p = $('#perch'); return p && p.getBoundingClientRect().bottom < topEdge() + 4; }
  function hideEcho() { clearTimeout(echoTimer); var e = $('#echo'); if (e) e.hidden = true; }
  function echo(text, o) {
    /* Stamp captions ("with time to spare.") belong to the stamp on the card, which is already in view */
    if (o && o.cls === 'sign') return;
    if (!alive || Date.now() < scrollHold || !perchHidden()) return hideEcho();
    var e = $('#echo'); $('#echo-t').textContent = text;
    e.style.top = topEdge() + 8 + 'px'; e.hidden = false;
    clearTimeout(echoTimer); echoTimer = setTimeout(hideEcho, 4500);
  }
  function enterCard(t) {
    toTop();
    renderCard(t); updateStack(false); stats();
    card.classList.add(t.handedBack ? 'enter-tilt' : 'enter');
    if (Fuzz.isCalm()) card.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200 });
    refocus(landing());
  }
  /* Bring the next card in as soon as the last one is gone, and hand back the buttons. Fuzz holds his
     reaction to it until he has finished with the last one (showNext(shown)). */
  function bringNext() {
    syncWrap();
    var t = Store.queue()[0];
    if (!t || wrapClear() || shouldCheckin(t) || (!scOpen && !wrapping() && Onboard.setupCard(cleared(), true))) return null;
    enterCard(t);
    release();
    return t.id;
  }
  async function showNext(shown) {
    var e = epoch;
    try {
      if (runOver(grun)) await exitRun();   /* the last answer of a group is in */
      syncWrap();
      var q = Store.queue(), wrapped = wrapClear();
      /* Nothing left to order (or only what waits for another session), so the focus question goes too */
      if (!q.length || wrapped) {
        if (foOpen) { foOpen = false; $('#focuscard').hidden = true; paintFocusLine(); }
        /* Today's set ran out after a quick tired or overloaded stretch, with cards waiting for tomorrow: a few more? */
        closeShown();
        if (!wrapped && !rested && ciModeNow() === 'more' && heldWaiting()) return showCheckin();
        return zeroState();
      }
      /* While you're saying what you're working on, the queue waits behind the question: a card drawn
         now would sit under it with its keys dead (they go to the focus card until it closes) */
      if (foOpen) return;
      if (rested) return restState();   /* you stopped for today: the queue waits until you ask for one more */
      var t = q[0];
      if (needFocus(q)) return showFocus();
      if (t.id !== shown) {
        if (shouldCheckin(t)) return showCheckin();
        if (showSetup()) return;
        enterCard(t);
      } else paintRun(t);
      var inRun = grun && grun.ids.indexOf(t.id) > -1, entered = inRun && enterRun();
      if (inRun && !entered && !Fuzz.isCalm()) Fuzz.fxOn('scan', 700);   /* still gathering */
      var g = t.kind === 'task' && Onboard.guide(t);
      var rushing = t.block && !saidRush[t.id] && Store.queue().filter(function (x) { return x !== t && x.dueAt; }).length;
      if (wrapNote && !entered && !rushing && !g) {
        wrapNote = false;
        var wl = 'We’ve been at this a while. Just what matters now; the small stuff can wait.';
        Fuzz.setMood('caring'); Fuzz.say(wl, { type: false }); Say.announce(wl);
      } else if (entered) {
        /* what he says is that you're going through a group */
      } else if (rushing) {
        /* your booked block is first; a deadline waits second, and Fuzz says so once */
        saidRush[t.id] = true;
        Fuzz.setMood('caring'); Fuzz.say(rushing + ' time-sensitive waiting after this.', { type: false }); Say.announce(rushing + ' time-sensitive waiting after this.');
      } else if (g) {
        Fuzz.setMood('happy'); Fuzz.say(g.line, { type: false }); Say.announce(g.line);
      } else if (!(t.saveSuggest && saveTeach(t))) laterTip(t);
      if (g) {
        /* the lesson is what he says on this card */
      } else if (t.handedBack) {
        Fuzz.glitch(600); Fuzz.setMood('sheepish'); Fuzz.setArm('scratch'); Fuzz.pAnim('shrug');
        /* don't hold the busy lock while the line types out */
        Fuzz.say(t.askBack || 'I lost the signal on this one. Can you help me with it?').then(function () { if (alive) { Fuzz.setArm('none'); settleSheepish(); } });
      } else if (t.dueAt) {
        rushBurst(t);
      } else if (t.kickoffAsk) {
        Fuzz.setMood('caring'); Fuzz.say('Your call. I only read, and you can change it later.', { type: false });
      } else if (t.oneOnOne && thingsLine(t)) {
        var tl = thingsLine(t); Fuzz.setMood(tl[0]); Fuzz.say(tl[1], { type: false });
      } else if (t.kind === 'entity' || t.kind === 'dup') {
        puzzledFor(t);
      } else if (t.isNew) {
        Fuzz.setMood('eager'); Fuzz.say('Fresh from your head. Want me on it?', { type: false });
        setTimeout(function () { if (alive && Fuzz.mood() === 'eager') Fuzz.setMood('idle'); }, 2500);
      } else if (Fuzz.mood() !== 'idle' && !busy) {
        Fuzz.setMood('idle');
      }
    } catch (err) { if (err !== ABORT) console.error(err); }
  }
  /* The box for Fuzz on his own questions (setup cards, the check-in): the same as on every card (rule 13). What's in it goes
     along with whatever you press, kept with the question (Live.aside). */
  var asideText = {}, asideOpen = {};
  function asideHTML(k) {
    var v = asideText[k] || '', open = !!asideOpen[k];
    return '<div class="aside" data-aside="' + k + '">' + (open ? '<div class="instr"><div class="instr-top"><label for="' + k + '-note">Tell Fuzz</label><span class="instr-side"><span>It goes along with what you press.</span>' + Dictate.button(k + '-note', 'Dictate a note') + '</span></div><textarea id="' + k + '-note" rows="2">' + esc(v) + '</textarea>' + Composer.typing([['Esc', 'Keep it, keys back']]) + '</div>'
      : v.trim() ? '<div class="plan"><p class="lbl">You’re telling Fuzz</p><p class="plantext">' + esc(v) + '</p><button type="button" class="linkbtn inline" data-asideopen aria-keyshortcuts="E">Change it' + kbd('E') + '</button></div>'
      : '<button type="button" class="linkbtn inline addnote" data-asideopen aria-keyshortcuts="E">Tell Fuzz something' + kbd('E') + '</button>') + '</div>';
  }
  function asideShow(k, open) {
    var el = root.querySelector('[data-aside="' + k + '"]'); if (!el) return;
    asideOpen[k] = open; el.outerHTML = asideHTML(k);
    if (open) { var t = $('#' + k + '-note'); t.focus(); t.selectionStart = t.selectionEnd = t.value.length; }
    else { var h = $(k === 'sc' ? '#sc-h' : '#ci-h'); if (h) h.focus({ preventScroll: true }); }
  }
  /* Sends what's in the box with the answer you gave; true when there was something */
  function asideSend(k, about, answered) {
    var v = (asideText[k] || '').trim(); asideText[k] = ''; asideOpen[k] = false;
    if (!v || !about) return false;
    if (Live.on()) Live.aside(about, answered, v).catch(function (e) { Say.tell('I couldn’t keep your note: ' + e.message, { stay: true }); });
    return true;
  }
  /* The way out on Fuzz's own questions: S, like every card (Esc works too) */
  function outBtn(verb, attrs) { return { verb: verb, act: '', attrs: attrs }; }

  /* ---------- Setup cards (js/onboarding.js): one at a time, after real work, Not now always there ---------- */
  var scState = null;
  function showSetup() {
    if (wrapping()) return false;   /* setup is Fuzz's housekeeping: not at the end of a long session */
    if (ciOpen || scOpen || !alive) return false;
    var c = Onboard.setupCard(cleared()); if (!c) return false;
    scOpen = true; scState = { card: c, step: 'ask', theme: App.prefs().theme };
    card.style.display = 'none'; $('#checkin').hidden = true; $('#dropbtn').hidden = true;
    var oldE = stack.querySelector('.empty'); if (oldE) oldE.remove();
    updateStack(false); stats();
    var sc = $('#setupcard'); sc.hidden = false; sc.className = 'card setupcard enter';
    paintSetup();
    $('#sc-h').focus({ preventScroll: true });
    Fuzz.setMood('eager'); Fuzz.say({ hours: 'First, a quick question.', lookup: 'One thing that would help me help you.', folder: 'Quick one, while I think of it.', theme: 'Fancy a change of scenery?',
      style: 'One more quick one.' }[c.name], { type: false });
    return true;
  }
  function appName() { var e = scState.card.engine; return e === 'copilot' ? 'Copilot' : 'Claude Code'; }
  /* A setup card's buttons carry data-sc instead of data-act: the card wires them up itself. Like any card (docs/card-actions.md):
     its answers or fields, the box for Fuzz, then the buttons, with the way out on S and a plain no beside an offer. */
  function scBtn(name, label, hint, key) { return { verb: 'sc-' + name, act: '', attrs: 'data-sc="' + name + '"', theme: 'decide', label: label, hint: hint, key: key || null }; }
  function scActions(lead, row, o) {
    o = o || {};
    return asideHTML('sc') + CardActions.render({ line: o.line, lead: lead, row: row, bound: o.bound });
  }
  function paintSetup() {
    var c = scState.card, sc = $('#setupcard'), h = '<div class="tagrow"><span class="src">From Fuzz</span></div>', not = outBtn('notnow', 'data-sc="later"');
    var no = function (label) { return scBtn('no', label); };
    /* It came back once already: the next Not now is the last (rule 6) */
    var o = { line: c.again ? 'Not now again and I’ll stop asking. Settings has it if you change your mind.' : '' };
    if (c.name === 'hours') h = hoursHTML(c);
    else if (KNOW[c.name]) h = knowHTML(c, h, not);
    else if (c.name === 'folder') {
      h += '<h2 id="sc-h" tabindex="-1">Can I save files for you?</h2><p>Some tasks end in a document, a spreadsheet or a checklist. I’d keep them in <b>Documents › Fuzz</b>, one folder per task. Nothing in it is sent anywhere.</p>' +
        scActions(scBtn('yes', 'Yes, use Documents › Fuzz', '↵'), [no('No, don’t save files'), not], o);
    } else if (c.name === 'theme') {
      h += '<h2 id="sc-h" tabindex="-1">Want a different colour?</h2><p>Pick one and it changes straight away. Settings has the rest.</p>' +
        '<div class="palettes sc-pals" role="group" aria-label="Theme">' + Themes.list.map(function (t) {
          var p = Themes.palette(t.id, Themes.resolveMode(App.prefs().mode), App.prefs().contrast), on = t.id === App.prefs().theme;
          return '<button type="button" class="pal" data-sc-theme="' + t.id + '" aria-pressed="' + on + '"><span class="pal-sw" style="background:' + p.bg + ';border-color:' + p.line + '"><i style="background:' + p.accent + '"></i><i style="background:' + p.link + '"></i><i style="background:' + p.ink + '"></i></span><span class="pal-n">' + esc(t.name) + '</span></button>';
        }).join('') + '</div>' + scActions(scBtn('yes', 'Keep this one', '↵'), [no('Keep the one I had'), not], o);
    } else {
      var app = appName(), s = scState.step;
      h += '<h2 id="sc-h" tabindex="-1">Want me to find your asks myself?</h2>' +
        '<p>Right now I only know what you type. Connect your email, Slack or calendar in ' + esc(app) + ', and I can read for new asks and look things up while I work. I only read with them. Nothing goes out without your yes.</p>';
      if (s === 'ask' || s === 'none') {
        h += '<ol class="sc-steps"><li><b>In ' + esc(app) + ', connect what you use.</b> ' + (c.engine === 'copilot' ? 'In Copilot, type <code>/mcp</code> and add one.' : 'On claude.ai, open Settings, then Connectors. Or type <code>/mcp</code> in Claude Code.') + '</li>' +
          '<li><b>Come back here</b> and press “I’ve connected one”. This card waits for you.</li></ol>' +
          (s === 'none' ? '<p class="setup-hint" role="status">' + (scState.error ? 'I couldn’t ask ' + esc(app) + ': ' + esc(scState.error) + ' Try again in a moment.' : 'I didn’t find anything I can read with yet. Once one is connected, try again.') + '</p>' : '') +
          scActions(scBtn('look', 'I’ve connected one', '↵'), [no('No, I’ll type them'), not], o);
      } else if (s === 'looking') {
        h += '<div class="setup-wait"><span class="spin" aria-hidden="true"></span><p><span role="status">Asking ' + esc(app) + ' what it can reach…</span><small>Usually about a minute. Nothing is read or changed while I ask.</small></p></div>' + scActions(null, [not]);
      } else if (s === 'found') {
        h += '<p><b>With these, I’d be able to:</b></p><ul class="sc-can">' + scState.tools.slice(0, 6).map(function (t) { return '<li>' + esc(t.does || t.allow) + '</li>'; }).join('') + (scState.tools.length > 6 ? '<li>…and ' + (scState.tools.length - 6) + ' more ways to look things up</li>' : '') + '</ul>' +
          '<p class="meta">Only ways to read and look things up. Settings lists each one.</p>' +
          scActions(scBtn('allow', 'Allow these', '↵'), [no('Don’t allow them'), not], o);
      }
    }
    sc.innerHTML = h;
  }
  /* Step 7, part 1 (docs/onboarding-flow.md): two one-tap questions that help Fuzz get to know you. Not now (Esc) is an
     answer: it comes back once, as a setup card. */
  /* (What gets in your way is a task in Triage now, made when the app is set up: core/fuzz/onboarding.py make_blocker.) */
  var KNOW = {
    style: { q: 'How do you like me to write?', p: 'I’ll keep it as a starting guess. Drafts don’t use it yet, so tell me what to change when I write one.',
      opts: [['short_plain', 'Short and plain'], ['short_warm', 'Short and warm'], ['fuller_plain', 'A bit fuller, plain'], ['fuller_warm', 'A bit fuller, warm']] }
  };
  function knowHTML(c, h, not) {
    var k = KNOW[c.name];
    return h + '<h2 id="sc-h" tabindex="-1">' + esc(k.q) + '</h2><p>' + esc(k.p) + '</p>' +
      CardActions.answers(k.opts.map(function (x) { return { act: '', label: x[1], attrs: 'data-sc="ans:' + x[0] + '"' }; }), { label: k.q }) + scActions(null, [outBtn('notsure', 'data-sc="later"')]);
  }
  /* Fuzz's first question during the onboarding: when you work. The usual hours are the first answer, so
     one key does it; Different hours opens a picker. Esc keeps the usual hours for now. */
  function span(h) { return Onboard.clock(h[0]) + ' to ' + Onboard.clock(h[1]); }
  function hoursHTML(c) {
    var cur = (c.hours && c.hours.hours) || [8, 18.5], usual = span(cur);
    var h = (Onboard.active() ? '<aside class="onb-guide" aria-label="How Triage works">' + Fuzz.mini('good', { cls: 'guide-fz' }) + '<div><h3>This is Triage</h3><p>I bring you one card at a time, each with one decision. Here’s an easy one to start.</p></div></aside>' : '') +
      '<div class="tagrow"><span class="src">A question from Fuzz</span></div>' +
      '<h2 id="sc-h" tabindex="-1">When do you work?</h2><p>I read for new asks during these hours, and stay quiet outside them. Pick the closest; you can change it any time.</p>';
    if (scState.step === 'other') {
      var opts = function (v, from) { return Onboard.hourSteps.filter(function (x) { return from ? x < 24 : x > 0; }).map(function (x) { return '<option value="' + x + '"' + (x === v ? ' selected' : '') + '>' + esc(Onboard.clock(x)) + '</option>'; }).join(''); };
      h += '<div class="onb-times"><label for="sc-from">From</label><select id="sc-from">' + opts(cur[0], true) + '</select><label for="sc-until">until</label><select id="sc-until">' + opts(cur[1], false) + '</select></div>' +
        '<label class="check"><input type="checkbox" id="sc-wkd"' + (c.hours && c.hours.weekends ? ' checked' : '') + '> <span>Weekends too</span></label>' +
        scActions(scBtn('save', 'Save these hours', '↵'), [scBtn('back', 'Back', 'Esc')], { bound: true });
      return h;
    }
    var choices = [['weekdays', 'Weekdays, ' + usual], ['everyday', 'Every day, ' + usual], ['none', 'No fixed hours', 'I read at any time, every day'], ['other', 'Other hours…', 'Pick a start and an end']];
    /* The usual hours are Fuzz's pick (one key does it). Not sure yet is the free way out (rule 6). */
    return h + CardActions.answers(choices.map(function (x) { return { act: '', label: x[1], small: x[2], pick: x[0] === 'weekdays', attrs: 'data-sc="' + x[0] + '" data-hq' }; }), { label: 'When do you work?' }) +
      scActions(null, [outBtn('notsure', 'data-sc="later"')], { line: c.again ? 'If you’re still not sure, I’ll keep the usual hours and stop asking.' : '' });
  }
  function hoursAnswer(what) {
    var cur = (scState.card.hours && scState.card.hours.hours) || [8, 18.5], body;
    if (what === 'later') {
      if (!Onboard.active()) return Onboard.answerSetup('hours', 'not_now').then(function () { closeSetup('Okay. The usual hours for now.'); }, function () { closeSetup('Okay.'); });
      Onboard.skipHours(); closeSetup(null); return Onboard.questionDone();   /* in the sitting: it comes back once, after it */
    }
    if (what === 'other' || what === 'back') { scState.step = what === 'other' ? 'other' : 'ask'; paintSetup(); var f = $(what === 'other' ? '#sc-from' : '#sc-h'); if (f) f.focus({ preventScroll: true }); return; }
    if (what === 'save') {
      var a = parseFloat($('#sc-from').value), b = parseFloat($('#sc-until').value);
      if (b <= a) { Fuzz.say('That ends before it starts. Pick an end time after the start.', { type: false }); return; }
      body = { hours: [a, b], weekends: $('#sc-wkd').checked };
    } else body = what === 'none' ? { hours: null, weekends: true } : { hours: cur, weekends: what === 'everyday' };
    Onboard.answerHours(body).then(function () {
      if (!Onboard.active()) return closeSetup('Got it. I’ll keep to those hours.');   /* the card came back after the sitting */
      closeSetup(null); Onboard.questionDone();   /* next, Fuzz asks for one real task */
    }, function (e) { Say.tell('I couldn’t save that: ' + e.message, { stay: true }); });
  }

  /* Ask the app what it can reach (one run of it), then offer the ways to read, in plain words */
  function lookUp() {
    var cl = scState.card.engine;
    scState.step = 'looking'; paintSetup();
    Live.discover(cl).then(function wait() {
      return Live.setup(true).then(function (r) {
        var v = r.tools.filter(function (x) { return x.client === cl; })[0];
        if (v && v.discovery && v.discovery.state === 'running') return new Promise(function (res) { setTimeout(res, 3000); }).then(wait);
        if (v && v.discovery && v.discovery.state === 'error') throw new Error(v.discovery.error);
        return v;
      });
    }).then(function (v) {
      if (!scOpen || !scState || scState.card.name !== 'lookup') return;
      var look = (v ? v.tools : []).filter(function (x) { return x.kind === 'lookup' && x.suggested; });
      scState.view = v; scState.tools = look; scState.step = look.length ? 'found' : 'none';
      paintSetup(); $('#sc-h').focus({ preventScroll: true });
    }, function (e) {
      if (!scOpen) return;
      scState.step = 'none'; scState.error = e.message.replace(/\.?$/, '.'); paintSetup(); $('#sc-h').focus({ preventScroll: true });
    });
  }
  function closeSetup(line) {
    var sc = $('#setupcard'); sc.hidden = true; sc.innerHTML = '';
    scOpen = false; scState = null;
    Fuzz.setMood('idle');
    showNext();
    /* after the next card's arrival, so the answer is what he's saying */
    if (line) { Fuzz.say(line, { type: false }); Say.announce(line); }
  }
  function setupAnswer(what) {
    var c = scState.card;
    /* The answer that closes the card takes the note along; a step inside it (Other hours, I've connected one) keeps the note there */
    if (['other', 'back', 'look'].indexOf(what) < 0 && !(what === 'save' && parseFloat($('#sc-until').value) <= parseFloat($('#sc-from').value))) {
      var hd = $('#sc-h'), pressed = $('#setupcard').querySelector('[data-sc="' + what + '"]');
      asideSend('sc', hd && hd.textContent, pressed ? ((pressed.querySelector('b') || pressed.firstChild).textContent || what) : what);
    }
    if (what === 'no') {
      if (c.name === 'theme' && App.prefs().theme !== scState.theme) App.setTheme(scState.theme);
      var bye = { folder: 'Okay. I’ll keep things on the task instead.', theme: 'Okay, as you were.', lookup: 'Okay. You tell me, I’ll take it from there.' }[c.name] || 'Okay.';
      return Onboard.answerSetup(c.name, 'no').then(function () { closeSetup(bye); }, function (e) { Say.tell('I couldn’t save that: ' + e.message, { stay: true }); });
    }
    if (c.name === 'hours') return hoursAnswer(what);
    var oops = function (e) { Say.tell('I couldn’t save that: ' + e.message, { stay: true }); };
    if (KNOW[c.name] && what.indexOf('ans:') === 0)   /* what gets in your way, how you like me to write */
      return Onboard.answerKnow(c.name, what.slice(4)).then(function () { closeSetup('Thanks. That helps.'); }, oops);
    if (what === 'later') {
      if (c.name === 'theme' && App.prefs().theme !== scState.theme) App.setTheme(scState.theme);
      /* the answer is in before the next card is chosen, or the same one would come straight back */
      return Onboard.answerSetup(c.name, 'not_now').then(function () { closeSetup('Okay.'); }, function () { closeSetup('Okay.'); });
    }
    if (what === 'look') { scState.error = null; return lookUp(); }
    if (what === 'allow') {
      var v = scState.view, picks = scState.tools.map(function (t) { return t.allow; });
      Live.saveTools(v.client, v.read.concat(picks.filter(function (x) { return v.read.indexOf(x) < 0; })), v.send).then(function () {
        return Onboard.answerSetup('lookup', 'yes');
      }).then(function () { closeSetup('Done. I’ll use them from my next run.'); }, function (e) { Say.tell('I couldn’t save that: ' + e.message, { stay: true }); });
      return;
    }
    Onboard.answerSetup(c.name, 'yes').then(function () {
      closeSetup(c.name === 'folder' ? 'Done. Your files go in Documents › Fuzz.' : 'Lovely. It’s yours.');
    }, function (e) { Say.tell('I couldn’t save that: ' + e.message, { stay: true }); });
  }

  /* The later tips (js/reveal.js decides which one fits this card), each said once, after Fuzz's own line. Triage only
     owns the moment: the card is still in front of you and nothing else is open. */
  function laterTip(t) {
    var key = Reveal.tipFor(t, { cleared: cleared(), kept: !!keptStale[t.id] });
    if (!key || !Onboard.tip(key, true)) return;
    setTimeout(function () {
      if (!alive || cur() !== t || busy || ciOpen || scOpen) return;
      var line = Onboard.tip(key); if (line) { Fuzz.say(line, { type: false }); Say.announce(line); }
    }, t.handedBack ? 4200 : 2600);
  }
  function puzzledFor(t) {
    Fuzz.setMood('puzzled'); Fuzz.setArm('none');
    var tok = Fuzz.newTok();
    (function qloop() {
      if (!alive || tok !== Fuzz.tok() || Fuzz.mood() !== 'puzzled') return;
      Fuzz.hearts('?', 'var(--wait)', 3); setTimeout(qloop, 2300);
    })();
    if (!Fuzz.isCalm()) Fuzz.glitch(220);
    Fuzz.say(t.kind === 'dup' ? 'Hm. These two look alike. Same thing, or not?' : 'Hm. One thing I can’t work out on my own.', { type: false });
    setTimeout(function () { if (alive && Fuzz.mood() === 'puzzled' && tok === Fuzz.tok()) { Fuzz.setMood('idle'); } }, 9000);
  }

  var VERBS = ['Reading the thread for', 'Drafting', 'Checking my calendar for', 'Pulling files for'];
  function renderEmpty() {
    var old = stack.querySelector('.empty'); if (old) old.remove();
    var working = Store.inState('working', 'queued'), review = Store.inState('review'), s = Store.stats();
    var e = document.createElement('div'); e.className = 'empty';
    /* The first sitting's wait (step 7): Fuzz is on your dump, and the decisions will wait here */
    var wk = Onboard.waiting();
    if (wk) {
      e.innerHTML = wk === 'sources' ? '<h2>I’m asking your app what it can reach</h2><p class="meta">A question for each source will wait here. I only read, and nothing goes out without your yes.</p>' +
        '<p class="meta" role="status"><span class="spin" aria-hidden="true"></span> Usually about a minute.</p>'
        : '<h2>I’m looking into what you gave me</h2><p class="meta">Your tasks will wait here, one card at a time, so you don’t have to hold them in your head.</p>' +
        '<p class="meta" role="status"><span class="spin" aria-hidden="true"></span> Usually a minute or two.</p>' +
        '<p class="meta">Thought of something else meanwhile?</p><a class="btn linklike" href="#/capture">New task<kbd aria-hidden="true">N</kbd></a>';
      stack.appendChild(e); e.querySelector('h2').tabIndex = -1; return;
    }
    var h = '', n = cleared(), sentN = Store.sentCount(), wait = Store.deferredCount(), next = upNextHTML();
    /* End on what you did (peak-end): a short recap of the session */
    var recap = n ? '<p class="recap">You cleared ' + n + (n === 1 ? ' card' : ' cards') + (sentN ? ' and sent ' + sentN : '') + '.' + (working.length ? ' Fuzz has ' + working.length + ' going.' : '') + '</p>' : '';
    /* A long session ended on the important ones: the smaller ones wait, one tap away */
    var waits = wait ? '<p class="later ac-wait">' + (wait === 1 ? 'One smaller card can' : wait + ' smaller cards can') + ' wait for next time. <button type="button" class="linkbtn" data-wrap="more">Show ' + (wait === 1 ? 'it' : 'them') + '</button></p>' : '';
    if (working.length || review.length) {
      h += '<h2>Nothing waiting for you</h2>' + recap;
      if (working.length) h += '<p class="meta">Fuzz is working on ' + working.length + (working.length === 1 ? ' task' : ' tasks') + '. Anything that gets stuck comes back to the end of this queue.</p>' +
        '<ul class="work">' + working.map(function (t, i) { return '<li style="--i:' + i + '"><span>' + esc(t.title) + (t.dueAt ? ' <span class="tag due t2">Rush</span>' : '') + (t.state === 'queued' ? ' <span class="pill pill--muted">Next up</span>' : '') + '</span><span class="dots" role="img" aria-label="In progress"><i></i><i></i><i></i></span></li>'; }).join('') + '</ul>';
      if (review.length) h += '<p class="meta ready">' + review.length + (review.length === 1 ? ' draft waits' : ' drafts wait') + ' in <a href="#/tasks">Lineup</a> whenever you want ' + (review.length === 1 ? 'it' : 'them') + '.</p>';
      h += waits + next;
    } else {
      /* Clearing Triage is its own win. If there's work of yours waiting, the next few and one quiet offer,
         never a doorway you have to take. */
      h += '<h2>All clear</h2>' + recap + waits + (next
        ? '<p class="meta">Nothing is waiting on you. Here’s what’s next in your work, ready for when you have time.</p>' + next + '<div class="ac-row"><a class="btn primary linklike" href="#/guide">Work on something</a> <a class="btn linklike" href="#/capture">New</a></div>'
        : '<p class="meta">Fuzz is on standby. Capture something new to put it to work.</p><a class="btn primary linklike" href="#/capture">New</a>');
    }
    if (s.later) h += '<p class="later">' + s.later + ' scheduled for later</p>';
    e.innerHTML = h;
    stack.appendChild(e);
    e.querySelector('h2').tabIndex = -1;
  }
  /* "Nah, I've done the important stuff": the session ends on what you did. Nothing moved; one more is a click away. */
  function restState(first) {
    stats(); updateStack(false);
    card.style.display = 'none'; $('#checkin').hidden = true; $('#dropbtn').hidden = true;
    var old = stack.querySelector('.empty'); if (old) old.remove();
    var e = document.createElement('div'), n = cleared(); e.className = 'empty rested';
    e.innerHTML = '<h2>You did the important stuff</h2>' + (n ? '<p class="recap">You cleared ' + n + (n === 1 ? ' card' : ' cards') + '.</p>' : '') +
      '<p class="meta">That’s a good place to stop. The rest will be here whenever you want it.</p>' +
      '<button type="button" class="btn" data-rest="more">Show me one more</button>';
    stack.appendChild(e);
    e.querySelector('h2').tabIndex = -1;
    refocus(e.querySelector('h2'));
    if (!first) return;   /* redrawn as things change: said once */
    Fuzz.setMood('proud'); if (!Fuzz.isCalm()) Fuzz.pAnim('bow');
    Fuzz.say('Nice work today.', { type: false }); Say.announce('Nice work today.');
  }
  function zeroState(quiet) {
    if (!quiet && showSetup()) return;
    stats(); updateStack(false);
    card.style.display = 'none'; $('#checkin').hidden = true; $('#dropbtn').hidden = true;
    renderEmpty();
    refocus(stack.querySelector('.empty h2'));
    if (!quiet) settleWork();
  }
  function settleWork() {
    if (!alive) return;
    var working = Store.inState('working', 'queued');
    if (working.length) {
      Fuzz.setMood('working');
      var tok = Fuzz.newTok(), i = 0;
      (function tick() {
        if (!alive || tok !== Fuzz.tok() || ['working', 'boop'].indexOf(Fuzz.mood()) < 0) return;
        var w = Store.inState('working', 'queued'); if (!w.length) return;
        Fuzz.say(VERBS[i % VERBS.length] + ' “' + w[i % w.length].title + '”…', { type: false });
        i++; setTimeout(tick, 4200);
      })();
    } else {
      Fuzz.setMood('idle'); Fuzz.say('All clear. Send me something!');
      var btok = Fuzz.newTok();
      setTimeout(function () { if (alive && btok === Fuzz.tok() && Fuzz.mood() === 'idle' && !Store.get().queue.length && !Store.inState('working', 'queued').length) Fuzz.startBored(); }, 7000);
    }
  }

  /* ---------- Check-in (repeats through the session; the answer reorders the queue, principle 16) ---------- */
  var CI_REPLY = {
    good: { mood: 'happy', moment: 'any', line: 'Love that. Let’s keep the momentum.', auto: true },
    okay: { mood: 'idle', moment: 'any', line: 'Okay works. I’ll keep things light.', auto: true },
    tired: { mood: 'caring', moment: 'low', line: 'Okay. Gentle ones first, and anything that can’t wait. The rest can wait until tomorrow. Want to take five? I’ll watch the queue.', longLine: 'Long stretch. Gentle ones first, and anything that can’t wait. The rest can wait until tomorrow. Want to take five?', said: 'tired', ask: 'Gentle ones first. The rest waits for tomorrow. Take a break?', offer: ['break', 'Take 5'], out: 'go' },
    over: { mood: 'caring', moment: 'quick', line: 'That’s a lot at once. Just what can’t wait, quickest first. The rest can wait until tomorrow. Take five first?', said: 'overloaded', ask: 'Just what can’t wait, quickest first. Take five first?', offer: ['break', 'Take 5'], out: 'go' }
  };
  /* Momentum (#9): a tired or overloaded stretch that went quickly, with nothing put off, asks for a few more;
     several put off in a row ask to make it lighter. Both answers are fine answers. */
  var CI_MODE = {
    more: { h: 'That went quickly. Want a few more?', say: 'Look at you go.', mood: 'happy', offer: ['more', 'Sure, just a few more'], no: ['enough', 'No, that’s enough for today'], out: 'skip' },
    lighter: { h: 'Not feeling these? I can make it lighter.', say: 'No pressure either way.', mood: 'caring', offer: ['lighter', 'Make it lighter'], out: 'go' }
  };
  var CI_ASK = [
    ['Quick pause. How are you doing?', 'Got a second? Just checking in.'],
    ['Checking in again. How’s it going?', 'Me again. Quick check-in.'],
    ['Been a while. How are you holding up?', 'We’ve been at this a while.']
  ];
  /* "A while" is time on the clock, not cards cleared: half an hour in. */
  function longSession() { return Date.now() - sessionAt >= 30 * 60000; }
  function openKeys() {
    var d = $('#keysdlg'); if (!d || d.open) return;
    var rows = cardKeys(), sec = $('#keys-card'), all = d.querySelector('.keys-all');
    sec.innerHTML = rows.length ? '<h3>On this card</h3>' + keyRows(rows) : '';
    all.open = !rows.length;
    d.showModal();
  }

  /* The check-in's buttons: what Fuzz offers, if anything, a plain no beside it, and Not now on S. The box for Fuzz above them. */
  function ciButtons(offer, out, no) {
    var btn = function (o) { return { verb: 'ci-' + o[0], act: '', attrs: 'data-ci="' + o[0] + '"', label: o[1], theme: 'decide', hint: o[2] || null }; };
    $('#ci-aside').innerHTML = asideHTML('ci');
    $('#ci-actions').innerHTML = CardActions.render({ lead: offer ? btn(offer.concat('↵')) : null, row: (no ? [btn(no)] : []).concat([outBtn('notnow', 'data-ci="' + out + '"')]) });
  }

  function showCheckin(demo) {
    ciDemo = !!demo;
    ciOpen = true; lock(busy); clearInterval(ciTimer); ciBusy = false;
    card.style.display = 'none';
    var oldE = stack.querySelector('.empty'); if (oldE) oldE.remove();
    var ci = $('#checkin');
    ci.getAnimations().forEach(function (a) { a.cancel(); });
    ci.hidden = false; ci.className = 'card checkin enter'; /* drops .picked, so the mood keys show again */
    $('#ci-follow').innerHTML = ''; $('#ci-break').hidden = true; $('#ci-moods').hidden = false; ci.querySelector('.meta').hidden = false; ciButtons(null, 'skip');
    ci.querySelectorAll('.mood').forEach(function (b, i) { b.setAttribute('aria-pressed', 'false'); b.style.setProperty('--i', i); });
    updateStack(false); stats();
    $('#dropbtn').hidden = true;
    Fuzz.setMood('caring'); Fuzz.setArm('none');
    /* Only call the urgent stuff handled if it was: done, or with Fuzz. Scheduled or parked isn't handled. */
    var handled = lastTask && lastTask.dueAt && ['done', 'working', 'queued', 'session', 'review'].indexOf(lastTask.state) > -1;
    var ask = handled ? ['The urgent stuff is handled. How are you doing?', 'Urgent stuff, handled. Nice.'] : CI_ASK[longSession() ? 2 : Math.min(ciCount, 1)];
    $('#ci-h').textContent = ask[0];
    var mode = !demo && ciModeNow();
    if (mode) {
      var cm = CI_MODE[mode]; ciMode = mode;
      $('#ci-h').textContent = cm.h; $('#ci-moods').hidden = true; ci.querySelector('.meta').hidden = true;
      ci.classList.add('picked');
      ciButtons(cm.offer, cm.out, cm.no);
      Fuzz.setMood(cm.mood); if (cm.mood === 'happy') Fuzz.pAnim('hop');
      refocus($('#ci-h'));
      Fuzz.say(cm.say, { type: false });
      return;
    }
    refocus($('#ci-h'));
    /* The first check-in ever: a bubble on the answers says what each does, in place of the one-line tip */
    var ct = !demo && !Onboard.checkinWalk() && Onboard.tip('checkin');
    Fuzz.say(ct || ask[1], { type: false });
    if (ct) Say.announce(ct);
  }
  async function ciPick(kind) {
    if (ciBusy) return;
    var r = CI_REPLY[kind], ci = $('#checkin');
    ci.querySelectorAll('.mood').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.pick === kind)); });
    Store.setMoment(r.moment); ciAnswer = CI_ANSWER[kind];
    Fuzz.setMood(r.mood); if (r.mood === 'happy') Fuzz.pAnim('hop');
    var line = r.longLine && longSession() ? r.longLine : r.line;
    Fuzz.say(line, { type: false }); Say.announce(line);
    var f = $('#ci-follow'); f.innerHTML = '';
    /* Good and Okay move straight on: his reply stays on the perch, with his mood, as the next card comes in */
    if (r.auto) { $('#ci-actions').innerHTML = ''; return ciClose(null, true); }
    /* Once you've answered, the moods and Skip step aside: your answer and Fuzz's reply, then one or two ways on. */
    ci.classList.add('picked'); $('#ci-moods').hidden = true; ci.querySelector('.meta').hidden = true;
    var said = document.createElement('p'); said.className = 'ci-said';
    said.innerHTML = Fuzz.mini(kind, { cls: 'fz' }) + '<span>You said <b>' + esc(r.said) + '</b>. ' + esc(r.ask) + '</span>'; f.appendChild(said);
    ciButtons(r.offer, r.out);
    $('#ci-actions .btn').focus({ preventScroll: true });
  }
  function paintBreak() { $('#ci-time').textContent = Math.floor(ciSecs / 60) + ':' + ('0' + (ciSecs % 60)).slice(-2); }
  async function ciAction(a) {
    if (ciBusy) return;
    try {
      if (a === 'skip') return ciClose(ciMode ? 'Okay. Carrying on.' : 'Okay, no pause. Back to it.');
      if (a === 'go') return ciClose(ciMode === 'lighter' ? 'Okay. Back to it.' : ciAnswer === 'overloaded' ? 'Okay. Quickest first.' : 'Okay. Gentle ones first.');
      /* "Sure, just a few more": one level up, and some of what waited for tomorrow comes back */
      if (a === 'more') {
        var up = ciDemo ? null : Store.more();
        if (up) { ciLevel = up.energy; if (up.back) offer('A few came back from tomorrow.', up.change); }
        Fuzz.pAnim('hop');
        return ciClose('Love it. A few more, then.', true);
      }
      /* "Nah, I've done the important stuff": a warm end. Nothing moves; the rest is here when you want it. */
      if (a === 'enough') {
        ciBusy = true; clearInterval(ciTimer); ciDone();
        $('#checkin').hidden = true; ciOpen = false; ciBusy = false; lock(busy);
        rested = true; return restState(true);
      }
      /* Several put off in a row: one level down, and what that leaves out waits for tomorrow */
      if (a === 'lighter') { ciAnswer = Prio.down(Store.energy() || 'okay'); return ciClose('Done. Lighter from here.'); }
      if (a === 'break') {
        ciFollow = 'take_5';
        $('#ci-moods').hidden = true; $('#ci-follow').innerHTML = ''; $('#ci-aside').innerHTML = ''; $('#ci-actions').innerHTML = ''; $('#ci-break').hidden = false;
        ciSecs = 300; paintBreak(); $('#ci-break [data-ci="back"]').focus({ preventScroll: true });
        Fuzz.setMood(Store.inState('working').length ? 'working' : 'idle');
        Fuzz.say('I’ve got the queue. Go stretch.', { type: false });
        clearInterval(ciTimer);
        ciTimer = setInterval(function () { ciSecs--; paintBreak(); if (ciSecs <= 0) { clearInterval(ciTimer); ciAction('back'); } }, 1000);
        return;
      }
      if (a === 'back') {
        clearInterval(ciTimer); ciBusy = true;
        Fuzz.setMood('happy'); Fuzz.pAnim('hop'); Fuzz.say('Welcome back!', { type: false });
        await sleep(600);
        ciBusy = false; return ciClose();
      }
    } catch (e) { if (e !== ABORT) throw e; }
  }
  async function ciClose(line, keepMood) {
    ciBusy = true; clearInterval(ciTimer); ciDone();
    var ci = $('#checkin');
    if (line) Fuzz.say(line, { type: false });
    if (!Fuzz.isCalm()) await ci.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(10px) scale(.97)' }], { duration: 160, easing: 'ease-in', fill: 'forwards' }).finished.catch(function () {});
    if (!alive) return;
    ci.getAnimations().forEach(function (a) { a.cancel(); });
    ci.hidden = true; ciOpen = false; ciBusy = false; lock(busy);
    if (keepMood) { var m = Fuzz.mood(); setTimeout(function () { if (alive && Fuzz.mood() === m) Fuzz.setMood('idle'); }, 2500); }
    else Fuzz.setMood('idle');
    await showNext();
  }

  /* ---------- Moments ---------- */
  async function fly(node, target, o) { await Fuzz.flyTo(node, target, o); await sleep(0); }
  /* Play an exit animation, then drop its fill and hide the card until the next one renders.
     (A forwards-filling animation left on the persistent card element can bleed into the next card.) */
  async function exitCard(keyframes, opts) {
    var a = card.animate(keyframes, Object.assign({ fill: 'both' }, opts));
    await a.finished.catch(function () {});
    card.style.visibility = 'hidden';
    a.cancel();
    await sleep(0);
  }
  function fadeOut() { return exitCard([{ opacity: 1 }, { opacity: 0 }], { duration: 200 }); }
  function pickV(n, last) { var i; do { i = Math.floor(Math.random() * n); } while (n > 1 && i === last); return i; }
  var lastAssign = -1, lastDone = -1, lastStamp = -1;

  /* Five ways Fuzz reacts when he takes a task. Card travel stays the same. */
  var ASSIGNS = [
    { inL: ['On it.', 'Rush job. On it.'], fx: null, ms: 0, midL: ['Tuning in…', 'Priority lane…'], outL: ['Got it. I’ll ping you if I lose the signal.', 'On it. I’ll flag you before the deadline.'] },
    { inL: ['Consider it handled.', 'Handled. Fast.'], fx: 'wink', ms: 900, midL: ['Tuning in…', 'Priority lane…'], outL: ['Easy. I’ll ping you if I lose the signal.', 'Easy. I’ll flag you before the deadline.'] },
    { inL: ['Right away.', 'Right away. Double time.'], fx: 'tip', ms: 1100, midL: ['Reading it over…', 'Reading fast…'], outL: ['Understood. I’ll ping you if I lose the signal.', 'Understood. I’ll flag you before the deadline.'] },
    { inL: ['Locking on.', 'Locking on. Fast.'], fx: 'scan', ms: 1000, midL: ['Target acquired…', 'Target acquired, moving…'], outL: ['Locked in. I’ll ping you if I lose the signal.', 'Locked in. I’ll flag you before the deadline.'] },
    { inL: ['Revving up.', 'Flooring it.'], fx: 'rev', ms: 1000, midL: ['Warming the tubes…', 'Tubes hot…'], outL: ['Up to speed. I’ll ping you if I lose the signal.', 'Up to speed. I’ll flag you before the deadline.'] }
  ];
  /* set: fields an answer changes on the task (its draft, its recipient), applied with the assignment so Undo reverts them too */
  async function assign(line, set) {
    var it = cur(); if (!it || it.kind !== 'task') return;
    var instr = ($('#instr') && $('#instr').value.trim()) ? $('#instr').value : (it.instr || it.hint || '');
    streak = 0;
    var rush = !!it.dueAt, r = rush ? 1 : 0;
    var vi = pickV(ASSIGNS.length, lastAssign); lastAssign = vi; var V_ = ASSIGNS[vi];
    var b = card.querySelector('[data-act="assign"]'); if (b) { b.classList.add('squish'); setTimeout(function () { b.classList.remove('squish'); }, 180); }
    Fuzz.setMood('eager'); if (V_.fx) Fuzz.fxOn(V_.fx, V_.ms); else Fuzz.pAnim('lean');
    Fuzz.say(line || V_.inL[r]);
    /* The card heads for Fuzz while his reaction is still playing. */
    await sleep(rush ? 150 : 250);
    var waited, title = it.title;
    var read = pickedRefs(it);
    var ch = tracked([it.id], function () { if (set) Object.assign(it, set); waited = Store.assign(it.id, instr, read); });
    forgetEdits(it.id);
    /* Undo is offered as soon as the change is made, since you may move on before Fuzz finishes reacting.
       Once Fuzz starts on it, it can't be undone any more; you'd pull it back from Lineup instead. */
    offer('Assigned “' + title + '” to Fuzz.', ch, waited ? 'Assigned “' + title + '” to Fuzz. It’s next up; five are running.' : null);
    Fuzz.pAnim(rush ? 'takeFast' : 'take');
    var shown = null, flown = fly(card, Fuzz.clawSpot(), { scale: 0.08, rot: -18, dur: rush ? 340 : 600 }).then(function () { shown = bringNext(); });
    await Promise.all([flown, sleep(Math.max(rush ? 300 : 650, V_.ms * (rush ? 0.55 : 0.8)) * 0.7)]);
    Fuzz.setArm('none');
    Fuzz.flash(); Fuzz.glitch(180); Fuzz.setMood('thinking'); stats();
    Fuzz.say(V_.midL[r]);
    await sleep(rush ? 560 : 900);
    Fuzz.setMood('happy');
    Fuzz.say(waited ? 'That’s my fifth. This one is next up the moment I’ve got a free hand.' : V_.outL[r]); Fuzz.pAnim('hop');
    await sleep(700);
    Fuzz.setMood('idle');
    await showNext(shown);
  }

  var STAMP_V = [['DONE', 's1'], ['✓', 's2'], ['NAILED IT', 's3'], ['DONE', 's4'], ['Nice!', 's5']];
  var STAMPS = ['signal: strong.', 'loud and clear.', 'one down.', 'tidy.', 'crisp.'];
  var DONES = [
    { mood: 'proud', say: null, hold: 1000, fx: function (c) { Fuzz.pAnim('hop'); Fuzz.confetti(c); } },
    { mood: 'happy', say: 'nailed it.', hold: 1400, fx: function () { Fuzz.pAnim('lift'); Fuzz.fxOn('star', 1350); Fuzz.hearts('★', 'var(--wait)', 6); } },
    { mood: 'happy', say: 'ta-da.', hold: 1100, fx: function () { Fuzz.pAnim('spin'); } },
    { mood: 'happy', say: 'little victory dance.', hold: 1300, fx: function () { Fuzz.fxOn('dance', 1250); Fuzz.hearts('♪', 'var(--accent)', 5); } },
    { mood: 'happy', say: 'thank you, thank you.', hold: 1400, fx: function () { Fuzz.pAnim('bow'); Fuzz.checkGlyph(1300); } }
  ];
  async function done() {
    var it = cur(); if (!it || it.kind !== 'task') return;
    var rushT = !!it.dueAt, vi = pickV(DONES.length, lastDone); lastDone = vi; var V_ = DONES[vi];
    var st = card.querySelector('.stamp'), si = rushT ? 0 : pickV(STAMP_V.length, lastStamp); lastStamp = si;
    st.className = 'stamp ' + STAMP_V[si][1]; st.textContent = rushT ? 'ON TIME' : STAMP_V[si][0];
    card.classList.add('stamped');
    await sleep(220);
    if (!Fuzz.isCalm()) card.classList.add('shake');
    var dn = pendingNote(it);
    offer('Marked “' + it.title + '” done.', tracked([it.id], function () { if (dn) Store.tell(it.id, dn); Store.done(it.id); }));
    Fuzz.flash(); Fuzz.setMood(V_.mood); Fuzz.setArm('cheer'); V_.fx(card);
    streak++; stats();
    Fuzz.say(rushT ? 'with time to spare.' : (V_.say || STAMPS[Store.stats().done % STAMPS.length]), { cls: 'sign', type: false });
    if (streak >= 3) Fuzz.setCool(true);
    /* The card drops away while Fuzz celebrates, after a short beat so the stamp reads. */
    var shown = null, exit = sleep(200).then(function () {
      if (Fuzz.isCalm()) return fadeOut();
      return exitCard([{ transform: 'none', opacity: 1 }, { transform: 'translateY(8px) scale(.97)', offset: 0.2 }, { transform: 'translateY(320px) scale(.55) rotate(6deg)', opacity: 0 }], { duration: 420, easing: 'cubic-bezier(.5,0,.9,.6)' });
    }).then(function () { st.className = 'stamp'; st.textContent = 'DONE'; shown = bringNext(); });
    await Promise.all([exit, sleep(V_.hold * 0.7)]);
    Fuzz.setArm('none');
    Fuzz.setMood('idle');
    if (streak >= 3) Fuzz.say('Three in a row. Sunglasses are earned.');
    await showNext(shown);
  }

  async function inClaude() {
    var it = cur(); if (!it || it.kind !== 'task') return;
    streak = 0;
    var b = card.querySelector('[data-act="claude"]'); if (b) { b.classList.add('squish'); setTimeout(function () { b.classList.remove('squish'); }, 180); }
    var who = Store.workIn;
    Fuzz.setMood('stare'); Fuzz.say('Oh. ' + who + '.', { type: false });
    var cn = pendingNote(it);
    offer('Opened “' + it.title + '” in ' + who + '.', tracked([it.id], function () { if (cn) Store.tell(it.id, cn); Store.session(it.id); }), 'Opened “' + it.title + '” in ' + who + '.' + (Live.on() ? ' It’s in a Terminal window.' : ' In this demo it just moves to Current.'));
    var shown = null, exit = sleep(350).then(function () {
      if (Fuzz.isCalm()) return fadeOut();
      return exitCard([{ transform: 'none', opacity: 1 }, { transform: 'translate(40%,-30px) scale(.9) rotate(3deg)', opacity: 0.9, offset: 0.3 }, { transform: 'translate(130%,-60px) scale(.7) rotate(8deg)', opacity: 0 }], { duration: 460, easing: 'cubic-bezier(.5,0,.8,.4)' });
    }).then(function () { shown = bringNext(); });
    await Promise.all([exit, sleep(1000)]);
    stats();
    Fuzz.say('It’s fine. I’m not jealous. I’ll watch the queue.', { type: false });
    await sleep(1600);
    Fuzz.setMood('idle');
    await showNext(shown);
  }

  function renderActionsArea() { var it = cur(); var a = $('#actions'); if (a && taskButtons(it)) { a.innerHTML = actionsHTML(it); } }
  async function schedule() {
    var it = cur(); if (!taskButtons(it)) return;
    streak = 0;
    if ($('#instr')) edits[it.id + ':instr'] = $('#instr').value;
    var review = it.state === 'review', res = !!it.result;
    if (review && $('#draft')) edits[it.id + ':draft'] = $('#draft').value;
    scheduling = true; schedMore = false; renderCardKeep();
    refocus($('#sched-h'));
    var st_ = Onboard.tip('schedule');
    Fuzz.setMood('eager'); Fuzz.say(st_ || (review || res ? 'No rush. When should I ask you about it again?' : 'Happy to! When should I bring it back?')); Fuzz.pAnim('hop');
    var pickedIdx = await new Promise(function (resolve) { schedResolve = resolve; });
    schedResolve = null;
    if (pickedIdx === -1) {
      scheduling = false; renderCardKeep(); Fuzz.setMood('idle'); Fuzz.say('Okay, it stays here.', { type: false });
      var sb = card.querySelector(review ? '[data-act="notnow"]' : '[data-act="schedule"]'); if (sb) { sb.disabled = false; sb.focus(); }
      return;
    }
    if (pickedIdx === -2) return toEnd(it, review ? edits[it.id + ':draft'] : undefined);
    var w = pickedIdx === 99 ? exactOpt : schedOpts(it)[pickedIdx], when = w.label.charAt(0).toLowerCase() + w.label.slice(1);
    var btn = card.querySelector('[data-when="' + pickedIdx + '"]'); if (btn) btn.classList.add('picked');
    card.querySelectorAll('[data-when],[data-sched]').forEach(function (b) { b.disabled = true; });
    if (it.dueAt && w.fire_at && new Date(w.fire_at).getTime() > it.dueAt) {
      Fuzz.setMood('worried'); Fuzz.say('Heads up, that lands after the deadline. Scheduling it anyway.');
      Say.announce('Heads up, that lands after the deadline. Scheduling it anyway.');
      await sleep(2000);
    }
    /* Instructions you wrote (not Fuzz's suggestion) are what to look into before it comes back */
    var typed = (edits[it.id + ':instr'] || '').trim(), look = typed && typed !== (it.instr || it.hint || '').trim() ? typed : '';
    Fuzz.setMood('happy'); Fuzz.setArm('none'); Fuzz.pAnim('hop');
    var text = review ? edits[it.id + ':draft'] : undefined, rn = review ? pendingNote(it) : '';
    Fuzz.say(review && changeText(it) ? 'Okay. I kept your change. I’ll ask you again ' + when + '.' : review ? 'Okay. Nothing goes out. I’ll ask you again ' + when + '.' : res && !look ? 'Okay. I’ll ask you again ' + when + '.' : look ? 'On it. I’ll dig in and bring it back ' + when + '.' : 'Done! I’ll bring it back ' + when + '.');
    Fuzz.schedGlyph(Sched.glyph(w), Sched.osd(w));
    offer((review ? 'Not now: “' + it.title + '” asks for your OK again ' : 'Scheduled “' + it.title + '”: ') + when + (look ? '. Fuzz looks into it first.' : '.'), tracked([it.id], function () { if (rn) Store.tell(it.id, rn); Store.schedule(it.id, w, look, text); }));
    forgetEdits(it.id);
    /* The card flies off while the schedule shows on Fuzz's screen. */
    var shown = null, exit = sleep(400).then(function () { return fly(card, Progress.target(), { scale: 0.06, rot: 8, dur: 520 }); }).then(function () { shown = bringNext(); });
    await Promise.all([exit, sleep(1050)]);
    Fuzz.clearSched();
    stats(); Fuzz.pAnim('hop');
    await sleep(500);
    Fuzz.setMood('idle');
    await showNext(shown);
  }
  var schedResolve = null, exactOpt = null, exactPicker = null;
  /* End of the list: no time, it stays as it is and waits behind the rest of the queue. A draft keeps your edits. */
  async function toEnd(it, text) {
    var b = card.querySelector('[data-sched="back"]'); if (b) b.classList.add('picked');
    card.querySelectorAll('[data-when],[data-sched]').forEach(function (x) { x.disabled = true; });
    /* It goes behind tasks with deadlines too, so say so when its own is close */
    if (it.dueAt && it.dueAt - Date.now() < 24 * 3600000) {
      Fuzz.setMood('worried'); Fuzz.say('Heads up, this is due soon. Moving it to the end anyway.');
      Say.announce('Heads up, this is due soon. Moving it to the end anyway.');
      await sleep(2000);
    }
    Fuzz.setMood('happy'); Fuzz.pAnim('hop');
    Fuzz.say(it.state === 'review' ? 'Okay. Nothing goes out. It’s at the end of the list.' : 'Sure. It’s at the end of the list, after everything else.');
    var en = pendingNote(it);
    offer('Moved “' + it.title + '” to the end of the list.', tracked([it.id], function () { if (en) Store.tell(it.id, en); Store.toBack(it.id, text); }));
    forgetEdits(it.id);
    var shown = null, exit = sleep(400).then(function () { return fly(card, Progress.target(), { scale: 0.06, rot: 8, dur: 520 }); }).then(function () { shown = bringNext(); });
    await Promise.all([exit, sleep(1050)]);
    stats();
    Fuzz.setMood('idle');
    await showNext(shown);
  }
  /* Only a task card has the task's buttons. A deliverable, memory, hold or part-of card, and an entity or
     duplicate question, carry their own answers, so nothing here redraws them as a task's. */
  function taskButtons(it) { return !!it && it.kind === 'task' && it.cardKind !== 'part_of' && it.cardKind !== 'hold'; }
  function renderCardKeep() {
    var it = cur(); if (!taskButtons(it)) return;
    var back = card.querySelector('.comeback'), panel = scheduling || booking || askingWho, an = $('#answers');
    $('#actions').innerHTML = back && !panel ? '' : actionsHTML(it);
    if (an) an.innerHTML = answersHTML(it);
    if (back) back.hidden = panel;
  }

  /* Approve a draft. Fuzz then sends it with its own connected tools; Undo takes the approval back
     until it has gone out, and not after. A draft just for you is only filed. */
  async function sendDraft() {
    var it = cur(); if (!it || it.state !== 'review') return;
    if (changeText(it)) return reviseDraft();   /* never send a draft while a change you asked for is unmade */
    var r = Store.recipient(it), text = $('#draft') ? $('#draft').value : it.draft, title = it.title;
    var st = card.querySelector('.stamp'); st.className = 'stamp s4'; st.textContent = 'OK';
    card.classList.add('stamped');
    await sleep(220);
    var w = Store.wording(r);
    if (r) offer('Approved “' + title + '” to ' + (r.verb ? 'go to the wiki' : 'send') + '.', tracked([it.id], function () { Store.approve(it.id, text); }), 'Approved. ' + w.will + '.');
    else offer('Approved “' + title + '”.', tracked([it.id], function () { Store.accept(it.id, text); }));
    forgetEdits(it.id);
    Fuzz.flash(); Fuzz.setMood('proud'); Fuzz.setArm('salute'); Fuzz.pAnim('bow');
    Fuzz.say(r ? (r.verb ? w.going + '.' : 'On its way to ' + r.to + '.') : it.prep && it.afterApprove ? it.afterApprove : 'Filed. Thanks for checking.', { cls: 'sign', type: false });
    stats();
    var shown = null, exit = sleep(260).then(function () {
      if (Fuzz.isCalm()) return fadeOut();
      return exitCard([{ transform: 'none', opacity: 1 }, { transform: 'translate(-2%,10px) rotate(-1deg)', offset: 0.25 }, { transform: 'translate(60%,-120px) scale(.6) rotate(-10deg)', opacity: 0 }], { duration: 480, easing: 'cubic-bezier(.5,0,.75,.4)' });
    }).then(function () { st.className = 'stamp'; shown = bringNext(); });
    await Promise.all([exit, sleep(1100)]);
    Fuzz.setArm('none'); Fuzz.setMood('idle');
    await showNext(shown);
  }
  async function reviseDraft() {
    var it = cur(); if (!it || it.state !== 'review') return;
    var note = changeText(it), title = it.title; if (!note) return;
    var draft = $('#draft') ? $('#draft').value : null;
    var read = pickedRefs(it);
    var ch = tracked([it.id], function () { Store.revise(it.id, note, draft, read); });
    forgetEdits(it.id);
    offer('Sent “' + title + '” back to Fuzz to change.', ch);
    Fuzz.setMood('eager'); Fuzz.setArm('salute'); Fuzz.say('Got it. I’ll bring it back changed.', { type: false });
    var shown = null, flown = fly(card, root.querySelector('#bot'), { scale: 0.08, rot: -18, dur: 600 }).then(function () { shown = bringNext(); });
    await Promise.all([flown, sleep(700)]);
    Fuzz.setArm('none'); Fuzz.setMood('thinking'); stats();
    await sleep(900);
    Fuzz.setMood('idle');
    await showNext(shown);
  }

  /* Each change undoes on its own (the core's model, not a stack). Undo refuses, with Fuzz saying why,
     once something else has changed the same task since. */
  function offer(label, ch, spoken) {
    Say.offerUndo(label, function () {
      var why = ch.undo();
      if (!why) { Object.keys(ch.typed || {}).forEach(function (k) { edits[k] = ch.typed[k]; }); V.refresh(); }
      return why;
    }, spoken, ch.blocked);
  }
  /* Store.track, remembering what was typed on the card, so Undo brings that back with it (rule 13) */
  function tracked(ids, fn) {
    var typed = {};
    ['instr', 'note', 'draft', 'revise-text'].forEach(function (b) { var k = ids[0] + ':' + b; if (edits[k] !== undefined) typed[k] = edits[k]; });
    var ch = Store.track(ids, fn); ch.typed = typed;
    return ch;
  }

  /* Clear a card quickly without a full ceremony: park, wait, let go, drop. */
  /* When a card has sat in front a while (3 minutes sorting; 25 in work mode with no sign of progress) while
     you're here, Fuzz asks what's in the way, once per card. The times on screen are kept for tuning. */
  var shown = null, lastInput = 0, awayFrom = 0, awayS = 0, asked = {}, saidRush = {};
  /* Time away from the page doesn't count as time stuck, and is recorded with the card */
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) awayFrom = Date.now();
    else if (awayFrom) { awayS += (Date.now() - awayFrom) / 1000; awayFrom = 0; }
  });
  function stuckAfter(it) { var w = Store.workConfig(); return (it && it.block ? w.work : w.sort) * 60000; }
  function seen(it) {
    if (shown && shown.id === it.id) return;
    closeShown(true);
    shown = { id: it.id, coreId: it.coreId, cardId: it.cardId, mode: it.block ? 'work' : 'sort', at: Date.now() };
    lastInput = Date.now(); awayS = 0; wayOpen = false;
  }
  /* The card that was on screen has left: keep its time and how it left, and count it toward the stretch's
     pace (#9). Still the card in front, it hasn't left, unless the next card is being shown (any). */
  function closeShown(any) {
    if (!shown) return;
    var f = Store.front();
    if (!any && f && f.id === shown.id) return;
    var how = howLeft(shown.id), it = Store.item(shown.id), secs = Math.max(0, (Date.now() - shown.at) / 1000 - awayS);
    if (Live.on()) Live.screen({ task_id: shown.coreId || null, card_id: shown.cardId || null, mode: shown.mode, shown_at: new Date(shown.at).toISOString(), left_at: new Date().toISOString(), away_s: Math.round(awayS), how: how });
    if (how !== 'moved') {
      pace.n++; pace.secs += secs; pace.mins += it ? Prio.mins(it) : 1;
      if (how === 'later' || how === 'end') { pace.skips++; pace.run++; } else pace.run = 0;
    }
    shown = null;
  }
  function stuckCheck() {
    var it = cur();
    if (!alive || !taskButtons(it) || !shown || shown.id !== it.id || busy || ciOpen || scOpen || document.hidden || card.style.display === 'none') return;
    if (wayOpen || asked[it.id] || it.inTheWay || scheduling || booking || askingWho || pausing) return;
    var quiet = Date.now() - (it.block ? lastInput : shown.at) - awayS * 1000;
    if (quiet < stuckAfter(it)) return;
    asked[it.id] = true; wayOpen = true; renderCardKeep();
    if (!Fuzz.isCalm()) Fuzz.setMood('caring');
    Fuzz.say('What’s in the way?', { type: false });
  }
  /* ---------- Focus: what we're working on this session ----------
     Asked when you press F (or change on the focus line): chips (this week's active deliverables, last
     session's focus, Whatever's next), or your own words. The queue reorders as soon as you confirm; Fuzz's
     AI pass may find more a moment later. Triage itself always opens on the front card: the Guide asks where
     to start, and a card picked from Lineup is the one you came for (#31). */
  var foAsked = true, foOpen = false, foTimer = 0, foSeq = 0, foMatch = null, foNot = {}, foSaidAdded = '';
  function needFocus(q) {
    if (foAsked || foOpen || scOpen || ciOpen || q.length < 2) return false;
    if (q[0].block) { foAsked = true; return false; }   /* a booked block is the focus */
    return true;
  }
  function focusHTML() {
    var ch = Store.focusChips();
    return '<div class="tagrow"><span class="src">This session</span></div><h2 id="fo-h" tabindex="-1">What are we working on?</h2>' +
      '<p class="meta">Those come first, after anything due soon. Skip it and it’s the usual order.</p>' +
      '<div class="quick" role="group" aria-label="Pick one">' + ch.map(function (c, i) { return '<button type="button" class="chip" data-fochip="' + i + '" aria-keyshortcuts="' + (i + 1) + '">' + esc(c.label) + kbd(i + 1) + '</button>'; }).join('') + '</div>' +
      '<form id="fo-form" class="parkrow"><label class="sr" for="fo-q">In your own words</label><input id="fo-q" type="text" autocomplete="off" placeholder="prep for the Northwind call">' + Dictate.button('fo-q', 'Dictate your focus') + '<button class="btn primary" type="submit">That’s it</button></form>' +
      '<div id="fo-prev" aria-live="polite"></div>' +
      '<div class="ci-foot"><button type="button" class="linkbtn" data-fo="skip" aria-keyshortcuts="Escape">Skip' + kbd('Esc') + '</button></div>';
  }
  function paintPreview() {
    var el = $('#fo-prev'); if (!el) return;
    if (!foMatch) { el.innerHTML = ''; return; }
    if (foMatch.quick) { el.innerHTML = '<p class="meta">Quick ones first, then.</p>'; return; }
    var ts = foMatch.tasks.filter(function (x) { return !foNot[x.task_id]; });
    if (!foMatch.tasks.length) { el.innerHTML = '<p class="meta">Nothing matches yet. Press That’s it and I’ll keep looking, or it can be a new task.</p>'; return; }
    el.innerHTML = '<p class="meta">That’s ' + ts.length + ' task' + (ts.length === 1 ? '' : 's') + ':</p><ul class="ps-tasks">' + foMatch.tasks.map(function (x) {
      var off = !!foNot[x.task_id];
      return '<li' + (off ? ' class="off"' : '') + '><span class="ps-main"><span class="ps-name">' + esc(x.title) + '</span><span class="ps-dw">' + esc(x.why) + '</span></span><span class="ps-side"><button type="button" class="btn small" data-fonot="' + x.task_id + '">' + (off ? 'Put it back' : 'Not that one') + '</button></span></li>';
    }).join('') + '</ul>';
  }
  function preview(text) {
    clearTimeout(foTimer);
    var seq = ++foSeq;
    foTimer = setTimeout(function () {
      if (!text.trim()) { foMatch = null; paintPreview(); return; }
      Store.focusPreview(text).then(function (m) { if (seq === foSeq) { foMatch = m; foNot = {}; paintPreview(); } });
    }, 600);
  }
  function showFocus() {
    foAsked = true; foOpen = true;
    card.style.display = 'none'; $('#checkin').hidden = true; $('#dropbtn').hidden = true;
    var fc = $('#focuscard');
    fc.innerHTML = focusHTML(); fc.hidden = false;
    foMatch = null; foNot = {};
    Fuzz.setMood('eager'); Fuzz.say('What are we working on?', { type: false });
    refocus($('#fo-q'));
  }
  function closeFocus(line) {
    foOpen = false; $('#focuscard').hidden = true; paintFocusLine();
    if (line) { Fuzz.setMood('happy'); Fuzz.say(line, { type: false }); Say.announce(line); }
    else Fuzz.setMood('idle');
    V.refresh();
  }
  function focusOn(text, chip) {
    clearTimeout(foTimer);
    if (chip && chip.skip) { Store.setFocus(null, null, true); return closeFocus('The usual order, then.'); }
    var ids = foMatch && foMatch.tasks ? foMatch.tasks.filter(function (x) { return !foNot[x.task_id]; }).map(function (x) { return x.task_id; }) : null;
    if (chip && chip.deliverable_id) { text = chip.label; ids = null; }
    if (!(text || '').trim()) { var fq = $('#fo-q'); if (fq) fq.focus(); return; }
    Store.setFocus(text.trim(), foMatch && foMatch.quick ? null : ids, false);
    closeFocus(foMatch && foMatch.quick ? 'Quick ones first.' : 'Got it. Those come first.');
  }
  function paintFocusLine() {
    var el = $('#focusline'); if (!el) return;
    var f = Store.focusNow();
    if (!f || !f.text || f.source === 'skip') { el.hidden = true; return; }
    el.innerHTML = '<span>Focus: <b>' + esc(f.text) + '</b></span><button type="button" class="linkbtn" data-fo="change" aria-keyshortcuts="F">change' + kbd('F') + '</button>';
    el.hidden = false;
    /* the AI pass found more: Fuzz says so, once */
    if (f.refined && f.added && f.added.length && foSaidAdded !== f.text) {
      foSaidAdded = f.text;
      Fuzz.say('Found ' + f.added.length + ' more for ' + f.text + '.', { type: false });
    }
  }
  /* Waiting on a named person: you're blocked until they get back to you */
  function waitOn(who) {
    who = (who || '').trim();
    if (!who) { var wi = $('#wait-who'); if (wi) wi.focus(); Fuzz.say('Who, though? A name is enough.', { type: false }); return; }
    askingWho = false;
    moment(function () { return quickClear('Waiting on ' + who + ':', 'Waiting on ' + who + '. Fuzz checks back in a few days, sooner if they reply.', function (i) { Store.wait(i.id, who); }, 'I’ll watch for ' + who + '.'); });
  }

  /* What you told Fuzz on this card and haven't sent: the box, when it says something other than his own plan */
  function pendingNote(it) {
    if (!taskButtons(it)) return entityNote(it);
    var b = $('#instr') || $('#revise-text'); if (!b) return '';
    var v = b.value.trim();
    if (!v || v === (it.instr || it.hint || '').trim()) return '';
    /* already sent with a choice you then undid: the core keeps the note, so it isn't sent twice */
    var told = 'You said: ' + v;
    return (it.log || []).some(function (l) { return !l.undone && l.text === told; }) ? '' : v;
  }
  /* A choice that keeps the card in triage as an ordinary one: the note goes now, so the next card starts clean */
  function sendNote(it) {
    var note = it && pendingNote(it); if (!note) return false;
    Store.tell(it.id, note); delete edits[it.id + ':instr']; delete planOpen[it.id];
    return true;
  }
  /* Save for Dana (docs/one-on-ones.md): under Done ▾, the people from the card first. Only with Fuzz running,
     since their pages live in its store. */
  function saveForItem(it) {
    var who = Store.live && it && it.kind === 'task' ? (it.people || []).filter(function (p) { return p.name; }) : [];
    return !who.length ? [] : who.length > 1 ? ['savefor'] : [{ verb: 'savefor', label: 'Save for ' + who[0].name.split(/\s+/)[0], attrs: 'data-person="' + esc(who[0].name) + '"' }];
  }
  /* The first time Fuzz suggests it, he says once what it's for (round 3, frame t1-card). Said once, as a later tip. */
  function saveTeach(t) {
    if (!window.Reveal || !Reveal.tip('savefor')) return false;
    /* The bubble holds two lines: the frame's "I'll keep them on Dana's page and bring them to your 1:1" didn't fit */
    var sf = t.saveSuggest, line = 'Things to say, not do, can wait till you talk. ' + (sf.talk ? 'I’ll bring them to your 1:1.' : 'I’ll keep them on ' + sf.first + '’s page.');
    Fuzz.setMood('eager'); Fuzz.say(line, { type: false }); Say.announce(line);
    return true;
  }
  function saveFor(name) {
    var first = name.split(/\s+/)[0];
    return quickClear('Saved for ' + first + ':', 'Saved for ' + first + '. It’s on their page, off your queue.', function (i) {
      Store.saveFor(i.id, name).then(function (fp) {
        if (!fp) return;
        var talk = fp.talk || 'next time you talk';
        Say.tell(/1:1/.test(talk) ? 'Saved for ' + first + ', for ' + talk + '. I’ll bring it up that morning.' : 'Saved for ' + first + ', for next time you talk.',
          { link: { label: 'See ' + first + '’s page', href: '#/people/' + fp.id } });
      });
    }, 'Saved for ' + first + '.');
  }

  /* The 1:1 card's answers: Looks good (Fuzz says nothing was sent), Open it for the meeting, Not now */
  function answerOneOnOne(it, opt) {
    if (opt === 'later' || (opt === 'not_sure' && it.cardKind !== 'thing_stale')) { moment(function () { return quickClear('Not now:', 'Nothing decided. Fuzz asks again tomorrow.', function (i) { Store.answerCard(i.id, opt); }, 'Okay, not now. I’ll ask again tomorrow.', 'idle'); }); return; }
    if (it.cardKind === 'one_on_one_ask') return answerTranscriptAsk(it, opt);
    if (it.cardKind === 'one_on_one_followup') return answerFollowup(it, opt);
    if (it.cardKind === 'thing_stale') return answerStale(it, opt);
    if (it.cardKind === 'things_done') return answerLooksDone(it, opt);
    if (it.cardKind === 'things_send') return answerSendThings(it, opt);
    if (it.cardKind === 'thing_due') return answerDue(it, opt);
    var p = it.payload || {}, first = p.first || 'them', pid = p.person_id, at = (it.ask || '').match(/is at ([\d:]+)/);
    var meet = '#/people/' + pid + '?meeting=1';
    if (opt === 'open_meeting') { var on = pendingNote(it); if (on) Store.tell(it.id, on); Store.answerCard(it.id, opt); forgetEdits(it.id); App.navigate(meet); return; }
    if (opt === 'not_now') moment(function () { return quickClear('Later:', 'Your 1:1 with ' + first + ' waits at the end of the list.', function (i) { Store.answerCard(i.id, opt); }, 'Okay. It’s at the end of the list.'); });
    else moment(function () {
      return quickClear('Ready for your 1:1 with ' + first + ':', 'Ready. Nothing was sent to ' + first + '.', function (i) {
        Store.answerCard(i.id, opt);
        setTimeout(function () { Say.tell('Ready for ' + (at ? at[1] : 'your 1:1') + '. Nothing was sent to ' + first + '. Tick things off as you go, if you like.', { link: { label: 'Open it for the meeting', href: meet } }); }, 700);
      }, 'Ready. Nothing was sent to ' + first + '.');
    });
  }

  function answerTranscriptAsk(it, opt) {
    var first = (it.payload || {}).first || 'them';
    var line = opt === 'not_now' ? 'Okay. Without the transcript I only know what you ticked.'
      : 'Reading the transcript against what’s between you and ' + first + '. The follow-up comes up when it’s ready.';
    moment(function () { return quickClear(opt === 'not_now' ? 'Not now:' : 'Reading the transcript:', line, function (i) { Store.answerCard(i.id, opt); }, line, opt === 'not_now' ? 'idle' : 'happy'); });
  }
  function answerFollowup(it, opt) {
    var p = it.payload || {}, first = p.first || 'them', pid = p.person_id, page = '#/people/' + pid;
    if (opt === 'not_now') {
      moment(function () { return quickClear('Kept as it was:', 'Nothing changed. It’s all on ' + first + '’s page for ' + (p.next || 'next time') + '.', function (i) { Store.answerCard(i.id, opt); }, 'Okay. Nothing changed: it’s all there for ' + (p.next || 'next time') + '.'); });
      return;
    }
    var mine = fuPicks[it.cardId] || {}, owe = 0, wait = 0;
    (p.rows || []).forEach(function (r) { var k = fuPick(it, r); if (r.kind === 'discuss' && k === 'owe') owe++; if (r.kind === 'discuss' && k === 'wait') wait++; });
    function n(x) { return x === 1 ? 'One' : String(x); }
    var extra = owe && wait ? ' ' + n(owe) + ' new thing' + (owe > 1 ? 's' : '') + ' you owe ' + first + ', and ' + (wait === 1 ? 'one' : wait) + ' you’re waiting on.'
      : owe ? ' ' + n(owe) + ' new thing' + (owe > 1 ? 's' : '') + ' you owe ' + first + '.' : wait ? ' ' + n(wait) + ' new thing' + (wait > 1 ? 's' : '') + ' you’re waiting on.' : '';
    var line = 'Saved to ' + first + '’s page.' + extra;
    moment(function () {
      return quickClear('Saved:', line, function (i) {
        Store.answerCard(i.id, opt, { picks: mine });
        delete fuPicks[it.cardId];
        setTimeout(function () { Say.tell(line, { link: { label: 'See ' + first + '’s page', href: page } }); }, 700);
      }, line, 'happy');
    });
  }
  function answerLooksDone(it, opt) {
    var p = it.payload || {}, first = p.first || 'them', page = '#/people/' + p.person_id, mine = fuPicks[it.cardId] || {};
    if (opt === 'not_now') {
      moment(function () { return quickClear('Not now:', 'Nothing closed. They stay open on ' + first + '’s page.', function (i) { Store.answerCard(i.id, opt); }, 'Okay. They stay open.'); });
      return;
    }
    var n = (p.rows || []).filter(function (r) { return fuPick(it, r) !== 'not_yet'; }).length;
    var line = !n ? 'Nothing closed. They stay open.' : n === 1 ? 'Closed it, with a link to where I saw it.' : n === 2 ? 'Closed both, with links to where I saw them.' : 'Closed all ' + n + ', with links to where I saw them.';
    moment(function () {
      return quickClear('Closed:', line, function (i) {
        Store.answerCard(i.id, opt, { picks: mine }); delete fuPicks[it.cardId];
        setTimeout(function () { Say.tell(line, { link: { label: 'See ' + first + '’s page', href: page } }); }, 700);
      }, line, 'happy');
    });
  }
  function answerSendThings(it, opt) {
    var first = (it.payload || {}).first || 'them';
    var line = opt === 'draft' ? 'I’ll draft it. It waits for your OK, like any draft.' : 'Okay. They stay on ' + first + '’s page.';
    moment(function () { return quickClear(opt === 'draft' ? 'Drafting:' : 'Not now:', line, function (i) { Store.answerCard(i.id, opt); }, line, opt === 'draft' ? 'happy' : 'idle'); });
  }
  function answerDue(it, opt) {
    var p = it.payload || {}, first = p.first || 'them', page = '#/people/' + p.person_id, when = p.talk ? 'for ' + p.talk : 'for next time you talk';
    var line = opt === 'message' ? 'I’ll draft it. Nothing goes to ' + first + ' until you say yes. It stays on ' + first + '’s page ' + when + '.'
      : opt === 'task' ? 'It’s a task now. It’s under You owe ' + first + '.'
      : 'Okay, it stays at the top ' + when + '. I won’t ask about it again.';
    moment(function () {
      return quickClear(opt === 'message' ? 'Drafting:' : opt === 'task' ? 'A task now:' : 'Kept for ' + (p.talk || 'next time') + ':', line, function (i) {
        Store.answerCard(i.id, opt);
        if (opt !== 'fine') setTimeout(function () { Say.tell(line, { link: { label: 'See ' + first + '’s page', href: page } }); }, 700);
      }, line, opt === 'fine' ? 'chill' : 'happy');
    });
  }
  function answerStale(it, opt) {
    var first = (it.payload || {}).first || 'them';
    var said = { keep: 'Kept. It stays on ' + first + '’s page, where it is.', let_go: 'Let go. It’s in the history on ' + first + '’s page.', not_sure: saidTo(it, 'not_sure') }[opt];
    moment(function () { return quickClear(opt === 'let_go' ? 'Let go:' : opt === 'keep' ? 'Kept:' : 'Later:', said, function (i) { Store.answerCard(i.id, opt); }, said); });
  }
  /* What Fuzz says back to an answer (rule 11): what he did, not just that he heard */
  function saidTo(it, opt) {
    if (opt === 'later' || (opt === 'not_now' && it.cardKind === 'rhythm_best')) return 'Okay, not now. I’ll ask again tomorrow.';
    if (opt === 'not_sure') return it.settles ? 'Okay, ' + (SETTLES[it.settles] || 'I’ll stop asking about this one') + '.' : 'Okay, I’ll ask again tomorrow.';
    return { same: 'Got it. Same person from now on.', different: 'Got it. I’ll keep them apart.', define: 'Saved. I’ll use that from now on.', record: 'Saved as a decision, with where it came from.', not_decision: 'Okay, not a decision. I won’t save it.',
      first: 'Got it. I’ll go with that one.', second: 'Got it. I’ll go with that one.', neither: 'Got it. I’ll use what you typed.',
      nothing: 'Good. I read that one right.', had_ask: 'Thanks. I’ll watch for ones like it.', right: 'Good to know.', off: 'Thanks. I’ll do better on ones like it.',
      keep_going: 'Okay, it stays as it is.', make_active: 'It’s one of this week’s now.', its_done: 'Done. Nice.', let_go: 'Let go. Its tasks stay where they are.', reopen: 'It’s open again.', new_one: 'Started a new one.',
      keep_these: 'Set. Those come first this week.', keep_steps: 'Added. They’re in Triage.', track: 'I’m tracking it.', no: 'Okay, I’ll leave them as they are.', yes: 'Got it. It counts toward that one.',
      looks_right: 'Good. I’ll watch for new work on it.', not_series: 'Okay, not a series.', drive: 'Got it, you’re driving.', help: 'Got it, you’re helping.', follow: 'Got it. I’ll just keep you posted.',
      add: 'Added. It’s in Triage.', mine: 'It’s yours.', not_needed: 'Okay, I’ll leave it out.', season2: 'Season 2 is on.', not_part: 'Okay, I’ll keep it apart.',
      approve: (it.payload || {}).via === 'file' ? 'Downloaded. Open it to add them.' : 'On it. They’ll be on your calendar.', always_allow: 'On it. I won’t ask before the next ones.', skip: 'Okay, I won’t add them.', not_now: 'Okay, not this week.' }[opt] || 'Got it.';
  }
  async function quickClear(label, message, change, line, mood) {
    var it = cur(); if (!it) return;
    streak = 0;
    var note = pendingNote(it);
    if (note) { line += ' I’ve got your note.'; message += ' Your note goes with it.'; }
    offer(label + ' “' + it.title + '”.', tracked([it.id], function () { if (note) Store.tell(it.id, note); change(it); }), message);
    if (note && !taskButtons(it)) forgetEdits(it.id);   /* it went with the answer; the card may be back tomorrow */
    Fuzz.setMood(mood || 'happy'); Fuzz.say(line, { type: false }); if (mood !== 'sheepish') Fuzz.pAnim('hop');
    if (Fuzz.isCalm()) await fadeOut();
    else await exitCard([{ transform: 'none', opacity: 1 }, { transform: 'translateX(-110%) rotate(-8deg)', opacity: 0 }], { duration: 260, easing: 'ease-in' });
    var shown = bringNext();
    stats();
    await sleep(350);
    Fuzz.setMood('idle');
    await showNext(shown);
  }

  async function thank(ms) {
    Fuzz.setMood('grateful'); Fuzz.pAnim('lift'); Fuzz.hearts();
    Fuzz.say('Thank you! That’s exactly what I needed.');
    await sleep(ms || 1900);
  }
  /* Rule 13: what you wrote in a question's box goes along with the answer (Fuzz's own suggested wording doesn't count) */
  function entityNote(it) {
    var typed = (edits[it.id + ':note'] || '').trim();
    if (!typed || typed === (it.hint || '').trim()) return '';
    return (it.log || []).some(function (l) { return !l.undone && l.text === 'You said: ' + typed; }) ? '' : typed;
  }
  async function answerEntity(which) {
    var it = cur(); if (!it || it.kind === 'task') return;
    if (it.asks && which === 'primary' && !card.querySelector('[data-ask]:checked')) { Fuzz.say('Tick the ones that are yours first.', { type: false }); return; }
    var told = entityNote(it);
    var ch = tracked([it.id, it.dupOf], function () { if (told) Store.tell(it.id, told); Store.resolve(it.id, which); });
    forgetEdits(it.id);   /* the note went with this answer: the task's next question starts with an empty box */
    var msg = it.answers[which];
    offer('Answered “' + it[which] + '”: ' + it.title + '.', ch, msg);
    var shown = null, exit = sleep(250).then(function () {
      if (Fuzz.isCalm()) return fadeOut();
      return exitCard([{ transform: 'none', opacity: 1 }, { transform: 'translateY(-20px) scale(.96)', opacity: 0 }], { duration: 300, easing: 'ease-in' });
    }).then(function () { shown = bringNext(); });
    await Promise.all([exit, thank(1300)]);
    Fuzz.setMood('happy'); Fuzz.say(msg, { type: false });
    stats();
    await sleep(400);
    Fuzz.setMood('idle');
    await showNext(shown);
  }
  function openGroup(trigger) {
    var g = Store.groupOf(cur()); if (!g) return;
    GroupSheet.open(g.id, { trigger: trigger,
      onChange: function () { var it = cur(); if (it && !busy) { renderCard(it); stats(); } },
      onUndo: function () { V.refresh(); } });
  }
  async function entityLater() {
    var it = cur(); if (!it) return;
    var told = entityNote(it);
    offer('Not sure yet: “' + it.title + '”.', tracked([it.id], function () { if (told) Store.tell(it.id, told); Store.toBack(it.id); }));
    forgetEdits(it.id);
    Fuzz.setMood('idle'); Fuzz.pAnim('shrug'); Fuzz.say(told ? 'Okay, I’ll ask again tomorrow. I’ve got your note.' : saidTo(it, 'not_sure'), { type: false });
    await sleep(280);
    await showNext();
    if (it.kickoffAsk) setTimeout(function () { if (!Store.inQueue(it.id)) Onboard.kickoffLater(); }, 2500);   /* no other source to ask about */
  }
  /* Each quick answer carries its own instruction. It replaces Fuzz's suggested text, so the two can't
     disagree; anything you typed yourself stays, after the answer. "I'll find it" keeps the task with you. */
  async function answerHandback(i) {
    var it = cur(); if (!it || !it.quick) return;
    var q = typeof it.quick[i] === 'string' ? { label: it.quick[i], instr: it.quick[i] + '.' } : it.quick[i];
    var ta = $('#instr'), typed = ta ? ta.value.trim() : '';
    var text = !typed || typed === (it.instr || it.hint || '').trim() ? q.instr : q.instr + '\n' + typed;
    if (q.mine) {
      forgetEdits(it.id);
      return quickClear('Took on', 'You took “' + it.title + '” yourself. It waits in Lineup, under Yours.', function (x) { Store.mine(x.id, text); }, 'Got it, it’s with you. I kept the sources handy.');
    }
    if (ta) ta.value = text;
    await thank(1100);
    Fuzz.setMood('idle');
    await assign('Got it. Back on air.', q.set);
  }

  /* ---------- Wiring ---------- */
  function wire() {
    offSay = Fuzz.onSay(echo);
    UI.wireSources(card, cur);
    $('#focuscard').addEventListener('click', function (e) {
      var c = e.target.closest('[data-fochip]'); if (c) { var chip = Store.focusChips()[+c.dataset.fochip]; return focusOn(chip.text || chip.label, chip); }
      var n = e.target.closest('[data-fonot]'); if (n) { foNot[n.dataset.fonot] = !foNot[n.dataset.fonot]; return paintPreview(); }
      if (e.target.closest('[data-fo="skip"]')) { Store.setFocus(null, null, true); closeFocus('The usual order, then.'); }
    });
    $('#focuscard').addEventListener('submit', function (e) { e.preventDefault(); focusOn($('#fo-q').value); });
    $('#focuscard').addEventListener('input', function (e) { if (e.target.id === 'fo-q') preview(e.target.value); });
    $('#focusline').addEventListener('click', function (e) { if (e.target.closest('[data-fo="change"]') && !busy) { foAsked = false; showFocus(); } });
    $('#gband').addEventListener('click', function (e) { if (e.target.closest('[data-run="later"]')) finishLater(); });
    $('#gtray').addEventListener('click', function (e) { var c = e.target.closest('[data-run-chip]'); if (c && !c.disabled) reopenAsk(c.dataset.runChip); });
    $('#keysbtn').addEventListener('click', openKeys);
    $('#keysdlg').addEventListener('click', function (e) { if (e.target === e.currentTarget || e.target.closest('[data-close]')) e.currentTarget.close(); });
    $('#keysdlg').addEventListener('close', function () { var b = $('#keysbtn'); if (b && b.offsetParent) b.focus(); });
    onScroll = function () { var e = $('#echo'); if (e && !e.hidden && !perchHidden()) hideEcho(); };
    window.addEventListener('scroll', onScroll, { passive: true });
    card.addEventListener('input', function (e) {
      var it = cur(); if (!it) return;
      var before = e.target.id === 'revise-text' && changeText(it);
      /* Each box keeps its own text, so what you told Fuzz never turns up in the draft he brings back */
      if (e.target.id === 'instr' || e.target.id === 'note' || e.target.id === 'draft' || e.target.id === 'revise-text') edits[it.id + ':' + e.target.id] = e.target.value;
      /* A change for Fuzz turns the draft's lead into Send back to Fuzz, and clearing it turns it back */
      if (e.target.id === 'revise-text' && !scheduling && !!changeText(it) !== !!before) renderActionsArea();
      if (e.target.id === 'wait-who') edits[it.id + ':who'] = e.target.value;
      lastInput = Date.now();   /* a sign of progress, in work mode */
      if (e.target.id === 'instr' || e.target.id === 'draft' || e.target.id === 'revise-text') fit(e.target);
    });
    /* Add files: the button opens the picker, a drop lands on the task */
    card.addEventListener('change', function (e) {
      if (e.target.id === 'afile') { addFiles(e.target.files); e.target.value = ''; return; }
      var it = cur();
      if (it && e.target.dataset.ask !== undefined) edits[it.id + ':ask' + e.target.dataset.ask] = e.target.checked;
      if (it && e.target.dataset.ref !== undefined) { var rs = it.sources.filter(function (x) { return srcKey(x) === e.target.dataset.ref; })[0]; if (rs) { setRef(it, rs, e.target.checked); paintRefChips(); } }
    });
    /* A file dragged anywhere onto the screen opens the drop zone; letting go anywhere adds it to the task.
       The zone goes back to how it was once the drag is over. */
    var depth = 0;
    function hasFiles(e) { return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') > -1; }
    function zone() { var it = cur(); return it && it.kind === 'task' && !busy && !ciOpen && card.style.display !== 'none' && $('#adrop'); }
    function endDrag() {
      depth = 0; document.documentElement.classList.remove('dragging-file');
      var d = $('#adrop'); if (d) { d.classList.remove('over'); d.hidden = true; }
    }
    docDrag = {
      dragenter: function (e) {
        if (!hasFiles(e)) return;
        var d = zone(); if (!d) return;
        e.preventDefault();
        if (depth++ > 0) return;
        revealBox();   /* the drop zone is in the card's box: it opens, as E would */
        d.hidden = false; d.classList.add('over');
        document.documentElement.classList.add('dragging-file');
        d.scrollIntoView({ block: 'nearest', behavior: Fuzz.isCalm() ? 'auto' : 'smooth' });
        Fuzz.setMood('eager'); Fuzz.say('Drop it anywhere. I’ll read it with this one.', { type: false });
      },
      dragover: function (e) { if (hasFiles(e) && zone()) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } },
      dragleave: function (e) { if (hasFiles(e) && depth > 0 && --depth === 0) { endDrag(); Fuzz.setMood('idle'); } },
      drop: function (e) {
        if (!hasFiles(e) || !zone()) return;
        e.preventDefault(); endDrag();
        addFiles(e.dataTransfer.files);
      }
    };
    Object.keys(docDrag).forEach(function (n) { window.addEventListener(n, docDrag[n]); });
    card.addEventListener('keydown', ooKey);
    card.addEventListener('dragstart', ooDragStart); card.addEventListener('dragover', ooDragOver); card.addEventListener('drop', ooDrop);
    card.addEventListener('click', function (e) {
      if (e.target.closest('#adropbtn')) { $('#afile').click(); return; }
      var dv = e.target.closest('[data-dview]'); if (dv) { var di = cur(); if (di) setDraftView(di, dv.dataset.dview); return; }
      if (e.target.closest('[data-guide="skip"]')) { var gd = card.querySelector('.onb-guide'); if (gd) gd.remove(); Onboard.skipGuide(); refocus($('#ask')); return; }
      var ux = e.target.closest('[data-unref]'), ci = cur();
      if (ux && ci) {
        refs[ci.id] = (refs[ci.id] || []).filter(function (k) { return k !== ux.dataset.unref; });
        var gone = ci.sources.filter(function (s) { return srcKey(s) === ux.dataset.unref; })[0];
        if (gone) setRef(ci, gone, false);
        paintRefs(); card.querySelector('[data-act="plus"]').focus();
        return;
      }
      if (e.target.closest('[data-act="plus"]')) { plusMenu(!$('#plusmenu').hidden ? false : true); return; }
      if (e.target.closest('[data-act="upload"]')) { plusMenu(false, true); $('#afile').click(); return; }
      if (e.target.closest('[data-act="refpick"]') && ci) {
        refPick[ci.id] = !refPick[ci.id]; paintRefs();
        var first = refPick[ci.id] && card.querySelector('#refpick input'); (first || card.querySelector('[data-act="plus"]')).focus();
        return;
      }
      var sa = e.target.closest('[data-seranchor]');
      if (sa && card.contains(sa)) { sa.setAttribute('aria-pressed', String(sa.getAttribute('aria-pressed') !== 'true')); return; }
      var fp = e.target.closest('[data-fupick]');
      if (fp && card.contains(fp)) {   /* the follow-up: open one line's choices */
        var fmenu = fp.parentNode.querySelector('.fu-menu'), opening = fmenu.hidden;
        card.querySelectorAll('.fu-menu').forEach(function (x) { x.hidden = true; });
        card.querySelectorAll('[data-fupick]').forEach(function (x) { x.setAttribute('aria-expanded', 'false'); });
        fmenu.hidden = !opening; fp.setAttribute('aria-expanded', String(opening));
        if (opening) { var ft = fp.parentNode.querySelector('.fu-t').lastChild.textContent; Fuzz.say('What happened with ' + ft.charAt(0).toLowerCase() + ft.slice(1).replace(/[?.]$/, '') + '?', { type: false }); var f1 = fmenu.querySelector('.on') || fmenu.querySelector('button'); if (f1) f1.focus(); }
        return;
      }
      var fs = e.target.closest('[data-fuset]');
      if (fs && card.contains(fs)) {
        var fi = cur(), fref = fs.dataset.fuset, fk = fs.dataset.pick, ffirst = (fi.payload || {}).first || 'them';
        var frow = ((fi.payload || {}).rows || []).filter(function (r) { return r.ref === fref; })[0] || {};
        (fuPicks[fi.cardId] = fuPicks[fi.cardId] || {})[fref] = fk;
        card.querySelector('.fu-list').outerHTML = fuListHTML(fi);
        var back = card.querySelector('[data-fupick="' + fref + '"]'); if (back) back.focus();
        var ftt = frow.title ? (frow.title.charAt(0).toLowerCase() + frow.title.slice(1)).replace(/[?.!:]+$/, '') : 'it';
        Fuzz.say({ covered: 'Got it: covered.', done: 'Got it: done.', next: 'Got it: it stays for next time.', let_go: 'Got it: let it go.',
          not_yet: 'Got it: not yet. It stays open.', owe: 'Got it: you owe ' + ffirst + ' ' + ftt + '. It goes in your queue.', wait: 'Got it: you’re waiting on ' + ffirst + ' for ' + ftt + '. I’ll check back.' }[fk], { type: false });
        return;
      }
      var oof = e.target.closest('[data-oofound]');
      if (oof && card.contains(oof)) {   /* the 1:1 card: keep or skip one Fuzz found */
        var fli = oof.closest('li'), fit = cur(), fpay = (fit && fit.payload) || {}, ft = fli ? fli.querySelector('.oo-t').firstChild.textContent : '', keep = oof.dataset.keep === '1';
        if (fli) fli.classList.add('oo-gone');
        Store.thingsFound(fpay.person_id, oof.dataset.oofound, keep, (keep ? 'Kept for ' + (fpay.first || 'them') + ': ' : 'Skipped: ') + ft)
          .then(function () { Fuzz.say(keep ? 'Kept. It’s on the list to discuss.' : 'Skipped.', { type: false }); }, function (er) { if (fli) fli.classList.remove('oo-gone'); Fuzz.say(er.message, { type: false }); });
        return;
      }
      var oolg = e.target.closest('[data-oolg]');
      if (oolg && card.contains(oolg)) {   /* the 1:1 card: let one go */
        var oli = oolg.closest('li'); if (oli) oli.classList.add('oo-gone');
        Store.thingsAction(+oolg.dataset.oolg, 'let_go', {}, 'Let go: ' + (oli ? oli.querySelector('.oo-t').textContent : '')).then(function () { Fuzz.say('Let go. It’s in the history on their page.', { type: false }); }, function (er) { Fuzz.say(er.message, { type: false }); });
        return;
      }
      var dv = e.target.closest('[data-dv]');
      if (dv && card.contains(dv)) {
        var dit = cur(), dopt = dv.dataset.dv, dval = dv.dataset.why ? { why: dv.dataset.why } : dvValue(dit, dopt, dv);
        /* no calendar tool: approving the plan downloads it as a calendar file (a Triage habit is one repeating event) */
        if (dit && dit.rhythm && dit.cardKind === 'rhythm_plan' && dopt !== 'skip' && (dit.payload || {}).via === 'file' && window.Ics) Ics.download(Ics.forSlots((dit.payload || {}).slots, (dit.payload || {}).skipped), 'Fuzz Focus time.ics', { name: 'Focus time' });
        if (dit && dit.oneOnOne) { answerOneOnOne(dit, dopt); return; }
        if (dopt === 'define' && !dval) { var dd = $('#mem-def'); if (dd) dd.focus(); Fuzz.say('What does it mean? A few words is plenty.', { type: false }); return; }
        if (dopt === 'neither' && !dval) { var dn = $('#mem-neither'); if (dn) dn.focus(); Fuzz.say('What is it, then? Type it in and press Neither again.', { type: false }); return; }
        /* Something was off, with its list still folded: open it first, so you can say what */
        var dso = card.querySelector('.spot-off');
        if (dopt === 'off' && dso && !dso.open && !(dval.what || []).length && !dval.note) { dso.open = true; var dcb = dso.querySelector('input'); if (dcb) dcb.focus(); Fuzz.say('What was off? Tick it, then press Something was off again.', { type: false }); return; }
        if (dopt === 'track' && !(dval.title || '').trim()) { var dtl = $('#dv-title'); if (dtl) dtl.focus(); Fuzz.say('Give it a name first.', { type: false }); return; }
        if (dopt === 'track' && dval.checked_by === 'fuzz' && !(dval.done_when || '').trim()) { var ddw = $('#dv-dw'); if (ddw) ddw.focus(); Fuzz.say('How will we know it’s done? Or tick the box and you check it.', { type: false }); return; }
        if (dopt === 'track' && !(dval.done_when || '').trim()) dval.done_when = 'You say it’s done';
        moment(function () { return quickClear('Answered:', (DV_LABEL[dopt] || dopt) + ': “' + (dit.title || '') + '”.', function (i) { Store.answerCard(i.id, dopt, dval); }, saidTo(dit, dopt), dopt === 'not_sure' || dopt === 'later' ? 'idle' : 'happy'); });
        return;
      }
      var t = e.target.closest('[data-act],[data-when],[data-tab],[data-quick],[data-sched],[data-who],[data-savewho],[data-book]');
      if (!t || !card.contains(t)) return;
      if (t.dataset.who) { waitOn(t.dataset.who); return; }
      if (t.dataset.savewho) { askingWho = false; moment(function () { return saveFor(t.dataset.savewho); }); return; }
      if (t.dataset.tab) { showTab(t.dataset.tab); return; }
      if (t.dataset.book !== undefined) {
        var bit = cur(), bopt = Store.bookOptions(bit)[parseInt(t.dataset.book, 10)];
        if (bopt) moment(function () { booking = false; return quickClear('Booked time for', 'Booked ' + bopt.label + ' for “' + bit.title + '”. It opens first in the list then.', function (i) { Store.book(i.id, bopt); }, 'Booked. I’ll have it ready for you then.'); });
        return;
      }
      if (t.dataset.when !== undefined) { if (schedResolve) schedResolve(parseInt(t.dataset.when, 10)); return; }
      if (t.dataset.sched) {
        if (t.dataset.sched === 'cancel') { if (schedResolve) schedResolve(-1); }
        else if (t.dataset.sched === 'back') { if (schedResolve) schedResolve(-2); }
        /* More times redraws the tiles, but an exact-time picker you have open stays open, with what you set in it */
        else if (t.dataset.sched === 'more') {
          var openEx = $('#exact'); if (openEx && openEx.hidden) openEx = null;
          schedMore = true; renderCardKeep();
          if (openEx) { $('#exact').replaceWith(openEx); var xt = card.querySelector('[data-sched="exact"]'); if (xt) xt.setAttribute('aria-expanded', 'true'); }
          var nx = card.querySelectorAll('[data-when]')[3]; if (nx) nx.focus(); }
        /* The exact-time picker (js/exact-picker.js): drawn fresh each time it opens, so its defaults use the time now */
        else if (t.dataset.sched === 'exact') { var ex = $('#exact'); ex.hidden = !ex.hidden; t.setAttribute('aria-expanded', String(!ex.hidden)); if (!ex.hidden) { exactPicker = ExactPicker.mount(ex); exactPicker.focus(); } }
        else if (t.dataset.sched === 'exact-go') {
          if (!exactPicker) return;
          var when = exactPicker.at();
          if (exactPicker.past()) { Fuzz.say('That time has already gone by. Pick a later one?', { type: false }); return; }
          exactOpt = Sched.exact(when);
          if (schedResolve) schedResolve(99);
        }
        return;
      }
      if (t.dataset.quick !== undefined) { moment(function () { return answerHandback(parseInt(t.dataset.quick, 10)); }); return; }
      var a = t.dataset.act;
      if (a === 'more') {
        var m = $('#' + (t.dataset.menu || 'moremenu')), open = m.hidden;
        closeMenus(); m.hidden = !open; t.setAttribute('aria-expanded', String(open));
        if (open) { var first = m.querySelector('button'); if (first) first.focus(); }
        return;
      }
      closeMenus();
      if (a === 'tellfuzz') { openBox(); Fuzz.setMood('eager'); Fuzz.say($('#revise-text') ? 'What should I change?' : 'Go ahead, I’m listening. ⌘ Enter hands it over.', { type: false }); return; }
      if (a === 'assign') {
        /* On a card with answers and nothing typed, handing it over means "you choose": Fuzz goes with his pick (rule 16) */
        var hb = cur(), pickAt = hb && answersOnTask(hb) && !hb.result && !pendingNote(hb) ? hb.quick.findIndex(function (q) { return !q.mine; }) : -1;
        moment(function () { return pickAt > -1 ? answerHandback(pickAt) : assign(); });
      }
      else if (a === 'done') moment(done);
      else if (a === 'claude') moment(inClaude);
      else if (a === 'schedule') moment(schedule);
      else if (a === 'park') moment(function () { return quickClear('Parked', 'Parked “' + cur().title + '”. Find it in Lineup, under Parked.', function (i) { Store.park(i.id); }, 'Parked. No date, no pressure.'); });
      else if (a === 'waiting') { askingWho = true; renderCardKeep(); var wi = $('#wait-who'); if (wi) wi.focus(); Fuzz.setMood('eager'); Fuzz.say('Who are you waiting on?', { type: false }); }
      else if (a === 'book') { booking = true; pausing = false; wayOpen = false; renderCardKeep(); var bh = $('#book-h'); if (bh) bh.focus(); Fuzz.setMood('eager'); Fuzz.say('When will you do it? I’ll hold the time.', { type: false }); }
      else if (a === 'book-cancel') { booking = false; renderCardKeep(); Fuzz.setMood('idle'); }
      else if (a === 'serline') { var si = cur(); if (si && si.series && window.SeriesView) SeriesView.open(si.series.id, t); }
      else if (a === 'seriessheet') { var ss = cur(); if (ss && window.SeriesView) SeriesView.open((ss.payload || {}).series_id, t); }
      else if (a === 'forline') { var fi = cur(); if (fi && fi.deliverable && window.TasksView && TasksView.openDeliverable) TasksView.openDeliverable(fi.deliverable.id, t); }
      else if (a === 'keepgoing') moment(function () { return quickClear('Kept going on', 'Kept going: the block runs on a little, if your calendar is free.', function (i) { Store.keepGoing(i.id); }, 'Nice. I’ll stretch the block.'); });
      else if (a === 'hold-later') moment(function () { return quickClear('Not now:', 'Fuzz asks again about the hold for “' + cur().title + '”.', function (i) { Store.answerHold(i.id, 'later'); }, 'Okay, I’ll ask again. Nothing changed on your calendar.', 'idle'); });
      else if (a === 'hold-approve' || a === 'hold-always' || a === 'hold-skip') moment(function () {
        var opt = { 'hold-approve': 'approve', 'hold-always': 'always_allow', 'hold-skip': 'skip' }[a], hit = cur();
        return quickClear(opt === 'skip' ? 'No calendar change for' : 'Calendar hold for', opt === 'skip' ? 'No change to your calendar for “' + hit.title + '”.' : 'Fuzz will update your calendar for “' + hit.title + '”.', function (i) { Store.answerHold(i.id, opt); }, opt === 'skip' ? 'Okay, I’ll leave your calendar alone.' : 'On it. Your calendar, your events: I only touch the hold.');
      });
      else if (a === 'startfocus') { var sf = cur(); if (sf && window.DeepWork) DeepWork.start(sf.id); }
      else if (a === 'pause') { pausing = true; renderCardKeep(); var pq = $('#pause-q'); if (pq) pq.focus(); }
      else if (a === 'pause-cancel') { pausing = false; renderCardKeep(); }
      else if (a === 'afterothers' || a === 'way-notnow') moment(function () { wayOpen = false; return quickClear('After the others:', 'After the others: “' + cur().title + '” waits until the rest are sorted. No penalty.', function (i) { Store.afterOthers(i.id); }, 'Sure. After the others.'); });
      else if (a === 'helpstart') moment(function () { return quickClear('Working out the first step for', 'Fuzz is working out what this needs and the smallest first step. It comes back to you with one question if anything is still unclear.', function (i) { Store.unclear(i.id); }, 'On it. I’ll find the first step.'); });
      else if (a === 'way-big') { wayOpen = false; var wb = cur(); if (wb) wb.forceBig = true; renderCardKeep(); }
      else if (a === 'way-decide') moment(function () { wayOpen = false; return quickClear('Asked Fuzz to lay out the options for', 'Fuzz lays out the options with one it suggests. The card comes back right after this one.', function (i) { Store.decideFor(i.id); }, 'I’ll lay the options out, with my pick.'); });
      else if (a === 'way-draft') moment(function () { wayOpen = false; return quickClear('Fuzz is drafting', 'Fuzz drafts it. It comes to you for your OK before anything is sent.', function (i) { Store.draftIt(i.id); }, 'Leave it with me. I’ll draft it for your OK.'); });
      else if (a === 'way-dismiss') { wayOpen = false; renderCardKeep(); Fuzz.setMood('idle'); }
      else if (a === 'wait-cancel') { askingWho = false; renderCardKeep(); Fuzz.setMood('idle'); var mb2 = $('.more-btn'); if (mb2) mb2.focus(); }
      else if (a === 'gotit') { var gi = cur(); sendNote(gi); Store.gotIt(gi.id); renderCard(cur()); refocus(landing()); Fuzz.setMood('happy'); Fuzz.pAnim('hop'); Fuzz.say('Nice. What should happen to it now?', { type: false }); }
      else if (a === 'nudge') moment(function () { return quickClear('Nudging ' + (cur().waitingOn || 'them') + ' about', 'Fuzz is drafting a nudge. It comes to you for your OK before anything is sent.', function (i) { Store.nudgeThem(i.id); }, 'On it. I’ll draft something friendly.'); });
      else if (a === 'keepwaiting') moment(function () { return quickClear('Still waiting on ' + (cur().waitingOn || 'them') + ':', 'Still waiting. Fuzz checks back in a few days.', function (i) { Store.keepWaiting(i.id); }, 'Okay, I’ll check back later.'); });
      else if (a === 'theirs') moment(function () { return quickClear('Not yours:', 'Off your list as someone else’s. Find it in Lineup, under Finished.', function (i) { Store.theirs(i.id); }, 'Not yours. I’ll leave it with them.'); });
      else if (a === 'savefor') { var who = t.getAttribute('data-person'); if (who) moment(function () { return saveFor(who); }); else { askingWho = 'savefor'; renderCardKeep(); refocus($('#save-h')); } }
      else if (a === 'letgo') moment(function () { return quickClear('Let go of', 'Let go. You can bring it back from Let go.', function (i) { Store.letGo(i.id); }, 'Let go. That one’s off your plate.', 'sleepy'); });
      else if (a === 'keepparked') moment(function () { return quickClear('Kept parked', 'Kept “' + cur().title + '” parked. Fuzz won’t ask again for a few weeks.', function (i) { Store.keepParked(i.id); }, 'Kept. It stays parked, no pressure.'); });
      else if (a === 'clarify') { var ci = cur(); sendNote(ci); Store.clarify(ci.id); renderCard(cur()); refocus(landing()); Fuzz.setMood('eager'); Fuzz.pAnim('hop'); Fuzz.say('Back on your list. What should happen to it?', { type: false }); }
      else if (a === 'stillmatters') { var si = cur(); sendNote(si); Store.stillMatters(si.id); renderCard(cur()); refocus(landing()); Fuzz.setMood('eager'); Fuzz.pAnim('hop'); Fuzz.say('Okay. What should happen to it now?', { type: false }); }
      else if (a === 'keep') { sendNote(cur()); keptStale[cur().id] = true; renderCard(cur()); refocus(landing()); Fuzz.setMood('happy'); Fuzz.pAnim('hop'); Fuzz.say('Kept. It stays on your list.', { type: false }); setTimeout(function () { if (alive && Fuzz.mood() === 'happy') Fuzz.setMood('idle'); }, 1500); }
      else if (a === 'send') moment(sendDraft);
      else if (a === 'sentself') moment(done);
      else if (a === 'notnow') moment(schedule);
      else if (a === 'ent-primary') moment(function () { return answerEntity('primary'); });
      else if (a === 'ent-secondary') moment(function () { return answerEntity('secondary'); });
      else if (a === 'ent-third') moment(function () { return answerEntity('third'); });
      else if (a === 'ent-later') moment(entityLater);
      else if (a === 'group') openGroup(t);
      else if (a === 'joinreply') moment(function () { return quickClear('Added to the reply:', 'Added “' + cur().title + '” to the reply. Fuzz rewrites it to cover this too, and it comes back for your OK.', function (i) { Store.joinReply(i.id); }, 'Got it. I’ll fold it into the reply.'); });
    });
    docClick = function (e) {
      if (root) closeMenus(e.target.closest && e.target.closest('.split'));
      var pm = root && root.querySelector('#plusmenu');
      if (pm && !pm.hidden && !e.target.closest('.plus')) { pm.hidden = true; root.querySelector('[data-act="plus"]').setAttribute('aria-expanded', 'false'); }
    };
    document.addEventListener('click', docClick);
    card.addEventListener('keydown', function (e) {
      /* Tabs: arrow keys move between them, as a tablist should */
      var tb = e.target.closest('[role="tab"]');
      if (tb && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(e.key) > -1) {
        var all = [].slice.call(card.querySelectorAll('[role="tab"]')), i = all.indexOf(tb), n = all.length;
        i = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + n) % n;
        e.preventDefault(); showTab(all[i].dataset.tab);
      }
    });

    /* Keys, from anywhere on Triage that isn't a text field. Letters are the moves on a task card
       (A assign, D done, S schedule, P park, W waiting, X not mine; K keep and L let go on a stale card). Numbers pick
       from whatever choice is on screen: a time while scheduling, an answer on an entity or duplicate
       card, a quick answer on a handback, a mood (then a follow-up) on a check-in. Escape backs out. */
    docKey = function (e) {
      /* ⌘ Enter in the change box sends the draft back */
      if (alive && !busy && e.key === 'Enter' && (e.metaKey || e.ctrlKey) && e.target && e.target.id === 'revise-text' && card.contains(e.target)) {
        e.preventDefault(); if (e.target.value.trim()) moment(sendDraft); return;
      }
      /* ⌘ Enter on a card you fill in sends it in: the filled button, from any field */
      if (alive && !busy && e.key === 'Enter' && (e.metaKey || e.ctrlKey) && card.style.display !== 'none' && !taskButtons(cur())) {
        var send = e.target && (card.contains(e.target) || e.target === document.body) && card.querySelector('.card-actions > .primary, .card-actions > .split > .primary');
        if (send) { e.preventDefault(); send.click(); return; }
        if (e.target && e.target.id === 'note') { e.preventDefault(); closeBox(); $('#ask').focus({ preventScroll: true }); Fuzz.say('Kept your note. Pick an answer, and it goes along.', { type: false }); return; }
      }
      /* ⌘ Enter in the box hands it to Fuzz with what you wrote */
      if (alive && !busy && e.key === 'Enter' && (e.metaKey || e.ctrlKey) && e.target && e.target.id === 'instr' && card.contains(e.target)) {
        if (!card.querySelector('[data-act="assign"]')) {   /* this card can't hand it over: keep the note for your choice */
          e.preventDefault(); closeBox(); $('#ask').focus({ preventScroll: true });
          Fuzz.say('Kept your note. Pick what to do, and it goes along.', { type: false }); return;
        }
        if (!e.target.value.trim()) { Fuzz.say('What should I do? A few words is plenty.', { type: false }); return; }
        e.preventDefault(); moment(function () { return assign(); }); return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || !alive) return;
      var t = e.target;
      /* Escape stops dictating first, keeping what was heard */
      if (e.key === 'Escape' && Dictate.active()) { e.preventDefault(); Dictate.stop(); return; }
      /* Escape leaves the card's box, so the number keys work again */
      if (e.key === 'Escape' && t && t.id === 'revise-text' && card.contains(t)) {
        e.preventDefault(); closeBox(); $('#ask').focus({ preventScroll: true });
        Fuzz.say(t.value.trim() ? 'Kept it. Keys are back.' : 'Keys are back.', { type: false });
        return;
      }
      if (e.key === 'Escape' && t && (t.id === 'instr' || t.id === 'note') && card.contains(t)) {
        e.preventDefault();
        var kept = t.value.trim() && t.value.trim() !== (cur() && (cur().instr || cur().hint) || '').trim();
        closeBox();
        $('#ask').focus({ preventScroll: true });
        Fuzz.say(kept ? 'Kept it. Keys are back.' : 'Keys are back.', { type: false });
        return;
      }
      if (e.key === 'Escape' && t && (t.id === 'sc-note' || t.id === 'ci-note')) {
        e.preventDefault(); asideShow(t.id.slice(0, 2), false);
        Fuzz.say(t.value.trim() ? 'Kept it. It goes along with whatever you press.' : 'Keys are back.', { type: false }); return;
      }
      /* Escape folds the stray-thought box away, keeping what you typed */
      if (e.key === 'Escape' && t && t.id === 'parktext') { e.preventDefault(); $('#parkbtn').click(); return; }
      /* Escape on a setup or question card, even from its time pickers: back out, or Not now */
      if (e.key === 'Escape' && scOpen && t && $('#setupcard').contains(t)) { e.preventDefault(); setupAnswer(scState && scState.step === 'other' ? 'back' : 'later'); return; }
      if (e.key === 'Escape' && t && t.id === 'fo-q') { e.preventDefault(); Store.setFocus(null, null, true); closeFocus('The usual order, then.'); return; }
      if (e.key === 'Escape' && t && t.id === 'pause-q') { e.preventDefault(); card.querySelector('[data-act="pause-cancel"]').click(); return; }
      if (e.key === 'Escape' && (booking || wayOpen) && card.style.display !== 'none') { var bx = card.querySelector('[data-act="book-cancel"], [data-act="way-dismiss"]'); if (bx) { e.preventDefault(); bx.click(); return; } }
      if (e.key === 'Escape' && t && t.id === 'wait-who') { e.preventDefault(); card.querySelector('[data-act="wait-cancel"]').click(); return; }
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (t && t.closest && t.closest('dialog, [role="dialog"]')) return;
      if (e.key === '?') { e.preventDefault(); openKeys(); return; }
      if (foOpen) {
        if (e.key === 'Escape') { e.preventDefault(); Store.setFocus(null, null, true); closeFocus('The usual order, then.'); }
        else if (/^[1-9]$/.test(e.key)) { var fb = $('#focuscard').querySelectorAll('[data-fochip]')[+e.key - 1]; if (fb) { e.preventDefault(); fb.click(); } }
        return;
      }
      if (e.key.toLowerCase() === 'f' && !ciOpen && !scOpen && !busy) { e.preventDefault(); foAsked = false; showFocus(); return; }
      /* T parks a stray thought from any card without leaving it */
      if (e.key.toLowerCase() === 't' && !ciOpen) { e.preventDefault(); if ($('#parkform').hidden) $('#parkbtn').click(); else $('#parktext').focus(); return; }
      var pm = $('#plusmenu');
      if (e.key === 'Escape' && pm && !pm.hidden) { e.preventDefault(); plusMenu(false); return; }
      var mm = root && root.querySelector('.split .menu:not([hidden])');
      if (e.key === 'Escape' && mm) { e.preventDefault(); var mb = mm.parentNode.querySelector('.more-btn'); closeMenus(); if (mb) mb.focus(); return; }
      var k = e.key.toLowerCase(), n = /^[1-9]$/.test(e.key) ? parseInt(e.key, 10) - 1 : -1, b = null;
      /* A setup card: its buttons take Enter, and Escape is Not now */
      if ((scOpen || ciOpen) && k === 'e') { var ak = scOpen ? 'sc' : 'ci'; if (root.querySelector('[data-aside="' + ak + '"]')) { e.preventDefault(); asideShow(ak, true); } return; }
      if (scOpen) {
        if (k === 'escape' || k === 's') { e.preventDefault(); setupAnswer(scState && scState.step === 'other' ? 'back' : 'later'); }
        else if (n > -1 && !(t && t.tagName === 'SELECT')) { var hq = $('#setupcard').querySelector('[data-num="' + (n + 1) + '"]'); if (hq) { e.preventDefault(); hq.click(); } }
        else if (k === 'enter' && !(t && t.closest && t.closest('button, a, summary'))) { var pb = $('#setupcard .primary'); if (pb) { e.preventDefault(); pb.click(); } }
        return;
      }
      if (ciOpen) {
        if (!$('#ci-break').hidden) return; /* "I'm back" has focus; Enter presses it */
        if (n > -1) b = $('#ci-moods').hidden ? null : $('#ci-moods').querySelectorAll('.mood')[n];
        else if (k === 'escape' || k === 's') b = $('#ci-actions [data-key="s"]');
        else if (k === 'enter' && !(t && t.closest && t.closest('button, a'))) b = $('#ci-actions .primary');
      } else if (card.style.display === 'none') {
        return;
      } else if (booking) {
        if (n > -1) b = card.querySelectorAll('[data-book]')[n];
      } else if (scheduling) {
        if (n > -1) b = card.querySelectorAll('.when-grid .when')[n];
        else if (k === 'm') b = card.querySelector('[data-sched="more"]');
        else if (k === 'escape') b = card.querySelector('[data-sched="cancel"]');
      } else if (askingWho) {
        if (n > -1) b = card.querySelectorAll('[data-who], [data-savewho]')[n];
        else if (k === 'escape') b = card.querySelector('[data-act="wait-cancel"]');
      } else if (k === 'i' && $('#details')) {
        e.preventDefault(); var dd = $('#details'); dd.open = !dd.open; return;
      } else if (k === 'e' && theBox()) {
        /* Tell Fuzz: into the card's box. Esc leaves it with what you wrote, and the keys work again. */
        if (openBox()) e.preventDefault();
        return;
      } else if (n > -1) {
        /* A number is an answer in the answer area, and nothing else (rule 4) */
        b = card.querySelector('.card-answers [data-num="' + (n + 1) + '"]');
      } else if (k === 'escape' && wayOpen) {
        b = card.querySelector('[data-act="way-dismiss"]');
      } else {
        /* A letter is the verb that wears it on this card, menu items too, closed or open (rule 3) */
        b = card.querySelector('.card-actions [data-key="' + (/^[a-z]$/.test(k) ? k : '-') + '"]');
      }
      if (!b || b.disabled) return;
      e.preventDefault(); b.click();
    };
    document.addEventListener('keydown', docKey);

    /* Dictation into the box for Fuzz (dictate.js): the mic by each box, or hold Alt (Option) + Space for
       the box you're in, else the one on the card (what to change, once you've asked for a change). */
    var DICT = ['instr', 'note', 'revise-text'];
    function dictOpts() {
      return { done: 'Got it. Change anything, then pick what to do.', onChange: function (on) {
        var f = Dictate.field(), b = f && root && root.querySelector('[data-dictate="' + f.id + '"]');
        root && root.querySelectorAll('[data-dictate]').forEach(function (x) { x.setAttribute('aria-pressed', 'false'); });
        if (on && b) b.setAttribute('aria-pressed', 'true');
      } };
    }
    function dictTarget() {
      if (!alive || ciOpen || card.style.display === 'none' || scheduling) return null;
      var a = document.activeElement;
      if (a && DICT.indexOf(a.id) > -1 && root.contains(a)) return a;
      return theBox();
    }
    card.addEventListener('click', function (e) {
      var b = e.target.closest('[data-dictate]'); if (!b) return;
      if (Dictate.active()) Dictate.stop(); else Dictate.start($('#' + b.dataset.dictate), dictOpts());
    });
    unhold = Dictate.hold(dictTarget, dictOpts);

    card.addEventListener('submit', function (e) {
      if (e.target.id === 'wait-form') { e.preventDefault(); waitOn($('#wait-who').value); return; }
      if (e.target.id === 'pause-form') { e.preventDefault(); var note = $('#pause-q').value; pausing = false; moment(function () { return quickClear('Paused', 'Paused “' + cur().title + '”. It’s back in the list' + (note.trim() ? ', with where you left off.' : '.'), function (i) { Store.pause(i.id, note); }, 'Paused. It’ll be here when you’re back to it.'); }); return; }
      if (e.target.id === 'oo-add') {   /* the 1:1 card: one more to discuss */
        e.preventDefault();
        var oi = $('#oo-add-t'), ot = oi.value.trim(), opid = e.target.dataset.pid; if (!ot || !opid) return;
        oi.value = '';
        Store.thingsAdd(+opid, { title: ot }, 'Added to discuss: ' + ot).then(function () { Fuzz.say('Added. It’s on the list for today.', { type: false }); }, function (er) { oi.value = ot; Fuzz.say(er.message, { type: false }); });
        return;
      }
    });

    $('#dropbtn').addEventListener('click', function () {
      var di = cur();
      /* a deliverable card has no task to drop: dismissing it is "Not sure yet" (or "Not now"), asked again later */
      if (di && !taskButtons(di)) {   /* a hold, a question about a task, or a card with no task: it waits, nothing is decided */
        var later = wayOut(di).dv;
        moment(function () { return quickClear('Not now:', 'Nothing decided. Fuzz asks again tomorrow.', function (i) { if (i.cardKind === 'hold') Store.answerHold(i.id, later); else if (i.kind === 'deliv' || i.cardKind === 'part_of') Store.answerCard(i.id, later); else Store.toBack(i.id); }, saidTo(di, later), 'idle'); });
        return;
      }
      moment(function () { return quickClear(cur().kind === 'task' ? 'Dropped' : 'Dismissed', 'Dropped. Undo if that was a slip.', function (i) { if (i.kind === 'task') Store.drop(i.id); else Store.resolve(i.id, 'dismissed'); }, 'Dropped. One less thing.', 'idle'); });
    });
    $('#parkbtn').addEventListener('click', function (e) {
      var f = $('#parkform'); f.hidden = !f.hidden; e.currentTarget.setAttribute('aria-expanded', String(!f.hidden));
      if (!f.hidden) $('#parktext').focus(); else e.currentTarget.focus();
    });
    $('#parkform').addEventListener('submit', function (e) {
      e.preventDefault();
      var inp = $('#parktext'), v = inp.value.trim(); if (!v) return;
      Store.parkThought(v); inp.value = ''; $('#parkform').hidden = true; $('#parkbtn').setAttribute('aria-expanded', 'false');
      if (!busy) { Fuzz.pAnim('hop'); Fuzz.say('Parked. Back to what you were doing.', { type: false }); }
      $('#parkbtn').focus();
    });
    $('#setupcard').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b || !scOpen) return;
      if (b.dataset.asideopen !== undefined) { asideShow('sc', true); return; }
      if (b.dataset.scTheme) { App.setTheme(b.dataset.scTheme); $('#setupcard').querySelectorAll('[data-sc-theme]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); }); return; }
      if (b.dataset.sc) setupAnswer(b.dataset.sc);
    });
    stack.addEventListener('input', function (e) { if (e.target.id === 'sc-note' || e.target.id === 'ci-note') asideText[e.target.id.slice(0, 2)] = e.target.value; });
    $('#checkin').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.dataset.asideopen !== undefined) { asideShow('ci', true); return; }
      if (b.dataset.pick) ciPick(b.dataset.pick); else if (b.dataset.ci) ciAction(b.dataset.ci);
    });
    /* After "I've done the important stuff": one more card, whenever you want it */
    stack.addEventListener('click', function (e) {
      if (e.target.closest('[data-wrap]')) { wrapMore(); return; }   /* a long session's smaller cards, after all */
      var b = e.target.closest('[data-rest]'); if (!b) return;
      rested = false; var old = stack.querySelector('.empty'); if (old) old.remove();
      Fuzz.setMood('idle'); showNext();
    });

    /* Mood lab */
    root.querySelectorAll('[data-demo]').forEach(function (b) {
      b.addEventListener('click', function () {
        if (busy) return;
        var k = b.dataset.demo, v = b.dataset.v;
        if (k === 'mood') {
          clearTimeout(rushTimer);
          if (v === 'bored') { Fuzz.startBored(); return; }
          Fuzz.newTok(); Fuzz.setMood(v); Fuzz.say('Mood: ' + b.textContent.toLowerCase() + '.', { type: false });
          if (v === 'puzzled') Fuzz.hearts('?', 'var(--wait)', 3);
          if (v === 'grateful') Fuzz.hearts();
          if (['chill', 'bored', 'sleepy', 'stare', 'caring'].indexOf(v) < 0) setTimeout(function () { if (alive && Fuzz.mood() === v) Fuzz.setMood('idle'); }, 6000);
        } else if (k === 'rush') {
          Fuzz.newTok(); Fuzz.setMood('rushed'); Fuzz.setUrgency(v); Fuzz.setOsd(['', '3h 10m', '1:42', '0:12'][v]); Fuzz.flash();
          Fuzz.say(['', 'Due later today. I’ll keep an eye on the clock.', 'Due in under 2 hours. Let’s move.', 'Only 12 seconds! Assign me and I’ll start right now.'][v], { type: false });
          setTimeout(function () { if (alive && Fuzz.mood() === 'rushed') Fuzz.setMood('idle'); }, 6000);
        } else if (k === 'fx') {
          if (v.indexOf('p:') === 0) Fuzz.pAnim(v.slice(2));
          else if (v.indexOf('f:') === 0) Fuzz.fxOn(v.slice(2), 1300);
          else if (v === 'confetti') Fuzz.confetti(card.style.display === 'none' ? stack : card);
          else if (v === 'hearts') Fuzz.hearts();
          else if (v === 'checkin') showCheckin(true);
        } else if (k === 'say') {
          Fuzz.newTok(); Fuzz.say('Short and sweet.', { type: false });
        }
      });
    });
  }

  /* For tests: as if this triage session started `mins` minutes ago */
  V.sessionStartedAgo = function (mins) { trStart = Date.now() - mins * 60000; trLeft = 0; wrapAll = false; wrapSaid = false; };
  /* The card on screen, for the feedback button (js/feedback.js): its kind and card kind, never its text */
  V.shown = function () {
    if (!alive || !card || !shownCard || card.style.display === 'none' || ciOpen) return null;
    var it = Store.item(shownCard.id);
    return it ? { id: it.id, kind: it.kind, cardKind: it.cardKind || null } : null;
  };
  window.TriageView = V;
})();
