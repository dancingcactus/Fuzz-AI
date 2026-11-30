/* Time travel, for trying what only shows after time has passed (the slow reveal's one idea a day, check-ins, look-backs).
   Only when the server runs with `fuzz serve --debug-clock`: /health then says so, and a small pill appears. Any other
   server shows nothing and Clock.now() is the real time. The core's clock moves on the server; this moves the page's
   own sense of "today" and "this hour" by the same amount. */
(function () {
  var offset = 0, pill = null;
  var KEY = 'fuzz.debug.nolimit', free = false;
  try { free = localStorage.getItem(KEY) === '1'; } catch (e) {}
  /* noLimit: the one-idea-a-day gate is off, so every offer that suits may come, one after another. Only with the pill. */
  window.Clock = { now: function () { return new Date(Date.now() + offset); }, travelling: function () { return !!pill; }, noLimit: function () { return !!pill && free; } };

  function label() {
    var h = Math.round(offset / 3600000);
    return h < 24 ? '+' + h + 'h' : '+' + Math.floor(h / 24) + 'd' + (h % 24 ? ' ' + (h % 24) + 'h' : '');
  }
  function paint() {
    if (!pill) return;
    var lim = pill.querySelector('[data-limit]'); lim.textContent = free ? 'One a day: off' : 'One a day: on'; lim.setAttribute('aria-pressed', String(free));
    pill.querySelector('output').textContent = offset ? label() + ' · ' + Clock.now().toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : 'real time';
  }
  function go(body) {
    pill.classList.add('busy');
    return Live.debugClock(body).then(function (r) {
      offset = r.offset_ms; paint();
      return Live.sync();
    }).catch(function (e) { Say.tell('Time travel didn’t work: ' + e.message); }).then(function () { pill.classList.remove('busy'); });
  }
  /* Jump to a step of the first sitting (core/fuzz/debug_steps.py): the core makes what the step needs, then the page starts over there. */
  /* The steps are the core's (GET /debug/onboarding/steps, from core/fuzz/sitting.py), so this menu follows any reorder */
  function fillSteps(sel) {
    Live.debugSteps().then(function (r) {
      sel.insertAdjacentHTML('beforeend', r.steps.map(function (x) { return '<option value="' + x.step + '">' + UI.esc(x.label) + '</option>'; }).join(''));
    }, function () {});
  }
  function jump(step) {
    pill.classList.add('busy');
    return Live.debugStep(step).then(function (r) {
      if (r.notes && r.notes.length) try { sessionStorage.setItem('fuzz.debug.notes', r.notes.join(' ')); } catch (e) {}
      /* this browser's own memory of the sitting starts over too, so every pointer and offer plays again */
      ['fuzz.onboarding.v1', 'fuzz.offer.day', 'fuzz.triage.hours'].forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} });
      location.hash = ''; location.reload();
    }).catch(function (e) { Say.tell('Jumping didn’t work: ' + e.message); pill.classList.remove('busy'); });
  }
  function show(h) {
    offset = h.offset_ms || 0;
    pill = document.createElement('div'); pill.className = 'debug-clock'; pill.setAttribute('role', 'group'); pill.setAttribute('aria-label', 'Time travel (debugging)');
    pill.innerHTML = '<b>Time travel</b><output></output>' +
      [['+1h', { hours: 1 }], ['+1 day', { days: 1 }], ['+1 week', { days: 7 }], ['Reset', { reset: true }]]
        .map(function (b, i) { return '<button type="button" data-i="' + i + '">' + b[0] + '</button>'; }).join('') +
      '<button type="button" data-limit></button>' +
      '<label class="dbg-step"><span class="sr">Jump to a step of the first sitting</span><select id="dbg-step"><option value="">Onboarding step…</option></select></label>';
    var set = [{ hours: 1 }, { days: 1 }, { days: 7 }, { reset: true }];
    pill.addEventListener('change', function (e) { var sel = e.target.closest('#dbg-step'); if (sel && sel.value) jump(sel.value); });
    try { var n = sessionStorage.getItem('fuzz.debug.notes'); if (n) { sessionStorage.removeItem('fuzz.debug.notes'); setTimeout(function () { Say.tell(n, { ms: 12000 }); }, 1500); } } catch (e) {}
    pill.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.hasAttribute('data-limit')) { free = !free; try { localStorage.setItem(KEY, free ? '1' : '0'); } catch (x) {} return paint(); }
      go(set[+b.dataset.i]);
    });
    document.body.appendChild(pill); paint();
    fillSteps(pill.querySelector('#dbg-step'));
  }
  function start() {
    if (location.protocol === 'file:') return;
    fetch('/health').then(function (r) { return r.ok ? r.json() : null; }).then(function (h) { if (h && h.debug_clock) show(h.debug_clock); }, function () {});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
