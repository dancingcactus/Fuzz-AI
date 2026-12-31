# Onboarding: the flow

**Built 2026-11-26, revised 2026-11-30 from testing.** This is part of [onboarding](onboarding.md); what was built is under
[As built](onboarding.md#as-built), and where it differs from this document is under
[Where the build differs from the docs](onboarding.md#where-the-build-differs-from-the-docs). Related: [Dump mode](dump-mode.md), [the slow reveal](slow-reveal.md), [pointing at things](pointing.md).

The order lives in one place in the code, `STEPS` in `core/fuzz/sitting.py`. The table below lists its ids in the same order,
and a test (`core/tests/test_sitting.py`) fails if the two drift apart.

Drafted 2026-11-24 in conversation; open to iteration. It replaced the earlier flow. Everything here is a hypothesis, like the principles.

**What testing changed (2026-11-30).**

- The three guilt-free tips are no longer a step. What they said is now in the pointers, at the moment each one applies.
- The user asks for Triage time themselves, from New, with the starter already in the box. Fuzz no longer makes the task.
- Fuzz comes back with a few times to choose from, not one.
- The hours card is the first card in Triage, and it's the card that shows the parts of a card.
- Triage time is 20 minutes.

## The arc

The sitting teaches four ideas, in this order:

1. **Safe.** Nothing goes out without a yes, anything you do inside Fuzz can be undone, and missing a session loses nothing.
   Undo doesn't reach things that have left Fuzz, like a sent message, which is why nothing goes out without a yes
   (app principle 6 in `docs/principles.md`).
2. **Decide in one place.** Triage is where decisions happen, at a fixed time.
3. **Get it out of your head.** The dump.
4. **Let Fuzz carry it.** He works while you're away, and finds asks you'd otherwise have to remember.

Steps 1 and 2 set up Safe: the promise says it. Steps 3 to 5 are Decide: the first thing the user asks Fuzz for is a daily
time to decide things, and the hours card is an easy first win that costs nothing to get wrong. Steps 6 to 8 are Get it out,
and 9 to 11 are Let Fuzz carry it.

## Rules for the order

1. **Each step leaves the user with something done.** A calendar event once Triage time is booked, cards after the dump.
2. **Ask for access when it buys something on screen.** Calendar pays off at step 5. Email and IM don't until step 10.
3. **Optional things branch off and never block.** No calendar means a calendar file, not a dead end.
4. **Teach the action when the card needs it.** Step 3 teaches New. Step 4's hours card shows what every card is made of.
   Step 5 teaches choosing an answer and shows Undo in use. Later and Book time are offered in the slow reveal, the
   first time Fuzz thinks a card suits one. Until then the first cards are chosen so that only the actions already taught
   make sense.
5. **Stakes go up slowly.** A calendar event, then the user's own words, then reading their mail.

## The steps

| # | id | Step | Goal (what we achieve) | Practice (what they learn) |
| --- | --- | --- | --- | --- |
| 1 | `intro` | **Fuzz introduces himself**, with what's different about him and the trust promise. The difference is one line, from the principles: he shows his work, gives one decision at a time, and goes lighter on tired days | They can say what makes him different, and repeat what they agreed to | None. Fuzz works for you. Nothing goes out without a yes, and what you do inside Fuzz can be undone |
| 2 | `form` | **One paste, then the short form** (name, app). A line under the app question says Fuzz works best when that app is connected to the calendar, email and files | No stall points, and Fuzz is running | None. Onboarding principle 9: one paste, then the browser |
| 3 | `ask` | **Ask Fuzz for Triage time.** New opens with "Find 20 minutes for my daily triage" already in the box, which Fuzz introduces as "Let's start with a simple task". No Dump mode yet | The user's first ask, and Fuzz answers it | New is where anything starts. Ask, and Fuzz takes it from there |
| 4 | `hours` | **Working hours**, as the first card in Triage, reached from the Guide. Fuzz walks its parts one at a time | An easy first win, Fuzz can place a time, and the user knows how a card reads | Your time has edges, and Fuzz adapts to yours. Every card leads with one question, says why, and offers Fuzz's best guess first. Skipping is an answer |
| 5 | `triage_time` | **Pick a Triage time**: the user's ask comes back with a few times that fit their hours, the one Fuzz would pick first | A recurring event on their calendar, and the first trust moment | Decide at a fixed time and place; consistent beats optimal. Choose one of Fuzz's answers. Undo is shown in use (Undo works until the event reaches the calendar) |
| 5a | `calendar` | *Branch:* **calendar check**, only when there's no calendar access | Calendar works, or the calendar file | None. Access comes when it buys something |
| 5 | `booked` | **Triage time booked**, with Undo pointed at | They see it done, and that it can be taken back | Undo |
| 6 | `dump` | **New, in Dump mode** | The user's own content in Fuzz's hands | Get it out of your head. Don't sort while you dump. A small dump counts |
| 6 | `review` | **Check Fuzz's split** before anything is made | Nothing is made that they didn't see | Fuzz shows his work |
| 7 | `wait` | **The wait: Fuzz gets to know you, then what you can do with a task** | Don't lose them at the hand-off, and Fuzz learns what he can't read from a source | Check Triage instead of holding it in mind. Fuzz works while you're away. Every card is one choice. Hand it to Fuzz, or tell him anything about it |
| 8 | `first_cards` | **The first dump cards** | Their first real decisions | Decide small, one card at a time. Later and Book time come in the slow reveal, when Fuzz thinks a card suits one |
| 9 | `tour` | **The Guide, one part at a time** (three parts: Triage was taught on the way in at step 4) | They know where to start tomorrow | Start from the Guide, not from the pile |
| 10 | `sources` | **Sources: email, then IM** (Fuzz's "Let me find your asks" task) | Fuzz finds asks they'd have to remember | Don't be the memory. Each source is answered on its own |
| 11 | `done` | **Hand-over** | End on a start, with no setup debt | None. Setup cards and later tips take over |

## Notes on each step

- **The intro comes before the form.** The user meets Fuzz before being asked for anything.
- **The three tips are gone as a step.** "One queue, not a pile", "ask Fuzz to change things or hand a task back" and
  "missing a session loses nothing" are said by the pointers, at the moment each applies.
- **Step 3 replaces Fuzz's own Triage time task.** The user asks for it, so the first thing they hand over is something
  Fuzz can do at once, and it's theirs. Triage time becomes the triage habit slot in `docs/book-then-work.md`, which the user knows as Triage time: a recurring event, linking
  to `#/triage?until=HH:MM`. Without a calendar tool it's one calendar file with a weekday repeat (`js/ics.js`).
  If the user writes something else in the box, that's an ordinary task of theirs, and Fuzz makes the Triage time task
  himself, so the sitting goes on either way. Dump mode isn't offered here; it comes at step 6.
- **Step 4 comes before Triage time is booked,** because Fuzz needs working hours to pick times. The way to Triage is the
  Guide (Triage picked, then Start), so the habit starts at step 4, not step 7. The hours card is the first card the user
  sees, so it carries the walk through a card's parts, in five stops: the question, why Fuzz is asking, the answers
  (his best guess first), Tell Fuzz (E), and Not sure yet (S). The first dump card later shows only what a task card adds (what Fuzz did, his plan, the
  details).
- **Step 5's times** use working hours: the one Fuzz would pick (later in the working day, not at its start, since that's
  the likeliest place for their best hours), then one earlier and one later. Answering the hours card moves them to fit.
  The chosen time is kept fixed; moving it is the user's call.
- **Step 5a** asks for calendar only. It's skipped when access already exists, and falling back to the calendar file
  means a user who says no still finishes the step.
- **Step 6** is the first time the user hands Fuzz their own words. [Dump mode](dump-mode.md) is a toggle on the New task page (N), so
  there's no new screen. Fuzz asks for three things, not everything, with "add more any time". Nothing is committed
  until the user has seen Fuzz's split.
- **Step 7 is two parts, both in Triage, while Fuzz works on the dump.**
  - **Part 1, a few cards that help Fuzz get to know you.** Two or three, one tap each, in this order. Each is skippable
    (Esc), and answering counts as progress while skipping never counts against anyone. They are the setup-card kind:
    "Not now" comes back at most once, and nothing builds up. If the dump lands first, the unanswered ones wait and
    come back later as setup cards, so they never delay step 8.
    - **What usually gets in your way?** Starting, remembering, too many things at once, or being interrupted. Fuzz
      can't read this from any source. (Since 2026-12-01 it's a real task in Triage, made when the app is set up, not a
      card in the wait.) It sets which practices he offers first in the slow reveal (see its open
      question on who gets first offer).
    - *(Held back, 2026-12-01: **How do you like me to write?** waits until drafts use the answer. It comes back by adding
      `style` to `KNOW_CARDS` and `SETUP_CARDS` in `core/fuzz/onboarding.py`.)*
    - **Pick a look** (colour theme, with the live preview). It's the one with an effect on screen, so it's a small
      reward in the wait.
  - **Part 2, what you can do with a task.** Not a card of its own (since 2026-12-01): the last stop of the first dump
    card's walk, a bubble on its buttons. It says that **every card is one choice, and you can hand it to Fuzz**, and that **Tell
    Fuzz (E) lets you say anything about a card**. This is the action row (the standing row in `docs/card-actions.md`).
    **Later and Book time are not named here.** The first dump cards are chosen so only Assign and Tell Fuzz make sense,
    and Fuzz offers Later and Book time in the slow reveal, the first time he thinks a card suits one (see
    [Pointing at things](pointing.md)). The card says what you can do; the pointer on the row says why it helps (rule
    9), so neither repeats the other.
  - **Left out on purpose:** the "When do you usually get things done?" card, which stays in the slow reveal, after some
    real work; and any question that needs a source, like other email addresses or Slack IDs.
- **Step 8 controls which cards come first.** Fuzz puts forward cards where Assign or Tell Fuzz is the natural move, so
  the user isn't shown Later or Book time before they've been offered.
- **Step 8** may produce few cards, or none. If the dump has nothing to act on, Fuzz says what he did with it ("nothing
  needed doing, I've kept it") and goes on to step 9.
- **Step 9 comes after the first cards,** so the tour has something to point at.
- **Step 10 is the existing kickoff task,** so it needs no new mechanism. Email and IM are asked here, one permission
  card per source, reading only, after the dump has shown what Fuzz can carry.
- **"Not sure yet" on a permission question brings it back tomorrow.** Once every question is answered or put off, Fuzz starts
  reading with what was allowed, and the sitting goes on.
- **Output folder stays a setup card. Colour theme is in step 7** (part 1). A "Pick a look" card that's skipped comes
  back once as a setup card, like the other get-to-know-you cards. The "when do you get things done" card from
  `docs/book-then-work.md` is the first thing in the slow reveal, not the first sitting.

## Open questions

Answered with a default on 2026-11-26. Each stays a hypothesis.

1. **Step 7's wait** needs a real executor run for the dump. How long is it, and is two or three cards the right number?
   If the dump is back in seconds, part 1 is skipped and part 2 moves into step 8, on the first card.
   *Default, built:* two cards in part 1 (what gets in your way, a look; how Fuzz writes is held back), and part 2 is a bubble on the
   first dump card's buttons, wherever the wait ended. The length of a real run hasn't been
   measured, so three is a guess. A card skipped (Not now) never holds the dump up, and comes back once as a setup card.
2. **Which times does Fuzz offer for Triage time** when working hours are "no fixed hours", and which come first?
   *Default, built (2026-11-30):* three times. First the one he'd pick: 60% of the way through the day, to the half hour,
   never at the start (8:00 to 18:30 gives 2:30 pm), or 3 pm on weekdays with no fixed hours. Then one about two hours in,
   and one half an hour before the last start that still ends inside the day. Moving it later is the user's call.
