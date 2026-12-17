# Task

Goal: Make the factory visible and well launched in the herdr desktop app. Every terminal buildyboy launches (coordinators from `coordinator_launch`, workers from `tasks_launch` and the conductor) opens in a herdr space for its project, in a named tab, instead of running hidden. The launch flags a factory needs (`--chrome`, a default model for coordinators) become options with defaults set in Settings → Factory. A coordinator can put the workers it starts itself in the same space.
Done when: `npm run check` (typecheck + vitest) and `npm run build` pass. New tests in `tests/herdr.test.ts` (with `fixtures/fake-hc.mjs`) show that: the `hc run` argv carries `--label herdr.space=<id>` when a space resolves, and no such label when visibility is off or no space resolves; it carries `--chrome` when chrome is on; a coordinator gets the configured default model when none is given; the launched terminal's environment carries the space id for the coordinator to reuse. A live smoke on this PC, with a throwaway space named `bb-smoke`, shows a runner-launched harmless terminal adopted in that space under the expected tab name. After the smoke, the session removes the space and the terminal. `docs/herdr-protocol.md` documents the herdr-app integration.
Scope: `runner/` (mainly `options.ts`, `herdr.ts`, `main.ts`, `config.ts`), `server/factory/` (`launch.ts`, `line-worker.ts`, `brief.ts`, `agent.ts`, `hc.ts`), `shared/factory.ts`, `shared/line.ts`, `web/src/pages/Settings.tsx` and the factory settings components it uses, `tests/herdr.test.ts`, `tests/runner.test.ts`, `tests/conductor.test.ts`, `fixtures/fake-hc.mjs`, `docs/herdr-protocol.md`, the herdr sections of `SPEC.md` (§11.4, §12.4, §12.5) and `README.md`. Everything else is read-only.
Limit: 3 hours or 25 iterations
Subagents: 5
Branch: new, `feat/herdr-app-spaces`
PR: yes
Unattended: yes
Context: Read the "Background: herdr study (2026-12-17)" section at the end of this file first. It holds the facts this task depends on, verified on this PC with hc 0.1.23. Hard limits:
- A live factory is running now: the arond coordinator `bb-coord-5d1cf3db` (t31) in the herdr space "arond fabrica", with its workers. Never kill, relabel, send to or restart it. Never close or rename that space. Never restart the runner or the server.
- Deploying to the WSL server is a next step for Narcis, not part of this run.
- Never write the app's `herdr-app` core document (`doc.set`); read it only.

If a missing detail would change the result, ask me one focused question (when unattended: pick the safest sensible default and record it under Decisions instead). For anything else, choose a sensible default, say what it is, and start.

## How to work

1. **Orient.** If `PROGRESS.md` exists, read it, confirm it still matches the code, and resume from its next step. Read only what the next decision needs.
2. **Baseline.** Run the checks before changing anything and note the result. Every change is measured against it.
3. **Small steps.** Make one bounded change and run the checks it affects. Keep it if it moves toward done; revert just that change if it doesn't. Don't repeat a failed approach without a new reason.
4. **Simpler wins.** When two solutions work equally well, keep the one with less code. Removing code without losing anything counts as progress. Don't add abstractions, config, or files the task doesn't need.
5. **Don't touch the evaluator.** Never edit, skip, or loosen a check to make it pass. If a check looks wrong, stop and tell me.

## Subagents

Use them when they save real time or context. Otherwise, do the work yourself.

- **Good fits:** independent pieces that can run in parallel, wide codebase searches, a fresh-eyes review at the end. **Poor fits:** small tasks and tightly coupled edits.
- **Pick the cheapest model that can do the job well.** Sonnet 5.5 for well-defined work: searching, mechanical edits, writing tests, following a clear plan. Opus 5.5 for ambiguous design, hard debugging, and the final review.
- **Brief them fully.** A subagent doesn't see this conversation. Give it the goal, the files, its scope, and exactly what to return.
- **No overlapping edits.** Two subagents never edit the same files at the same time.
- **Verify before keeping.** A subagent saying "done" is a claim. Run the checks on its work yourself.
- **Only you commit and push.** Subagents edit files; they don't touch git.
- Stay within the subagent limit above, counting every agent you start.

