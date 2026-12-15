# 1:1 lists: things to bring up with someone

Status: requirements drafted and decided (2026-12-15). Nothing built. Storyboard round 1 reviewed the
same day; round 2 is up for review. Each decision is marked
**Decided** where it was made.

## Goal

A lot of what lands on your plate doesn't need doing now. It needs **saying**, the next time you sit
down with someone: a heads-up for your manager, feedback for a report, a question for a peer. Before
Fuzz, the habit was a file per person, with a line added whenever something came up.

Fuzz should keep that file for you. Adding to it takes one action, from anywhere. The list reads at a
glance, one line per thing, with a link to the details for when you need them. The list is in priority
order, and anything that can't wait is labelled, so the time you have goes to what matters most.

## Vocabulary

- **1:1 list**: the running list of things to bring up with one person. Internal name `agenda`.
- **A thing to bring up** in copy; an `agenda_item` in code. Not "topic" or "ticket" (`docs/fuzz-tone.md`).
- **Your 1:1 with Dana**: the recurring meeting the list is for. When there isn't one, "next time you
  talk to Dana".
- On a card or task the link reads **"For your 1:1 with Dana"**, like "Part of Northwind" and "From …".

## Where it sits

| | Task | Waiting on someone | Thing to bring up |
| --- | --- | --- | --- |
| Is | Something you or Fuzz does | Something someone else owes you | Something to say or ask in a conversation |
| Shows in Triage | Yes | When it comes back | No, only on the day of the 1:1 (see 5) |
| Done when | It's done | They reply | It's been covered, or you let it go |

A thing to bring up can come from a task, and covering one can make a task (see 6). They link both ways.

**Decided (2026-12-15): its own record, not a kind of task.** A small `agenda_items` table, written by
events (`agenda.added`, `.edited`, `.reprioritized`, `.covered`, `.carried`, `.tasked`, `.let_go`) so Undo
and replay work like everywhere else. Each item has a `person_id`, and an optional `task_id`, `series_id`
and `source_ref` for its link. Items never show in the queue, the Lineup or the progress bar, and the
energy ordering (`docs/energy-and-priority.md`) doesn't see them. Saving a card for a 1:1 closes its task
as "Saved for a 1:1" and links the two, and Undo reopens it.

## Requirements

### 1. Who has a list

- Anyone with a recurring 1:1 on your calendar: a recurring meeting with exactly two attendees, you and
  them. Fuzz finds these on his own and starts a list quietly. You meet it the first time something goes
  on it.
- You can start a list for anyone else (a skip-level, a mentor, someone you see monthly). Without a
  recurring meeting the list has no date; it's "next time you talk".
- A list belongs to a **person entity** (`docs/memory-layers.md`), so names, aliases and "Which Nick is
  this?" already work.

### 2. Adding a thing, in one action

From every place you already put things:

- **New task field (N):** "for Dana: the reorg timeline" or "1:1 Dana: …" goes on Dana's list, not the
  queue. Fuzz says where it went: "Saved for your 1:1 with Dana on Thursday."
- **A Triage card:** a new action under Done ▾, **Save for a 1:1 ▾**, with the people from the card first
  in its menu. The card leaves the queue; the task stays linked.
- **Dump mode:** Fuzz sorts "tell Priya about…", "ask my manager whether…" onto lists, and the review step
  shows them like any other sorting.
- **Fuzz suggests it.** A card that names someone you have a 1:1 with, isn't due before that 1:1, and is a
  thing to say rather than do, gets a pre-filled suggestion: "This can wait for Thursday's 1:1 with Dana."
  You still decide.
- **The list itself:** an add field at the top, like New task.

Every add has Undo.

### 3. One line, then the details

Each thing is one line you can scan:

- **A short title**, a few words, written by Fuzz from what you said or the card it came from. You can edit it.
- **Its place in the list** (see 4), and the Urgent label when it has one.
- **One link to the details**, when there are any: the email, Slack thread, doc, task or series it came
  from. A thin record: the link and the ask, never a copy of the message (`PRODUCT.md`).
