/* Pointing at things (docs/pointing.md): one ring at a time, on the control the user needs next, and a bubble from Fuzz
   that says why it helps. Whoever knows what matters (the first sitting, js/onboarding.js; the slow reveal, js/reveal.js)
   says what to point at with Pointer.sync(want), over and over; the pointer follows the page. A missing target is no ring,
   and the ring clears when the user acts or the card changes. Nothing pulses in Calm mode or under reduced motion (css).

   want: { key, sel, title, text, offer? } or null. sel is a selector, or 'new' for the New button wherever it is.
   An offer (offer: true) is made once: when it goes, whatever came next, onOfferGone(key, how) is told, how being 'took'
   (the user used the control pointed at) or 'passed'. */
(function () {
  var esc = UI.esc;
  var poked = {}, said = {}, offerGone = function () {};
  var ptr = { key: '', target: null };
  function visible(el) { if (!el || el.hidden) return false; var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }
  function targetFor(sel) {
    if (sel === 'new') return [document.querySelector('.nav-cta'), document.getElementById('fab')].filter(visible)[0] || null;
    var el = document.querySelector(sel); return visible(el) ? el : null;
  }
  /* how: 'took' when the user used what was pointed at; anything else, it just went */
  function unpoint(how) {
    var ring = ptr.target;
    if (ptr.offer) {   /* an offer is made once: whatever came next, it has been said */
      var key = ptr.key; ptr = {};
      offerGone(key, how === 'took' ? 'took' : 'passed');
    }
    /* only the ring this pointer put up: the card walks (js/onboarding.js) ring their parts with the same class, and
       clearing theirs on every quiet tick made the ring blink on and off */
    if (ring) ring.classList.remove('onb-spot', 'onb-new');
    var p = document.getElementById('onb-pointer'); if (p) p.remove();
    window.removeEventListener('resize', place);
    ptr = { key: '', target: null };
  }
  var missing = 0;
  function bindPoke(t, key) { t.addEventListener('click', function () { poked[key] = true; unpoint('took'); }, { once: true }); }
  function syncPointer(w) {
    if (!w || poked[w.key]) { missing = 0; return unpoint(); }
    var t = targetFor(w.sel);
    if (!t) {
      /* The page is redrawing its card or rows: keep the bubble where it is for a moment, rather than taking it away and
         bringing it back, which looks like a flash. It goes if the target is still missing after a couple of seconds. */
      if (ptr.key === w.key && document.getElementById('onb-pointer') && ++missing < 6) return;
      missing = 0; return unpoint();
    }
    missing = 0;
    if (ptr.key === w.key && ptr.target && ptr.target !== t && document.getElementById('onb-pointer')) {
      /* the same pointer, and the page has redrawn what it points at: the ring moves to the new element and the bubble stays.
         No settle: that is for the first time it appears. */
      ptr.target.classList.remove('onb-spot', 'onb-new');
      t.classList.add('onb-spot'); ptr.target = t; bindPoke(t, w.key);
    } else if (ptr.key !== w.key || ptr.target !== t) {
      unpoint();
      var plain = !!t.closest('.card');   /* his face stays off when the bubble would sit over his own card */
      var p = document.createElement('div'); p.className = 'onb-pointer'; p.id = 'onb-pointer'; p.setAttribute('role', 'note');
      p.innerHTML = (plain ? '' : Fuzz.mini('good', { cls: 'ptr-fz' })) + '<div><b>' + esc(w.title) + '</b><span>' + esc(w.text) + '</span></div>';
      document.body.appendChild(p);
      t.classList.add('onb-spot', 'onb-new');
      ptr = { key: w.key, target: t, offer: !!w.offer };
      bindPoke(t, w.key);
      window.addEventListener('resize', place);
      if (!said[w.key]) { said[w.key] = true; Say.announce(w.title + '. ' + w.text); }
    }
    place();
  }
  function place() {
    var p = document.getElementById('onb-pointer'), b = ptr.target;
    if (!p) return window.removeEventListener('resize', place);
    if (!b || !visible(b)) { p.hidden = true; return; }
    var r = b.getBoundingClientRect(), up = r.top < innerHeight / 2;
    p.hidden = false; p.classList.toggle('below', !up);
    var w = p.offsetWidth, left = Math.max(12, Math.min(innerWidth - w - 12, r.left + r.width / 2 - w / 2));
    p.style.left = left + 'px';
    p.style.top = up ? (r.bottom + 12) + 'px' : (r.top - p.offsetHeight - 12) + 'px';
    p.style.setProperty('--ax', Math.max(18, Math.min(w - 18, r.left + r.width / 2 - left)) + 'px');
  }

  window.Pointer = {
    sync: syncPointer,
    clear: function () { unpoint(); },
    /* Show me around again: every pointer plays and is announced again */
    reset: function () { poked = {}; said = {}; },
    showingOffer: function () { return !!ptr.offer; },
    onOfferGone: function (fn) { offerGone = fn; }
  };
})();
