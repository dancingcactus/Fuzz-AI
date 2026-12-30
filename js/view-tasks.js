/* Lineup: one page, by who has the ball. To decide (the Triage count), Yours, In Focus time, With Fuzz (his lane, live),
   Waiting on others, Later, then Parked and Finished (both collapsed). Everything here reads and writes the shared Store. */
(function () {
  var V = {};
  var esc = UI.esc;
  var root, openId = null, dlg = null, unsub = null, timer = 0;
  var finQ = '', finHits = null, finAsk = 0, finTimer = 0;
  /* "Same as…" in the dialog: closed, loading, or the core's likely matches. Kept here, since Fuzz's work re-renders the dialog. */
  var same = { id: null, state: 'closed', choices: [] };

  var TABS = {
    current: { label: 'Current', cols: ['Status', 'Age', 'Now'], states: ['review', 'working', 'queued', 'sending', 'mine', 'session', 'deepwork', 'scheduled'], blurb: 'In motion: running with Fuzz, waiting for your OK, being sent, with you, open in Claude or Copilot, in Focus time, or coming back later. Fuzz works on a few at once.' },
    parked: { label: 'Parked', cols: ['Status', 'Parked', 'Note'], states: ['parked'], blurb: 'Out of triage with no date. Parked tasks never nag. A few a week come back, on days you have room, to ask if you still want them, and one wakes up if something new comes in about it.' },
    waiting: { label: 'Waiting on others', cols: ['Waiting on', 'Waiting', 'Next check'], states: ['waiting'], blurb: 'You’re blocked until someone gets back to you. Fuzz checks back on each one, and a reply brings it straight back to triage.' },
    done: { label: 'Done', cols: ['Result', 'Finished', 'Summary'], states: ['done'], blurb: 'Finished work. Open any task to see exactly what was done, sent and decided.' },
    letgo: { label: 'Let go', cols: ['Status', 'Let go', 'Note'], states: ['letgo'], blurb: 'Things you decided not to carry. Bring any of them back, no questions asked.' }
  };
  function cells(it, key) {
    if (key === 'current') {
      var m = UI.status(it.state);
      if (it.gathering) m = ['Gathering context', 'accent'];
      return { tone: m[1], c2: m[0], c3: it.age, c4: Store.nowText(it) || '—' };
    }
    if (key === 'parked') return { tone: it.woke ? 'accent' : 'muted', c2: it.woke ? 'Woke up' : 'Parked', c3: it.parkedAgo || it.age, c4: it.now || '—' };
    if (key === 'waiting') return { tone: 'warn', c2: it.waitingOn || 'Someone', c3: it.waitedFor || it.age, c4: it.nextCheck || '—' };
    if (key === 'done') return { tone: 'ok', c2: 'Done', c3: it.doneAgo || '—', c4: it.now || '—' };
    return { tone: 'muted', c2: 'Let go', c3: it.doneAgo || '—', c4: it.now || '—' };
  }

  /* Which of the old lists an item belongs to; the task dialog still words its details by list */
  function keyFor(it) {
    for (var k in TABS) if (TABS[k].states.indexOf(it.state) > -1) return k;
    return null;
  }

  /* ---------- One page, by who has the ball ---------- */
  var departed = {}, prevLane = null, openSecs = {};

  function rowHTML(it, status, tone, sub, cls) {
    return '<li><button type="button" class="lrow' + (cls ? ' ' + cls : '') + '" data-open="' + it.id + '">' +
      '<span class="lrow-main"><span class="rt">' + esc(it.title) + '</span><span class="rs">' + esc(it.source) + (it.updated ? ' · Updated' : '') + (Store.partOf(it) ? ' · ' + esc(Store.partOf(it)) : '') + (it.series ? ' · ' + esc(Store.seriesLine(it)) : '') + '</span></span>' +
      '<span class="lrow-side">' + (status ? UI.pill(status, tone) : '') + (sub ? '<span class="lrow-sub">' + esc(sub) + '</span>' : '') + '</span></button></li>';
  }
  /* What's in Triage, closed until you ask. Picking one opens it first in Triage. */
  function decideHTML(q) {
    var rows = q.map(function (it) {
      var kind = it.kind === 'entity' || it.kind === 'dup' ? 'Question' : it.state === 'review' ? 'Draft' : it.handedBack ? 'Came back' : 'Task';
      return '<li><button type="button" class="lrow" data-pick="' + it.id + '"><span class="lrow-main"><span class="rt">' + esc(it.title) + '</span><span class="rs">' + esc(it.source || '') + '</span></span>' +
        '<span class="lrow-side">' + UI.pill(kind, it.dueAt ? 'warn' : 'muted') + '</span></button></li>';
    });
    return '<details class="decide-more" id="decide-list"' + (openSecs['decide-list'] ? ' open' : '') + '><summary>See what’s in Triage</summary><ul class="lrows" aria-label="Cards in Triage">' + rows.join('') + '</ul></details>';
  }
  function sectionHTML(id, title, rows, empty, extra) {
    if (!rows.length && !empty) return '';
    return '<section class="lsec" aria-labelledby="sec-' + id + '"><h2 id="sec-' + id + '">' + title + '</h2>' + (extra || '') +
      (rows.length ? '<ul class="lrows">' + rows.join('') + '</ul>' : UI.empty(empty)) + '</section>';
  }

  /* A section that starts closed (Parked, Finished) and stays as you left it while the page updates */
  function foldHTML(id, title, rows, extra) {
    if (!rows.length && !extra) return '';
    return '<details class="lsec fold" id="' + id + '"' + (openSecs[id] ? ' open' : '') + '><summary><h2 id="sec-' + id + '">' + title + '</h2></summary>' +
      (rows.length ? '<ul class="lrows">' + rows.join('') + '</ul>' : '') + (extra || '') + '</details>';
  }

  /* Finished shows the last two weeks. Anything older is a search away, so the page stays quick as the years pile up. */
  function finRow(it) { return it.state === 'done' ? rowHTML(it, 'Done', 'ok', it.doneAgo) : rowHTML(it, it.theirs ? 'Someone else’s' : 'Let go', 'muted', it.doneAgo); }
  function olderHTML() {
    var n = Store.finishedOlder();
    if (!n && !finQ) return '';
    var h = '<div class="fin-older"><label for="fin-q">Search older finished work <span class="lcount">' + n + '</span></label>' +
      '<input id="fin-q" type="search" autocomplete="off" placeholder="Words from the title" value="' + esc(finQ) + '">';
    if (finHits) h += finHits.length ? '<ul class="lrows" aria-label="Older finished work">' + finHits.map(function (it) {
      return finRow(it).replace('data-open="' + it.id + '"', 'data-older="' + it.coreId + '"');
    }).join('') + '</ul>' : '<p class="lempty">Nothing older matches “' + esc(finQ) + '”.</p>';
    return h + '</div>';
  }
  function searchOlder(q) {
    finQ = q; clearTimeout(finTimer);
    var ask = ++finAsk;
    if (!q.trim()) { finHits = null; render(); return; }
    finTimer = setTimeout(function () {
      Live.searchFinished(q.trim()).then(function (hits) { if (ask === finAsk) { finHits = hits; render(); } },
        function (e) { console.error('[fuzz] search', e); });
    }, 250);
  }
  /* ---------- Deliverables: named outcomes served by many tasks ----------
     The active ones (this week's, two or three) in full; the rest collapsed. No progress bars. */
  function delivRow(d) {
    var n = (d.open || []).length;
    return '<li><button type="button" class="lrow dv-row" data-deliv="' + d.id + '"><span class="lrow-main"><span class="rt">' + esc(d.title) + '</span>' +
      '<span class="rs">Done when ' + esc(d.done_when) + (d.checked_by === 'you' ? ' · you check it' : '') + (d['for'] ? ' · for ' + esc(d['for']) : '') + '</span></span>' +
      '<span class="lrow-side">' + UI.pill(d.tier === 'active' ? 'This week' : 'Background', d.tier === 'active' ? 'accent' : 'muted') + '<span class="lrow-sub">' + (n ? n + ' open' : 'Nothing open') + '</span></span></button></li>';
  }
  function deliverablesHTML() {
    var ds = Store.deliverables(); if (!ds.length) return '';
    var act = ds.filter(function (d) { return d.tier === 'active'; }), bg = ds.filter(function (d) { return d.tier !== 'active'; });
    return sectionHTML('deliv', 'Deliverables', act.map(delivRow), 'None picked for this week. Monday’s review asks.') +
      foldHTML('deliv-bg', 'Other deliverables', bg.map(delivRow));
  }
  var dsheet = null;
  function sheetHTML(d) {
    var h = '<div class="dlg-top"><div class="dlg-titles"><div class="dlg-chips">' + UI.pill(d.tier === 'active' ? 'This week' : 'Background', d.tier === 'active' ? 'accent' : 'muted') +
      (d.state !== 'open' ? UI.pill(d.state === 'done' ? 'Done' : 'Let go', d.state === 'done' ? 'ok' : 'muted') : '') + '</div>' +
      '<h2 id="dv-title-h">' + esc(d.title) + '</h2>' + (d['for'] ? '<p class="meta">For ' + esc(d['for']) + '</p>' : '') + '</div>' +
      '<button type="button" class="iconbtn" data-close aria-label="Close"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>' +
      '<section class="donewhen"><h3>Done when</h3><p>' + esc(d.done_when) + '</p><p class="meta">' + (d.checked_by === 'you' ? 'You check this one; Fuzz won’t close it.' : 'Fuzz checks this with its tools and closes it when it’s true.') + '</p>' +
      (d.evidence ? '<p class="meta">' + esc(d.evidence) + '</p>' : '') + '</section>';
    var row = function (t) { return '<li><span class="ps-main"><button type="button" class="ps-open" data-dvopen="' + t.id + '">' + esc(t.title) + '</button>' + (t.summary ? '<span class="ps-dw">' + esc(t.summary) + '</span>' : '') + '</span></li>'; };
    if ((d.open || []).length) h += '<section><h3>Open</h3><ul class="ps-tasks">' + d.open.map(row).join('') + '</ul></section>';
    if ((d.done || []).length) h += '<section><h3>Done so far</h3><ul class="ps-tasks">' + d.done.map(row).join('') + '</ul></section>';
    if ((d.links || []).length) h += '<section><h3>Links its tasks cite most</h3><ul class="ps-tasks">' + d.links.map(function (l) { return '<li><a href="' + esc(l.link) + '" target="_blank" rel="noopener">' + esc(l.title || l.link) + '</a></li>'; }).join('') + '</ul></section>';
    if ((d.people || []).length) h += '<section><h3>People</h3><p>' + d.people.map(function (x) { return esc(x.name); }).join(' · ') + '</p></section>';
    if (d.state === 'open') h += '<div class="dlg-actions">' +
      '<button type="button" class="btn" data-dvact="tier">' + (d.tier === 'active' ? 'Not this week' : 'Make it this week’s') + '</button>' +
      '<button type="button" class="btn" data-dvact="done">It’s done</button><button type="button" class="btn" data-dvact="drop">Let it go</button></div>';
    return h;
  }
  /* The deliverable sheet, from a "For …" line or the Lineup's Deliverables section */
  V.openDeliverable = function (coreId, trigger) {
    var d = Store.deliverable(+coreId); if (!d) return;
    if (dsheet) dsheet.close();
    var g = document.createElement('dialog');
    g.className = 'dlg'; g.setAttribute('aria-labelledby', 'dv-title-h');
    g.innerHTML = '<div class="dlg-in">' + sheetHTML(d) + '</div>';
    document.body.appendChild(g); dsheet = g;
    g.addEventListener('close', function () { g.remove(); if (dsheet === g) dsheet = null; if (trigger && document.body.contains(trigger)) trigger.focus(); });
    g.addEventListener('click', function (e) {
      if (e.target === g || e.target.closest('[data-close]')) { g.close(); return; }
      var o = e.target.closest('[data-dvopen]'); if (o) { g.close(); var it = Store.item('t' + o.dataset.dvopen); if (it && keyFor(it)) open(it.id); else location.hash = '#/triage'; return; }
      var a = e.target.closest('[data-dvact]'); if (!a) return;
      var what = a.dataset.dvact, body = what === 'tier' ? { tier: d.tier === 'active' ? 'background' : 'active' } : {};
      Store.deliverableAction(d.id, what, body).then(function () { Say.tell(what === 'tier' ? (body.tier === 'active' ? 'It’s one of this week’s now.' : 'Back in the background.') : what === 'done' ? 'Done. Nice delivery.' : 'Let go. Its open tasks come up to keep or let go.'); }, function (err) { Say.tell('That didn’t work: ' + err.message, { stay: true }); });
      g.close();
    });
    g.showModal();
  };

  function yoursRows() {
    var mine = Store.inState('review').filter(function (it) { return !Store.inQueue(it.id); });
    var r = mine.map(function (it) { return rowHTML(it, UI.status('review')[0], 'warn', 'You set it aside'); });
    Store.inState('mine').forEach(function (it) { r.push(rowHTML(it, UI.status('mine')[0], 'accent', it.now)); });
    Store.inState('session').forEach(function (it) { r.push(rowHTML(it, 'In ' + Store.workIn, 'muted', it.now || 'Fuzz keeps the sources open')); });
    return r;
  }

  /* In Focus time: tasks you started and haven't wrapped up, in the order the Guide offers them. There is no queue to add to. */
  function deepHTML() {
    var pool = Store.inState('deepwork');
    if (!pool.length) return '';
    var mins = pool.reduce(function (a, it) { return a + DeepWork.est(it); }, 0);
    var rows = pool.map(function (it) { return rowHTML(it, it.leftOff ? 'Started' : 'Ready', it.leftOff ? 'accent' : 'muted', it.leftOff ? 'Left off: ' + it.leftOff : '≈ ' + DeepWork.dur(DeepWork.est(it))); });
    var head = '<div class="deep-head"><p class="meta">Started, and not wrapped up yet. Each is booked, postponed or finished when you wrap up.' + (mins ? ' About ' + DeepWork.dur(mins) + ' in all.' : '') + '</p>' +
      '<a class="btn primary deep-go" href="#/deepwork">Work on something</a></div>';   /* the Guide, with the top of what's ready picked */
    return sectionHTML('deep', 'In Focus time', rows, '', head);
  }

  /* Fuzz's lane: what he is doing right now, step by step */
  function laneHTML() {
    var run = Store.inState('working'), next = Store.inState('queued'), sending = Store.inState('sending'), now = Date.now();
    var ids = run.concat(next, sending).map(function (it) { return it.id; });
    /* Work that left the lane since the last look says where it went, for a few seconds */
    if (prevLane) prevLane.forEach(function (id) {
      if (ids.indexOf(id) > -1 || departed[id]) return;
      var it = Store.item(id); if (!it) return;
      var sent = it.log[0] && it.log[0].kind === 'sent';
      var note = sent ? (it.state === 'waiting' ? 'Nudge sent. Fuzz watches for the reply.' : 'Sent.') : it.state === 'review' ? 'Draft ready. It’s waiting in Triage.' : it.handedBack ? 'Came back to you in Triage with a question.' : it.state === 'triage' ? 'Back in Triage.' : null;
      if (!note) return;
      departed[id] = { title: it.title, note: note, until: now + 8000 };
      Say.announce('“' + it.title + '”: ' + note);
    });
    prevLane = ids;
    var out = Object.keys(departed).filter(function (id) { if (departed[id].until < now) { delete departed[id]; return false; } return true; });

    var busy = run.length, slots = Store.slots(), pips = '';
    for (var i = 0; i < slots; i++) pips += '<i class="' + (i < busy ? 'on' : '') + '"></i>';
    var h = '<section class="lane" aria-labelledby="sec-fuzz"><div class="lane-head">' + Fuzz.mini(busy ? 'think' : 'good', { cls: 'lane-av' + (busy ? ' working' : '') }) +
      '<div class="lane-titles"><h2 id="sec-fuzz">With Fuzz</h2>' +
      '<p class="lane-slots"><span class="pips" aria-hidden="true">' + pips + '</span>' + busy + ' of ' + slots + ' slots busy' + (next.length ? ', ' + next.length + ' next up' : '') + '</p></div></div>';
    if (!ids.length && !out.length) return h + '<p class="lempty lane-idle">Nothing on my desk. Assign me something from Triage.</p></section>';
    h += '<ul class="lrows lane-rows">';
    run.forEach(function (it) {
      var p = Store.progress(it), dots = '';
      for (var j = 0; j < p.total; j++) dots += '<i class="' + (j < p.done ? 'on' : '') + '"></i>';
      h += '<li><button type="button" class="lrow lane-row" data-open="' + it.id + '"><span class="lrow-main"><span class="rt">' + esc(it.title) + '</span>' +
        '<span class="lane-step">' + UI.text(Store.nowText(it), { links: false }) + '</span></span>' +
        '<span class="lrow-side"><span class="steps" role="img" aria-label="Step ' + Math.min(p.done + 1, p.total) + ' of ' + p.total + '">' + dots + '</span>' + (it.dueAt ? UI.pill('Rush', 'accent') : '') + '</span></button></li>';
    });
    next.forEach(function (it) { h += rowHTML(it, 'Next up', 'muted', 'Starts when a slot opens', 'lane-row'); });
    sending.forEach(function (it) { h += rowHTML(it, 'Sending', 'accent', Store.nowText(it), 'lane-row'); });
    out.forEach(function (id) { var d = departed[id]; h += '<li class="lane-out"><span class="lrow-main"><span class="rt">' + esc(d.title) + '</span><span class="rs">' + esc(d.note) + '</span></span><a href="#/triage">Go to Triage</a></li>'; });
    return h + '</ul></section>';
  }

  V.mount = function (container) {
    root = container; prevLane = null; departed = {};
    root.innerHTML = '<section class="lineup" aria-labelledby="tasks-h"><div class="tasks-head"><h1 id="tasks-h">Lineup</h1></div><div class="board" id="board"></div></section>';
    root.querySelector('#board').addEventListener('click', function (e) {
      var o = e.target.closest('[data-older]');
      if (o) { Live.loadFinished(o.dataset.older).then(function (it) { open(it.id, o); }, function () { Say.tell('That task wouldn’t open. Try again.'); }); return; }
      var p = e.target.closest('[data-pick]');
      if (p) { Store.pick(p.dataset.pick); location.hash = '#/triage'; return; }
      var dl = e.target.closest('[data-deliv]'); if (dl) { V.openDeliverable(dl.dataset.deliv, dl); return; }
      var b = e.target.closest('[data-open]'); if (!b) return;
      open(b.dataset.open, b);
    });
    root.querySelector('#board').addEventListener('input', function (e) { if (e.target.id === 'fin-q') searchOlder(e.target.value); });
    root.querySelector('#board').addEventListener('toggle', function (e) { if (e.target.tagName === 'DETAILS') openSecs[e.target.id] = e.target.open; }, true);
    unsub = Store.on(function (e) { if (e.type !== 'change') { render(); if (openId) renderDialog(); } });
    timer = setInterval(function () { if (Object.keys(departed).length) render(); }, 2000);
    render();
  };
  V.unmount = function () {
    if (unsub) unsub(); unsub = null; clearInterval(timer);
    if (dlg) { var d = dlg; dlg = null; openId = null; d.close(); }
    root = null;
  };

  function render() {
    if (!root) return;
    var board = root.querySelector('#board');
    /* Live updates keep your place: focus returns to the same row */
    var ae = document.activeElement, keep = ae && board.contains(ae) ? (ae.dataset.open || ae.id || null) : null;
    var queue = Store.queue(), q = queue.length;
    /* One neutral row that names what's first, so Triage reads as a next step, not a pile (the ADHD pass, #5) */
    var h = q ? '<a class="decide" href="#/triage"><span class="decide-t"><strong>Triage</strong>' + esc(queue[0].title) + ' is first.' + (q > 1 ? ' A few more are waiting behind it.' : '') + '</span><span class="decide-go" aria-hidden="true">→</span></a>' + decideHTML(queue)
      : '<p class="decide decide--clear">Nothing to decide. Triage is clear.</p>';
    h += sectionHTML('yours', 'Yours', yoursRows(), 'Nothing is waiting on you right now.');
    h += deepHTML();
    h += deliverablesHTML();
    h += laneHTML();
    h += sectionHTML('others', 'Waiting on others', Store.inState('waiting').map(function (it) { return rowHTML(it, it.waitingOn || 'Someone', 'warn', !it.nextCheck ? '' : /^Fuzz /.test(it.nextCheck) ? it.nextCheck : 'Checks back ' + it.nextCheck.charAt(0).toLowerCase() + it.nextCheck.slice(1)); }));
    var later = Store.inState('scheduled').map(function (it) { return rowHTML(it, '', 'muted', it.scheduledFor ? 'Back ' + it.scheduledFor : it.now); });
    var parked = Store.inState('parked').sort(function (a, b) { return (b.woke ? 1 : 0) - (a.woke ? 1 : 0); });
    /* A parked task that woke up (something new came in) stays in view; the rest wait in Parked, closed */
    later = parked.filter(function (it) { return it.woke; }).map(function (it) { return rowHTML(it, 'Woke up', 'accent', it.now, 'woke'); }).concat(later);
    h += sectionHTML('later', 'Later', later);
    h += foldHTML('parked', 'Parked', parked.filter(function (it) { return !it.woke; }).map(function (it) { return rowHTML(it, 'Parked', 'muted', 'No date'); }));
    var fin = Store.inState('done', 'letgo').sort(function (a, b) { return (b.changedAt || 0) - (a.changedAt || 0); }).map(finRow);
    h += foldHTML('fin', Store.finishedOlder() ? 'Finished · last 2 weeks' : 'Finished', fin, olderHTML());
    board.innerHTML = h;
    if (keep) {
      var el = board.querySelector('[data-open="' + keep + '"]') || document.getElementById(keep); if (el) el.focus({ preventScroll: true });
      if (el && el.id === 'fin-q') el.setSelectionRange(el.value.length, el.value.length);
    }
  }

  function actionsFor(it) {
    var A = [];
    function act(label, kind, fn, msg) { A.push({ label: label, kind: kind, fn: fn, msg: msg }); }
    var id = it.id, r = Store.recipient(it), w = Store.wording(r);
    if (it.state === 'review') {
      if (r) {
        act(w.btn, 'primary', function (text) { Store.approve(id, text); }, 'Approved. ' + w.will + '.');
        act('Mark done', 'menu', function () { Store.done(id); }, r.verb ? 'Marked done. Fuzz won’t touch the page.' : 'Marked done. Fuzz won’t send the draft.');
      } else act('Looks good', 'primary', function (text) { Store.accept(id, text); }, 'Approved and filed in Done.');
      if (!Store.inQueue(id)) act('Put it in triage', 'secondary', function () { Store.queueUp(Store.item(id), 'front'); }, 'It’s first in triage.');
    } else if (it.state === 'working' || it.state === 'queued') {
      act('Pull back into triage', 'secondary', function () { Store.bringBack(id, 'front'); }, 'Pulled back into triage.');
    } else if (it.state === 'mine') {
      act('Mark done', 'primary', function () { Store.markDone(id); }, 'Marked done.');
      act('Hand to Fuzz', 'secondary', function () { Store.handToFuzz(id); }, 'Handed to Fuzz.');
    } else if (it.state === 'session') {
      act('Mark done', 'primary', function () { Store.markDone(id); }, 'Marked done.');
      if (Live.on()) act('Open in ' + Store.workIn + ' again', 'secondary', function () { Live.openSession(id); }, 'Opening it in ' + Store.workIn + '.');
      act('Pull back into triage', 'secondary', function () { Store.bringBack(id, 'front'); }, 'Pulled back into triage.');
    } else if (it.state === 'deepwork') {
      if (!DeepWork.active()) A.push({ label: 'Work on this', kind: 'primary', nav: true, fn: function () { DeepWork.start(id); } });   /* the Guide with it picked; nothing to undo. Not mid-session: a session isn't changed from here */
      act('Mark done', 'secondary', function () { Store.markDone(id); }, 'Marked done.');
      act('Pull back into triage', 'secondary', function () { Store.bringBack(id, 'front'); }, 'Pulled back into triage.');
    } else if (it.state === 'scheduled') {
      act('Bring back now', 'primary', function () { Store.bringBack(id, 'front'); }, 'Moved back into triage.');
      act('Hand to Fuzz', 'secondary', function () { Store.handToFuzz(id); }, 'Handed to Fuzz.');
    } else if (it.state === 'parked') {
      act('To triage', 'primary', function () { Store.bringBack(id, 'back'); }, 'Back in triage, at the end of the queue.');
      act('Hand to Fuzz', 'secondary', function () { Store.handToFuzz(id); }, 'Handed to Fuzz.');
      act('Let go', 'secondary', function () { Store.letGo(id); }, 'Let go. You can bring it back from Let go.');
    } else if (it.state === 'waiting') {
      if (it.nudge) act('Approve and send nudge', 'primary', function (text) { Store.nudgeSent(id, text); }, 'Approved. Fuzz is sending the nudge to ' + (it.waitingOn || 'them') + '.');
      else act('Draft a nudge', 'secondary', function () { it.nudge = true; it.draft = it.draft || 'Hi ' + (it.waitingOn || 'there') + ', a quick nudge on “' + it.title + '”. Let me know if you need anything from me. Thanks!'; it.nextCheck = 'Nudge drafted, needs your OK'; Store.log(it, 'action', 'Drafted a nudge for your review.'); }, 'Drafted a nudge for your review.');
      act('Replied', 'secondary', function () { Store.replied(id); }, 'Back in triage with the reply attached.');
    } else if (it.state === 'done') {
      act('Reopen', 'primary', function () { Store.reopen(id); }, 'Reopened. It’s first in triage.');
    } else if (it.state === 'letgo') {
      act('Bring back', 'primary', function () { Store.reopen(id); }, 'Brought back. It’s first in triage.');
    }
    return A;
  }

  /* How each action is named in the Undo list; % is the task title */
  var DID = { 'Approve and send': 'Approved % to send', 'Approve and create': 'Approved the page for %', 'Approve and save': 'Approved the page change for %', 'Approve and post': 'Approved the comment for %', 'Approve and send nudge': 'Approved the nudge for %', 'Looks good': 'Approved %', 'Put it in triage': 'Moved % to triage', 'Pull back into triage': 'Pulled % back into triage', 'Mark done': 'Marked % done',
    'Bring back now': 'Brought % back to triage', 'Hand to Fuzz': 'Handed % to Fuzz', 'To triage': 'Moved % to triage', 'Let go': 'Let go of %',
    'Draft a nudge': 'Drafted a nudge for %', 'Replied': 'Marked % replied', 'Reopen': 'Reopened %', 'Bring back': 'Brought back %' };
  function didLabel(a, it) { return (DID[a.label] || a.label + ': %').replace('%', '“' + it.title + '”') + '.'; }
  var HEAD = { current: 'What’s happening now', parked: 'What Fuzz noticed', waiting: 'What Fuzz is doing', done: 'How it ended', letgo: 'What Fuzz noticed' };
  /* For a draft waiting for your OK, the draft and the decision come first: who it goes to, the text you
     can change, then the buttons. The background follows. */
  var CHANGE_NOTE = 'Nothing goes out yet. Fuzz makes your change and brings it back for your OK.';
  function draftHTML(it, acts) {
    var r = it.state === 'waiting' ? { to: it.waitingOn || 'them', via: it.source } : Store.recipient(it), w = Store.wording(r);
    var h = '<section class="draftbox draft"><h3>' + (it.state === 'review' ? 'Draft, ready for your OK' : 'Nudge, ready for your OK') + '</h3>' +
      '<div class="draft-to">' + (r ? '<span>' + esc(w.toLabel) + '</span> <strong>' + esc(r.to) + '</strong><span class="via">' + esc(r.via) + '</span>' : '<strong>Just for you</strong><span class="via">Nothing is sent anywhere</span>') + '</div>' +
      (r && r.change ? '<p class="draft-change"><b>What changes:</b> ' + esc(r.change) + '</p>' : '') +
      '<label class="sr" for="dlg-draft">' + (r ? esc(w.field) : 'Fuzz’s write-up') + '</label><textarea id="dlg-draft" rows="' + (r && r.verb && r.verb !== 'comment' ? 10 : 5) + '">' + esc(it.draft) + '</textarea></section>';
    /* Tell Fuzz on a draft (rule 13), right above the buttons: with a change in it, the first button sends the draft back */
    var asked = it.state === 'review' ? it.changeAsked || '' : '';
    if (it.state === 'review') h += '<button type="button" class="linkbtn inline addnote" data-revise aria-expanded="' + !!asked + '" aria-controls="dlg-revise"' + (asked ? ' hidden' : '') + '>Tell Fuzz what to change</button><div class="revise instr" id="dlg-revise"' + (asked ? '' : ' hidden') + '><div class="instr-top"><label for="dlg-revise-text">Tell Fuzz what to change</label></div>' +
      Composer.box({ id: 'dlg-revise-text', rows: 2, value: asked, placeholder: 'For example: shorter, and mention the two maybes', tools: Composer.bar({ mic: { for: 'dlg-revise-text', label: 'Dictate what to change' } }) }) +
      '</div>';
    h += actionsRow(acts, asked);
    if (r || it.state === 'review') h += '<p class="sendnote" data-note="' + esc(r ? w.note : '') + '">' + (asked ? CHANGE_NOTE : r ? esc(w.note) : '') + '</p>';
    return h;
  }
  function actionsRow(acts, asked) {
    /* A 'menu' action sits in a dropdown beside the primary one: on a draft, Mark done is for when you send it yourself */
    var menu = acts.map(function (a, i) { return a.kind === 'menu' ? '<button type="button" role="menuitem" data-do="' + i + '"><b>' + esc(a.label) + '</b><span>You send it yourself. Fuzz won’t send this draft.</span></button>' : ''; }).join('');
    return '<div class="dlg-actions">' + acts.map(function (a, i) {
      if (a.kind === 'menu') return '';
      var b = '<button type="button" class="btn ' + (a.kind === 'primary' ? 'primary' : '') + (a.kind === 'primary' && menu ? ' done-btn' : '') + '" data-do="' + i + '"' + (a.kind === 'primary' ? ' data-label="' + esc(a.label) + '"' : '') + '>' + (a.kind === 'primary' && asked ? 'Send back to Fuzz' : esc(a.label)) + '</button>';
      if (a.kind !== 'primary' || !menu) return b;
      return '<div class="split">' + b + '<button type="button" class="btn primary more-btn" data-dmore aria-haspopup="menu" aria-expanded="false" aria-label="Finish it another way" title="Finish it another way"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>' +
        '<div class="menu" role="menu" id="dlg-menu" hidden aria-label="Finish it another way">' + menu + '</div></div>';
    }).join('') + '</div>';
  }
  function detailHTML(it) {
    var tab = keyFor(it) || 'current', c = cells(it, tab), acts = actionsFor(it);
    var draft = (it.state === 'review' || (it.state === 'waiting' && it.nudge)) && it.draft;
    var h = '<div class="dlg-top"><div class="dlg-titles"><div class="dlg-chips">' + UI.pill(c.c2, c.tone) + '<span class="meta">' + esc(it.source) + ' · ' + esc(TABS[tab].cols[1]) + ': ' + esc(c.c3) + '</span></div>' +
      '<h2 id="dlg-title">' + esc(it.title) + '</h2>' + (Store.partOf(it) ? '<button type="button" class="partof" data-group="' + it.group + '"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="5" rx="1.5"/><rect x="3" y="13" width="18" height="5" rx="1.5"/></svg>' + esc(Store.partOf(it, true)) + '</button>' : '') + (it.deliverable ? '<button type="button" class="partof forline" data-forline="' + it.deliverable.id + '">For ' + esc(it.deliverable.title) + '</button>' : '') +
        (it.series ? '<button type="button" class="partof serline" data-serline="' + it.series.id + '">' + SeriesView.ICON.replace(/width="20" height="20"/, 'width="14" height="14"') + esc(Store.seriesLine(it)) + '</button>' : '') + '</div><button type="button" class="iconbtn" data-close aria-label="Close"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>' +
      (draft ? draftHTML(it, acts) : '') +
      '<p class="dlg-what">' + esc(it.incoming) + '</p>';
    if (it.doneWhen) h += '<section class="donewhen"><h3>Done when</h3><p>' + esc(it.doneWhen.charAt(0).toUpperCase() + it.doneWhen.slice(1)) + '</p></section>';
    if (it.aiNote) h += '<section class="ainote"><h3>' + (it.state === 'review' ? 'What Fuzz did' : HEAD[tab]) + '</h3><p>' + UI.text(Store.nowText(it) && tab === 'current' && it.state === 'working' ? Store.nowText(it).replace(/[.!]+$/, '') + '. ' + it.aiNote : it.aiNote) + '</p></section>';
    if (it.code && it.code.length) h += '<section><h3>Code</h3>' + CodeView.section(it.code, 'dlg:' + it.id) + '</section>';
    if (it.log.length) h += '<section><h3>Done so far</h3>' + UI.logHTML(it.log) + '</section>';
    if (it.people && it.people.length) h += '<section><h3>People</h3>' + UI.peopleHTML(it.people) + '</section>';
    if (it.sources.length) h += '<section><h3>Sources</h3>' + UI.sourcesHTML(it.sources) + '</section>';
    h += seriesHTML(it, tab);
    h += sameAsHTML(it, tab);
    if (!draft) h += actionsRow(acts, '');
    return h + UI.idTag(it);
  }
  /* Its series: "Part of …" (take it out), the others it also touches (make one its series: the correction for a
     near tie), or put it in one. Live only, like Same as… */
  var serPick = { id: null, state: 'closed', choices: [] };
  function seriesHTML(it, tab) {
    if (!Live.on() || !it.coreId || ['current', 'parked', 'waiting'].indexOf(tab) < 0) return '';
    var h = '<section class="sameas serpart">', touches = it.alsoTouches || [];
    if (it.series) h += '<p class="meta">Part of <button type="button" class="linkbtn" data-serline="' + it.series.id + '">' + esc(it.series.name) + '</button> · <button type="button" class="linkbtn" data-serout>Take it out</button></p>';
    if (touches.length) h += '<p class="meta">Also touches ' + touches.map(function (s) {
      return esc(s.name) + ' (<button type="button" class="linkbtn" data-serset="' + s.id + '">make it the main one</button>)';
    }).join(', ') + '</p>';
    var s = serPick.id === it.id ? serPick : { state: 'closed', choices: [] };
    if (s.state === 'closed') return h + (it.series ? '' : '<button type="button" class="btn small" data-serpick>Part of a series…</button>') + '</section>';
    if (s.state === 'loading') return h + '<p class="meta">Fuzz is looking for the likely ones…</p></section>';
    if (!s.choices.length) return h + '<p class="meta">There aren’t any series yet. Start one from New task’s +.</p><button type="button" class="btn small" data-serpick-close>Never mind</button></section>';
    return h + '<ul class="ps-tasks">' + s.choices.slice(0, 6).map(function (c) {
      return '<li><span class="ps-main"><span class="ps-name">' + esc(c.name) + '</span></span><span class="ps-side"><button type="button" class="btn small" data-serset="' + c.series_id + '">This one</button></span></li>';
    }).join('') + '</ul><button type="button" class="btn small" data-serpick-close>Never mind</button></section>';
  }
  /* The same task twice (one you captured, one from Slack): say so, and this one merges into the one you pick */
  function sameAsHTML(it, tab) {
    if (!Live.on() || !it.coreId || ['current', 'parked', 'waiting'].indexOf(tab) < 0) return '';
    var s = same.id === it.id ? same : { state: 'closed', choices: [] };
    var h = '<section class="sameas">';
    if (s.state === 'closed') return h + '<button type="button" class="btn small" data-sameas aria-expanded="false" aria-controls="dlg-sameas">Same as another task…</button></section>';
    h += '<h3 id="dlg-sameas-h">Same as…</h3><div id="dlg-sameas">';
    if (s.state === 'loading') h += '<p class="meta">Fuzz is looking for the likely ones…</p>';
    else if (s.state === 'error') h += '<p class="meta">' + esc(s.error) + '</p>';
    else if (!s.choices.length) h += '<p class="meta">Fuzz didn’t find an open task like this one.</p>';
    else h += '<ul class="ps-tasks" aria-labelledby="dlg-sameas-h">' + s.choices.map(function (c) {
      return '<li><span class="ps-main"><span class="ps-name">' + esc(c.title) + '</span><span class="ps-dw">' + esc(c.why) + '</span></span>' +
        '<span class="ps-side"><button type="button" class="btn small" data-sameas-pick="' + c.task_id + '" aria-label="Merge into “' + esc(c.title) + '”">This one</button></span></li>';
    }).join('') + '</ul>';
    return h + '</div><button type="button" class="btn small" data-sameas-close>Never mind</button></section>';
  }
  function loadSameAs(it) {
    same = { id: it.id, state: 'loading', choices: [] }; renderDialog();
    Live.sameAsChoices(it.coreId).then(function (cs) {
      if (same.id === it.id) { same.state = 'open'; same.choices = cs; renderDialog(); }
    }, function (e) {
      if (same.id === it.id) { same.state = 'error'; same.error = 'That didn’t work: ' + e.message; renderDialog(); }
    });
  }
  /* Each change undoes on its own, or says why it can't (the core's model) */
  function undoer(ch) { return function () { var why = ch.undo(); if (!why && root) render(); return why; }; }
  function open(id, trigger) {
    var it = Store.item(id); if (!it) return;
    openId = id; same = { id: null, state: 'closed', choices: [] };
    var d = document.createElement('dialog');
    d.className = 'dlg'; d.setAttribute('aria-labelledby', 'dlg-title');
    d.innerHTML = '<div class="dlg-in" id="dlg-in"></div>';
    document.body.appendChild(d); dlg = d;
    UI.wireSources(d, function () { return Store.item(openId); });
    d.addEventListener('close', function () { d.remove(); if (dlg === d) { dlg = null; openId = null; } if (trigger && document.body.contains(trigger)) trigger.focus(); });
    d.addEventListener('click', function (e) {
      if (e.target === d || e.target.closest('[data-close]')) { d.close(); return; }
      var gp = e.target.closest('[data-group]');
      if (gp) { openGroup(gp.dataset.group, gp); return; }
      var fl = e.target.closest('[data-forline]');
      if (fl) { V.openDeliverable(fl.dataset.forline, fl); return; }
      var sl = e.target.closest('[data-serline]');
      if (sl) { d.close(); SeriesView.open(+sl.dataset.serline); return; }
      var sme = Store.item(openId);
      if (e.target.closest('[data-serpick]')) {
        serPick = { id: sme.id, state: 'loading', choices: [] }; renderDialog();
        Store.seriesChoices(sme.coreId).then(function (cs) { if (serPick.id === sme.id) { serPick.state = 'open'; serPick.choices = cs; renderDialog(); } },
          function () { serPick = { id: null, state: 'closed', choices: [] }; renderDialog(); });
        return;
      }
      if (e.target.closest('[data-serpick-close]')) { serPick = { id: null, state: 'closed', choices: [] }; renderDialog(); return; }
      var sset = e.target.closest('[data-serset]');
      if (sset) {
        var sli = sset.closest('li'), sn = sli && sli.querySelector('.ps-name'), sname = sn ? sn.textContent : 'a series';
        serPick = { id: null, state: 'closed', choices: [] };
        Store.taskSeries(sme.id, +sset.dataset.serset, 'Put “' + sme.title + '” in ' + sname).then(function () { Say.tell('It’s part of that series now.'); });
        return;
      }
      if (e.target.closest('[data-serout]')) { Store.taskSeries(sme.id, null, 'Took “' + sme.title + '” out of ' + ((sme.series || {}).name || 'its series')).then(function () { Say.tell('Taken out. Fuzz won’t put it back there by itself.'); }); return; }
      var dm = d.querySelector('#dlg-menu'), mb = e.target.closest('[data-dmore]');
      if (mb) { dm.hidden = !dm.hidden; mb.setAttribute('aria-expanded', String(!dm.hidden)); if (!dm.hidden) dm.querySelector('button').focus(); return; }
      if (dm && !dm.hidden && !e.target.closest('#dlg-menu')) { dm.hidden = true; d.querySelector('[data-dmore]').setAttribute('aria-expanded', 'false'); }
      if (e.target.closest('[data-sameas]')) { loadSameAs(Store.item(openId)); return; }
      if (e.target.closest('[data-sameas-close]')) { same = { id: null, state: 'closed', choices: [] }; renderDialog(); return; }
      var sp = e.target.closest('[data-sameas-pick]');
      if (sp) {
        var me = Store.item(openId), other = +sp.dataset.sameasPick;
        var pick = same.choices.filter(function (c) { return c.task_id === other; })[0] || {};
        var sch = Store.track([me.id], function () { Store.sameAs(me.id, other, pick.title); });
        same = { id: null, state: 'closed', choices: [] };
        d.close();
        Say.tell('Merged into “' + (pick.title || 'that task') + '”.', { label: 'Merged “' + me.title + '” into another task.', undo: undoer(sch), blocked: sch.blocked });
        render();
        return;
      }
      var rv = e.target.closest('[data-revise]');
      if (rv) { var f = d.querySelector('#dlg-revise'); f.hidden = false; rv.hidden = true; d.querySelector('#dlg-revise-text').focus(); return; }
      var b = e.target.closest('[data-do]'); if (!b) return;
      var cur = Store.item(openId); var a = actionsFor(cur)[parseInt(b.dataset.do, 10)];
      if (!a) return;
      if (a.nav) { d.close(); a.fn(); return; }
      var ta = d.querySelector('#dlg-draft'), text = ta ? ta.value : null;
      var rt = d.querySelector('#dlg-revise-text'), change = rt ? rt.value.trim() : '';
      if (change && a.kind === 'primary') return sendBack(cur, change, text);   /* never send a draft while a change you asked for is unmade */
      var ch = Store.track([cur.id], function () { if (change && change !== cur.changeAsked) Store.tell(cur.id, change); a.fn(text); });
      d.close();
      Say.tell(a.msg, { label: didLabel(a, cur), undo: undoer(ch), blocked: ch.blocked });
      render();
    });
    function sendBack(cur, note, text) {
      var ch = Store.track([cur.id], function () { Store.revise(cur.id, note, text); });
      d.close();
      Say.tell('Sent back to Fuzz to change.', { label: 'Sent “' + cur.title + '” back to Fuzz.', undo: undoer(ch), blocked: ch.blocked });
      render(); Store.emit({ type: 'work' });
    }
    d.addEventListener('input', function (e) {
      if (e.target.id !== 'dlg-revise-text') return;
      var on = !!e.target.value.trim(), b = d.querySelector('[data-label]'), n = d.querySelector('.sendnote');
      if (b) b.textContent = on ? 'Send back to Fuzz' : b.dataset.label;
      if (n) n.textContent = on ? CHANGE_NOTE : n.dataset.note;
    });
    renderDialog();
    d.showModal();
  }
  /* From the group sheet, opening a task swaps the sheet for that task's detail */
  function openGroup(groupId, trigger) {
    GroupSheet.open(groupId, { trigger: trigger,
      onOpenTask: function (id) { if (dlg) dlg.close(); open(id); },
      canOpen: function (it) { return !!keyFor(it); },
      onChange: function () { render(); renderDialog(); }, onUndo: function () { render(); renderDialog(); } });
  }
  function renderDialog() {
    if (!dlg) return;
    var it = Store.item(openId), inner = dlg.querySelector('#dlg-in');
    if (!it || !keyFor(it)) { dlg.close(); return; }
    /* Fuzz's background work re-renders this often; don't wipe what you're typing */
    if (inner.contains(document.activeElement) && /^(TEXTAREA|INPUT)$/.test(document.activeElement.tagName)) return;
    /* what you typed and left there stays: your corrections to the draft, and what Fuzz should change */
    var kept = {}; ['dlg-draft', 'dlg-revise-text'].forEach(function (b) { var x = inner.querySelector('#' + b); if (x && inner.dataset.for === it.id && x.value !== x.defaultValue) kept[b] = x.value; });
    var st = inner.scrollTop; inner.innerHTML = detailHTML(it); inner.scrollTop = st; inner.dataset.for = it.id;
    Object.keys(kept).forEach(function (b) {
      var x = inner.querySelector('#' + b); if (!x) return;
      x.value = kept[b]; if (b === 'dlg-revise-text') { inner.querySelector('#dlg-revise').hidden = false; inner.querySelector('[data-revise]').hidden = true; }
      x.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  window.TasksView = V;
})();
