---
name: storyboard
description: The default way to design, change or review any Fuzz flow that teaches the user. That covers onboarding, the first sitting, first-run screens, walks and tours, pointers and coach marks, slow-reveal offers and tips, check-in explanations, empty states that say what to do next, and tutorials or "teach the user how X works" in the app. Draw a flow diagram, capture every screen of a rough build, publish the frames for Right/Change markup, then turn the notes into a frame script, tests and the next round. Use it when asked to build, rework, review or "walk through" one of these flows, or when the user describes one in prose.
---

# Storyboard a teaching flow

Don't settle an onboarding or education flow in prose. Prose specs got built "correctly" and still came out
wrong. Make the screens the spec: build it rough, capture every frame, and let the person mark the frames up.

The full process, the frame script format and the capture pattern are in `docs/storyboarding.md`. Read it
before starting. In outline:

1. **Rough build** that clicks through end to end.
2. **Flow diagram**: a mermaid `stateDiagram-v2` taken from the code that orders the steps (for the first
   sitting, `STEPS` in `core/fuzz/sitting.py`), with each arrow labelled by what the user did.
3. **Capture** every frame on the main path and each branch, on a throwaway core with invented data and stub
   apps. Use `tests/ui/storyboard-capture.mjs` or copy its `snap()`/`walk()` shape. Keep the output out of git.
4. **Publish a review page** from `tests/ui/storyboard-page.html`, with the frames and diagram filled in. Read
   the artifacts `guide` first. Each frame gets Right or Change and a note, saved to the db collection `notes`.
   Give the person the link and ask them to mark it up.
5. **When they say they're done**, read `notes` and write a frame script entry for each Change (Screen / Fuzz
   says / User can / Done when / Not, with exact words). Ask only where a note leaves a real choice open.
6. **Build it**: code, flow doc and the tests that walk the flow.
7. **Recapture as a new artifact**: never republish over a marked-up round. Quote each earlier note in a
   Changed box with what was built.

For a one-line copy fix on a screen the person has already seen, skip the storyboard. Make the change and show
one screenshot.
