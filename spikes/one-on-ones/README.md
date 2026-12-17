# Things for someone (1:1s) spike

A rough, clickable build of the moments that teach things for someone and 1:1s (`docs/one-on-ones.md`), made for the storyboard
review (`docs/storyboarding.md`). Not wired to the core: each screen is a state in `proto.js`, reached by its hash.
Invented data: you are Sam, Dana Lee is your manager, Jo Park is a mentor with no 1:1.

- Open `index.html` from disk. The top bar jumps to Triage, Your 1:1s, Dana's page and Settings.
- Steps: the first suggestion on a card, adding from New task, due before the 1:1, before and during the 1:1,
  asking to read the Meet transcript, the follow-up, watching for done (and someone with no 1:1), then the person's
  page and Your 1:1s.
- Capture: `OUT=/some/dir node spikes/one-on-ones/capture.cjs` writes `frames/NN-name.jpg` and `frames.json`.
  Keep the output out of git.

Round 1 review: https://claude.ai/artifact/TMtNGxsN9csRxSwqCDrBfU
Round 2 review: https://claude.ai/artifact/Bj5hx9XUU9a9Qd1mR5WDpn
Round 3 review: https://claude.ai/artifact/RmFHhekfMcKVBTsWSKFLd1 (all Right; slice 1 is built, see docs/one-on-ones.md › As built)
