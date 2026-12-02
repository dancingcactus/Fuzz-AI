# Pointing at things (built for the first sitting)


Drafted 2026-11-25; built 2026-11-26 for the first sitting and for Later and Book time in the slow reveal (`js/pointer.js`,
told what to point at by `js/onboarding.js` during the sitting and `js/reveal.js` after it). Fuzz points at the control the user needs next, and says why it's worth using and what it saves them.
This document says what
is ringed and what the pointer says, for the first sitting and the slow reveal. Nothing here changes how the flow works.

## Rules

1. **Point only at what the user does next.** The ring means "touch this".
2. **One ring at a time.** The pointer has a short title and one or two sentences, under about 120 characters in all.
3. **The pointer says why and what it gives you,** in terms of what's gone: a decision, something to remember or carry.
   It follows [Saying how it helps](slow-reveal.md#saying-how-it-helps). It is not a name for the control.
4. **It comes from Fuzz.**
   - A small Fuzz face (the existing sprites) beside the title, in the mood of the moment.
   - A speech-bubble shape, with the tail toward the target.
   - First person: "me", "I'll". The title can be too.
   - No "Tip:" or "Fuzz says:" label. A label makes it read as the system talking about him.
   - Drop the face when the pointer would sit over his own card, so it doesn't crowd.
5. **The ring clears when the user acts,** or when the card changes. It never waits for a "got it".
6. **A missing target means no ring,** never a broken step. On a phone, New is the floating button.
7. **Nothing blinks.** The ring settles in once (under a second) and then stays still; in calm mode and under reduced motion it doesn't move at all. It used to pulse for as long as it was shown, which was distracting (changed 2026-11-30). The pointer also survives the page redrawing what it points at (a live update redraws the card or the Guide's rows): the bubble stays, the ring moves to the new element and doesn't settle again, and a target missing for a moment doesn't take the bubble away. Before, each redraw rebuilt the bubble and replayed the fade and the ring, which showed as an irregular flash. Nothing nags (`docs/nav-guide.md`).
8. **Never ring something that sends or deletes.** Assign is fine; Send is not.
9. **The step's card and the pointer don't repeat each other.** The card says what's happening; the pointer says why this
   control helps.

Wording is draft, for a pass against `docs/fuzz-tone.md`. Each line has to be true when it's said, so the behaviour it
promises has to exist first.

## Pointers in the first sitting

