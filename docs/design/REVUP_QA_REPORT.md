# Rev Hub redesign QA report (12 Dec 2026)

## Where these checks ran

- **What was tested:** branch `claude/premium-redesign`, as a production build (`next build` plus the compiled API).
- **Database:** a local PostgreSQL 16 database loaded with the project's sample data (600 contacts, 300 leads, 200 deals).
- **Not touched:** the production (Neon) database.
- **Not yet done:** nothing in this report was run against the live site, because the branch has not been deployed. Run the live checks after it is merged.

## Results

| Check | Result |
|---|---|
| `pnpm lint` | Clean |
| `pnpm typecheck` (all packages) | Clean |
| `pnpm build` (web and API) | Succeeds |
| `pnpm test`: API | 283 passed, 1 skipped |
| `pnpm test`: database package | 13 passed |
| `e2e/workflows.mjs` (browser) | 14 of 14 passed: create, search, edit, assign and qualify a lead; move a deal stage; add a task; schedule and complete a follow-up; filter, sort and paginate; linked records; form validation; closing a deal as won asks for amount and date; failed request shows Try again; a sales rep cannot edit someone else's record; no uncaught browser errors |
| Responsive crawl (script below) | **100 page checks, 0 problems** |
| Follow-ups bell | Opens, lists items or "Nothing overdue or due today", closes on Escape |
| Period switch | 7 days changes the hero line and figures (for example "21 new leads in the last 7 days"); 30 days restores them |

## Responsive crawl: what it checked

- **Pages:** all 21 main pages, plus the first contact, lead, deal and school-branch record.
  - Home, Tasks
  - Contacts, School branches, School groups, Leads, Deals
  - Deal board, Forecast, Reports, Data quality, Import
  - Sent emails, Email templates
  - Users, Pipelines, Custom fields, Integrations, Email sending, Database & hygiene
  - Change password
- **Screen sizes:** desktop 1440×900, laptop 1280×800, tablet 820×1180, phone 390×844.
- **What counts as a problem on each page:**
  - The page is wider than the screen (horizontal overflow).
  - There is no page title.
  - An error box is shown.
  - The browser reports an uncaught error or console error.
  - Any `/api/` request returns 400 or above.

## Found and fixed during this work

| Issue | Fix |
|---|---|
| Inter did not load on networks that block Google Fonts (seen here: the font request was refused) | Font served from Rev Hub itself |
| Record page middle column squeezed on laptops; activity type switch wrapped onto two lines | Two-column record layout up to 1560px; switches stay on one line |
| Record action buttons wrapped untidily on phones | One swipeable row |
| "vs prior 30 days" cut off on phone metric cards | Notes wrap on phones |
| Entrance animations could have held cards in place and blocked hover lifts and drag effects | Entrances release when finished (`animation-fill-mode: backwards`) |

## Not covered here

- **First-sign-in check:** `e2e/password-sign-in.mjs` needs a fresh database with a first-admin temporary password. The visual changes do not touch sign-in logic.
- **Screen-reader pass:** no full screen-reader walkthrough was done. The bell, period switch and count-up have labels and screen-reader text.
- **Real browsers:** only Chromium was tested; Safari and Firefox were not.
- **Live site:** verify after deploy with the health checks and a look at Home, a record page and the deal board.
