# Proof: only codes go out on Termii's shared sender IDs

Termii turned on the DND route for "OE Alert", its shared sender ID, and warned that texts outside the approved format can be blocked.
Support and "new phone" texts are not codes, so a block could stop sign-in codes too. Run on 2026-12-27.

| Check | Before | After |
| --- | --- | --- |
| Sign-in code, sender `OE Alert` | Sent, `dnd` | Sent, `dnd` |
| Support alert, support reply, new-phone notice, sender `OE Alert` or `N-Alert` | Sent | Not sent; still shown in the app |
| Same texts, sender `Howfar` | Sent | Sent |
| Late customer told "we have texted the team again" | Shown | Not shown while those texts are off |
| "...and we text your number" on the new-phone screen | Always | Only when those texts are on |

`test/shared-sender.test.js`: the 3 shared-sender tests fail before the change, all 4 pass after.
Not covered: a real text through Termii (a stand-in answered), and whether the code's wording matches the approved format.
