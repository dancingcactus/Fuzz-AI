# Things for someone: what's between you and a person, and your 1:1s

Status: requirements drafted and decided (2026-12-15). Storyboard rounds 1 and 2 reviewed the same day; after
round 2 the model moved from "a list per 1:1" to "things that belong to a person, which a 1:1 is one way to
raise". Round 3 came back all Right (2026-12-16). Slices 1 to 4 are built (see [As built](#as-built)). Each decision is
marked **Decided** where it was made.

## Goal

A lot of what lands on your plate is about one person. Some of it needs **saying** the next time you talk:
a heads-up for your manager, feedback for a report, a question for a peer. Some of it is a thing you owe
them, or a thing they owe you. Before Fuzz, the habit was a file per person, with a line added whenever
something came up.

Fuzz should keep that for you, per person. Adding a thing takes one action, from anywhere. A person's page
shows everything between you two at a glance, one line per thing, with a link to the details. When you
have a recurring 1:1 with them, Fuzz queues things up for it, brings them to you that morning, and
afterwards checks what was covered. Whether or not there's a 1:1, Fuzz watches Slack, email and meetings
for when a thing is done, and asks you to confirm.

**Decided (2026-12-15, after storyboard round 2): things belong to the person, not to the 1:1.** A thing
for Dana exists whether or not you meet Dana every week. The 1:1 is where Fuzz queues it up, not where it
lives.

## Vocabulary

- **Things for Dana**: everything between you and Dana that's still open. The heading on Dana's page.
- **To discuss**: a thing to say or ask. In code an `agenda_item` (it is the agenda for whenever you
  talk). Not "topic" or "ticket" (`docs/fuzz-tone.md`).
- **You owe Dana**: a task of yours, linked to Dana.
- **Waiting on Dana**: a Waiting on someone task, linked to Dana.
- **Your 1:1 with Dana**: the recurring meeting, when there is one. Without one, "next time you talk".
- On a card or task the link reads **"For Dana"**, and "For Dana · Thursday's 1:1" when a 1:1 is queued,
  like "Part of Northwind" and "From …".

## The three kinds

| | To discuss | You owe Dana | Waiting on Dana |
| --- | --- | --- | --- |
| Is | Something to say or ask | Something you do for her | Something she owes you |
| Record | Its own small record (below) | An ordinary task, with `person_id` | A Waiting on someone task, with `person_id` |
| Shows in Triage | No, except when it's due before the next talk (see 4) and on the morning of a 1:1 (see 5) | Yes, like any task | When it comes back, like any Waiting on someone |
| Done when | It's been talked about, or you let it go | You've done it | She's replied or delivered |

**Decided (2026-12-15): To discuss is its own record, not a kind of task.** A small `agenda_items` table,
written by events (`agenda.added`, `.edited`, `.reprioritized`, `.covered`, `.carried`, `.tasked`,
`.let_go`) so Undo and replay work like everywhere else. Each item has a `person_id`, and an optional
`task_id`, `series_id` and `source_ref` for its link. Items never show in the queue, the Lineup or the
progress bar, and the energy ordering (`docs/energy-and-priority.md`) doesn't see them. Saving a card to
discuss closes its task as "Saved for Dana" and links the two, and Undo reopens it.

**Decided (2026-12-15): owing and waiting are the tasks you already have.** They gain a `person_id`, and
nothing else about them changes. That's what puts them on the person's page and in the 1:1.

The kinds turn into one another: a talk can turn a thing to discuss into a task you owe her, or into
waiting on her (see 6). They stay linked both ways.

## Requirements

### 1. Who has things

- **Anyone who's a person entity** (`docs/memory-layers.md`) can have things, so names, aliases and "Which
  Nick is this?" already work. You meet a person's page the first time something goes on it.
- **A recurring 1:1** is a recurring meeting with exactly two attendees, you and them. Fuzz finds these on
  his own and links the meeting to the person. Things to discuss then get a date: the next 1:1.
- Without a 1:1 (a skip-level, a mentor, someone you see monthly) a thing has no date. It's "next time you
  talk".

### 2. Adding a thing, in one action

From every place you already put things:

- **New task field (N):** "for Dana: the reorg timeline" goes to discuss with Dana, not into the queue.
  "I owe Dana: …" makes a task linked to her; "waiting on Dana: …" makes a Waiting on someone task linked
  to her. Fuzz says where it went: "Saved for Dana, for Thursday's 1:1."
