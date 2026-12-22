/* The feedback button in the header.
   Live: a box to say what's wrong. It's saved on this machine with everything about the card on screen, for an AI to
   work from later (POST /card-feedback, core/fuzz/card_feedback.py, `fuzz feedback`). Nothing is sent anywhere.
   Demo, or "GitHub issue" in that box: a new GitHub issue with what the page knows filled in (version, view, the
   card's kind, live or demo, theme, screen, recent errors). The repo is public: an issue never carries task text,
   only route names, ids, counts and settings. Query values are dropped (#/work?what=… can be a task title).
   Loaded first in <head> so it hears errors from the very start. */
(function () {
  var REPO = 'https://github.com/dancingcactus/Fuzz-AI';
  var MAX_ERRORS = 5;
  var errors = [], version = null, fetching = null;

  function clip(s, n) { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  function where(file, line) { return file ? ' (' + String(file).replace(location.origin, '') + (line ? ':' + line : '') + ')' : ''; }
  /* No secrets or data in a public issue: URLs lose their query (/files/7?token=… is how artifacts load), tokens and
     bearer headers are blanked */
  function scrub(s) {
    return String(s).replace(/([\w.:\/-]*\/[\w.%\/-]*)\?[^\s'"`)]*/g, '$1?…')
      .replace(/(token=)[^&\s'"`]+/gi, '$1…').replace(/(bearer\s+)\S+/gi, '$1…');
  }
  function keep(msg) {
    var t = new Date().toTimeString().slice(0, 8);
    errors.push(t + ' ' + clip(scrub(msg), 220));
    if (errors.length > MAX_ERRORS) errors.shift();
  }
  window.addEventListener('error', function (e) {
    if (e.target && e.target !== window) { keep('failed to load ' + (e.target.src || e.target.href || e.target.tagName)); return; }
    keep((e.message || 'error') + where(e.filename, e.lineno));
  }, true);
  window.addEventListener('unhandledrejection', function (e) {
    var r = e.reason; keep('unhandled: ' + (r && r.message ? r.message : r));
  });
  var cerr = console.error;
  console.error = function () {
    try { keep('console: ' + Array.prototype.map.call(arguments, function (a) { return a && a.message ? a.message : a && typeof a === 'object' ? '{…}' : a; }).join(' ')); } catch (x) { /* ignore */ }
    return cerr.apply(console, arguments);
  };

  /* /version is only there under `fuzz serve`; the static demo shows "not served". Kept fresh on hover/focus so the
     click itself can open the tab right away (a popup opened after an await gets blocked). */
  var stale = false;   /* `fuzz serve` answers /health but not /version: its Python predates this page's JS */
  function refresh() {
    if (location.protocol === 'file:' || fetching) return;
    fetching = fetch('/version', { cache: 'no-store' }).then(function (r) {
      if (r.ok) return r.json();
      return fetch('/health', { cache: 'no-store' }).then(function (h) { return h.ok && h.json(); }).then(function (h) { stale = !!(h && h.ok); return null; });
    }).then(function (v) { version = v; }, function () { version = null; })
      .then(function () { fetching = null; });
  }

  function ago(sec) {
    var m = Math.round((Date.now() / 1000 - sec) / 60);
    return m < 60 ? m + 'm ago' : m < 2880 ? Math.round(m / 60) + 'h ago' : Math.round(m / 1440) + 'd ago';
  }
  function gitLine(g) { return g && g.commit ? '`' + g.commit + '` (' + g.branch + (g.dirty ? ', uncommitted edits' : '') + ')' : 'not a git checkout'; }
  function versionLine() {
    if (!version) return stale ? 'server predates /version (restart serve to see commits)' : 'not served by `fuzz serve` (static or file page)';
    var s = version.version + ' · tree ' + gitLine(version.tree) + ' · server ' + (version.server && version.server.commit ? '`' + version.server.commit + '`' : '?') + ' started ' + ago(version.started);
    if (version.server && version.tree && version.server.commit && version.server.commit !== version.tree.commit) s += ' · **server is behind the tree (restart serve)**';
    return s;
  }

  function context() {
    var h = (window.App && App.here && App.here()) || { name: '?', arg: null, params: {} };
    var keys = Object.keys(h.params || {});
    var route = '#/' + h.name + (h.arg ? '/' + h.arg : '') + (keys.length ? '?' + keys.join('&') : '');
    var title = (window.App && App.viewTitle && App.viewTitle()) || h.name;   /* the route's name, never a page's own title */
    var live = !!(window.Live && Live.on && Live.on());
    var data = [live ? 'Live' : 'Demo'];
    try {
      var st = Store.get();
      data.push(st.queue.length + ' in triage');
      var dw = window.DeepWork && DeepWork.label && DeepWork.label();
      if (dw && dw.session) data.push('Focus time session running');
    } catch (e) { /* the store isn't up yet */ }
    var p = (window.App && App.prefs && App.prefs()) || {};
    var look = [window.App && App.shownTheme ? App.shownTheme() : p.theme, p.theme === 'random' ? '(random)' : '', p.mode, 'contrast ' + p.contrast, p.calm ? 'calm' : ''].filter(Boolean).join(', ');
    var tz = ''; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { /* ignore */ }
    var d = new Date(), pad = function (n) { return (n < 10 ? '0' : '') + n; };
    var when = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ' ' + tz;
    var lines = ['**View:** ' + title + ' (`' + route + '`) on ' + (location.host || 'file')];
    /* The card on screen in Triage: its type only (task, deliv…) and card kind (decision, entity_person…), no text */
    var shown = null;
    try { shown = h.name === 'triage' && window.TriageView && TriageView.shown && TriageView.shown(); } catch (e) { /* ignore */ }
    if (shown) lines.push('**Card:** ' + shown.kind + (shown.cardKind ? ' · ' + shown.cardKind : '') + ' (`' + shown.id + '`)');
    return { title: title, lines: lines.concat([
      '**Fuzz:** ' + versionLine(),
      '**Data:** ' + data.join(' · '),
      '**Look:** ' + look,
      '**Screen:** ' + innerWidth + '×' + innerHeight + ' @' + (Math.round(devicePixelRatio * 100) / 100) + 'x · ' + clip(navigator.userAgent, 160),
      '**When:** ' + when,
      '**Recent errors:** ' + (errors.length ? '\n' + errors.map(function (e) { return '- `' + e.replace(/`/g, "'") + '`'; }).join('\n') : 'none')
    ]) };
  }

  function issueUrl() {
    var c = context();
    var body = '<!-- What happened, and what you expected. This repo is public: check the details below before you submit. -->\n\n\n\n' +
      '<details open><summary>Page details</summary>\n\n' + c.lines.join('\n') + '\n\n</details>\n';
    return REPO + '/issues/new?title=' + encodeURIComponent('[' + c.title + '] ') + '&body=' + encodeURIComponent(body);
  }

  /* What's on screen, private details and all: this only ever goes to the core on this machine. Read as the box
     opens, so a refresh behind it can't swap the card you mean. */
  function onScreen() {
    var h = App.here() || {}, shown = null, it = null, view = document.getElementById('view');
    try { shown = h.name === 'triage' && TriageView.shown(); } catch (e) { /* ignore */ }
    if (shown) it = Store.item(shown.id);
    else if (h.name === 'work' && h.arg) it = Store.item(h.arg);
    var c = context();
    return { item: it || null, card: !!shown, body: {
      card_id: (it && it.cardId) || null, task_id: (it && it.kind === 'task' && it.coreId) || null,
      page: { route: location.hash, details: c.lines, item: it || null, text: clip(view ? view.innerText : '', 20000) } } };
  }

  function openBox(btn) {
    var s = onScreen(), esc = UI.esc, busy = false;
    var d = UI.dialog('<form class="dlg-in" id="fb-form"><div class="dlg-top"><h2 id="fb-h">' + (s.card ? 'What’s wrong with this card?' : 'What’s wrong?') + '</h2>' +
      '<button type="button" class="iconbtn" data-close aria-label="Close"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>' +
      (s.item ? '<p class="dlg-what">“' + esc(s.item.title) + '”</p>' : '') +
      '<div><label class="sr" for="fb-text">What’s wrong</label><textarea id="fb-text" rows="4" required aria-describedby="fb-where" placeholder="What’s off, and what you’d expect instead"></textarea></div>' +
      '<p class="meta" id="fb-where">' + (s.item ? 'I’ll keep this with everything behind it: the messages, the draft and what I did. ' : 'I’ll keep this with what’s on the page. ') + 'It stays on this computer.</p>' +
      '<p class="fb-err" id="fb-err" role="alert" hidden></p>' +
      '<div class="dlg-actions"><button type="submit" class="btn primary">Save</button><button type="button" class="btn" data-issue title="Opens GitHub with this page’s details and none of the card’s text">Public GitHub issue instead</button></div></form>',
      { cls: 'fb-dlg', onClose: function () { btn.focus(); } });
    d.setAttribute('aria-labelledby', 'fb-h');
    var ta = d.querySelector('#fb-text'), err = d.querySelector('#fb-err'), save = d.querySelector('[type="submit"]');
    ta.focus();
    d.querySelector('[data-close]').onclick = function () { d.close(); };
    d.querySelector('[data-issue]').onclick = function () { window.open(issueUrl(), '_blank', 'noopener'); d.close(); };
    ta.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); d.querySelector('form').requestSubmit(); }
    });
    d.querySelector('form').addEventListener('submit', function (e) {
      e.preventDefault();
      var text = ta.value.trim(); if (busy) return;
      if (!text) { ta.value = ''; ta.reportValidity(); return; }
      busy = true; save.disabled = true; err.hidden = true;
      Live.cardFeedback(Object.assign({ text: text }, s.body)).then(function () {
        d.close(); Say.tell('Got it. I saved that on this computer.');
      }, function (x) {   /* the box stays, with what you typed */
        busy = false; save.disabled = false; err.hidden = false;
        err.textContent = x instanceof TypeError ? 'That didn’t save: Fuzz’s server isn’t answering. Check that Fuzz is running, then try again.'
          : x.status === 404 ? 'That didn’t save: Fuzz’s server is older than this page. Restart Fuzz, then try again.'
          : 'That didn’t save: ' + x.message;
      });
    });
  }

  window.Feedback = {
    url: issueUrl,
    errors: function () { return errors.slice(); },
    /* wires the header button; called from js/app.js once the header exists */
    bind: function (btn) {
      refresh();
      ['pointerenter', 'focus'].forEach(function (ev) { btn.addEventListener(ev, refresh); });
      btn.addEventListener('click', function () {
        if (window.Live && Live.on()) openBox(btn); else window.open(issueUrl(), '_blank', 'noopener');
      });
    }
  };
})();
