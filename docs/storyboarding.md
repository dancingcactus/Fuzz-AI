# Storyboarding a flow

How we design and revise any flow that teaches: onboarding, the first sitting, walks and tours, pointers,
slow-reveal tips, check-in explanations, empty states that tell you what to do next. Anything where the user
learns how Fuzz works by going through it.

The short version: **don't settle the flow in prose. Build a rough version, capture every screen, and mark up the
frames.** The markup becomes a frame script and a test, and the next round is a fresh capture.

The first-sitting files named below (`core/fuzz/sitting.py`, `tests/ui/storyboard-capture.mjs`,
`stub-apps.mjs`, `core-lock.mjs`, the first-sitting tests, and items 24d and 24e in docs/onboarding.md) arrive
with PR #76.

## Why

Prose specs for onboarding kept getting built "correctly" and still being wrong. A paragraph like "Fuzz explains
Triage, then offers a time" leaves the exact words, the order of cards, what's ringed, which buttons show and
when the user can leave all open. Each of those got guessed, and the guesses only showed up once the person
clicked through. On 2026-12-01 we switched to reacting to the build: a storyboard of every screen in the
first sitting, marked Right or Change frame by frame. Two rounds closed more gaps than the earlier prose passes
(see docs/onboarding.md, items 24d and 24e).

## The loop

1. **Rough build.** Build the flow far enough to click through end to end. It doesn't need to be right yet; it
   needs to exist, because the screens are the spec we review.
2. **Flow diagram.** Draw the steps and branches as a mermaid `stateDiagram-v2`, taken from the code that orders
   the flow, not from the doc. For the first sitting that's `STEPS` in `core/fuzz/sitting.py`; label each arrow
   with what the user did ("picks a time, no calendar tool", "Undo"). Say under the diagram what isn't an arrow
   (e.g. "Skip the tour on any talking step goes straight to done").
3. **Capture.** A script walks the flow in a real browser and writes one screenshot per frame plus `frames.json`
   (see [Capture](#capture)). Walk the main path, then each branch the diagram shows.
4. **Review page.** Publish the frames as an artifact (see [The review page](#the-review-page)): the diagram on
   top, then one section per step with the frames for that step. The person marks each frame **Right** or
   **Change**, writes what it should be for each Change, and leaves an overall note. Notes save to the
   artifact's db as they type.
5. **Read the notes back.** When the person says they're done, read the `notes` collection
   (`db_list` on the artifact). Every Change becomes a frame script entry (below). Ask only about notes that
   leave a real choice open; offer the options and a recommendation.
6. **Build the round.** Change the code, update the flow doc (for onboarding, `docs/onboarding-flow.md` and the
   "As built" list in `docs/onboarding.md`) and the tests that walk the flow (`tests/ui/first-sitting.test.mjs`,
   `core/tests/test_sitting.py`). Note the round in the commit message ("from the storyboard review").
7. **Recapture as a new artifact.** Run the capture again and publish a **new** artifact for the round. Don't
   republish over the marked-up one: frames get added and removed, filenames renumber, and the old notes (keyed
   by filename) would land on the wrong screens. Link the earlier round from the new one's intro. On each frame
   that answers an earlier note, show a green **Changed** box that quotes the note and says what was built.
8. Repeat until a round comes back all Right, or with only notes the person chooses to leave for later.

## The frame script

The frame script is what a Change note turns into before any code changes. Write one entry per changed frame:

| Field | What it holds |
|---|---|
| **Screen** | Which screen and what's on it: the card, page or walk stop, and what's ringed |
| **Fuzz says** | The exact words, as they'll ship |
| **User can** | Every button and key that works here, and where each one goes |
| **Done when** | What moves the flow on, which is the step's exit condition in the code |
| **Not** | What this frame must not do or say, usually the thing the note complained about |

Exact words go in the script, not "something like". Where the note said "something like", write the words and
say they're our draft. The script entries go in the PR or commit body and drive the test assertions; the flow
doc gets the result.

## Capture

`tests/ui/storyboard-capture.mjs` captures the first sitting. It's a script you run by hand, not a test:

```sh
cd tests/ui && OUT=/some/dir node storyboard-capture.mjs   # → OUT/NN-name.jpg + OUT/frames.json
```

For a new flow, copy its shape:

- **A throwaway core** with invented data (`Sam`, `acme.example`), `embedder: hash`, and `stub-apps.mjs` in
  place of `claude`, so nothing reaches a real store or a real app. Take the core lock (`core-lock.mjs`).
- **`snap(c, page, flow, name, did)`** takes one frame. It waits for the pointer to settle, saves
  `NN-name.jpg` at 1280×820 with reduced motion, and records what's on screen: `step` (from the core),
  `did` (what the user just did, in their words), `pointer`, `pointsAt` (what's ringed), `bubble`, `walk`,
  `headings`, `buttons` and `copy` (all visible text). `did` is the caption, so write it as the user would:
  "Picked the first time", not "click quick-0".
- **`walk()`** takes one frame per stop of a part-by-part walk.
- **One `flow` per branch** (`main`, `no-calendar`, `declined`) so the page can tag branch frames.
- Drive the flow the way a person does (keys, buttons). Use the API only to skip ahead to a branch.
- When the test rig shows something a real user wouldn't see (the no-op app's handback, say), keep the frame
  and flag it on the page rather than hiding it.

Keep the captures and the page source out of git: a git-excluded folder in the worktree
(e.g. `.storyboard-tmp/round2/`) or the job's tmp dir. Frames are screenshots of invented data, but they
change every round and don't belong in history.

## The review page

Start from `tests/ui/storyboard-page.html`. Fill in:

- the `<title>`, the heading and the intro (which build, which commit, when captured, a link to the last round),
- the mermaid diagram,
- the frames: paste `frames.json` into the `data` script, and put the images in `frames/` next to the page,
- `STEPS`: one row per step, `[step id, number, label, goal per the doc, what they learn]`. Taking the goal and
  the lesson from the flow doc puts the intent beside the build, so a mismatch is visible,
- `FLOW`: tag text for each branch,
- `FLAGS`: frame id → a "Noticed" note, e.g. test-rig artifacts,
- `CHANGED` (round 2 on): frame id → `[the earlier note, what was built]`.

Publish it with the page and `frames/` together (`publish_files`). Read the artifacts guide first. Notes land
in the artifact's db, collection `notes`, one doc per frame id (`05-hours-guide`) plus `overall`:
`{verdict: "ok" | "change" | null, text, at}`. The page works without sign-in but can't save notes then, and
says so.

## When to use it

Use it by default for anything that teaches the user in the product: onboarding, first-run, walks, tours,
pointers, coach marks, slow-reveal offers, explanations on first use. If the request comes as prose ("Fuzz should
explain X, then Y"), build the rough version and capture it, rather than going back and forth on the wording in
chat.

Skip it for a one-line copy fix on a single screen the person has already seen. Make the change and show one
screenshot.
