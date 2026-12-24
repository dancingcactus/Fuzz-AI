/* Settings (#/settings, in the menu with Fuzz's head): six rooms, one on screen at a time, each with its own link
   (#/settings/<room>). On a wide screen the rooms are a list down the side; on a phone #/settings is the list and a
   room is a page. Every room stays in the page while you move between them, so nothing you typed is lost.

   Your day (day)                Working hours, when Fuzz reads for new asks (PUT /hours); Focus and Triage time (/rhythm)
   What I can do (do)            Apps I can use: a row per source with Reading, Sending and Changing switches, the
                                 tool-by-tool list folded under Details (PUT /setup/tools); Meeting transcripts, a row per
                                 place Fuzz looks (/people/settings); What I do without asking (/always); Where I save
                                 files (PUT /setup/folder)
   What I know about you (know)  Your names and accounts (PUT /me); Who comes first (PUT /vips); How you write (/voice),
                                 with the rules from drafts you edited; What I've learned about your asks (/lessons).
                                 What waits for your OK comes first, and puts a dot on the room. A link to memory's
                                 inspector (#/inspect) comes last
   How I look (look)             Theme and light or dark; Easier on the eyes: contrast, Calm mode, code font (this browser's)
   Under the hood (hood)         The app Fuzz works through (/engine); how many tasks at once (PUT /slots); Models and usage
                                 (PUT /engine/models); Fuzz on this Mac: updates, refresh, switch account
   Help (help)                   The tour again, and the tips

   A choice saves as you make it. What you type, your hours, the models and what Fuzz may use have a Save button. */
