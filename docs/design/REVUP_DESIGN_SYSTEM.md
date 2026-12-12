# Rev Hub design system

The single source is `apps/web/app/globals.css`: tokens sit at the top and components below them. Some screens add their own files (`components/*.css`), and those use the same tokens. Change a token and every screen follows. Dark theme values are under `:root[data-theme="dark"]`.

## Brand and colour

| Token | Light | Use |
|---|---|---|
| `--navy` | #0F172A | Sidebar, hero, primary text |
| `--blue` / `--primary` | #225BA5 | Actions, links, "where you are" |
| `--blue-hover` | #1B4A87 | Hover on blue |
| `--blue-tint` / `--blue-line` | #EEF3FA / #C9D8EE | Selected rows, info surfaces |
| `--lime` | #C2EB8A | Highlights on navy only: active nav marker, hero eyebrow, the one lime button |
| `--page` | #F4F7FC | Page background (with a faint blue and lime wash at the top) |
| `--surface` / `--surface-2` | #FFFFFF / #F8FAFC | Cards / table heads, toolbars |
| `--text` / `--text-2` / `--muted` / `--faint` | #0F172A / #334155 / #64748B / #94A3B8 | Text levels |
| `--line` / `--line-strong` | #E2E8F0 / #CBD5E1 | Hairlines / control borders |
| `--success` / `--warning` / `--danger` / `--info` | #15803D / #B45309 / #B42318 / #225BA5 | Status only (each has `-bg` and `-line`) |
| `--c1` … `--c6` | blue, green, teal, orange, violet, grey | Chart series, in that order |

**Rules:**
- Blue means "you can act" or "you are here".
- Lime appears only on navy.
- Status colours are used only for status.
- No other colours.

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
