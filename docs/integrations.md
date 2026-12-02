# Custom integrations

Outgoing webhooks, incoming webhooks and custom API connections, built in stages. Plan and decisions:
https://claude.ai/artifact/NBqsSogEpunZn9uLfdgJ92

## What is in place (part 1: foundation)

- **Event log.** Every record change (create, update, delete, restore, owner change, deal stage change, lead status
  change, lead conversion, bulk edit, import) writes events to `outbox_events` in the same transaction as the change.
  `GET /api/integrations/events` lists exactly the events the CRM can detect, with the fields each one carries.
- **Background work without a worker.** Jobs are rows in `integration_jobs`. After any request that changed data, the
  API runs a short pass once the reply has gone (Vercel `waitUntil`); a scheduled call runs one too. Failed jobs are
  retried with exponential backoff (1, 2, 4 ... minutes, up to 6 hours apart, 8 attempts by default) and then kept as
  `dead` (dead-letter) until someone presses Retry now. Idempotency keys stop the same job being queued twice.
- **Execution history** in `integration_executions` (kept 30 days), with secrets removed before anything is written.
- **Secrets** are sealed with AES-256-GCM (`INTEGRATIONS_ENCRYPTION_KEY`) and never returned to the browser.
- **Safe outgoing requests** (`apps/api/src/integrations/safe-http.ts`): https only, no private, local or cloud
  metadata addresses (checked after the DNS lookup and again on every redirect), time and size limits.
- **Permissions.** Only roles with the `integration` permission (Super Admin and Org Admin) can use these routes.

## Settings (API project only)

| Setting | What it is |
|---|---|
| `INTEGRATIONS_ENCRYPTION_KEY` | 32+ random characters (`openssl rand -base64 32`). Needed before any integration can save a password or token. Keep a copy somewhere safe: if it is lost, saved integration secrets must be typed in again. |
| `INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS` | Only when changing the key: the old key(s), comma-separated, so saved secrets still open. |
| `CRON_SECRET` | 16+ random characters. Vercel sends it with each scheduled call to `/api/integrations/cron`; without it that route stays closed. |

On Vercel: Project **api** > Settings > Environment Variables, add each for Production, then redeploy.

## Schedule

`apps/api/vercel.json` asks Vercel Cron to call `/api/integrations/cron`. The free Hobby plan allows only one call a
day, so it is set to `0 3 * * *` (03:00 UTC). First attempts still go out straight away after each change; only
retries wait for the next pass or the next change in the CRM. On Vercel Pro, change the schedule to `* * * * *`.

Off Vercel (the Windows copy or our own server) a timer in the API runs a pass every 30 seconds instead.