## Visual check

For anything a person will look at (UI, layout, styles, charts, generated pages), open it in Chrome and look at it before calling it done.

- Start the dev server if needed, open the page in a new tab, and take a screenshot.
- Compare it with what was asked. Try the main interaction, check the console for errors, and check a phone-width viewport if layout matters.
- Treat this as one of the checks: fix what looks wrong, then look again.
- Leave my other tabs and logged-in accounts alone.
- If Chrome isn't connected, say so. Never claim something looks right without seeing it.

## Git

Commits, pushes to the work branch, and opening the PR are pre-approved. You don't need to ask.

- **Branch.** If `Branch` is new, fetch and branch off the latest base branch. If it's current, work where you are. Unattended work never lands directly on `main`/`master`: if you're on it, create a branch first.
- **Commit at each milestone**, meaning a step that passes its checks and leaves nothing worse than the baseline. Stage only the files you changed. Never commit secrets, `.env` files, build output, or `PROGRESS.md`. Keep messages short: what changed and why.
- **Push after every commit.** If a push fails, keep committing locally, note it in `PROGRESS.md`, and try again at the next milestone.
- **Open the PR when finished** (if `PR` is yes), using `gh`, against the base branch. In the description, cover what changed, the check results, and what's unresolved. Open it as a draft if any check fails or the work is partial.
- **Never** force-push, rewrite pushed history, push to any other branch, merge the PR, or enable auto-merge.

## When I'm away (`Unattended: yes`)

- Don't wait for me. Where you'd normally ask, pick the safest reasonable option, record it under Decisions, and keep going.
- Anything on the ask-first list below: don't do it. Leave it as a next step for me.
- If one part is blocked, record why and move to another part. When nothing useful is left or the limit is reached, run Finish and stop. Don't spin.
- Keep `PROGRESS.md` current after every milestone. On a long run your context may get compacted, and this file is how you stay on track.

## Guardrails

- Stay inside scope.
- Ask before anything else irreversible or outward-facing: deploy, publish, delete data, send messages, spend money.
- Commit before a risky edit so it can be undone.
- Before retrying an external write (push, PR), check whether the first attempt already landed.

## Progress file

You must keep this file when the task is unattended or spans sessions. Skip it for short attended tasks. Keep it out of git (add it to `.git/info/exclude`). Keep it short:

- **Done:** finished milestones and their check results
- **Decisions:** choices that shape the result, and why
- **Tried and failed:** what didn't work, and why
- **Git:** branch, last pushed commit, PR link
- **Next:** one concrete step to resume from

## Finish

1. Reread the full diff once with fresh eyes (a review subagent works well for large changes). Look for bugs, leftover debug code, and complexity you can remove.
2. Rerun all checks on the final version, including the Chrome check for visual changes.
3. Commit and push the final state. If `PR` is yes, open the PR.
4. Report briefly:
   - branch and PR link
   - what changed, with file paths
   - each check: pass or fail, with the real output for failures
   - for visual changes, what you looked at in Chrome
   - if you used subagents: how many, which model, and for what
   - decisions made without me, and anything unresolved

If the limit or a blocker stops you, say exactly what's left. Never report a result you didn't observe.

## Background: herdr study (2026-12-17)

### What happened

`coordinator_launch` started the arond coordinator as `claude.exe --permission-mode auto -n <title> <prompt>` in terminal t31 (`bb-coord-5d1cf3db`), with labels `owner=buildyboy`, `bb.role=coordonator` and `bb.job`. It ran, but Narcis could not see it in the herdr window:
- herdr-app shows only terminals that have a pane or the label `herdr.space=<id>`;
- the window had no space open.