(function () {
  var esc = UI.esc;
  var V = {}, root = null, room = null, data = null, poll = 0, busy = {}, hoursEdit = null, moreSlots = false, open = {}, picks = null;
  var LINKS = { 'claude-code': 'https://claude.com/product/claude-code', copilot: 'https://github.com/features/copilot/cli' };

  function plain(server) { return /^claude\.ai /i.test(server || '') ? server.slice(10) : (server || 'Other'); }
  function list(v) { return v.split(',').map(function (x) { return x.trim(); }).filter(Boolean); }
  function clock(h) { return Onboard.clock(h); }

  /* Escape goes back to what you were doing. In a text box it only leaves the box first, so nothing you
     typed is lost to a stray key; a dialog, an open menu or Dictate get Escape before this does. */
  function onEsc(e) {
    if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]')) return;
    var t = e.target;
    if (t && (t.tagName === 'INPUT' && t.type === 'text' || t.tagName === 'TEXTAREA')) { e.preventDefault(); t.blur(); var h = root && root.querySelector('h1'); if (h) h.focus({ preventScroll: true }); return; }
    e.preventDefault(); App.goBack();
  }
  var CHEVRON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>';
  function backHTML() { return '<button type="button" class="linkbtn set-back" data-back="1" aria-keyshortcuts="Escape">' + CHEVRON + 'Back<kbd aria-hidden="true">Esc</kbd></button>'; }

  /* ---------- The rooms ---------- */
  var ROOMS = [
    { id: 'day', name: 'Your day', sub: 'When I read, and when you focus', secs: function () { return [hoursHTML, rhythmHTML]; } },
    { id: 'do', name: 'What I can do', sub: 'Apps, transcripts, files, what I do without asking', secs: function () { return [sourcesHTML, transcriptsHTML, alwaysHTML, folderHTML]; } },
    /* what waits for your OK comes first */
    { id: 'know', name: 'What I know about you', sub: 'Your accounts and people, how you write, what I’ve learned', secs: function () {
      var a = waits(askLessons()), w = waits(draftLessons());
      return [].concat(a ? learnedHTML : [], w ? voiceHTML : [], meHTML, vipsHTML, w ? [] : voiceHTML, a ? [] : learnedHTML, inspectHTML);
    } },
    { id: 'look', name: 'How I look', sub: 'Theme, contrast, calm mode', secs: function () { return [lookHTML, comfortHTML]; } },
    { id: 'hood', name: 'Under the hood', sub: 'App, models, updates, account', secs: function () { return [appHTML, slotsHTML, modelsHTML, macHTML]; } },
    { id: 'help', name: 'Help', sub: 'Tips and the tour', secs: function () { return [practicesHTML]; } }
  ];
  /* The demo has only what's this browser's, its own data, and help */
  var DEMO = { look: ROOMS[3], hood: { id: 'hood', name: 'Under the hood', sub: 'The demo’s data', secs: function () { return [demoHTML]; } }, help: ROOMS[5] };
  function rooms() { return Live.on() ? ROOMS : [DEMO.look, DEMO.hood, DEMO.help]; }
  function dot() { return data && waits((data.lessons || [])) ? '<span class="set-dot" role="img" aria-label="something waits for your OK"></span>' : ''; }
  function navHTML() {
    return '<nav class="set-nav" aria-label="Settings"><ul>' + rooms().map(function (r) {
      return '<li><a href="#/settings/' + r.id + '" data-room="' + r.id + '"><span><b>' + r.name + '</b><small>' + r.sub + '</small></span>' +
        '<span class="set-dotat">' + (r.id === 'know' ? dot() : '') + '</span></a></li>';
    }).join('') + '</ul></nav>';
  }
  function pageHTML(intro) {
    return '<section class="settings" aria-labelledby="set-h">' + backHTML() + '<a class="linkbtn set-back set-all" href="#/settings">' + CHEVRON + 'All settings</a>' +
      '<h1 id="set-h" tabindex="-1">Settings</h1>' + (intro ? '<p class="meta set-intro">' + intro + '</p>' : '') +
      '<div class="set-cols">' + navHTML() + '<div class="set-rooms">' + rooms().map(function (r) {
        return '<div class="set-room" role="region" aria-labelledby="room-' + r.id + '-h" data-in="' + r.id + '" hidden><h2 id="room-' + r.id + '-h" tabindex="-1">' + r.name + '</h2>' +
          r.secs().map(function (f) { return f(); }).join('') + '</div>';
      }).join('') + '</div></div></section>';
  }
  /* Show the room the address names. With none, a wide screen shows the first and a phone shows only the list. */
  function showRoom() {
    var box = root && root.querySelector('.settings'); if (!box || !box.querySelector('.set-nav')) return;
    var all = rooms(), named = all.some(function (r) { return r.id === room; }), id = named ? room : all[0].id;
    box.classList.toggle('in-room', named);
    box.querySelectorAll('.set-room').forEach(function (el) { el.hidden = el.dataset.in !== id; });
    box.querySelectorAll('.set-nav a').forEach(function (a) { if (a.dataset.room === id) a.setAttribute('aria-current', named ? 'page' : 'true'); else a.removeAttribute('aria-current'); });
  }
  /* From one room to another (js/app.js): the page stays, only the room changes */
  V.arrive = function (info) {
    var was = room; room = rooms().some(function (r) { return r.id === info.arg; }) ? info.arg : null; showRoom();
    var to = room ? root.querySelector('#room-' + room + '-h') : !was ? null : root.querySelector('.set-nav a[data-room="' + was + '"]');
    window.scrollTo(0, 0);
    if (to) to.focus({ preventScroll: true });
  };

  V.mount = function (container, info) {
    root = container; room = info && info.arg;
    document.addEventListener('keydown', onEsc);
    root.addEventListener('click', onClick);
    root.addEventListener('change', onChange);
    root.addEventListener('submit', onSubmit);
    root.addEventListener('toggle', function (e) { if (e.target.dataset && e.target.dataset.open) open[e.target.dataset.open] = e.target.open; }, true);
    if (!Live.on()) {
      root.innerHTML = pageHTML('You’re using the demo, so only the look is yours to change. The rest is for your real queue, from the Fuzz core on your Mac.');
      showRoom();
      return;
    }
    root.innerHTML = '<section class="settings">' + backHTML() + '<h1>Settings</h1><p class="meta" role="status">One moment…</p></section>';
    load().then(function () { paint(); loadUpdates(false); }, function (e) { if (root) root.querySelector('.meta').textContent = 'I couldn’t load your settings: ' + e.message; });
  };
  V.unmount = function () { document.removeEventListener('keydown', onEsc); clearTimeout(poll); root = null; picks = null; };

  function load() {
    return Promise.all([Live.me(), Live.engine(), Live.hours(), Live.setup(true), Live.slots().catch(function () { return null; }),
      Live.lessons().catch(function () { return null; }), Live.vips(), Live.voice(), Live.rhythm().catch(function () { return null; }),
      (Live.peopleSettings ? Live.peopleSettings() : Promise.resolve(null)).catch(function () { return null; }),
      Live.models().catch(function () { return null; }), Live.always().catch(function () { return null; })]).then(function (r) {   /* a core from before lessons has no /lessons, nor VIPs, nor voice, nor always */
      data = { me: r[0], engine: r[1], hours: r[2], setup: r[3], slots: r[4], lessons: r[5] ? r[5].lessons : null, vips: r[6], voice: r[7], rhythm: r[8], people: r[9], models: r[10], always: r[11] };
      return data;
    });
  }
  function engineClient() { return data.engine.engine.client; }
  function toolsView() {
    var c = engineClient();
    return data.setup.tools.filter(function (v) { return v.client === c; })[0] || data.setup.tools[0];
  }

  function paint() {
    if (!root) return;
    var y = window.scrollY;
    root.innerHTML = pageHTML(''); showRoom();
    window.scrollTo(0, y);
  }
  /* Redraw one section, so what you're typing in another stays put; focus comes back to the same control */
  var FN = null;
  function repaint(id) {
    FN = FN || { me: meHTML, vips: vipsHTML, app: appHTML, updates: macHTML, hours: hoursHTML, rhythm: rhythmHTML, transcripts: transcriptsHTML, always: alwaysHTML, slots: slotsHTML, models: modelsHTML, sources: sourcesHTML, folder: folderHTML, look: lookHTML, comfort: comfortHTML, learned: learnedHTML, voice: voiceHTML };
    var el = root && root.querySelector('#sec-' + id); if (!el) return;
    var a = document.activeElement, key = a && el.contains(a) ? ['id', 'data-src', 'data-tool', 'data-hmode', 'data-rbest', 'data-slots', 'data-app', 'data-client', 'data-update', 'data-lesson', 'data-id', 'data-voice', 'data-list', 'data-choose', 'data-look-theme', 'data-look-mode', 'data-look-contrast'].map(function (k) { return a.getAttribute(k) ? '[' + k + '="' + a.getAttribute(k) + '"]' : ''; }).join('') : '';
    var grp = a && a.getAttribute && a.getAttribute('data-group');
    el.outerHTML = FN[id]();
    if (key) { var back = root.querySelector('#sec-' + id + ' ' + (key.indexOf('[id=') === 0 ? '#' + a.id : key) + (grp ? '[data-group="' + grp + '"]' : '')); if (back) back.focus({ preventScroll: true }); }
  }
  function section(id, title, intro, body) {
    return '<section class="set-sec" id="sec-' + id + '" aria-labelledby="sec-' + id + '-h"><h3 id="sec-' + id + '-h">' + title + '</h3>' +
      (intro ? '<p class="meta">' + intro + '</p>' : '') + body + '</section>';
  }
  function saveBtn(id, label, more) { return '<div class="set-actions"><button type="submit" class="btn primary small"' + (busy[id] ? ' disabled' : '') + '>' + (busy[id] ? 'Saving…' : label || 'Save') + '</button>' + (more || '') + '<span class="meta set-said" id="said-' + id + '" role="status"></span></div>'; }
  function said(id, text) { var el = root && root.querySelector('#said-' + id); if (el) el.textContent = text; }

  /* ---------- About you ---------- */
  var ME = [['names', 'Names', 'Sam, Sam K.'], ['emails', 'Email addresses', 'you@work.example, you@home.example'], ['slack_ids', 'Slack member IDs', 'W123ABC']];
  function meHTML() {
    return section('me', 'Your names and accounts', 'An account signed in as any of these is yours, so I never stop to ask whether you meant work or personal. Separate them with commas.',
      '<form data-form="me">' + ME.map(function (f) {
        return '<div class="field"><label for="me-' + f[0] + '">' + f[1] + '</label><input id="me-' + f[0] + '" type="text" autocomplete="off" spellcheck="false" placeholder="' + esc(f[2]) + '" value="' + esc((data.me[f[0]] || []).join(', ')) + '"></div>';
      }).join('') + saveBtn('me') + '</form>');
  }
  function saveMe() {
    var body = {};
    ME.forEach(function (f) { body[f[0]] = list(root.querySelector('#me-' + f[0]).value); });
    if (!body.emails.length) delete body.emails;   /* the core keeps at least one */
    return Live.saveMe(body).then(function (r) { data.me = r; return 'Saved.'; });
  }

  /* ---------- The way to Fuzz's memory (js/memory.js), last in the room ---------- */
  function inspectHTML() { return '<p class="meta"><a href="#/inspect">Everything in my memory</a>: the people, words and decisions I’ve picked up, and where each came from.</p>'; }

  /* ---------- Who comes first (#9) ---------- */
  function vipsHTML() {
    if (!data.vips) return '';   /* a core from before VIPs */
    return section('vips', 'Who comes first', 'Asks from these people come first, after anything urgent. A name, an email address or a Slack ID.',
      '<form data-form="vips"><div class="field"><label for="vip-manager">Your manager</label><input id="vip-manager" type="text" autocomplete="off" spellcheck="false" placeholder="Priya Raman" value="' + esc(data.vips.manager || '') + '"></div>' +
      '<div class="field"><label for="vip-people">A few more</label><input id="vip-people" type="text" autocomplete="off" spellcheck="false" placeholder="Marcus, elena@work.example" value="' + esc((data.vips.people || []).join(', ')) + '"></div>' +
      saveBtn('vips') + '</form>');
  }
  function saveVips() {
    var body = { manager: root.querySelector('#vip-manager').value.trim(), people: list(root.querySelector('#vip-people').value) };
    return Live.saveVips(body).then(function (r) { data.vips = r; return 'Saved.'; });
  }

  /* ---------- App ---------- */
  function appHTML() {
    var cur = engineClient();
    var rows = data.engine.clients.map(function (c) {
      var on = c.client === cur, b = busy['app-' + c.client];
      var tag = b ? [b, 'accent'] : c.summary === 'ready' ? ['Ready', 'ok'] : c.installed ? ['Needs a fix', 'warn'] : c.found ? ['Not set up', 'muted'] : ['Not on this Mac', 'muted'];
      var acts = b ? '' : !c.found ? '<a class="btn small linklike" href="' + esc(LINKS[c.client] || '#') + '" target="_blank" rel="noopener">Get ' + esc(c.label) + '</a>'
        : !c.installed ? '<button type="button" class="btn small" data-app="install" data-client="' + c.client + '">Set me up in it</button>'
        : (c.summary !== 'ready' ? '<button type="button" class="btn small" data-app="repair" data-client="' + c.client + '">Repair</button>' : '') +
          (!on && c.summary === 'ready' ? '<button type="button" class="btn small" data-app="use" data-client="' + c.client + '">Work through this one</button>' : '');
      return '<li class="set-app' + (on ? ' on' : '') + '"><div><b>' + esc(c.label) + '</b>' + (on ? ' <span class="meta">· I work through this one</span>' : '') +
        ' ' + UI.pill(tag[0], tag[1]) + (c.first_fix && c.installed && c.summary !== 'ready' && !b ? '<small>' + esc(c.first_fix) + '</small>' : '') + '</div><div class="segrow">' + acts + '</div></li>';
    }).join('');
    return section('app', 'The app I work through', 'The app I do my work inside, with what you’ve connected there.', '<ul class="set-apps">' + rows + '</ul>' +
      '<div class="set-actions"><button type="button" class="btn small" data-app="check"' + (busy.check ? ' disabled' : '') + '>' + (busy.check ? 'Checking…' : 'Check again') + '</button>' +
      '<span class="meta set-said" id="said-app" role="status"></span></div>');
  }
  /* Installing reloads launchd's jobs, `fuzz serve` among them: wait for a new server, or a quiet few seconds */
  function restarted(before) {
    var start = Date.now(), down = false;
    return new Promise(function (done) {
      (function tick() {
        Live.serverId().then(function (b) {
          if (!b) down = true;
          if (b && (b !== before || (!down && Date.now() - start > 4000)) || Date.now() - start > 45000) return done();
          setTimeout(tick, 600);
        });
      })();
    });
  }
  function appAction(what, client) {
    if (what === 'check') {
      busy.check = true; repaint('app');
      return Live.checkEngine().then(function (r) { data.engine = r; busy.check = false; repaint('app'); said('app', 'Checked.'); },
        function (e) { busy.check = false; repaint('app'); said('app', 'That didn’t work: ' + e.message); });
    }
    if (what === 'use') {
      busy['app-' + client] = 'Switching…'; repaint('app');
      return Live.chooseEngine(client).then(function () { return Live.engine(); }).then(function (r) {
        data.engine = r; delete busy['app-' + client]; return Live.setup(true);
      }).then(function (s) { data.setup = s; return Live.models().catch(function () { return data.models; }); }).then(function (mo) { data.models = mo; repaint('app'); repaint('models'); picks = null; repaint('sources'); said('app', 'I’ll work through it from my next run.'); },
        function (e) { delete busy['app-' + client]; repaint('app'); said('app', 'I couldn’t switch: ' + e.message); });
    }
    busy['app-' + client] = what === 'install' ? 'Setting up…' : 'Repairing…'; repaint('app');
    var before;
    return Live.serverId().then(function (b) {
      before = b;
      return Live.clientAction(client, what).catch(function (e) { if (!(e instanceof TypeError)) throw e; });
    }).then(function () { return restarted(before); }).then(function () { return Live.checkEngine(); }).then(function (r) {
      data.engine = r; delete busy['app-' + client]; repaint('app');
      var c = r.clients.filter(function (x) { return x.client === client; })[0];
      said('app', c && c.summary === 'ready' ? 'Done. It’s ready.' : 'It still needs a fix: ' + ((c && c.first_fix) || 'it didn’t pass its check') + '.');
    }, function (e) { delete busy['app-' + client]; repaint('app'); said('app', 'That didn’t work: ' + e.message); });
  }

  /* ---------- Updates (core/fuzz/updates.py) ----------
     A build is how many commits main had when it was made, so it goes up with every merge. The check asks GitHub
     at most once an hour; Check now asks it again. Updating runs the installer for the new build in a process of
     its own, which restarts the server; the page waits for that, then reloads to get the new page too. */
  var upd = null;   /* GET /updates; {missing: true} on a core from before updates */
  function loadUpdates(refresh) {
    if (refresh) { busy.updates = 'check'; repaint('updates'); }
    return Live.updates(refresh).then(function (r) { upd = r; }, function (e) { upd = e.status === 404 ? { missing: true } : { error: e.message }; })
      .then(function () { delete busy.updates; repaint('updates'); if (refresh) said('updates', upd.error ? '' : 'Checked.'); });
  }
  function buildName(b) { return b && b.build ? 'build ' + b.build : 'an unknown build'; }
  function day(iso) { var d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); }
  /* Fuzz on this Mac: this build and what's new, your queue brought up to date, and who's using Fuzz */
  function macHTML() {
    var queue = '<button type="button" class="btn small" data-queue="reset">Refresh queue</button><button type="button" class="btn small" data-queue="switch">Switch account</button>';
    var real = '<p class="meta">This is your real queue, from the Fuzz core on this Mac.</p>';
    function mac(body, acts) { return section('updates', 'Fuzz on this Mac', null, body + real + '<div class="set-actions">' + (acts || '') + queue + '<span class="meta set-said" id="said-updates" role="status"></span></div>'); }
    if (upd && upd.missing) return mac('');
    var b = busy.updates, body;
    if (!upd) body = '<p class="meta" role="status">Checking for updates…</p>';
    else {
      var here = upd.installed || {}, latest = upd.latest, last = upd.last;
      var on = '<p>You’re on <b>Fuzz ' + esc(here.version || '') + ' · ' + esc(buildName(here)) + '</b>' +
        (here.installed_at ? ', installed ' + esc(day(here.installed_at)) : '') + (here.kind === 'git' ? ' (a git checkout)' : '') + '.</p>';
      var news = '';
      if (upd.error) news = '<p class="meta">' + esc(upd.error) + (upd.retry_at
        ? '. Check again after ' + esc(new Date(upd.retry_at * 1000).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })) + '.</p>'
        : '. I’ll try again later.</p>');
      else if (latest && upd.behind === 0) news = '<p class="meta">That’s the latest.</p>';
      else if (latest) {
        var n = upd.landed == null ? upd.behind : upd.landed;   /* a merged PR is one change */
        /* a build made from a branch can match main's number and still lack its changes */
        var newer = !(here.build && latest.build <= here.build);
        news = '<p><b>' + (newer ? esc(buildName(latest)) + ' is out.' : 'Main has changes yours doesn’t.') + '</b>' +
          (n ? ' ' + n + (n === 1 ? ' change' : ' changes') + (newer ? ' since yours:' : ':') : '') + '</p>' +
          (upd.changes && upd.changes.length ? '<ul class="set-changes">' + upd.changes.map(function (c) {
            return '<li>' + esc(c.title) + ' <span class="meta">' + esc(day(c.date)) + (c.pr ? ' · #' + c.pr : '') + '</span></li>';
          }).join('') + (n > upd.changes.length ? '<li class="meta">…and ' + (n - upd.changes.length) + ' more</li>' : '') + '</ul>' : '');
      }
      if (last && last.state === 'failed' && (!latest || last.target === latest.commit))
        news += '<p class="meta">The last update, to ' + esc(buildName(last)) + ', didn’t finish. You’re still on yours.' +
          (last.log ? '</p><details><summary class="meta">What it said</summary><pre class="set-log">' + esc(last.log) + '</pre></details>' : '</p>');
      var can = latest && upd.behind !== 0 && !upd.error && upd.can_update;
      var acts = (can ? '<button type="button" class="btn primary small" data-update="apply"' + (b ? ' disabled' : '') + '>' +
          (b === 'apply' ? 'Updating…' : 'Update to ' + (here.build && latest.build <= here.build ? 'main’s ' : '') + esc(buildName(latest))) + '</button>' : '') +
        '<button type="button" class="btn small" data-update="check"' + (b ? ' disabled' : '') + '>' + (b === 'check' ? 'Checking…' : 'Check for updates') + '</button>';
      if (latest && upd.behind !== 0 && !upd.can_update && upd.why_not) news += '<p class="meta">I can’t update this one myself: ' + esc(upd.why_not) + '.</p>';
      body = on + news;
      return mac(body, acts);
    }
    return mac(body);
  }
  function updateAction(what) {
    if (what === 'check') return loadUpdates(true);
    var latest = upd && upd.latest; if (!latest) return;
    busy.updates = 'apply'; repaint('updates'); said('updates', 'Getting ' + buildName(latest) + '. I’ll restart when it’s in, and this page will reload.');
    var before;
    return Live.serverId().then(function (id) { before = id; return Live.applyUpdate(latest.commit, latest.build); })
      .then(function () { return updated(before, latest.commit); })
      .then(function () { location.reload(); }, function (e) {
        delete busy.updates;
        return Live.updates(false).then(function (r) { upd = r; }, function () {}).then(function () { repaint('updates'); said('updates', 'That didn’t work: ' + e.message); });
      });
  }
  /* Done when a new server answers; failed if the update says so, or after five minutes of neither */
  function updated(before, target) {
    var start = Date.now(), n = 0;
    return new Promise(function (done, fail) {
      (function tick() {
        Live.serverId().then(function (id) {
          if (id && id !== before) return done();
          if (Date.now() - start > 300000) return fail(new Error('it’s taking longer than it should. Check again in a minute'));
          if (id && ++n % 4 === 0) return Live.updates(false).then(function (r) {
            var l = r.last;
            if (l && l.target === target && l.state === 'failed') { upd = r; return fail(new Error('the update stopped partway. You’re still on your build')); }
            setTimeout(tick, 1000);
          }, function () { setTimeout(tick, 1000); });
          setTimeout(tick, 1000);
        });
      })();
    });
  }

  /* ---------- Working hours ---------- */
  function hoursHTML() {
    var h = data.hours, e = hoursEdit || { mode: h.hours === null ? 'none' : h.weekends ? 'everyday' : 'weekdays', from: (h.hours || [8, 18.5])[0], until: (h.hours || [8, 18.5])[1] };
    hoursEdit = e;
    var steps = Onboard.hourSteps;
    function sel(id, v, from) { return '<select id="' + id + '">' + steps.filter(function (x) { return from ? x < 24 : x > 0; }).map(function (x) { return '<option value="' + x + '"' + (x === v ? ' selected' : '') + '>' + esc(clock(x)) + '</option>'; }).join('') + '</select>'; }
    return section('hours', 'Working hours', 'I read for new asks during these hours, and stay quiet outside them. Run now, from a task or the first read, always runs.',
      '<form data-form="hours"><div class="segrow" role="radiogroup" aria-label="Which days">' + [['weekdays', 'Weekdays'], ['everyday', 'Every day'], ['none', 'No fixed hours']].map(function (m) {
        return '<button type="button" class="seg" role="radio" data-hmode="' + m[0] + '" aria-checked="' + (e.mode === m[0]) + '" aria-pressed="' + (e.mode === m[0]) + '">' + m[1] + '</button>';
      }).join('') + '</div>' +
      (e.mode === 'none' ? '<p class="meta">Then I read around the clock.</p>' : '<div class="onb-times"><label for="h-from">From</label>' + sel('h-from', e.from, true) + '<label for="h-until">until</label>' + sel('h-until', e.until, false) + '</div>') +
      saveBtn('hours') + '</form>');
  }
  /* Focus time and Triage time (docs/book-then-work.md): when you get things done, what is coming up, and plainly what Fuzz tracks */
  var RHYTHM_BEST = [['morning', 'Mornings'], ['afternoon', 'After lunch'], ['late', 'Late afternoon'], ['varies', 'It varies']];
  function rhythmHTML() {
    var r = data.rhythm; if (!r) return '';   /* a core from before Focus time */
    var up = (r.upcoming || []).length, aimed = r.learned && r.learned !== r.best ? (RHYTHM_BEST.filter(function (x) { return x[0] === r.learned; })[0] || [])[1] : null;
    return section('rhythm', 'Focus and Triage time', 'When you usually get things done. I keep the next two weeks of Focus time and a Triage time on your calendar, and add a week each week. ' +
      (data.always && data.always.calendar ? 'You said always, so once you’ve approved a first plan I add the rest without asking.' : 'Every one asks first, until you say always.'),
      '<div class="segrow" role="radiogroup" aria-label="When you get things done">' + RHYTHM_BEST.map(function (m) {
        return '<button type="button" class="seg" role="radio" data-rbest="' + m[0] + '" aria-checked="' + (r.best === m[0]) + '" aria-pressed="' + (r.best === m[0]) + '">' + m[1] + '</button>';
      }).join('') + '</div>' +
      '<p class="meta">' + (r.triage ? 'Triage time is at ' + esc(r.triage.at) + ' on working days, and stays there. ' : '') + (up ? up + ' coming up on your calendar. ' : 'Nothing is on your calendar yet. ') +
        (aimed ? 'Lately I’ve been aiming at ' + esc(aimed.toLowerCase()) + ' instead, because that’s where the time has been used.' : '') + '</p>' +
      '<p class="meta"><b>What I keep track of:</b> whether you opened Focus time or Triage time when it started, and how many minutes you worked and whether you finished something. Nothing else, and nothing leaves this Mac. I only use it to choose when to put the next week. It never changes what is already on your calendar, and it isn’t a score: a block you skip is not a mark against you.</p>');
  }
  /* ---------- Meeting transcripts (docs/one-on-ones.md) ----------
     The promise once, then a row per place Fuzz looks. Google Meet is the only one the core knows; another (Zoom, a
     folder) is another row here, with a permission of its own. */
  function transcriptsHTML() {
    var p = data.people; if (!p) return '';   /* a core from before 1:1s */
    return section('transcripts', 'Meeting transcripts', 'After a 1:1, I fill in the follow-up from what was said. I keep a link and one line, never the transcript.',
      '<h4>Where I look</h4><ul class="set-sources"><li><div class="set-src"><b>Google Meet</b><small>The transcripts Meet saves to your Google Drive</small></div>' +
      '<div class="set-switches"><label class="check"><input type="checkbox" id="set-transcripts"' + (p.read_transcripts ? ' checked' : '') + '> <span>Reading<span class="sr"> 1:1 transcripts from Google Meet</span></span></label></div></li></ul>' +
      '<span class="meta set-said" id="said-transcripts" role="status"></span>');
  }
  /* ---------- What I do without asking: each "always" you said on a card, and the way back (core/fuzz/booking.py) ---------- */
  function alwaysHTML() {
    var a = data.always; if (!a) return '';   /* a core from before /always */
    return section('always', 'What I do without asking', 'Things you answered “always” to. Change your mind any time.',
      (a.calendar ? '<ul class="set-sources"><li><div class="set-src"><b>Add Focus time, Triage time and holds to your calendar</b><small>Only your own calendar.</small></div>' +
        '<button type="button" class="btn small" data-always="calendar"' + (busy.always ? ' disabled' : '') + '>Ask me again</button></li></ul>'
        : '<p class="meta">Nothing yet. Say always when I ask to add something to your calendar, and it shows up here.</p>') +
      '<span class="meta set-said" id="said-always" role="status"></span>');
  }
  function askAgain() {
    busy.always = true; repaint('always');
    return Live.askAgain().then(function (r) { data.always = r; busy.always = false; repaint('always'); repaint('rhythm'); said('always', 'Okay. I’ll ask first. What’s already on your calendar stays.'); },
      function (e) { busy.always = false; repaint('always'); said('always', 'That didn’t save: ' + e.message); });
  }
  function saveHours() {
    var e = hoursEdit;
    if (e.mode !== 'none' && e.until <= e.from) return Promise.reject(new Error('That ends before it starts. Pick an end time after the start.'));
    var body = e.mode === 'none' ? { hours: null, weekends: true } : { hours: [e.from, e.until], weekends: e.mode === 'everyday' };
    return Live.saveHours(body).then(function (h) { data.hours = h; hoursEdit = null; return 'Saved.'; });
  }

  /* ---------- Which model each role runs on, with a link to what they used (#sec-models). Kept per app, so
     switching apps goes back to that app's own choices. Empty is the default. ---------- */
  var OTHER = '__other';
  function modelsHTML() {
    var m = data.models, usage = '<a class="btn small linklike" href="#/usage">See usage</a>';
    if (!m || !m.client) return section('models', 'Models and usage', null, '<div class="set-actions">' + usage + '</div>');   /* a core from before /engine/models, or no app yet */
    var app = (data.engine.clients.filter(function (c) { return c.client === m.client; })[0] || {}).label || m.client;
    var known = m.suggest || [];
    function name(x) { return m.client === 'claude-code' && /^[a-z]+$/.test(x) ? x.charAt(0).toUpperCase() + x.slice(1) : x; }
    return section('models', 'Models and usage', 'The model I use for each kind of work in ' + esc(app) + '. Default is the one I recommend for that work' + (m['default'] ? ', unless you set one for every role' : '') + '.',
      '<form data-form="models" aria-labelledby="sec-models-h"><div class="set-grid">' + m.roles.map(function (r) {
        var other = r.model && known.indexOf(r.model) < 0;
        var dflt = r['default'] ? name(r['default']) : app + ' picks';
        var opts = [['', 'Default (' + dflt + ')']].concat(known.map(function (x) { return [x, name(x) + (x === r.recommended ? ' (recommended)' : '')]; }), [[OTHER, 'Other…']]);
        return '<div class="field"><label for="model-' + r.role + '">' + esc(r.label) + ' <span class="meta">(' + esc(r.role) + ')</span></label>' +
          '<select id="model-' + r.role + '" data-model-role="' + r.role + '">' + opts.map(function (o) {
            var on = other ? o[0] === OTHER : o[0] === r.model;
            return '<option value="' + esc(o[0]) + '"' + (on ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
          }).join('') + '</select>' +
          '<input id="model-other-' + r.role + '" type="text" autocomplete="off" spellcheck="false" aria-label="Model name for ' + esc(r.label.toLowerCase()) + '" placeholder="A model name, as ' + esc(app) + ' takes it" value="' + esc(other ? r.model : '') + '"' + (other ? '' : ' hidden') + '></div>';
      }).join('') +
      '</div><p class="meta">Takes effect from my next run of that kind.</p>' + saveBtn('models', null, usage) + '</form>');
  }
  function pickedModel(role) {
    var v = root.querySelector('#model-' + role).value;
    return v === OTHER ? root.querySelector('#model-other-' + role).value.trim() : v;
  }
  function saveModels() {
    var changed = data.models.roles.map(function (r) { return { role: r.role, model: pickedModel(r.role), was: r.model }; })
      .filter(function (c) { return c.model !== c.was; });
    if (!changed.length) return Promise.resolve('Nothing changed.');
    return changed.reduce(function (p, c) {
      return p.then(function () { return Live.saveModel(c.role, c.model); }).then(function (r) { data.models = r; });
    }, Promise.resolve()).then(function () { return 'Saved.'; });
  }

  /* ---------- How many at once: Fuzz's slots. One to four, with the rest behind More; a pick saves at once. ---------- */
  function slotsHTML() {
    var s = data.slots; if (!s) return '';   /* a core from before /slots */
    var few = Math.min(4, s.max), all = moreSlots || s.slots > few, opts = '';
    for (var i = 1; i <= (all ? s.max : few); i++) opts += '<button type="button" class="seg" data-slots="' + i + '" aria-pressed="' + (i === s.slots) + '">' + i + '</button>';
    return section('slots', 'How many tasks I do at once', 'The rest wait as Next up until one finishes.',
      '<div class="segrow set-slots" role="group" aria-label="Tasks at once">' + opts +
      (all || s.max <= few ? '' : '<button type="button" class="seg" data-more="slots">More</button>') + '</div><span class="meta set-said" id="said-slots" role="status"></span>');
  }
  function saveSlots(n) {
    return Live.saveSlots(n).then(function (r) { data.slots = Object.assign({}, data.slots, r); repaint('slots'); said('slots', 'Saved. I’ll take up to ' + r.slots + ' at once.'); },
      function (e) { said('slots', 'That didn’t save: ' + e.message); });
  }

  /* ---------- Apps I can use ---------- */
  /* One row per source. A source is on for reading when Fuzz may use any of its ways to look things up;
     switching it on allows them all, off removes them all. The same for sending, and for changing (a wiki
     page created or edited). Sending and changing both happen only after you approve a draft, so both go
     in send.tools. A tool that deletes or runs other tools is never in a switch: only by name, in Details. */
  function sources(v) {
    var by = {}, order = [];
    v.tools.forEach(function (t) {
      var s = t.server || 'Other';
      if (!by[s]) { by[s] = { name: s, look: [], send: [], change: [], risky: [] }; order.push(s); }
      by[s][t.risk ? 'risky' : t.kind === 'send' ? 'send' : t.kind === 'change' ? 'change' : 'look'].push(t);
    });
    return order.map(function (s) { return by[s]; });
  }
  /* Where a tool's pick lives: reading in read.tools, the rest in send.tools */
  function groupOf(t) { return t.kind === 'lookup' ? 'read' : 'send'; }
  var DOES = { read: 'Reads: ', send: 'Sends: ', change: 'Changes: ', deletes: 'Deletes: ', runs: 'Runs any tool: ' };
  function startPicks(v) {
    if (picks && picks.client === v.client) return picks;
    var read = {}, send = {};
    v.tools.forEach(function (t) { if (t.read) read[t.allow] = true; if (t.send) send[t.allow] = true; });
    picks = { client: v.client, read: read, send: send, dirty: false };
    return picks;
  }
  function sourcesHTML() {
    var v = toolsView();
    if (!v) return '';
    var d = v.discovery || {}, running = d.state === 'running';
    var again = '<button type="button" class="btn small" data-list="1"' + (running ? ' disabled' : '') + '>' + (running ? 'Asking ' + esc(v.label) + '…' : v.discovered_at ? 'List again' : 'Find what ' + esc(v.label) + ' can reach') + '</button>';
    var intro = 'What I may use through ' + esc(v.label) + '. I read with these without asking. I only send a message or change a page after you’ve approved its draft, word for word.';
    if (!v.tools.length) {
      return section('sources', 'Apps I can use', intro,
        (d.state === 'error' ? '<p class="setup-hint" role="alert">That didn’t work: ' + esc(d.error) + '</p>' : '') +
        '<p class="meta">' + (running ? 'Usually about a minute. Nothing is read or changed while I ask.' : 'I haven’t asked ' + esc(v.label) + ' what it can reach yet. That’s one run; nothing is read.') + '</p>' +
        '<div class="set-actions">' + again + '</div>');
    }
    var p = startPicks(v), rows = sources(v);
    function on(tools) { return tools.length && tools.some(function (t) { return p[groupOf(t)][t.allow]; }); }
    function can(tools) { return tools.slice(0, 3).map(function (t) { return (t.does || t.allow).replace(/\.$/, ''); }).join(', ') + (tools.length > 3 ? ', and ' + (tools.length - 3) + ' more' : ''); }
    function sw(i, group, label, tools) { return tools.length ? '<label class="check"><input type="checkbox" data-src="' + i + '" data-group="' + group + '"' + (on(tools) ? ' checked' : '') + '> <span>' + label + '</span></label>' : ''; }
    var table = '<ul class="set-sources">' + rows.map(function (r, i) {
      return '<li><div class="set-src"><b>' + esc(plain(r.name)) + '</b><small>' + esc(can(r.look.length ? r.look : r.send.length ? r.send : r.change.length ? r.change : r.risky)) + '</small></div>' +
        '<div class="set-switches">' + sw(i, 'read', 'Reading', r.look) + sw(i, 'send', 'Sending', r.send) + sw(i, 'change', 'Changing', r.change) + '</div></li>';
    }).join('') + '</ul>';
    var n = Object.keys(p.read).length;
    var risky = v.tools.filter(function (t) { return t.risk && p.send[t.allow]; });
    var details = '<details class="set-details" data-open="tools"' + (open.tools ? ' open' : '') + '><summary>Details: each tool, by name</summary>' +
      '<p class="meta">Each tool I may read with adds about 180 tokens to every run' + (n ? ' (' + (n * 180).toLocaleString() + ' now)' : '') + '. Sending and changing cost nothing until you approve a draft. Tools that delete things or run other tools aren’t in the switches above; turn one on here only if you mean it.</p>' +
      rows.map(function (r) {
        return '<h4>' + esc(plain(r.name)) + '</h4><ul class="setup-tools">' + r.look.concat(r.send, r.change, r.risky).map(function (t) {
          var g = groupOf(t), what = t.risk || (t.kind === 'lookup' ? 'read' : t.kind);
          return '<li><label class="check"><input type="checkbox" data-tool="' + esc(t.allow) + '" data-group="' + g + '"' + (p[g][t.allow] ? ' checked' : '') + '> <span><code>' + esc(t.allow) + '</code><small' + (t.risk ? ' class="set-risk"' : '') + '>' + (DOES[what] || DOES.change) + esc(t.does || '') + '</small></span></label></li>';
        }).join('') + '</ul>';
      }).join('') + '</details>';
    var warn = risky.length ? '<p class="setup-hint" role="note">' + (risky.length === 1 ? '<code>' + esc(risky[0].allow) + '</code> ' + (risky[0].risk === 'runs' ? 'can run any other tool' : 'deletes things') : risky.length + ' tools you allowed delete things or run other tools') + '. I still only use them for a draft you approve.</p>' : '';
    return section('sources', 'Apps I can use', intro, '<form data-form="sources">' + table + warn + details +
      '<div class="set-actions"><button type="submit" class="btn primary small"' + (busy.sources ? ' disabled' : '') + '>' + (busy.sources ? 'Saving…' : 'Save') + '</button>' + again +
      '<span class="meta set-said" id="said-sources" role="status">' + (running ? 'Asking ' + esc(v.label) + ' what it can reach. Usually about a minute.' : p.dirty ? 'Not saved yet.' : '') + '</span></div></form>');
  }
  function setSource(i, group, onOff) {
    var v = toolsView(), r = sources(v)[i], p = startPicks(v);
    var g = group === 'read' ? 'read' : 'send';   /* changing is send.tools too: the sender applies approved drafts */
    (group === 'read' ? r.look : group === 'send' ? r.send : r.change).forEach(function (t) { if (onOff) p[g][t.allow] = true; else delete p[g][t.allow]; });
    p.dirty = true; repaint('sources');
  }
  function saveSources() {
    var v = toolsView(), p = startPicks(v);
    /* A whole server allowed by hand stays allowed, even though the list shows its tools one by one */
    var listed = function (x) { return v.tools.some(function (t) { return t.allow === x || t.allow.indexOf(x + '(') === 0; }); };
    var keepRead = v.read.filter(function (x) { return !listed(x); }), keepSend = v.send.filter(function (x) { return !listed(x); });
    return Live.saveTools(v.client, Object.keys(p.read).concat(keepRead), Object.keys(p.send).concat(keepSend)).then(function () {
      return Live.setup(true);
    }).then(function (s) { data.setup = s; picks = null; return 'Saved. I’ll use them from my next run.'; });
  }
  function listAgain() {
    var v = toolsView();
    v.discovery = { state: 'running' }; repaint('sources');
    Live.discover(v.client).then(function wait() {
      return Live.setup(true).then(function (s) {
        data.setup = s; repaint('sources');
        var nv = toolsView();
        if (nv.discovery && nv.discovery.state === 'running') return new Promise(function (res) { poll = setTimeout(res, 3000); }).then(wait);
      });
    }).then(function () { picks = null; repaint('sources'); }, function (e) { said('sources', 'That didn’t work: ' + e.message); });
  }

  /* ---------- Where I save files ---------- */
  function folderHTML() {
    var f = data.setup.folder, none = !f.path;
    return section('folder', 'Where I save files', 'The one place I create and change files without asking: documents, spreadsheets, checklists. Each task gets its own folder. Nothing in it is sent anywhere.',
      '<form data-form="folder"><div class="field"><label for="set-folder">Folder</label><div class="setup-folderrow"><input id="set-folder" type="text" autocomplete="off" spellcheck="false" value="' + esc(f.path || f.suggested) + '">' +
      '<button type="button" class="btn" data-choose="1"' + (busy.choose ? ' disabled' : '') + '>' + (busy.choose ? 'Waiting…' : 'Choose…') + '</button></div></div>' +
      '<label class="check"><input type="checkbox" id="set-nofolder"' + (none ? ' checked' : '') + '> <span>Don’t let Fuzz write files<small>Results stay in the brief and notes.</small></span></label>' +
      saveBtn('folder') + '</form>');
  }
  function saveFolder() {
    var off = root.querySelector('#set-nofolder').checked, path = root.querySelector('#set-folder').value.trim();
    return Live.saveFolder(off ? null : path).then(function (r) { data.setup.folder.path = r.path; return r.path ? 'Saved. Files go in ' + r.path + '.' : 'Saved. I won’t write files.'; });
  }
  function chooseFolder() {
    var input = root.querySelector('#set-folder'), typed = input.value;
    busy.choose = true; repaint('folder');
    Live.chooseFolder(typed).then(function (r) {
      busy.choose = false; repaint('folder');
      if (r.path) { root.querySelector('#set-folder').value = r.path; root.querySelector('#set-nofolder').checked = false; }
      else root.querySelector('#set-folder').value = typed;
    }, function (e) { busy.choose = false; repaint('folder'); root.querySelector('#set-folder').value = typed; said('folder', 'The folder chooser didn’t open: ' + e.message); });
  }

  /* ---------- Look and feel: this browser's, applied at once ---------- */
  function lookHTML() {
    var pr = App.prefs();
    return section('look', 'Theme', 'Changes show straight away and are kept in this browser.',
      '<div class="palettes set-pals" role="group" aria-label="Theme">' + App.themePicks('data-look-theme') + '</div>' +
      '<h4>Light or dark</h4>' + segs('data-look-mode', 'Light or dark', [['light', 'Light'], ['dark', 'Dark'], ['auto', 'Match system']], pr.mode));
  }
  function segs(attr, label, opts, cur) {
    return '<div class="segrow" role="group" aria-label="' + label + '">' + opts.map(function (o) {
      return '<button type="button" class="seg" ' + attr + '="' + o[0] + '" aria-pressed="' + (cur === o[0]) + '">' + o[1] + '</button>';
    }).join('') + '</div>';
  }
  function comfortHTML() {
    var pr = App.prefs();
    return section('comfort', 'Easier on the eyes', null,
      '<h4>Contrast</h4>' + segs('data-look-contrast', 'Contrast', [['standard', 'Standard'], ['high', 'High contrast']], pr.contrast) +
      '<label class="check"><input type="checkbox" id="look-calm"' + (pr.calm ? ' checked' : '') + '> <span>Calm mode<small>Fades only. No flashes, confetti or gags.</small></span></label>' +
      '<h4><label for="look-font">Code font</label></h4><div class="selectrow"><select id="look-font">' + Themes.codeFonts.map(function (f) {
        return '<option value="' + f.id + '"' + (f.id === pr.codeFont ? ' selected' : '') + '>' + esc(f.name) + ' · ' + esc(f.note) + '</option>';
      }).join('') + '</select></div>');
  }

  /* ---------- What I've learned ---------- */
  /* Each message you corrected me on is an example I read before judging new ones. A missed ask is tested as soon as
     you confirm it; one you said held nothing waits for your OK here, since it changes what I leave out. Either goes
     live only after a test run with it broke nothing (the lesson gate, learning/__init__.py). */
  var LEARNED = [['keep', 'Asks I missed'], ['skip', 'What isn’t a task'], ['dupes', 'How I spot duplicates'],
    ['series_suggest', 'What I suggest in a series']];
  /* extraction's lessons group by keep or skip; every other surface is a group of its own */
  function learnedGroup(x) { return x.surface && x.surface !== 'extract' ? x.surface : x.kind; }
  /* What came from drafts you edited sits with How you write; the rest is about your asks. A core with lessons but no
     voice keeps them all in one place. */
  function draftLessons() { return data.voice ? (data.lessons || []).filter(function (x) { return x.surface === 'draft'; }) : []; }
  function askLessons() { var d = draftLessons(); return (data.lessons || []).filter(function (x) { return d.indexOf(x) < 0; }); }
  function waits(rows) { return rows.some(function (x) { return x.status === 'proposed'; }); }
  function lessonRows(rows) {
    return '<ul class="set-apps">' + rows.map(function (x) {
      var b = busy['lesson-' + x.id], failed = x.eval_ok === 0 && x.status === 'proposed';
      /* the gate (docs/evals.md): a lesson goes live only once a test run with it broke nothing */
      var tag = x.status === 'active' ? ['In use', 'ok'] : x.status === 'off' ? ['Off', 'muted'] : x.status === 'testing' ? ['Testing', 'accent']
        : failed ? ['Made me worse in testing', 'warn'] : ['Waiting for your OK', 'accent'];
      var note = x.eval_note ? (/^job:/.test(x.eval_note) ? 'Testing it now. It goes live if nothing that worked before breaks.' : x.eval_note) : '';
      var acts = b ? '' : (x.status === 'proposed' || x.status === 'off' ? '<button type="button" class="btn small" data-lesson="use" data-id="' + x.id + '">' +
          (x.status === 'off' ? 'Turn back on' : failed ? 'Test it again' : 'Use it') + '</button>' : '') +
        (x.status !== 'off' ? '<button type="button" class="btn small" data-lesson="off" data-id="' + x.id + '">Turn off</button>' : '');
      return '<li class="set-app"><div><span>' + esc(x.rule) + '</span> ' + UI.pill(b || tag[0], b ? 'accent' : tag[1]) +
        (note && x.status !== 'active' ? '<p class="meta">' + esc(note) + '</p>' : '') + '</div><div class="segrow">' + acts + '</div></li>';
    }).join('') + '</ul>';
  }
  function learnedHTML() {
    if (!data.lessons) return '';
    var all = askLessons();
    var body = all.length ? LEARNED.concat(data.voice ? [] : [['draft', 'How I write']]).map(function (g) {
      var rows = all.filter(function (x) { return learnedGroup(x) === g[0]; });
      return rows.length ? '<h4>' + g[1] + '</h4>' + lessonRows(rows) : '';
    }).join('') : '<p class="meta">Nothing yet. When you tell me a message held nothing for you, or that I missed an ask, I learn from it here.</p>';
    return section('learned', 'What I’ve learned about your asks', 'Messages you corrected me on. I read them before judging new ones like them.', body +
      '<p class="meta"><a href="#/evals">How I score on my tests</a>: every eval run, for debugging.</p>' +
      '<span class="meta set-said" id="said-learned" role="status"></span>');
  }
  /* How you write (core/fuzz/voice.py): your own messages, shown to me before I draft one to the same person or people
     like them, and a few counted lines on how you write to each audience. Kept only on this Mac. */
  function voiceHTML() {
    var v = data.voice; if (!v) return '';
    var b = busy.voice;
    var toggle = '<label class="check"><input type="checkbox" id="set-voice"' + (v.enabled ? ' checked' : '') + (b ? ' disabled' : '') + '> <span>Use my own messages as examples' +
      '<small>Before I draft a message, I look at a few you wrote to the same person, or to people like them, and copy how you write, never what you said.</small></span></label>';
    var have = v.messages + (v.messages === 1 ? ' message' : ' messages') + ' of yours' +
      (v.edited_drafts ? ', and ' + v.edited_drafts + (v.edited_drafts === 1 ? ' draft' : ' drafts') + ' you edited' : '');
    var forget = v.messages ? '<div class="set-actions"><button type="button" class="btn small" data-voice="forget"' + (b ? ' disabled' : '') + '>' + (b === 'forget' ? 'Forgetting…' : 'Forget my messages') + '</button></div>' : '';
    var body = !v.enabled ? '<p class="meta">Off. I write plainly and briefly, and I don’t collect new messages of yours.' +
      (v.messages ? ' The ' + v.messages + ' I have stay on this Mac until you forget them.' : '') + '</p>' + forget :
      '<p class="meta">I have ' + have + '.' + (v.messages < v.want ? ' I’ll read back a few more from your sent mail and Slack.' : '') + '</p>' +
      (v.profiles.length ? '<h4>To each audience</h4><ul class="set-apps">' + v.profiles.map(function (p) {
        return '<li class="set-app"><div><span>' + esc(p.audience) + '</span> ' + UI.pill(p.messages + (p.messages === 1 ? ' message' : ' messages'), 'muted') +
          '<p class="meta">' + p.lines.map(esc).join(' ') + '</p></div></li>';
      }).join('') + '</ul>' : '<p class="meta">Once I have five messages to an audience, I’ll say here how you write to it.</p>') + forget;
    var rules = draftLessons();
    return section('voice', 'How you write', 'So my drafts sound like you. Your messages stay on this Mac.', toggle + (rules.length ? '<h4>From drafts you edited</h4>' + lessonRows(rules) : '') + body +
      '<span class="meta set-said" id="said-voice" role="status"></span>');
  }
  function voiceAction(what, on) {
    busy.voice = what; repaint('voice');
    var call = what === 'forget' ? Live.forgetVoice() : Live.setVoice(on);
    return call.then(function (r) {
      data.voice = r; busy.voice = false; repaint('voice');
      said('voice', what === 'forget' ? 'Forgotten. I’ll start again from your next messages.' : on ? 'On. My next drafts follow how you write.' : 'Okay.');
    }, function (e) { busy.voice = false; repaint('voice'); said('voice', 'That didn’t work: ' + e.message); });
  }
  /* The card stays where it is when what waited is answered; only the room's dot goes */
  function lessonAction(what, id) {
    var sec = draftLessons().some(function (x) { return x.id === id; }) ? 'voice' : 'learned';
    busy['lesson-' + id] = what === 'use' ? 'Turning on…' : 'Turning off…'; repaint(sec);
    return Live.lessonAction(id, what).then(function () { return Live.lessons(); }).then(function (r) {
      data.lessons = r.lessons; delete busy['lesson-' + id]; repaint(sec);
      var d = root && root.querySelector('.set-nav [data-room="know"] .set-dotat'); if (d) d.innerHTML = dot();
      var now = r.lessons.filter(function (x) { return x.id === id; })[0];
      said(sec, what !== 'use' ? 'Off. I won’t use it.' : now && now.status === 'testing' ? 'I’ll test it first, and use it once nothing breaks.' : 'On. I’ll use it from now on.');
    }, function (e) { delete busy['lesson-' + id]; repaint(sec); said(sec, 'That didn’t work: ' + e.message); });
  }

  /* The demo: start it over, or switch to your real queue */
  function demoHTML() {
    return section('queue', 'Demo', 'Invented tasks to try things out. Nothing reaches your accounts.',
      '<div class="set-actions"><button type="button" class="btn small" data-queue="reset">Reset demo data</button>' +
      (Live.canSwitch() ? '<button type="button" class="btn small" data-queue="switch">Switch account</button>' : '') + '</div>');
  }

  /* Tips for working with Fuzz (docs/slow-reveal.md), after the way back into the tour: a reference you open yourself. No badges, counts or progress, and only what exists. */
  var PRACTICES = [
    ['Decide at a fixed time', 'Triage time is on your calendar at the same time each working day, so you never decide when to deal with new things.'],
    ['Book it, don’t queue it', 'Book time puts a task on your calendar, so it stops sitting in a pile.'],
    ['Not now is an answer', 'Later brings a card back when you say, so you don’t have to remember it.'],
    ['Find your good hours', 'Tell me when you get things done and I’ll put Focus time there.'],
    ['Start small', 'Help me start gives you a two-minute first step instead of the whole task.'],
    ['Park a stray thought', 'Press T to park it without leaving the card.'],
    ['Get it out of your head', 'Dump mode on New: write it all in one box and I’ll sort it.'],
    ['Let it go', 'Letting a task go is a real outcome. You can bring it back.'],
    ['Say how you’re doing', 'Tell me at a check-in and I’ll change what comes next to match.'],
    ['Work in Claude together', 'Press C on a card to hand it over with everything it needs.'],
    ['Voice and style', 'Drafts that sound like you, learned from what you edit.'],
    ['Work alongside someone', 'In Focus time I’m there with you: I hold your place, and I’m here if you need me.'],
    ['Warm up and wind down', 'Focus time opens with a line to ease you in, and ends with a wrap-up, so picking it up later costs nothing.'],
    ['Put a clear end on it', 'Focus time ends with a wrap-up that says what got done, and stops you before your next meeting.'],
    ['See how long things take', 'The wrap-up says how long you worked, so you can plan around it.'],
    ['Look back weekly', 'On Mondays I ask how last week went on each deliverable, so you can stop keeping score.'],
    ['Give big work a home', 'A series keeps related tasks together and suggests the next one.']
  ];
  function practicesHTML() {
    return section('practices', 'Tips for working with Fuzz', null,
      '<div class="set-actions"><button type="button" class="btn small" data-again="1">Show me around again</button><span class="meta">My introduction and tips, from the start. Your settings stay as they are.</span></div>' +
      '<p class="meta">Everything I can help with, whenever you want it. I offer these one at a time, when they fit.</p><ul class="plain">' + PRACTICES.map(function (p) { return '<li><b>' + esc(p[0]) + '.</b> ' + esc(p[1]) + '</li>'; }).join('') + '</ul>');
  }

  /* ---------- Events ---------- */
  var SAVE = { me: saveMe, vips: saveVips, hours: saveHours, models: saveModels, sources: saveSources, folder: saveFolder };
  function onSubmit(e) {
    var f = e.target.dataset.form; if (!f) return;
    e.preventDefault();
    var saving = SAVE[f]();   /* reads what you typed before the section redraws as Saving… */
    busy[f] = true; repaint(f);
    saving.then(function (line) { busy[f] = false; repaint(f); said(f, line); },
      function (err) { busy[f] = false; repaint(f); said(f, 'I couldn’t save that: ' + err.message); });
  }
  function onClick(e) {
    var b = e.target.closest('button'); if (!b) return;
    if (b.dataset.app) return appAction(b.dataset.app, b.dataset.client);
    if (b.dataset.update) return updateAction(b.dataset.update);
    if (b.dataset.lesson) return lessonAction(b.dataset.lesson, parseInt(b.dataset.id, 10));
    if (b.dataset.voice) return voiceAction(b.dataset.voice);
    if (b.dataset.rbest) { var rb = b.dataset.rbest; return Live.rhythmSet(rb).then(function (r2) { data.rhythm = r2; repaint('rhythm'); }, function (err) { Say.tell('That didn’t save: ' + err.message, { stay: true }); }); }
    if (b.dataset.hmode) { hoursEdit.mode = b.dataset.hmode; repaint('hours'); return; }
    if (b.dataset.slots) return saveSlots(parseInt(b.dataset.slots, 10));
    if (b.dataset.more) { moreSlots = true; repaint('slots'); var five = root.querySelector('[data-slots="5"]'); if (five) five.focus({ preventScroll: true }); return; }
    if (b.dataset.always) return askAgain();
    if (b.dataset.list) return listAgain();
    if (b.dataset.choose) return chooseFolder();
    if (b.dataset.back) return App.goBack();
    if (b.dataset.again) return Onboard.again();
    if (b.dataset.queue === 'reset') return App.resetDemo();
    if (b.dataset.queue === 'switch') return Live.switchAccount();
    if (b.dataset.lookTheme) { App.setTheme(b.dataset.lookTheme); return repaint('look'); }
    if (b.dataset.lookMode) { App.setMode(b.dataset.lookMode); return repaint('look'); }
    if (b.dataset.lookContrast) { App.setContrast(b.dataset.lookContrast); repaint('look'); return repaint('comfort'); }
  }
  function onChange(e) {
    var t = e.target;
    if (t.id === 'look-font') return App.setCodeFont(t.value);
    if (t.id === 'look-calm') return App.setCalm(t.checked);
    if (t.id === 'set-voice') return voiceAction('enabled', t.checked);
    if (t.id === 'set-transcripts') {
      return Live.peopleSet({ read_transcripts: t.checked }).then(function (r) { data.people = r; repaint('transcripts'); said('transcripts', r.read_transcripts ? 'On. I’ll read the next one after it ends.' : 'Off. I’ll follow up from what you ticked.'); },
        function (err) { t.checked = !t.checked; said('transcripts', 'That didn’t save: ' + err.message); });
    }
    if (t.dataset.modelRole) { var o = root.querySelector('#model-other-' + t.dataset.modelRole); o.hidden = t.value !== OTHER; if (!o.hidden) o.focus(); return; }
    if (t.id === 'h-from') hoursEdit.from = parseFloat(t.value);
    else if (t.id === 'h-until') hoursEdit.until = parseFloat(t.value);
    else if (t.dataset.src !== undefined) setSource(parseInt(t.dataset.src, 10), t.dataset.group, t.checked);
    else if (t.dataset.tool) {
      var p = startPicks(toolsView());
      if (t.checked) p[t.dataset.group][t.dataset.tool] = true; else delete p[t.dataset.group][t.dataset.tool];
      p.dirty = true; repaint('sources');
    }
  }

  window.SettingsView = V;
})();
