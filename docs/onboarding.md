# Onboarding: requirements

Status: the first sitting in [`onboarding-flow.md`](onboarding-flow.md) (steps 1 to 11, Triage time first, then Dump mode) is
**built** (2026-11-26), in `js/onboarding.js`, `core/fuzz/onboarding.py`, `core/fuzz/triage_time.py`, `core/fuzz/dump.py`,
`install.sh` and `docs/fuzz-tone.md`. [As built](#as-built) says what exists, and [Where the build differs from the
docs](#where-the-build-differs-from-the-docs) lists every place it doesn't follow them. Nobody with ADHD has tried it yet, and the
tip wording hasn't been tried with real users.

## Goal

A new user goes from nothing to working a real card, in the browser, in one short sitting. On the way
Fuzz introduces himself, sets up what he needs, and teaches practices for getting things done.

This replaces the old four-step guided setup (`js/setup.js`, now removed) as the first-run experience.
Changing anything later happens on the Settings page (`#/settings`, see "As built").

## The flow

The first sitting and what follows are a redesign. Each part is a hypothesis, kept in its own document:

- [`onboarding-flow.md`](onboarding-flow.md): the first sitting, from the paste to the hand-over, in 11 steps. **Built.**
- [`dump-mode.md`](dump-mode.md): the New task box as a place to get everything out of your head. **Built** (a first version).
- [`slow-reveal.md`](slow-reveal.md): the practices Fuzz teaches after the first sitting, one at a time. **Mechanism built**, for
  Later and Book time only.
- [`pointing.md`](pointing.md): how Fuzz points at the control the user needs next, and says why. **Built** for the first sitting.
- [What needed building](#what-needed-building-the-proposed-flow) lists the work across all four, and what became of each.

## What Fuzz teaches

### First tips

These three are the only tips in the onboarding itself:

1. **Fuzz keeps one queue and brings what matters to the front.** When they sit down, the Guide asks
   where to start. (This used to ask for a recurring daily slot on the calendar; since the Guide, the
   only calendar ask is the one check-in on the first task, after its card.)
2. **Don't be afraid to ask Fuzz to change things, or to send a task back to him as often as you
   like.** On a draft, Tell Fuzz (E) asks for a change. On other cards, Tell Fuzz (E) opens the card's box. Fuzz repeats
   this on their first draft.
3. **Missing a session loses nothing.** Nothing is lost, and stopping at 20 minutes with cards left is
   fine. This one matters most, because it stops the appointment becoming one more thing to fail at.

### Later tips

Each is said once, when it first becomes relevant, by Fuzz, in a line or two:

| Tip | When Fuzz says it |
| --- | --- |
| Hold Option + Space to dictate | On the first New task screen |
| Press T to park a stray thought | On the first card |
| What you do in Fuzz can be undone | After their first action |
| Say how you're doing, and the queue changes to match | At the first check-in |
| Letting something go is a real outcome | On the first stale card |
| Schedule in human terms, like "when I'm back at my desk" | The first time they open Schedule |
| Work in Claude when you want to do it together | When a task comes back handed over |
| Press ? for all the keys | Once they've worked a few cards |

### How to word them

- Fuzz is opinionated. He says how he works, as a fact, and doesn't cite evidence or name a condition.
- Say what he did and why it's useful, not what technique it is.
- No medical advice, and no assumption of a diagnosis. `PRODUCT.md` also includes people with heavy
  executive-function load.

## Settings

| Setting | When | How |
| --- | --- | --- |
| Name | Form | Typed |
| App (Claude or Copilot) | Form | Pick one; the installed one is highlighted |
| Working hours | Fuzz's first question, a card in Triage | Your usual hours, every day, no fixed hours, or a picker |
| Lookup source | First setup card | The first connector, in plain words |
| Output folder | Setup card | One-tap yes to `~/Documents/Fuzz`, because it's a real permission |
| Colour theme | Step 7, in the wait (a card with a live preview); if skipped it comes back once, as a setup card | One tap |
| What usually gets in your way | Step 7, in the wait | One tap: starting, remembering, too many things at once, being interrupted |
| How you like Fuzz to write | Held back (2026-12-01) until drafts use it | One tap: short or fuller, plain or warm |
| Triage time | Steps 3 to 5 | Ask for it from New, then pick one of Fuzz's times: a calendar tool, or a calendar file (5a) |
| Send tools | When the first draft is approved | Never pre-ticked |
| Other emails, Slack ID | When a connector shows an address Fuzz doesn't know | Never asked up front |
| Calm mode, high contrast, appearance, code font | Not asked | Stay in Settings |
| Model, stale days, parked reviews, back-at-desk, Ollama | Not asked | Keep the defaults |

Settings stays reachable throughout, so the onboarding can't be a locked dialog. Someone who needs high
contrast must be able to get to it during the intro. Systems set to reduce motion already turn Calm mode
on.

### Setup cards

Everything after the form arrives as a card in the queue:

- There is only ever one setup card at a time, and it comes after real work.
- The order is lookup source, then output folder, then what gets in your way and the colour theme (how you like Fuzz to write is held back). The last
  three are asked in the first sitting (step 7); they only come back here if they were skipped or never reached.
- "Not now" means it. The card goes away quietly and comes back at most once. It never builds up.
- Answering one counts as progress. Ignoring one never counts against them.
- The lookup source card leaves the browser, because connectors sign in through Claude or Copilot. It
  needs onboarding principle 5 most: instructions that stay visible, and a way back.

## Onboarding principles

These add to the Product Principles in `PRODUCT.md` and the numbered principles in `docs/principles.md`, and
don't replace them. When this doc says "principle N", it means these; the app-wide ones are named "app principle N".
The closest pairs: onboarding 11 (talk about the strategy, not the person) and app principle 11 (no shame spirals), and
the Safe idea in [the arc](onboarding-flow.md#the-arc) and app principle 6 (humans approve what can't be undone, and every change has Undo).

1. **Show value before asking for effort.** Interest is the fuel, and first-session novelty burns off
   fast. *Test:* before the user hands over anything of their own, Fuzz has shown he takes work off their plate
   (step 5, his own task, with a calendar event to show for it). The first real thing they give him is theirs: their
   words through New (step 6), or what the extractor finds (step 10). It is never something Fuzz made up for them.
2. **Ask only what Fuzz can't work out.** A blank field means recalling or fetching something, and
   leaving the app to do that can end the session. *Test:* no step needs a trip to another app to look
   something up.
3. **One decision per screen, with a safe default.** Decisions drain people quickly. Send tools are
   the exception and stay unticked. *Test:* a tired user can accept everything and end up safe and
   working.
4. **Leaving is a normal way through.** Interruptions are guaranteed, and coming back is one of the
   hardest parts. *Test:* close it mid-sentence, come back tomorrow, and everything is still there.
5. **Don't lose them at the hand-offs.** Waits and window switches are where working memory fails.
   Say what's happening and what to do next, keep it visible, and bring them back. *Test:* someone who
   wanders off during a wait can tell where they are at a glance.
6. **No setup debt.** No percentages, "finish setup" badges or reminders, and no streaks or lesson
   counts. A missing piece comes up once, in context, when it would pay off. *Test:* a user who skips
   everything never sees a sign of it, except an offer at a useful moment.
7. **Earn trust in plain words.** Say what Fuzz will see, what he can't do, and that nothing sends
   without a yes. Describe abilities, such as "Read your email", not tool IDs. *Test:* a non-developer
   can repeat what they agreed to.
8. **End on a start.** Starting is the core difficulty, so finishing leads straight into doing
   something. *Test:* the last screen is their first real card.
9. **One paste, then the browser.** Every terminal step is a place to stall. *Test:* the user never
   returns to the terminal, copies a token or opens a log file.
10. **Teach by doing, one idea at a time.** A strategy tried on your own real task can stick. Each
    tip is one sentence from Fuzz, attached to what's happening then, and the sentence says how it helps. There's
    no folded-away "why".
    *Test:* removing every tip wouldn't add a step, and skipping them costs nothing.
11. **Talk about the strategy, not the person.** Advice can sound like "you've been doing it wrong",
    and shame is what Fuzz exists to avoid. *Test:* each line reads fine to someone who is tired,
    undiagnosed or already knows all this.
12. **Fuzz introduces himself by working.** A tour spends the user's early interest and proves
    nothing. The intro is always calm, with no flashes or gags, and the normal lively default starts
    after it. *Test:* someone can skip every word and still know Fuzz takes work off their plate, because step 5
    shows it.
13. **Settings arrive as cards, when they'd pay off.** A settings tour means decisions with no
    experience to base them on. *Test:* each question either changes something on screen or tells the
    user what Fuzz may now do.

Everything comes from Fuzz, in his tone, and Calm mode is respected, as `PRODUCT.md` already requires.

These principles come from common ADHD traits and the code, not from testing. There are no real users
yet, so treat them as hypotheses until someone with ADHD tries the flow.

## What needed building (the proposed flow)

Built 2026-11-26 unless the last column says otherwise. Anything that differs from the docs is under [Where the build differs from the docs](#where-the-build-differs-from-the-docs).

| Need | Before | Work (and what became of it) |
| --- | --- | --- |
| Fuzz's Triage time task | Nothing; the 20-minute check-in is the nearest | A first task Fuzz owns, explained as Triage time, ending in a recurring event or a repeating calendar file. **Built** (`core/fuzz/triage_time.py`) |
| Calendar check branch | The kickoff task asks per source | A calendar-only check, shown only when access is missing. **Built** (5a) |
| Dump mode | The New task box takes one task | A toggle on N, a splitter, a review list, and a "kept as a note" path. **Built** on Dump mode ([dump-mode.md](dump-mode.md)): in the sitting the split is started with review, so it waits for the review list before anything is made |
| Get-to-know-you cards (step 7) | Setup cards carry output folder and colour theme only | Two question cards (what gets in your way; how Fuzz should write), the theme card moved earlier, and a way to keep unanswered ones from delaying step 8. **Built**; the answers are stored but nothing reads them yet |
| "What you can do with a task" (step 7) | The tour covers the Guide, not the action row | One card in Fuzz's words, drawn from the action row in `docs/card-actions.md`. **Built** |
| Tour after the dump | The tour follows the first card | Move the step, and handle a dump with no tasks. **Built** |
| Pointers that say why | `spotlight()` and `pointerHTML()` in `js/onboarding.js` ring New and the Triage label, with a one-word pill | A target given by element and a caption (title, sentence, Fuzz face, bubble tail) instead of two hard-coded targets; see [Pointing at things](pointing.md). **Built** for the first sitting (`js/pointer.js`) |
| Tips without the fold | Each of the three first tips has "Why this helps" folded away | Drop the fold. Each tip is one line from Fuzz that says how it helps. **Built** |
| Later and Book time offered by Fuzz's judgment | Offered on the card, always | A rule for when a card suits each, and a pointer the first time. **Built** as a heuristic, after the sitting (`OFFERS` in `js/reveal.js`); hidden during it (`CardActions.hiding`) |
| First dump cards chosen to fit what's taught | The first card is the one the user captured | A rule for ordering the first cards, so Assign or Tell Fuzz is the natural move and Later or Book time isn't shown yet. **Built** (`firstCard`) |

## Order of work

The first sitting is built: the tone guide, the one-paste bootstrap, the form with install and repair, the intro and tips, Triage
time, Dump mode, the get-to-know-you cards, the Guide tour, the sources task, setup cards and later tips. Next, in this order:

1. Try it with someone who has ADHD. Every number in it (how long the wait is, whether two or three cards is right) is a guess.
2. Build the rest of the [slow reveal](slow-reveal.md): only eight practices go through the offers mechanism; the rest reach the user through the existing session, cards and tips.
3. Make something read the two get-to-know-you answers (see below).

## As built

The first sitting, in order. Steps 1 and 2 set up Safe, 3 to 5 are Decide, 6 to 8 are Get it out, and 9 to 11 are Let Fuzz carry it
([the arc](onboarding-flow.md#the-arc)). The order is one list, `STEPS` in `core/fuzz/sitting.py`, and the step isn't stored: the core
works it out from what has happened (the first step still pending) and from the acks the page sends for the steps where Fuzz only talks
(`PUT /onboarding {ack}`; sending `step` is refused). So closing the page anywhere resumes at that step, and Undo rewinds it. See
[the architecture review](onboarding-architecture.md#status). A file an earlier build saved with a cursor is turned into acks once
(`capture` is `dump`, `card` is `cards`, `checkin` is `tour`).

| # | id | Where | What happens |
| --- | --- | --- | --- |
| 1 | `intro` | `#/welcome` | Fuzz says who he is, and the promise: "Nothing goes out without your yes. What you do in Fuzz, you can undo." |
| 2 | `form` | `#/welcome` | Name and app; installs or repairs Fuzz in the app |
| 3 | `ask` | `#/welcome`, then New | "Let's start with a simple task." New is ringed ("Ask me for something"); it opens with "Find 20 minutes for my daily triage" in the box, Hand it over ringed, and no Dump mode. Handing it over (`POST /onboarding/triage-time {text}`) makes the Triage time task, yours, titled as you wrote it. Anything else you write is an ordinary task, and Fuzz makes the Triage time task himself |
| 4 | `hours` | the Guide, then Triage | The way to Triage is the Guide: Start ringed with Triage picked ("Start opens Triage"; else the Triage row first, "Triage is first"). The hours card ("When do you work?") comes before the Triage time card waiting there, and Fuzz walks its parts once (`hourstour`): **The question**, **Why I'm asking**, **What I'd do** (the first answer, one key) and **Your other answers** (skipping is one). Answering or skipping goes on, and re-times the Triage time card |
| 5 | `triage_time` | Triage | Your ask, back with three times that fit your hours as the card's answers, the one Fuzz would pick first ("I found a few times"). The first time is ringed: "Pick a time". Later and Book time aren't shown. Choosing a time, or handing it over (his pick), is the yes. Any other way of deciding the card (Done, Park…) is a no, and the sitting goes on without it |
| 5a | `calendar` | `#/welcome` | Only with no calendar tool: "Can I use your calendar?" Yes runs the app's discovery and allows one create-event tool; a calendar file is the other button |
| 5 | `booked` | `#/welcome` | "Done." 20 minutes, every working day. Undo is ringed: "Changed your mind? Undo is up here. It puts it back, until it reaches your calendar." Undo takes back the task, the slots and the calendar drafts in one command, and is refused once the sender has added the event |
| 6 | `dump` | `#/welcome`, then New | New is ringed ("Anything on your mind"), then Dump mode's toggle ("Got a lot?"). The box starts empty |
| 6 | `review` | `#/capture` | Fuzz's split waits for the user's check; the split is kept if the page is closed |
| 7 | `wait` | the Guide, then Triage (demo: `#/welcome`, then the Guide) | The way to Triage is the Guide again (the demo rings the Fuzz link first: "The Guide is home"). There is no button that skips the Guide. Then, while Fuzz works on the dump: what gets in your way and a colour theme. What you can do with a task is a bubble on the first dump card's buttons, the last stop of its walk. Each is skippable (Esc). With no app to look into the dump, this step doesn't happen |
| 8 | `first_cards` | Triage | The first dump card is one where handing it over is natural. Fuzz walks only what a task card adds, once (`cardtour`): **What I did**, **I'll do this**, **Details**. The demo, with no hours card, walks all five parts. Deciding the card goes on |
| 9 | `tour` | `#/guide` | A bubble beside each part of the Guide, with no count. Three parts (Something else, New task, the menu): Triage was taught on the way in at step 4 |
| 10 | `sources` | Triage | Fuzz's "Let me find your asks" is first. Handing it over starts him asking the app what it can reach (Triage says so while he does), then one permission card per source comes to Triage. The step ends when the task is done, handed back or put off, never while he's still asking (a run stuck for five minutes doesn't trap it) |
| 11 | `done` | `#/guide` | "That's you set up. Whenever you come back, start here, on the Guide." The tour's last stop has already shown the way back (Fuzz, top left) No setup debt |

- **Steps 3, 5 and 5a (`core/fuzz/triage_time.py`, `actions.ask_triage_time`).** The task is made once (`POST /onboarding/triage-time {text}`
  at step 3, tagged `triage_time`, kept off the executor), 20 minutes. Its times (`options`, the card's quick answers) come from working
  hours: first the one Fuzz would pick, 60% of the way through the day, to the half hour, never at the start (8:00 to 18:30 gives 2:30 pm),
  or 3 pm on weekdays with no fixed hours; then one about two hours in, and one half an hour before the last start. `PUT /hours` re-times
  them while the card waits (`retime`); a booked time is never moved. Choosing one (`answer_card quick`) or Assign (his pick, or
  `task_action assign`) is one command: with a calendar tool the next two weeks of Triage slots become approved `calendar_hold` drafts (the rhythm's slots, so the
  weekly top-up keeps going) and the task is done. Without one the task waits, queued, so the `calendar` step is pending, and the page asks. `POST
  /onboarding/triage-time {mode: calendar | file}` answers it. A calendar file is one event that repeats on weekdays
  (`Ics.forSlots`), opening `#/triage?until=HH:MM`.
- **Step 6 (`core/fuzz/dump.py`, `js/view-capture.js`).** Dump mode ([dump-mode.md](dump-mode.md)): its switch is on by default while
  onboarding. Switched off, a task typed on New is a dump of one and goes on to the wait. Sort it out starts the split with review
  (`POST /dumps {review: true}`), which makes this dump the sitting's (`onboarding.note_dump`); the `review` step is pending while the
  dump is splitting, ready, failed, or undone. The review list shows the groups (tasks, for later, notes, already done); items can be
  retitled, regrouped or unticked. Keep these is `POST /dumps/<id>/commit {accept, changes}`, one command, so Undo takes the whole dump
  back ("Sorted your dump") and the list comes back for review. Tasks go to Fuzz first when gathering is on, a later item is parked, a
  note or a done item is kept with the dump. Edit my words is `DELETE /dumps/<id>`; a failed split offers Keep it as one task
  (`/one_task`). At step 3 the switch isn't there.
- **Step 7 (`know_card`).** The colour theme card. What gets in your way (starting, remembering, too many things, interrupted) is a task in
  Triage, made when the app is set up. `style` (short or fuller, plain or warm) is held back until drafts use it. A skipped card ("Not now") isn't asked again here and
  comes back once, as a setup card after the sitting. What you can do with a task is the last stop of the first dump card's walk (`DECIDE`
  in `js/onboarding.js`), not a card.
- **Step 8.** `firstCard()` prefers a card that isn't big, isn't booked-time, isn't waiting on someone, isn't a result and isn't due.
- **Pointers (`desired` in `js/onboarding.js`, drawn by `js/pointer.js`).** One ring at a time on the element the user needs, found by selector (Assign
  `.card .ca-lead-btn[data-act="assign"]`, Undo `#undobtn`, New `.nav-cta`/`#fab`, Dump `#cap-dumpmode`, the action row `.card .card-actions`).
  The bubble is Fuzz's face (dropped over his own card), title and a line, with its tail at the target. A missing target is no ring. The
  ring clears when the target is used or the card changes. Nothing animates in Calm mode or under reduced motion.
- **Later and Book time (`CardActions.hiding`).** Not shown from step 4 to 10. After the sitting, the first time a card suits one, Fuzz
  points at it (a big card suits Book time, one waiting on someone suits Later), at most one idea a day, each offered once. This is the
  [slow reveal](slow-reveal.md)'s mechanism for these two.
- **Demo (no core).** The sitting is shorter (`DEMO` in `js/onboarding.js`): intro, one typed task, the wait page, its card, the Guide tour. No Triage time, no Dump
  mode, no sources.
- **The intro is calm**: Calm mode is on from the form to the end of the sitting, whatever the setting.
- **Where it lives.** `#/welcome` (`js/onboarding.js`) for the steps that are Fuzz talking, and the app's own screens for the steps that
  are doing. Progress isn't an event, so Undo never reverses a step. People with tasks already, or the old guided setup finished, skip it.
- **The form** highlights the app it finds and sets Fuzz up in it when picked, or when you go on with the default. Install and repair go
  through `POST /engine/clients/{client}/install|repair`, then the page waits for the server's `boot` id in `GET /health` to change (or a
  few quiet seconds where nothing restarts), checks the client and picks it with `PUT /engine`. A client that isn't there gets a link to
  get it, "I've installed it" to look again, and Try the demo.
- **Working hours** are the first card in Triage ("When do you work?"): your usual hours on weekdays, every day, no fixed hours, or
  Different hours for a picker. Esc keeps the usual hours for now. N stays off from the hours card until Triage time is booked.
- **Fuzz is there in full** on each onboarding page: the jointed body, greeting once and then resting. Calm and reduced motion keep just
  the resting pose.
- **The tour** (step `tour`) runs on the Guide: a bubble beside each part in turn, the part ringed, Next (Enter) and Skip the tour. Leaving
  the Guide hides it; coming back picks it up again.
- **Fuzz's own sources task, "Let me find your asks",** (`POST /onboarding/kickoff`, made at step 10, tagged `kickoff`) asks the app what it
  can reach, then one permission card per source, "Can I read Gmail?", reading only. Yes turns on that source's lookup tools; send tools are
  never asked about here. When every card is answered the task is done and the first read starts (Run now).
- **Setup cards** (output folder, what gets in your way, how you like Fuzz to write, colour theme; lookup only for anyone without the
  sources task) are drawn by Triage, with the core keeping the answers. One shows per visit, after a card is cleared, never on the visit the
  sitting ended. Not now always works (Escape), and a second Not now retires the card.
- **Later tips** are said by Fuzz, once each, a moment after the card they belong to arrives, and only if you're still on it. The Undo tip
  now says Undo takes back what you did in Fuzz, not something already sent.
- **Settings** (`#/settings`, `js/view-settings.js`, the gear in the header; Escape or Back returns to the page it was opened from)
  replaces the four-step wizard with six rooms, one on screen at a time, each with its own link: Your day (`#/settings/day`), What I
  can do (`do`), What I know about you (`know`), How I look (`look`), Under the hood (`hood`) and Help (`help`, with the tips and Show me
  around again). On a phone the list of rooms comes first. In the demo there's only How I look, Under the hood and Help.
- **Tests.** `core/tests/test_first_sitting.py` (Triage time, Dump mode, the cards, saved steps; Undo takes all of Triage time back),
  `tests/ui/first-sitting.test.mjs` (the whole sitting in a browser against a real core, a no-op `claude`, both calendar paths, no dump
  tasks, the wait, Undo, reduced motion; closing and reopening at each step) and `tests/ui/onboarding.test.mjs` (the demo's shorter
  sitting, the pointer, the offers).

Not built yet:

- **Send tools when the first draft is approved.** Approving still works as before; the sender hands a draft back when no send tools are
  allowed. The guided setup in Settings picks them.
- **Identity from a connector.** Other emails and Slack IDs are no longer asked up front, but nothing reads them from a connector yet, so
  they still come from Settings › What I know about you or `fuzz me add`.
- **The rest of the slow reveal,** and the pointers for it: park, series, look-back, Dump again on an empty queue.
- **A rapid-fire Dump variant, and the executor doing the split** (see below).
- **Trying it with someone who has ADHD.** No one has tried the flow, and the tip wording hasn't been tried with real users.

### The first read

The first read uses Run now. Scheduled reading stops outside working hours, so someone setting up on a Saturday
would otherwise see nothing until Monday.

### When the app isn't ready

Fuzz can only use a client that passes its check, and install has to finish before the first task. So
choosing an app has three outcomes:

- **Ready:** Fuzz carries on.
- **Installed but has a problem:** Fuzz repairs it, or says what to do.
- **Neither yet:** Fuzz gives a link to get one and offers Demo data, so the user isn't stuck.

### Interruptions

Closing the page at any step keeps everything. Coming back resumes at the same step. Anyone can skip
the intro, and people who have already set up never see it. Settings has **Show me around again**, for
the intro and the tips.

## Where the build differs from the docs

Nothing here was changed silently. Each is a decision, or a limit.

1. **The review is the sitting's only.** On the New task box Sort it out makes the tasks at once ([dump-mode.md](dump-mode.md));
   in the first sitting the split waits for the review list, because step 6 is where Fuzz shows that you check his work.
2. **Dump mode needs a core.** The demo has no toggle. The demo keeps the single-task capture.
3. **Triage time is two weeks of calendar holds, not one recurring event,** when Fuzz adds it himself: a `calendar_hold` draft has no
   recurrence. It's the rhythm's Triage slot, and the weekly top-up keeps it going: one card a week, Triage slots only, even if the Focus
   time question was never answered (`rhythm.propose`; before this, nothing was added after the first two weeks). The calendar file is one
   repeating event, as the docs say, so it needs no top-up.
4. **5a allows one tool: create an event.** It's a send permission, asked on its own card, found by the app's discovery run. If none is
   found Fuzz says so and offers the file. [The settings table](#settings) still says send tools are never pre-ticked: this one is ticked
   only by the answer to that card.
5. **The raw dump is kept,** as [dump-mode.md](dump-mode.md) decided: in the `dumps` table, local, never shown yet. Edit my words
   deletes it.
6. **Notes stay with the dump; later items are parked tasks** (dump.py). Later items come back through the parked review.
7. **Part 2's pointer is on the first dump card's action row,** not on a card at step 7: at step 7 there's no card to point at (rule 6). So
   it comes at step 8, once. [Pointing open question 2](pointing.md#open-questions-for-pointing): Tell Fuzz (E) has no pointer of its own in
   the first sitting; the part 2 card says it and the row pointer covers it. The Triage label pointer is on the demo's wait page only.
8. **Step 8 ends after the first decision.** The docs say "decide small, one card at a time", without a number.
9. **The tour keeps its own bubble.** The Guide parts aren't converted to Fuzz's pointer, and "Start here tomorrow" isn't used. Its "1 of 4"
   count is gone: it read as progress.
10. **Only one of the two get-to-know-you answers is used.** `answers.blocker` decides which of Later and Book time Fuzz offers first
    when both suit a card (remembering: Later; anything else: Book time). `answers.style` is kept (also as `me.writing`) and nothing reads it:
    drafts don't use it yet, and the card says so ("Drafts don't use it yet, so tell me what to change when I write one"). Making the executor
    read it needs a change to the executor skill, which is installed as a copy and versioned.
11. **The slow reveal is the mechanism, and eight practices, with one idea a day and graduation.** One idea a day, offered once, retired quietly, triggered by the card, for Later,
    Book time and Dump mode on a clear Triage. All 17 practices are in the Settings reference; eight go through the offers mechanism, the others reach the user through the existing session, cards and tips. "Graduation" (stop offering once the user does it unprompted) isn't built.
12. **Tone.** [Dump mode](dump-mode.md) suggested "a lot of people find it easier to think once it's out of their head". The tone guide
    forbids that wording, so Fuzz says what he does ("Put it all in. Don't sort it as you go. I'll do that."). The guide's rule 1 no longer
    mentions a folded "Why this helps".
13. **The 20-minute check-in is gone,** as the table said: its step, `GET/POST /onboarding/checkin` and `booking.checkin` are removed.
14. **The intro promise changed.** It said "everything has Undo"; Undo doesn't reach what has left Fuzz. It now says what you do in Fuzz can
    be undone, and the Undo tip says the same.
15. **Step 10 ends when the sources task is answered,** done, handed back or put off, so putting it off is never a trap. The docs don't
    say what ends it. While Fuzz is asking the app, Triage says so rather than showing nothing.
16. **Tone was audited:** every line added to `js/` and `core/fuzz/` was checked against the tone guide's word list and its one-"!" rule (none found), and read for first person, shortness and no counts.
    The dump-mode wording the guide forbids was replaced (see 12).
16b. **Step 5 has a way out the docs don't mention:** deciding the Triage time card any way but choosing a time or handing it over (Done,
    Park, Work in Claude) goes on to step 6 with an "Okay." Triage time isn't booked, and nothing asks again.
17. **Undo's reach.** Undo takes back the task, the slots and the calendar drafts in one command, so for a calendar file it always works.
    Once the sender has added the event to the calendar, Undo is refused ("Fuzz has already worked on this since"), which is why the
    pointer says "until it reaches your calendar". A core test covers it (`test_undo_cant_take_back_what_has_reached_the_calendar`).
18. **5a's permission outlives the one event.** "Yes, use my calendar" allows a create-event tool in `send.tools`, so later holds can be
    sent too. They still ask first (a card each, or a weekly card) unless the user later chooses Always allow, and the 5a card says so.
19. **The UI tests changed how they run.** `npm test` runs four files at a time (`--test-concurrency=4`) and only one throwaway core at a
    time (`tests/ui/core-lock.mjs`, used by `live`, `series` and `first-sitting`). With every file at once, the files that start a core
    starved each other and timed out.
20. **Offers tested one by one:** Book time, Dump mode, Work in Claude and Decide at a fixed time have a test each; the Start small and Let it go
    offers share the same code but have none of their own (the demo has no card in the right state to show them).
20b. **Not tested against the real thing:** an executor run for the dump (the live tests stand in for it with `tools.finish_gathering`, and a
    `claude` that does nothing), and the app's discovery behind 5a's Yes (stubbed with `page.route`). The demo's shorter sitting is tested end
    to end, except that a task typed in the demo doesn't survive a reload (the demo's data never does).
21. **A fix outside the sitting:** `voice_evals.voice_compare` called `draft_evals._engine`, which an earlier refactor removed, so
    `test_voice_compare` failed. It now calls `evals.engine`. The core suite is clean (1079 tests).
22. **The starter is the ask for Triage time (step 3, revised 2026-11-30):** it first went in the dump step's box as "Help me find a time
    for a regular check-in"; testing moved it to its own step, as "Find 20 minutes for my daily triage", and the user's ask replaced Fuzz's
    own Triage time task. Fuzz answers it at once from working hours, with no executor run, so step 3 can't stall. Other words in the box
    are captured as an ordinary task, and Fuzz makes the Triage time task himself.
23. **Triage is reached from the Guide (steps 4 and 7, on feedback 2026-11-30):** the wait page used to have an Open Triage button, and the
    live sitting went straight to Triage. Now the Guide is always the way there: Triage picked, Start ringed. Step 4 is the first time.
24. **A card's parts are walked on the hours card (step 4, revised 2026-11-30):** the walk first ran on the first dump card, which replaced
    the single ring on the action row ("One choice per card"). Testing moved the shared parts (the question, why, Fuzz's best guess, the
    other answers) to the hours card, the first card the user sees. The first dump card walks only what a task card adds. The demo has no
    hours card, so its first card still walks all five parts.
24b. **The three guilt-free tips are no longer a step (2026-11-30):** what they said is in the pointers, at the moment each applies.
24c. **Triage time is 20 minutes, with a few times to choose (2026-11-30):** it was one time, 30 minutes, on Fuzz's own task.
24d. **From the storyboard review (2026-12-01):** step 3 says why a fixed time helps and that New is for what the apps won't find; step 4's
    Guide line says what Triage is (`Onboard.guideLine`, in place of the Guide's everyday line); the Triage time card shows each time as a
    numbered button (`ttime`); "How do you like me to write?" is held back; "Every card is one choice" is a bubble on the first dump card's
    buttons, and Fuzz's line there is about that card (it used to keep "Reading the thread for…"); the wait's empty Triage has New task; the
    Guide tour names Series and ends on the way back to the Guide (Fuzz, top left); the first check-in ever, in the sitting or after, has a
    bubble on its answers saying what each does (`checkintour`); and the closing line no longer says "first sitting".
24e. **From storyboard round two (2026-12-01):** "What usually gets in your way?" is a task of Fuzz's in Triage
    (`gets_in_the_way`, `onboarding.make_blocker`), made when the app is set up, with its four answers as numbered buttons;
    an answer is kept (`answers.blocker`, `me.gets_in_the_way`) and clears it, and Done clears it with no answer. It is no
    longer a get-to-know-you card, so the wait shows only the colour card, then that task. Step 6 has a way out, "Nothing
    right now" (the `nodump` fact), which goes on to the Guide tour. Working hours skipped in the sitting come back once,
    first, as a setup card, and the hours walk says so. The wait's Guide line sends you to Triage. The tour's last stop
    rings the Guide link (`#where`), not the logo.
25. **Debugging tools, not in the docs:** `fuzz serve --debug-clock` (`core/fuzz/debug_clock.py`, `js/debug-clock.js`) adds a small pill to the page. It
    moves the clock forward to try the slow reveal (docs/slow-reveal.md), and its **Onboarding step** menu jumps to any step of the first
    sitting so each can be iterated on (`core/fuzz/debug_steps.py`, `POST /debug/onboarding {step}`; the menu's list is
    `GET /debug/onboarding/steps`, which marks the step you're at and greys out, with why, the steps this store passes over:
    the wait with no app, the calendar question with a calendar tool or once Triage time is booked). After a jump the page always
    says where it landed. A jump walks the real steps, doing what completes each (`COMPLETE`) until it is at the one asked for, and a
    step that doesn't apply in that world is reported in `notes` with the step that came instead. It makes only what is missing, so it never piles tasks up and never deletes one: a name and app, working hours (9 to 5:30, weekdays, from the question on),
    Fuzz's Triage time task (booked through a calendar file, since a throwaway store has no calendar tool), the split of a dump waiting for
    review, tasks made from a dump (waiting for Fuzz with an app set, looked into by step 8). The sitting's own memory starts over, in the core and
    in the browser, so every pointer and the first card's walk play again. Some things can't be rebuilt, and it says so in a line from Fuzz: Triage
    time can't be un-booked to see the calendar question again, and with no app set there's nothing for Fuzz to look into. Off unless
    `--debug-clock` is given; use a throwaway store.