- **A Triage card:** **Save for Dana** as an action (under Done ▾ when it isn't the suggestion), with the
  people from the card first in its menu. The card leaves the queue; the task stays linked.
- **Dump mode:** Fuzz sorts "tell Priya about…", "ask my manager whether…" to discuss, and "send Priya the
  deck" as a task for Priya. The review step shows them like any other sorting.
- **Fuzz suggests it.** A card that is a thing to say rather than do, names someone, and isn't due before
  your next talk (or 1:1) gets a suggestion as the lead: "This can wait for Thursday's 1:1 with Dana." You
  still decide.
- **A task that names someone** gets linked to them without asking, and shows on their page. You can unlink it.
- **The person's page itself:** an add field at the top.

Every add has Undo, in the header.

### 3. One line, then the details

Each thing is one line you can scan:

- **A checkbox.** Tick it as you go, in the meeting or anywhere else. For a thing to discuss, ticked means
  covered; for a task, done. Undo, in the header, unticks it. (Storyboard round 2.)
- **A short title**, a few words, written by Fuzz from what you said or the card it came from. You can edit it.
- **Its place in the list** (see 4), and the Urgent label when it has one.
- **One link to the details**, when there are any: the email, Slack thread, doc, task or series it came
  from. A thin record: the link and the ask, never a copy of the message (`PRODUCT.md`).
- **An optional note**, folded away, for the line you'd want to say out loud.

Lines don't show how long they've waited or how many times they were carried over. There are no counts at
the top of the page.

### 4. Priority

**Decided (2026-12-15): To discuss is one ranked list, with an Urgent label.** No levels to choose between:
the order is the priority, and the top of the list is what you cover first. You owe and Waiting on keep the
ordering they have as tasks.

- **The rank.** Fuzz places a new thing where he thinks it belongs and says why in a few words ("it
  touches Thursday's launch"). You move it by dragging, or with keys, with Undo. Your order wins: Fuzz
  doesn't reorder things you placed.
- **The Urgent label** marks a thing that has to happen next time you talk. It is a tag, not a tier, and
  uses the same test as the Urgent category in Triage (`docs/energy-and-priority.md`), measured against the
  next 1:1 instead of today: something it links to is due before the 1:1 after this one, or the person
  asked you about it. You can add or take off the label by hand.
- **Urgent things sit at the top.** A thing that gets the label moves above the unlabelled ones, and Fuzz
  says so on the line ("Moved up: due before your next one"). Within the urgent group, and below it, the
  order is yours. Fuzz never moves a thing down without asking, and taking off the label leaves it where it is.
- The label shows as an icon and the word "Urgent", never colour alone. There is no red, and no count of
  urgent things.

**Urgent follows the due date, not the 1:1.** (Decided 2026-12-15.)

- The 1:1 day doesn't make anything Urgent in Triage. The pre-1:1 card (see 5) brings everything to you
  once, and the Urgent label only orders the list.
- A thing with a due date (its own, or one on the task, deliverable or series it links to) keeps it.
  Fuzz reads urgency from that date, the same way Triage does.
- **Due before the next talk.** If the date falls before the next 1:1 (or there's no 1:1 at all), waiting
  is too late. Fuzz raises one card in Triage, ahead of the date: "This is due Wednesday, and your 1:1 with
  Dana is Thursday." Its answers: **Message Dana about it** (a draft, sent only with your yes), **It's a
  task now**, or **Thursday is fine** (keeps it to discuss; Fuzz asks once). On its due date, that card
  follows the usual Urgent rules (`docs/energy-and-priority.md`).
- If the date moves, the label and the card follow it.

### 5. With a 1:1: before it

- On the day, one card in Triage: "Your 1:1 with Dana is at 2. Here's what's between you." It shows the
  three kinds: **To discuss** (reorder, add, let go), then **You owe Dana** and **Waiting on Dana**, the
  open ones only. It has **Looks good**. Nothing about the meeting is sent or changed.
- If nothing is open, no card.
- Fuzz may add things he knows about that aren't saved yet: what moved in a series you share, or a
  question Dana asked that has no answer. They show as suggestions you keep or skip, apart from what you saved.
- **During the 1:1** the person's page has a meeting view: the same lines, large, each with its checkbox.

### 6. With a 1:1: after it, Fuzz checks the recording and follows up

**Decided (2026-12-15): Fuzz follows up after every 1:1, and checks the recording first.**

**Checking the recording.** When the meeting ends and its transcript is ready, Fuzz reads it against the
things for Dana. It's one more source, read only with your yes, like email and chat
(`docs/memory-layers.md` already counts meeting transcripts as a source).

**Where it comes from (decided 2026-12-15): Google Meet.** Meet saves a 1:1's transcript (and its
recording, when there is one) to Google Drive and attaches them to the calendar event. Fuzz finds them
from the event of the 1:1 he already knows about, reads the transcript, and links to the recording for the
moment. A transcript that's in the store already, from the meeting transcripts source, counts the same.

For each thing, Fuzz decides:

| Fuzz finds | He pre-fills | And keeps |
| --- | --- | --- |
| You ticked it during the meeting | **Covered** (or **Done** for a task) | Your tick, plus the link to the moment if he finds one |
| It was talked about and settled | **Covered** | A link to the moment in the recording, and a line on what was said |
| It came up but wasn't settled | **Next time** | The link, and what's still open, as the line's note |
| Someone said they'd do something | **You owe Dana** (yours), or **Waiting on Dana** (theirs) | The link, and who said they'd do it |
| A task you owe her, and you said it's done | **Done** | The link |
| It didn't come up | **Next time** | Nothing new |

Thin records still hold: the link to the moment and Fuzz's one line, never a copy of the transcript.
When Fuzz isn't sure he says so on the line ("I think this came up at 14:20"), and leaves it at Next time.

**The follow-up card.** In the next Triage, one card goes down the things with Fuzz's answers already
filled in. You confirm all of them with **Looks right**. Each answer is a button with a ▾ that opens the
other choices, so changing one is visibly a tap (storyboard round 2):

- **Covered** (or **Done**): closed, kept in the history with its link.
- **Next time**: stays, in the same place.
- **You owe Dana**: becomes a task in your queue, or hand it to Fuzz, with the thing linked.
- **Waiting on Dana**: becomes a Waiting on someone task, linked.
- **Let it go**.

Nothing goes to Dana from this card.

**Recaps are a setting, off by default.** (Decided 2026-12-15, storyboard round 1.) With **Draft a recap
after each 1:1** turned on in Settings › What I can do, the card after the follow-up is a draft to Dana with what you
agreed, and it waits for your yes like any other draft. With it off, Fuzz doesn't offer one.

**Without a recording** (none was made, it isn't ready within a day, or you haven't given Fuzz that
source) the card comes anyway, pre-filled only from what you ticked, and says why in one line.

**Not now** on that card keeps everything as it was, for the next 1:1. A thing marked Next time more than
twice gets asked about once, the way stale cards are: "This has come up a few times. Still worth raising?"
(Keep raising it, or Let it go.)

### 7. Watching for done, with or without a 1:1

**Decided (2026-12-15, after storyboard round 2): watching is part of the product.** Fuzz watches the
sources you've said yes to (Slack, email, meeting transcripts) for when a thing for someone is done:

- **To discuss:** covered when he sees it raised and answered, in a 1:1 transcript, another meeting's
  transcript, or a thread with that person.
- **You owe Dana:** done when he sees you send or deliver the thing.
- **Waiting on Dana:** done when she replies or delivers. This is the existing Waiting on someone check,
  now also reading meetings.

He never closes a thing on his own. He pre-fills it for you to confirm, on one card in Triage per person
that can hold several ("Looks done with Dana"): each line says where he saw it ("You sent it in Slack on
Monday at 4:10.") with the link, and a **Done ▾** you can change, like the follow-up. **Looks right**
closes them; **Not now** leaves them open. Outside a 1:1 follow-up, these come at most once a day.

**Without a 1:1** Fuzz doesn't push. Things wait on the person's page, and you tick them there. Once a few
things to discuss have piled up, or one has waited a few weeks, he offers once to draft a message to that
person with them in it. The draft waits for your yes.

### 8. The person's page, the 1:1s page and the file

- **The person's page** (storyboard round 1, idea A) is where things live: **Things for Dana** in three
  sections (To discuss, You owe Dana, Waiting on Dana), each line with its checkbox, then a **History** of
  what was closed, newest first, grouped by 1:1 where there was one, each with its date and link.
- **Your 1:1s** (round 1, idea B) lists everyone you have things with, next 1:1 first and people with no
  1:1 last, with the top few things to discuss each, and opens their page.
- Fuzz writes the same thing as Markdown to the output folder, one file per person (`people/Dana Lee.md`),
  so the per-person file habit still works and shows under Artifacts. It isn't a screen in Fuzz (round 1
  dropped it). **Decided (2026-12-15): one-way for now.** The file says at the top that Fuzz writes it.

### 9. These are Triage cards

**Decided (2026-12-15, storyboard round 1).** Every card here (the suggestion, due before the next talk,
before the 1:1, asking to read the transcript, the follow-up, Fuzz thinks it's done, the stale question)
uses the standard action area (`docs/card-actions.md`): a full-width lead, then one row of up to three. A
press takes the card away: the next card comes up, Fuzz says in one line what happened, and Undo is in the
header (storyboard round 2: not in Fuzz's line). There is no confirmation card and no waiting screen. When
Fuzz reads a transcript, the next card comes up at once and the follow-up arrives as its own card when it's ready.

### 10. Privacy

Things for someone can hold feedback and personal things. They stay on your Mac with the rest of your
store. Fuzz reads a transcript, Slack or email only once you've said yes to that source, and keeps a link
and his one line, not the content. Fuzz doesn't share a person's things or send them to that person in
this version.

## Not in this version

- Sharing things with the other person. **Decided (2026-12-15): not yet.** The aim is a **shared
  document** you both work from, where they add things too. So keep each item able to round-trip: a stable
  id per line, and the title, rank, label and link as plain fields.
- Notes taken during the meeting, beyond the checkboxes. (Reading the transcript afterwards is in: see 6.)
- Team meetings and other recurring meetings with more than two people, as a place to queue things. Their
  transcripts still count when Fuzz watches for done (see 7).

## Teaching it

Where Fuzz first tells you about this (the first suggestion on a card, the first pre-1:1 card, the first
follow-up, asking to read transcripts, the first "looks like this is done") is a flow that teaches, so it
goes through a storyboard (`docs/storyboarding.md`) before it's built, not this doc.

## As built

**Slice 1 (2026-12-16): the record, the person's page and adding.** `core/fuzz/things.py`, `js/view-people.js`.

- `agenda_items` (projected, events `agenda.*`) holds To discuss; tasks gained `person_id`
  (`task.person_linked` / `task.person_unlinked`). Undo and replay work on both.
- 1:1s come from the calendar read: `report_calendar`'s `one_on_ones` (recurring, exactly two attendees),
  kept in `user_state.one_on_ones`. Without one, a thing is for "next time you talk".
- Adding (2): New task's "for Dana:", "I owe Dana:", "waiting on Dana:" (`POST /things`); **Save for Dana**
  under a card's Done ▾ for the people on the card (`POST /tasks/{id}/save_for`; the task closes as "Saved for
  Dana"); New task's + → Person "For Dana" links the task; the add field on the person's page.
- The line (3): checkbox (covered / done, Undo unticks), title, rank, Urgent label, one link, a folded note.
  The ⋯ menu: Urgent, Edit, You owe Dana, Waiting on Dana, Let it go.
- Priority (4): one ranked list; Urgent ones on top; move by drag or Alt+↑/↓; taking the label off leaves it
  in place. Urgent is worked out from a linked due date against the 1:1 after next, or set by you.
- Where it lives (8): `#/people` (Your 1:1s, in the Fuzz-head menu) and `#/people/{id}`, with History;
  `people/<Name>.md` in the output folder, one way.
- Tests: `core/tests/test_things.py`, `tests/ui/people.test.mjs`.

**Slice 2 (2026-12-16): the morning of the 1:1, and the meeting view (5).**

- Card kind `one_on_one` ("Your 1:1 with Dana is at 2. Here’s what’s between you."), raised by
  `things.raise_before_cards` from the scheduler tick: on the 1:1's day, before it starts, only when something is
  open with her, once per 1:1, at the front of the queue. It shows To discuss (ranked, Let go on each), an add
  field, You owe and Waiting on. It's put away (expired) once the 1:1 starts.
- Answers: **Looks good** ("Ready for 2. Nothing was sent to Dana. Tick things off as you go, if you like.",
  with a link to the meeting view), **Open it for the meeting**, **Not now** (to the back of the queue, still
  open). Undo reopens the card.
- The meeting view: `#/people/{id}?meeting=1`, also "Open for the meeting" on her page. The same lines, larger;
  ticking covers one and keeps it struck through, with "Covered: …".
- Tests: `BeforeTheOneOnOne` in `core/tests/test_things.py`; the third test in `tests/ui/people.test.mjs`.

**Slice 3 (2026-12-16): after the 1:1 (6).** `things.raise_after_cards`, `answer_ask`, `report_transcript`,
`answer_followup`, `answer_stale`.

- A 1:1 that has started goes on `user_state.one_on_ones_held` (also when the calendar read moves on to next
  week's before the tick sees it). The calendar read may now give `next_end`; without one a 1:1 is 30 minutes.
- Once it ends: with a yes, Fuzz reads; without one, card `one_on_one_ask` ("Can I read the transcripts of your
  1:1s?": **Yes, for my 1:1s** is a source grant `meet_transcripts:one_on_ones`, **Just this one**, **Not now**).
  Not now puts up the follow-up from your ticks at once and Fuzz doesn't ask again for 30 days (a choice made
  in the build: the frames didn't say how often to ask).
- Reading is the executor's: `whoami`'s `one_on_one_transcripts` (the things to read against, with refs) and
  the tool `report_one_on_one` (`found`: ref, outcome, one line, `at`, `link`, `unsure`; or `no_transcript`).
  The core never reads a transcript and keeps only the line and the link. Not ready within a day: the
  follow-up comes anyway, and says so.
- Card `one_on_one_followup` ("How it went with Dana"): each line with Fuzz's pick on a button with ▾ (Covered
  / Done, Next time, You owe, Waiting on, Let it go), what he heard and ▶ the moment. Unsure stays Next time.
  Without the transcript only your ticks are filled in: **Save**, and a line left unpicked stays for next time.
  **Looks right** applies them all in one Undo; **Not now** changes nothing. History shows the line and
  ▶ In the recording.
- A thing at Next time three times: card `thing_stale` ("This has come up a few times. Still worth raising?":
  Keep raising it, Let it go, Not sure yet).
- Settings › What I can do, **Meeting transcripts**: a row for Google Meet (the same grant; off revokes it). Another
  source, such as Zoom or a folder, would be another row with a grant of its own. The ask card
  points there, not at Settings › Sources as frame r1-ask had it, since that's where the switch is (frame
  x-settings).
- Tests: `AfterTheOneOnOne` in `core/tests/test_things.py`; the fourth test in `tests/ui/people.test.mjs`.

**Slice 4 (2026-12-16): watching for done (7).** `things.to_watch`, `report_done`, `answer_done`,
`raise_send_offers`, `answer_send`.

- The executor watches: `whoami`'s `things_to_watch` lists each person with something open (to discuss, you
  owe, waiting on), at most once a day per person, and not while a "Looks done" card for them waits or a 1:1 of
  theirs is being followed up. It answers with `report_things_done` (per thing: one line on what it saw,
  where, a link), once per person even when it saw nothing.
- Card `things_done`, "Looks done with Dana" ("For Dana · seen in Slack and email"): each line with where Fuzz
  saw it and the link, and **✓ Done ▾** (Done, Not yet, Let it go). **Looks right** closes them in one Undo (a
  thing to discuss is covered with that line and link); **Not now** leaves them all open. Not yet or Not now:
  the same evidence isn't brought back for two weeks.
- No 1:1: card `things_send`, "Send Jo what’s been waiting?", once per person, when three things to discuss
  have piled up or one has waited three weeks. **Draft a message to Jo** makes a task for Fuzz to draft it,
  which waits for your OK like any draft; **Not now** leaves them on the page.
- Fuzz doesn't start a run just to watch: it looks when the executor runs for other work.
- Tests: `WatchingForDone` in `core/tests/test_things.py`; the fifth test in `tests/ui/people.test.mjs`.

**Slice 5 (2026-12-17): due before the next talk (4).** `things.raise_due_cards`, `answer_due`.

- Card `thing_due`, raised from the tick for a thing to discuss whose date (its own, or its task's or
  deliverable's) falls before the next 1:1, or with no 1:1 at all, and is at most two days off. Its heading is the
  thing; Fuzz says "This is due Wednesday, and your 1:1 with Dana is Thursday." (no 1:1: "…and you don’t have a
  1:1 with Jo before then."); the card says what's due and "Waiting for Thursday would be too late."
- **Message Dana about it**: a task for Fuzz to draft a heads-up, which waits for your yes like any draft; the
  thing stays to discuss. **It’s a task now**: you owe Dana it, with the date (a thing saved from a task goes back
  to that task). **Thursday is fine** (no 1:1: Next time is fine): it stays at the top. One Undo for each.
- Fuzz asks once per date (`user_state.things_due_asked`). If the date moves, an open card goes, and a new one
  comes for the new date if it's still before the talk. On the date itself the card is Urgent in Triage, like a
  task due today (`priority.due_today`).
- Two days ahead is a choice made in the build: the frame showed Tuesday for Wednesday.
- Tests: `DueBeforeTheTalk` in `core/tests/test_things.py`; the sixth test in `tests/ui/people.test.mjs`.

**Slice 6 (2026-12-17): Fuzz suggests it (2).** `things.suggestion`, in `things.card_view`.

- The extractor marks an ask that's a thing to say to one person rather than do with `say_to`: `{person, kind:
  question | tell | feedback}` on its candidate (`signals.CANDIDATE`, `core/skills/fuzz-extract/SKILL.md`).
- A task card from that ask, an ordinary one in Triage, then leads with **Save for Dana** (key O), with Fuzz's
  line above it: "This can wait for Thursday’s 1:1 with Dana. It’s a question to ask, not something to do, and it
  isn’t due before then." No 1:1: "This can wait till you next talk with Jo. It’s something to tell, not to do."
  The rest of the card is the ordinary card's: Hand it to Fuzz, Book time, Done (with Let it go in its menu).
- It's worked out as the card is read: a task due before the next 1:1 (or with any date, and no 1:1) gets no
  suggestion, so a 1:1 that moves or a date added changes it.
- The first time, Fuzz says once (a later tip, `savefor` in `js/reveal.js`): "Things to say, not do, can wait
  till you talk. I’ll bring them to your 1:1." The frame's longer line ("I’ll keep them on Dana’s page and bring
  them to your 1:1") didn't fit the two-line bubble. With no 1:1: "…I’ll keep them on Jo’s page."
- Tests: `FuzzSuggestsIt` in `core/tests/test_things.py`; the seventh test in `tests/ui/people.test.mjs`.

**Slice 7 (2026-12-17): what Fuzz found, and reordering, on the 1:1 card (5).** `things.to_prep`,
`report_prep`, `answer_found`.

- Within 18 hours of a 1:1, `whoami` gives the executor `one_on_one_prep` (the person, and what's already open) and a
  run of its own once per 1:1 (`scheduler._prep_waiting`). It looks for up to three things worth raising that
  aren't saved, a question that person asked with no answer, or what moved in work you share, and answers with
  `report_one_on_one_prep` ({title, sub, link?, link_title?}), once, even with none.
- The morning card shows them apart, under "I also found this. Keep it if it’s worth raising.", each with where
  it was seen and its link, and **Keep** (saved to discuss, with the link) or **Skip**. One Undo each. They belong
  to that 1:1: the next one starts afresh. Something found alone is enough for the card (a choice made in the
  build: the spec's "nothing open, no card" didn't count them).
- To discuss on the card can be reordered as on the person's page: Alt+↑ / Alt+↓ on a line, or drag it.
- Tests: `FoundForTheOneOnOne` in `core/tests/test_things.py`; the eighth test in `tests/ui/people.test.mjs`.

**Slice 8 (2026-12-17): Dump mode sorts things for someone (2).** See [dump-mode.md](dump-mode.md), As built: "tell
Priya…" and "ask Dana whether…" go on their page to discuss, "send Priya the deck" is a task you owe Priya, "waiting on
Sam for…" one you're waiting on Sam for. One Undo takes the dump back. Tests: `DumpForSomeone` in
`core/tests/test_dump.py`; the fourth test in `tests/ui/dump-live.test.mjs`.

**Not built yet:** the recap draft and its setting (6), and the Watch for things being done switch in Settings ›
People (left out for now, 2026-12-17).

## Open questions

- Should Fuzz mention the recap setting once, on the first follow-up? (Flagged in round 2, no answer yet.)
- The meeting view (round 1, idea D) had no note in rounds 1 or 2; round 3 folds it into the person's page.
