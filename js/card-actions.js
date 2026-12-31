/* The card's answers and its buttons, each built once (docs/card-actions.md).
   A card describes WHAT it offers as plain data, and this file decides how that looks, so no card lays out its own.

     CardActions.answers([{ dv: 'yes', label: 'Yes', small: 'It joins the others', pick: true }, ...])
       The answers to the card's question (rule 16): one per line, numbered, Fuzz's pick first and tinted. Above the buttons.

     CardActions.render({
       line: 'One short, neutral line above the lead (rule 14), optional',
       lead: 'assign',                       // none on a card where one click answers the question
       row:  [ { verb: 'claude', menu: { theme: 'work', items: ['helpstart', 'startfocus'] } },
               { verb: 'schedule', menu: { theme: 'time', items: ['book', 'afterothers'] } }, ... up to 3 ]
     })

   A slot is a verb id, or { verb, label?, key?, menu?, dv? }. dv is the answer the core knows the press by.
   VERBS below is the only place a verb's word, key, icon and stack are written (rule 3). render() and answers() record anything
   that breaks a rule in CardActions.violations and warn on the console; tests/ui/card-actions.test.mjs turns that into a
   failed test. */
(function () {
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function kbd(k) { return '<kbd aria-hidden="true">' + k + '</kbd>'; }

  /* Icons: only a verb that is the lead wears one (rule 3). Placeholders in the stroke style of the first two,
     to be redrawn by whoever owns the icon set (docs/card-actions.md, Part 5). */
  var SV = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
  var ICON = {
    arrow: SV + '<path d="M5 12h14M13 6l6 6-6 6"/></svg>',
    check: SV + '<path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    play: SV + '<path d="M7 5l12 7-12 7z"/></svg>',
    step: SV + '<path d="M4 19h5v-5h5V9h6"/></svg>',
    cal: SV + '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/></svg>',
    back: SV + '<path d="M9 7L4 12l5 5"/><path d="M4 12h10a6 6 0 0 1 6 6"/></svg>',
    send: SV + '<path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/></svg>',
    talk: SV + '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>',
    leaf: SV + '<path d="M5 19c0-8 5-13 14-14 0 9-5 14-13 14"/><path d="M5 19l7-7"/></svg>'
  };
  var CHEVRON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

  /* theme: the verb's stack (rule 15). decide (the lead, or a plain no beside it), work (how it gets done), time (when),
     status (where it stands). A menu holds one stack. */
  var VERBS = {
    clarify:      { label: 'Bring it back', key: 'R', theme: 'decide', icon: 'back', what: 'It’s an ordinary card again, first in line.' },
    joinreply:    { label: 'Add to the reply', key: null, theme: 'decide', icon: 'arrow', what: 'It goes into the reply that is waiting for your OK.' },
    gotit:        { label: 'They got back to me', key: 'Y', theme: 'decide', icon: 'check', what: 'It’s yours to decide again, first in line.' },

    assign:       { label: 'Hand it to Fuzz', key: 'A', theme: 'work', icon: 'arrow', what: 'Fuzz does the work and brings it back.' },
    claude:       { label: 'Work in Claude', key: 'C', theme: 'work', what: 'Open it in Claude, with the task as the first message.' },
    helpstart:    { label: 'Help me start', key: 'H', theme: 'work', icon: 'step', what: 'Fuzz works out what it needs and a two-minute first step.' },
    startfocus:   { label: 'Start Focus time', key: null, theme: 'work', icon: 'play', what: 'Opens Focus time with this one picked.' },
    nudge:        { label: 'Nudge them', key: 'U', theme: 'work', what: 'Fuzz drafts a short nudge. Nothing sends until you approve it.' },

    schedule:     { label: 'Later', key: 'S', theme: 'time', what: 'Pick a rough time. It comes back then.' },
    notsure:      { label: 'Not sure yet', key: 'S', theme: 'time', what: 'Fuzz asks again tomorrow.' },
    notnow:       { label: 'Not now', key: 'S', theme: 'time', what: 'It comes back. Nothing is decided.' },
    keepwaiting:  { label: 'Check again later', key: 'S', theme: 'time', what: 'Still waiting. Fuzz checks back in a few days.' },
    book:         { label: 'Book time', key: 'B', theme: 'time', icon: 'cal', what: 'Hold time on your calendar to do it. It doesn’t count as putting it off.' },
    afterothers:  { label: 'After the others', key: null, theme: 'time', what: 'To the end of this session. No penalty.' },
    pause:        { label: 'Pause', key: 'Z', theme: 'time', what: 'Stop for now, with a line on where you left off.' },
    keepgoing:    { label: 'Keep going', key: 'G', theme: 'time', what: 'The block runs on a little, if your calendar is free.' },

    done:         { label: 'Done', key: 'D', theme: 'status', icon: 'check', what: 'It’s finished.' },
    park:         { label: 'Park it', key: 'P', theme: 'status', what: 'Out of triage with no date. It waits in Parked until someone follows up, or you bring it back.' },
    waiting:      { label: 'Waiting on someone', key: 'W', theme: 'status', what: 'You’re blocked until they get back to you. Fuzz checks back.' },
    theirs:       { label: 'Not mine', key: 'X', theme: 'status', what: 'It’s someone else’s to do. Fuzz lets it go, and brings it back if a new ask needs you.' },
    savefor:      { label: 'Save for someone', key: 'O', theme: 'status', icon: 'talk', what: 'Off the queue, on their page for the next time you talk.' },
    stillmatters: { label: 'It still matters', key: 'K', theme: 'status', icon: 'check', what: 'Keep it on your list.' },
    keep:         { label: 'It still matters', key: 'K', theme: 'status', what: 'Keep it on your list.' },
    keepparked:   { label: 'Keep it parked', key: null, theme: 'status', what: 'Stays parked. Fuzz won’t ask again for a few weeks.' },
    letgo:        { label: 'Let it go', key: 'L', theme: 'status', icon: 'leaf', what: 'Off your list. You can bring it back from Let go.' }
  };
  /* Each stack in the order the row reads (rule 5), with its menu's title (rule 15) */
  var STACKS = {
    decide: { rank: 0, menu: 'Other ways to do this', id: 'decidemenu' },
    work:   { rank: 1, menu: 'Work on it another way', id: 'workmenu' },
    time:   { rank: 2, menu: 'Another time', id: 'timemenu' },
    status: { rank: 3, menu: 'Change its status', id: 'statusmenu' }
  };

  var violations = [];
  function flag(msg, spec) {
    violations.push(msg);
    try { console.warn('[card-actions] ' + msg, spec); } catch (e) { /* no console */ }
  }

  function verbOf(slot) {
    if (typeof slot === 'string') slot = { verb: slot };
    var base = VERBS[slot.verb] || {};
    if (slot.verb && !VERBS[slot.verb] && !slot.label) flag('unknown verb ' + slot.verb);
    var o = {}; Object.keys(base).forEach(function (k) { o[k] = base[k]; });
    Object.keys(slot).forEach(function (k) { o[k] = slot[k]; });
    if (o.act === undefined) o.act = o.dv != null ? '' : o.verb;   /* act '' is a button the card wires up by its own attribute */
    return o;
  }

  /* data-key is how a comeback card's keys find a button whose act the global key table doesn't know */
  function attrs(v) {
    return (v.dv != null ? ' data-dv="' + esc(v.dv) + '"' : v.act ? ' data-act="' + esc(v.act) + '"' : '') + (v.key ? ' data-key="' + v.key.toLowerCase() + '" aria-keyshortcuts="' + v.key + '"' : '') + (v.attrs ? ' ' + v.attrs : '');
  }
  function label(v) { return esc(v.label) + (v.hint || v.key ? kbd(v.hint || v.key) : ''); }

  /* A numbered answer: the number is its key. In the answer area; a setup card still draws them as its buttons. */
  function answerBtn(a, cls) {
    var body = '<span class="k" aria-hidden="true">' + a.n + '</span><span class="ca-t"><b>' + esc(a.label) + '</b>' + (a.small ? '<small>' + esc(a.small) + '</small>' : '') + '</span>' + (a.pick ? '<span class="ca-pick">Fuzz’s pick</span>' : '');
    if (a.face) body = body.replace('<span class="ca-t">', a.face + '<span class="ca-t">');
    var at = (a.dv != null ? ' data-dv="' + esc(a.dv) + '"' : a.quick != null ? ' data-quick="' + a.quick + '"' : (a.act ? ' data-act="' + esc(a.act) + '"' : '')) + ' data-num="' + a.n + '" aria-keyshortcuts="' + a.n + '"' + (a.attrs ? ' ' + a.attrs : '');
    return '<button type="button" class="ans ' + cls + (a.cls ? ' ' + a.cls : '') + '"' + at + '>' + body + '</button>';
  }
  /* The answer area (rule 16): under the question, above the box for Fuzz and the buttons */
  function answers(list, o) {
    o = o || {};
    if (!list.length) return '';
    if (list.length > 6) flag('at most six answers, not ' + list.length, list);
    if (list.filter(function (a) { return a.pick; }).length > 1) flag('Fuzz has one pick at most', list);
    var order = list.filter(function (a) { return a.pick; }).concat(list.filter(function (a) { return !a.pick; }));
    return '<div class="card-answers" role="group" aria-label="' + esc(o.label || 'Answers') + '">' + (o.line ? '<p class="ca-line">' + esc(o.line) + '</p>' : '') +
      order.map(function (a, i) { a = Object.assign({}, a, { n: i + 1 }); return answerBtn(a, 'ca-answer' + (a.pick ? ' pick' : '')); }).join('') + '</div>';
  }

  function menuHTML(m, host) {
    var items = (m.items || []).map(function (it) { return verbOf(it); }), stack = STACKS[m.theme];
    if (items.length > 4) flag('a menu holds at most four items: ' + (host.label || host.verb), m);
    if (!stack && m.theme !== 'answers') flag('unknown stack ' + m.theme, m);
    if (stack) items.forEach(function (v) { if (v.theme !== m.theme) flag(v.label + ' is a ' + v.theme + ' move and does not belong in a ' + m.theme + ' menu', m); });
    var name = stack ? stack.menu : m.label || 'Other answers', id = stack ? stack.id : 'answersmenu';
    return { id: id, name: name, items: items, html: '<div class="menu" role="menu" id="' + id + '" hidden aria-label="' + esc(name) + '"><p class="menu-h" aria-hidden="true">' + esc(name) + '</p>' +
      items.map(function (v) {
        if (v.answer) return '<button type="button" role="menuitem"' + (v.answer.attrs ? ' ' + v.answer.attrs : '') + ' data-num="' + v.answer.n + '" aria-keyshortcuts="' + v.answer.n + '"><b>' + esc(v.answer.label) + kbd(v.answer.n) + '</b>' + (v.answer.small ? '<span>' + esc(v.answer.small) + '</span>' : '') + '</button>';
        return '<button type="button" role="menuitem"' + attrs(v) + '><b>' + esc(v.label) + (v.key ? kbd(v.key) : '') + '</b><span>' + esc(v.what || '') + '</span></button>';
      }).join('') + '</div>' };
  }

  /* One button, or a split: the button with its chevron and menu */
  function slotHTML(slot, role, seen) {
    var isAns = slot && slot.answer, v = isAns ? { answer: slot.answer, label: slot.answer.label } : verbOf(slot);
    var menu = slot && slot.menu ? menuHTML(slot.menu, v) : null, lead = role === 'lead';
    var main;
    if (isAns) main = answerBtn(slot.answer, 'ca-ans' + (lead ? ' primary' : ''));
    else {
      var primary = (lead && !v.quiet) || v.primary;
      main = '<button type="button" class="btn' + (primary ? ' primary' : '') + (menu ? ' split-main' : '') + (lead ? ' ca-lead-btn' : '') + (v.cls ? ' ' + v.cls : '') + '"' + attrs(v) + '>' +
        (lead && v.icon ? ICON[v.icon] : '') + label(v) + '</button>';
      var id = v.verb + '|' + (v.dv || v.act); if (seen[id]) flag(v.label + ' appears twice on one card');
      seen[id] = true;
    }
    if (!menu) return main;
    return '<div class="split ca-split ' + (lead ? 'ca-lead' : 'ca-slot') + ' ca-' + (slot.menu.theme) + '">' + main +
      '<button type="button" class="btn more-btn' + (lead ? ' primary' : '') + '" data-act="more" data-menu="' + menu.id + '" aria-haspopup="menu" aria-expanded="false" aria-label="' + esc(menu.name) + '" title="' + esc(menu.name) + '">' + CHEVRON + '</button>' +
      menu.html + '</div>';
  }

  /* The first sitting doesn't show Later or Book time yet: Fuzz offers them when he thinks a card suits one (docs/onboarding-flow.md,
     step 8). CardActions.hiding(fn): fn(verb) is true for a verb to leave out of the rows and menus. A lead is never left out. */
  var hiding = null;
  function shown(slot) {
    var v = slot && !slot.answer ? (typeof slot === 'string' ? slot : slot.verb) : null;
    return !(hiding && v && hiding(v));
  }
  function trim(slot) {
    if (!slot || typeof slot === 'string' || !slot.menu) return slot;
    var items = (slot.menu.items || []).filter(shown);
    return items.length ? Object.assign({}, slot, { menu: Object.assign({}, slot.menu, { items: items }) }) : Object.assign({}, slot, { menu: null });
  }

  /* spec: { line?, lead?, row?: [≤3 slots], cls?, bound? }. bound: a card with no free way out by design (it only waits, or setup's own) */
  function render(spec) {
    var row = (spec.row || []).filter(shown).map(trim), seen = {}, setup = spec.cls === 'sc';
    if (spec.lead && spec.lead.menu) spec = Object.assign({}, spec, { lead: trim(spec.lead) });
    if (row.length > 3) flag('a row holds at most three sub-actions, not ' + row.length, spec);
    /* Rule 5: the row reads decide, then work on it, then time, then status */
    var last = -1;
    row.forEach(function (s) {
      if (!s || s.answer) return;
      var v = verbOf(s), st = STACKS[v.theme];
      if (!st) { if (!setup) flag(v.label + ' has no stack', spec); return; }
      if (st.rank < last) flag(v.label + ' is out of order: decide, work on it, time, then status', spec);
      last = Math.max(last, st.rank);
    });
    /* Rule 16: an answer is never a button, and rule 6: a visible way out on S */
    if (!setup) {
      [spec.lead].concat(spec.row || []).forEach(function (s) { if (s && (s.answer || (s.menu && s.menu.theme === 'answers'))) flag('an answer belongs in the answer area, not in the buttons', spec); });
      if (!spec.bound && ![spec.lead].concat(spec.row || []).some(function (s) { return s && !s.answer && verbOf(s).key === 'S'; })) flag('a card needs a visible way out on S', spec);
    }
    var keys = {};
    [spec.lead].concat(row).forEach(function (s) {
      if (!s) return;
      var all = [s].concat(s.menu ? (s.menu.items || []) : []);
      all.forEach(function (x) {
        var v = x.answer ? { key: String(x.answer.n), label: x.answer.label, act: 'a' + x.answer.n } : verbOf(x), does = v.dv || v.act;
        if (v.key) { if (keys[v.key] && keys[v.key] !== does) flag('key ' + v.key + ' means both ' + keys[v.key] + ' and ' + does, spec); keys[v.key] = does; }
      });
    });
    /* A card that is only waiting has nothing to decide, so its one button is the free way out and not a fill */
    var h = '<div class="card-actions' + (spec.cls ? ' ' + spec.cls : '') + '">';
    if (spec.line) h += '<p class="ca-line">' + esc(spec.line) + '</p>';
    if (spec.lead) h += slotHTML(spec.lead, 'lead', seen);
    if (row.length) h += '<div class="ca-row ca-n' + row.length + '">' + row.map(function (s) { return slotHTML(s, 'row', seen); }).join('') + '</div>';
    return h + '</div>';
  }

  window.CardActions = {
    VERBS: VERBS, ICON: ICON, CHEVRON: CHEVRON, kbd: kbd, render: render, answers: answers, violations: violations,
    hiding: function (fn) { hiding = typeof fn === 'function' ? fn : null; }
  };
})();
