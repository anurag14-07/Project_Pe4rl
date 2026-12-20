# Production operations rules (Part 10)

- Production changes go through CI. No manual edits on production servers or the production database except documented break-glass steps.
- Migrations run in CI/CD before the new app version receives traffic, and every migration must be backward compatible with the previous app version (expand, then contract).
- Secrets live only in the hosting providers' secret stores. Rotate any secret that appears in a log, a screenshot or a chat.
- Every alert has a runbook entry in docs/ops/RUNBOOKS.md: symptom, likely cause, first action, escalation.
- Cost guardrails: set spend alerts on hosting, database and email providers.
