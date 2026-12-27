# Proof: fleet harness

Date: 2026-12-27. Branch claude/project-thread-alq5v3. Everything below was run in this branch's container.

## Tests

- `npm test`: 141 of 141 pass (7 new in test/fleet.test.js).
- Before the change, test/fleet.test.js fails at once: scripts/fleet.js, .claude/settings.json and lessons.md do not exist on main.

## Guard decisions (scripts/fleet.js check)

| Tool call | Decision |
| --- | --- |
| Write: content with a 48-char sk_live_ key | deny |
| Write: test fixture sk_test_x / sk_live_x | allow |
| Bash: git push origin main | deny |
| Bash: git push -u origin claude/project-thread-x | allow |
| Bash: gh api -X PUT repos/mrtumii/howfar-app/pulls/21/merge | ask |
| Bash: ssh root@89.117.36.73 | ask |
| Bash: curl https://api.howfar.com.ng/v1/health | allow |
| Bash: cat .env | deny |
| mcp__Hostinger_Connector__execute-write: vps_docker_create | ask |
| mcp__Hostinger_Connector__execute-read: vps_docker_logs | allow |
| mcp__Netlify__netlify-deploy-services-updater: deploy | ask |

## Session start (npm run context, with this branch's run open)

```
Howfar fleet context (branch claude/project-thread-alq5v3). Rules: AGENTS.md. Start from complaints.md.

OPEN RUN, resume it before starting anything new: Set up the fleet harness the 5-step way (runs/claude-project-thread-alq5v3.md)
  - 2026-12-27 03:35 UTC Compared fleet with T's 5 steps; wrote scripts/fleet.js, .claude/settings.json, test/fleet.test.js
  - 2026-12-27 03:36 UTC retest checked: 19 files, then only the 1 failing file, then cleared
  - 2026-12-27 03:36 UTC Replay bills-only: 16 pass, 1 attempt, 32s. Wrote docs/FLEET-HARNESS.md
  - 2026-12-27 03:37 UTC DONE: Harness in place; tests pass; PR next

Top complaints: 1. Support never answers | 2. Debited, but it never arrived and no refund | 3. Account locked, my money trapped, no reason given | 4. Can't get back into my account (new phone, face check, forced update) | 5. Money deducted that I didn't approve or understand
```

## Retest

A temporary failing file (test/zz-temp.test.js) was added: the first `npm run retest` ran all 19 files (141 pass, 1 fail) and saved the failing file; the second re-ran only that 1 file; after it was fixed the third ran only it, passed, and cleared the list. The temporary file was then deleted.

## Replay

`npm run replay bills-only`: PASS, 16 checks passed, 0 failed, 1 attempt, 32 s, output in a temp folder (proof/bills-only untouched). Unit test covers: a crash is retried, a FAIL is never retried, three crashes give up.

## Lessons

lessons.md rebuilt from logbook.md: 31 entries across 4 agents. A test fails if it falls behind the logbook.

## Not tested

- The hooks firing inside a real new Claude Code session: settings load at session start, so they apply from the next session on this repo. The hook commands were run directly with the same JSON Claude Code sends.
- Scheduled runs (step 3): not set up; needs T's yes.
