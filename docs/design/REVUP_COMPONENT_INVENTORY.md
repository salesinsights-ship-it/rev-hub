# Rev Hub component inventory

Every screen builds from these. Styles are in `apps/web/app/globals.css` unless a file is named.

## Shared building blocks (`components/ui.tsx`)

| Component | What it is | States covered |
|---|---|---|
| `Button`, `ButtonLink` | Primary, secondary, ghost, danger; `md` 36px and `sm` 30px; optional icon | Hover, pressed, focus ring, disabled, loading (spinner + `aria-busy`) |
| `IconButton` | Square icon-only button with a label and tooltip | Hover, pressed, focus |
| `Badge`, `toneFor` | Status pill (neutral, info, success, warning, danger, brand) with a status dot | — |
| `PageHeader` | Back link, title, description, actions | Actions wrap; record actions swipe on phones |
| `Card` | Titled section with optional actions; `flush` for tables | Hover lift for clickable cards only |
| `EmptyState` | Icon, title, line, optional action | Empty lists, no search results |
| `Alert` | Danger, info, success, warning; optional Try again | Error states |
| `Skeleton`, `SkeletonRows` | Loading placeholders with a brand-tinted shimmer | Loading |
| `Dialog` | Centred, wide or side drawer; focus kept inside; Escape closes | Opening and closing animation |
| `FeedbackProvider`, `useFeedback` | Toasts and confirmation dialogs | Success, error, confirm (danger variant) |
| `Kbd` | Keyboard key | — |

## App shell (`app/(app)/nav.tsx`)

| Part | Notes |
|---|---|
| Sidebar | Grouped (Workspace, CRM, Schools, Insights, Outreach, Settings); groups fold; collapses to an icon rail with tooltips; drawer below 1024px |
| Top bar | Breadcrumb (section › page), search / jump (Ctrl K), Create menu, **follow-ups bell (new)**, theme toggle, account menu |
| `CommandPalette`, `ShortcutHelp` | Search and keyboard shortcuts |

## New in this round

| Component | File | What it does | Data |
|---|---|---|---|
| `Notifications` | `components/notifications.tsx` | Bell with a count badge (red when something is overdue); drop-down lists your overdue and due-today follow-ups; links to Tasks; refreshes on page change and every 5 minutes | `GET /tasks?ownerId=<you>&status=open&due=overdue|today` (the existing tasks API) |
| `CountUp` | `components/dashboard.tsx` | Counts a figure up once, keeping ₹, %, Cr, L and commas; screen readers get the final value | The figure it is given |
| Home period switch | `app/(app)/home.tsx` | 7 / 30 / 90 days for New leads (with comparison against the previous period of the same length), Qualified, Team performance and Where new leads stand; remembered per browser | Existing `/reports/run` engine with its `last_7/30/90_days` and custom ranges |
| Sign-in illustration | `app/sign-in/page.tsx` | Still picture of a follow-up, a pipeline and a qualified lead; no figures | None (decorative, `aria-hidden`) |

## Data display

| Component | File |
|---|---|
| `Metric`, `Delta`, `Sparkline`, `ColumnChart`, `BarList`, `SplitBar` | `components/dashboard.tsx` |
| `ReportBuilder`, `ReportChart`, `ReportTable` | `components/reports/` |
| Tables (sticky headers, sortable, inline edit, column reorder) | `components/table-tools.tsx`, `inline-cell.tsx` |
| Deal board (drag and drop, stage picker) | `app/(app)/deals/board/` |
| Stage path, timeline, activity log | record view, `components/activities.tsx` |

## Forms and filters

| Component | File |
|---|---|
| `RecordForm`, `RefPicker`, `CustomInput` | `components/record-form.tsx`, `ref-picker.tsx`, `custom-fields.tsx` |
| `AdvancedFilterBuilder`, `QuickFilterStrip`, `FilterSummaryChips`, `ViewsMenu`, `ColumnsMenu` | `components/advanced-filter-builder.tsx`, `table-tools.tsx` |
| `LogActivity`, `NewTask`, `TaskRow` | `components/activities.tsx`, `tasks.tsx` |
| `OutreachPanel`, `ContactQuality`, `SendEmailButton` | `components/outreach.tsx`, `send-email-button.tsx` |
