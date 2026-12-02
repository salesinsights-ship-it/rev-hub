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

## Receiving webhooks (part 3)

Settings > Custom integrations > **Receive a webhook** gives another system (a website form, an event tool, an LMS)
a private address that creates or updates **contacts**:

1. **Setup.** Name it, choose the expected HTTP method (POST, PUT or PATCH; others answer 405), the expected content
   type (JSON, form fields or either; others answer 415) and how requests are checked. The address is
   `https://<crm>/api/hooks/in/<random id>` and a secret is shown once. **New signing secret** replaces the secret and
   keeps the address; **New address** replaces the address (the old one answers 404 at once) and keeps the secret.
   - **Signature (default).** Header `X-CRM-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>" with
     the secret>`. Requests more than 5 minutes old are refused. This is the same scheme the CRM uses when it sends.
   - **Secret key in a header** for tools that cannot sign (Zapier, Make, Apps Script): the secret in the chosen
     header, or `Authorization: Bearer <secret>`.
   - There is no "address only" option: a request with no valid signature or key is always refused (401).
2. **Listen.** While the integration is a draft, requests are only recorded (answered 200, nothing saved), so a real
   request can be looked at.
3. **Map.** Contact fields (built-in and custom) are filled from request fields or fixed values, with simple changes
   (trim, lower/upper/title case, first word / rest for splitting a full name, digits only, date to YYYY-MM-DD).
   "Try with the last request" shows exactly what would happen without saving anything.
4. **Rules.** A contact with the same email (or, without one, the same phone) is matched. By default only its empty
   fields are filled; update, skip and always-create are the other choices. If several contacts match, nothing is
   changed and the request fails so they can be merged and the request replayed. New contacts belong to the chosen
   user, or to the admin who last saved the integration. Changes are made as that admin and recorded with source API.
5. **Activate.** Each request is checked (size up to 1 MB, JSON or form fields, signature or key), saved, answered
   **202** at once and processed in the background. The same event is processed once: the event id comes from the
   chosen field, else the `Idempotency-Key`, `X-Event-Id`, `X-Request-Id` or `X-Webhook-Id` header, else a hash of
   the body. A paused integration answers 503; more than 120 requests a minute answers 429.

Every request (refused ones too, without their body) appears in the history with what the CRM did and a link to the
contact. Data problems (for example an invalid email) fail at once; fix the mapping and press **Process again**.
Database trouble is retried up to 5 times. History is kept 30 days.

## Connecting an API (part 4)

Settings > Custom integrations > **Connect an API** connects the CRM to another system's API without a built-in
integration.

1. **Connection.** Name, description, base address (`https://api.example.com/v1`), an optional API version (added to
   the address, or sent as a header or query parameter), and how the CRM signs in: none, API key (header or query
   parameter), bearer token, basic authentication, OAuth 2.0 (client credentials, or a refresh token you paste), or
   custom authentication headers. Credentials are set once on the connection, stored sealed, and never shown again
   (only the last four characters). Default headers (plain or secret), a time limit (up to 30 seconds) and retries
   (0 to 3, only when there is no answer or the answer is 408, 429 or 5xx; `Retry-After` is honoured up to 10 seconds).
2. **Requests.** Any number of saved requests per connection, each an **API action** or a **search function**: method
   (GET, POST, PUT, PATCH, DELETE), endpoint path (added to the base address; it can never point to another site),
   path parameters (`/contacts/{id}`), query parameters, headers, body (JSON, form fields or text) and an optional
   time limit of its own. Values can use inputs, `{{input.email}}`; typing one adds it to the request's inputs.
   Variables in the path are URL-encoded, so a value cannot add path segments.
3. **Test.** **Test request** sends the saved request for real with the values you enter and shows the request (secret
   headers and parameters masked), status, response headers and body, time taken, every attempt, and a suggestion when
   it fails. Each test is kept in the history and the request shows its last result (Tested / Failed). Only a test can
   set that result.
4. **Answer.** The CRM lists every field in a JSON answer. Choose where the records are (for example `data`) and keep
   the fields you want, each under a name (`external_id` ← `id`). Paths can be written as JSONPath (`$.data[0].id`) or
   dotted (`data.0.id`). Several records or one record; pagination by page number, offset and limit, a cursor from the
   answer, or a next-page link (in the answer or the `Link` header), up to 10 pages. A next-page link to another site is
   never followed, because the credentials would go with it.
5. **Activate.** Needs a valid base address and at least one saved request. Pausing stops the requests being used.

Running saved search functions from contact and deal pages, and using results to update records, comes in the next part.