It was fixed by hand in three steps:
1. `herdr-app do space.new --name "arond fabrica" --folder C:\newme\arond --tab shell` created the space.
2. `hc label t31 herdr.space=<id>` made the app adopt t31 as tab `adopt:tb:t31`, unnamed.
3. `herdr-app do agent.focus --terminal t31` brought it to the front.

Coordinators started by hand used to run `claude --chrome --model opus --permission-mode auto -n …`. The buildyboy launch has neither `--chrome` nor `--model`.

### herdr facts (hc 0.1.23, `hc --skill`, `herdr-app --skill`, `%USERPROFILE%\.config\herdr-app\AGENTS.md` lines 100–157)

- **Placement at creation:** `hc run` takes repeatable `--label K=V`. `herdr.space=<id>` puts the terminal in that space; `herdr.tab=<id>` picks its tab, and without it the app creates a new tab. Documented example: `hc run --keep --label herdr.space=<id> --label herdr.tab=<id> -- claude`. "An id Herdr doesn't know becomes a new space or tab (unnamed)." Adoption turns on core keep: t31 shows `keep:true` although buildyboy never passed `--keep`.
- **Finding a space by name without the window:** each machine's core holds the layout in the document `herdr-app`. A read-only `hc connect` with `{"method":"doc.get","params":{"name":"herdr-app"}}` returns `{spaces:[{id,name,folder,tabs:[{id,name,root}]}]}`, so the space id can be found by name even with the window closed. Writing that document (`doc.set`) is not allowed: its format belongs to the app.
- **Creating and renaming:** `herdr-app do space.new {name, folder, tab, argv, task, machine, focus}`, and `focus:false` keeps the person where they are; `herdr-app do tab.rename --id <tab> --name …`; `herdr-app ls` and `herdr-app status`. These need a running window: assume `herdr-app do` fails when the app is closed, and verify. `herdr-app commands` works without a window. Never launch bare `herdr-app`: it opens or raises the window.
- **Window closed:** terminals keep running and their labels stay on the core. Adoption when the app next opens is plausible but unverified; test it in the smoke if you can do so safely.
- **Tab names:** adopted tabs are unnamed (`name:""`); the tab bar shows the agent's session title. Two ways to name one:
  - `tab.rename` once the window is open;
  - `space.new --tab <name>` creates a named first tab, whose id then goes into `herdr.tab=`.
- **Sub-agents:** terminals started with `hc run` from inside a terminal (with `parent` set) show as `sub_agents` of their parent in `herdr-app ls`. t31 lists its workers there (`w-e4`, `w-c9`, `w-c8`), all without `herdr.space`. Buildyboy launches with `--no-parent`, so whatever the runner or conductor starts stays hidden unless it is labelled.
- **Lifetimes:** closing a pane, tab or space ends its terminals and their dependent children; `--outlive-parent` children survive. The kill walk stops at children that have a pane or a `herdr.space` label. With keep on, on Windows, a lost program comes back inside PowerShell from its second resume on: a lost coordinator comes back as a shell, not as claude.
- **Events:** `hc events [--terminal t] [--children-of t] [--label K=V …] [--doc NAME]` prints a snapshot, then one JSON line per change: created, lost, restarted, keep, finished, removed, status, turn, title, labels, size, doc. It sends a heartbeat every 15 s, plus `missed` and a fresh snapshot when the reader falls behind. The runner polls `hc ls` today (`runner/main.ts:305`).
- **Templates** (`~/.config/herdr-core/templates/`) can't carry per-launch flags; add the flags to buildyboy's argv instead.
- **Mods** (`mods/<name>/main.js`) could later show a factory panel, toasts or the window title. They are not part of this task.

### buildyboy facts (main at 7695c92)

