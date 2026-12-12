# Suraasa design analysis for Rev Hub (REVUP)

Date: 12 Dec 2026. Purpose: what Rev Hub takes from www.suraasa.com, and how each trait becomes a CRM component.

## How the reference was studied, and its limits

- **Pages read:** www.suraasa.com (home) and /schools, as page structure and text.
- **Not done:**
  - A rendered, pixel-level inspection was not possible in this session. The desktop browser could not be attached, and the build machine's network cannot reach suraasa.com.
  - No exact font names, hex values or measurements were read from the live site's CSS.
- **Brand guidelines:** brand.suraasa.com lists Colours, Typography, Layout, Motion and Accessibility as "Coming soon" (checked 11–12 Dec 2026).
- **Where the colours come from:** the navy, Suraasa blue (#225BA5) and lime (#C2EB8A) were taken from www.suraasa.com on 30 Nov 2026, when the first Rev Hub brand theme was made. They have been kept.
- **Font:** Inter is a considered choice (see the design system). It is not a verified Suraasa specification.
- **Not reused:** Suraasa's photography, illustrations, page copy and source code. The only Suraasa assets Rev Hub uses are its own app icons, which were already in the repository.

## What the reference does

| Trait | What the site does | Notes |
|---|---|---|
| Page rhythm | Hero, then proof (numbers, logos), then offers in cards, then testimonials, then a closing call to action | Each section has one job |
| Headlines | Short and declarative, often three words ("Hire. Develop. Retain.") or a question | Little body copy under each |
| Eyebrow labels | A small label above a heading ("For Teachers", "Flagship Program") | Gives you your place before the headline |
| Numbers | Big stat rows (schools, teachers, countries) | Figures carry the message |
| Cards | Icon + short heading + one line + one action | Repeated in groups of three or four |
| Badges and pills | Duration, format, accreditation, rating as small badges; pill-shaped links for tools | Facts in small, quiet containers |
| Calls to action | Two clear choices in the hero ("I'm a Teacher" / "I'm a School"); verb-first labels elsewhere ("Book a Meeting") | One primary per area |
| Trust | Accreditation marks, awards, press logos, named testimonials | Credibility shown, not claimed |
| Accessibility | Skip link; decorative images have empty alt text; logos named | Good baseline |
| Filtering | FAQ filter tabs with counts ("All 24", "SURE 8") | Same pattern as a CRM tab bar |

## How each trait becomes Rev Hub UI

| Suraasa trait | Rev Hub translation | Where |
|---|---|---|
| Navy hero, lime highlight | Home hero on the Suraasa navy gradient; lime eyebrow date; lime primary action ("New lead") | Home |
| Eyebrow labels | Section name in the breadcrumb ("CRM › Contacts"); sidebar group labels; lime eyebrow on the hero | Top bar, sidebar, home |
| Big numbers | Five metric cards with large tabular figures that count up once, plus a comparison line | Home |
| Cards: icon, heading, one line, one action | Metric cards (label, icon, figure, note, whole card is the link); widget cards (heading, one link) | Home, record pages |
| Badges and pills | Status badges with a dot; quick-filter pills; counts in tabs | Lists, records |
| Filter tabs with counts | Tab bars and segmented controls with counts | Activity timeline, deal board, home period switch |
| Short, verb-first labels | Buttons say what they do ("Add task", "Log note", "Qualify and create deal") | Everywhere (already the house style) |
| One primary action per area | One blue (or lime on navy) button per header; the rest secondary or ghost | Page headers |
| Calm proof, no hype | No invented numbers anywhere; the sign-in illustration has no figures | Sign-in, home |

## What we chose not to borrow

| Not borrowed | Why |
|---|---|
| Large photography and video testimonials | A CRM is used for hours a day; space goes to data |
| Logo carousels and press rows | Nothing to prove inside an internal tool |
| Long scroll storytelling | People need tasks and records first |
| Glassmorphism, drifting glows, looping motion | An earlier draft had these; they were removed for this brief (see the redesign report) |
