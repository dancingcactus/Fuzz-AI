/* Things for someone (docs/one-on-ones.md): Your 1:1s (#/people) and a person's page (#/people/<entity id>).

   The person's page is where things live: Things for Dana in three sections (To discuss, ranked; You owe Dana;
   Waiting on Dana), each line with its checkbox, then History, newest first. Ticking a thing covers it (a task:
   done); Undo, in the header, unticks it. Move a thing to discuss by dragging it, or with Alt+↑ / Alt+↓.
   Each line's ⋯ holds the rarer moves: Urgent, Edit, It's a task now, Let it go.

   Your 1:1s lists everyone you have things with, next 1:1 first and people with no 1:1 last, with the top few
   things to discuss each. Open goes to their page. */
(function () {
  var V = {};
  var esc = UI.esc;
  var root = null, unsub = null, pid = null, data = null, list = null, editing = null, drag = null;
  /* The meeting view (#/people/<id>?meeting=1): the same lines, large. What you tick stays on screen, struck through. */
  var meeting = false, ticked = [];
  function svg(d, w, s) { return '<svg width="' + (s || 16) + '" height="' + (s || 16) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' + (w || 2.4) + '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>'; }
  var BACK = svg('<path d="M15 18l-6-6 6-6"/>');
  var DOTS = svg('<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>', 2.4, 18);
  /* Urgent is an icon and the word, never colour alone */
  var URG = '<span class="pp-urg">' + svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v6l3 2"/>', 2.6, 12) + 'Urgent</span>';
  /* Two speech bubbles: someone you talk to */
  V.ICON = svg('<path d="M4 5h11v8H8l-4 3z"/><path d="M15 9h5v8l-3-2.5h-6V13"/>', 2.2, 20);

  function initials(n) { return (n || '?').split(/\s+/).map(function (w) { return w.charAt(0); }).join('').slice(0, 2).toUpperCase(); }
  function said(e) { Say.tell('That didn’t work: ' + (e && e.message || e), { stay: true }); }

  V.mount = function (container, info) {
    root = container;
    pid = info && info.arg && /^\d+$/.test(info.arg) ? +info.arg : null;
    data = null; list = null; editing = null;
    meeting = !!(pid && info.params && info.params.meeting === '1'); ticked = [];
    if (meeting) Say.tell('Tick a thing when you’ve covered it. I’ll check the rest afterwards.');
    root.innerHTML = '<section class="people-page"><p class="meta">Opening…</p></section>';
    load();
    root.addEventListener('click', onClick);
    root.addEventListener('submit', onSubmit);
    root.addEventListener('keydown', onKey);
    root.addEventListener('dragstart', onDragStart);
    root.addEventListener('dragover', onDragOver);
    root.addEventListener('drop', onDrop);
    root.addEventListener('dragend', function () { drag = null; root && root.querySelectorAll('.pp-over').forEach(function (x) { x.classList.remove('pp-over'); }); });
    unsub = Store.on(function () { load(); });
  };
  V.unmount = function () {
    if (unsub) unsub(); unsub = null;
    if (root) { root.removeEventListener('click', onClick); root.removeEventListener('submit', onSubmit); root.removeEventListener('keydown', onKey);
      root.removeEventListener('dragstart', onDragStart); root.removeEventListener('dragover', onDragOver); root.removeEventListener('drop', onDrop); }
    root = null; pid = null; data = null; list = null;
  };
  V.refresh = function () { load(); };

  function load() {
    var want = pid;
    if (want) Store.thingsPage(want).then(function (d) { if (!root || pid !== want) return; data = d; paint(); }, function (e) {
      if (!root || pid !== want) return;
      root.innerHTML = '<section class="people-page"><div class="sp-bar"><a class="btn small sp-back" href="#/people">' + BACK + 'Your 1:1s</a></div>' +
        '<p class="meta">That page wouldn’t open: ' + esc(e.message) + '</p></section>';
    });
    else Store.thingsList().then(function (d) { if (!root || pid) return; list = d; paintList(); }, said);
  }

  /* A background refresh never wipes what you're typing; after your own action (force) it repaints anyway */
  function busy() { return root && root.contains(document.activeElement) && /^(TEXTAREA|INPUT)$/.test(document.activeElement.tagName) && document.activeElement.value; }

  /* ---------- Your 1:1s ---------- */
  function paintList() {
    if (!root || !list || busy()) return;
    var ps = list.people || [];
    var h = '<section class="lineup people-page" aria-labelledby="pp-h"><div class="tasks-head"><h1 id="pp-h">Your 1:1s</h1>' +
      '<p class="meta">Everyone you have things with, next 1:1 first. Open one for their page.</p></div>';
    if (list.demo) h += '<p class="meta demo-note">Things for someone live in Fuzz’s store. Start Fuzz to see yours.</p>';
    else if (!ps.length) h += '<p class="meta">No one yet. Type “for Dana: …” in New, or use Save for… under Done on a card.</p>';
    h += '<div class="pp-week">' + ps.map(function (r) {
      var href = '#/people/' + r.person.id;
      return '<section class="pp-card"><h2><a href="' + href + '">' + esc(r.person.name) + '</a></h2>' +
        '<p class="meta">' + esc(r.one_on_one ? '1:1 ' + (r.one_on_one.every ? r.one_on_one.every.replace(/^every /i, 'every ') + ' · ' : '') + 'next ' + r.one_on_one.label : 'No 1:1 · next time you talk') + '</p>' +
        (r.top.length ? '<ol class="pp-top">' + r.top.map(function (x) { return '<li>' + (x.urgent ? URG : '') + esc(x.title) + '</li>'; }).join('') + '</ol>' : '') +
        '<div class="pp-cardfoot"><a class="btn small" href="' + href + '">Open</a><span class="meta">' + esc(r.counts) + '</span></div></section>';
    }).join('') + '</div></section>';
    root.innerHTML = h;
  }

  /* ---------- a person's page ---------- */
  function paint(force) {
    if (!root || !data || (!force && busy())) return;
    var p = data.person, first = p.first, o = data.one_on_one, y = window.scrollY;
    if (meeting) return paintMeeting(y);
    var meta = o ? '1:1 ' + (o.every ? o.every + ' · ' : '') + 'next: ' + o.label : 'No 1:1 on your calendar · next time you talk';
    var h = '<article class="people-page person-one" aria-labelledby="pp-name">' +
      '<div class="sp-bar"><a class="btn small sp-back" href="#/people">' + BACK + 'Your 1:1s</a></div>' +
      '<div class="pp-head"><div class="pp-av" aria-hidden="true">' + esc(initials(p.name)) + '</div><div><h1 id="pp-name">' + esc(p.name) + '</h1>' +
      '<p class="meta">' + esc(meta) + (o ? ' · <a href="#/people/' + p.id + '?meeting=1">Open for the meeting</a>' : '') + '</p></div></div>' +
      '<h2 class="pp-things">Things for ' + esc(first) + '</h2>' +
      '<form class="pp-add" id="pp-add"><label class="sr" for="pp-add-t">Add something for ' + esc(first) + '</label>' +
      '<input id="pp-add-t" autocomplete="off" placeholder="Add something for ' + esc(first) + '"><button class="btn small" type="submit">Add</button></form>' +
      section('To discuss', data.discuss, true) +
      section('You owe ' + first, data.owe, false) +
      section('Waiting on ' + first, data.waiting, false) +
      history() + '</article>';
    root.innerHTML = h;
    window.scrollTo(0, y);
  }

  function paintMeeting(y) {
    var p = data.person, first = p.first;
    function withTicked(kind, rows) {   /* what you ticked here stays where it was, done */
      var out = rows.slice();
      ticked.filter(function (t) { return t.kind === kind; }).forEach(function (t) { out.splice(Math.min(t.at, out.length), 0, Object.assign({}, t.x, { done: true })); });
      return out;
    }
    root.innerHTML = '<article class="people-page person-one meeting" aria-labelledby="pp-name">' +
      '<div class="sp-bar"><a class="btn small sp-back" href="#/people/' + p.id + '">' + BACK + first + '’s page</a></div>' +
      '<p class="meta">1:1 · ' + esc(p.name) + ' · now</p><h1 id="pp-name" class="sr">' + esc(p.name) + ': in the 1:1</h1>' +
      section('To discuss', withTicked('discuss', data.discuss), true, true) +
      section('You owe ' + first, withTicked('owe', data.owe), false, true) +
      section('Waiting on ' + first, withTicked('wait', data.waiting), false, true) + '</article>';
    window.scrollTo(0, y);
  }

  function section(title, rows, ranked, inMeeting) {
    var h = '<section class="pp-sec"><h3>' + esc(title) + '</h3>';
    if (!rows.length) return h + '<p class="meta">Nothing open.</p></section>';
    return h + '<ol class="pp-list' + (ranked ? ' ranked' : '') + '">' + rows.map(function (x, i) { return line(x, ranked, i, inMeeting); }).join('') + '</ol></section>';
  }

  function line(x, ranked, i, inMeeting) {
    if (inMeeting) {
      return '<li class="pp-item' + (x.done ? ' done' : '') + '" data-kind="' + x.kind + '" data-id="' + x.id + '">' +
        '<button type="button" class="pp-tick' + (x.done ? ' on' : '') + '" role="checkbox" aria-checked="' + !!x.done + '"' + (x.done ? ' disabled' : ' data-act="tick"') +
        ' aria-label="' + (x.kind !== 'discuss' ? 'Done: ' : 'Covered: ') + esc(x.title) + '"></button>' +
        (ranked ? '<span class="pp-num" aria-hidden="true">' + (i + 1) + '</span>' : '') +
        '<span class="pp-t">' + (x.urgent ? URG : '') + esc(x.title) + (x.sub ? '<small>' + esc(x.sub) + '</small>' : '') + '</span><span></span></li>';
    }
    var id = x.kind + '-' + x.id, task = x.kind !== 'discuss';
    var link = x.link ? (x.link.href ? '<a class="pp-go" href="' + esc(x.link.href) + '" target="_blank" rel="noopener">' + esc(x.link.title) + ' ↗</a>'
      : x.link.task_id ? '<a class="pp-go" href="#/tasks" title="In your Lineup">Task</a>' : '') : '';
    if (editing === id) {
      return '<li class="pp-item editing"><form class="pp-edit" data-edit="' + x.id + '">' +
        '<label class="sr" for="pp-et">Title</label><input id="pp-et" value="' + esc(x.title) + '">' +
        '<label class="sr" for="pp-en">Note</label><input id="pp-en" value="' + esc(x.note || '') + '" placeholder="A line you’d say out loud (optional)">' +
        '<div class="pp-edit-acts"><button class="btn small primary" type="submit">Save</button><button class="btn small" type="button" data-act="cancel">Cancel</button></div></form></li>';
    }
    return '<li class="pp-item" data-kind="' + x.kind + '" data-id="' + x.id + '"' + (ranked ? ' draggable="true" tabindex="0" aria-label="' + esc((i + 1) + '. ' + x.title) + '. Alt and arrow keys move it."' : '') + '>' +
      '<button type="button" class="pp-tick" role="checkbox" aria-checked="false" data-act="tick" aria-label="' + (task ? 'Done: ' : 'Covered: ') + esc(x.title) + '"></button>' +
      (ranked ? '<span class="pp-num" aria-hidden="true">' + (i + 1) + '</span>' : '') +
      '<span class="pp-t">' + (x.urgent ? URG : '') + esc(x.title) + (x.sub ? '<small>' + esc(x.sub) + '</small>' : '') +
      (x.note ? '<details class="pp-note"><summary>Note</summary>' + esc(x.note) + '</details>' : '') + '</span>' + link +
      (task ? '' : '<div class="pp-more"><button type="button" class="iconbtn" data-act="more" aria-haspopup="menu" aria-expanded="false" aria-label="More for ' + esc(x.title) + '">' + DOTS + '</button>' +
        '<div class="menu" role="menu" hidden>' +
        '<button type="button" role="menuitem" data-act="urgent">' + (x.urgent ? 'Not urgent' : 'Urgent') + '</button>' +
        '<button type="button" role="menuitem" data-act="edit">Edit</button>' +
        '<button type="button" role="menuitem" data-act="owe">You owe ' + esc(data.person.first) + '</button>' +
        '<button type="button" role="menuitem" data-act="wait">Waiting on ' + esc(data.person.first) + '</button>' +
        '<button type="button" role="menuitem" data-act="letgo">Let it go</button></div></div>') + '</li>';
  }

  function history() {
    var gs = data.history || [];
    if (!gs.length) return '';
    return '<section class="pp-hist"><h3>History</h3>' + gs.map(function (g, i) {
      return '<details' + (i === 0 ? ' open' : '') + '><summary>' + esc(g.label) + '</summary><ul>' + g.items.map(function (r) {
        var how = r.how === 'let_go' ? 'Let go' : r.how === 'tasked' ? (r.line || 'Became a task') : '✓';
        /* what Fuzz heard in the 1:1, and the moment in the recording */
        var heard = r.how === 'covered' && r.line && r.line !== 'You ticked it.' && r.line !== 'You let it go.' ? ': ' + r.line.replace(/^You ticked it\. I heard: /, '') : '';
        return '<li><span class="pp-how">' + esc(how) + '</span> ' + esc(r.title) + esc(heard) +
          (r.moment ? ' <a href="' + esc(r.moment) + '" target="_blank" rel="noopener">▶ In the recording</a>' : '') + (r.link && r.link.href ? ' <a href="' + esc(r.link.href) + '" target="_blank" rel="noopener">' + esc(r.link.title) + ' ↗</a>' : '') + '</li>';
      }).join('') + '</ul></details>';
    }).join('') + '</section>';
  }

  /* ---------- what you do ---------- */
  function act(itemId, what, body, label, line) {
    return Store.thingsAction(itemId, what, body, label).then(function (d) { if (d && d.person) { data = d; editing = null; paint(true); } if (line) Say.tell(line); return d; }, said);
  }
  function rowOf(el) { var li = el.closest('.pp-item'); return li && { li: li, kind: li.dataset.kind, id: +li.dataset.id, x: find(li.dataset.kind, +li.dataset.id) }; }
  function find(kind, id) {
    var rows = kind === 'discuss' ? data.discuss : kind === 'owe' ? data.owe : data.waiting;
    return (rows || []).filter(function (r) { return r.id === id; })[0];
  }
  function closeMenus(except) { root.querySelectorAll('.pp-more .menu').forEach(function (m) { if (m !== except) { m.hidden = true; var b = m.previousElementSibling; if (b) b.setAttribute('aria-expanded', 'false'); } }); }

  function onClick(e) {
    var t = e.target.closest('[data-act]');
    if (!t || !data) { if (root && !e.target.closest('.pp-more')) closeMenus(); return; }
    var a = t.dataset.act, r = rowOf(t), first = data.person.first;
    if (a === 'more') { var m = t.nextElementSibling; closeMenus(m); m.hidden = !m.hidden; t.setAttribute('aria-expanded', String(!m.hidden)); if (!m.hidden) m.querySelector('button').focus(); return; }
    if (a === 'cancel') { editing = null; paint(true); return; }
    if (!r || !r.x) return;
    closeMenus();
    if (a === 'tick') {
      t.setAttribute('aria-checked', 'true'); t.classList.add('on'); r.li.classList.add('done');
      if (meeting) {
        var rows = r.kind === 'discuss' ? data.discuss : r.kind === 'owe' ? data.owe : data.waiting;
        ticked.push({ kind: r.kind, at: rows.indexOf(r.x), x: r.x });
        var now = ticked.map(function (k) { return k.x.title; });
        Say.tell((r.kind === 'discuss' ? 'Covered: ' : 'Done: ') + now.join(', ') + '.');
      }
      if (r.kind === 'discuss') act(r.id, 'tick', {}, 'Covered: ' + r.x.title);
      else Store.thingsTaskDone(r.id, r.x.title).then(function () { load(); }, said);
    } else if (a === 'urgent') act(r.id, 'urgent', { on: !r.x.urgent }, (r.x.urgent ? 'Not urgent: ' : 'Urgent: ') + r.x.title);
    else if (a === 'edit') { editing = 'discuss-' + r.id; paint(true); var et = root.querySelector('#pp-et'); if (et) et.focus(); }
    else if (a === 'owe') act(r.id, 'task', { kind: 'owe' }, 'You owe ' + first + ': ' + r.x.title, 'It’s a task now: you owe ' + first + '. It’s in your queue.');
    else if (a === 'wait') act(r.id, 'task', { kind: 'wait' }, 'Waiting on ' + first + ': ' + r.x.title, 'You’re waiting on ' + first + '. I’ll check back.');
    else if (a === 'letgo') act(r.id, 'let_go', {}, 'Let go: ' + r.x.title);
  }

  function onSubmit(e) {
    e.preventDefault();
    var f = e.target;
    if (f.id === 'pp-add') {
      var inp = f.querySelector('input'), text = inp.value.trim(); if (!text) return;
      inp.value = '';
      Store.thingsAdd(data.person.id, { title: text }, 'Added for ' + data.person.first + ': ' + text).then(function (d) {
        data = d; paint(true); var i2 = root && root.querySelector('#pp-add-t'); if (i2) i2.focus();
      }, function (er) { inp.value = text; said(er); });
    } else if (f.dataset.edit) {
      act(+f.dataset.edit, 'edit', { title: f.querySelector('#pp-et').value, note: f.querySelector('#pp-en').value }, 'Edited a thing to discuss');
    }
  }

  /* Alt+↑ / Alt+↓ moves a thing to discuss; Esc closes a menu or the edit */
  function onKey(e) {
    if (e.key === 'Escape') { if (editing) { editing = null; paint(true); } closeMenus(); return; }
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    var li = e.target.closest && e.target.closest('.pp-list.ranked .pp-item'); if (!li) return;
    e.preventDefault();
    var ids = data.discuss.map(function (x) { return x.id; }), at = ids.indexOf(+li.dataset.id), to = at + (e.key === 'ArrowUp' ? -1 : 1);
    if (at < 0 || to < 0 || to >= ids.length) return;
    moveTo(+li.dataset.id, to, true);
  }
  function moveTo(id, to, keepFocus) {
    var x = find('discuss', id);
    act(id, 'move', { to: to }, 'Moved: ' + (x ? x.title : '')).then(function () {
      if (!keepFocus || !root) return;
      var li = root.querySelector('.pp-list.ranked .pp-item[data-id="' + id + '"]'); if (li) li.focus();
    });
  }
  function onDragStart(e) { var li = e.target.closest && e.target.closest('.pp-list.ranked .pp-item'); if (!li) return; drag = +li.dataset.id; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', String(drag)); } catch (er) { /* IE */ } }
  function onDragOver(e) {
    if (drag == null) return;
    var li = e.target.closest && e.target.closest('.pp-list.ranked .pp-item'); if (!li) return;
    e.preventDefault();
    root.querySelectorAll('.pp-over').forEach(function (x) { x.classList.remove('pp-over'); }); li.classList.add('pp-over');
  }
  function onDrop(e) {
    if (drag == null) return;
    var li = e.target.closest && e.target.closest('.pp-list.ranked .pp-item'); if (!li) return;
    e.preventDefault();
    var others = data.discuss.map(function (x) { return x.id; }).filter(function (i) { return i !== drag; });
    var to = others.indexOf(+li.dataset.id); if (to < 0) return;
    var from = data.discuss.map(function (x) { return x.id; }).indexOf(drag);
    if (from <= to) to += 1;   /* dropped on a line below: it goes after it */
    var id = drag; drag = null;
    moveTo(id, to);
  }

  /* Elsewhere (a task's "For Dana", Fuzz's line after a save): open a person's page */
  V.open = function (id) { if (id) App.navigate('#/people/' + id); };
  window.PeopleView = V;
})();