| Step | Highlight | Title | Pointer says |
| --- | --- | --- | --- |
| 1, 2 | Nothing. These are Fuzz talking and the form. | | |
| 3 | **New** | **Ask me for something** | New is where anything starts. I'll take it from there. |
| 3 | The **Capture** button: the starter is already in the box, so this is the first thing pointed at on New | **Hand it over** | Press this and I'll look into it. You'll see what I find in Triage. |
| 4 | **Start** on the Guide with Triage picked (or the **Triage** row if another is picked) | **Start opens Triage** (or **Triage is first**) | Decisions wait there, so you don't have to hold them in your head. |
| 4 | The hours card, one part at a time, in the Guide tour's bubble with Next and Skip (built 2026-11-30): the question, why, the first answer, the other answers | **The question**, **Why I'm asking**, **What I'd do**, **Your other answers** | Each card leads with the one thing to decide. Under it, why it matters. The first button is my best guess: press 1. The others are always there, and skipping is an answer too. |
| 5 | The **first time** on the Triage time card | **Pick a time** | It goes on your calendar at the same time every day, so you never have to decide when. |
| 5 | **Undo**, once it lands | **Changed your mind?** | Undo is up here. It puts it back, until it reaches your calendar. (Built with this wording: Undo is a menu, so "one tap" wasn't true, and it can't reach a sent event.) |
| 6 | **New** (the floating button on a phone) | **Anything on your mind** | Type it and it's out of your head, and I'll keep track of it. |
| 6 | The **Dump mode** toggle (the box starts empty), then **Sort it** once there are words | **Got a lot?**, then **Hand it over** | Put it all in one box. I'll sort it, so you don't have to sort while you write. |
| 7 | The **Fuzz** link, logo and name together (demo's wait page), then **Start** on the Guide with Triage picked | **The Guide is home**, then **Start opens Triage** (or **Triage is first**) | Click Fuzz here to open it. Triage is the first thing on it. Then: Decisions wait there, so you don't have to hold them in your head. |
| 8 | The first dump card, only what a task card adds (the hours card showed the rest): **What I did**, **I'll do this**, **Details**. The demo, with no hours card, walks all five parts | **What I did**, **I'll do this**, **Details** | This is what I found. My plan, in plain words. Where it came from, in case you want to check my work. |
| 8 | **Tell Fuzz** (E) | **Tell me anything** | Who it's really for, or what's changed. I'll update the card. (Open: stays in step 8, or moves to the slow reveal.) |
| 9 | Each part of the Guide, one at a time | **Start here tomorrow** | I've put the most important thing first, so you don't have to work out where to begin. |
| 10 | The permission card's **Allow** | Nothing; the card is already the focus | |
| 11 | Nothing | | |

Built as written for steps 3 to 7, except: step 7 part 2's ring is on the first dump card's action row at step 8 (there is no
card at step 7 to point at), step 8's Tell Fuzz pointer isn't built, the Triage label pointer is on the demo's wait page only, and the Guide
parts (step 9) keep the tour's own bubble. See [what differs](onboarding.md#where-the-build-differs-from-the-docs).

## Pointers in the slow reveal

Most practices need no ring: Fuzz acts and says one line from [Saying how it helps](slow-reveal.md#saying-how-it-helps). A ring is for when the
user has to find a control.

| Practice | Highlight | Title | Pointer says |
| --- | --- | --- | --- |
| Not now is an answer | **Later** on a card Fuzz thinks isn't ready | **Not now is an answer** | I'll bring it back, so you don't have to remember it. |
| Book it, don't queue it | **Book time** on a card Fuzz thinks needs a block | **Give it a moment** | It goes on your calendar, so it stops sitting in a pile. |
| Park a stray thought | The park control (T) | **Something pulled you away?** | Park it here. It's safe, and you keep your place. |
| Get it out of your head | The **Dump** toggle | **Anything still on your mind?** | Put it here and I'll sort it, so you can stop holding it. |
| See what Fuzz did | The card's details: the **Context**, **Done so far** and **Sources** tabs. The pointer rings the row of tabs, not one of them | **Want to see how I got here?** | Who's involved, where it came from and what I did are one tap away. Nothing's hidden. |
| Give big work a home | The series row, then **Next in …** | **These belong together** | I've kept them in one place. You focus on the work, not the planning. |
| Look back weekly | The look-back entry | **Here's your week** | What got done and what carried over is written down, so you can stop keeping score. |
| The rest (fixed time, good hours, start small, and so on) | Nothing | | The line from Fuzz does the work. |

**Later and Book time are offered on Fuzz's judgment of the card,** not on a count or a day. Built as a heuristic: a big card suits Book
time, one waiting on someone suits Later; at most one a day, each once. **See what Fuzz did is specified but not built** (agreed 2026-11-30
to build later): the first card Fuzz has looked into, offered once through the same daily gate, and retired when the user opens a tab
themselves. The selector for the tab row still has to be confirmed. The rest of this table isn't built.

## Open questions for pointing

Answered with a default on 2026-11-26.

1. **Does a pointer ever need no title?** The title-and-sentence shape is the default; a very short one may be a sentence only.
   *Default, built:* every pointer has a title.
2. **Step 8:** does Tell Fuzz stay in the first sitting, or move to the slow reveal with Later and Book time?
   *Default, built:* it has no pointer of its own in the first sitting. The part 2 card says it, and the action row pointer covers it.
3. **Does a pointer need a dimmed backdrop** anywhere? Step 7's action row and the Guide parts are the likeliest. Otherwise ring and bubble are enough.
   *Default, built:* no backdrop. Ring and bubble.
4. **Do all first-use pointers in the slow reveal stay,** or only the first of a kind? Every first use may read as a drill (onboarding principle 10).
   *Default, built:* the first of a kind, and one a day.
5. **The selectors are unconfirmed.** Confirmed and used now: Assign `.card .ca-lead-btn[data-act="assign"]`, Undo `#undobtn`, the Dump toggle
   `#cap-dumpmode`, the action row `.card .card-actions`, Book time `.card [data-act="book"]`, Later `.card [data-act="schedule"]`. Still to check: park
   and the Guide parts. (Before, only New (`.nav-cta`, `#fab`) and the Triage label (`#where`) are known to exist as
   stable targets. Assign, Undo, the Dump toggle, the action row, Book time, Later, park and the Guide parts each need
   checking before it's built.
