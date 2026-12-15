# 1:1 lists: things to bring up with someone

Status: first draft of requirements (2026-12-15). Nothing built. Open questions are at the end, each with
a recommendation.

## Goal

A lot of what lands on your plate doesn't need doing now. It needs **saying**, the next time you sit
down with someone: a heads-up for your manager, feedback for a report, a question for a peer. Before
Fuzz, the habit was a file per person, with a line added whenever something came up.

Fuzz should keep that file for you. Adding to it takes one action, from anywhere. The list reads at a
glance, one line per thing, with a link to the details for when you need them. Each line has a priority,
so the time you have goes to what matters most.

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
- **Its priority** (see 4), as an icon and a word, never colour alone.
- **One link to the details**, when there are any: the email, Slack thread, doc, task or series it came
  from. A thin record: the link and the ask, never a copy of the message (`PRODUCT.md`).
- **An optional note**, folded away, for the line you'd want to say out loud.

Lines don't show how long they've waited or how many times they were carried over. There are no counts at
the top of the list.

### 4. Priority

Three levels, so choosing is fast:

| Level | Means | Default when |
| --- | --- | --- |
| **Must cover** | Has to happen in this 1:1 | Something is due before the one after, or they asked you about it |
| **Should cover** | Worth the time if there is any | Everything else Fuzz saves |
| **If there's time** | Nice to raise | A thought you parked for them, an FYI |

- Fuzz picks the level when it saves a thing, and says why in a few words ("due before your next one").
  You change it with one click or a key, with Undo.
- The list is sorted by level, then by the order you set by dragging, then oldest first.
- Fuzz can move a thing **up** on his own when something changes (a deadline lands before the 1:1), and
  says so on the line. He never moves one down without asking.

### 5. Before the 1:1

- On the day, one card in Triage: "Your 1:1 with Dana is at 2. Here's what's on the list." It shows the
  list, lets you reorder, add or let go of things, and has **Looks good**. Nothing about the meeting is
  sent or changed.
- If the list is empty, no card.
- Fuzz may add things he knows about that aren't on the list yet: things Dana is waiting on from you,
  things you're waiting on from Dana, and what moved in a series you share. They show as suggestions you
  keep or skip, apart from what you saved.

### 6. After the 1:1

When the meeting ends, a card (in the next Triage) goes down the list, one tap per thing:

- **Covered**: done, kept in the history.
- **Next time**: stays on the list for the next one, at the same level.
- **It's a task now**: becomes a task in your queue, or hand it to Fuzz, with the thing linked.
- **Let it go**.

**Not now** on that card keeps everything as it was, for the next 1:1. A thing marked Next time more than
twice gets asked about once, the way stale cards are: "This has come up a few times. Still worth raising?"
(Keep it, or Let it go.)

### 7. The person's page and the file

- Each list lives on the person's page: the list, then a **History** of what was covered, newest 1:1
  first, each with its date.
- Fuzz writes the same thing as Markdown to the output folder, one file per person
  (`1on1s/Dana Lee.md`), so the per-person file habit still works and shows under Artifacts. The file is
  written by Fuzz; editing it doesn't come back in (see open question 1).

### 8. Privacy

1:1 notes can hold feedback and personal things. They stay on your Mac with the rest of your store. Fuzz
doesn't share a list or send it to the other person in this version.

## Not in this version

- Sharing the list with the other person. **Decided (2026-12-15): not yet.** The aim is a **shared
  document** you both work from, where they add things too. So keep each item able to round-trip: a stable
  id per line, and the title, level and link as plain fields. Then a shared doc can be one more place the
  list is written to and read back from.
- Notes taken during the meeting, or reading a transcript to mark things covered.
- Team meetings and other recurring meetings with more than two people.

## Teaching it

Where Fuzz first tells you about 1:1 lists (the first suggestion on a card, the first pre-1:1 card) is a
flow that teaches, so it goes through a storyboard (`docs/storyboarding.md`) before it's built, not this doc.

## Open questions

1. **Should edits to the Markdown file come back into Fuzz?** That would let you keep working in the file
   the way you did before. Recommend one-way for now: two-way sync of a hand-edited file is a lot of work
   and easy to get wrong. The shared document will need two-way sync anyway, so this is
   best solved once, there.
2. **Is three levels the right scale?** The alternative is a plain ranked order you drag. Recommend three
   levels with drag inside each: fast to pick, and still ordered.
3. **Does Must cover count as Urgent in Triage** on the day of the 1:1? Recommend no: the pre-1:1 card
   already brings the list to you, once.
