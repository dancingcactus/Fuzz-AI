/* Fuzz's memory in the app (docs/memory-layers.md):
   - Memory.askHTML / wireAsk: the ask box ("Who is Priya?"), answered by a headless read-only run, on the Artifacts
     page beside the Knowledge files and in the inspector.
   - InspectView (#/inspect, "Fuzz's memory", linked from Settings › What I know about you): the people, words, notes
     and decisions memory holds, in plain words, with where each came from; you can say a fact is right, fix it or add
     one. "Show debugging details" adds what a bug report or a test fixture needs: ids, trust sums, runs, Why not? and
     Copy as JSON. Without the core it shows js/demo-memory.js, a snapshot of what the core returns, and leaves out
     what a snapshot can't answer: the ask box, trust as of another date and changing a fact. */
(function () {
  var esc = UI.esc;
  var M = {};
  var CHEVRON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>';

  /* ---------- the ask box ---------- */
  M.askHTML = function () {
    return '<form class="memask" data-memask><label for="memq">Ask Fuzz’s memory</label>' +
      '<div class="memask-row"><input id="memq" type="text" autocomplete="off" maxlength="500" placeholder="Who is Priya? Why did we pick vendor B?">' +
      '<button class="btn small" type="submit">Ask</button></div><div class="memask-a" role="status" aria-live="polite"></div></form>';
  };
  M.wireAsk = function (root) {
    root.addEventListener('submit', function (e) {
      var f = e.target.closest('[data-memask]'); if (!f) return;
      e.preventDefault();
      var q = f.querySelector('input').value.trim(), out = f.querySelector('.memask-a'); if (!q) return;
      out.innerHTML = '<p class="meta">Fuzz is looking…</p>';
      Live.ask(q).then(function (a) {
        var src = (a.sources || []).filter(function (s) { return s && (s.link || s.title); });
        out.innerHTML = '<p>' + esc(a.text) + '</p>' + (src.length ? '<p class="meta">Sources: ' + src.map(function (s) {
          return /^https?:/.test(s.link || '') ? '<a href="' + esc(s.link) + '" target="_blank" rel="noopener">' + esc(s.title || s.link) + '</a>' : esc(s.title || s.link);
        }).join(' · ') + '</p>' : '');
      }, function (err) {
        out.innerHTML = '<p class="meta">' + esc(err.status === 404 ? 'Fuzz’s server is running older code than this page. Restart fuzz serve, then try again.' : err.message) + '</p>';
      });
    });
  };

  /* ---------- the page ----------
     The address says what's open: #/inspect (people), #/inspect/<words|notes|decisions|files|runs|whynot>, and
     #/inspect/<entity id> for one person or word, so Back works and a page can be linked to. */
  var V = {}, root = null, unsub = null, timer = 0, seq = 0, dseq = 0;
  var tab = 'people', picked = null, query = '', check = false, fixing = null, adding = false, after = null, full = false;   /* after: what to do once the one you picked is on screen */
  var at = '', state = '', run = null, panels = {};
  var TABS = [['people', 'People'], ['words', 'Words and tools'], ['notes', 'Notes'], ['decisions', 'Decisions'], ['files', 'Files']];
  var DEBUG_TABS = [['runs', 'Runs'], ['whynot', 'Why not?']];
  var GROUPS = [['term', 'Words'], ['tool', 'Tools'], ['org', 'Companies'], ['document', 'Documents'], ['ticket', 'Tickets']];
  var DEBUG_GROUPS = [['series', 'Series'], ['area', 'Areas']];   /* a series has its own page; areas are internal */
  var TYPE = { person: 'Person', term: 'Word', tool: 'Tool', org: 'Company', document: 'Document', ticket: 'Ticket', series: 'Series', area: 'Area' };
  var ATTR = { role: 'Role', team: 'Team', company: 'Company', manager: 'Manager', projects: 'Works on', owns: 'Looks after', cares_about: 'Cares about',
    how_met: 'How you met', works_hours: 'Working hours', prefers: 'Prefers', relationship: 'Your connection', contacts: 'Contacts', what_it_is: 'What it is',
    owner: 'Owner', used_for: 'Used for', definition: 'What it means', stands_for: 'Stands for' };
  var KIND = { meeting: 'Meeting', thread: 'Conversation', reference: 'Reference', learning: 'Something learned' };
  /* [what it is, where someone said it] */
  var SOURCE = { email: ['an email', 'in an email'], slack: ['a Slack message', 'on Slack'], teams: ['a Teams message', 'on Teams'], meeting: ['a meeting', 'in a meeting'],
    calendar: ['your calendar', 'in the calendar'], doc: ['a document', 'in a document'], directory: ['your company directory', 'in the company directory'] };
  var CAME = { email: 'Email', slack: 'Slack', teams: 'Teams', meeting: 'Meeting', calendar: 'Calendar', doc: 'Document', directory: 'Directory' };
  var LIST_MAX = 500;   /* the core's own limit per type */

  /* Showing debugging details: ids, trust sums, runs and Copy as JSON. Kept in this browser. */
  var DEBUG_KEY = 'fuzz.memory.debug', debug = false;
  try { debug = localStorage.getItem(DEBUG_KEY) === '1'; } catch (e) { /* off */ }

  /* The page reads the core, or in the demo the snapshot, answering the same paths */
  function demo() { return !(window.Live && Live.on()) && window.DemoMemory ? DemoMemory : null; }
  function inspect(path) {
    var D = demo();
    if (!D) return Live.inspect(path);
    var u = new URL(path || '/', location.origin), p = u.pathname, g = function (k) { return u.searchParams.get(k) || ''; }, m, r;
    if (p === '/') r = D.overview;
    else if (p === '/entities') {
      var want = g('q').toLowerCase();
      r = Object.assign({}, D.entities, { entities: D.entities.entities.filter(function (e) {
        var d = D.entity[e.id], hay = [e.name].concat(d.aliases, d.identifiers.map(function (i) { return i.value; })).join(' ').toLowerCase();
        return (!g('type') || e.type === g('type')) && (!g('state') || e.flags.indexOf(g('state')) > -1) && (!want || hay.indexOf(want) > -1);
      }) });
    }
    else if ((m = p.match(/^\/entities\/(\d+)$/))) r = D.entity[m[1]];
    else if (p === '/why_not') r = D.why_not[g('a') + '-' + g('b')];
    else if ((m = p.match(/^\/runs\/(\d+)$/))) r = D.run[m[1]];
    else r = { '/knowledge': D.knowledge, '/decisions': D.decisions, '/runs': D.runs, '/files': D.files_state }[p];
    if (!r) return Promise.reject(new Error(p === '/why_not' ? 'The demo has no two entities with those numbers.' : 'The demo has nothing for that.'));
    return Promise.resolve(JSON.parse(JSON.stringify(r)));
  }

  function q(o) { var p = Object.keys(o).filter(function (k) { return o[k]; }).map(function (k) { return k + '=' + encodeURIComponent(o[k]); }); return p.length ? '?' + p.join('&') : ''; }
  function atIso() { return debug && at ? at + 'T12:00:00Z' : ''; }
  /* What each label means, shown when you point at it, tab to it or tap it */
  var MEANS = {
    'Confirmed by you': 'You told me this, or said it’s right. I trust it most.',
    'In their own words': 'They said this themselves.',
    'Official': 'This comes from your company directory.',
    'Not confirmed': 'I read this in your messages or meetings, but you haven’t confirmed it.',
    'My guess': 'Nobody said this outright. I worked it out, and I won’t act on it unless you confirm it.',
    'My guess, not corrected so far': 'I worked this out. You’ve seen it on a few days without correcting it, so I trust it a little more.',
    'May be out of date': 'I learned this a while ago, and things like this change. It may still be true.',
    'Sources disagree': 'My sources told me different things, so I’m not sure which is right.',
    'Decided': 'The person who made this call said so, or you told me it was decided.',
    'Not sure it’s settled': 'It sounded like a decision, but I’m not sure it’s final.',
    'Changed since': 'A later decision replaced this one.',
    'Not a decision': 'You told me this wasn’t a decision.',
    'Undone': 'This was taken back with Undo.',
    'Worth checking': 'Shows only the ones where my sources disagree, or that may be out of date.'
  };
  /* inLink: a label inside a row you click can't be a button too, so there it only answers the mouse */
  function pillHTML(text, tone, inLink) {
    var tag = inLink || !MEANS[text] ? 'span' : 'button';
    return '<' + tag + (tag === 'button' ? ' type="button"' : '') + ' class="pill pill--' + tone + '"' + (MEANS[text] ? ' data-means="' + esc(text) + '"' : '') + '>' + esc(text) + '</' + tag + '>';
  }
  var tipFor = null;
  function hideTip() {
    var t = $('insp-tip'); if (t) t.remove();
    if (tipFor) tipFor.removeAttribute('aria-describedby');
    tipFor = null;
  }
  function showTip(el) {
    if (el === tipFor && $('insp-tip')) return;
    hideTip();
    var t = document.createElement('div'); t.id = 'insp-tip'; t.className = 'insp-tip'; t.setAttribute('role', 'tooltip'); t.textContent = MEANS[el.dataset.means];
    root.appendChild(t); tipFor = el; el.setAttribute('aria-describedby', 'insp-tip');
    placeTip();
  }
  function placeTip() {
    var t = $('insp-tip'); if (!t || !tipFor) return;
    /* under the label, or above it when there's no room; always inside the window */
    var r = tipFor.getBoundingClientRect(), w = t.offsetWidth, h = t.offsetHeight, wide = document.documentElement.clientWidth;
    t.style.left = Math.max(8, Math.min(r.left, wide - w - 8)) + 'px';
    t.style.top = (r.bottom + h + 8 > window.innerHeight ? r.top - h - 4 : r.bottom + 4) + 'px';
  }
  function onTip(e) {
    var el = e.target.closest && e.target.closest('[data-means]');
    if (el) showTip(el); else if (e.type !== 'focusin' && !(e.target.closest && e.target.closest('#insp-tip'))) hideTip();
  }
  /* A tap also sends the page a pointer arriving and leaving, so only a mouse's count: a tap's tip stays until the next */
  function mouse(fn) { return function (e) { if (e.pointerType === 'mouse') fn(e); }; }
  function onTipOut(e) { if (!e.relatedTarget || !root.contains(e.relatedTarget)) hideTip(); }
  function onTipKey(e) { if (e.key === 'Escape' && tipFor) { hideTip(); e.preventDefault(); e.stopPropagation(); } }
  var TIP_ON = [['pointerover', mouse(onTip)], ['focusin', onTip], ['click', onTip], ['pointerleave', mouse(onTipOut)], ['focusout', hideTip]];
  function copyBtn(key) { return debug ? '<button type="button" class="btn small" data-copy="' + key + '">Copy as JSON</button>' : ''; }
  function when(t) { return t ? esc(String(t).replace('T', ' ').replace(/(:\d\d)(\.\d+)?(Z|\+00:00)$/, '$1')) : ''; }
  /* Oct 19, with the year once it isn't this one */
  function day(t) {
    var d = t ? new Date(t) : null; if (!d || isNaN(d)) return '';
    var o = { month: 'short', day: 'numeric' }; if (d.getFullYear() !== new Date().getFullYear()) o.year = 'numeric';
    return d.toLocaleDateString(undefined, o);
  }
  function web(href) { return /^https?:/.test(href || ''); }
  function openLink(href, what) { return web(href) ? ' · <a href="' + esc(href) + '" target="_blank" rel="noopener" aria-label="' + esc('Open ' + (what || 'where it came from')) + '">Open</a>' : ''; }
  function join(list) { return list.filter(Boolean).join(' · '); }
  function label(attr) { var s = String(attr || ''); return ATTR[s] || s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' '); }
  function person(id, name) { return '<a href="#/inspect/' + id + '">' + esc(name) + '</a>'; }
  function fail(e) { return '<p class="lempty">' + esc(e.status === 404 && !demo() ? 'I couldn’t find that. If Fuzz was just updated, restart it, then try again.' : 'I couldn’t open this: ' + e.message) + '</p>'; }
  function $(id) { return document.getElementById(id); }
  function isList() { return tab === 'people' || tab === 'words'; }
  function tabs() { return debug ? TABS.concat(DEBUG_TABS) : TABS; }

  function paint() {
    if (!root) return;
    root.innerHTML = (demo() ? '' : '<a class="linkbtn set-back" href="#/settings/know">' + CHEVRON + 'What I know about you</a>') +
      '<div class="tasks-head"><h1 tabindex="-1">Fuzz’s memory</h1><p class="meta">The people, words and decisions I’ve picked up from your work, and where each came from.' +
      (demo() ? ' This is the demo: an invented first week.' : ' If I got something wrong, you can fix it here.') + '</p></div>' +
      (demo() ? '' : M.askHTML()) +
      '<nav class="segrow" aria-label="Fuzz’s memory" id="insp-tabs">' + tabs().map(function (t) {
        return '<a class="seg" href="#/inspect/' + t[0] + '"' + (t[0] === tab ? ' aria-current="page"' : '') + '>' + t[1] + '</a>';
      }).join('') + '</nav>' +
      (debug ? '<div class="insp-top"><div class="insp-counts" id="insp-counts"></div>' + (demo() ? '' : '<label class="insp-at">Trust as of <input type="date" id="insp-at" value="' + esc(at) + '"></label>') + '</div>' : '') +
      '<div id="insp-body" class="insp-body"><p class="lempty">One moment…</p></div>' +
      '<label class="check insp-debug"><input type="checkbox" id="insp-debug"' + (debug ? ' checked' : '') + '><span>Show debugging details<small>Record numbers, how trust is worked out, and what each run stored. For bug reports.</small></span></label>';
    if (debug) inspect('').then(function (o) {
      var c = $('insp-counts'); if (!c) return;
      c.innerHTML = [['entities', 'entities'], ['facts', 'live facts'], ['knowledge', 'knowledge'], ['decisions', 'decisions'], ['open_cards', 'cards open'], ['held_by_cap', 'held by the cap'], ['refusals', 'refused']]
        .map(function (k) { return '<span class="pill pill--muted">' + esc(String(o[k[0]])) + ' ' + k[1] + '</span>'; }).join('');
    }, function () {});
    body();
  }
  function setBody(html) { hideTip(); var b = $('insp-body'); if (b) b.innerHTML = html; }

  function body() {
    if (isList()) return people();
    if (tab === 'notes') return texts('knowledge', '/knowledge', 'Search notes', knowledgeHTML);
    if (tab === 'decisions') return texts('decisions', '/decisions', 'Search decisions', decisionsHTML);
    if (tab === 'files') return load('/files', function (r) { panels.files = r; setBody(copyBtn('files') + filesHTML(r)); });
    if (tab === 'runs') return runs();
    if (tab === 'whynot') return setBody('<form class="insp-form" data-whynot><label>Entity <input type="text" name="a" inputmode="numeric" required></label><label>and entity <input type="text" name="b" inputmode="numeric" required></label>' +
      '<button class="btn small" type="submit">Why no “same person?” card</button></form><div id="insp-why"></div>');
  }
  /* Only the newest request paints: a slow one never lands on another tab */
  function load(path, done) {
    var n = ++seq;
    return inspect(path).then(function (r) { if (root && n === seq) done(r); }, function (e) { if (root && n === seq) setBody(fail(e)); });
  }
  function searchHTML(text) {
    return '<div class="insp-search"><label class="sr" for="insp-q">' + text + '</label><input id="insp-q" type="search" autocomplete="off" placeholder="' + text + '" value="' + esc(query) + '"></div>';
  }

  /* ---------- people, and words and tools: a list, and the one you picked ---------- */
  function people() {
    var ppl = tab === 'people';
    setBody('<div class="insp-split' + (picked ? ' has-pick' : '') + '"><div class="insp-side">' + searchHTML(ppl ? 'Search by name or email' : 'Search words and tools') +
      (debug ? '<div class="insp-form"><label>Only <select id="insp-state">' + ['', 'provisional', 'stale', 'disputed', 'merged', 'thin', 'undefined'].map(function (t) { return '<option value="' + t + '"' + (t === state ? ' selected' : '') + '>' + (t || 'All') + '</option>'; }).join('') + '</select></label></div>' : '') +
      copyBtn('entities') + '<div id="insp-list"><p class="lempty">One moment…</p></div></div>' +
      '<div id="insp-detail" role="region" aria-label="Details"><p class="lempty">' + (picked ? 'One moment…' : ppl ? 'Pick someone to see what I know about them.' : 'Pick one to see what I know about it.') + '</p></div></div>');
    list();
    if (picked) detail();
  }

  function list() {
    var n = ++seq, types = tab === 'people' ? [['person']] : GROUPS.concat(debug ? DEBUG_GROUPS : []);
    Promise.all(types.map(function (t) { return inspect('/entities' + q({ type: t[0], state: debug ? state : '', q: query.trim(), at: atIso() })); })).then(function (rs) {
      if (!root || n !== seq || !$('insp-list')) return;
      var all = []; full = false;
      rs.forEach(function (r) { full = full || r.entities.length >= LIST_MAX; all = all.concat(r.entities); });
      panels.entities = { entities: all };
      paintList(all);
    }, function (e) { if (root && n === seq && $('insp-list')) $('insp-list').innerHTML = fail(e); });
  }
  function worth(e) { return e.flags.indexOf('disputed') > -1 || e.flags.indexOf('stale') > -1; }
  function paintList(all) {
    hideTip();
    var box = $('insp-list'), old = box.querySelector('.insp-scroll'), top = old ? old.scrollTop : 0;
    if (!debug) all = all.filter(function (e) { return !e.redirect_to; });   /* merged: it's under the other name */
    var any = all.some(worth), rows = check && any ? all.filter(worth) : all;
    /* What I know most about first */
    rows.sort(function (a, b) { return !!b.facts - !!a.facts || b.sightings - a.sightings || a.name.localeCompare(b.name); });
    var groups = tab === 'people'
      ? [['', rows.filter(function (e) { return e.facts; })], ['I don’t know much about them yet', rows.filter(function (e) { return !e.facts; })]]
      : GROUPS.concat(DEBUG_GROUPS).map(function (g) { return [g[1], rows.filter(function (e) { return e.type === g[0]; })]; });
    var none = query.trim() ? 'Nothing matches “' + query.trim() + '”.' : debug && state ? 'Nothing matches.' : tab === 'people' ? 'No one yet. People show up here as I read your messages and meetings.' : 'Nothing yet. Words and tools show up here as I read your messages and meetings.';
    box.innerHTML = (any ? '<button type="button" class="seg insp-check" data-check data-means="Worth checking" aria-pressed="' + check + '">Worth checking</button>' : '') +
      (rows.length ? '<div class="insp-scroll">' + groups.map(function (g) {
        return g[1].length ? (g[0] ? '<h2 class="insp-group">' + g[0] + '</h2>' : '') + '<ul class="insp-list">' + g[1].map(rowHTML).join('') + '</ul>' : '';
      }).join('') + '</div>' : '<p class="lempty">' + esc(none) + '</p>') +
      (full ? '<p class="meta insp-full">These are the newest ' + LIST_MAX + '. Search to find the rest.</p>' : '');
    var sc = box.querySelector('.insp-scroll'); if (sc) sc.scrollTop = top;
  }
  function rowHTML(e) {
    var pills = (e.flags.indexOf('disputed') > -1 ? pillHTML('Sources disagree', 'warn', true) : '') + (e.flags.indexOf('stale') > -1 ? pillHTML('May be out of date', 'warn', true) : '');
    var sub = e.gist || (e.facts ? e.facts + (e.facts === 1 ? ' thing' : ' things') + ' I know' : e.type === 'person' && e.provisional ? 'Just a name so far' : e.sightings ? 'Came up ' + (e.sightings === 1 ? 'once' : e.sightings + ' times') : 'Nothing yet');
    return '<li><a class="insp-row" href="#/inspect/' + e.id + '" data-entity="' + e.id + '"' + (picked === e.id ? ' aria-current="true"' : '') + '><span class="insp-name">' + esc(e.name) + '</span>' +
      '<span class="insp-gist">' + esc(sub) + '</span>' + (pills ? '<span class="insp-flags">' + pills + '</span>' : '') +
      (debug ? '<span class="insp-raw">#' + e.id + ' · ' + esc(e.type) + ' · ' + e.facts + ' facts · seen ' + e.sightings + '×' + (e.flags.length ? ' · ' + esc(e.flags.join(', ')) : '') + '</span>' : '') + '</a></li>';
  }

  /* The one you picked. then: called once it's on screen, even if that means another tab first */
  function detail(then) {
    if (then) after = then;
    var id = picked, n = ++dseq;
    return inspect('/entities/' + id + q({ at: atIso() })).then(function (d) {
      if (!root || n !== dseq || picked !== id) return;
      panels.entity = d;
      var home = d.entity.type === 'person' ? 'people' : 'words';
      if (tab !== home) { tab = home; query = ''; check = false; paint(); return; }   /* a link from a decision, or an address opened cold */
      paintDetail(); then = after; after = null; if (then) then();
    }, function (err) { if (root && n === dseq && $('insp-detail')) $('insp-detail').innerHTML = backHTML() + fail(err); });
  }
  function backHTML() { return '<a class="linkbtn insp-back" href="#/inspect/' + tab + '">' + CHEVRON + (tab === 'people' ? 'Everyone' : 'All words and tools') + '</a>'; }

  function paintDetail() {
    hideTip();
    var d = panels.entity, e = d.entity, el = $('insp-detail'); if (!el) return;
    var name = e.display_name, low = name.toLowerCase();
    var also = d.aliases.filter(function (a) { return low.indexOf(a.toLowerCase()) < 0; });
    var mail = d.identifiers.filter(function (i) { return i.type === 'email'; }).map(function (i) { return i.value; });
    var h = backHTML() + '<div class="insp-card"><div><h2 tabindex="-1" id="insp-h">' + esc(name) + '</h2><p class="meta">' + esc(join([TYPE[e.type] || e.type].concat(mail, also.length ? 'also called ' + also.join(', ') : ''))) + '</p></div>';
    if (e.provisional && e.type === 'person') h += '<p class="meta">I’ve only seen the name, so I’m not sure yet who this is.</p>';
    if (debug) h += rawEntity(d);
    h += factsHTML(d) + addHTML(d);
    var kn = d.knowledge.length ? knowledgeHTML(d.knowledge) : '', ds = d.decisions.length ? decisionsHTML(d.decisions) : '';
    if (ds) h += '<h3>Decisions</h3>' + ds;
    if (kn) h += '<h3>Notes</h3>' + kn;
    h += askedHTML(d) + cameUpHTML(d) + (debug ? rawHistory(d) : '');
    el.innerHTML = h + '</div>';
  }

  /* ---------- facts ---------- */
  /* How sure, in a few words: [text, tone] */
  function sure(f) {
    var t = f.trust || {};
    if (t.level === 'confirmed') return ['Confirmed by you', 'ok'];
    if (t.level === 'authoritative') return f.authority === 'official' ? ['Official', 'ok'] : ['In their own words', 'ok'];
    if (t.level === 'inferred') return ['My guess', 'warn'];
    if (t.level === 'stale') return ['May be out of date', 'warn'];
    return t.base === 'inferred' ? ['My guess, not corrected so far', 'muted'] : ['Not confirmed', 'muted'];
  }
  function fromText(f) {
    var src = (f.sources || [])[0] || f, s = SOURCE[f.source_kind], d = day(f.source_ts || f.captured_at), t;
    if (f.how === 'edited' || f.source_kind === 'you') t = 'You told me';
    else if (f.how === 'inferred') t = 'Worked out from ' + (f.said_by_name ? 'what ' + f.said_by_name + ' said' + (s ? ' ' + s[1] : '') : s ? s[0] : 'your messages');
    else if (f.said_by_name) t = f.said_by_name + (s ? ', ' + s[1] : ' said so');
    else t = 'From ' + (s ? s[0] : 'your messages');
    return esc(join([t, d, f.corroborated > 1 ? f.corroborated + ' sources agree' : ''])) + openLink(f.link || src.link, 'where I got ' + label(f.attr).toLowerCase() + ': ' + f.value);
  }
  function factsHTML(d) {
    var by = {}, order = [], old = [];
    d.facts.forEach(function (f) {
      if (f.state !== 'winner' && !f.disputed) { old.push(f); return; }
      if (!by[f.attr]) { by[f.attr] = []; order.push(f.attr); }
      by[f.attr].push(f);
    });
    /* the core's own order of attributes: role and team before how you met */
    var rank = (d.attrs || []).map(function (a) { return a.attr; });
    order.sort(function (a, b) { return rank.indexOf(a) - rank.indexOf(b); });
    var h = '<h3>What I know</h3>' + (order.length ? '<dl class="insp-facts">' + order.map(function (a) {
      var split = by[a].some(function (f) { return f.disputed; });
      return '<div class="insp-fact"><dt>' + esc(label(a)) + '</dt><dd>' + (split ? '<p class="insp-split-note">' + pillHTML('Sources disagree', 'warn') + '</p>' : '') + by[a].map(function (f) { return factHTML(f, d, split); }).join('') + '</dd></div>';
    }).join('') + '</dl>' : '<p class="meta">Nothing yet, only that ' + (d.entity.type === 'person' ? 'they' : 'it') + ' came up.</p>');
    /* what lost to a better source; and with debugging on, what you said was wrong or undid */
    old = old.filter(function (f) { return debug || f.state === 'superseded'; });
    if (old.length) h += '<details class="card-details insp-old"' + (debug ? ' open' : '') + '><summary>Earlier answers</summary><ul class="insp-plain">' + old.map(function (f) {
      return '<li><b>' + esc(label(f.attr)) + ':</b> ' + esc(f.value) + '<span class="insp-from">' + fromText(f) + '</span>' + (debug ? rawFact(f) : '') + '</li>';
    }).join('') + '</ul></details>';
    return h;
  }
  function single(d, attr) { return (d.attrs || []).some(function (a) { return a.attr === attr && a.single; }); }
  function factHTML(f, d, split) {
    var s = sure(f), what = label(f.attr).toLowerCase() + ': ' + f.value, can = !demo() && !d.follows_to.length;
    var h = '<div class="insp-val"><div class="insp-v"><b>' + esc(f.value) + '</b> ' + pillHTML(s[0], s[1]) + '</div><p class="insp-from">' + fromText(f) + '</p>' + (debug ? rawFact(f) : '');
    if (can && fixing === f.id) {
      h += '<form class="insp-fix" data-fix="' + f.id + '" data-attr="' + esc(f.attr) + '">' + (single(d, f.attr)
        ? '<label class="sr" for="insp-fixv">What it should say</label><input id="insp-fixv" type="text" name="value" maxlength="500" autocomplete="off" required value="' + esc(f.value) + '"><button class="btn primary small" type="submit">Save</button>' : '') +
        '<button class="btn small" type="button" data-wrong="' + f.id + '">That’s wrong, drop it</button><button class="btn small" type="button" data-nofix>Never mind</button></form>';
    } else if (can) {
      var ok = split || s[1] !== 'ok';
      h += '<div class="insp-acts">' + (ok ? '<button type="button" class="linkbtn inline" data-right="' + f.id + '" aria-label="' + esc('That’s right, ' + what) + '">That’s right</button>' : '') +
        '<button type="button" class="linkbtn inline" data-open-fix="' + f.id + '" aria-label="' + esc('Fix ' + what) + '">Fix</button></div>';
    }
    return h + '</div>';
  }
  function addHTML(d) {
    if (demo() || d.follows_to.length) return '';
    var have = {}; d.facts.forEach(function (f) { if (f.state === 'winner') have[f.attr] = true; });
    var free = (d.attrs || []).filter(function (a) { return !(a.single && have[a.attr]); });
    if (!free.length) return '';
    if (!adding) return '<div><button type="button" class="btn small" data-add>Tell me something</button></div>';
    return '<form class="insp-form" data-addfact><label>What <select name="attr" id="insp-add">' + free.map(function (a) { return '<option value="' + esc(a.attr) + '">' + esc(label(a.attr)) + '</option>'; }).join('') + '</select></label>' +
      '<label class="insp-wide">Your answer <input type="text" name="value" maxlength="500" autocomplete="off" required></label><button class="btn primary small" type="submit">Save</button><button class="btn small" type="button" data-noadd>Never mind</button></form>';
  }

  /* ---------- where it came up ---------- */
  function once(list, key) { var seen = {}; return list.filter(function (x) { var k = key(x); if (!k || seen[k]) return false; return (seen[k] = true); }); }
  /* The first few, the rest folded */
  function fewHTML(items, what) {
    var N = 4, ul = function (l) { return '<ul class="insp-plain">' + l.join('') + '</ul>'; };
    return ul(items.slice(0, N)) + (items.length > N ? '<details class="card-details"><summary>' + what + '</summary>' + ul(items.slice(N)) + '</details>' : '');
  }
  function askedHTML(d) {
    var asks = once(d.mentions, function (m) { return m.ask; });
    return asks.length ? '<h3>In what people asked you</h3>' + fewHTML(asks.map(function (m) { return '<li>' + esc(m.ask) + '</li>'; }), 'More asks') : '';
  }
  function cameUpHTML(d) {
    /* one message can hold a name in several ways (from, about): it's still one message */
    var s = once(d.sightings, function (x) { return x.signal_key; });
    if (!s.length) return '';
    return '<h3>Where ' + (d.entity.type === 'person' ? 'they' : 'it') + ' came up</h3>' + fewHTML(s.map(function (x) {
      return '<li>' + (x.quote ? '“' + esc(x.quote) + '”' : 'A message') + '<span class="insp-from">' + esc(join([CAME[x.source] || x.source, day(x.ts)])) + openLink(x.link, 'the message') + '</span></li>';
    }), 'Earlier ones');
  }

  /* ---------- notes, decisions, files ---------- */
  function texts(key, path, ask, html) {
    return load(path, function (r) {
      panels[key] = r;
      setBody((r[key].length ? searchHTML(ask) : '') + copyBtn(key) + '<div id="insp-texts"></div>');
      paintTexts = function () {
        var want = query.trim().toLowerCase();
        var hits = r[key].filter(function (x) { return !want || [x.title, x.summary_md, x.what, x.why, x.decided_by_name].concat((x.links || []).map(function (l) { return l.name; })).join(' ').toLowerCase().indexOf(want) > -1; });
        $('insp-texts').innerHTML = want && !hits.length ? '<p class="lempty">Nothing matches “' + esc(query.trim()) + '”.</p>' : html(hits, r[key]);
      };
      paintTexts();
    });
  }
  var paintTexts = null;
  function named(links, kinds) {
    return once((links || []).filter(function (l) { return !l.removed && l.target_type === 'entity' && l.name && (!kinds || kinds.indexOf(l.kind) > -1); }), function (l) { return l.target_id; })
      .map(function (l) { return person(l.target_id, l.name); }).join(', ');
  }

  function knowledgeHTML(list) {
    list = list.filter(function (k) { return debug || k.status === 'live'; });
    if (!list.length) return '<p class="lempty">No notes yet. I keep the gist of meetings and longer conversations here.</p>';
    return '<ul class="insp-cards">' + list.map(function (k) {
      var who = named(k.links);
      return '<li><h4>' + esc(k.title || 'Untitled') + '</h4><p class="insp-from">' + esc(join([KIND[k.kind] || k.kind, day(k.source_ts || k.captured_at)])) + openLink(k.link, k.title) + '</p>' +
        '<div class="md">' + UI.md(k.summary_md || '') + '</div>' + (who ? '<p class="insp-from">With ' + who + '</p>' : '') +
        (debug ? '<p class="insp-raw">#' + k.id + ' · ' + esc(k.status) + ' · ' + esc(k.how) + ' · ' + esc(k.authority) + (k.links && k.links.length ? ' · ' + k.links.map(function (l) { return esc(l.kind + ': ' + (l.name || l.target_type + ' #' + l.target_id)); }).join(', ') : '') + '</p>' : '') + '</li>';
    }).join('') + '</ul>';
  }

  var DECIDED = { recorded: ['Decided', 'ok'], proposed: ['Not sure it’s settled', 'warn'], reversed: ['Changed since', 'muted'], rejected: ['Not a decision', 'muted'], undone: ['Undone', 'muted'] };
  function decisionsHTML(list, all) {
    list = list.filter(function (d) { return debug || (d.status !== 'rejected' && d.status !== 'undone'); });
    if (!list.length) return '<p class="lempty">No decisions yet. When your team settles something, I note what and why here.</p>';
    return '<ul class="insp-cards">' + list.map(function (d) {
      var s = DECIDED[d.status] || [d.status, 'muted'], by = d.decided_by_name ? (d.decided_by ? person(d.decided_by, d.decided_by_name) : esc(d.decided_by_name)) : '';
      var next = (all || list).filter(function (x) { return (d.reversed_by || []).indexOf(x.id) > -1; })[0];
      var alt = Array.isArray(d.alternatives) ? d.alternatives : [];
      return '<li><h4>' + esc(d.what) + ' ' + pillHTML(s[0], s[1]) + '</h4><p class="insp-from">' + join([by, esc(day(d.decided_at || d.captured_at))]) + openLink(d.link, d.what) + '</p>' +
        (d.why ? '<p>Why: ' + esc(d.why) + '</p>' : '') + (alt.length ? '<p class="insp-from">Also considered: ' + esc(alt.join(', ')) + '</p>' : '') +
        (next ? '<p class="insp-from">Now: ' + esc(next.what) + '</p>' : '') +
        (debug ? '<p class="insp-raw">#' + d.id + ' · ' + esc(d.status) + ' · ' + esc(d.how) + ' · ' + esc(d.authority) + (d.confidence != null ? ' · confidence ' + d.confidence : '') +
          (d.reverses ? ' · reverses #' + d.reverses : '') + (d.reversed_by && d.reversed_by.length ? ' · reversed by #' + d.reversed_by.join(', #') : '') + '</p>' : '') + '</li>';
    }).join('') + '</ul>';
  }

  function filesHTML(r) {
    return (r.files.length ? '<p class="meta">I keep these up to date from what’s on this page.</p><ul class="lrows">' + r.files.map(function (f) {
      return '<li><a class="lrow arow" href="' + esc(f.url) + '"><span class="lrow-main"><span class="rt">' + esc(f.title || f.path) + '</span></span><span class="lrow-sub">Updated ' + esc(day(f.updated_at)) + '</span></a></li>';
    }).join('') + '</ul>' : '<p class="lempty">No files yet. Once I know enough, I write up your people, glossary and decisions here.</p>') +
      (debug ? '<p class="insp-raw">Onboarding mode ' + (r.onboarding ? 'on (since ' + when(r.onboarding_from) + ')' : 'off') + ' · memory cards today ' + r.cards_today + ' of ' + r.card_cap + '</p>' : '');
  }

  /* ---------- debugging details ---------- */
  function rawEntity(d) {
    var e = d.entity, h = copyBtn('entity') + '<div class="insp-raw"><p>#' + e.id + ' · ' + esc(e.type) + (e.provisional ? ' · provisional' : '') + '</p>';
    if (d.follows_to.length) h += '<p>Merged into #' + d.follows_to.join(' → #') + '</p>';
    if (d.merged_in.length) h += '<p>Holds the facts of #' + d.merged_in.join(', #') + ' (merged in)</p>';
    h += '<p>Aliases: ' + esc(d.aliases.join(', ') || 'none') + (d.identifiers.length ? ' · ' + d.identifiers.map(function (i) { return esc(i.type + ': ' + i.value); }).join(', ') : '') + '</p>';
    /* a series or an area (areas show nowhere else): its state, the judge's reason and its anchors */
    if (d.series) h += '<p>' + esc(d.series.kind === 'area' ? 'Area' : 'Series #' + d.series.id) + ' · ' + esc(d.series.state) +
      (d.series.kind === 'area' ? ' · ruled at ' + (d.series.ruled_size || 0) + ' tasks' : ' · ' + d.series.tasks + ' tasks') + (d.series.why ? ' · ' + esc(d.series.why) : '') + '</p>' +
      ((d.series.anchors || []).length ? '<p>Anchors: ' + d.series.anchors.map(function (a) { return esc((a.label || a.key) + (a.removed ? ' (removed)' : a.how === 'added' ? ' (yours)' : '')); }).join(', ') + '</p>' : '');
    if (d.entity_links.length) h += '<p>Kept separate from #' + d.entity_links.map(function (l) { return l.a === e.id ? l.b : l.a; }).join(', #') + '</p>';
    return h + '</div>';
  }
  function rawFact(f) {
    return '<p class="insp-raw">#' + f.id + ' · ' + esc(f.attr) + ' · ' + esc(f.state) + (f.disputed ? ' · disputed' : '') + ' · ' + esc(f.how) + ' · ' + esc(f.authority) + ' · ' + when(f.source_ts || f.captured_at) +
      ' · shown ' + (f.views || []).length + '×<br>' + esc((f.trust || {}).why || '') + '</p>';
  }
  function rawHistory(d) {
    var ul = function (l) { return '<ul class="insp-mini insp-raw">' + l.join('') + '</ul>'; }, h = '';
    if (d.sightings.length) h += '<h3>Sightings</h3>' + ul(d.sightings.map(function (s) { return '<li>' + esc(s.role) + ' · ' + when(s.ts) + ' · ' + esc(s.signal_key) + '</li>'; }));
    if (d.mentions.length) h += '<h3>Mentions</h3>' + ul(d.mentions.map(function (m) { return '<li>' + esc(m.strength) + ' · ' + esc(m.ask || '(an update)') + (m.task_id ? ' · task #' + m.task_id : '') + '</li>'; }));
    if (d.cards.length) h += '<h3>Cards</h3>' + ul(d.cards.map(function (c) { return '<li>#' + c.id + ' ' + esc(c.kind) + ' · ' + esc(c.status) + (c.answer ? ' · ' + esc(c.answer.option) : '') + ' · ' + when(c.created_at) + '</li>'; }));
    return h + '<h3>History</h3>' + (d.events.length ? ul(d.events.map(function (v) { return '<li>' + when(v.ts) + ' <b>' + esc(v.type) + '</b> by ' + esc(v.actor) + (v.run_id ? ' (run ' + v.run_id + ')' : '') + '</li>'; })) : '<p class="meta">No events.</p>');
  }

  function runs() {
    return load('/runs', function (r) {
      panels.runs = r;
      var h = '<div class="insp-split"><div class="insp-scroll"><ul class="insp-list">' + r.runs.map(function (x) {
        return '<li><button type="button" class="insp-row" data-run="' + x.id + '" aria-current="' + (run === x.id) + '"><span class="insp-name">Run ' + x.id + ' · ' + esc(x.role) + '</span>' +
          '<span class="meta">' + esc(x.client || '') + ' ' + esc(x.prompt_version || '') + ' · ' + when(x.started_at) + ' · ' + esc(x.outcome || 'running') + '</span></button></li>';
      }).join('') + '</ul></div><div id="insp-run">' + (run ? '' : '<p class="lempty">Pick a run to see what it handed memory.</p>') + '</div></div>';
      setBody(copyBtn('runs') + (r.runs.length ? h : '<p class="lempty">No extractor or recall runs yet.</p>'));
      if (run) runDetail(run);
    });
  }

  function runDetail(id) {
    run = id;
    inspect('/runs/' + id).then(function (d) {
      if (run !== id) return;
      panels.run = d;
      var el = $('insp-run'); if (!el) return;
      var s = d.submitted;
      el.innerHTML = '<div class="insp-card"><h2>Run ' + id + '</h2>' + copyBtn('run') +
        '<p class="meta">' + d.signals + ' signals · submitted ' + s.facts.length + ' facts, ' + s.terms.length + ' terms, ' + s.decisions.length + ' decisions, ' + s.meetings.length + ' meeting summaries</p>' +
        '<h3>What the core wrote</h3><ul class="insp-mini">' + Object.keys(d.accepted).sort().map(function (k) { return '<li>' + esc(k) + ': ' + d.accepted[k] + '</li>'; }).join('') + '</ul>' +
        '<h3>Refused (' + d.refused.length + ')</h3>' + (d.refused.length ? '<ul class="insp-mini">' + d.refused.map(function (x) {
          return '<li><b>' + esc(x.reason) + '</b><div class="insp-raw">' + esc(JSON.stringify(x.item)) + '</div></li>';
        }).join('') + '</ul>' : '<p class="meta">Nothing.</p>') +
        '<h3>Cards raised</h3>' + (d.cards.length ? '<ul class="insp-mini">' + d.cards.map(function (c) { return '<li>#' + c.card_id + ' ' + esc(c.kind) + '</li>'; }).join('') + '</ul>' : '<p class="meta">None.</p>') +
        '<h3>Held back by today’s cap (' + d.held_by_cap.length + ')</h3>' + (d.held_by_cap.length ? '<ul class="insp-mini">' + d.held_by_cap.slice(0, 50).map(function (c) { return '<li>' + esc(c.kind + ' · ' + c.key) + '</li>'; }).join('') + '</ul>' : '<p class="meta">Nothing.</p>') + '</div>';
    }, function (err) { var el = $('insp-run'); if (el && run === id) el.innerHTML = fail(err); });
  }

  /* ---------- what you do ---------- */
  function focusOn(sel) { var el = root && root.querySelector(sel); if (el) { el.focus({ preventScroll: true }); if (el.select && el.tagName === 'INPUT') el.select(); } }
  function fact(id) { return panels.entity.facts.filter(function (f) { return f.id === id; })[0]; }
  /* A change of yours: say so, and show it. What you typed stays if it didn't save. */
  var saving = false;
  /* How the header's Undo list names it: Priya Shah, role: changed */
  function told(attr, did) { return panels.entity.entity.display_name + ', ' + label(attr).toLowerCase() + ': ' + did; }
  function save(p, said, undoLabel) {
    if (saving) return; saving = true;
    var who = picked;
    p(undoLabel).then(function () {
      saving = false; Say.tell(said + ' Undo takes it back.');
      if (!root || picked !== who) return;
      fixing = null; adding = false; list(); detail(function () { focusOn('#insp-h'); });
    }, function (err) { saving = false; Say.tell('That didn’t save: ' + err.message); });
  }

  function onClick(e) {
    var b = e.target.closest('button'); if (!b) return;
    var is = function (k) { return b.hasAttribute('data-' + k); };
    if (is('check')) { check = !check; paintList(panels.entities.entities); focusOn('[data-check]'); return; }
    if (is('open-fix')) { fixing = +b.dataset.openFix; adding = false; paintDetail(); focusOn($('insp-fixv') ? '#insp-fixv' : '[data-wrong]'); return; }
    if (is('nofix')) { var was = fixing; fixing = null; paintDetail(); focusOn('[data-open-fix="' + was + '"]'); return; }
    if (is('add')) { adding = true; fixing = null; paintDetail(); focusOn('#insp-add'); return; }
    if (is('noadd')) { adding = false; paintDetail(); focusOn('[data-add]'); return; }
    if (is('right')) return save(function (l) { return Store.factAction(+b.dataset.right, 'confirm', null, l); }, 'Good, I’ll go with that.', told(fact(+b.dataset.right).attr, 'right'));
    if (is('wrong')) {
      var f = fact(+b.dataset.wrong);
      /* every source that says the same, or the value would come straight back */
      var also = (f.sources || []).map(function (s) { return s.fact_id; }).filter(function (x) { return x && x !== f.id; });
      return save(function (l) { return Store.factAction(f.id, 'reject', also, l); }, 'Okay, I’ve dropped that.', told(f.attr, 'dropped'));
    }
    if (is('run')) { root.querySelectorAll('[data-run]').forEach(function (r) { r.setAttribute('aria-current', r === b); }); return runDetail(+b.dataset.run); }
    if (is('copy')) {
      var text = JSON.stringify(panels[b.dataset.copy], null, 2);
      (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(function () { b.textContent = 'Copied'; }, function () { b.textContent = 'Couldn’t copy'; });
      setTimeout(function () { b.textContent = 'Copy as JSON'; }, 1500);
    }
  }
  function onSubmit(e) {
    var f = e.target;
    if (f.matches('[data-whynot]')) {
      e.preventDefault();
      inspect('/why_not' + q({ a: f.a.value.trim(), b: f.b.value.trim() })).then(function (r) {
        panels.whynot = r; if (!$('insp-why')) return;
        $('insp-why').innerHTML = copyBtn('whynot') + '<p><b>' + esc(r.a.name) + '</b> and <b>' + esc(r.b.name) + '</b></p><ul class="insp-mini">' + r.reasons.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>';
      }, function (err) { if ($('insp-why')) $('insp-why').innerHTML = fail(err); });
    }
    if (f.matches('[data-fix], [data-addfact]')) {
      e.preventDefault();
      var attr = f.dataset.attr || f.elements.attr.value, v = f.elements.value.value.trim(), id = picked; if (!v) return;
      save(function (l) { return Store.factEdit(id, attr, v, l); }, 'Got it.', told(attr, 'changed'));
    }
  }
  function onInput(e) {
    if (e.target.id !== 'insp-q') return;
    query = e.target.value; clearTimeout(timer);
    if (isList()) timer = setTimeout(function () { if (root && isList()) list(); }, 150); else if (paintTexts) paintTexts();
  }
  function onChange(e) {
    if (e.target.id === 'insp-at') { at = e.target.value; body(); }
    if (e.target.id === 'insp-state') { state = e.target.value; list(); }
    if (e.target.id === 'insp-debug') {
      debug = e.target.checked;
      try { localStorage.setItem(DEBUG_KEY, debug ? '1' : '0'); } catch (x) { /* this visit only */ }
      if (!debug && (tab === 'runs' || tab === 'whynot')) { App.navigate('#/inspect'); return; }
      paint(); focusOn('#insp-debug');
    }
  }
  /* Escape: out of a form, or an emptied search */
  function onKey(e) {
    if (e.key !== 'Escape') return;
    if (e.target.id === 'insp-q' && query) { e.preventDefault(); e.target.value = query = ''; if (isList()) list(); else if (paintTexts) paintTexts(); }
    else if (e.target.closest('[data-fix], [data-addfact]')) { e.preventDefault(); root.querySelector('[data-nofix], [data-noadd]').click(); }
  }

  /* Fuzz learned something, or Undo took something back: refresh what's open, unless you're in the middle of typing */
  function soon() {
    clearTimeout(soon.t);
    soon.t = setTimeout(function () { if (!root || !isList() || fixing || adding || saving) return; list(); if (picked) { var y = document.activeElement && document.activeElement.closest('#insp-detail'); if (!y) detail(); } }, 600);
  }

  /* What the address asks for */
  function read(info) {
    var a = info && info.arg, all = TABS.concat(DEBUG_TABS);
    picked = /^\d+$/.test(a || '') ? +a : null; fixing = null; adding = false; after = null;
    if (picked) {   /* its own list once it's loaded (detail) */
      if (!isList()) { tab = 'people'; query = ''; check = false; }
      return;
    }
    var t = all.some(function (x) { return x[0] === a; }) ? a : 'people';
    if (!debug && DEBUG_TABS.some(function (x) { return x[0] === t; })) t = 'people';
    if (t !== tab) { query = ''; check = false; }
    tab = t;
  }
  /* From one part of the page to another (js/app.js): the page stays */
  V.arrive = function (info) {
    var was = tab, from = picked; read(info);
    var split = root && root.querySelector('.insp-side') && root.querySelector('.insp-split');
    if (split && isList() && tab === was) {   /* the same list: keep your search and your place in it */
      split.classList.toggle('has-pick', !!picked);
      root.querySelectorAll('[data-entity]').forEach(function (r) { if (+r.dataset.entity === picked) r.setAttribute('aria-current', 'true'); else r.removeAttribute('aria-current'); });
      if (picked) return void detail(toDetail);
      dseq++; $('insp-detail').innerHTML = '<p class="lempty">' + (tab === 'people' ? 'Pick someone to see what I know about them.' : 'Pick one to see what I know about it.') + '</p>';
      var row = root.querySelector('[data-entity="' + from + '"]'); if (row) row.focus();
      return;
    }
    if (picked) after = toDetail;
    paint();
    if (!picked) focusOn('#insp-tabs [aria-current]');
  };
  /* The name takes focus, and is on screen below the header */
  function toDetail() {
    focusOn('#insp-h');
    var top = $('insp-h').getBoundingClientRect().top;
    if (top < 80 || top > window.innerHeight - 80) window.scrollTo(0, Math.max(0, window.scrollY + top - 130));
  }

  V.mount = function (el, info) {
    root = document.createElement('section'); root.className = 'lineup inspector'; el.appendChild(root);
    if (!demo() && !(window.Live && Live.on())) {
      root.innerHTML = '<div class="tasks-head"><h1>Fuzz’s memory</h1></div><p class="lempty">This page shows what I remember for you. Open Fuzz from the link fuzz serve prints.</p>';
      return;
    }
    read(info);
    root.addEventListener('click', onClick);
    root.addEventListener('submit', onSubmit);
    root.addEventListener('input', onInput);
    root.addEventListener('change', onChange);
    root.addEventListener('keydown', onKey);
    TIP_ON.forEach(function (x) { root.addEventListener(x[0], x[1]); });
    document.addEventListener('keydown', onTipKey, true);
    window.addEventListener('scroll', placeTip, true);
    M.wireAsk(root);
    unsub = Live.on() ? Live.onEvent(soon) : null;
    paint();
  };
  V.unmount = function () {
    if (unsub) unsub(); unsub = null; clearTimeout(timer); clearTimeout(soon.t);
    hideTip(); document.removeEventListener('keydown', onTipKey, true); window.removeEventListener('scroll', placeTip, true);
    root = null; paintTexts = null; query = ''; check = false;
  };

  window.Memory = M;
  window.InspectView = V;
})();
