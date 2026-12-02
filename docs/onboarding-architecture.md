# Onboarding architecture review (2026-11-30)

A review of how the first sitting is built, and why it's hard to reorder, test and iterate on. It covers
`js/onboarding.js`, `core/fuzz/onboarding.py`, `triage_time.py`, `dump.py`, `debug_steps.py`, `js/debug-clock.js`, the
`Onboard.*` hooks in `js/view-triage.js` and `js/view-capture.js`, and the tests. The flow itself (what the steps are) is in
[onboarding-flow.md](onboarding-flow.md). This page is only about how the flow is put together. Each finding says whether
it was **verified** (traced in the code) or **inferred**. What has been built since is under [Status](#status).

## The problem in one line

The step is a **stored cursor that both the page and the core move by hand**. So the order of the sitting isn't written
down in any one place. It's spread across about ten files, as "if step is X, go to Y".

## Evidence from the history (verified)

About ten commits since 2026-11-02 each move or add one step. Here is what a few of them touched:

| Commit | Change | Files touched |
| --- | --- | --- |
| `a7af914` | "How Fuzz helps" moves to right after the name and app | 4 (`onboarding.py`, `onboarding.js`, two docs) |
| `b5759ea` | Fuzz's first question comes before the new task | 5 (adds `view-triage.js`) |
| `a2a89aa` | Working hours become Fuzz's first question in Triage | 6 (adds `app.js`, `app.css`) |
| `4781db3` | Adds the 20-minute check-in step | 10 |

Each reorder was really one change: swap two entries in a list. It cost a change to every file that hard-codes the step
after or before. In the current build, quoted step names appear 112 times in `js/onboarding.js`. They also appear in
`onboarding.py` (23), `triage_time.py` (15), `debug-clock.js` (13, a second copy of the list with labels), `dump.py` (9),
`debug_steps.py` (8) and `view-triage.js` (19). The UI test files have 52.

## Findings

### 1. Two writers, one cursor (verified)

`st.step` lives in `onboarding-u<user>.json`. Two sides write it:

- **The page:** 15 `save({step: …})` calls in `js/onboarding.js`, for example `afterForm()`, `questionDone`, `enterCards`,
  `toTour`, `skipTriageTime`, and the `howdone`/`bookeddone` clicks.
- **The core:** `triage_time.start_triage_time` (→ `calendar`), `triage_time._book` (→ `booked`), `dump.start` (→ `review`),
  `dump.discard` (→ `dump`), `dump.committed` (→ `wait` or `tour`), and `PUT /onboarding` with any step at all.

Neither side owns the rules for what comes next. The page guesses what the core did, then polls to confirm it. For example,
`advance()` for `triage_time` polls `load()` up to 40 times, 400 ms apart, until the core has moved the step. Every reorder
means editing both sides and keeping them in agreement.

### 2. Undo doesn't reach the step (verified)

`triage_time._book` and `dump.committed` write the JSON step inside a `core.tx`, but the JSON isn't part of the event log.
Undo restores the task, and the step stays at `booked` or `wait`. The page makes up for it by polling:

- `checkBooked()` reloads every 1.5 s. If Triage time's task is back in `triage`, it rewinds to `triage_time`. If it's
  `queued`, it rewinds to `calendar`.
- `dumpGone()` notices that every dump task was let go and rewinds to `dump`.

These are two hand-written inverse transitions. Every new step whose action can be undone needs one more, and forgetting
one strands the sitting. The tests "Undo on the booked page…" and "Undo of a dump never strands the wait" exist because of
this.

### 3. The order is implicit (verified)

These all encode the order or the step's meaning separately:

- `STEPS` (Python)
- the header comment, `where()`, `paint()` and `desired()` in `onboarding.js`
- `blocksCapture`'s list of steps
- `hidesLaterAndBook`'s list of steps
- `afterForm` and `afterHours`
- `know_card`'s `("wait", "cards")`
- the `STEPS` list in `debug-clock.js`
- the `_at(...)` comparisons in `debug_steps.jump`
- `LEGACY`

Branches like "calendar only when there's no calendar tool" and "tour straight after a dump with no tasks" are written as
special cases at the point of transition, not as a rule on the step.

### 4. Step jumping copies the flow by hand (verified)

`debug_steps.jump` rebuilds each step's preconditions in its own code. It repeats the calendar branch, the dump sample and
gathering. It already has three `notes` for cases it can't reach. When a step changes, `jump` has to change too, or it
quietly sets up the wrong world. That makes the main iteration tool the least trustworthy part.

### 5. One 1,170-line file does three jobs (verified)

`js/onboarding.js` holds:

- the sitting
- the pointer system (`syncPointer`, used during and after the sitting)
- the slow reveal (`OFFERS`, `desiredOffer`, `fixedTimeLine`, graduation), the later tips (`LATER`, `tip`) and the setup
  cards

`st.tips` is the record for tips, offers (`offer_*`), graduation (`used_*`) and the card walk (`cardtour`) all at once.
The slow reveal's own state is also split across `localStorage` (`fuzz.offer.day`, `fuzz.triage.hours`). It also keeps
about 30 module-level mutable variables (`guidedId`, `pendingItem`, `advancing`, `finishing`, `kickoffSince`, `tourAt`,
`tourKind`, …). When something goes wrong, the bug can come from any of them, in any order.

### 6. Progress runs on timers (verified)

`startPointing()` runs a 400 ms interval. It calls `syncPointer`, `noteVisit`, `fixedTimeLine`, `cardTourDue`, the demo's
`showCard`, and `advance()` for `sources` and `wait`. There are 17 `setTimeout`/`setInterval` calls in the file, plus
`Store.on(watchCard)`. Whether a step moves on depends on when these timers fire, which explains much of why the UI tests
need 300–420 s timeouts and sometimes flake *(inferred)*.

### 7. The demo is threaded through as conditionals (verified)

There are 31 `Live.on()` branches in `onboarding.js`, and the demo has its own `save`, its own `where('wait')`, its own
`guide()` lesson and its own `afterCard`. The demo is really a different, shorter list of steps. Written as conditionals,
every live change has to be checked against the demo too.

### 8. Triage has to know the sitting's steps (verified)

`view-triage.js` calls about 10 `Onboard.*` hooks: `guide`, `setupCard`, `hasQuestion`, `answerHours`, `skipHours`,
`questionDone`, `answerKnow`, `knowDone`, `waiting`, `tip`, `skipGuide`. It also has a branch for the kickoff's permission
cards. Some of the onboarding's "cards" are real core tasks (Triage time, the sources task). Others are drawn by the page
(hours, the get-to-know-you cards, the setup cards). That makes two ways to put an onboarding card in front of the user,
and Triage has to handle both.

### 9. Tests can only walk the whole sitting (verified)

`tests/ui/first-sitting.test.mjs` has 15 tests. Each starts a core and walks from the start, with a 300–420 s timeout,
and they run one core at a time (`core-lock.mjs`). `core/tests/test_first_sitting.py` covers the parts (Triage time,
dump, know cards) well, but nothing checks the order itself: "after X, with world W, the next step is Y". So an order
change can only be checked with a full browser walk.

## Recommendations

### R1. One step registry, owned by the core, with the current step derived

Replace the stored cursor with a list in the core. Each step declares how it works:

```python
# core/fuzz/sitting.py (sketch)
Step("form",        route="#/welcome", applies=lambda c, s: c.live,
     done=lambda c, s: bool(s["app"])),
Step("how",         route="#/welcome", done=acked("how")),
Step("question",    route="#/triage",  done=lambda c, s: s["hours_set"] or acked("question")(c, s)),
Step("triage_time", route="#/triage",  make=triage_time.make,
     done=lambda c, s: task_state(c, s["triage_task"]) != "triage"),
Step("calendar",    route="#/welcome", applies=lambda c, s: not triage_time._can_hold(c),
     done=lambda c, s: task_state(c, s["triage_task"]) == "done"),
Step("booked",      route="#/welcome", done=acked("booked")),
Step("dump",        route="#/capture", done=lambda c, s: bool(s["task_ids"]) or s["dump"] is not None),
Step("wait",        route="#/guide",   applies=lambda c, s: any_task_gathering(c, s["task_ids"]),
     done=lambda c, s: first_card_ready(c, s)),
...
```

**The current step is the first step that applies and isn't done.** It isn't stored.

- **"Done" is checked against real state where there is some:** task states, `hours_set`, `task_ids`. Because those
  states live in the event log, **Undo rewinds the sitting for free.** `checkBooked`, `dumpGone` and `skipTriageTime`'s
  polling all go away (finding 2).
- **Steps where Fuzz only talks** (intro, how, booked, tour) store an acknowledgement (`acks: {"how": true}`), not a cursor.
  "Show me around again" clears the acks, which is close to what `afterHours` already does by hand.
- **Branches become `applies`.** The calendar question applies only without a calendar tool. The wait applies only when
  something is gathering. That removes the special-case transitions (finding 3).
- **Reordering is moving one line.** Each commit in the table above would have been a one-line change, plus copy.
- `GET /onboarding` returns `{step, route, …}`. The page navigates to `route` and paints `step`. It never decides what
  comes next.

### R2. The page sends facts, not steps

Replace `save({step: X})` with an acknowledgement: `POST /onboarding/ack {"step": "how"}`. Actions the page already sends
through ordinary endpoints (assign a card, commit a dump, answer hours) need nothing extra. The next `GET /onboarding`
derives the new step. Drop `step` from `PUT /onboarding`, except in debug mode. This removes the 15 page-side writes and
the guessing between the two sides (finding 1).

### R3. Make jumping go through the registry

Give each step a `make(core)` that builds what the step needs (a name, hours, Triage time, a dump, gathered tasks).
`jump(step)` then runs `make` for each earlier step that applies, and acks the talk-only ones. It can't drift from the
flow, because it is the flow's own setup (finding 4). `debug-clock.js` reads the step list and labels from
`GET /debug/onboarding/steps` instead of keeping its own copy.

### R4. Test the order as a table

Add one table-driven core test over the registry. For each step:

1. `jump` to it, and check that the derived step is the expected one and its route is right.
2. Do the step's action through the API, and check the next step.
3. Where the action can be undone, undo it and check that the step rewinds.

This runs in milliseconds and catches every ordering bug. Keep one or two full browser walks, one live and one demo, for
the parts only a browser shows. Give each UI test a jump to its own step instead of a walk from intro (finding 9).

### R5. Re-read the view instead of polling

With the step derived, the page re-reads `GET /onboarding` after each `Live.sync()` (or the store's change event) and
repaints if `step` changed. That replaces `advance()`, the 400 ms interval's step logic and the polling loops. The interval
can stay for pointer placement only. The pointer is a separate job (finding 6).

### R6. Split `onboarding.js` into three

- `js/sitting.js`: paints the current step and sends acks. It's mostly rendering once R1 and R2 land.
- `js/pointer.js`: `syncPointer`, `place` and the tour bubble. Both the sitting and the slow reveal ask it to point at
  something.
- `js/reveal.js`: offers, later tips, setup cards and graduation, with its own record (`reveal: {said, used, day}`) in the
  core instead of `st.tips` plus three `localStorage` keys. Then the one-idea-a-day gate also works across browsers.

(Finding 5.)

### R7. Make the demo its own step list

The registry can hold two lists, `LIVE` and `DEMO`. In the demo there's no core, so a small JS copy of the demo's steps
(intro, dump, wait, cards, tour) with the same `done` checks is enough. The live code loses its `Live.on()` branches
(finding 7). *Inferred:* this may be worth doing only if the demo is staying. If it isn't, removing the demo from the
sitting is simpler still.

### R8. Give Triage one hook

Instead of about 10 hooks, the view carries what Triage should show: `GET /onboarding` → `triage: {card, guide, hide:
["schedule", "book"], waiting}`. Triage calls one `Onboard.triage()` and draws it. Longer term, the hours and
get-to-know-you questions could become real core cards (`kind: "onboarding_question"`) like `rhythm_best`, so there's only
one way to put an onboarding card in Triage (finding 8). *Inferred:* that second part is a larger change. Do it only if
the page-drawn cards keep causing trouble.

## Status

Built 2026-11-30 on the `worktree-book-then-work` branch, on top of the uncommitted first-sitting build.

| | Status |
| --- | --- |
| R1 Step registry | **Built.** `core/fuzz/sitting.py`: `STEPS`, each with `pending(ctx)`, a route, a label, `hides` and `blocks_capture`. The current step is the first pending one (`onboarding.step`). It imports nothing from the package (the task rows come in through `get_task`), so it stays out of the domain's import cycle. `GET /onboarding` returns `step` and `at` (route, label, hides, blocks_capture). |
| R2 The page sends facts | **Built.** `PUT /onboarding {ack}` for intro, how, booked and tour, plus three facts only the page sees: a skipped hours question (`question`), a capture on its way (`dump`) and the first card decided (`cards`). Sending `step` is a 400. `triage_time` no longer writes a step: it records facts (`triage_via`, with the `booked` ack cleared). The dump is read from its own state (see the last row). An earlier build's file with a cursor is turned into acks once, in `onboarding.load`. |
| R3 Jumping goes through the registry | **Built.** `debug_steps.jump` walks the real steps with `COMPLETE[step]` until it reaches the target. A step that doesn't apply in this world is reported in `notes`, along with the step that came instead. The debug menu reads `GET /debug/onboarding/steps`. |
| R4 Test the order as a table | **Built.** `core/tests/test_sitting.py` walks three worlds (no app; an app with no calendar tool; an app with one) and checks the full step sequence. It checks the rewinds too: Undo of a booking (by calendar and by file), Triage time answered some other way, Undo of a dump (rows become `letgo`/`Undone`), a plain capture, deciding the last card, and a skipped hours question. The browser tests start at a step with `POST /debug/onboarding` instead of `PUT {step}`. |
| R5 Re-read instead of polling | **Built.** `refresh()` re-reads `GET /onboarding` after store changes, at most once a second, plus every 3 s as a fallback for what Fuzz does that doesn't stir the store. `moved()`/`arrive()` go wherever it says. `checkBooked`, `dumpGone`, `skipTriageTime` and the `triage_time` poll loop are gone. |
| R6 Split `onboarding.js` | **Built.** `js/pointer.js` (the ring and bubble: `Pointer.sync(want)`) and `js/reveal.js` (offers, later tips and graduation: `Reveal.desired()`, `Reveal.tip()`). `onboarding.js` went from 1,174 to about 1,050 lines. The reveal has its own record in the core, `reveal: {said, used, day, hours}` (`PUT /onboarding {reveal}`, merged by `onboarding._merge_reveal`). So the one-idea-a-day gate, graduation and the Triage-hours count hold across browsers, and none of it is in `localStorage` any more. "Show me around again" keeps it, since what was offered stays offered. A step jump starts it over. A file an earlier build saved moves its `offer_*`, `used_*` and later-tip keys out of `tips` once. `tips` now holds only the sitting's own marks (`cardtour`). |
| R7 The demo as its own list | **Built.** `DEMO` in `js/onboarding.js` is the demo's step table, with the same `{route, hides, blocks_capture}` shape as the core's `Step.at`. The rest of the file reads `st.at` the same way in both modes: `where()`, `blocksCapture` and `hidesLaterAndBook` lost their demo branches. The remaining `Live.on()` checks are real differences, not order: no core means no Dump mode, no Triage time and no sources task. |
| Slow reveal calibration | **Built.** Choosing which later tip fits a card moved from `view-triage.js` into `Reveal.tipFor()`, so every reveal rule is in `js/reveal.js`. Each offer and tip is logged with what came of it (`reveal.log`), and `GET /onboarding/reveal` sums it up ([slow-reveal.md](slow-reveal.md#calibrating-it)). |
| Review before merging (2026-12-01) | **Built.** Main's Dump mode (PR #74: the `split` role, the `dumps` table, its evals) replaces this branch's regex splitter, so there's one Dump mode. Step 6 starts the split with review and the sitting reads the dump's state through an injected getter (`sitting.Ctx(get_dump)`, filled by `onboarding._dump`, a read of the `dumps` table so `dump.py` stays out of the import cycle): `review` is pending while it's splitting, ready, failed or undone, and a committed dump is the dump done. Undo of a dump brings its list back for review. `dump.commit` takes `changes` so the review's retitles and regroups are kept. `debug_steps` hands in a canned split, so jumping needs no engine run, and the UI tests stand in for the model with the scripted splitter (`tests/ui/stub-apps.mjs`). The setup-card route takes any name (`answer_setup` checks it): it had fallen behind `SETUP_CARDS`, so the hours card's Not now after the sitting never saved. |
| R8 One hook for Triage | **Not built.** It's optional in this doc, and Triage's `Onboard.*` calls didn't get in the way of anything above. |

## Migration order

Each step keeps the suite green, on top of the uncommitted first-sitting build.

1. **Registry, read-only.** Add `sitting.py` with `derive(core)`, next to the stored cursor. Add a test that walks the
   existing `debug_steps.jump` for each step and checks that `derive` agrees with the stored step. Disagreements are bugs in
   one or the other, so fix them here.
2. **The core is the only writer.** `GET /onboarding` returns the derived step. Add `/onboarding/ack`. Change the page's
   `save({step})` calls to acks one at a time, starting with the talk-only steps.
3. **Remove the rewind polling** (`checkBooked`, `dumpGone`, the `advance()` poll loops), with the undo cases in the table
   test (R4).
4. **Generate `jump` from the registry** (R3), and have `debug-clock.js` read the list.
5. **Split out the pointer and the slow reveal** (R6). It doesn't depend on 1–4 and can go first if the sitting is still
   moving.
6. **Optional:** the demo as its own list (R7), and Triage's single hook (R8).

Steps 1–4 give most of the value. After them, a reorder or a new step is one registry entry, its copy, and one table row.
