# Rev Hub UI redesign report (12 Dec 2026)

Branch: `claude/premium-redesign`, built on `main` at `4610b6e`.

## Scope and starting point

Rev Hub already had a Suraasa brand theme and a full design system from 11 Dec. The brief asked to build on it rather than replace it, so this work upgrades the existing app. No pages, routes, API endpoints, database tables or business rules were added, removed or renamed.

**Name:** the brief calls the product "REVUP". The app has been called **Rev Hub** since 2 Dec, so the interface keeps that name. Renaming it is a one-line change per place and can be done on request.

## What changed

### 1. Precision pass (whole app)

- **Font:** Inter is now served from Rev Hub itself. It was loaded from Google Fonts, which some networks block; those users saw a fallback font.
- **One type scale and spacing grid:** 26px page titles, 1.55 body line height, a 4px grid, 36px controls.
- **Merged styles:** buttons, inputs, cards and tables each had two competing definitions, a base and an override layer. Each now has one.
  - Primary buttons are solid Suraasa blue, not a gradient.
  - Table headings are in sentence case instead of capitals, which is easier to read.
  - Cards and form grids have more room.
- **Record pages:** on laptop screens (up to 1560px) the tasks and activity column was squeezed and its tab bar wrapped. About now stays on the left and the side cards move under tasks and activity.
  - The activity type switch and timeline filters stay on one line.
  - The data-quality checklist no longer splits labels.
- **Deal board:** roomier cards, stronger amounts, a quieter stage picker.
- **Phones:**
  - Record actions sit in one swipeable row.
  - Home figure notes wrap instead of being cut off.
- **Quick-filter chips:** softer, with a sentence-case label.

### 2. Suraasa atmosphere and motion

- **Brand touches:**
  - A faint blue and lime wash at the top of each page.
  - A thin blue-to-lime line under the top bar.
- **Sign-in page:** the navy panel now has a dot grid and a still illustration of the product, with no figures.
- **Motion:** content settles in in reading order; table rows ripple in; home figures count up once; the lime nav marker grows in; clickable cards lift on hover; home figure cards show a blue-to-lime underline on hover.
- **Toned down for this brief:** an earlier draft had a drifting hero glow, frosted-glass floating cards, a light sweep on buttons and a sideways nudge on nav links. All were removed: the brief asks to avoid glassmorphism, glowing effects and excess animation.
- **Reduced motion:** all motion switches off when the computer asks for it.

### 3. New functions (real data only)

- **Follow-ups bell** in the top bar: your overdue and due-today tasks from the existing tasks API, with a count badge. The badge is red when something is overdue.
- **Home period switch (7 / 30 / 90 days):**
  - **What it changes:** New leads (compared with the previous period of the same length), Qualified, Team performance and "Where new leads stand".
  - **How it works:** it uses the existing reports engine and is remembered per browser.
  - **Changed default:** 30 days for all four. Qualified and "Where new leads stand" were fixed at 90 days before; pick 90 days to see the old figures.

## Pages covered

Checked at desktop, laptop, tablet and phone widths: all 21 main pages, plus one contact, lead, deal and school-branch record (see the QA report). Home, sign-in, record pages, record lists, the deal board, and the bell and period switch were reviewed in screenshots.

## Not done, and why

| Asked for | Status |
|---|---|
| Rendered inspection of suraasa.com | Not possible here (browser not attachable; the network cannot reach the site). The analysis uses page structure and the colours captured on 30 Nov |
| "Meetings booked" metric | Not added: the reports engine cannot report on activities yet. That needs an additive API change, so it is a separate task |
| Email disposition stages ("First Email Sent", "Follow-up 1 Sent", "Follow-up 2 Sent") | Rev Hub has no such stages; email status comes from the email log (sent, replied, bounced). Nothing was invented. If these stages are wanted, they are a product decision and a migration |
| Attachments on records | Rev Hub has no attachments feature; not added |
| A new design-tokens file | Tokens already live in one place (`globals.css`); a second file would duplicate them |
