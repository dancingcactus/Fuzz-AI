/* New (the screen used to be New task). Capture costs nothing (principle 8): type or dictate, no categories, triage happens later.
   Layout comes from the Triage Queue mockup's Capture board. */
(function () {
  var V = {};
  var esc = UI.esc;
  var root, unsub = null, timer = 0, moodTimer = 0, boredTimer = 0, listening = false, attached = [], confirm = '', draft = '', escKey = null, unhold = null, docDrag = null;
  /* New task's +: Series, Person, Source, Artifact and Upload a file (docs/series.md, "Starting one yourself").
     serPick: the series this goes into ({id, name}), or {start: true} to start a new one from it. refs: who it's for
     or about, a message or page Fuzz should read, something Fuzz already made: they join the task's sources. */
  var serPick = null, refs = { people: [], links: [], artifacts: [] }, plusOpen = false, panel = null, panelQ = '', outsideClick = null;
  var found = { people: [], artifacts: null }, findAsk = 0;
  /* Dump mode (docs/dump-mode.md): a mode of this box. Sort it out splits what you wrote and adds the tasks, a best guess
     that one Undo takes back. polls: the sorts still on their way. The offer is the quiet "Looks like a few things" line next
     to the switch, shown at most once for a draft and never over what you're typing. */
  var dumpOn = false, polls = {}, offerSeen = false, sortMsg = '', sortAt = 0, ui = null;   /* ui: what the mounted view lets a finished sort do (null when New isn't on screen) */
  function stopPoll(id) { clearInterval(polls[id]); delete polls[id]; }
  /* A sort is made as the split comes back, or it fails. The core has the result either way, so the screen reloads from it. */
  function sortDone(r, deep) {
    var n = (r.task_ids || []).length, ok = r.state === 'committed';
    if (ok) Promise.resolve(Live.sync()).catch(function () { /* the next sync catches up */ });
    else if (!draft.trim()) draft = r.text || '';   /* it didn't come: your words go back in the box, if it's empty */
    sortAt = Date.now();
    var saved = ok ? r.saved_for || [] : [], forThem = saved.length ? 'What’s for ' + andList(saved.map(function (p) { return p.first; })) + ' is on ' + pagesOf(saved) : '';
    sortMsg = !ok ? 'I couldn’t sort that one. Your words are back in the box.'
      : saved.length ? 'Sorted. ' + forThem + (n ? ', and the rest ' + (deep ? 'is in your Focus time.' : 'is waiting in Triage.') : '.')
      : n ? 'Sorted. ' + (n === 1 ? 'It’s' : 'They’re') + (deep ? ' in your Focus time.' : ' waiting in Triage.') : 'Sorted. There was nothing to do in it, and it’s all kept.';
    if (ui) ui.sorted(ok);
  }
  function pollDump(id, deep) {
    polls[id] = setInterval(function () {
      Live.dumpGet(id).then(function (r) {
        if (!polls[id] || r.state === 'splitting') return;
        stopPoll(id);
        sortDone(r, deep);
      }, function () { /* a blip: the next poll tries again */ });
    }, 1200);
  }
  /* The review (the first sitting's step 6, docs/dump-mode.md): a dump started with review waits after its split for you to
     keep it, change it or go back to your words. Kept here, not in the view, so New drawn again comes back to it.
     review: {id, state, items, text} as GET /dumps/<id> has it, items changed in place as you edit them. */
  var review = null, reviewPoll = 0;
  var DUMP_GROUPS = [['task', 'Tasks I’ll look into'], ['discuss', 'To discuss with someone'], ['later', 'For later'], ['note', 'Kept as notes'], ['done', 'Already done, or not yours']];
  /* Who an item is for (docs/one-on-ones.md, 2): to discuss with them, a task you owe them, or one you're waiting on them for */
  function forWhom(it) {
    if (!it.person) return '';
    var first = it.person.indexOf('@') > -1 ? it.person : it.person.split(/\s+/)[0];
    return it.group === 'discuss' ? 'For ' + first : it.group === 'task' ? (it.waiting ? 'Waiting on ' : 'You owe ') + first : '';
  }
  /* "on Priya’s page", "on Priya’s and Jo’s pages" */
  function andList(a) { return a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]; }
  function pagesOf(saved) { return andList(saved.map(function (p) { return p.first + '’s'; })) + (saved.length === 1 ? ' page' : ' pages'); }
  function reviewHTML() {
    if (!review) return '';
    if (review.state === 'splitting') return '<h1 id="dump-h" class="cap-title" tabindex="-1">Sorting it out</h1><p class="meta" role="status"><span class="spin" aria-hidden="true"></span> Nothing is made until you say.</p>';
    if (review.state === 'failed') return '<h1 id="dump-h" class="cap-title" tabindex="-1">I couldn’t sort that one</h1><p class="meta">Your words are safe. Keep them as one task, or go back and change them.</p>' +
      '<div class="actions cap-actions"><button type="button" class="btn primary" id="dump-one">Keep it as one task</button><button type="button" class="btn" id="dump-back">Edit my words</button></div>';
    var h = '<h1 id="dump-h" class="cap-title" tabindex="-1">Here’s how I’d sort it</h1><p class="meta">Untick anything you don’t want. Nothing is made until you say.</p>';
    DUMP_GROUPS.forEach(function (g) {
      var rows = review.items.map(function (it, i) { return it.group === g[0] ? { it: it, i: i } : null; }).filter(Boolean);
      if (!rows.length) return;
      h += '<fieldset class="dump-group"><legend>' + g[1] + '</legend><ul class="dump-list">' + rows.map(function (r) {
        return '<li class="dump-item"><label class="check dump-keep"><input type="checkbox" data-dk="' + r.i + '"' + (r.it.keep ? ' checked' : '') + '><span class="sr">Keep: ' + esc(r.it.text) + '</span></label>' +
          '<span class="dump-what">' + (forWhom(r.it) ? '<small class="dump-for">' + esc(forWhom(r.it)) + '</small>' : '') +
          '<input class="fld dump-text" type="text" data-dt="' + r.i + '" value="' + esc(r.it.text) + '" aria-label="Item ' + (r.i + 1) + (forWhom(r.it) ? ', ' + esc(forWhom(r.it)) : '') + '"></span>' +
          '<select class="dump-kind" data-dg="' + r.i + '" aria-label="Where it goes">' + DUMP_GROUPS.filter(function (o) { return o[0] !== 'discuss' || r.it.person; }).map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === r.it.group ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></li>';
      }).join('') + '</ul></fieldset>';
    });
    return h + '<div class="actions cap-actions"><button type="button" class="btn primary" id="dump-go">Keep these</button><button type="button" class="btn" id="dump-back">Edit my words</button></div>';
  }
  var STARTER_LINE = 'Let’s start with a simple task. Change it if you like.';
  var starterShown = false;   /* the starter is put in the box once per page load */
  function lineCount(t) { return String(t || '').split('\n').filter(function (l) { return l.trim(); }).length; }
  function looksLikeAFew(t) { return lineCount(t) >= 3; }
  var PLUS_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
  var UP_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M4 20h16"/></svg>';
  var PERSON_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>';
  var LINK_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>';
  var FILE_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H6v18h12V7z"/><path d="M14 3v4h4"/></svg>';
  var X_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  var PLUS_ITEMS = [['series', 'Series', 'Put it in one, or start a new one from this'], ['person', 'Person', 'Who it’s for, or who it’s about'],
    ['source', 'Source', 'An email, Slack thread or meeting Fuzz should read'], ['artifact', 'Artifact', 'Something Fuzz already made'],
    ['upload', 'Upload a file', 'Or drop it on the box']];
  function plusIcon(k) { return { series: SeriesView.ICON, person: PERSON_SVG, source: LINK_SVG, artifact: FILE_SVG, upload: UP_SVG }[k]; }
  /* Back to the + list, at the top of every panel; it stays put while the panel scrolls */
  var BACK_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>';
  function backHTML(what) { return '<button type="button" class="plusback" data-plusback aria-label="Back to the list">' + BACK_SVG + '<b>' + what + '</b></button>'; }
  function roleShort(s) { return s.role_label ? s.role_label.replace(/ it$/, '') : ''; }
  function emptyRefs() { return { people: [], links: [], artifacts: [] }; }
  /* The Series panel: find one, start a new one from this, one Fuzz has been watching, or one of yours */
  function seriesPanelHTML() {
    var all = Store.seriesList(), q = panelQ.trim().toLowerCase();
    var match = function (s) { return !q || s.name.toLowerCase().indexOf(q) > -1; };
    var watching = all.filter(function (s) { return s.section === 'watching' && match(s); });
    var yours = all.filter(function (s) { return ['new', 'going', 'quiet'].indexOf(s.section) > -1 && match(s); });
    var row = function (s, sub) { return '<button type="button" role="menuitem" class="opt" data-serpick="' + s.id + '"><span><b>' + esc(s.name) + '</b><small>' + esc(sub) + '</small></span></button>'; };
    return '<div class="cap-series" id="cap-series"><div class="cap-phead">' + backHTML('Series') + '<label class="sr" for="cap-q">Find a series</label><input id="cap-q" class="fld" type="search" autocomplete="off" placeholder="Find a series" value="' + esc(panelQ) + '"></div>' +
      '<button type="button" role="menuitem" class="opt" data-serstart><span><b>Start a new series from this</b><small>Fuzz gathers the tasks, people and places that go with it. You check them in Triage.</small></span></button>' +
      (watching.length ? '<p class="grp">Fuzz has been watching</p>' + watching.map(function (s) { return row(s, (s.open + s.done) + ' tasks look like the same thing. Start from these.'); }).join('') : '') +
      (yours.length ? '<p class="grp">Your series</p>' + yours.map(function (s) { return row(s, [roleShort(s), s.section === 'quiet' ? 'quiet' : s.section === 'new' ? 'waiting for your OK' : ''].filter(Boolean).join(' · ')); }).join('') : '') +
      (q && !watching.length && !yours.length ? '<p class="meta">No series called that. Start a new one from this?</p>' : '') + '</div>';
  }
  /* Person: someone Fuzz knows (or a name you type), and whether it's for them or about them */
  function personPanelHTML() {
    var q = panelQ.trim(), list = found.people || [];
    var row = function (p, i) {
      return '<div class="opt cap-person"><span><b>' + esc(p.name) + '</b>' + (p.email ? '<small>' + esc(p.email) + '</small>' : '') + '</span>' +
        '<span class="scard-acts"><button type="button" class="btn small" data-person="' + i + '" data-role="for">For them</button><button type="button" class="btn small" data-person="' + i + '" data-role="about">About them</button></span></div>';
    };
    return '<div class="cap-series" id="cap-series"><div class="cap-phead">' + backHTML('Person') + '<label class="sr" for="cap-q">Find a person</label><input id="cap-q" class="fld" type="search" autocomplete="off" placeholder="A name or an email" value="' + esc(panelQ) + '"></div>' +
      list.map(row).join('') + (q && !list.some(function (p) { return p.name.toLowerCase() === q.toLowerCase(); }) ? row({ name: q, email: /@/.test(q) ? q : '' }, -1) : '') +
      (!q && !list.length ? '<p class="meta">Type a name. Fuzz suggests the people it knows.</p>' : '') + '</div>';
  }
  /* Source: the link to an email, a Slack thread, a meeting's notes or a page */
  function sourcePanelHTML() {
    return '<form class="cap-series" id="cap-series" data-form="source"><div class="cap-phead">' + backHTML('Source') + '</div><label class="cap-flabel" for="cap-q">A link Fuzz should read</label><input id="cap-q" class="fld" type="url" autocomplete="off" placeholder="https://… (an email, a Slack thread, a meeting’s notes)" value="' + esc(panelQ) + '">' +
      '<p class="meta">Fuzz reads it with your task. Copy the link from Outlook, Slack or the notes.</p><button class="btn small primary">Add it</button></form>';
  }
  /* Artifact: something Fuzz already wrote, for this task to build on */
  function artifactPanelHTML() {
    var q = panelQ.trim().toLowerCase(), list = found.artifacts;
    var body = list === null ? '<p class="meta">Looking…</p>' : !list.length ? '<p class="meta">Fuzz hasn’t made anything yet.</p>' :
      list.filter(function (a) { return !q || (a.name + ' ' + a.task).toLowerCase().indexOf(q) > -1; }).slice(0, 8).map(function (a, i) {
        return '<button type="button" role="menuitem" class="opt" data-artifact="' + esc(a.id) + '"><span><b>' + esc(a.name) + '</b><small>For ' + esc(a.task || 'a task') + '</small></span></button>';
      }).join('');
    return '<div class="cap-series" id="cap-series"><div class="cap-phead">' + backHTML('Artifact') + '<label class="sr" for="cap-q">Find something Fuzz made</label><input id="cap-q" class="fld" type="search" autocomplete="off" placeholder="Find something Fuzz made" value="' + esc(panelQ) + '"></div>' + body + '</div>';
  }
  function plusHTML() {
    var body = panel === 'series' ? seriesPanelHTML() : panel === 'person' ? personPanelHTML() : panel === 'source' ? sourcePanelHTML()
      : panel === 'artifact' ? artifactPanelHTML() : PLUS_ITEMS.map(function (x) {
        return '<button type="button" role="menuitem" class="opt" data-plus="' + x[0] + '">' + plusIcon(x[0]) + '<span><b>' + x[1] + '</b><small>' + x[2] + '</small></span></button>';
      }).join('');
    return Composer.plus({ btnId: 'cap-plus', menuId: 'cap-plusmenu', cls: 'cap-plus', open: plusOpen, label: 'Add a series, a person, a source or a file', body: body });
  }
  function chip(icon, label, what, i) {
    return '<li class="file serpick">' + icon.replace(/width="20" height="20"/, 'width="16" height="16"') + '<span>' + esc(label) + '</span>' +
      '<button type="button" class="iconbtn" data-unpick="' + what + '" data-i="' + i + '" aria-label="Take off: ' + esc(label) + '">' + X_SVG + '</button></li>';
  }
  function pickHTML() {
    var h = serPick ? chip(SeriesView.ICON, serPick.start ? 'New series from this' : 'Part of ' + serPick.name, 'series', 0) : '';
    refs.people.forEach(function (p, i) { h += chip(PERSON_SVG, (p.role === 'about' ? 'About ' : 'For ') + p.name, 'people', i); });
    refs.links.forEach(function (l, i) { h += chip(LINK_SVG, l.replace(/^https?:\/\//, '').slice(0, 60), 'links', i); });
    refs.artifacts.forEach(function (a, i) { h += chip(FILE_SVG, a.name, 'artifacts', i); });
    return h;
  }
  var IDLE_LINE = 'Get it out of your head. I’ll sort it later.';

  function statusFor(c) {
    var it = c.ref ? Store.item(c.ref) : null;
    if (!it) return { text: c.status || 'Waiting in triage', tone: c.tone || 'muted' };
    var map = {
      triage: it.capturedAt && Date.now() - it.capturedAt < 6000 ? ['Fuzz is gathering context', 'accent'] : ['Waiting in triage', 'muted'],
      working: ['Fuzz is working on it', 'accent'], 'queued': ['Next up with Fuzz', 'muted'], review: ['Draft ready for your OK', 'warn'], mine: ['With you', 'muted'], session: ['Open in ' + Store.workIn, 'muted'],
      scheduled: ['Scheduled', 'muted'], parked: ['Parked', 'muted'], waiting: ['Waiting on others', 'warn'], done: ['Done', 'ok'], letgo: ['Let go', 'muted'], dropped: ['Dropped', 'muted'], resolved: ['Done', 'ok']
    };
    var m = it.gathering ? ['Fuzz is gathering context', 'accent'] : map[it.state] || ['Waiting in triage', 'muted'];
    if (c.doc && it.state === 'triage') m = ['Added to triage with the document', 'ok'];
    return { text: m[0], tone: m[1] };
  }

  function listHTML() {
    return Store.get().captured.map(function (c) {
      var s = statusFor(c);
      return '<li class="cap-item"><span class="cap-text">' + (c.doc ? '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>' : '') + esc(c.text) + '</span>' +
        '<span class="cap-meta">' + UI.pill(s.text, s.tone) + '<span>' + esc(c.time) + '</span></span></li>';
    }).join('');
  }
  function attachedHTML() {
    return attached.map(function (f, i) {
      var n = f.name;
      return '<li class="file"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg><span>' + esc(n) + '</span>' +
        '<button type="button" class="iconbtn" data-rm="' + i + '" aria-label="Remove ' + esc(n) + '"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></li>';
    }).join('');
  }

  V.mount = function (container, info) {
    root = container; listening = false; confirm = sortMsg && Date.now() - sortAt < 20000 ? sortMsg : '';   /* a sort that finished as New was drawn again still says so */
    /* The Series page's Start a series: it opens with New series from this already picked */
    var startSeries = !!(info && info.params && info.params.series === 'start');
    if (startSeries) serPick = { start: true };
    /* The first New task screen teaches dictation; during the onboarding, Esc leads back to it */
    var ob = Onboard.onCapture(), canDump = Live.on() && !(ob && ob.noDump);
    if (ob && ob.dump) dumpOn = true;   /* the sitting's step 6: Dump mode is on, and its split waits for your review */
    if (ob && ob.review && (!review || review.id !== ob.review)) review = { id: ob.review, state: 'splitting', items: [] };   /* closed mid-review: back to it */
    /* Same shape as Triage: the full Fuzz on a perch with his speech bubble, then one card.
       He's for looking at; the capture confirmation reaches screen readers through Say.announce. */
    root.innerHTML = '<section class="capture" aria-labelledby="cap-h"><div class="stage cap-stage" id="stage">' +
      '<div class="fx" id="fx"></div>' +
      '<div class="perch" id="perch"><div class="pwrap" id="pwrap" aria-hidden="true">' + window.FUZZ_SVG + '</div><div class="bubble" id="bubble"></div></div>' +
      '<div class="card cap-card">' +
        '<h1 id="cap-h" class="cap-title">What is on your mind?</h1>' +
        /* The same box as Tell Fuzz on a Triage card: the field, with + and the mic inside it and what you added
           beside them. The field has focus; while a file is dragged over the page, the box is the drop zone. */
        '<div class="cap-drop instr" id="drop"><label class="sr" for="cap-text">New</label>' +
          Composer.box({ id: 'cap-text', rows: 4, placeholder: 'For example: send Sam the slides from Tuesday', describedBy: ob && ob.tip ? 'cap-tip' : '',
            tools: Composer.bar({ plus: '<span class="cap-plusrow" id="cap-plusrow">' + plusHTML() + '</span>', mic: { for: 'cap-text', label: 'Dictate', id: 'cap-mic' },
              after: '<ul class="files" id="files" aria-label="Attached documents and the series"></ul>' }),
            typing: [['⌘ Enter', 'Capture'], ['Esc', 'Back']] }) +
          '<div class="cap-dropzone" aria-hidden="true"><b>Drop it here</b><small>Fuzz reads it along with your task.</small></div>' +
          '<input type="file" id="file" multiple hidden></div>' +
        /* Dump mode's switch, and the quiet offer to its right: a reserved row, so it never moves what you're typing, and it never takes focus */
        '<div class="cap-modebar">' + (canDump ? '<button type="button" role="switch" aria-checked="false" class="cap-switch" id="cap-dumpmode" title="Pour it all out: Fuzz sorts it into tasks and adds them. Undo takes them back."><span class="cap-track" aria-hidden="true"><span class="cap-knob"></span></span><span>Dump mode</span></button>' : '') +
          '<p class="cap-offer" id="cap-offer" aria-live="polite"></p></div>' +
        (ob && ob.tip && Dictate.supported ? '<p class="cap-tip" id="cap-tip">' + Fuzz.mini('good', { cls: 'tip-fz' }) + '<span>' + esc(ob.tip) + '</span></p>' : '') +
        '<div class="actions cap-actions"><button type="button" class="btn primary" id="cap-go" disabled><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>Capture</button>' +
          '</div>' +
      '</div>' +
      '<div class="card cap-card dump-review" id="dump-review" aria-labelledby="dump-h" hidden></div></div>' +
      '<section class="recent"><h2>Captured recently</h2><ul class="cap-list" id="cap-list"></ul>' +
        '<p class="fine">Tasks from email, Slack and meetings arrive in triage on their own, so you only need to capture the ones that start in your head.</p></section></section>';
    var $ = function (s) { return root.querySelector(s); };
    var ta = $('#cap-text'), go = $('#cap-go');
    function sync() { go.disabled = ta.value.trim() === '' && attached.length === 0; }
    function paintFiles() { $('#files').innerHTML = pickHTML() + attachedHTML(); sync(); }
    function paintPlus() { $('#cap-plusrow').innerHTML = plusHTML(); }
    function closePlus(focus) { plusOpen = false; panel = null; panelQ = ''; paintPlus(); if (focus) $('#cap-plus').focus(); }
    function backToList() { panel = null; panelQ = ''; paintPlus(); var f = root.querySelector('#cap-plusmenu [data-plus="series"]'); if (f) f.focus(); }
    function picked(say) { closePlus(); paintFiles(); ta.focus(); if (say) Fuzz.say(say, { type: false }); }
    /* People and artifacts come from the core (live) or the demo's own */
    function findPeople() {
      var ask = ++findAsk, q = panelQ.trim();
      var done = function (list) { if (ask === findAsk && panel === 'person') { found.people = list; paintPanelKeepingFocus(); } };
      if (Live.on()) Live.people(q).then(function (r) { done(r.people || []); }, function () { done([]); });
      else {
        var seen = {}, out = [];
        Store.get().items.forEach(function (it) { (it.people || []).forEach(function (p) { if (!seen[p.name] && (!q || p.name.toLowerCase().indexOf(q.toLowerCase()) > -1)) { seen[p.name] = true; out.push({ name: p.name, email: p.email || '' }); } }); });
        done(out.slice(0, 6));
      }
    }
    function findArtifacts() {
      found.artifacts = null;
      if (!Live.on()) { found.artifacts = (window.Samples || []).map(function (s) { return { id: s.id, name: s.name, task: s.taskTitle || '' }; }); return; }
      Live.artifacts().then(function (r) {
        found.artifacts = (r.artifacts || []).filter(function (a) { return a.role !== 'memory' && /^\d+$/.test(String(a.source_id)); })
          .map(function (a) { return { id: a.source_id, name: a.name, task: a.task && a.task.title }; });
        if (panel === 'artifact') paintPanelKeepingFocus();
      }, function () { found.artifacts = []; if (panel === 'artifact') paintPanelKeepingFocus(); });
    }
    function paintPanelKeepingFocus() {
      var q = $('#cap-q'), had = q && document.activeElement === q, pos = q ? q.selectionStart : 0;
      paintPlus();
      var n = $('#cap-q'); if (n && had) { n.focus(); try { n.setSelectionRange(pos, pos); } catch (e) { /* a url field has no selection */ } }
    }
    /* New task's +: Series (pick one, or start one from this), Person, Source, Artifact and Upload a file */
    $('#cap-plusrow').addEventListener('click', function (e) {
      if (e.target.closest('#cap-plus')) { plusOpen = !plusOpen; panel = null; panelQ = ''; paintPlus(); var f = root.querySelector('#cap-plusmenu [role="menuitem"]'); if (plusOpen && f) f.focus(); return; }
      if (e.target.closest('[data-plusback]')) { backToList(); return; }
      var p = e.target.closest('[data-plus]');
      if (p && p.dataset.plus === 'upload') { closePlus(); $('#file').click(); return; }
      if (p) {
        panel = p.dataset.plus; panelQ = '';
        if (panel === 'person') { found.people = []; findPeople(); }
        if (panel === 'artifact') findArtifacts();
        paintPlus(); var q = $('#cap-q'); if (q) q.focus(); return;
      }
      if (e.target.closest('[data-serstart]')) { serPick = { start: true }; picked('Capture it and I’ll gather what goes with it. You check it in Triage.'); return; }
      var sp = e.target.closest('[data-serpick]');
      if (sp) { var s = Store.seriesById(+sp.dataset.serpick); if (s) serPick = { id: s.id, name: s.name }; picked(); return; }
      var pp = e.target.closest('[data-person]');
      if (pp) {
        var i = +pp.dataset.person, who = i < 0 ? { name: panelQ.trim(), email: /@/.test(panelQ) ? panelQ.trim() : '' } : found.people[i];
        if (who && who.name) refs.people.push({ name: who.name, email: who.email || '', role: pp.dataset.role });
        picked(); return;
      }
      var ap = e.target.closest('[data-artifact]');
      if (ap) {
        var a = (found.artifacts || []).filter(function (x) { return String(x.id) === ap.dataset.artifact; })[0];
        if (a && !refs.artifacts.some(function (x) { return x.id === a.id; })) refs.artifacts.push(a);
        picked('I’ll build on that one.'); return;
      }
    });
    $('#cap-plusrow').addEventListener('submit', function (e) {
      if (!e.target.closest('[data-form="source"]')) return;
      e.preventDefault();
      var url = ($('#cap-q').value || '').trim();
      if (!/^https?:\/\/\S+$/i.test(url)) { Fuzz.say('That needs to be a full link, starting with https://', { type: false }); $('#cap-q').focus(); return; }
      if (refs.links.indexOf(url) < 0) refs.links.push(url);
      picked('I’ll read that with your task.');
    });
    $('#cap-plusrow').addEventListener('input', function (e) {
      if (e.target.id !== 'cap-q') return;
      panelQ = e.target.value;
      if (panel === 'person') findPeople();
      else if (panel !== 'source') paintPanelKeepingFocus();
    });
    $('#files').addEventListener('click', function (e) {
      var u = e.target.closest('[data-unpick]'); if (!u) return;
      if (u.dataset.unpick === 'series') serPick = null; else refs[u.dataset.unpick].splice(+u.dataset.i, 1);
      paintFiles(); ta.focus();
    });
    outsideClick = function (e) { if (plusOpen && !e.target.closest('.cap-plus')) closePlus(); };
    document.addEventListener('click', outsideClick);
    function paintList() { $('#cap-list').innerHTML = listHTML(); }
    /* What you've typed survives leaving the page, so Esc never costs you a half-written thought. */
    ta.value = draft;
    /* The first sitting's step 3 starts with a simple task already in the box (Onboard.onCapture), once: it is the user's to
       change or clear, and Fuzz says so until they do. */
    var starterOn = false;
    if (ob && ob.starter && !draft && !starterShown) { ta.value = draft = ob.starter; starterShown = starterOn = true; }
    ta.addEventListener('input', function (e) { draft = ta.value; if (starterOn && ta.value !== ob.starter) { starterOn = false; paintSay(); } sync(); nudge(); if (confirm) { confirm = ''; sortMsg = ''; paintSay(); } maybeOffer(e); });
    ta.addEventListener('keydown', function (e) { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } });
    function paintSay() { Fuzz.say(confirm || (starterOn ? STARTER_LINE : ob && ob.back ? 'One real thing on your plate. I’m listening.' : IDLE_LINE), { type: false }); }
    /* Mood for a moment, then back to idle (unless something else has changed it since). */
    function moodFor(m, ms) {
      clearTimeout(moodTimer); Fuzz.setMood(m);
      moodTimer = setTimeout(function () { if (Fuzz.mood() === m) Fuzz.setMood('idle'); }, ms);
    }
    /* Left alone with an empty field, he goes back to surfing channels. Any activity wakes him. */
    function nudge() {
      clearTimeout(boredTimer);
      if (Fuzz.mood() === 'bored') { Fuzz.setMood('idle'); paintSay(); }
      boredTimer = setTimeout(function () { if (Fuzz.mood() === 'idle' && !ta.value.trim() && !attached.length && !listening) Fuzz.startBored(); }, 30000);
    }
    function addFiles(list) {
      if (!list || !list.length) return;
      Array.prototype.forEach.call(list, function (f) { attached.push(f); }); paintFiles();
      nudge(); Fuzz.pAnim('gulp'); moodFor('eager', 1400);
      Fuzz.say(list.length === 1 ? 'Ooh, reading material. I’ll look at it with your task.' : 'A whole stack. I’ll read them with your task.', { type: false });
    }
    $('#file').addEventListener('change', function (e) { addFiles(e.target.files); e.target.value = ''; });
    /* Drag a file anywhere over the page and the box turns into a drop zone; it lights up under the file */
    var drop = $('#drop'), depth = 0;
    function hasFiles(e) { return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') > -1; }
    function endDrag() { depth = 0; root.classList.remove('cap-dragging'); drop.classList.remove('over'); }
    docDrag = {
      dragenter: function (e) { if (!hasFiles(e)) return; e.preventDefault(); if (depth++ === 0) { root.classList.add('cap-dragging'); nudge(); Fuzz.setMood('eager'); } },
      dragover: function (e) { if (!hasFiles(e)) return; e.preventDefault(); var on = drop.contains(e.target); e.dataTransfer.dropEffect = on ? 'copy' : 'none'; drop.classList.toggle('over', on); },
      dragleave: function (e) { if (hasFiles(e) && --depth <= 0) endDrag(); },
      drop: function (e) {
        if (!hasFiles(e)) return;
        e.preventDefault(); var on = drop.contains(e.target); endDrag();
        if (on) addFiles(e.dataTransfer.files);
        else Fuzz.say('Drop it on the box and I’ll read it with your task.', { type: false });
      }
    };
    Object.keys(docDrag).forEach(function (n) { window.addEventListener(n, docDrag[n]); });
    $('#files').addEventListener('click', function (e) { var b = e.target.closest('[data-rm]'); if (!b) return; attached.splice(parseInt(b.dataset.rm, 10), 1); paintFiles(); });

    /* Dictation (dictate.js): the button starts and stops it, and holding Alt (Option) + Space listens
       only while held. What you say lands after what you'd typed, words appearing as you talk. */
    var mic = $('#cap-mic');
    function opts() {
      nudge(); clearTimeout(moodTimer);
      return { done: 'Got all of that. Capture it when you’re ready.', onChange: function (on) { if (!on) maybeOffer(); listening = on; mic.setAttribute('aria-pressed', String(on)); mic.setAttribute('aria-label', on ? 'Listening… (press to stop)' : 'Dictate'); } };
    }
    mic.addEventListener('click', function () { if (Dictate.active()) Dictate.stop(); else Dictate.start(ta, opts()); });
    unhold = Dictate.hold(function () { return ta; }, opts);

    /* ---- Dump mode: Sort it out splits what you wrote and adds the tasks. The words are kept, Undo takes the tasks back. */
    function paintOffer() {
      var o = $('#cap-offer'); if (!o) return;
      o.innerHTML = offerSeen && !dumpOn && ta.value.trim() ? '<span>Looks like a few things.</span> <button type="button" class="linkbtn inline" id="cap-split">Sort them out?</button>' : '';
    }
    /* It lands with a paste, a line break or dictation, never mid-word, and then it stays until you act or clear the box */
    function maybeOffer(e) {
      if (!Live.on() || dumpOn) return;
      if (!ta.value.trim()) { offerSeen = false; paintOffer(); return; }
      if (offerSeen || !looksLikeAFew(ta.value)) return;
      if (e && e.inputType === 'insertText') return;
      offerSeen = true; paintOffer();
    }
    function paintMode() {
      var b = $('#cap-dumpmode'); if (b) b.setAttribute('aria-checked', String(dumpOn));
      go.lastChild.textContent = dumpOn ? 'Sort it out' : 'Capture';
      ta.placeholder = dumpOn ? 'Everything on your mind, in any order. I’ll sort it out.' : 'For example: send Sam the slides from Tuesday';
      paintOffer();
    }
    /* ---- The review: the split waits for you, and nothing is made until you keep it */
    function showReview() {
      var rv = $('#dump-review'), card0 = root.querySelector('.cap-card:not(.dump-review)'), on = !!review;
      rv.hidden = !on; card0.hidden = on;
      rv.innerHTML = reviewHTML();
      if (on) { var hh = $('#dump-h'); if (hh) hh.focus({ preventScroll: true }); } else ta.focus();
    }
    function pollReview() {
      clearInterval(reviewPoll);
      var mine = review;
      reviewPoll = setInterval(function () {
        if (review !== mine || !root) { clearInterval(reviewPoll); return; }
        Live.dumpGet(mine.id).then(function (r) {
          if (review !== mine || r.state === 'splitting') return;
          clearInterval(reviewPoll);
          if (r.state === 'committed') { review = null; showReview(); return; }   /* kept in another tab: the sitting moves on by itself */
          review = { id: r.id, state: r.state, items: r.items.map(function (x) { return Object.assign({}, x); }), text: r.text };
          showReview();
          var line = r.state === 'failed' ? 'I couldn’t sort that one. Nothing is lost.' : 'Here’s how I’d sort it. Nothing is made until you say.';
          Fuzz.say(line, { type: false }); Say.announce(line); Fuzz.setMood('idle');
        }, function (e) {
          if (e && e.status === 404) { clearInterval(reviewPoll); review = null; showReview(); }   /* deleted: back to your words */
        });
      }, 1200);
    }
    function startReview(text) {
      go.disabled = true;
      Live.dumpStart(text, false, true).then(function (r) {
        Dictate.abort(); ta.value = ''; draft = ''; offerSeen = false; paintOffer();
        review = { id: r.dump_id, state: 'splitting', items: [], text: text };
        Onboard.dumpStarted(r.dump_id);
        showReview(); Fuzz.setMood('thinking'); pollReview();
      }, function (e) { sync(); Fuzz.say(e.message, { type: false }); ta.focus(); });
    }
    function backToWords() {
      var words = review.text || review.items.map(function (x) { return x.text; }).join('\n'), id = review.id;
      clearInterval(reviewPoll); review = null;
      Live.dumpDelete(id).catch(function () {});
      Onboard.dumpDiscarded();
      ta.value = words; draft = words; showReview(); sync();
    }
    function keepReview(oneTask) {
      var b = $(oneTask ? '#dump-one' : '#dump-go'); if (b) b.disabled = true;
      var how = oneTask ? { oneTask: true } : {
        accept: review.items.filter(function (x) { return x.keep; }).map(function (x) { return x.id; }),
        changes: review.items.map(function (x) { return { id: x.id, text: x.text, group: x.group }; })
      };
      Store.dumpCommit(review.id, how, 'Sorted your dump').then(function (res) {
        review = null; showReview();
        Fuzz.pAnim('hop'); Fuzz.checkGlyph(1300);
        return Onboard.dumped(res);
      }, function (e) { if (b) b.disabled = false; Fuzz.say('I couldn’t save that: ' + e.message, { type: false }); });
    }
    $('#dump-review').addEventListener('click', function (e) {
      if (e.target.closest('#dump-go')) keepReview(false);
      else if (e.target.closest('#dump-one')) keepReview(true);
      else if (e.target.closest('#dump-back')) backToWords();
    });
    $('#dump-review').addEventListener('change', function (e) {
      var t = e.target;
      if (t.dataset.dk != null) review.items[+t.dataset.dk].keep = t.checked;
      else if (t.dataset.dg != null) {   /* moving it to Already done unticks it; out of there ticks it again */
        var it = review.items[+t.dataset.dg]; it.group = t.value; it.keep = t.value !== 'done';
        $('#dump-review').innerHTML = reviewHTML();
      }
    });
    $('#dump-review').addEventListener('input', function (e) { if (e.target.dataset && e.target.dataset.dt != null) review.items[+e.target.dataset.dt].text = e.target.value; });

    function startDump(text) {
      if (ob && ob.dump) return startReview(text);   /* the first sitting: the split waits for your review */
      var deep = !!(window.DeepWorkView && DeepWorkView.active && DeepWorkView.active());   /* a Focus time session is running */
      Live.dumpStart(text, deep).then(function (r) {
        offerSeen = false; sortMsg = ''; Dictate.abort(); ta.value = ''; draft = ''; sync(); paintOffer();
        confirm = 'Sorting it out. Nothing is lost.'; paintSay(); Say.announce(confirm); Fuzz.setMood('thinking'); nudge();
        pollDump(r.dump_id, deep);
      }, function (e) { Fuzz.say(e.message, { type: false }); ta.focus(); });
    }
    ui = { sorted: function (ok) {
      if (!ok && !ta.value.trim()) { ta.value = draft; sync(); maybeOffer(); }
      confirm = sortMsg; paintSay(); paintList(); Say.announce(confirm);
      if (ok) { Fuzz.pAnim('hop'); Fuzz.checkGlyph(1300); moodFor('happy', 1400); } else Fuzz.setMood('idle');
    } };
    var modeBtn = $('#cap-dumpmode');
    if (modeBtn) modeBtn.addEventListener('click', function (e) { dumpOn = !dumpOn; paintMode(); if (e.detail) ta.focus(); });   /* a mouse click goes back to the words; a key press stays on the switch, so Space flips it back */
    $('#cap-offer').addEventListener('click', function (e) {
      if (!e.target.closest('#cap-split')) return;
      dumpOn = true; paintMode(); submit();   /* taking it turns the switch on and sorts what you wrote */
    });
    paintMode();   /* the switch and the offer are as they were: a remount doesn't flip them back */

    function submit() {
      var text = ta.value.trim();
      if (!text && !attached.length) return;
      if (dumpOn && Live.on()) {
        if (!text || attached.length || serPick || refs.people.length || refs.links.length || refs.artifacts.length) {
          Fuzz.say('Dump mode takes only your words. Capture the files and links as a task.', { type: false }); ta.focus(); return;
        }
        return startDump(text);
      }
      /* the first sitting's step 3: the onboarding takes it (your ask for Triage time), so it isn't captured twice */
      var took = text && !attached.length && Onboard.takeCapture(text);
      if (took) { go.disabled = true; ta.value = ''; draft = ''; took.catch(function (e) { go.disabled = false; ta.value = text; Fuzz.say(e.message, { type: false }); }); return; }
      /* "for Dana: …", "I owe Dana: …", "waiting on Dana: …" (docs/one-on-ones.md): onto Dana's page, not the queue */
      if (Live.on() && Store.isThing && Store.isThing(text) && !attached.length && !serPick) return saveThing(text);
      var picked = attached.slice(), docs = picked.map(function (f) { return f.name; }), into = serPick, extra = refs;
      if (into && into.start && !text) { Fuzz.say('Say what the series is about first: that note is where Fuzz starts.', { type: false }); ta.focus(); return; }
      var it = Store.capture(text, docs, picked, into, extra);
      serPick = null; refs = emptyRefs();
      Dictate.abort();
      ta.value = ''; draft = ''; attached = []; paintFiles(); offerSeen = false; paintOffer();
      confirm = into && into.start ? 'Captured. I’m gathering the series: check it in Triage.' : into ? 'Captured, part of ' + into.name + '.'
        : docs.length ? 'Captured. I’m reading your ' + (docs.length === 1 ? 'document' : 'documents') + ' now.' : 'Captured. It’s waiting in your triage queue.';
      paintSay(); paintList(); ta.focus(); nudge();
      Say.announce(confirm);
      /* Same little celebration as a triage win: a hop, a check on his screen, a bit of confetti. */
      Fuzz.pAnim('hop'); Fuzz.checkGlyph(1300); Fuzz.confetti(go);
      moodFor(docs.length ? 'thinking' : 'happy', docs.length ? 2600 : 1400);
      /* The onboarding's first task goes on to the wait, where Fuzz says what he's doing with it */
      Onboard.captured(it);
    }
    function saveThing(text) {
      go.disabled = true;
      Store.thingsCapture(text).then(function (r) {
        go.disabled = false; ta.value = ''; draft = ''; Dictate.abort();
        var first = r.person.name.split(/\s+/)[0];
        confirm = r.said;
        Say.tell(r.said, { link: { label: 'See ' + first + '’s page', href: '#/people/' + r.person.id } });
        Fuzz.pAnim('hop'); Fuzz.checkGlyph(1300); moodFor('happy', 1400); ta.focus();
      }, function (e) { go.disabled = false; Fuzz.say(e.message, { type: false }); ta.focus(); });
    }
    go.addEventListener('click', submit);
    Fuzz.mount(root, {});
    paintFiles(); paintList(); paintSay(); nudge();
    if (review) { showReview(); if (review.state === 'splitting' || !review.items.length) pollReview(); }   /* back to a review: the split may have come meanwhile */
    if (startSeries) Fuzz.say('Say what the series is about. I’ll gather what goes with it, and you check it in Triage.', { type: false });
    unsub = Store.on(function () { paintList(); });
    timer = setInterval(paintList, 2000);
    /* Esc goes back to Triage (an open popover takes Escape first, in app.js). */
    escKey = function (e) {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      if (plusOpen && panel) { backToList(); return; }   /* in a panel, Esc goes back to the list first */
      if (plusOpen) { closePlus(true); return; }
      if (review) { backToWords(); return; }   /* back from Fuzz's split to your words */
      /* Escape stops listening first, keeping what was heard */
      if (Dictate.active()) Dictate.stop(); else App.navigate(ob && ob.back && Onboard.active() ? ob.back : '#/guide');   /* back to the Guide, like the label says */
    };
    document.addEventListener('keydown', escKey);
    if (!review) ta.focus();
  };
  V.unmount = function () {
    document.removeEventListener('keydown', escKey);
    if (outsideClick) document.removeEventListener('click', outsideClick); outsideClick = null;
    plusOpen = false; panel = null; panelQ = ''; ui = null; clearInterval(reviewPoll);   /* a sort still on its way finishes without the page, and shows its message the next time New is drawn */
    if (docDrag) Object.keys(docDrag).forEach(function (n) { window.removeEventListener(n, docDrag[n]); }); docDrag = null;
    if (unhold) unhold(); unhold = null; Dictate.abort(); listening = false;
    if (unsub) unsub(); unsub = null; clearInterval(timer); clearTimeout(moodTimer); clearTimeout(boredTimer);
    Fuzz.unmount(); root = null;
  };

  window.CaptureView = V;
})();
