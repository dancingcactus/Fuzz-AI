/* The slow reveal (docs/slow-reveal.md), after the first sitting: what Fuzz offers to show you, and the later tips.

   Offers (OFFERS, and Dump mode on a clear Triage, Park after a few cards, the fixed-time line): the first time Fuzz thinks
   a card suits one, he points at it (js/pointer.js) and says why. At most one idea a day, each offered once, retired
   quietly; graduation: once you use one on your own, he never offers it. Later tips (LATER): one line each, said once,
   at the moment it fits, under the same one-idea-a-day gate.

   What's been said and used is kept in the sitting's record (st.tips, through the core), so js/onboarding.js binds this to
   it at start-up: Reveal.bind({st, save, active, quietUntil}). Everything here reads st through that, fresh, on each call. */
(function () {
  var O = null, st = null;
  function fresh() { st = O ? O.st() : null; }
  function save(patch) { return O.save(patch); }
  function active() { return O.active(); }

  /* The slow reveal (docs/slow-reveal.md), for Later and Book time: after the sitting, the first time Fuzz thinks a card suits
     one, he points at it and says why. At most one idea a day, each offered once, retired quietly. The rule is a judgment of
     the card: a big one wants a block of time (Book time), one waiting on someone isn't ready (Later). */
  var OFFERS = {
    book: { key: 'offer_book', sel: '.card [data-act="book"]', title: 'Give it a moment', text: 'It goes on your calendar, so it stops sitting in a pile.',
      suits: function (it) { return !it.result && (Store.isBig(it) || it.suggested === 'book'); } },
    start: { key: 'offer_start', sel: '.card [data-act="helpstart"]', title: 'Start small', text: 'I’ll cut it to a two-minute first step, so you only face that.',
      suits: function (it) { return !it.result && !!it.afterOthers; } },
    letgo: { key: 'offer_letgo', sel: '.card [data-act="letgo"]', title: 'Letting go is an answer', text: 'It comes off your list, and you can bring it back.',
      suits: function (it) { return !it.result && it.stage === 'stale'; } },
    claude: { key: 'offer_claude', sel: '.card [data-act="claude"]', title: 'Do it together', text: 'It opens with everything it needs, so you can just start.',
      suits: function (it) { return !it.result && !!it.handedBack; } },
    later: { key: 'offer_later', sel: '.card [data-act="schedule"]', title: 'Not now is an answer', text: 'I’ll bring it back, so you don’t have to remember it.',
      suits: function (it) { return !it.result && !!it.waitingOn; } }
  };
  /* Decide at a fixed time: after you've opened Triage at three different hours of the day, Fuzz says Triage time is already
     on your calendar, once. The visits are the hour of the day only, kept in this browser. */
  function noteVisit() {
    if (location.hash.indexOf('#/triage') !== 0) return;
    try {
      var h = String(Clock.now().getHours()), v = JSON.parse(localStorage.getItem('fuzz.triage.hours') || '[]');
      if (v.indexOf(h) < 0) { v.push(h); localStorage.setItem('fuzz.triage.hours', JSON.stringify(v.slice(-12))); }
    } catch (e) {}
  }
  function fixedTimeLine() {
    if (!st || !st.done || offeredToday() || (st.tips || []).indexOf('offer_fixed') > -1 || !st.triage || st.triage.state !== 'done') return;
    var n = 0; try { n = JSON.parse(localStorage.getItem('fuzz.triage.hours') || '[]').length; } catch (e) {}
    if (n < 3 || location.hash.indexOf('#/triage') !== 0) return;
    try { localStorage.setItem('fuzz.offer.day', today()); } catch (e) {}
    save({ tips: ['offer_fixed'] });
    Say.tell('Triage time is on your calendar at ' + st.triage.label + ', every working day. You never have to decide when.', { ms: 9000 });
  }
  /* Cards you've cleared on Triage this visit to the app, for the Park offer */
  var cleared = 0, lastQueue = -1;
  function countCleared() { var n = Store.queue().length; if (lastQueue > -1 && n < lastQueue) cleared += lastQueue - n; lastQueue = n; }
  /* Graduation: once you use one of these on your own, Fuzz stops offering it. */
  var USED = { book: 'book', schedule: 'later', helpstart: 'start', letgo: 'letgo', claude: 'claude' };
  document.addEventListener('click', function (e) {
    fresh();
    var b = e.target.closest && e.target.closest('[data-act], #parkbtn'); if (!b || !st || !st.done) return;
    var k = b.id === 'parkbtn' ? 'park' : USED[b.dataset.act];
    if (k && (st.tips || []).indexOf('used_' + k) < 0 && !Pointer.showingOffer()) save({ tips: ['used_' + k] });
  }, true);
  function today() { return Clock.now().toDateString(); }
  function offeredToday() { if (window.Clock && Clock.noLimit()) return false; try { return localStorage.getItem('fuzz.offer.day') === today(); } catch (e) { return false; } }
  function desiredOffer() {
    if (!st || !st.done || location.hash.indexOf('#/triage') !== 0 || offeredToday()) return null;
    /* Get it out of your head: Triage is clear, so it's a good moment (docs/slow-reveal.md). Needs Dump mode, so a core. */
    if (!Store.queue().length && Live.on() && (st.tips || []).indexOf('offer_dump') < 0)
      return { key: 'offer_dump', sel: 'new', title: 'Anything still on your mind?', text: 'Put it in one box and I’ll sort it, so you can stop holding it.', offer: true };
    var it = Store.queue()[0]; if (!it || it.kind !== 'task') return null;
    /* Park a stray thought: once you're a few cards in, the park control is worth knowing. Pointer on it (T). */
    if ((st.tips || []).indexOf('offer_park') < 0 && (st.tips || []).indexOf('used_park') < 0 && cleared >= 3)
      return { key: 'offer_park', sel: '#parkbtn', title: 'Something pulled you away?', text: 'Park it here. It’s safe, and you keep your place.', offer: true };
    /* What you said gets in your way picks which comes first when both suit: remembering, Later; the rest, Book time */
    var order = ((st.answers || {}).blocker === 'remembering') ? ['later', 'book', 'start', 'letgo', 'claude'] : ['book', 'later', 'start', 'letgo', 'claude'];
    for (var i = 0; i < order.length; i++) {
      var o = OFFERS[order[i]];
      if ((st.tips || []).indexOf(o.key) < 0 && (st.tips || []).indexOf('used_' + order[i]) < 0 && o.suits(it)) return { key: o.key, sel: o.sel, title: o.title, text: o.text, offer: true, card: it.id };
    }
    return null;
  }

  /* ---------- The later tips, each said once, when it first fits ---------- */
  var LATER = {
    dictate: function () { return 'Hold ' + Dictate.key + ' to talk instead of type. Let go when you’re done.'; },
    park: 'Something else pop into your head? Press T to park it without leaving this card.',
    undo: 'Undo is up in the header. It takes back what you did in Fuzz, not something that’s already been sent.',
    checkin: 'Say how you’re doing, and I’ll change what comes next to match.',
    stale: 'Letting it go is a real outcome. You can always bring it back.',
    schedule: 'Pick a time in plain words, like “when I’m back at my desk”.',
    handover: function () { return 'When you’d rather do this one together, press C to work on it in ' + (Store.workIn || 'Claude') + '.'; },
    keys: 'Press ? any time for all the keys.',
    draft: 'Not quite right? Press R and tell me what to change. As often as you like.'
  };
  function tipLine(key) { var l = LATER[key]; return typeof l === 'function' ? l() : l; }
  /* The line for a tip if it hasn't been said, marking it said. During the onboarding only dictation
     is taught (on the New task screen); people who set up before it existed aren't taught at all. */
  function tip(key, peek) {
    if (!st || !LATER[key] || st.tips.indexOf(key) > -1 || (key !== 'undo' && Date.now() < O.quietUntil())) return null;
    if (!st.done && !(key === 'dictate' && active())) return null;
    if (key !== 'undo' && key !== 'dictate' && offeredToday() && !peek) return null;   /* one idea a day, whichever way it arrives */
    if (peek) return tipLine(key);   /* said later, if the moment holds: tip(key) then marks it */
    st.tips.push(key);
    save({ tips: [key] });
    if (key !== 'undo' && key !== 'dictate') { try { localStorage.setItem('fuzz.offer.day', today()); } catch (e) {} }
    return tipLine(key);
  }


  /* An offer has been made (its pointer went): that's today's idea, and it isn't offered again */
  function offerSaid(key) {
    fresh();
    try { localStorage.setItem('fuzz.offer.day', today()); } catch (e) {}
    if (st && (st.tips || []).indexOf(key) < 0) save({ tips: [key] });
  }

  window.Reveal = {
    bind: function (o) { O = o; },
    /* What to point at now, after the sitting, or null */
    desired: function () { fresh(); return desiredOffer(); },
    /* Each pointer tick: count the cards cleared, note the hour Triage was opened, maybe say the fixed-time line */
    tick: function () { fresh(); if (!st) return; countCleared(); noteVisit(); fixedTimeLine(); },
    tip: function (key, peek) { fresh(); return tip(key, peek); },
    tipLine: tipLine,
    offerSaid: offerSaid,
    _cleared: function (n) { cleared = n; }
  };
})();
