# Rev Hub design system

The single source is `apps/web/app/globals.css`: tokens sit at the top and components below them. Some screens add their own files (`components/*.css`), and those use the same tokens. Change a token and every screen follows. Dark theme values are under `:root[data-theme="dark"]`.

## Brand and colour

A light, white interface in Suraasa royal blue. The exact hex codes are a considered match to www.suraasa.com: Suraasa has not published a colour specification (brand.suraasa.com says "Coming soon"). Change the tokens and every screen follows.

| Token | Light | Use |
|---|---|---|
| `--blue` / `--primary` | #4666F6 | Suraasa royal blue: actions, links, "where you are" |
| `--blue-hover` | #3550E0 | Hover on blue |
| `--blue-tint` / `--blue-line` | #EEF1FE / #CDD5FD | Active nav pill, selected rows, info surfaces |
| `--lime` / `--lime-ink` (soft highlight role) | #DCE3FF / #2E46E0 | Soft highlight chips and icons (old token name kept so every rule follows) |
| `--brand-gradient` | #14123B → #262A86 → #4666F6 | Home hero and sign-in panel (Suraasa Indigo) |
| `--text` / `--text-2` / `--muted` / `--faint` | #050124 / #3B3A55 / #6B6A85 / #A3A2B8 | Onyx text levels |
| `--page` / `--surface` / `--surface-2` | #F7F8FC / #FFFFFF / #F9FAFE | Page / cards / table heads, toolbars |
| `--line` / `--line-strong` | #E8EAF3 / #D5D8E6 | Hairlines / control borders |
| Sidebar (`--side-*`) | Deep indigo #14123B, light text, a soft blue active pill with a periwinkle (#A9B6FF) marker | The Suraasa Indigo frame (chosen 12 Dec 2026 from three directions: Light, Indigo, Minimal) |
| `--success` / `--warning` / `--danger` | #15803D / #B45309 / #B42318 | Status only |
| `--c1` … `--c6` | blue, green, teal, orange, violet, grey | Chart series |

**Rules:**
- Blue means "you can act" or "you are here".
- Status colours are used only for status.
- Everything else is white, onyx or grey.
- Dark mode keeps the same roles with lifted blues (#8DA0FF).

## Type

- **Font:** Inter (variable, optical sizes), served from Rev Hub itself through `@fontsource-variable/inter`. It doesn't depend on Google Fonts.
- **Scale:**

| Token | Size | Use |
|---|---|---|
| `--fs-xs` | 12px | Captions, table headings, badges |
| `--fs-sm` | 13px | Labels, secondary text |
| `--fs` | 14px | Body |
| `--fs-md` | 15px | Card titles |
| `--fs-lg` | 18px | Dialog titles |
| `--fs-xl` | 26px | Page titles |
| `--fs-2xl` | 32px | Hero |

- **Line height:** body 1.55; headings 1.2–1.4.
- **Letter spacing:** headings tighten slightly (−0.022em for page titles); body text is untouched.
- **Wrapping:** headings balance their lines and paragraphs avoid single-word last lines (`text-wrap`).
- **Numbers:** tabular figures wherever numbers line up.

## Space, size, shape

- **Spacing:** a 4px grid: `--s1` 4 · `--s2` 8 · `--s3` 12 · `--s4` 16 · `--s5` 20 · `--s6` 24 · `--s8` 32 · `--s10` 40 · `--s12` 48.
- **Controls:**
  - `--control` 36px; `--control-sm` 30px.
  - On touch screens: 42px and 36px.
- **Layout:**
  - `--sidebar` 240px (68px collapsed); `--topbar` 60px.
  - Page content is up to 1480px wide.
  - Page padding: 32/40px on desktop, 20px on tablet, 16px on phone.
- **Radius:** `--r-sm` 6 · `--r` 8 (controls) · `--r-lg` 12 (cards) · `--r-xl` 16 (hero) · `--r-full` (pills, avatars).
- **Depth:** a hairline border first, then a shadow.
  - `--shadow-1`: resting cards.
  - `--shadow-2`: hover and raised cards.
  - `--shadow-3`: menus and dialogs.

## Motion

| Token | Value |
|---|---|
| `--fast` / `--med` / `--slow` | 150 / 220 / 300ms |
| `--ease` | cubic-bezier(.2, .8, .2, 1), ease-out, no bounce |

**What moves, and why:**

| Motion | Purpose |
|---|---|
| Page content settles in, in reading order: about 0.4s per item, with a stagger capped at about 0.3s | Shows where to start reading |
| Table rows ripple in (first screenful only) | Signals fresh data |
| Home figures count up once | Draws the eye to the numbers |
| Charts grow in | Shows the data has loaded |
| Lime nav marker grows in | Confirms where you are |
| Cards lift on hover (only cards you can open) | Shows they are clickable |
| Menus, dialogs, drawers and toasts open with a short fade and scale | Shows where they came from |

**What does not move:** nothing loops, drifts or pulses (except the loading spinner and skeleton shimmer).

**Reduced motion:** everything above is off when the computer asks for reduced motion. Entrances use `animation-fill-mode: backwards`, so hover and drag effects are never blocked after an entrance ends.

## Breakpoints

| Width | Change |
|---|---|
| ≤ 1560px | Record pages go from three columns to two (side cards move under tasks and activity) |
| ≤ 1280px | Home metrics 3 across; widgets 2 across |
| ≤ 1024px | Sidebar becomes a slide-in drawer |
| ≤ 960px | Record pages one column; home one column |
| ≤ 860px | Home metrics 2 across; widgets 1 across |
| ≤ 560px | Phone: tighter padding, record actions in one swipeable row, search and Create become icons |