- `runner/options.ts:206-227` `buildHcRunArgs`: `run --bg --json --name <n> --cwd <cwd> --label owner=buildyboy [--label bb.task=] [--label bb.role=] --label bb.job=<jobId> --no-parent <claude> [--model] [--permission-mode] [--settings {env}] [--plugin-dir…] -n <title> <prompt>`. Names come from `hcCoordinatorName` (:194) and `hcTerminalName` (:187); `checkOptions` (:119) has no `chrome` field.
- `server/factory/launch.ts`:
  - `checkBase` (:83-97) defaults to `launcher:'hc'`, with no default model;
  - `planCoordinator` (:129-150) sets `role:'coordonator'` and title `'Coordinator'`;
  - `coordinatorPrompt` is at :50, `start` at :152, `agentLaunch` at :221.
- **MCP schema:** `shared/factory.ts:946-948` and `coordinator_launch` at :1137. Wired in `server/factory/agent.ts:201-202`.
- **Conductor workers:** `server/factory/line-worker.ts:64-84` uses `modelFor` (`server/factory/brief.ts:31`, default `opus`). Line defaults are in `shared/line.ts:97-106`. Coordinators don't go through `modelFor`.
- **Runner side:**
  - `runner/main.ts`: the hc branch at :86, `claudeArgv`/`startInTerminal` at :118-143;
  - `runner/herdr.ts`: `listTerminals` drops labels, and `hcSend`/`hcKill` act only on `bb-…` terminals with `owner=buildyboy`;
  - `runner/config.ts`: `~/.buildyboy/runner.json` (`allowedRoots`, `concurrency`, `claudePath`, `hcPath`, `hcPollSeconds`, `pluginDirs`).
- **Settings → Factory:** `web/src/pages/Settings.tsx:104-105`.
- **Tests:** `tests/herdr.test.ts` (launch flows :215-480, options and argv :483-537), `fixtures/fake-hc.mjs` (logs argv to `FAKE_HC_LOG`), plus `tests/runner.test.ts` and `tests/conductor.test.ts`.
- **Topology:** the server runs in WSL, and only the Windows runner may call `hc` and `herdr-app`. Space resolution therefore belongs in the runner, not the server. Space ids are local to a machine's core; the app shows remote ids with a `<machine>/` prefix, which must not go into a label.
- **Session 0:** after an unattended reboot, hc launches wait for someone to sign in (`runner/main.ts:23-36`, SPEC:564), and the herdr window isn't open then either. Launching must never fail because the window is closed: resolve the space id from the core document, otherwise launch without the label and say so in the launch result.
- **Prompt size:** the prompt goes on the command line and is capped at `HC_PROMPT_MAX` (24 000 characters).
- **Two kinds of workers:** the arond coordinator starts its own workers (`claude --chrome --model opus …`, labelled `owner=arond-fabrica` and `bb.task`, per `C:\newme\arond\fabrica\coordonator.md`). Buildyboy's send and kill refuse those by design; keep it that way. To let such a coordinator place its workers in the same space, the runner can pass the space id to the launched terminal (for example an env var such as `BB_HERDR_SPACE` in `--settings {env}`). Document it in `docs/herdr-protocol.md`; the arond side is not in scope.

### Suggested shape (defaults; change them if the code argues otherwise, and record why)

1. **Options:**
   - `chrome?: boolean` on `coordinator_launch`, `tasks_launch` and the line worker defaults;
   - a coordinator default model in the factory config;
   - `herdr: { visible: boolean, space?: string }`, per project or factory, with the default `visible: true` and the space named after the project;
   - all of these exposed in Settings → Factory.
2. **Space resolution in the runner,** best effort and never blocking the launch:
   1. read the core document and find the space by name;
   2. otherwise, if the window answers, create it with `space.new --focus false`;
   3. otherwise launch without the label.
3. **After launch:** if the window answers, rename the adopted tab to the title (package id or coordinator title). Never move focus.
4. **Leave alone:** keep the `--no-parent` launches as they are. Don't add `--keep` beyond what adoption already does, and note the PowerShell-resume caveat in the docs.
5. **Out of scope** (list them in the PR as next steps):
   - replacing `hc ls` polling with `hc events`;
   - a herdr mod for a factory panel;
   - the arond coordinator labelling its own workers.