- **An optional note**, folded away, for the line you'd want to say out loud.

Lines don't show how long they've waited or how many times they were carried over. There are no counts at
the top of the list.

### 4. Priority

**Decided (2026-12-15): one ranked list, with an Urgent label.** No levels to choose between: the order
is the priority, and the top of the list is what you cover first.

- **The rank.** Fuzz places a new thing where he thinks it belongs and says why in a few words ("it
  touches Thursday's launch"). You move it by dragging, or with keys, with Undo. Your order wins: Fuzz
  doesn't reorder things you placed.
- **The Urgent label** marks a thing that has to happen in this 1:1. It is a tag, not a tier, and uses
  the same test as the Urgent category in Triage (`docs/energy-and-priority.md`), measured against the 1:1
  instead of today: something it links to is due before the 1:1 after this one, or the person asked you
  about it. You can add or take off the label by hand.
- **Urgent things sit at the top.** A thing that gets the label moves above the unlabelled ones, and Fuzz
  says so on the line ("Moved up: due before your next one"). Within the urgent group, and below it, the
  order is yours. Fuzz never moves a thing down without asking, and taking off the label leaves it where it is.
- The label shows as an icon and the word "Urgent", never colour alone. There is no red, and no count of
  urgent things.

**Urgent follows the due date, not the 1:1.** (Decided 2026-12-15.)

- The 1:1 day doesn't make anything Urgent in Triage. The pre-1:1 card (see 5) brings the list to you
  once, and the Urgent label only orders the list.
- A thing with a due date (its own, or one on the task, deliverable or series it links to) keeps it.
  Fuzz reads urgency from that date, the same way Triage does.
- **Due before the 1:1.** If the date falls before the next 1:1, waiting for the meeting is too late. Fuzz
  raises one card in Triage, ahead of the date: "This is due Tuesday, and your 1:1 with Dana is Thursday."
  Its answers: **Message Dana about it** (a draft, sent only with your yes), **It's a task now**, or
  **Thursday is fine** (keeps it on the list; Fuzz asks once). On its due date, that card follows the usual
  Urgent rules (`docs/energy-and-priority.md`).
- If the date moves, the label and the card follow it.

### 5. Before the 1:1

- On the day, one card in Triage: "Your 1:1 with Dana is at 2. Here's what's on the list." It shows the
  list, lets you reorder, add or let go of things, and has **Looks good**. Nothing about the meeting is
  sent or changed.
- If the list is empty, no card.
- Fuzz may add things he knows about that aren't on the list yet: things Dana is waiting on from you,
  things you're waiting on from Dana, and what moved in a series you share. They show as suggestions you
  keep or skip, apart from what you saved.

### 6. After the 1:1: Fuzz checks the recording, then follows up

**Decided (2026-12-15): Fuzz follows up after every 1:1, and checks the recording first.**

**Checking the recording.** When the meeting ends and its recording or transcript is ready, Fuzz reads it
against the list. It's one more source, read only with your yes, like email and chat (`docs/memory-layers.md`
already counts meeting transcripts as a source).

**Where it comes from (decided 2026-12-15): Google Meet.** Meet saves a 1:1's transcript (and its
recording, when there is one) to Google Drive and attaches them to the calendar event. Fuzz finds them
from the event of the 1:1 he already knows about, reads the transcript, and links to the recording for the
moment. A transcript that's in the store already, from the meeting transcripts source, counts the same. For each thing on the list Fuzz decides:

| Fuzz finds | He pre-fills | And keeps |
| --- | --- | --- |
| It was talked about and settled | **Covered** | A link to the moment in the recording, and a line on what was said |
| It came up but wasn't settled | **Next time** | The link, and what's still open, as the line's note |
| It came up and someone said they'd do something | **It's a task now** (yours), or **Waiting on Dana** (theirs) | The link, and who said they'd do it |
| It didn't come up | **Next time** | Nothing new |

