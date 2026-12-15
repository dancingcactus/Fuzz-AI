# 1:1 lists spike

A rough, clickable build of the moments that teach 1:1 lists (`docs/one-on-ones.md`), made for the storyboard
review (`docs/storyboarding.md`). Not wired to the core: each screen is a state in `proto.js`, reached by its hash.
Invented data: you are Sam, Dana Lee is your manager.

- Open `index.html` from disk. The top bar jumps to Triage, Dana's page, Your 1:1s and the file.
- Steps: the first suggestion on a card, adding from New task, due before the 1:1, before the 1:1, asking to read
  the Meet transcript, the follow-up. Then ideas for the list itself: A a person's page, B the 1:1s page, D the meeting view
  (C, the file as a screen, was dropped in round 1).
- Capture: `OUT=/some/dir node spikes/one-on-ones/capture.cjs` writes `frames/NN-name.jpg` and `frames.json`.
  Keep the output out of git.

Round 1 review: https://claude.ai/artifact/TMtNGxsN9csRxSwqCDrBfU
Round 2 review: https://claude.ai/artifact/Bj5hx9XUU9a9Qd1mR5WDpn
