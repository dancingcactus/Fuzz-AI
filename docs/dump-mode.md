# Dump mode (built, first version)

Drafted 2026-11-24; built 2026-11-26 as a first version (see [what differs](onboarding.md#where-the-build-differs-from-the-docs): the
split is a heuristic on the wording, and the demo has no Dump mode). Step 6 of [the proposed flow](onboarding-flow.md), and a practice Fuzz returns to in
[the slow reveal](slow-reveal.md) ("Get it out of your head"). Everything here is a hypothesis, like the onboarding principles.

A mode of the New task box, not a new place. The user writes or dictates in one box, then presses Enter once.

- **Fuzz splits first, and commits nothing.** The text comes back as a list of candidate items, grouped as real tasks,
  things to keep as a note, things for later, and things already done or not theirs. The user can accept all, untick
  items, or tell Fuzz to change something.
- **A dump may produce few tasks, or none.** Twenty thoughts must not become twenty cards. A calm "I've got it all,
  nothing is lost" matters more than the count.
- **Items go through Fuzz before Triage,** like any captured task, so the user sees finished decisions, not raw lines.
- **No grades, word counts or streaks.** Nothing about the dump is scored.
- **Tone:** Fuzz says what he does ("Put it all in. Don't sort it as you go. I'll do that."), never "you should" and never "a lot of people
  find": the [tone guide](fuzz-tone.md) rules that wording out. Built that way.
- **Later homes for the practice:** the empty-queue state ("Want to get things out of your head?"), the start of Triage
  time once the habit exists, and the weekly look-back.

## Open questions

Answered with a default on 2026-11-26. Each stays a hypothesis.

1. **Is the raw dump kept?** Keeping it lets Fuzz say "you mentioned this on Tuesday", but it's the most personal text in
   the system, and test data falls under the public-repo rule (no real names).
   *Default, built:* **no.** What Fuzz splits waits as candidates in the onboarding state while the user reviews, so closing the page doesn't
   lose it; it's deleted on commit or discard. What the user keeps becomes tasks, or parked notes and later items.
2. **Does Fuzz take personal items,** like "call the dentist", or stay a work tool?
   *Default, built:* he takes them. The splitter doesn't tell work from personal, so a personal item is a task like any other, and the
   user unticks what isn't for Fuzz.
3. **Does Dump mode need a rapid-fire variant,** one line per Enter, or is the single box enough?
   *Default, built:* the single box. A bulleted list or one item per line splits the same way.
