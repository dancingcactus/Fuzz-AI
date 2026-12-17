# Working on a task from your own Claude: requirements

> **Status: draft, being worked through.** Settled: [server scope](#server-scope-settled) and
> [taking over from Fuzz](#taking-over-from-fuzz-settled) and
> [your decisions as tools](#your-decisions-as-tools-settled) and [edits](#edits-settled), plus [adding tasks](#adding-tasks). Still open: the [decisions at the end](#still-open).

Today a working session only starts from Fuzz. You press Work in Claude, and Fuzz opens Claude Code
on that one task with a server that sees only that task (`fuzz mcp --role session --task N`, see
`core/fuzz/sessions.py`). A Claude conversation you started yourself can't find a task, take one on,
or hand it back.

This doc covers the other direction: you're already in Claude (or Copilot), and you want to look up a
task, work on it, keep Fuzz current and hand it back, or add a new one.

## The experience

1. **Find it.** "What's on my Fuzz list about the offsite?" gives three to five short lines: title,
   where it stands, the next step and when it's due, in human time. "What should I do next?" gives
   one task and a small first step, in the order triage would use.
2. **Take it on.** "Let's work on 14." The task moves into a session, just as Work in Claude does,
   and Claude gets the brief.
3. **Work, and keep Fuzz current.** Claude logs milestones, keeps the next step up to date, attaches
   sources and files, and splits off follow-ups. Fuzz's screens update as it goes.
4. **Hand it back.** The same four endings as today: done, pause until a time, hand to Fuzz with a
   next step, or waiting on someone.
5. **Add one.** "Add a task: send Dana the offsite numbers by Friday." It lands in your triage like
   one typed into New task. Several at once work too: Claude lists them, you say yes, and they go in
   together.
6. **Come back.** "What was I in the middle of?" lists the tasks still open in a session, each with
   where you left off.

## Server scope (settled)

**One Fuzz server in your own Claude: `fuzz-recall` grows to cover tasks.** Decided 2026-12-17.

- `fuzz-recall` is already installed at user level, as "Fuzz's memory in your own Claude"
  (`core/fuzz/installer.py`). The task tools join its memory tools (`who_is`, `what_is`, `why`,
  `search_memory`, `correct`), so "who's Dana, and what do I owe her?" stays in one place.
- **Every task tool takes `task_id`.** The server keeps no "current task" in memory: a resumed Claude
  Code conversation starts a new server process and would lose it, and one conversation may touch two
  tasks.
- **Work in Claude uses the same server.** It stops writing its own per-task server and names the task
  in its prompt instead. Work in Claude sessions also load your own servers (no
  `--strict-mcp-config`), so keeping both would give the model two overlapping sets of tools.
  - Fallback: when `fuzz-recall` isn't registered (an older install), Work in Claude still writes
    today's per-task server, so nothing breaks.
- **The guard is the session state, not the server.** Claude may find and read any of your tasks, but
  it may change only one that is open in a session (the existing `_in_session` check in
  `core/fuzz/tools.py`). Only you put a task there, through `start_task` in conversation or through
  Work in Claude.
- The server may want a clearer name once it holds more than memory. Renaming changes the name of every
  tool (`mcp__fuzz-recall__…`), so do it, if at all, together with this change.

**Not chosen:** a separate `fuzz-tasks` server beside `fuzz-recall` and the per-task server (gives
duplicate tools inside Work in Claude sessions, and three Fuzz servers to understand), and one server
that remembers the current task (breaks on resume).

## Taking over from Fuzz (settled)

**While Fuzz is actively working on a task, you can't take it. Once Fuzz is done, you can.** Decided
2026-12-17.

- **Actively working** means a live lease: the task is `working` (Fuzz is on it) or `sending` (a
  draft you approved is going out), and `lease_until` hasn't passed. A lease that ran out doesn't count:
  the run stopped, and the clock releases it (`scheduler.expire_leases`).
- **Refused, plainly.** `start_task` refuses with what Fuzz is doing (its latest "Done so far" line), so
  Claude can tell you why and offer something else. Nothing about the task changes.
- **Fuzz is done** when the lease ends: the task is back in triage, waiting for your OK on a draft
  (`review`), handed back, or released. Any of these can be taken on.
  - **A draft waiting for your OK: it stays pending** (settled 2026-12-17, after building slice 2). You
    can take the task on, and the brief shows the draft. Approving, changing or sending it still happens in
    Fuzz (R10). When the session ends, the task comes back for your OK, so the draft is never left behind:
    - pause: at its time, as any put-off task with a draft does (`tasks.bring_back`);
    - done, fuzz or waiting: straight away (`tasks.back_for_ok`), with the summary and next step kept.
    The state machine gained `review → session` and `session → review` for this.
- **Assigned but not started** (`queued` for Fuzz, no lease): you can take it. It leaves Fuzz's queue,
  as it would if you pressed Work in Claude.
- **No race.** `start_task` checks the lease and moves the task into `session` in one transaction, so
  Fuzz can't claim it in between. Once it's in `session`, `claim_next_task` doesn't pick it.
- `find_tasks`, `whats_next` and `my_sessions` show when Fuzz is working on a task, so Claude doesn't
  offer it. `whats_next` skips those tasks.

**Not chosen:** taking the task over and ending Fuzz's run (could lose work Fuzz had half done), and
asking you first (you said no).

## Your decisions as tools (settled)

**Claude may let a task go or set its due date, but only when you say so in the conversation.**
Decided 2026-12-17.

The core design keeps your decisions (done, drop, schedule) away from headless AI. A conversation
with you in it is different: you're there to say it. So these moves are yours, made through Claude.

- **Only on your word.** Each tool's description says to call it only when you've said so in this
  conversation, never on Claude's own judgement. "That one's not mine any more" counts. "This looks
  stale" from Claude doesn't, until you agree.
- **Recorded as yours.** The move is written with you as the actor, so it's undoable like a move in
  Fuzz, and the log says where it came from ("You let this go, in Claude").
- **Not while Fuzz is working on it.** The same rule as [taking over](#taking-over-from-fuzz-settled).
- **Any of your tasks, not only ones in a session.** "Drop the second one" right after `find_tasks` is
  the natural way to say it, so these two don't need `start_task` first. This is the one exception to
  "changes only to tasks in a session", and it holds because you said so.
- **Only these two, for now.** Done, pause, hand to Fuzz and waiting stay as `end_session` outcomes,
  for a task you're working on. Scheduling (booking time, "when I'm back at my desk") stays in Fuzz,
  where the options are built.

## Edits (settled)

**Claude may update a task's ask and its description.** Decided 2026-12-17.

- **What it can change:**
  - The **ask**: what's being asked, as Fuzz took it from the source.
  - The **description**: the task's brief (`context_md`), the Markdown under the card's question.
    This is the same field the executor writes with `update_brief`.
- **Claude's call, no need to say so first.** Unlike letting go and due dates, these are working
  edits. Over a session it often turns out the work is something else, and the task should say so.
- **Only for a task open in a session**, the usual guard. Not while Fuzz is working on it.
- **The original is kept.** Each edit writes an event with the previous text, so it shows in the log
  and has Undo. The sources stay as they were: the ask can change, but where it came from doesn't.
- **Not the title**, for now. It wasn't part of this decision. It can join later if the ask often
  changes and the title goes stale.

## Adding tasks

**Claude can add tasks to Fuzz, when you ask or when it offers and you agree.** Added 2026-12-17.

- **The same path as New task.** It goes through `actions.capture`: matching catches duplicates, Fuzz
  looks into it first when gathering is on, and it comes to your triage. Claude doesn't pick a state,
  an assignee or a slot for it. Triage is still where you decide.
- **Any time, not only in a session.** Adding a task doesn't need `start_task`.
- **On your word, the same as letting go.** Claude may offer ("Want me to add that to Fuzz?") but
  doesn't add on its own judgement. Your queue is yours, and a conversation shouldn't quietly fill it.
- **Several at once.** Claude does the splitting itself and shows you the list in the conversation,
  which serves as the review. After your yes, all of them go in with one call and one Undo. Dump mode
  isn't needed here: its splitter and review screen are what the conversation already gives you.
- **Thin records.** Each task keeps the ask, an optional due date and the links you name. Claude may
  add a line of context from the conversation, but never the conversation itself.
- **Recorded as yours**, with the log saying where it came from ("You added this in Claude").
- **A follow-up found while working** is the same tool with the task it came from as its parent, so it
  joins that task's group. This replaces R7's separate `create_task`.

## Requirements (draft)

### Finding

- **R1** `find_tasks(query?, state?)`: a few short results, each with id, title, state, next step and
  due in human time. Never the whole ask or the sources (see "Keeping tool results small" in
  `fuzz-core-design.md`).
- **R2** `whats_next()`: one task, in triage's order and respecting your focus, with a small first
  step.
- **R3** `my_sessions()`: the tasks open in a session, each with where you left off.

### Taking it on

- **R4** `start_task(task_id)`: moves the task into `session` and records it the same way Work in
  Claude does (`tasks.session`). Returns the same brief as `get_task`.
- **R5** You can't take on a task while Fuzz is actively working on it. See
  [Taking over from Fuzz](#taking-over-from-fuzz-settled).
- **R5a** No way to be told when Fuzz finishes, for now. Ask again later, or pick another task.

### While working

- **R6** Today's session tools, each taking `task_id`: `get_task`, `read_source`, `log_progress`,
  `set_next_step`, `add_source`.
- **R7** A follow-up found mid-work goes through `add_tasks` (R14) with `parent_task_id`.
- **R7a** `update_task(task_id, ask?, description?)`: replaces the ask, the description, or both.
  The event keeps the old text for the log and Undo. Returns what changed, not an echo.
- **R8** A way to put a file Claude made into the task's output folder.

### Handing back

- **R9** `end_session(task_id, outcome, …)` with today's four outcomes: done, pause, fuzz, waiting.
  Hand to Fuzz still starts Fuzz straight away. Each is undoable like your own move.
- **R10** Nothing goes out to anyone through this server: there's no send tool. Drafts go through
  Fuzz's approval gate as today.

### Your decisions

- **R10a** `let_go(task_id, why?)`: lets the task go, through the existing `tasks.let_go`. Undoable.
- **R10b** `set_due(task_id, due)`: sets or clears the due date. `due` is an ISO time with its UTC
  offset, or empty to clear it. The core has no move for this yet outside capture, so it's new: a
  `task.due_set` event, with Undo, that the queue's deadline order picks up.

### Adding

- **R14** `add_tasks(items, parent_task_id?)`. Each item has `ask`, and optionally `due` (an ISO time
  with its UTC offset), `links` (title and URL) and `context` (a line from the conversation). Each one
  goes through `actions.capture` and the follow-ups it returns are run. Written as `human`, all in one
  Undo group. Returns the new ids, and any duplicate a new task was matched to.

### When it goes quiet

- **R11** A session started from Claude has no launch script watching its window. A Claude Code
  session-end hook can call `fuzz session-closed`; without one, the 24-hour quiet rule brings the task
  back to triage.

### Installing

- **R12** Installed once, at user level, by the existing installer (`claude mcp add-json`, and
  Copilot's config).
- **R13** Register only `fuzz-recall` at user level. Today the installer also registers
  `fuzz-executor`, `fuzz-extractor` and `fuzz-sender` there, so every Claude conversation can see
  `claim_next_task`, `save_draft` and the sender's `mark_sent`.
  - Claude Code's headless runs don't need those copies: each run gets its own config file
    (`core/fuzz/runner.py`, `--mcp-config` with `--strict-mcp-config` where it applies).
  - **To check first:** Copilot. Its per-run config flag is still marked "to confirm"
    (`core/fuzz/adapters/copilot.py`), and its headless runs may rely on the user-level copies.

## Build plan

Seven slices, each shippable alone, each with its tests in `core/tests/`. Every slice adds to the
`fuzz-recall` server (`RECALL` in `core/fuzz/tools.py`, `build` in `core/fuzz/mcp_server.py`) and to
its instructions (`core/skills/fuzz-recall/SKILL.md`). None of them is a flow that teaches, so none
needs a storyboard. The intro does (see [Still open](#still-open)).

**Before slice 1:** keep the name `fuzz-recall`. Renaming changes every tool's name and breaks the
allow rules people already have. Revisit only if the name confuses people.

### 1. Find and add (built 2026-12-17)

R1 `find_tasks`, R2 `whats_next`, R3 `my_sessions`, R14 `add_tasks`.

**As built** (`core/fuzz/tools.py`, "your own Claude"; tests in `core/tests/test_work_from_claude.py`):

- `fuzz-recall` has 10 tools now. The app's ask box (`ask` role) shares the skill but not these tools:
  it stays read-only.
- `find_tasks` matches words in the title, ask, next step, summary, notes, brief and who it waits on, best
  match first. Open tasks by default; done and let-go only when `state` names them.
- `add_tasks` calls `tasks.capture` with New task's gathering rule. It can't call `actions.capture`,
  because the core's layers keep `tools` below `actions` (`test_layers.py`). `context` goes in the task's
  notes. Its log line says "You added this from Claude" (or Copilot, from the engine setting).
- `parent_task_id` waits for slice 3, with follow-ups.
- **Known gap:** links are added after the duplicate check, so a link that two tasks share doesn't
  flag a duplicate on its own. Words in the ask still do. New task in the app works the same way.

Neither needs a session, so they ship together and are useful on their own: look things up and add
things from any Claude conversation.

- Reuses triage's order and focus for `whats_next`. Each result says when Fuzz is working on the task
  (a live lease), and `whats_next` skips those tasks.
- Results stay small: id, title, state, next step, due in human time.
- `add_tasks` reuses `actions.capture`, and runs its follow-ups the way `end_session` starts Fuzz.
  One Undo for the batch, so `capture` needs to take a shared undo group (check how `events` groups
  commands by `caused_by`).
- Tests: the role's tool list (`test_mcp.py`), search by words and by state, the order matching
  triage's, a leased task flagged and skipped; one task and a batch added, a duplicate caught, one
  Undo taking back the whole batch, gathering on and off.

### 2. Take it on, work, hand back (built 2026-12-17)

R4 `start_task`, R5 the lease rule, R6 the session tools with `task_id`, R9 `end_session`.

- `start_task` checks the lease and moves the task into `session` in one transaction, and refuses with
  Fuzz's latest "Done so far" line while a lease is live.
- R6 and R9 call the existing `tools.session_*` functions, which already take `task_id`. The
  `_in_session` guard stays as it is.
- The "Keep Fuzz up to date" instructions move from `sessions.INSTRUCTIONS` into the recall skill.
- A task started from Claude has no window script, so nothing calls `session-closed`. It records no
  launch token, and the 24-hour quiet rule brings it back.
- Tests: start, refused under a live lease, allowed once the lease runs out, a draft waiting for your OK
  shown in the brief, each of the four endings, hand to Fuzz starting Fuzz, the quiet rule.

**As built:**

- `fuzz-recall` has 17 tools. `get_task` and `read_source` work on any task, read only. `log_progress`,
  `set_next_step`, `add_source` and `end_session` reuse the session functions, so they change only a task
  in a session.
- `start_task` takes a task from triage, queued or Focus time straight in. A waiting, parked or put-off
  task goes by way of triage (`tasks.bring_back`, then `tasks.session`), since the state machine allows
  no direct move. Both happen in one command, so one Undo puts it back where it was.
- A working task whose lease ran out is released first (`scheduler.expire_leases`), then taken on.
- Refused, with the reason in words: Fuzz working on it (its latest "Done so far" line), done, let go or
  merged. A task whose draft waits for your OK can be taken on (see
  [Taking over from Fuzz](#taking-over-from-fuzz-settled)).
- The "Keep Fuzz up to date" instructions are in the recall skill (`recall-0.5`). `sessions.INSTRUCTIONS`
  stays for Work in Claude's own server until slice 5.

### 3. Edits and follow-ups (built 2026-12-17)

R7 follow-ups (`add_tasks` with a parent), R7a `update_task`, R8 saving a file into the output folder.

- `update_task` writes a new `task.ask_updated` event as `fuzz:session`. Undo covers only your own
  moves plus a short list of Fuzz's (`AI_UNDOABLE` in `core/fuzz/events.py`, which already has
  `task.retitled`). So the new event joins that list.
- A follow-up is `add_tasks` with `parent_task_id`, so it joins the task's group.
- Tests: the old text kept in the log, Undo putting it back, a follow-up caught as a duplicate.

**As built:**

- `fuzz-recall` has 19 tools. `update_task(task_id, ask?, description?)` writes `task.edited` (new, in
  `AI_UNDOABLE`), and the log quotes the old ask. Only for a task in a session; the title stays.
- `add_tasks(items, parent_task_id?)`: follow-ups get `parent_id` and join the parent's group
  (`groups.join_parent`), in the same Undo as the capture. The parent must be open.
- R8 is `save_file(task_id, name, text? | from_path?)`. It writes or copies the file into the task's
  folder (`outputs.task_dir`) and records it, so the card links to it. With no Fuzz folder set, it
  says so. Plain file names only.
- Skill `recall-0.6`.

### 4. Your decisions (built 2026-12-17)

R10a `let_go`, R10b `set_due`.

- Both are written as `human`, so they're undoable like a move in Fuzz. They work on any of your
  tasks except one under a live lease.
- `set_due` is a new move in the core (`tasks.set_due`, event `task.due_set`). The queue's deadline
  order reads `due` already.
- Tests: let go and undo, set and clear a due date and undo, both refused under a live lease, the queue
  reordering on a new due date.

**As built:**

- `fuzz-recall` has 21 tools. `let_go(task_id, why?)` uses `tasks.let_go`, and the log reads "You let
  this go, in Claude." with their reason. `set_due(task_id, due?)` is new in the core (`tasks.set_due`,
  event `task.due_set`). It moves the deadline level and the time-sensitive tag in the same event,
  because the clock's tick only recomputes tasks that have a due date. So clearing a date takes effect
  straight away, and one Undo restores all of it.
- `due` takes a bare date (5 PM that day, your time), a time without an offset (your time) or a full
  ISO time. Words like "Friday" are refused: Claude works out the date.
- Both are refused while Fuzz is working on the task, and on a closed task.
- A new test, `test_each_roles_list_names_the_tools_its_server_has`, checks each role's tool list in
  `tools.ROLES` against its server. It found two slips: slice 3 had added recall tools to `SESSION`,
  and `EXTRACTOR` had been missing `submit_me`. Both are fixed.
- Skill `recall-0.7`.

### 5. Work in Claude on the same server (built 2026-12-17)

- When `fuzz-recall` is registered for the engine, `sessions.script` writes no per-task server. The
  prompt names the task ("Fuzz task 14, already open in a session: call get_task(14)").
- When it isn't registered, today's per-task server stays: the fallback.
- The launch token and `session-closed` still work as today, since Fuzz opens the window.
- Tests: in `test_sessions.py`, both paths, for every adapter.

**As built:**

- `sessions.uses_recall` decides, from Fuzz's own install record (`installer.load_manifest`): it's true
  when Fuzz registered `fuzz-recall` for the engine from this store. That check needs no `claude mcp get`
  call, and a `fuzz-recall` registered for another store doesn't count.
- With `fuzz-recall`, the session gets no `--mcp-config` and no `.mcp.json` (an older one is removed).
  Its prompt names the task: "Fuzz task 14, already open… call get_task(14) first". A resumed prompt
  does too.
- Only the working tools are allowed without asking (`sessions.WORKING_TOOLS`: get_task, read_source,
  log_progress, set_next_step, add_source, end_session, update_task, save_file). Adding tasks, letting
  one go and due dates still go through the engine's own permission prompt.
- The adapters gained `allow_names(role, tools)` and an `allow` argument to `session_command`: Claude
  Code's `--allowedTools mcp__fuzz-recall__<tool>`, Copilot's `--allow-tool fuzz-recall(<tool>)`.
- The window script, its launch token and `session-closed` are unchanged.
- **Not checked on a Mac yet:** whether Copilot's `--allow-tool fuzz-recall(end_session)` form works
  for a server in `~/.copilot/mcp-config.json`. It is the same rule form the sender's allow list uses.

### 6. Noticing a closed conversation (R11): probably not

A Claude Code session-end hook knows the conversation's id, but Fuzz doesn't. The MCP server isn't
told which conversation it's in, so a hook couldn't say which task to bring back. The 24-hour quiet
rule covers it. Revisit only if tasks sit in `session` too long in practice. A shorter quiet time for
tasks started from Claude is the cheap fix.

### 7. Fewer Fuzz servers in your own Claude (R13)

Stop registering `fuzz-executor`, `fuzz-extractor` and `fuzz-sender` at user level.

- Claude Code's runs don't need them: each run gets its own config.
- Copilot's runs pass a config file too (`RUN_CONFIG_FLAG` in `core/fuzz/adapters/copilot.py`), but
  that flag is marked "to confirm". This slice waits for a check on a Mac with Copilot CLI: one
  headless executor run with the user-level copy removed.
- The uninstaller removes copies left by older installs.

## Still open

1. **Telling you about it.** If Fuzz tells you that you can now do this from Claude, that's a flow
   that teaches, so it goes through a storyboard (`docs/storyboarding.md`). The server itself doesn't.
