/* The onboarding (docs/onboarding.md, docs/onboarding-flow.md): from nothing to a first real decision, in one short sitting.

   The steps, their order and when each applies are the core's: core/fuzz/sitting.py STEPS (intro, form, ask, hours,
   triage_time, calendar, booked, dump, review, wait, first_cards, tour, sources, then done). This file paints them.

   It's a page (#/welcome) for the steps that are Fuzz talking, and the app's own screens (Triage, New, the Guide) for the
   steps that are doing. The header, Settings included, stays hidden through intro and form.
   Where you are is worked out by the core (core/fuzz/sitting.py) from what has happened, so closing the page at any step
   comes back to it, and Undo rewinds it. This page never says which step is next: it acks the steps where Fuzz only
   talks (ack), re-reads GET /onboarding when something changes (refresh), and goes wherever that says (arrive). The view
   carries the step's route and what it hides (st.at). In the demo there is no core, so the sitting is DEMO_STEPS (no
   Triage time, no Dump mode, no sources) and keeps its place in this browser.

   After it: the later tips (Onboard.tip), each said once at the moment it fits, and the setup cards (Onboard.setupCard),
   one at a time, after real work. Every line follows docs/fuzz-tone.md. */
(function () {
  var esc = UI.esc;
  var LOCAL = 'fuzz.onboarding.v1';
  var st = null, root = null, ticker = 0, unsub = null, finishing = false, pendingItem = null, guidedId = null;
  var apps = null, hours = null, appState = {}, chosen = null, formName = '';
  var setupShown = false, quietUntil = 0, cal = { busy: false, note: '' }, pointTimer = 0;

  var GET_APP = {
    'claude-code': 'https://claude.com/product/claude-code',
    copilot: 'https://github.com/features/copilot/cli'
  };

  /* ---------- Where you are ---------- */
  function blank() { return { step: 'intro', done: false, task_id: null, task_ids: [], tips: [], setup: {}, needed: false, setup_card: null, know_card: null, triage: null, dump: null }; }
  function loadLocal() { try { return Object.assign(blank(), JSON.parse(localStorage.getItem(LOCAL) || 'null') || { done: true }); } catch (e) { return Object.assign(blank(), { done: true }); } }
  function saveLocal() { try { localStorage.setItem(LOCAL, JSON.stringify(st)); } catch (e) {} }
  function load() {
    if (!Live.on()) { st = loadLocal(); st.needed = !st.done; demoAt(); return Promise.resolve(st); }
    return Live.onboarding().then(function (r) { st = r; hours = r.hours || hours; return st; });
  }
  /* Saves a change; the screen goes on at once, whatever the core says */
  function save(patch) {
    if (!st) st = blank();
    if (!Live.on()) {
      Object.keys(patch).forEach(function (k) {
        if (k === 'tips') st.tips = uniq(st.tips.concat(patch.tips));
        else if (k === 'again') Object.assign(st, { step: 'intro', done: false, task_id: null, tips: [] });
        else if (k === 'skipped') { st.skipped = true; st.done = true; st.step = 'done'; }
        else if (k === 'reveal') return;   /* js/reveal.js has already merged it into st.reveal */
        else st[k] = patch[k];
      });
      if (patch.done) st.step = 'done';
      st.needed = !st.done;
      demoAt();
      saveLocal();
      return Promise.resolve(st);
    }
    if (patch.tips) st.tips = uniq(st.tips.concat(patch.tips));
    if (patch.done || patch.skipped) { st.done = true; st.step = 'done'; }
    saves++;
    /* A save made in passing (a tip, the reveal's record) can come back with a step the core has since moved to: go there, as
       a re-read would, since a re-read after this sees nothing new. Saves that move the sitting themselves go on their own way. */
    var passing = Object.keys(patch).every(function (k) { return k === 'tips' || k === 'reveal'; });
    return Live.saveOnboarding(patch).then(function (r) {
      var before = st.step;
      st = r; hours = r.hours || hours;
      if (passing && r.step !== before && !r.done && !advancing && !finishing) moved(before, r.step);
      return r;
    }, function (e) { console.error('[onboarding]', e); return st; });
  }
  /* The demo's sitting, in order (there's no core: no form, hours, Triage time, Dump mode or sources). Each ack moves to the
     next. Each step says what the core's view says of a live step (core/fuzz/sitting.py, Step.at), so the rest of this
     file reads st.at the same way in both. */
  var HIDE = ['schedule', 'book'];
  var DEMO = {
    intro: { route: '#/welcome', hides: [], blocks_capture: true },
    dump: { route: '#/welcome', hides: [], blocks_capture: false },
    wait: { route: '#/welcome', hides: HIDE, blocks_capture: false },   /* the demo's wait is a page of its own */
    first_cards: { route: '#/triage', hides: HIDE, blocks_capture: false },
    tour: { route: '#/guide', hides: [], blocks_capture: false }
  };
  var DEMO_STEPS = Object.keys(DEMO);
  function demoAt() { if (st) st.at = DEMO[st.step] || { route: '#/guide', hides: [], blocks_capture: false }; }
  /* You've seen a step through (or, for the dump, handed something over): the core works out what's next */
  function ack(name, extra) {
    if (!Live.on()) return save(Object.assign({ step: DEMO_STEPS[DEMO_STEPS.indexOf(name) + 1] || 'done' }, extra || {}));
    return save(Object.assign({ ack: name }, extra || {}));
  }
  function uniq(a) { return a.filter(function (x, i) { return a.indexOf(x) === i; }); }
  function active() { return !!(st && !st.done && st.needed); }

  /* The intro is always calm; the lively default starts after it */
  function calm(on) { if (window.App && App.tempCalm) App.tempCalm(on); }

  /* ---------- The page ---------- */
  var V = {};
  V.mount = function (container) {
    root = container;
    root.addEventListener('click', onClick);
    root.addEventListener('submit', onSubmit);
    root.addEventListener('change', onChange);
    root.addEventListener('input', onChange);
    window.addEventListener('pointermove', eyesFollow);
    unsub = Store.on(function () { if (st && st.step === 'wait') paintWait(); });
    if (!st) { root.innerHTML = '<p class="meta" role="status">One moment…</p>'; load().then(paint); return; }
    paint();
  };
  V.unmount = function () {
    clearInterval(ticker); ticker = 0; dropRig();
    window.removeEventListener('pointermove', eyesFollow);
    if (unsub) unsub(); unsub = null;
    root = null;
  };

  /* Where each step lives: #/welcome for Fuzz talking, the app's own screens for the doing */
  function where(step) {
    if (st && st.at && step === st.step) return st.at.route;
    return step === 'review' ? '#/capture' : '#/welcome';   /* a step this page has moved to ahead of the core (Onboard.dumpStarted) */
  }
  /* Go to wherever the current step lives: paint it here if this is the page, else open the page */
  function goStep() {
    var to = where(st.step);
    if (root && location.hash.indexOf('#/welcome') === 0 && to === '#/welcome') return paint();
    App.navigate(to);
  }
  function paint() {
    if (!root) return;
    clearInterval(ticker); ticker = 0; dropRig();
    if (!active()) { App.navigate('#/triage'); return; }
    calm(true);
    var s = st.step;
    chrome(s);
    if (s === 'intro') return paintIntro();
    if (s === 'form') return paintForm();
    if (s === 'calendar') return paintCalendar();
    if (s === 'booked') return paintBooked();
    if (s === 'dump' || s === 'ask') return paintAsk();
    if (s === 'wait' && !Live.on()) return paintWait(true);
    var to = where(s);
    App.navigate(to === '#/welcome' ? '#/triage' : to);
  }
  function heading(h) {
    var el = root.querySelector('h1');
    if (el) { el.setAttribute('tabindex', '-1'); if (!root.contains(document.activeElement) || h) el.focus({ preventScroll: true }); }
  }
  function skipLink() { return '<p class="onb-skip"><button type="button" class="linkbtn" data-onb="skip">Skip the tour</button><span class="meta">Settings has it if you change your mind.</span></p>'; }

  /* ---------- Fuzz himself, reacting to each step ---------- */
  /* The whole jointed Fuzz (js/fuzz-rig.js) beside each step's heading. Each step greets with one
     gesture, then settles into the pose it rests in. The intro's own calm (tempCalm) doesn't still him;
     your Calm setting and reduced motion do: then he just rests, no gesture. */
  var rig = null, rigTimer = 0, greeted = '';
  function fzHTML(big) { return '<div class="onb-fz' + (big ? ' big' : '') + '" id="onb-fz" aria-hidden="true"></div>'; }
  function stillFuzz() {
    var p = window.App && App.prefs ? App.prefs() : {};
    return !!p.calm || !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  function dropRig() { clearTimeout(rigTimer); rigTimer = 0; if (rig) rig.destroy(); rig = null; }
  /* rest: the pose he settles in. hello: a once-only gesture that falls back to it, or a looping one
     played for ms before he settles. */
  function react(rest, hello, ms) {
    dropRig();
    var host = root && root.querySelector('#onb-fz');
    if (!host) return;
    if (!window.FuzzRig) { host.innerHTML = Fuzz.mini('good'); return; }
    rig = FuzzRig.rig(host);
    /* A repaint of the same step (the form, once the apps are found) doesn't greet twice */
    var r = FuzzRig.reactions, key = st.step + ':' + hello, again = key === greeted;
    greeted = key;
    if (!hello || !r[hello] || again || stillFuzz()) return rig.play(rest);
    if (r[hello].once) { rig.prev = rest; return rig.play(hello); }
    rig.play(hello);
    var mine = rig;
    rigTimer = setTimeout(function () { if (rig === mine) rig.play(rest); }, ms || 2400);
  }
  /* His eyes follow the pointer, as on Triage */
  function eyesFollow(e) {
    if (!rig || rig.dead) return;
    var eyes = rig.el.eyes, r = rig.bot.getBoundingClientRect();
    if (!eyes || !r.width) return;
    var dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2), d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 160);
    eyes.style.transform = 'translate(' + (dx / d * 5 * k) + 'px,' + (dy / d * 3.6 * k) + 'px)';
  }

  /* ---------- 2. The form ---------- */
  function paintForm() {
    var a = apps ? apps.clients : [];
    root.innerHTML = '<section class="onb" aria-labelledby="onb-h">' +
      '<div class="onb-top">' + fzHTML() + '<div><h1 id="onb-h">Two things before I start</h1><p class="meta">That’s all I’ll ask for now. Everything else can wait until it’s useful.</p></div></div>' +
      '<form class="onb-form" id="onb-form" novalidate>' +
        '<div class="field"><label for="onb-name">What should I call you?</label><input id="onb-name" type="text" autocomplete="given-name" spellcheck="false" value="' + esc(formName) + '" placeholder="Your first name"></div>' +
        '<fieldset class="onb-apps"><legend>Which app should I work through?</legend><p class="meta">I do my work inside it, with what you’ve connected there. I work best when it’s connected to your calendar, email and files.</p>' +
          (apps ? '<div class="onb-picks">' + a.map(appHTML).join('') + '</div><div id="onb-appnote">' + appNote() + '</div>' : '<p class="meta" role="status"><span class="spin" aria-hidden="true"></span> Looking for Claude Code and Copilot on this Mac…</p>') +
        '</fieldset>' +
        '<div class="onb-actions"><button type="submit" class="btn primary" id="onb-go"' + (canGo() ? '' : ' disabled') + '>' + goLabel() + '</button><span class="meta" id="onb-gonote" role="status">' + goNote() + '</span></div>' +
      '</form></section>';
    react('standEager', 'lean');
    heading();
    if (!apps) loadApps();
  }
  function appHTML(c) {
    var s = appState[c.client] || {}, on = chosen === c.client;
    var tag = s.state === 'working' ? 'Setting up…' : s.state === 'ready' ? 'Ready' : s.state === 'problem' ? 'Needs a fix' :
      c.summary === 'ready' ? 'Ready' : c.installed ? 'Installed' : c.found ? 'On this Mac' : 'Not on this Mac';
    var tone = s.state === 'ready' || (!s.state && c.summary === 'ready') ? 'ok' : s.state === 'problem' ? 'warn' : c.found ? 'accent' : 'muted';
    return '<button type="button" class="acct-pick onb-app" data-app="' + c.client + '" aria-pressed="' + on + '"' + (c.found ? '' : ' data-missing="1"') + '>' +
      '<span class="acct-n">' + esc(c.label === 'GitHub Copilot' ? 'Copilot' : c.label.replace(' Code', '')) + '</span><span class="acct-d">' + esc(c.label) + '</span>' + UI.pill(tag, tone) + '</button>';
  }
  function appNote() {
    if (!chosen) return '<p class="meta">Pick one. You can switch later in Settings.</p>';
    var c = client(chosen), s = appState[chosen] || {}, label = c ? c.label : chosen;
    if (!s.state && c && c.found) return '<p class="meta">I found ' + esc(label) + ' on this Mac. I’ll set myself up in it when you go on. You can switch later in Settings.</p>';
    if (s.state === 'working') return '<p class="onb-note" role="status"><span class="spin" aria-hidden="true"></span> ' + esc(s.note || 'Setting myself up in ' + label + '…') + ' <span class="meta">Carry on below. This takes a moment.</span></p>';
    if (s.state === 'ready') return '<p class="onb-note ok" role="status">' + UI.pill('Ready', 'ok') + ' I’m set up in ' + esc(label) + '.</p>';
    if (s.state === 'problem') return '<div class="onb-note warn" role="alert"><p>I’m installed in ' + esc(label) + ', but something’s off: ' + esc(s.fix || 'it didn’t pass its check') + '.</p><div class="segrow"><button type="button" class="btn small" data-onb="retry">Try again</button>' + demoBtn() + '</div></div>';
    if (s.state === 'missing') return '<div class="onb-note" role="status"><p>I can’t find ' + esc(label) + ' on this Mac. Once it’s installed, come back and pick it again.</p><div class="segrow"><a class="btn small linklike" href="' + esc(GET_APP[chosen] || '#') + '" target="_blank" rel="noopener">Get ' + esc(label) + '</a><button type="button" class="btn small" data-onb="recheck">I’ve installed it</button>' + demoBtn() + '</div><p class="meta">Or try the demo first. It’s invented work, so nothing reaches your accounts.</p></div>';
    return '';
  }
  function demoBtn() { return '<button type="button" class="btn small" data-onb="demo">Try the demo</button>'; }
  function client(name) { return apps && apps.clients.filter(function (c) { return c.client === name; })[0]; }

  var HOURS = [];
  for (var h = 0; h <= 24; h += 0.5) HOURS.push(h);
  function clock(h) {
    var d = new Date(2000, 0, 1, Math.floor(h), (h % 1) * 60);
    return h === 24 ? 'Midnight' : d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  /* Accepting the defaults works: the highlighted app is set up when you go on */
  function canGo() { var s = (appState[chosen] || {}).state, c = chosen && client(chosen); return !!(c && c.found && s !== 'problem'); }
  function goLabel() { return (appState[chosen] || {}).state === 'working' && waitingToGo ? 'Finishing setup…' : 'That’s everything'; }
  function goNote() {
    if (!chosen) return 'Pick an app first.';
    var s = (appState[chosen] || {}).state;
    if (s === 'working') return waitingToGo ? 'I’ll go on as soon as I’m set up.' : '';
    if (s === 'problem' || s === 'missing') return 'I need a working app before I can take a task.';
    return '';
  }
  var waitingToGo = false;
  function repaintForm() {
    if (!root || st.step !== 'form') return;
    var had = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.app : null;
    root.querySelectorAll('.onb-app').forEach(function (b) { var c = client(b.dataset.app); if (c) b.outerHTML = appHTML(c); });
    if (had) { var back = root.querySelector('[data-app="' + had + '"]'); if (back) back.focus({ preventScroll: true }); }
    var n = root.querySelector('#onb-appnote'); if (n) n.innerHTML = appNote();
    var go = root.querySelector('#onb-go'); if (go) { go.disabled = !canGo() || waitingToGo; go.textContent = goLabel(); }
    var gn = root.querySelector('#onb-gonote'); if (gn) gn.textContent = goNote();
  }

  function loadApps() {
    Promise.all([Live.engine(), Live.hours(), Live.me().catch(function () { return { names: [] }; })]).then(function (r) {
      apps = r[0]; hours = r[1];
      if (!formName) formName = st.name || (r[2].names || [])[0] || '';
      apps.clients.forEach(function (c) { if (c.summary === 'ready' && c.is_engine) appState[c.client] = { state: 'ready' }; });
      /* The app Fuzz finds is highlighted: the one already working, else the one on this Mac */
      var best = st.app && client(st.app) ? client(st.app) : apps.clients.filter(function (c) { return c.summary === 'ready'; })[0] || apps.clients.filter(function (c) { return c.installed; })[0] || apps.clients.filter(function (c) { return c.found; })[0];
      if (best && !chosen) pickApp(best.client, true);
      paintForm();
    }, function (e) { if (root) root.querySelector('.onb-apps').insertAdjacentHTML('beforeend', '<p class="onb-note warn" role="alert">I couldn’t check: ' + esc(e.message) + '</p>'); });
  }

  /* Choosing an app sets Fuzz up in it, in the background: install (or repair), wait out the restart,
     check it, then make it the one Fuzz works through. Three outcomes: ready, a problem, or not here. */
  function pickApp(name, auto) {
    chosen = name;
    var c = client(name);
    if (!c) return;
    if (!c.found) { appState[name] = { state: 'missing' }; return repaintForm(); }
    if ((appState[name] || {}).state === 'ready' || (appState[name] || {}).state === 'working') return repaintForm();
    if (auto && !c.installed) return repaintForm();   /* installing waits for your pick */
    setUp(name, false);
  }
  function setUp(name, repairing) {
    var c = client(name);
    appState[name] = { state: 'working', note: c.installed ? 'Checking myself in ' + c.label + '…' : 'Installing myself in ' + c.label + '…' };
    repaintForm();
    var before;
    Live.serverId().then(function (b) {
      before = b;
      if (!c.installed || repairing) return Live.clientAction(name, c.installed ? 'repair' : 'install').catch(function (e) { if (!(e instanceof TypeError)) throw e; });
    }).then(function () { return c.installed && !repairing ? null : restarted(before); })
      .then(function () { return Live.checkEngine(); })
      .then(function (eng) {
        apps = { clients: eng.clients, engine: eng.engine };
        var now = client(name);
        if (now.summary === 'ready') {
          return (eng.engine.client === name ? Promise.resolve() : Live.chooseEngine(name)).then(function () { appState[name] = { state: 'ready' }; });
        }
        if (!repairing && now.installed) { c = now; return setUp(name, true); }
        appState[name] = { state: 'problem', fix: now.first_fix };
      })
      .catch(function (e) { appState[name] = { state: 'problem', fix: e.message }; })
      .then(function () { repaintForm(); if (waitingToGo && (appState[chosen] || {}).state !== 'working') { waitingToGo = false; if (appState[chosen].state === 'ready') submitForm(); } });
  }
  /* Installing reloads the launchd jobs, `fuzz serve` among them. Wait for a new server to answer, or
     for a few seconds of the same one (nothing restarted, e.g. not on a Mac). */
  function restarted(before) {
    var start = Date.now(), seenDown = false;
    return new Promise(function (done) {
      (function poll() {
        Live.serverId().then(function (b) {
          if (!b) seenDown = true;
          if (b && (b !== before || (!seenDown && Date.now() - start > 4000))) return done();
          if (Date.now() - start > 45000) return done();
          setTimeout(poll, 600);
        });
      })();
    });
  }

  function submitForm() {
    if (!chosen) return;
    var s = (appState[chosen] || {}).state;
    if (!s && client(chosen) && client(chosen).found) { waitingToGo = true; return setUp(chosen, false); }
    if (s === 'working') { waitingToGo = true; return repaintForm(); }
    if (s !== 'ready') return repaintForm();
    var name = formName.trim(), go = root && root.querySelector('#onb-go');
    if (go) go.disabled = true;
    var saveName = !name ? Promise.resolve() : Live.me().then(function (me) {
      var names = me.names || [];
      return names.indexOf(name) > -1 ? null : Live.saveMe({ names: [name].concat(names) });
    });
    Promise.all([saveName]).then(function () {
      return save({ name: name || null, app: chosen });   /* the form is done once there's an app */
    }).then(paint, function (e) { if (go) go.disabled = false; Say.tell('I couldn’t save that: ' + e.message, { stay: true }); });
  }

  /* ---------- The app's own controls stay out of the way until Fuzz shows them ---------- */
  /* bare: the header is hidden (the intro and the questions); reveal: it fades in, New task pointed out */
  function chrome(step) {
    var bare = active() && (step === 'intro' || step === 'form');
    var was = document.body.classList.contains('onb-bare');
    document.body.classList.remove('onb-wait');
    document.body.classList.toggle('onb-bare', bare);
    if (was && !bare) {
      var bar = document.getElementById('appbar');
      if (bar) bar.animate([{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'none' }], { duration: 420, easing: 'ease-out' });
    }
  }
  /* The questions come only when there's something to set: a live core, with no app or hours yet */
  function needsForm() { return Live.on() && !st.app; }

  /* ---------- 1. Fuzz introduces himself ---------- */
  function paintIntro() {
    root.innerHTML = '<section class="onb onb-intro" aria-labelledby="onb-h">' +
      '<div class="onb-top">' + fzHTML(true) + '<div><h1 id="onb-h">Hi. I’m Fuzz.</h1></div></div>' +
      '<div class="onb-says">' +
        '<p>I take things off your plate. Tell me what’s on your mind, and I’ll look into it, draft it or do it.</p>' +
        '<p>I work in the background and write down every step, so you can check my work. You get one decision at a time, and a lighter load on the days you’re tired.</p>' +
        '<p class="onb-promise"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/></svg><span><b>Nothing goes out without your yes. What you do in Fuzz, you can undo.</b></span></p>' +
      '</div>' +
      '<div class="onb-actions"><button type="button" class="btn primary" data-onb="hello">' + (needsForm() ? 'Nice to meet you' : 'Show me') + '<kbd aria-hidden="true">↵</kbd></button></div>' +
      skipLink() + '</section>';
    react('standHappy', 'wave', 2600);
    heading(true);
  }

  /* ---------- 6. Your own words: the header appears, and Fuzz points at New ---------- */
  function paintAsk() {
    var live = Live.on(), name = st.name ? ', ' + st.name : '';
    var app = st.app && client(st.app) ? client(st.app).label : { 'claude-code': 'Claude Code', copilot: 'GitHub Copilot' }[st.app];
    if (live && st.step === 'ask') {   /* step 3: the first thing you ask Fuzz for is Triage time, already in the box */
      root.innerHTML = '<section class="onb onb-intro" aria-labelledby="onb-h">' +
        '<div class="onb-top">' + fzHTML(true) + '<div><h1 id="onb-h">Let’s start with a simple task' + esc(name) + '.</h1><p class="meta">Ask me for something, and I’ll take it from there.</p></div></div>' +
        '<div class="onb-ask"><h2>A daily time to decide things</h2><p>It helps to have a regular time on your calendar to look over what needs deciding. Let’s set up a 20-minute slot for Triage each day. Hand it to me and I’ll find a time and set it up.</p>' +
        '<p>I’ll find most of your tasks myself, in the apps you connect. New is for anything else you want to add.</p>' +
        '<p>Press the <b>New</b> button, or <kbd>N</kbd> from anywhere. It’s always there.</p></div>' +
        skipLink() + '</section>';
      react('standEager', 'thumb', 2400);
      return heading(true);
    }
    var head = live ? 'Now, what’s on your mind?' : 'All set' + esc(name) + '.';
    var sub = live ? 'The first thing of yours I’ll take is your own words.'
      : (app ? 'I’m working through ' + esc(app) + '. ' : '') + 'Right now I only know what you type here.';
    var body = live
      ? '<h2>Get it out of your head</h2><p>Put it all in one box, in your own words, and don’t sort it as you write. A few lines is plenty.</p>' +
        '<p>I’ll sort it, and you check my work before anything is made. Nothing is scored.</p>'
      : '<h2>Let’s try it on something real</h2><p>Tell me one thing on your plate. Something I can write or think through works best for now, like a reply to draft or a plan to sketch, since I can’t look things up yet.</p>';
    root.innerHTML = '<section class="onb onb-intro" aria-labelledby="onb-h">' +
      '<div class="onb-top">' + fzHTML(true) + '<div><h1 id="onb-h">' + head + '</h1><p class="meta">' + sub + '</p></div></div>' +
      '<div class="onb-ask">' + body + '<p>Press the <b>New</b> button, or <kbd>N</kbd> from anywhere. It’s always there.</p></div>' +
      /* step 6's way out: nothing on your mind yet goes on to the Guide tour (the core's nodump fact) */
      (live && st.step === 'dump' ? '<div class="onb-actions"><button type="button" class="btn" data-onb="nodump">Nothing right now</button></div>' : '') +
      skipLink() + '</section>';
    react('standEager', 'thumb', 2400);
    heading(true);
  }

  /* A task Fuzz recommends for the blank page: the first thing to type is the hardest, and the user doesn't yet know what he can do. It only
     fills the box, so it's theirs to change, and it goes through the same split and check as anything they write. */
  var STARTER = 'Find 20 minutes for my daily triage';   /* step 3: core/fuzz/triage_time.py STARTER */
  /* Step 7, on the Guide: Triage has things for you while Fuzz looks into the dump, so start there */
  var WAIT_LINE = 'Got it, all of it. While I look into it, start Triage: a couple of quick things are waiting for you there.';
  /* Step 6's way out, said on the Guide as its tour starts */
  var NODUMP_LINE = 'Okay. New is always there when something comes up. Here’s where to start each time.', noDump = false;
  /* Step 4, on the Guide: what Triage is, before the hours card there. The Guide says it in place of its everyday line. */
  var HOURS_LINE = 'Got it. Next is Triage, where I bring you things to decide, one card at a time. Let’s start on a few.';

  /* ---------- What to point at (js/pointer.js draws it, docs/pointing.md) ---------- */
  /* During the sitting, the step decides; after it, the slow reveal does (js/reveal.js). Each says what the control gives
     you, in Fuzz's words, not the control's name. */
  function desired() {
    if (!active()) return Reveal.desired();
    var h = location.hash, s = st.step;
    if (h.indexOf('#/welcome') === 0) {
      if (s === 'ask') return { key: 'newask', sel: 'new', title: 'Ask me for something', text: 'New is where anything starts. I’ll take it from there.' };
      if (s === 'dump') return { key: 'new', sel: 'new', title: 'Anything on your mind', text: 'Type it and it’s out of your head, and I’ll keep track of it.' };
      if (s === 'booked') return { key: 'undo', sel: '#undobtn', title: 'Changed your mind?', text: 'Undo is up here. It puts it back, until it reaches your calendar.' };
      if (s === 'wait' && !Live.on()) return { key: 'guide', sel: '.brand', title: 'The Guide is home', text: 'Click Fuzz here to open it. Triage is the first thing on it.' };
    }
    /* On the Guide, the way to Triage is its first row, then Start */
    if (h.indexOf('#/guide') === 0 && (s === 'wait' || s === 'hours')) {
      var row = document.querySelector('.g-row[data-pick="triage"]');
      if (row && row.getAttribute('aria-disabled') !== 'true') {
        return row.getAttribute('aria-checked') === 'true'
          ? { key: 'gstart', sel: '#dw-go', title: 'Start opens Triage', text: 'Decisions wait there, so you don’t have to hold them in your head.' }
          : { key: 'gtriage', sel: '.g-row[data-pick="triage"]', title: 'Triage is first', text: 'It’s where I bring you things to decide, one card at a time. Pick it.' };
      }
    }
    if (h.indexOf('#/capture') === 0 && (s === 'dump' || s === 'ask')) {
      /* Words in the box, so the next move is the button. The starter is already there, so this is what you see first. */
      var box = document.getElementById('cap-text');
      if (box && box.value.trim()) return { key: 'capgo', sel: '#cap-go', title: 'Hand it over', text: 'Press this and I’ll look into it. You’ll see what I find in Triage.' };
    }
    if (h.indexOf('#/capture') === 0 && s === 'dump' && Live.on()) return { key: 'dumptoggle', sel: '#cap-dumpmode', title: 'Got a lot?', text: 'Put it all in one box. I’ll sort it, so you don’t have to sort while you write.' };
    if (h.indexOf('#/triage') === 0) {
      if (s === 'triage_time' && document.querySelector('.onb-guide[data-ob="tt"]')) return { key: 'picktime', sel: '.card [data-quick="0"]', title: 'Pick a time', text: 'It goes on your calendar at the same time every day, so you never have to decide when.' };
    }
    return null;
  }
  function syncPointer() { Pointer.sync(desired()); }
  function unpoint() { Pointer.clear(); }
  function startPointing() {
    if (pointTimer) return;
    pointTimer = setInterval(function () {
      Reveal.tick(); syncPointer();
      if (cardTourDue()) startCardTour();
      else if (hoursTourDue()) startHoursTour();
      if (active() && !Live.on() && st.step === 'wait' && location.hash.indexOf('#/triage') === 0 && status(taskItem()) === 'ready') showCard();   /* came by the Guide */
      /* what Fuzz does may not stir the store: look again every few seconds */
      if (active() && Live.on() && Date.now() - lastRefresh > 3000) advance();
    }, 400);
    window.addEventListener('hashchange', syncPointer);
  }

  function taskItem() {
    var it = st.task_id ? Store.item('t' + st.task_id) : null;
    if (!it && pendingItem) it = pendingItem;
    if (it && it.coreId && st.task_id !== it.coreId && Live.on()) save({ task_id: it.coreId });
    return it;
  }
  function status(it) {
    if (!it) return 'lost';
    /* Not yet with the core: it may still go to Fuzz first, so it isn't ready however the page has it */
    if (!it.coreId && Live.on()) return 'gathering';
    if (Store.inQueue(it.id) && it.kind === 'task') return 'ready';
    if (it.gathering || it.state === 'queued' || it.state === 'working' || !it.coreId && Live.on()) return 'gathering';
    if (it.state === 'triage') return 'gathering';
    return 'moved';   /* you already did something with it, from Lineup say */
  }
  function paintWait(first) {
    if (!root || st.step !== 'wait') return;
    var it = taskItem(), s = status(it);
    if (s === 'moved' || s === 'lost') { if (first) return finish(it ? 'moved' : 'lost'); return; }
    var top = root.querySelector('#onb-status');
    /* The next habit: Triage is where Fuzz brings things to decide, this task and any question he has */
    var html = s === 'ready'
      ? '<div class="onb-status ready">' + fzHTML() + '<div><h1 id="onb-h">' + (it.result ? 'Done. It’s in Triage.' : 'It’s in Triage.') + '</h1><p>“' + esc(it.title) + '” is waiting there for you' + (it.result ? ', already done' : '') + '. Take your time; it’ll keep.</p>' +
        '<p class="meta">Triage is on the Guide. Click Fuzz, top left, then pick Triage.</p></div></div>'
      : '<div class="onb-status">' + fzHTML() + '<div><h1 id="onb-h">Next, keep an eye on Triage.</h1>' +
        '<p>That’s where I bring you things to decide: your tasks once I’ve looked into them, and any questions I have. “' + esc(it.title) + '” lands there when I’m done reading up on it.</p>' +
        '<p class="meta" role="status"><span class="spin" aria-hidden="true"></span> Usually a minute or two. <span id="onb-el"></span></p>' +
        '<p class="meta">Triage is on the Guide. Click Fuzz, top left, then pick Triage.</p></div></div>';
    if (top && top.dataset.s === s && !first) return;
    /* Reading up on it, papers in hand; then a ta-da when it lands, jazz hands if it's already done */
    var fzRest = s === 'ready' ? 'proud' : Math.random() < .5 ? 'working' : 'printout', fzHello = s === 'ready' ? (it.result ? 'jazz' : 'tada') : null;
    if (!top || first) {
      root.innerHTML = '<section class="onb onb-wait" aria-labelledby="onb-h"><div id="onb-status" data-s="' + s + '">' + html + '</div>' +
        skipLink() + '</section>';
      react(fzRest, fzHello);
      heading(true);
    } else {
      top.dataset.s = s; top.innerHTML = html;
      react(fzRest, fzHello);
      Say.announce('It’s in Triage.');
    }
    clearInterval(ticker);
    if (s === 'gathering') {
      var since = it.capturedAt || Date.now();
      ticker = setInterval(function () {
        var el = root && root.querySelector('#onb-el'); if (!el) return;
        var m = Math.floor((Date.now() - since) / 60000);
        el.textContent = m < 1 ? '' : (m === 1 ? 'It’s been a minute.' : 'It’s been ' + m + ' minutes.');
        paintWait();
      }, 5000);
    }
  }

  /* ---------- 5a. No calendar tool: use my calendar, or a calendar file ---------- */
  /* Allowing the calendar is a send permission, so it's asked on its own, for creating one event and nothing else. A
     calendar file is the way out, and works the same for the user. */
  function engineClient() {
    if (st.app) return Promise.resolve(st.app);
    return Live.engine().then(function (r) { return r.engine && r.engine.client; });
  }
  function paintCalendar() {
    var t = st.triage || {};
    var lead = cal.note === 'none' ? 'I couldn’t find a calendar in your app. A calendar file does the same job: open it and your calendar adds Triage time.'
      : 'I can’t reach your calendar yet. If you let me, I’ll use it to add Triage time (' + esc(t.label || 'every working day') + '). After that I’ll still ask before I add anything else.';
    root.innerHTML = '<section class="onb onb-intro" aria-labelledby="onb-h">' +
      '<div class="onb-top">' + fzHTML(true) + '<div><h1 id="onb-h">Can I use your calendar?</h1><p class="meta">' + lead + '</p></div></div>' +
      (cal.busy ? '<p class="meta" role="status"><span class="spin" aria-hidden="true"></span> Asking your app what it can reach. Nothing is changed while I ask.</p>' : '') +
      '<div class="onb-actions">' + (cal.note === 'none' ? '' : '<button type="button" class="btn primary" data-onb="calyes"' + (cal.busy ? ' disabled' : '') + '>Yes, use my calendar<kbd aria-hidden="true">↵</kbd></button>') +
        '<button type="button" class="btn' + (cal.note === 'none' ? ' primary' : '') + '" data-onb="calfile"' + (cal.busy ? ' disabled' : '') + '>Use a calendar file instead</button></div>' +
      skipLink() + '</section>';
    react('standCaring', 'lean');
    heading(true);
  }
  function downloadTriageFile() {
    var t = st.triage || {};
    if (window.Ics && t.slots && t.slots.length) Ics.download(Ics.forSlots(t.slots, []), 'Fuzz Triage time.ics', { name: 'Triage time' });
  }
  function allowCalendar() {
    if (cal.busy) return;
    cal.busy = true; cal.note = ''; paintCalendar();
    var client, found;
    engineClient().then(function (c) { client = c; return Live.discover(c); }).then(function wait() {
      return Live.setup(true).then(function (r) {
        var v = r.tools.filter(function (x) { return x.client === client; })[0];
        if (v && v.discovery && v.discovery.state === 'running') return new Promise(function (res) { setTimeout(res, 3000); }).then(wait);
        if (v && v.discovery && v.discovery.state === 'error') throw new Error(v.discovery.error);
        return v;
      });
    }).then(function (v) {
      /* One tool, for adding an event: nothing that deletes or edits */
      var cands = (v ? v.tools : []).filter(function (x) { return x.kind !== 'lookup' && /calendar|gcal|event/i.test(x.allow + ' ' + (x.does || '')) && /create|insert|add/i.test(x.allow); });
      if (!cands.length) { cal.busy = false; cal.note = 'none'; return paintCalendar(); }
      var pick = cands[0].allow;
      return Live.saveTools(v.client, v.read, v.send.indexOf(pick) < 0 ? v.send.concat([pick]) : v.send)
        .then(function () { return Live.triageTimeAs('calendar'); }).then(afterBooking);
    }).catch(function (e) { cal.busy = false; cal.note = 'none'; if (root) paintCalendar(); Say.tell('I couldn’t ask: ' + e.message, { stay: true }); });
  }
  function useFile() {
    if (cal.busy) return;
    cal.busy = true; paintCalendar();
    Live.triageTimeAs('file').then(function (r) { st = r; downloadTriageFile(); afterBooking(r); },
      function (e) { cal.busy = false; if (root) paintCalendar(); Say.tell('That didn’t work: ' + e.message, { stay: true }); });
  }
  function afterBooking(r) { cal.busy = false; cal.note = ''; st = r; return Live.sync().then(goStep); }

  /* ---------- 5. Booked: Undo shown in use ---------- */
  function paintBooked() {
    var t = st.triage || {}, file = t.via === 'file';
    root.innerHTML = '<section class="onb onb-intro" aria-labelledby="onb-h">' +
      '<div class="onb-top">' + fzHTML(true) + '<div><h1 id="onb-h">' + (file ? 'Done. Your calendar file is ready.' : 'Done. Triage time is on your calendar.') + '</h1>' +
        '<p class="meta">' + esc(t.label || '') + ', every working day, for ' + (t.minutes || 20) + ' minutes. It’s always the same time, so you never have to decide when.</p></div></div>' +
      (file ? '<p class="onb-note">Open the file and your calendar adds it. <button type="button" class="linkbtn" data-onb="again">Download it again</button></p>' : '') +
      '<div class="onb-actions"><button type="button" class="btn primary" data-onb="bookeddone">Next<kbd aria-hidden="true">↵</kbd></button></div>' +
      skipLink() + '</section>';
    react('proud', stillFuzz() ? null : 'tada');
    heading(true);
  }
  /* Undo on this page takes Triage time back: the core then says Triage time (or the calendar question) again, and
     refresh() goes there. Nothing here has to notice. */

  /* ---------- 8. The Guide, one part at a time ---------- */
  var TOUR = [
    { sel: '.g-row[data-pick="else"]', title: 'Something else',
      line: 'Got spare time? Pick a task I have ready, or search for one. When a task is big, book a time for it in Triage instead, and your calendar link starts it for you.' },
    { sel: '#g-new', title: 'New task',
      line: 'Want to start on something I don’t know about yet? This opens the New box: tell me what it is, in your own words.' },
    { sel: '#menubtn', title: 'Everything else',
      line: 'Lineup shows who has the ball on every task. Series keeps the tasks that belong to one piece of work together. Artifacts is what I’ve made. Settings is in here too.' },
    /* Last: how to get back here, so "start from the Guide" means something */
    { sel: '#where', title: 'Back to the Guide',
      line: 'This page is the Guide, and it’s where to start each time. Anywhere else, this says “Back to the Guide”: click it to come back.' }
  ];
  /* The parts of a card, walked once each with the same bubble as the Guide's tour (Next and Skip). The hours card, the first
     card in Triage, shows the parts every card has; the first dump card then shows only what a task card adds. A part a card
     doesn't have is skipped. A walk's own Skip ends only that walk, never the sitting. */
  var HOURS_TOUR = [
    { sel: '#setupcard #sc-h', title: 'The question', line: 'Each card leads with the one thing to decide. Nothing else needs your attention.' },
    { sel: '#setupcard #sc-h + p', title: 'Why I’m asking', line: 'Under it, a line on why it matters, so you can answer without guessing.' },
    { sel: '#setupcard .card-answers', title: 'Your answers', line: 'Press one and it’s done. My best guess comes first. The number on each one works too.' },
    { sel: '#setupcard .aside', title: 'Tell me anything', line: 'None of them quite right? Press E and type. It goes along with whatever you press.' },
    { sel: '#setupcard .ca-row', title: 'Not ready?', line: 'Not sure yet is on every question I ask. I’ll ask again later, and nothing is decided. The key is always S.' }
  ];
  var CARD_TOUR = [
    { sel: '.card #ask', title: 'The question', line: 'Each card leads with the one thing to decide. Nothing else needs your attention.' },
    { sel: '.card .finding', title: 'What I did', line: 'On a task, this is what I found while I looked into it, so you start with the answer in front of you.' },
    { sel: '.card #plan', title: 'I’ll do this', line: 'My plan, in plain words. If it’s not right, say so and I’ll change it before I start.' },
    { sel: '.card #details', title: 'Details', line: 'Where it came from, who’s involved and the sources, in case you want to check my work.' },
    { sel: '.card .card-actions', title: 'Your decision', line: 'The big button is what I’d do. The others are always there, and Not now is an answer too.' }
  ];
  /* Live, the hours card has already shown the question, so the first dump card shows what a task adds, then what you can
     do with it: a bubble on its buttons (it was a card of its own). The demo has no hours card, so its first card shows all. */
  var DECIDE = { sel: '.card .card-actions', title: 'Every card is one choice',
    line: 'Hand it to me and I’ll take it from there. Or press E first to tell me anything about it: who it’s really for, or what’s changed.' };
  /* The first check-in, once: what each answer does (view-triage.js asks for it) */
  var CHECKIN_TOUR = [
    { sel: '#ci-moods', title: 'What each answer does',
      line: 'Good or Okay, and we carry on. Tired, and gentle ones come first; the rest waits for tomorrow. Overloaded, and it’s only what can’t wait, quickest first. Skip is fine too.' }
  ];
  var WALKS = { card: { list: function () { return Live.on() ? CARD_TOUR.slice(1, 4).concat([DECIDE]) : CARD_TOUR; }, key: 'cardtour' },
    hours: { list: function () { return HOURS_TOUR; }, key: 'hourstour' },
    checkin: { list: function () { return CHECKIN_TOUR; }, key: 'checkintour' } };
  var tourAt = 0, tourTimer = 0, tourKind = 'guide', tourSpotKey = '', tourSpot = null;
  /* The walk's ring, and only the walk's: the pointer (js/pointer.js) rings its control with the same class */
  function tourRing(el) {
    if (tourSpot && tourSpot !== el) tourSpot.classList.remove('onb-spot', 'onb-new');
    tourSpot = el; if (el) el.classList.add('onb-spot');
  }
  function walk() { return WALKS[tourKind]; }
  function tourList() { return walk() ? walk().list() : TOUR; }
  function hoursCardShown() { var sc = document.getElementById('setupcard'); return !!(sc && !sc.hidden && sc.querySelector('[data-hq]')); }
  function visibleEl(sel) { var el = document.querySelector(sel); if (!el) return null; var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 ? el : null; }
  /* Whether the walkthrough still has somewhere to be: the Guide's on the Guide, the card's on the first card in Triage */
  function tourOK() {
    if (tourKind === 'checkin') return !!st && location.hash.indexOf('#/triage') === 0 && !!visibleEl('#ci-moods');   /* also after the sitting */
    if (!st || !active()) return false;
    if (tourKind === 'card') return st.step === 'first_cards' && !!guidedId && location.hash.indexOf('#/triage') === 0 && !!document.querySelector('.card #ask');
    if (tourKind === 'hours') return st.step === 'hours' && location.hash.indexOf('#/triage') === 0 && hoursCardShown();
    return st.step === 'tour' && onGuide();
  }
  function cardTourDue() {
    var sc = document.getElementById('setupcard');
    return active() && st.step === 'first_cards' && (st.tips || []).indexOf('cardtour') < 0
      && !!guidedId && location.hash.indexOf('#/triage') === 0 && !!document.querySelector('.card #ask') && !(sc && !sc.hidden) && !document.getElementById('onb-tour');
  }
  function startCardTour() { tourKind = 'card'; tourAt = 0; setTimeout(tourShow, 300); }
  function hoursTourDue() {
    return active() && Live.on() && st.step === 'hours' && (st.tips || []).indexOf('hourstour') < 0 && location.hash.indexOf('#/triage') === 0
      && hoursCardShown() && !document.getElementById('onb-tour');
  }
  function startHoursTour() { tourKind = 'hours'; tourAt = 0; setTimeout(tourShow, 300); }
  /* The first check-in ever (in the sitting or after it): a bubble on its answers. Kept as seen as soon as it shows, so
     answering straight away doesn't bring it back. True when it shows, so Triage doesn't say its own tip as well. */
  function checkinWalk() {
    if (!st || !Live.on() || (st.tips || []).indexOf('checkintour') > -1 || document.getElementById('onb-tour')) return false;
    st.tips = (st.tips || []).concat(['checkintour']); save({ tips: ['checkintour'] });
    tourKind = 'checkin'; tourAt = 0; setTimeout(tourShow, 500);
    return true;
  }
  /* The first card is decided: the Guide tour is next */
  function toTour() { return ack('first_cards').then(startTour); }
  function startTour() { tourEnd(); tourKind = 'guide'; tourAt = 0; App.navigate('#/guide'); setTimeout(tourShow, 400); }
  function tourEl() {
    var t = tourList()[tourAt]; if (!t) return null;
    return visibleEl(t.sel);
  }
  function tourShow() {
    if (!tourOK()) return tourEnd(true);
    /* a card without that part goes on to the next */
    if (walk()) while (tourList()[tourAt] && !visibleEl(tourList()[tourAt].sel)) tourAt++;
    var t = tourList()[tourAt]; if (!t) return tourDone();
    var tip = document.getElementById('onb-tour');
    if (!tip) {
      tip = document.createElement('div'); tip.id = 'onb-tour'; tip.className = 'onb-tour'; tip.setAttribute('role', 'dialog'); tip.setAttribute('aria-labelledby', 'onb-tour-h');
      document.body.appendChild(tip);
      tip.addEventListener('click', function (e) {
        if (e.target.closest('[data-tour="next"]')) { tourAt++; tourShow(); }
        else if (e.target.closest('[data-tour="skip"]')) { if (walk()) walkDone(); else { tourEnd(); finish('skip'); } }
      });
      window.addEventListener('resize', tourPlace); window.addEventListener('scroll', tourPlace, { passive: true });
      clearInterval(tourTimer); tourTimer = setInterval(tourPlace, 600);   /* the Guide redraws its rows */
    }
    var last = tourAt >= tourList().length - 1 || (walk() && !tourList().slice(tourAt + 1).some(function (x) { return visibleEl(x.sel); }));
    tip.innerHTML = '<h2 id="onb-tour-h">' + esc(t.title) + '</h2><p>' + esc(t.line) + '</p>' +
      '<div class="onb-tour-btns"><button type="button" class="btn primary small" data-tour="next">' + (last ? 'Got it' : 'Next') + '<kbd aria-hidden="true">↵</kbd></button>' +
      '<button type="button" class="linkbtn" data-tour="skip">' + (walk() ? 'Skip' : 'Skip the tour') + '</button></div>';
    /* a part low on the page: bring all of it into view, with the bubble under it, as far as its top stays on screen */
    var part = visibleEl(t.sel), pr = part && part.getBoundingClientRect(), over = pr ? pr.bottom + tip.offsetHeight + 28 - innerHeight : 0;
    if (over > 0) scrollBy(0, Math.min(over, Math.max(0, pr.top - 80)));
    tourPlace();
    tip.querySelector('[data-tour="next"]').focus({ preventScroll: true });
    Say.announce(t.title + '. ' + t.line);
  }
  function tourPlace() {
    var tip = document.getElementById('onb-tour'); if (!tip) return;
    if (!tourOK()) return tourEnd(true);
    var el = tourEl();
    /* the ring stays put while it's on the right part, so it never restarts its settle */
    tourRing(el);
    if (!el) { tip.classList.add('free'); tip.style.left = tip.style.top = ''; return; }
    tip.classList.remove('free');
    var spotKey = tourKind + ':' + tourAt;
    if (tourSpotKey !== spotKey) { el.classList.add('onb-new'); tourSpotKey = spotKey; }   /* the settle is once per stop, not each time the page redraws it */
    var r = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight, gap = 14;
    var below = r.bottom + gap + h < innerHeight || r.top - gap - h < 0;
    tip.classList.toggle('above', !below);
    var left = Math.max(12, Math.min(innerWidth - w - 12, r.left + r.width / 2 - w / 2));
    tip.style.left = left + 'px';
    tip.style.top = Math.max(12, Math.min(innerHeight - h - 12, below ? r.bottom + gap : r.top - gap - h)) + 'px';   /* never off the screen, whatever the part's height */
    tip.style.setProperty('--ax', Math.max(18, Math.min(w - 18, r.left + r.width / 2 - left)) + 'px');
  }
  /* Gone from the page; quiet keeps your place (you went elsewhere, it comes back on the Guide) */
  function tourEnd(quiet) {
    clearInterval(tourTimer); tourTimer = 0;
    window.removeEventListener('resize', tourPlace); window.removeEventListener('scroll', tourPlace);
    tourRing(null);
    tourSpotKey = '';
    var tip = document.getElementById('onb-tour'); if (tip) tip.remove();
    if (quiet) tourAt = 0;
    if (tourKind === 'checkin') tourKind = 'guide';   /* answered or gone: it was already kept as seen */
  }
  function walkDone() { var k = walk().key; tourEnd(); tourKind = 'guide'; save({ tips: [k] }); }
  function onGuide() { var h = location.hash; return h === '' || h === '#' || h === '#/' || /^#\/(guide|work|deepwork)([/?]|$)/.test(h); }
  function tourDone() { if (walk()) return walkDone(); tourEnd(); afterTour(); }
  /* Step 10: Fuzz's own task, "Let me find your asks", comes first in Triage. Without a core there's nothing to ask for. */
  function afterTour() {
    if (!Live.on()) return finish('acted');
    ack('tour').then(function () { return Live.kickoff(); }).then(function (r) { st = r; return Live.sync(); }).then(function () {
      pickKickoff();
      Say.tell('One more task, and it’s mine: finding your asks. Hand it over and I’ll ask before I read anything.', { ms: 9000 });
      App.navigate('#/triage');
    }, function () { finish('acted'); });
  }
  function pickKickoff() {
    var it = st && st.kickoff_task ? Store.item('t' + st.kickoff_task) : null;
    if (it && Store.inQueue(it.id)) { Store.pick(it.id); return it; }
    return it;
  }
  window.addEventListener('hashchange', function () {
    if (!st || st.step !== 'tour' || !active()) return;
    if (onGuide()) { if (!document.getElementById('onb-tour')) setTimeout(tourShow, 300); }
    else tourEnd(true);
  });

  /* ---------- The cards: Fuzz's own, then your dump's, on Triage ---------- */
  function showCard() {
    var it = taskItem(); if (!it) return finish('lost');
    guidedId = it.id;
    Store.pick(it.id);
    ack('wait');   /* the demo: the card is in front of you */
    if (location.hash.indexOf('#/triage') < 0) App.navigate('#/triage'); else if (window.App && App.refresh) App.refresh();   /* already there: came by the Guide */
  }
  /* Triage asks for the lesson on the card in front. Triage time is Fuzz's own, so it carries a line of its own (the
     pointer rings Assign); the dump's cards carry nothing: one choice each, and the row is pointed at once. In the demo
     the one task you typed carries the old lesson. */
  function guide(it) {
    if (!st || st.done || !it) return null;
    if (Live.on()) {
      if (st.step === 'triage_time' && st.triage && it.coreId === st.triage.task_id) {
        guidedId = it.id;
        return { line: 'Here’s what I found.',
          html: '<aside class="onb-guide" data-ob="tt" aria-labelledby="guide-h">' + Fuzz.mini('good', { cls: 'guide-fz' }) + '<div><h3 id="guide-h">I found a few times</h3>' +
            '<p>They fit your working hours. The first is the one I’d pick. Choose one and I’ll put it on your calendar, every working day.</p></div></aside>' };
      }
      /* The first dump card: what Fuzz says on it (its walk then rings each part, and last the buttons) */
      if (st.step === 'first_cards' && it.id === guidedId) return { line: 'Here’s your first one, ready to decide.', html: '' };
      return null;
    }
    if (['wait', 'first_cards'].indexOf(st.step) < 0) return null;
    var mine = taskItem();
    if (!mine || mine.id !== it.id) return null;
    guidedId = it.id;
    if (st.step !== 'first_cards') ack('wait');   /* you went to Triage yourself, which is the habit */
    if (it.result) {
      return { line: 'This one’s already done. Have a look.',
        html: '<aside class="onb-guide" aria-labelledby="guide-h">' + Fuzz.mini('good', { cls: 'guide-fz' }) + '<div><h3 id="guide-h">I already did this one</h3>' +
          '<p>It’s in <b>What Fuzz found</b> below' + (it.contextMd ? ', with the whole thing on the <b>Context</b> tab' : '') + '. If it’s what you needed, press <kbd>D</kbd> for Done.</p>' +
          '<p class="meta">Not quite? Press <kbd>E</kbd> to say what to change, then <kbd>A</kbd> to send it back to me.</p>' +
          '<button type="button" class="linkbtn" data-guide="skip">Skip this</button></div></aside>' };
    }
    return { line: 'Your task is back. One decision.',
      html: '<aside class="onb-guide" aria-labelledby="guide-h">' + Fuzz.mini('good', { cls: 'guide-fz' }) + '<div><h3 id="guide-h">Hand it to me</h3>' +
        '<p>This one’s yours from earlier. Press <kbd>A</kbd>, or <b>Hand it to Fuzz</b>, and I’ll start on it. I’ll come back with something for you to look at before anything goes anywhere.</p>' +
        '<p class="meta">What I’ll do is under <b>I’ll do this</b>. Press <kbd>E</kbd> to change it first, if you like.</p>' +
        '<button type="button" class="linkbtn" data-guide="skip">Skip this</button></div></aside>' };
  }

  /* ---------- Moving on, as the world changes ---------- */
  function dumpItems() {
    var ids = (st.task_ids || []).length ? st.task_ids : st.task_id ? [st.task_id] : pendingItem && pendingItem.coreId ? [pendingItem.coreId] : [];
    return ids.map(function (id) { return Store.item('t' + id); }).filter(Boolean);
  }
  /* Whether the store has caught up with these tasks (a sync that was already running may finish before they're in it) */
  function storeHas(ids, ms) {
    var until = Date.now() + ms;
    return new Promise(function (done) {
      (function look() {
        if (ids.every(function (id) { return !!Store.item('t' + id); }) || Date.now() > until) return done();
        setTimeout(look, 150);
      })();
    });
  }
  /* The first cards are the ones where handing it over, or telling Fuzz, is the natural move: not a big one (that wants a
     time) and not one that waits on someone. Later and Book time come in the slow reveal. */
  function firstCard() {
    var ready = dumpItems().filter(function (it) { return Store.inQueue(it.id) && it.kind === 'task' && !it.gathering; });
    var easy = ready.filter(function (it) { return !Store.isBig(it) && it.suggested !== 'book' && !it.handedBack && !it.result && !it.dueAt; });
    return (easy[0] || ready[0]) || null;
  }
  function enterCards() {
    var it = firstCard();
    guidedId = it ? it.id : null;
    return Promise.resolve().then(function () { if (it) Store.pick(it.id); if (location.hash.indexOf('#/triage') < 0) App.navigate('#/triage'); else if (window.App && App.refresh) App.refresh(); });
  }
  var advancing = false, kickoffSince = 0;
  /* A move the store watcher has already started finishes first, so one step is never entered twice */
  function settled() {
    var until = Date.now() + 3000;
    return new Promise(function (done) { (function look() { if (!advancing || Date.now() > until) return done(); setTimeout(look, 100); })(); });
  }
  /* Re-read where the core says you are; if that moved, go there. At most once a second, with one more after a burst, so
     a change the core makes a moment after the store's is still seen. This is the only way the page learns the step. */
  var refreshing = false, refreshAgain = false, lastRefresh = 0, refreshTimer = 0, saves = 0;
  function refresh() {
    if (!Live.on() || !st || st.done) return;
    if (refreshing) { refreshAgain = true; return; }
    var wait = 1000 - (Date.now() - lastRefresh);
    if (wait > 0) { if (!refreshTimer) refreshTimer = setTimeout(function () { refreshTimer = 0; refresh(); }, wait); return; }
    refreshing = true; lastRefresh = Date.now();
    var asOf = saves;
    Live.onboarding().then(function (r) {
      /* a save went out after this read: its answer is older than what this page has said, so read again instead */
      if (saves !== asOf) { refreshing = false; refreshAgain = false; lastRefresh = 0; return refresh(); }
      var before = st.step;
      st = r; hours = r.hours || hours;
      refreshing = false;
      if (r.step !== before && !r.done && !advancing && !finishing) moved(before, r.step);
      if (refreshAgain) { refreshAgain = false; refresh(); }
    }, function () { refreshing = false; });
  }
  /* The core moved the sitting: say a word if it went back, then go to the step */
  function moved(from, to) {
    if (from === 'triage_time' && to === 'dump') Say.tell('Okay.');   /* Triage time answered some other way (Done, Park…) */
    if ((from === 'wait' || from === 'first_cards' || from === 'tour') && to === 'review') Say.tell('Okay, that’s undone. Here’s the list again.');   /* Undo of the dump */
    advancing = true;
    return Promise.resolve(arrive()).then(function () { advancing = false; }, function () { advancing = false; });
  }
  /* Go to the step the core says you're at, making Fuzz's own task for it if it isn't there yet */
  function arrive() {
    var s = st.step;
    if (s === 'triage_time') return (st.triage ? Promise.resolve() : Live.triageTime().then(function (r) { st = r; }))
      .then(function () { return Live.sync(); }).then(function () { pickTT(); goStep(); });
    if (s === 'sources') return (st.kickoff_task ? Promise.resolve() : Live.kickoff().then(function (r) { st = r; }))
      .then(function () { return Live.sync(); }).then(function () { pickKickoff(); goStep(); });
    if (s === 'first_cards') return Live.sync().then(enterCards);
    if (s === 'tour') return startTour();
    if (s === 'done') return;
    return Live.sync().then(goStep);
  }
  /* Called whenever the store changes: the user did something, or Fuzz did. What only the page sees is reported here (the
     first card decided, the sources task answered); everything else is the core's to work out. Idempotent. */
  function advance() {
    if (!st || st.done || finishing || advancing || !Live.on()) return;
    var s = st.step;
    if (s === 'wait' && pendingItem && pendingItem.coreId && st.task_id !== pendingItem.coreId) save({ task_id: pendingItem.coreId });   /* so closing the page keeps it */
    if (s === 'first_cards') {
      if (!guidedId || !Store.item(guidedId)) { var f = firstCard(); if (f) guidedId = f.id; }
      var g = guidedId ? Store.item(guidedId) : null;
      if (g && !Store.inQueue(g.id)) { advancing = true; return toTour().then(function () { advancing = false; }, function () { advancing = false; }); }   /* you decided: the Guide next */
    } else if (s === 'sources') {
      /* Fuzz's own task: handed over, he asks the app what it can reach and a question per source comes to Triage. It's
         answered when it's done, handed back, or put off; not while he's still asking. */
      var k = st.kickoff_task ? Store.item('t' + st.kickoff_task) : null;
      if (k && (Store.inQueue(k.id) || k.state !== 'triage')) landSince = 0;
      if (k && !Store.inQueue(k.id)) {
        var busy = k.state === 'queued' || k.state === 'working' || k.state === 'review';
        /* Back in Triage with no card yet: tasks and cards are fetched one after the other, so its card may be a moment behind.
           Look again before calling it answered */
        if (k.state === 'triage') {
          landSince = landSince || Date.now();
          if (Date.now() - landSince < 4000) {
            if (!landing) landing = setTimeout(function () { var again = function () { landing = 0; advance(); }; Live.look().then(again, again); }, 1500);
            return;
          }
        }
        kickoffSince = kickoffSince || Date.now();
        if (busy && !kickoffLater && Date.now() - kickoffSince < 5 * 60000) return;   /* a stuck run never traps the sitting */
        return finish('acted');
      }
    }
    refresh();
  }
  var landing = 0, landSince = 0;   /* the wait for that card */
  var kickoffLater = false;   /* you put the last of the source questions off: that's an answer, so the sitting goes on */
  function watchCard() {
    if (!st || st.done || finishing) return;
    if (Live.on()) return advance();
    if (st.step !== 'first_cards' || !guidedId) return;
    if (!Store.inQueue(guidedId) && Store.item(guidedId)) afterCard(Store.item(guidedId));
  }
  /* The demo: you decided the one card, so the Guide tour is next */
  function afterCard(it) {
    if (finishing) return;
    finishing = true;
    ack('first_cards').then(function () {
      finishing = false; startTour();
    });
  }

  /* ---------- 11. Hand-over: the sitting ends on the Guide, with nothing owed ---------- */
  function finish(how) {
    if (finishing || !st || st.done) return;
    finishing = true;
    clearInterval(ticker); ticker = 0;
    var patch = { done: true }; if (how === 'skip') patch.skipped = true;
    save(patch).then(function () {
      finishing = false; calm(false); chrome('done'); unpoint();
      setupShown = true;   /* the sitting ends on this line; setup cards wait for another visit */
      quietUntil = Date.now() + 12000;   /* and no later tip talks over it */
      if (how === 'skip') Say.tell('Okay. Settings has the tour if you want it.');
      else if (how === 'lost') Say.tell('Okay. That one’s gone. Start from the Guide whenever you’re ready.');
      else if (Live.on()) Say.tell('That’s you set up. Whenever you come back, start here, on the Guide. I’ll have it ready.', { ms: 9000 });
      else Say.tell('For now I only know what you type. Connect a source and I’ll find asks myself.', { ms: 9000 });
      if (how === 'acted') Reveal.tip('undo');   /* Undo was shown in use at step 5; it isn't said again */
      App.navigate('#/guide');
    });
  }

  /* ---------- Setup cards, after the onboarding, one at a time, after real work ---------- */
  /* Fuzz's first question, waiting in Triage while he reads up on your task: when you work. One key
     answers it, which makes it an easy first card. Skipping keeps the usual hours. */
  var hoursSkipped = false;
  function hoursQuestion() {
    return !!(st && Live.on() && active() && st.step === 'hours' && !st.hours_set && !hoursSkipped);
  }
  function answerHours(body) {
    return Live.saveHours(body).then(function (h) { hours = h; st.hours = h; st.hours_set = true; return h; });
  }

  /* peek: whether one would show, without using up this visit's one */
  function setupCard(cleared, peek) {
    if (hoursQuestion()) return { name: 'hours', hours: hours || st.hours || { hours: [8, 18.5], weekends: false } };
    /* Step 7: a few cards that help Fuzz get to know you. They show whatever else is waiting, and never wait on "real
       work": they are what the wait is for. (What you can do with a task is a bubble on the first card, CARD_TOUR.) */
    if (st && Live.on() && active() && st.know_card) {
      var k = st.know_card;
      if (st.step !== 'wait') return null;   /* a step that has just moved on may still hold the last step's card */
      if (k.name === 'theme' && App.prefs().theme !== 'terracotta') { answerSetup('theme', 'yes'); return null; }   /* already picked */
      return k;
    }
    if (setupShown || !st || !st.done || cleared < 1) return null;
    var c = st.setup_card;
    if (!c) return null;
    /* The theme card has nothing to offer someone who already picked one */
    if (c.name === 'theme' && App.prefs().theme !== 'terracotta') { answerSetup('theme', 'yes'); return null; }
    if (c.name === 'lookup' && !Live.on()) return null;
    if (c.name === 'hours') c = Object.assign({}, c, { hours: hours || st.hours || { hours: [8, 18.5], weekends: false } });
    if (peek) return c;
    setupShown = true;
    return c;
  }
  function answerKnow(name, answer) { return Live.know(name, answer).then(function (r) { st = r; return r; }); }
  function answerSetup(name, answer) {
    if (!Live.on()) { st.setup[name] = { status: answer === 'yes' ? 'answered' : 'later' }; st.setup_card = null; saveLocal(); return Promise.resolve(st); }
    return Live.answerSetup(name, answer).then(function (r) { st = r; return r; });
  }

  /* ---------- Events ---------- */
  function onClick(e) {
    var b = e.target.closest('button, a'); if (!b || !root) return;
    if (b.dataset.app) { pickApp(b.dataset.app); return; }
    var a = b.dataset.onb; if (!a) return;
    if (a === 'retry') return setUp(chosen, true);
    if (a === 'recheck') { apps = null; appState = {}; return loadApps(); }
    if (a === 'demo') { Live.useDemo(); location.hash = '#/welcome'; try { localStorage.setItem(LOCAL, JSON.stringify(Object.assign(blank(), { step: 'dump' }))); } catch (x) {} location.reload(); return; }
    if (a === 'skip') return finish('skip');
    if (a === 'hello') return ack('intro').then(paint);
    if (a === 'calyes') return allowCalendar();
    if (a === 'calfile') return useFile();
    if (a === 'again') return downloadTriageFile();
    if (a === 'bookeddone') return ack('booked').then(paint);   /* step 6: your own words */
    if (a === 'nodump') {
      advancing = true;   /* this moves the page on itself: a re-read meanwhile mustn't start the tour as well */
      return ack('nodump').then(function () {
        advancing = false; noDump = true;   /* the Guide says NODUMP_LINE in place of its own */
        startTour();
      }, function () { advancing = false; });
    }
  }
  function onSubmit(e) { if (e.target.id === 'onb-form') { e.preventDefault(); submitForm(); } }
  function onChange(e) {
    var t = e.target;
    if (t.id === 'onb-name') formName = t.value;
  }
  /* Enter on the ready screen from anywhere on the page */
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' || !root || e.defaultPrevented) return;
    var go = root.querySelector('[data-onb="hello"], [data-onb="bookeddone"], [data-onb="calyes"]:not([disabled])'); if (!go) return;   /* Nice to meet you, Next, Yes */
    var t = e.target; if (t && /^(INPUT|TEXTAREA|SELECT|BUTTON|A|SUMMARY)$/.test(t.tagName)) return;
    e.preventDefault(); go.click();
  });

  /* ---------- Hooks for the rest of the app ---------- */
  window.Onboard = {
    view: V,
    /* At boot: resume where you left off. Returns the hash to open, or null to carry on as usual. */
    start: function () {
      Reveal.bind({ st: function () { return st; }, save: save, active: active, quietUntil: function () { return quietUntil; } });
      Pointer.onOfferGone(Reveal.offerSaid);
      return load().then(function () {
        Store.on(watchCard);
        startPointing();   /* the sitting's pointers, and the slow reveal's offers after it */
        if (!active()) { chrome('done'); return null; }
        calm(true); chrome(st.step);
        CardActions.hiding(function (verb) { return hidesLaterAndBook() && ['schedule', 'book', 'helpstart', 'startfocus'].indexOf(verb) > -1; });   /* the sitting's cards as storyboarded: no way to work on it that it hasn't shown yet */
        var s = st.step;
        if (!Live.on()) {
          if (s === 'tour') { tourKind = 'guide'; tourAt = 0; setTimeout(tourShow, 600); return '#/guide'; }
          if (s === 'first_cards') { var it = taskItem(); if (it && Store.inQueue(it.id)) { Store.pick(it.id); return '#/triage'; } st.step = 'wait'; demoAt(); }
          return '#/welcome';
        }
        /* The core knows the step. A step that needs something made makes it, so closing the page anywhere comes back to it. */
        if (s === 'tour') { tourKind = 'guide'; tourAt = 0; setTimeout(tourShow, 600); return '#/guide'; }
        if (s === 'triage_time' && !st.triage) return Live.triageTime().then(function (r) { st = r; return Live.sync(); }).then(function () { pickTT(); return '#/triage'; });
        if (s === 'triage_time') { pickTT(); return '#/triage'; }
        if (s === 'sources') return (st.kickoff_task ? Promise.resolve() : Live.kickoff().then(function (r) { st = r; }))
          .then(function () { return Live.sync(); }).then(function () { pickKickoff(); return '#/triage'; });
        if (s === 'first_cards') { setTimeout(advance, 600); return Live.sync().then(function () { var f = firstCard(); if (f) { guidedId = f.id; Store.pick(f.id); } return '#/triage'; }); }
        return where(s);
      }, function () { chrome('done'); return null; });
    },
    active: active,
    /* N is the way into New, except where it would skip what Fuzz needs: the form, and Fuzz's own cards before the dump */
    blocksCapture: function () { return active() && !!(st.at && st.at.blocks_capture); },
    /* On New during the onboarding: dictation tip, Dump mode on by default (step 6) with its split waiting if the page was
       closed mid-review, and Esc leads back here */
    onCapture: function () {
      var can = window.Dictate && Dictate.supported;   /* a tip for something this browser can't do isn't said */
      /* step 3: the starter in the box, and no Dump mode yet (it would skip the ask) */
      if (active() && Live.on() && st.step === 'ask') return { tip: can ? Reveal.tip('dictate') || Reveal.tipLine('dictate') : null, back: '#/welcome', starter: STARTER, noDump: true };
      if (active() && Live.on() && ['dump', 'review'].indexOf(st.step) > -1) {
        return { tip: can ? Reveal.tip('dictate') || Reveal.tipLine('dictate') : null, back: '#/welcome', dump: true, review: st.step === 'review' ? st.dump_id : null };
      }
      /* the demo's dump step: one thing, typed (no Triage time there, so no starter) */
      if (active() && st.step === 'dump') return { tip: can ? Reveal.tip('dictate') || Reveal.tipLine('dictate') : null, back: '#/welcome' };
      var t = can && Reveal.tip('dictate');
      return t ? { tip: t } : null;
    },
    /* Step 3: what you hand over goes to Fuzz as your ask for Triage time (the core decides: the starter as it was, or your own
       task beside Fuzz's Triage time). Returns a promise when it took it, so New doesn't capture it as well. */
    takeCapture: function (text) {
      if (!active() || !Live.on() || st.step !== 'ask') return null;
      return Live.triageTimeAsk(text).then(function (r) {
        st = r;
        return Live.sync().then(function () {
          Say.tell(HOURS_LINE, { ms: 9000 });
          App.navigate('#/guide');
        });
      });
    },
    /* A task typed on New (Dump mode off) is a dump of one: Fuzz works on it, and the sitting goes on. The demo's goes to its wait page. */
    captured: function (it) {
      if (!active() || st.step !== 'dump') return false;
      pendingItem = it;
      /* Go on once the core has the step: Triage asks it which card is next */
      ack('dump', { task_id: it.coreId || null }).then(function () { App.navigate(Live.on() ? '#/guide' : '#/welcome'); });
      return true;
    },
    /* Dump mode, step 6: the split is kept until you've seen it; once made, Fuzz works on it and the sitting goes on */
    /* New started the dump (with review, so the core makes it the sitting's) or deleted it: the page is already where those
       steps live, so it moves its own step at once rather than have a re-read send it anywhere */
    dumpStarted: function (id) { if (active()) { st.step = 'review'; st.dump_id = id; } },
    dumpDiscarded: function () { if (active()) { st.step = 'dump'; st.dump_id = null; } },
    dumped: function (res) {
      var mine = function () { advancing = false; };
      /* this moves the page on itself, so a re-read meanwhile only updates what it knows */
      return settled().then(function () { advancing = true; }).then(load).then(function () { return Live.sync(); }).then(function () { return storeHas(st.task_ids || [], 4000); }).then(function () {
        if (!active()) return;
        /* Back at once (nothing gathers, or Fuzz was quick): part 1 is skipped, and part 2 comes with the first card */
        if (st.step === 'first_cards') return enterCards();   /* back at once: nothing to look into */
        if (st.step === 'tour') {
          Say.tell('Nothing needed doing, so I’ve kept it all. Nothing is lost.', { ms: 9000 });
          return startTour();
        }
        if (st.step !== 'wait') return goStep();   /* undone while this was still finishing */
        Say.tell(WAIT_LINE, { ms: 9000 });
        App.navigate('#/guide');
      }).then(mine, function (e) { mine(); throw e; });
    },
    guide: guide,
    /* What Fuzz says on the Guide during the sitting, in place of its everyday line, or null */
    guideLine: function () { return !st || !active() || !Live.on() ? null : st.step === 'hours' ? HOURS_LINE : st.step === 'wait' ? WAIT_LINE : st.step === 'tour' && noDump ? NODUMP_LINE : null; },
    /* The first check-in: true when Fuzz explains its answers (a bubble on them), once */
    checkinWalk: checkinWalk,
    /* Fuzz's "What usually gets in your way?" task waits out of Triage until the wait, so it never comes before the
       sitting's own cards (hours, Triage time); after the wait, or outside the sitting, it's an ordinary card */
    holds: function (it) { return !!(it && it.blockerQ && st && active() && Live.on() && ['wait', 'first_cards', 'tour', 'sources', 'done'].indexOf(st.step) < 0); },
    skipGuide: function () { finish('skip'); },
    tip: function (key, peek) { return Reveal.tip(key, peek); },
    setupCard: setupCard,
    /* Something for Triage to show: the hours question, one of Fuzz's get-to-know-you cards, or (while he works on the dump) his
       "looking into it" page, so the Guide's Triage row is never greyed out on the way in */
    hasQuestion: function () { return hoursQuestion() || !!(st && Live.on() && active() && (st.know_card || st.step === 'wait')); },
    answerHours: answerHours,
    kickoffLater: function () { kickoffLater = true; advance(); },
    skipHours: function () { hoursSkipped = true; },
    /* Step 7's two questions: one tap each; Not now (Esc) is an answer and comes back once as a setup card */
    answerKnow: answerKnow,
    /* Fuzz's line while he works on the dump and there's nothing else to show */
    waiting: function () {
      if (!st || !active() || !Live.on()) return null;
      if (st.step === 'wait') return 'dump';
      var k = st.step === 'sources' && st.kickoff_task ? Store.item('t' + st.kickoff_task) : null;
      return k && !Store.inQueue(k.id) && (k.state === 'queued' || k.state === 'working') ? 'sources' : null;
    },
    /* Answered (or skipped): Fuzz's own task, Triage time, is next in Triage */
    questionDone: function () {
      /* skipped: that's an answer too. Then Triage time (made once), or your own words if it's already on the calendar */
      /* the core has moved the Triage time card's times to your hours; it's next */
      return (hoursSkipped ? ack('hours') : load()).then(function () { return arrive(); });
    },
    clock: clock,
    hourSteps: HOURS,
    answerSetup: answerSetup,
    /* Settings > Show me around again: the intro and the tips, from the start */
    again: function () {
      setupShown = true; Pointer.reset();
      return save({ again: true }).then(function () { st.needed = true; calm(true); chrome('intro'); startPointing(); App.navigate('#/welcome'); if (location.hash === '#/welcome' && root) paint(); });
    },
    /* For tests */
    _cleared: function (n) { Reveal._cleared(n); }
  };
  /* The first sitting doesn't show Later or Book time on a card yet: Fuzz offers them when he thinks a card suits one (the
     slow reveal). Until the sitting is over, a card's actions are Hand it to me, Done, and Tell Fuzz. */
  function hidesLaterAndBook() {
    return !!(st && !st.done && active() && st.at && st.at.hides && st.at.hides.length);
  }
  function pickTT() {
    var it = st && st.triage ? Store.item('t' + st.triage.task_id) : null;
    if (it && Store.inQueue(it.id)) Store.pick(it.id);
  }
})();