Thin records still hold: the link to the moment and Fuzz's one line, never a copy of the transcript.
When Fuzz isn't sure he says so on the line ("I think this came up at 14:20"), and leaves it at Next time.

**The follow-up card.** In the next Triage, one card goes down the list with Fuzz's answers already filled
in. You confirm all of them with **Looks right**, or change any one with a tap:

- **Covered**: done, kept in the history with its link.
- **Next time**: stays on the list for the next one, in the same place.
- **It's a task now**: becomes a task in your queue, or hand it to Fuzz, with the thing linked.
- **Waiting on Dana**: becomes a Waiting on someone task, linked.
- **Let it go**.

Nothing goes to Dana from this card.

**Recaps are a setting, off by default.** (Decided 2026-12-15, storyboard round 1.) With **Draft a recap
after each 1:1** turned on in Settings › 1:1s, the card after the follow-up is a draft to Dana with what you
agreed, and it waits for your yes like any other draft. With it off, Fuzz doesn't offer one.

**Without a recording** (none was made, it isn't ready within a day, or you haven't given Fuzz that
source) the card comes anyway, with nothing pre-filled, and says why in one line.

**Not now** on that card keeps everything as it was, for the next 1:1. A thing marked Next time more than
twice gets asked about once, the way stale cards are: "This has come up a few times. Still worth raising?"
(Keep it, or Let it go.)

### These are Triage cards

**Decided (2026-12-15, storyboard round 1).** Every 1:1 card (the suggestion, due before the 1:1, before the
1:1, asking to read the transcript, the follow-up, the stale question) uses the standard action area
(`docs/card-actions.md`): a full-width lead, then one row of up to three. A press takes the card away: the
next card comes up, Fuzz says in one line what happened, and Undo is in the header and in his line. There is
no confirmation card and no waiting screen. When Fuzz reads a transcript, the next card comes up at once and
the follow-up arrives as its own card when it's ready.

### 7. The person's page and the file

- Each list lives on the person's page: the list, then a **History** of what was covered, newest 1:1
  first, each with its date.
- A **Your 1:1s** page lists everyone you keep a list for, next 1:1 first, with the top few things each, and
  opens their page. (Storyboard round 1: the person's page and this listing were kept; showing the Markdown
  file as a screen was dropped.)
- Fuzz writes the same thing as Markdown to the output folder, one file per person
  (`1on1s/Dana Lee.md`), so the per-person file habit still works and shows under Artifacts. The file is
  written by Fuzz; editing it doesn't come back in. **Decided (2026-12-15): one-way for now.** Two-way sync
  is solved once, for the shared document (see "Not in this version"), and the file can use it then. The
  file says at the top that Fuzz writes it, so a change made there isn't silently lost.

### 8. Privacy

1:1 notes can hold feedback and personal things. They stay on your Mac with the rest of your store. Fuzz
reads a 1:1 recording only once you've said yes to that source, and keeps a link to it and his one line,
not the recording. Fuzz doesn't share a list or send it to the other person in this version.

## Not in this version

- Sharing the list with the other person. **Decided (2026-12-15): not yet.** The aim is a **shared
  document** you both work from, where they add things too. So keep each item able to round-trip: a stable
  id per line, and the title, rank, label and link as plain fields. Then a shared doc can be one more
  place the list is written to and read back from.
- Notes taken during the meeting. (Reading the recording afterwards is in: see 6.)
- Team meetings and other recurring meetings with more than two people.

## Teaching it

Where Fuzz first tells you about 1:1 lists (the first suggestion on a card, the first pre-1:1 card, the
first follow-up, and asking to read recordings) is a flow that teaches, so it goes through a storyboard
(`docs/storyboarding.md`) before it's built, not this doc.

## Open questions

None open. Decisions are marked **Decided** where they were made.
