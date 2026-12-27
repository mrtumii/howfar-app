# Fleet harness

How the six agents in `.claude/agents/` are run, checked against five steps T set out on 2026-12-27.
Everything here lives in the repo, needs no new service and costs nothing to run.

| Step | What it asks | What Howfar has now | Still needs T |
| --- | --- | --- | --- |
| 1. The harness runs the loops, loads context and sandboxes tools | The agent does not have to remember rules or go looking for context | Claude Code is the harness. `.claude/settings.json` adds a **SessionStart hook** (`npm run context`) that hands every new session the open run, last failed tests, top 5 complaints and recent lessons, and a **PreToolUse guard** (`scripts/fleet.js guard`) that enforces AGENTS.md: blocks live payment keys in any file or command, blocks `git push` to main and printing `.env`, asks first before a merge, SSH to the VPS, any Hostinger write or a live Netlify deploy. Key files (`.env`, keystores, `.p8`) are unreadable. Each agent keeps its own tool list. | Nothing |
| 2. Separate the brain from the hands | The model thinks; cheap, repeatable work runs as plain code | Agent sessions already run in Claude Code's cloud containers. In the repo, model time goes to judging and code goes to the repeatable work: re-running failed tests, replaying proof, building lessons, guarding tools. No model tokens are spent on those. The "60% faster to first token" figure is a property of Anthropic's agent platform, not something Howfar's repo or app can promise. | Nothing |
| 3. Run it server-side so it resumes from the log after a crash | A dead session loses no work | Every run writes `runs/<branch>.md` (`node scripts/fleet.js run start/step/fail/done`). It is committed and pushed with the branch, so if a cloud session dies, the next session on that branch is told "OPEN RUN, resume it" with the last five steps. | A **scheduled** run (for example, researcher monthly, scout weekly) would use a Claude Code scheduled task: it runs in Anthropic's cloud, needs no server and uses T's plan usage, but it starts work without T in the loop, so it needs T's yes. A self-hosted always-on agent service (Agent SDK on the VPS) would add API costs per token and touch the live server; not recommended yet. |
| 4. Keep failures cheap with retries and replay | A failure costs one re-run of the failing part, not the whole job | `npm run retest` re-runs only the test files that failed last time. `npm run replay <proof folder>` re-runs a PR's Playwright proof into a temp folder and retries only a crash (a run that never reached a check), never a FAIL, so a real failure is never retried away. Money endpoints already take idempotency keys, so a retried request cannot debit twice. | Nothing |
| 5. Turn yesterday's logs into memory for tomorrow | Lessons reach the next agent without anyone retyping them | `npm run lessons` rebuilds `lessons.md` from the "Lesson:" part of every `logbook.md` line plus every `FAIL:` step in `runs/`, grouped by agent, newest first, duplicates dropped. Every agent reads its section first, and the SessionStart hook shows the latest eight. A test fails if `lessons.md` falls behind the logbook. | Nothing. A nightly rebuild could be a scheduled task (same yes as step 3), but rebuilding at the end of each run already covers it. |

## Commands

```
npm run context                          # what the SessionStart hook prints
node scripts/fleet.js run start builder "Fix complaint 2 for bills"
node scripts/fleet.js run step "Failing test written: test/bills.test.js"
node scripts/fleet.js run fail "Playwright timed out on 3G: sheet animation, wait for .sheet"
node scripts/fleet.js run done "PR 22 open with proof/complaint-2-bills"
npm run retest                           # only the files that failed last time
npm run replay bills-only                # replay proof/bills-only/run.js
npm run lessons                          # rebuild lessons.md
```

## Limits

- The guard reads tool input. It catches the patterns listed above, not every way to leak a key. AGENTS.md still applies in full.
- Hooks run in sessions started in this repo. A Claude session working outside it (for example from the project chat with connectors) is not covered by them.
- `runs/.last-failed` is local to one machine and not committed.
