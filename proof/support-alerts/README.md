# Proof: someone is told when a customer needs help

Complaint 1 ("support never answers"). Run on 2026-12-27: `npm test` 134/134, 5 new in `test/support-alerts.test.js`.

| Check | Before | After |
| --- | --- | --- |
| A customer asks for help | Nobody was told. Staff had to be looking at `/staff/` | Everyone in `SUPPORT_ALERT_PHONES` gets a text with the case number and deadline |
| Many requests at once | - | One text, then one summary after 5 minutes |
| Promised time missed | Customer was told "a team lead has been alerted", but nobody was | Team is texted, and the customer is told so only if that is set up |
| Second missed promise on one case | Never flagged | Flagged again |
| A person replies | Only shown inside the app | Customer gets a text, unless the app is open |

Texts never contain the customer's name, their words or the reply. Demo accounts are never texted.
Not covered: a real text through Termii. A stand-in answered in its documented shape. No screen changed.
