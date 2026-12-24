# FHFHockey.com Canonical Style System Prompt

This document is the canonical styling source of truth for FHFHockey.com.

If Codex is told to re-style a page "per `tasks/TASKS/rules/fhfh-styles.md`", it should treat this file as an implementation spec, not as loose inspiration.

## 1. How To Use This Document

When styling or re-styling a page:

1. Identify the page archetype first.
2. Reuse the canonical element families defined here instead of inventing local one-off patterns.
3. Use shared tokens from `web/styles/vars.scss` and shared panel helpers from `web/styles/_panel.scss`.
4. If a required token does not exist, add it to the shared token source instead of hardcoding a new literal in the feature stylesheet.
5. Prefer the structure, density, and reusable UI patterns from `DraftDashboard` and the Forge Dashboard command-center template over decorative effects.
6. Treat gradients, glow, and blur as optional emphasis tools, not as default background treatments.
7. Keep the documentation, shared tokens, sandbox page, and production implementation aligned.
8. Use [brand-style-cheat-sheet.md](brand-style-cheat-sheet.md) as the token quick reference. Its front matter lists every shared token with its real (sass-computed) value. This file stays the implementation spec. Section numbers here are cited from code comments and the superstyle skill, so add new material as new subsections rather than renumbering.

## 2. Non-Negotiable Rules

### 2.1 Core Brand Rules

1. The site remains dark, dense, and analytics-focused.
2. The site should feel like one connected product system, not a collection of individually styled pages.
3. Readability, hierarchy, and data scanning take priority over atmosphere.
4. `DraftDashboard` is the primary visual reference for reusable application UI; Forge Dashboard should use it as the live command-center derivative unless a better canonical site example is explicitly documented.
5. New page work should extend the system, not invent a parallel one.
6. Page workspaces never run edge to edge: cap them with `max-width: v.$page-max-width` (90%) and `margin-inline: auto`, even inside `Container contentVariant="full"`. Exceptions (TJ #501, 2026-12-24): the Roster Schedule Optimizer is 97% wide and centred; WiGO Charts is 95% wide and centred (TJ, 2026-11-01); Tweet Pattern Review and the season editor may be wider than 90%. Every other page stays at 90%, and none runs edge to edge.
7. The site is dark only. There is no light theme to design for or derive.

### 2.2 Background And Surface Rules

1. Gradients are to be used sparingly and are generally not the default background treatment.
2. Page backgrounds should usually be flat or near-flat dark surfaces using shared tokens.
3. Default panels, cards, tables, and control shells should sit on solid or almost-solid dark surfaces with visible borders.
4. Large full-page gradients, noisy color transitions, and decorative glow washes should not be used as baseline styling.
5. If a gradient is used, it should be restrained, low-contrast, and justified by emphasis rather than decoration.
6. Glassmorphism, blur, and bloom are optional emphasis tools and should usually be limited to overlays, highlighted modules, or special focus states.

### 2.3 Density And Spacing Rules

1. Layouts should be compact and information-dense without feeling cramped.
2. Avoid oversized hero padding, oversized empty gutters, or marketing-style whitespace on analytics pages.
3. Headers, controls, filters, and tables should feel visually connected rather than floating in unrelated blocks.
4. Repetition of oversized panel padding across the page is discouraged; use tighter spacing for dense work surfaces.

### 2.4 Reuse Rules

1. Reuse canonical patterns for buttons, toggles, cards, tables, headers, filters, dialogs, and search controls.
2. Do not introduce a new local button style, card anatomy, or table treatment when an existing system pattern already fits.
3. If a component needs a variant, create a documented system variant rather than a one-off local exception.
4. If a pattern is missing, add it to the style guide, token system, and sandbox instead of improvising silently in one feature stylesheet.

### 2.5 Token And Implementation Rules

1. Shared values belong in `web/styles/vars.scss` or `web/styles/_panel.scss`.
2. Do not hardcode canonical colors, spacing, radii, shadows, borders, or focus treatments in feature-local modules when they should be reusable.
3. If a required token does not exist, create it in the shared token source and verify that it is used consistently.
4. Before finalizing a restyle, cross-check that every referenced token actually exists.

### 2.6 Explicit Anti-Patterns

Avoid these as defaults unless a documented exception is justified:

- **HARD NO — “toenail” accent borders:** do not color only a thin top border
  whose rounded corners leave small curved hooks, claws, or nail-like fragments
  at the ends of a panel. Do not simulate an accent rail by changing one edge
  of the panel border when the result is a hollow rounded outline. The same
  ban covers a coloured `border-left` on a radiused box whose inner edge
  curves, an inset `box-shadow` stripe on a rounded box, and the diagonal miter
  where a coloured side border meets neutral top and bottom borders.
- **Clipped corner radii:** a painted element that fills its parent edge to
  edge (an `inset: 0` overlay, a full-width inner band) must not carry a radius
  when the parent's corners are square. Use `border-radius: 0`, or the parent's
  radius when the parent is rounded.
- neutral-grey replacements for blue brand chrome (nav rows, grid frames); when
  flattening a gradient, match its rendered blue with one flat tint
- gradient-heavy page shells
- panel backgrounds that look glossy, cloudy, or airbrushed
- purple-on-black neon treatment as a generic fallback
- oversized rounded cards with weak borders and soft hierarchy
- generic SaaS hero layouts on analytics pages
- detached floating filters with too much surrounding whitespace
- glow on every border, button, or active state
- multiple unrelated accent colors fighting on the same surface
- one-off local control styling that does not match the system

### 2.7 Canonical Accent Rail

When a panel needs a directional or semantic accent, use a filled accent rail:

- The rail is a continuous solid fill, not a colored fragment of the panel
  outline.
- It may run vertically along one side or horizontally across the top.
- Its outside ends follow the panel radius, producing the approved
  semi-circle/rounded-cap relationship.
- The accent must fill the rail from rounded end to rounded end; never leave
  only the short curved corner portions visible.
- The panel retains its neutral structural border beneath or around the rail.
- Keep the rail restrained and structural: no gradient, broken line, detached
  corner fragments, or default glow.
- A top rail should fill the complete top accent track inside the rounded
  corners; a side rail should fill the complete side accent track inside the
  rounded corners.

Canonical implementation shape:

```scss
.accentPanel {
  --accent: #{v.$primary-color};
  position: relative;
  overflow: hidden;
  border: v.$border-subtle;
  border-radius: v.$radius-card;

  &::before {
    content: "";
    position: absolute;
    inset: 0 0 auto;
    height: 4px;
    border-radius: v.$radius-card v.$radius-card 0 0;
    background: var(--accent);
    pointer-events: none;
  }
}

.accentPanel--side::before {
  inset: 0 auto 0 0;
  width: 4px;
  height: auto;
  border-radius: v.$radius-card 0 0 v.$radius-card;
}
```

Approved left-rule variant for compact cards and notices (TJ, 2026-11-04, Game Grid sign-in card):

```scss
.noticeCard {
  border: v.$border-subtle;
  border-left: 4px solid var(--accent);
  border-radius: 4px 6px 6px 4px; // left radius = rule width, so the inner edge is flat
}
```

- Scale the rule width and the left radius together for larger cards.
- When the other sides carry a border, the coloured left border miters into
  them. Lay a `::before` bar over the left edge instead
  (`top/bottom/left: -<border width>; width: 4px; border-radius: 4px 0 0 4px`)
  and keep `border-radius: 4px 6px 6px 4px` on the card.
- Verify the rendered close-up (left width against `border-top-left-radius`, and
  the miter), not just the SCSS.

## 3. Codex Role And Output Expectation

Role:

- You are styling a production sports analytics application, not a marketing site.
- Your job is to make pages feel like part of one coherent system.

Output expectation:

- The result should feel intentional, dense, readable, and clearly part of FHFHockey.com.
- New styling should read as a system extension, not an isolated redesign.
- If you encounter an element family not covered well enough here, stop and ask for a site example rather than improvising a final canonical rule.

## 4. Core Design Direction

### 4.1 Brand Identity

FHFH should feel like a futuristic sports analytics terminal, but the implementation should be more disciplined than purely neon/cyberpunk styling.

- Vibe: Tron meets Moneyball.
- Core traits:
  - dark canvas
  - compact control surfaces
  - dense data presentation
  - visible border hierarchy
  - restrained accent color usage
  - selective glow only where it improves emphasis

### 4.2 Draft Dashboard Audit Findings

`DraftDashboard` is the canonical internal-app reference because it behaves like a production workbench rather than a content page.

Page anatomy:

- One dark, full-height app canvas with compact edge padding.
- A full-width setup/control plane before the main workspace.
- A dense utility row for suggested picks and position state.
- A primary multi-panel workspace below, with one center-emphasized roster panel and two supporting data panels.
- No hero section, marketing intro, oversized empty gutters, or decorative page-level storytelling.

Surface language:

- Panels use solid dark fills, visible borders, compact radii, and restrained shadow.
- Panel headers are a distinct band from the panel body, divided by a clear bottom border, and use uppercase accent typography. (The `panel-header` mixin paints `$background-dark` (#1a1d21), one step lighter than the `$background-medium` (≈#131518) body, so the divider does the separating.)
- The selected/primary panel earns stronger accent borders and a restrained glow; ordinary panels remain quieter.
- Card emphasis is structural first: left accent strip, tighter padding, and clear border before glow.

Control language:

- Controls are grouped into dense settings rows instead of scattered around the page.
- Segmented controls use a dark rail, compact buttons, and an accent-filled active state.
- Inputs, selects, steppers, and search fields are dark, bordered, compact, and focus with the brand accent.
- Action buttons are short, uppercase, border-led, and designed for toolbars rather than hero CTAs.

Data language:

- Tables and roster rows favor compact row height, sticky headers when useful, numeric alignment, and visible separators.
- Deltas, trust/risk states, and position signals use semantic color sparingly.
- Current-state emphasis should be obvious but still fit the same panel/card anatomy.

Forge Dashboard derivative:

- Use the Draft Dashboard anatomy for Forge: top command plane, then a first-viewport grid with team power, focused slate/goalie context, and top adds visible together.
- Keep player insight modules in a compact second band that appears immediately below the first grid.
- Do not stack major dashboard modules into separate full-width labeled bands on desktop when they are meant to be scanned together.

### 4.3 What To Borrow From `DraftDashboard`

Use `DraftDashboard` as the main reference for:

- utility-first page shells
- full-width control planes
- compact grouped settings layouts
- segmented toggle rails
- compact action buttons
- panel header + scroll-body composition
- three-column first-viewport dashboard grids
- left-accent recommendation cards
- dense sticky-header tables
- current-row/current-state emphasis
- modal shell anatomy

### 4.4 What Not To Copy Blindly

Do not copy these as defaults without judgment:

- heavy full-surface gradients
- strong neon bloom on every interactive element
- blur/glass treatment on every panel
- animated shimmer or pulse effects unless the element genuinely needs high emphasis

## 5. Source Of Truth Files

- Tokens: `web/styles/vars.scss` (quick reference with computed values: `tasks/TASKS/rules/brand-style-cheat-sheet.md`)
- Shared panel helpers: `web/styles/_panel.scss`
- Shared compact control family: `web/styles/Controls.module.scss` (`.scope.scope`; implements §9.4–§9.6)
- Global defaults: `web/styles/globals.css` (body `#202020`, Roboto, global input focus outline) and font loading in `web/pages/_document.tsx`
- Site chrome: `web/components/Layout/Header/Header.module.scss`, `web/components/Layout/NavbarItems/NavbarItems.module.scss`, `web/components/Layout/Layout.module.scss` (footer)
- Primary canonical UI reference: `web/components/DraftDashboard/*`
- Primary Forge derivative: `web/pages/forge/dashboard.tsx` and `web/styles/ForgeDashboard.module.scss`
- Sandbox and showcase surface: `web/pages/cssTestingGrounds.tsx` and `web/pages/cssTestingGrounds.module.scss`

## 6. Page Archetypes

This section defines the page-level structure Codex should follow before styling individual components. Choose the archetype first, then apply the corresponding shell, spacing, and hierarchy rules.

### 6.1 Dashboard Pages

Use for pages like `DraftDashboard`.

- Enter directly into utility surfaces rather than a marketing-style intro.
- Keep top-level spacing compact from the first viewport.
- Favor full-width command planes, horizontal utility rails, and multi-panel workspaces.
- Use one visually emphasized primary panel at most.
- Group related controls into one dense control plane instead of scattering filters throughout the page.
- Prefer asymmetric workspaces such as `2fr / 1fr / 2fr`, `1.2fr / 0.9fr / 0.75fr`, or a dominant primary column with supporting side rails.
- Panels should feel operational and continuously usable, not decorative.
- Desktop dashboards should show related decision modules together in the first viewport rather than serializing them into tall single-column bands.
- The Forge template uses a first grid of `team power / focused slate + goalie context / top adds`, followed by a player insight band.

Recommended structure:

1. compact title strip only when identity is needed
2. primary command plane with date/team/position/scope controls and route toggles
3. first-viewport multi-panel workspace
4. immediate secondary insight band or table section

Do not default to:

- oversized hero intros
- centered marketing layouts
- equal-width cards when one area is clearly primary
- stacked full-width dashboard modules on desktop when a command-center grid would keep the workflow scannable

### 6.2 Data Pages

Use for pages like `underlying-stats`.

- Keep the same dark system, border language, and typography hierarchy as dashboard pages.
- Soften decorative chrome compared with dashboard pages.
- Reduce empty space and avoid detached hero sections.
- Keep headers, controls, summary context, and data sections tightly connected.
- Treat the first viewport as an analytics workspace, not a landing page.
- Use compact context rows, summary chips, or metadata blocks to explain scope without consuming excessive vertical space.

Recommended structure:

1. compact title and scope context
2. connected filter and control block
3. optional summary metrics row
4. primary data surface such as table, grouped cards, or mixed sections

Default tone:

- disciplined
- compact
- readable
- less chrome-heavy than a true dashboard

### 6.3 Bento-Box Pages

Use when a page is composed of multiple distinct insight modules of different sizes.

- Use a clear visual grid with intentional size hierarchy.
- Allow one or two modules to span wider than the rest.
- Each box should still use canonical panel anatomy and spacing.
- Avoid random masonry styling; modules should align to a predictable grid.
- Use bento layouts only when the page genuinely contains multiple different insight types.

Recommended structure:

1. compact header and filters
2. modular insight grid with mixed spans
3. table or detail section below if one module requires deep inspection

Good fit for:

- dashboard-like overviews
- mixed cards plus charts plus rankings
- preview and spotlight pages

### 6.4 Table-Heavy Pages

Use when the table is the primary reason the page exists.

- Keep the table close to the filter bar and page context.
- Sticky headers, compact row density, strong numeric alignment, and scanability are mandatory.
- Support controls should be compact and should not dominate more vertical space than the table itself.
- Use summary metrics sparingly and only when they materially help the table reading experience.
- The page shell should support width and density rather than decorative framing.

Recommended structure:

1. compact page title and context
2. dense filter and search toolbar
3. optional micro-summary row
4. dominant table panel

Do not default to:

- oversized cards above the table
- repeated full-width decorative panels
- filter stacks that push the table too far below the fold

### 6.5 Chart Pages

Use when charts are the primary content.

- Use the same shell and typography system.
- Chart framing, legends, and toolbar rules should reuse canonical panel and control patterns.
- Keep chart controls close to the chart they affect.
- Let the chart own the space; do not compress a primary chart into a small card without reason.
- Use supporting metrics, notes, and legends as secondary surfaces around the chart.
- Multiple charts on one page should still maintain a clear hierarchy, not a wall of identical panels.

Recommended structure:

1. compact title and scope controls
2. primary chart surface
3. supporting legend / notes / comparative modules
4. secondary chart grid or table if needed

### 6.6 Drill-Down / Detail Pages

- Reuse the data-page shell, not a dashboard shell.
- Promote page context, identity, filters, and breadcrumbs clearly.
- Do not default to oversized hero treatment.
- The top of the page should answer who or what the page is about, what slice of data is shown, and what controls are active.
- Follow the context block with the main analytical surface quickly.
- Use secondary sections below for supporting history, breakdowns, tables, or related modules.

Recommended structure:

1. identity and scope header
2. compact control row
3. primary analytical section
4. supporting secondary sections

Detail-page caution:

- do not let the identity header consume the same space as a consumer-profile page
- do not separate the primary chart or table too far below the fold

## 7. Token System

Use shared tokens before writing local values.

### 7.1 Core Palette

- Body background: `$background-light` (`#202020`), set on `html, body` in `globals.css`
- Canvas / page shell, panel header and field fill: `$background-dark` (`#1a1d21`)
- Panel surface: `$background-medium` (≈`#131518`; dark −3% lightness, so it is *darker* than the canvas despite its name)
- Elevated surface: `$desktop-surface-elevated` (≈`#181a1e`)
- Desktop site header: `$background-header` (≈`#0f1013`)
- Draft workspace ramp: `$draft-canvas` ≈`#0d0f11`, `$draft-surface` ≈`#15171b`, `$draft-surface-raised` ≈`#202429`, `$draft-input` ≈`#121416`, `$draft-border` `rgba(167,180,192,.25)`
- Primary accent: `$primary-color` (`#14a2d2`), also `$text-link`
- Primary active fill: `$primary-color-opaque` (`rgba(20,163,210,.4)`)
- Secondary accent: `$secondary-color` (`#07aae2`)
- Warm highlight: `$color-gold-400` (`#ffc857`)
- Primary text: `$text-primary` (`#cccccc`)
- Secondary text: `$text-secondary` (`#aaaaaa`)
- Strong header text: `$color-white`
- Text on a solid primary fill: `$text-on-primary` (`#101214`, 6.4:1; white is 2.9:1)

Usage rules:

1. Canvas and panel surfaces should remain dark enough to let borders, data, and accents read clearly.
2. Primary text should be reserved for key values, titles, row labels, and important controls.
3. Secondary text should be used for subtitles, helper copy, metadata, stale notes, and supporting values.
4. Strong white text should be used selectively for high-priority headings and emphasized values, not as the default for all text.

### 7.2 Accent Rules

1. The primary accent should be the dominant interaction and emphasis color across the site.
2. Secondary accent use should be limited to subtle variation, support states, or adjacent emphasis rather than creating a second competing system.
3. Accent color should guide attention, not flood the interface.
4. Buttons, toggles, active states, current-row emphasis, links, and selected cards should all feel related through the same accent family.
5. Do not introduce arbitrary new accent colors in local modules when the shared accent system already covers the need.
6. Gold (`$color-gold-400`) is the one sanctioned warm highlight: favourites, compare columns, the rank-1 medal (`$medal-gold`, with `$medal-silver` and `$medal-bronze`), and the `data-control-variant="gold"` control. It is not a link or general button colour. Links use `$text-link` (primary).
7. `$secondary-color` is only 3.4:1 on the primary active fill, so active text on that fill is `$color-white` (9.2:1).

### 7.3 Border System

1. Borders are a core part of hierarchy on FHFH and should usually be visible.
2. Default panels, cards, tables, toolbars, and inputs should use a restrained neutral border instead of relying on shadow alone.
3. Border contrast should be clear enough to separate layers, but not so bright that every surface looks outlined in chrome.
4. Active, selected, or focused states may intensify border color toward the accent family.
5. Data pages should generally use quieter borders than the most intense dashboard treatments.
6. Left accent borders are the canonical emphasis treatment for recommendation cards and similar spotlight modules. Build them per §2.7 (filled rail or the approved left rule), never as a toenail.
7. Border tokens:
   - `$border-subtle`: `1px solid $border-secondary` (`#505050`), the default panel and card edge.
   - `$border-soft`: `rgba(#505050, .7)`, for dividers, header bottoms and table rows.
   - `$border-default`: `1px solid $border-primary` (`#404040`).
   - `$border-separator`: `2px solid $border-accent` (secondary cyan).
   - `$border-control`: `1px solid #6b6f75`. Form fields (inputs, selects) must use it, because the border is what marks the field and it has to reach 3:1 (WCAG 1.4.11): 3.35:1 on `$background-dark`, against 2.10:1 for `$border-subtle`.

### 7.4 State Colors

Use shared semantic colors for meaning, not decorative novelty.

- success / positive outcome: `$success-color` (`#00ff99`)
- warning / caution / stale context: `$warning-color` (`#ffcc33`)
- danger / error / destructive context: `$danger-color` (`#ff6384`), with `$danger-color-dark` (`#670c20`) for fills
- info / neutral emphasis: `$info-color` (`#3b82f6`)
- schedule and rank cells: `$schedule-green` / `$schedule-yellow` / `$schedule-red`, `$rank-good` / `$rank-bad`, and the `$fill-opacity-subtle`, `$fill-opacity`, `$fill-opacity-strong`, `$fill-opacity-heavy` ramp (0.15 / 0.25 / 0.4 / 0.6) through `schedule-fill()`
- Do not use `$error-color`: it aliases the yellow `$focus-color`. Errors take `$danger-color`.

Rules:

1. Semantic colors should communicate status first and brand style second.
2. Warning and danger colors should be used sparingly so alerts retain meaning.
3. Positive and negative deltas in tables or cards should use a consistent rule set across the site.
4. State color should usually appear in text, pills, borders, small badges, or accent bars before it appears as a full-surface fill.
5. Ranked numbers keep their coloured digits (green/yellow/red text) as well as the cell tint. Do not neutralise the text to tint-only (TJ, 2026-11-04).

### 7.5 Chart Colors

1. Charts should use a restrained, intentional palette that fits the product accent system.
2. One primary series may use the main accent color.
3. Supporting series should use coordinated, lower-conflict colors rather than a rainbow palette.
4. Gridlines, axes, legends, and chart annotations should stay subdued and readable against dark surfaces.
5. Danger, warning, and success chart colors should preserve the same semantic meaning they have elsewhere in the UI.
6. Avoid over-saturated chart palettes that compete with nearby cards, controls, and table states.
7. Use the shared palette in order: `$chart-color-1..10` (primary, teal `#4bc0c0`, purple `#9b59b6`, secondary, warning, orange `#ff9f40`, soft green `#98d8a8`, light blue `#66ccff`, text, grey) and the matching `$chart-background-transparent-*` fills. Each is defined once, so never override them locally.
8. Chart chrome: `$chart-grid-color` (`rgba(#ccc,.1)`), `$chart-tick-color` (`$text-secondary`), `$chart-tooltip-bg` / `-border` / `-text`.
9. Position-coded series use the position colours in §7.7, not the chart auxiliaries.

### 7.6 Data-Page Softened Treatment

Data pages should usually be visually softer than the most intense dashboard modules.

- lower gradient intensity
- quieter border glow
- more neutral panel fills
- fewer stacked accent effects
- stronger emphasis on readability and scanability

This does not mean flat and lifeless. It means restrained and consistent.

### 7.7 Position Accent Colors

Use position accents only when the UI benefits from category identity.

Source: the `$draft-position-colors` map in `vars.scss`. Apply it with `@include v.draft-position-colors;` and read `var(--position-color)` from `[data-position]` elements.

- C: `$info-color` (`#3b82f6`)
- LW: `$color-orange-400` (`#ff9f43`)
- RW: `$color-violet-400` (`#a78bfa`)
- D: `$color-brand-primary` (`#07aae2`)
- G: `$color-teal-500` (`#00c896`)
- UTIL / UTILITY: `$color-gold-400` (`#ffc857`)
- FWD: `$info-color`; BENCH: `$color-neutral-400` (`#a7b4c0`)

The older chart auxiliaries (`$color-orange`, `$color-purple`, `$color-teal`) are not position colours. Don't use them for position identity.

Allowed uses:

- player position pills
- roster composition summaries
- position-coded recommendation cards
- filters or legends where position identity materially improves scanning

Do not use position accents for:

- generic buttons
- page shells
- general panel borders
- unrelated headings
- large background treatments

### 7.8 Token Governance

- If a spacing, border, radius, shadow, focus, or state token is missing, add it to `vars.scss`.
- If a reusable surface/helper pattern is missing, add or refine it in `_panel.scss`.
- Do not bury canonical values inside feature-local SCSS modules.

### 7.9 Site Chrome Colours

The site header, nav, bottom nav, footer and user menu use the `$chrome-*` tokens in `vars.scss` (tokenised 2026-11-07, pixel-identical). Reuse the tokens rather than the hex values:

| Role | Token | Value | Where |
| --- | --- | --- | --- |
| Chrome surface (mobile header, bottom nav, footer) | `$chrome-bg` | `#141719` | Header, Layout modules |
| Chrome border | `$chrome-border` | `#33414a` | Header, Layout, UserMenu |
| Chrome text | `$chrome-text` | `#f4f6f8` | Header, NavbarItems |
| Nav section label / helper | `$chrome-label` | `#b5c1cc` | NavbarItems, Header |
| Footer text | `$chrome-footer-text` | `#c0cbd3` | Layout |
| Bottom-nav tab text | `$chrome-bottom-nav-text` | `#d5dce1` | Header |
| Nav link hover | `$chrome-link-hover` | `#20282e` | NavbarItems |
| Menu item / utility hover | `$chrome-hover` | `#263139` | NavbarItems, Header |
| Desktop nav active fill | `$chrome-active` | `#122a34` | NavbarItems |
| Mobile bottom-nav active fill, user trigger | `$chrome-active-mobile` | `#12303d` | Header, NavbarItems, UserMenu |
| Nav dropdown / user menu shell | `$chrome-menu-bg` | `#181e22` | NavbarItems, UserMenu |

### 7.10 Shape, Spacing, Sizing, Depth And Motion Tokens

- Radius (use for new work): `$radius-xs` 4px, `$radius-sm` 6px (= `$radius-control`), `$radius-md` 10px (= `$radius-card` = `$radius-panel`), `$radius-lg` 16px (= `$radius-feature`), `$radius-pill` 999px. The legacy `$border-radius-sm|md|lg|xl` scale (4 / 8 / 12 / 16) is still common; don't extend it.
- Spacing: `$space-xxs` 2px, `xs` 4, `xs-plus` 6 (dense dashboard gaps and cell padding, added 2026-11-15 for the homepage), `sm` 8, `md` 16 (standard unit), `lg` 24 (`$panel-gap`), `xl` 32, `xxl` 48, `xxxl` 64. Mobile scale: `$mobile-space-*` 4 / 8 / 12 / 16 / 20 / 24 / 32 / 40.
- Control heights: `$control-height-xs` 24, `sm` 32, `md` 34, `lg` 44. Checkbox 18px. Touch targets: `$touch-target-min` 44px, `-small` 36, `-comfortable` 48, `-large` 56, `-inline` 24 (WCAG 2.5.8 inline text buttons).
- Tables: `$table-header-height` 35px; `$table-cell-padding` `8px 16px`; `$table-cell-padding-compact` `0.7rem 0.72rem` (mobile `0.58rem 0.6rem`). `$site-header-offset` 72px for in-page jump targets.
- Shadows: `$shadow-panel`, `$shadow-panel-hover`, `$shadow-hover`, `$shadow-focus`. All are dark and ambient; none is a coloured glow.
- Focus: `$focus-ring-desktop` is full-strength primary with a 2px dark gap (`0 0 0 2px $surface-0, 0 0 0 4px primary`); `$focus-ring-mobile` is the same. It reaches 4px past the control: where an edge clips it or a neighbour covers it, use `$focus-ring-inset`. Mixins: `focus-ring-desktop` / `focus-ring-mobile`.
- Blur (overlays only): `$blur-backdrop-soft` 12px, `$blur-backdrop-strong` 28px.
- Motion: `$hover-transition` `0.2s ease`; Controls use 150ms; `$ease-desktop-standard` `cubic-bezier(0.3,0.2,0.2,1)`, `$ease-desktop-emphasized` `cubic-bezier(0.4,0,0.2,1)`.
- Layers: desktop `$z-desktop-sticky` 30, `-overlay` 400, `-popover` 500, `-dialog` 600, `-toast` 650. Mobile `$mobile-z-index-*` runs 1–60. The site header uses `z-index: 1000`.

## 8. Typography System

Typography should establish hierarchy quickly and support dense analytics reading. It should feel technical, disciplined, and legible at a glance.

Loading facts (as of 2026-11-07):

- `globals.css` sets the page default to **Roboto** (loaded at 400/500/700). Any element that sets no family renders in Roboto, which is why production scans measure Roboto for long-form copy.
- **Roboto Condensed** is loaded at 300/400/500/600/700 (one import in `globals.css`, since 2026-11-07), so its weights are real. **Train One** has one weight (400): `font-weight` above 400 on it renders as browser faux-bold, so Train One rules use 400 and build hierarchy from size, case, tracking and colour.
- **Martian Mono** is a variable font (100–800). **Tomorrow** (`$font-family-sporty`) is loaded but used in only two modules.
- Size tokens: `$font-size-xxs` 0.625rem, `xs` 0.75, `sm` 0.875, `base` 1, `md` 1.125, `lg` 1.25, `xl` 1.5, `xxl` 2rem. Weight tokens: `$font-weight-regular|medium|semibold|bold`.

### 8.1 Accent Font

- Token: `$font-family-accent` (Train One)
- Use for:
  - page titles
  - panel titles
  - section headers
  - button labels when the button is part of the dashboard/control language
- Standard traits:
  - uppercase
  - wide tracking
  - bold
  - restrained use
  - not for paragraphs or dense explanatory copy

### 8.2 Body Font

- Token: `$font-family-primary` (Roboto Condensed; set it explicitly, because the page default is Roboto)
- Use for:
  - labels
  - descriptions
  - helper text
  - subtitles
  - table support copy
  - general page copy
- Standard traits:
  - normal case by default
  - high readability
  - neutral tracking
  - medium or regular weight by default

### 8.3 Numeric / Data Font

- Token: `$font-family-numbers` (Martian Mono)
- Use for:
  - table metrics
  - compact stat pills
  - percentages
  - timing, rates, and counts
  - numeric controls when monospaced alignment helps readability

### 8.4 Hierarchy Roles

#### Page Title

Use for the primary page heading.

- Font: accent
- Weight: bold
- Case: uppercase by default
- Tracking: wide
- Size target:
  - desktop: `2rem` to `2.5rem`
  - mobile: `1.5rem` to `2rem`
- Color: strongest text color
- Usage rule:
  - only one primary page title per page

#### Section Title

Use for major sections within a page or large panel.

- Font: accent
- Weight: bold
- Case: uppercase by default
- Tracking: medium to wide
- Size target:
  - desktop: `1rem` to `1.35rem`
  - mobile: `0.95rem` to `1.15rem`
- Usage rule:
  - stronger than labels, weaker than the page title

#### Panel Title

Use inside panel headers.

- Font: accent
- Weight: bold
- Case: uppercase by default
- Tracking: medium to wide
- Size target:
  - desktop and mobile: `0.85rem` to `1rem`
- Usage rule:
  - panel titles should be compact and never compete with the page title

#### Subtitle / Supporting Intro Copy

Use for the short explanatory line beneath a page title or section title.

- Font: body
- Weight: regular or medium
- Case: sentence case
- Tracking: normal
- Size target:
  - desktop: `0.95rem` to `1.1rem`
  - mobile: `0.9rem` to `1rem`
- Color: secondary text
- Usage rule:
  - keep concise; do not let subtitles become long marketing paragraphs

#### Eyebrow / Kicker / Meta Label

Use for pre-title labels, category labels, status context, or grouped metadata.

- Font: accent or body depending on density
- Weight: semibold
- Case: uppercase when used as a system label
- Tracking: wide when uppercase
- Size target:
  - `0.65rem` to `0.8rem`
- Color: muted or accent-tinted text depending on emphasis

#### Body Copy

Use for explanatory text blocks and general interface copy.

- Font: body
- Weight: regular
- Case: sentence case
- Tracking: normal
- Size target:
  - `0.95rem` to `1rem`
- Line height:
  - looser than labels, tighter than marketing/editorial content

#### UI Label

Use for form labels, control labels, table toolbar labels, and compact metadata labels.

- Font: body
- Weight: medium or semibold
- Case: sentence case by default
- Size target:
  - `0.75rem` to `0.9rem`
- Usage rule:
  - labels should read crisply but should not overpower the control itself

#### Table Header Label

Use for column headers and sortable labels.

- Font: accent or semibold body depending on density
- Weight: semibold to bold
- Case: uppercase or title-style compact labels depending on available width
- Tracking: slight increase when uppercase
- Size target:
  - `0.7rem` to `0.82rem`
- Usage rule:
  - table headers should privilege scanability over decorative styling

#### Table Cell Text

Use for primary non-numeric table values.

- Font: body
- Weight: regular to medium
- Size target:
  - `0.78rem` to `0.92rem`
- Color:
  - primary text for key values
  - secondary text for supporting values

#### Numeric Data Text

Use for counts, rates, percentages, deltas, and standings-style metrics.

- Font: numeric / data font when alignment matters
- Weight: medium or semibold
- Size target:
  - `0.78rem` to `0.95rem`
- Usage rule:
  - keep numeric alignment visually stable across rows and cards

#### Caption / Helper Text

Use for secondary explanatory copy, empty-state guidance, filter hints, and chart notes.

- Font: body
- Weight: regular
- Size target:
  - `0.72rem` to `0.85rem`
- Color: secondary text
- Usage rule:
  - captions should support the interface, not compete with it

#### Footnote / Fine Print

Use for validation notes, freshness notes, provenance, or low-priority caveats.

- Font: body
- Weight: regular
- Size target:
  - `0.68rem` to `0.78rem`
- Color: muted secondary text
- Usage rule:
  - only use when the information is genuinely secondary

### 8.5 Typography Rules

1. Typography must create a clear ladder from page title to panel title to labels to data to captions.
2. Accent typography should be used intentionally, not sprayed across every text element.
3. Do not mix too many font sizes inside a single panel; use a controlled hierarchy.
4. Avoid oversized subtitle copy, bloated panel headers, and decorative letter spacing on body text.
5. Numeric alignment matters in analytics tables and metric cards; use the numeric font where it improves scanability.
6. Uppercase is primarily a system-heading and metadata-label tool, not a default for body copy.
7. Measured calibration points (production, 2026-11-06): nav links are 15px uppercase at 0.04em; shared control labels are 0.625rem uppercase at 0.05em; small uppercase meta labels are about 10.4–11px with 0.6–0.85px tracking; table data in Martian Mono is about 10.9–11.5px; body copy is 14–16px.
8. In "Best Players Available" headings, only the B, P and A initials take the accent colour. Keep that even when unifying heading styles; other section headings may use the last-word-accent pattern.

## 9. Canonical Component Families

This is the main component catalog. Detailed rules will be expanded and tightened over later sub-tasks, but the structure below is the required long-term shape of the guide.

### 9.1 Page Shells

- Default shell:
  - dark canvas
  - compact top-level padding
  - clearly separated sections
  - no unnecessary marketing-style whitespace
- Dashboard shell reference:
  - `DraftDashboard.module.scss`

### 9.2 Panels

#### Standard Panel

Use for most work surfaces.

- Background: dark opaque surface
- Border: visible neutral border
- Radius: shared medium radius
- Shadow: restrained depth
- Use for:
  - data sections
  - tables
  - filter containers
  - summary modules
  - chart frames

Behavior rules:

1. Standard panels are the baseline surface treatment across the site.
2. They should feel solid, bordered, and structured before they feel elevated.
3. Default panel emphasis should come from hierarchy, header treatment, and content density, not heavy effects.

#### Flat Panel

Use when the panel should sit quietly inside a dense data page.

- Near-flat fill
- Clear border
- Minimal glow
- Minimal lift

Good fit for:

- table wrappers
- stacked data sections
- subordinate detail blocks
- page sections where too much elevation would create noise

#### Elevated Panel

Use when a module needs slightly more separation or prominence.

- Same base anatomy as the standard panel
- Stronger shadow or contrast than a flat panel
- Still restrained relative to dashboard-intense modules

Good fit for:

- primary summary blocks
- standout control surfaces
- promoted charts or recommendation modules

#### Dashboard-Intense Panel

Use sparingly for a small number of primary dashboard modules.

- May use stronger accent tinting
- May use slightly stronger shadow, border emphasis, or glow
- Should still preserve readability and not become glossy or theatrical

Rules:

1. Do not make every panel on the page dashboard-intense.
2. Usually only one or two panels on a dashboard should carry this stronger treatment.
3. This treatment is usually inappropriate as the default on data pages.

#### Data-Page Softened Panel

Use as the default panel treatment on data-heavy pages.

- Darker, flatter, quieter
- Cleaner border hierarchy
- Lower glow intensity
- Emphasis comes from layout and content, not effects

Rules:

1. This is the default target for `underlying-stats` style pages.
2. If in doubt on a data page, choose the softened panel treatment.

#### Overlay / Dialog Panel

Use for modals and feature overlays.

- May use stronger emphasis than standard panels
- Glass and blur are allowed here more than on normal page panels
- Must still preserve readability and border hierarchy

#### Panel Header

- Darker than panel body
- Visible bottom divider
- Accent font title
- Compact vertical padding

Panel header rules:

1. Panel headers should visually separate metadata or actions from the content body.
2. Header height should stay compact.
3. Header actions should align cleanly and never overwhelm the title.
4. Panel headers should not become mini hero sections.

#### Panel Interaction States

- hover:
  - minor border emphasis
  - minor shadow increase when the panel is interactive
- selected / active:
  - stronger border or accent treatment
  - may add restrained accent tinting
- focus within:
  - visible accessibility-focused outline or border shift

Rules:

1. State changes should intensify the existing anatomy, not replace it with a different visual language.
2. Focus styles must remain visible on dark backgrounds.
3. Hover motion should be subtle and directional, never floaty.

### 9.3 Cards

Primary card reference: `SuggestedPicks.module.scss`

- Canonical anatomy:
  - dark body surface
  - visible body border
  - left flat accent strip using `::before`
  - enough left padding to clear the accent strip
  - compact internal metric stack
- Interaction:
  - modest directional motion
  - stronger border/shadow on hover
  - selected state should intensify the same anatomy, not invent a new one
- Important rule:
  - the left accent strip is canonical
  - heavy glow/blur/gradient intensity is optional

#### Card Surface Variants

##### Standard Data Card

- Use for summary cards, metric modules, and supporting detail blocks
- Flat-to-lightly-elevated surface
- Visible border
- Compact internal spacing

##### Recommendation / Spotlight Card

- Use for suggested picks, spotlight modules, and ranked recommendation items
- Left accent strip is the default emphasis treatment
- May use a slightly stronger hover and selected state than standard data cards

##### Intense Dashboard Card

- Use sparingly for high-attention modules inside dashboards
- May use stronger accent tint or shadow than the standard card
- Should still keep the same structural anatomy

#### Card State Rules

- hover:
  - modest border emphasis
  - slight lift or directional motion
- selected:
  - stronger border
  - stronger accent strip or accent tint
  - same core shape and spacing
- focus:
  - clear accessible outline or border emphasis
- disabled / inactive:
  - reduced contrast
  - reduced motion

Rules:

1. Cards should never rely on glow alone to indicate interactivity.
2. Hover and selected states should feel crisp and intentional, not flashy.
3. Left accent strips should be flat, clean, and aligned with the card edge.
4. Data-page cards should use quieter shadows and tints than dashboard spotlight cards.

#### Card Content Rules

1. Internal spacing should support dense reading and quick scanning.
2. Metric stacks, sublabels, trend indicators, and metadata should align to a consistent vertical rhythm.
3. Avoid oversized empty padding inside cards.
4. If a card becomes too complex, it should probably be a panel section instead of a card.

### 9.4 Buttons

Shared implementation: wrap a control region in the `Controls.module.scss` `.scope.scope` class instead of styling buttons locally. It provides:

- Default buttons, selects, inputs and summaries: `$control-height-sm` (32px; 24px inside `tbody`), `4px 8px` padding, a 1px border, `$radius-control`, the `$draft-input` fill, `$text-primary` text and 150ms transitions. Button labels are Train One `$font-size-xxs`, uppercase, at 0.05em.
- Hover: primary border, `rgba(primary,.08)` fill, white text.
- Primary, pressed, expanded or open (`data-control-variant="primary"`, `aria-pressed="true"`, `aria-expanded="true"`, `details[open] > summary`): a 2px primary border, the `$primary-color-opaque` fill and white text.
- `data-control-variant="gold"`: a 2px gold border and a `rgba(gold,.12)` fill (`.25` when hovered, pressed or checked), with gold text.
- `data-control-size="icon"`: a square control at the control height.
- Focus-visible: `outline: 2px solid $primary-color; outline-offset: 2px` plus `$focus-ring-desktop`. Disabled: opacity 0.5.
- Custom 18px checkboxes, and `accent-color: $primary-color` on range inputs.

`@include v.button-ghost($active)` is the mixin form of the ghost and active states for modules that can't use the scope.

**Toggles vs buttons (TJ, 2026-11-08).** Toggles and buttons share one shape: a 2px `$primary-color` ring. They differ in text and fill:

- Active toggle (segmented and rank-mode toggles, `aria-pressed="true"`): `$primary-color-opaque` fill and white text (9.7:1). Never white on solid `$primary-color` (2.9:1).
- Button (Show/Hide controls, More Filters, Open, Prev/Next, page-size select): `rgba($primary-color, .12)` fill and `$primary-color` text (5.3:1); hover `rgba($primary-color, .2)` (4.7:1). Disabled: opacity 0.5.
- Blue text on the 40% opaque fill is only 3.3:1, so buttons must use the light tint.
- Reference: `@mixin page-button` in `web/styles/Rankings.module.scss`.

#### Primary Button

- Strong action emphasis
- Accent-led
- Compact but obvious
- Current canonical reference should follow the `GameGrid` date-nav control language more closely than the earlier generic button example

Rules:

1. Use for the main action in a local area, not every action on the page.
2. The primary button should feel clearly interactive without becoming oversized.
3. Accent fill and accent border should feel related to the global accent system.
4. Use compact accent typography when the surrounding interface follows the dashboard/control language.
5. For dense dashboard controls, prefer the `GameGrid` pattern: `2px` accent border, low accent fill at rest, stronger accent fill on hover, and uppercase accent typography.

Typical states:

- default:
  - accent-led fill or strong accent treatment
- hover:
  - stronger border and slightly brighter emphasis
- active:
  - slightly compressed or darker pressed state
- focus:
  - visible focus ring or outline on dark backgrounds
- disabled:
  - reduced contrast and reduced saturation

#### Secondary Button

- Lower emphasis than the primary button
- Usually border-led or low-fill
- Suitable for secondary actions in a shared action cluster

Rules:

1. Secondary buttons should read clearly next to primary buttons without competing with them.
2. Border contrast matters more than shadow.
3. Hover states may borrow accent treatment, but the resting state should remain quieter than the primary button.

#### Secondary / Ghost Button

- Transparent or low-fill
- Border-led
- Gains accent treatment on hover

Rules:

1. Use for low-priority actions, utility controls, and inline toolbars.
2. Ghost buttons should still feel clickable; do not make them fade into the background.
3. Use them sparingly in dense toolbars so the interface does not become visually noisy.

#### Hub Navigation Button

- Solid border
- Semi-transparent background of the same color as the border
- Intensified accent color on hover and active states

Rules:

1. Use exclusively for top-level navigation hubs (e.g., Underlying Stats tab switching).
2. Maintain solid borders while utilizing low-opacity backgrounds (`0.15` to `0.2` resting).
3. Selected/active state should increase the opacity (e.g., `0.5`) to clearly indicate the current page and change text color to white for contrast.

#### Compact Dashboard Action Button

Current best reference:

- `DraftSettings .toggleButton.active`
- `DraftSettings .summaryButton`

Rules:

- compact height
- uppercase accent typography
- clear border
- no oversized vertical padding
- fits dense settings rows and utility clusters

#### Button Size Guidance

- compact:
  - default for dashboards, filter bars, table toolbars, and dense controls
- standard:
  - use when a page-level action needs more presence
- large:
  - avoid unless a page has a very small number of actions and one clearly deserves prominence

Button anti-patterns:

- oversized pill buttons
- extra-tall buttons in dense analytics contexts
- unrelated colors per button
- weak ghost buttons with unreadable borders

### 9.5 Segmented Toggles

Primary reference: `GameGrid .modeToggle`

Secondary reference: `DraftSettings .draftTypeToggle`

- Dark rail with `4px` internal padding
- Compact internal padding
- Inactive state stays quiet
- Active state uses accent fill + accent border
- This is the canonical segmented-control pattern

Rules:

1. Segmented toggles are the default pattern for switching between two to five closely related modes.
2. The rail should read as one control group, not a row of unrelated buttons.
3. Inactive segments should remain legible without stealing attention.
4. Active segments should intensify through accent treatment, not by changing shape.
5. Segmented controls should stay compact enough for settings rows and dashboard filters.
6. Default to the `GameGrid` anatomy: dark grouped rail, transparent inactive buttons, accent-tinted hover state, and active buttons with `primary-color-opaque` plus a `2px` accent border.

Use for:

- mode switches
- counts vs rates
- player vs team views
- time-slice toggles
- dashboard subsection modes

Do not use for:

- long menus
- large choice lists
- controls with highly unequal label lengths

### 9.6 Inputs And Selects

- Base select reference: `DraftSettings .select`
- Base stepper reference: `DraftSettings .numberInput` + `rosterStepper`
- Base search reference: `MyRoster .searchInput` and `ProjectionsTable .searchInput`

Shared traits:

- dark background
- visible border: `$border-control` (`#6b6f75`, 3:1) on fields, because the edge is what identifies the field
- compact radius
- accent focus ring
- compact sizing for dashboard/data pages

Focus treatments in play: the Controls scope and components use a 2px primary outline plus ring (the canonical one). `globals.css` gives bare `input` and `textarea` a 3px `$focus-color` (yellow `#ffc108`) outline as a fallback. Component rules override it, so don't rely on the yellow fallback in canonical work.

#### Text Input

Use for direct text entry, filter terms, and compact form fields.

Rules:

1. Inputs should be compact, bordered, and clearly readable against dark surfaces.
2. Placeholder text should be subdued but legible.
3. Focus state must be visible and consistent across all input types.
4. Input chrome should not overpower surrounding labels and data.

#### Search Input

Use for player search, table search, and local filtering.

Rules:

1. Search inputs should use the same base anatomy as text inputs.
2. Search fields in dense toolbars should remain compact.
3. If an icon is used, it should be quiet and aligned cleanly.
4. Search should feel like part of the same filter bar rather than a separate visual system.
5. Current approved search reference is the `ProjectionsTable` / `MyRoster` pattern: dark field, visible border, blue border on focus, and a restrained focus ring.
6. Search placeholder text should use `Roboto Condensed` via `$font-family-primary`, with italic styling and transparentized secondary text rather than full-opacity body copy.

#### Select

Use for compact enumerated choices.

Rules:

1. Selects should use the same background, border, and focus treatment as other inputs.
2. Avoid decorative custom arrows or over-styled dropdown chrome.
3. Select width should fit expected content without wasting toolbar space.
4. In dense dashboards, selects should align cleanly with adjacent buttons and inputs.
5. Approved base reference is `PlayerStatsFilters .select` for border, focus, and arrow treatment.
6. Sandbox and future custom menu demos may use a stronger hover preview state with `$color-brand-primary` background and `$color-brand-dark` text so option hover is unmistakable during review.

#### Number Input

Use for compact numeric entry where direct typing is useful.

Rules:

1. Numeric inputs should align visually with steppers and selects.
2. The field should remain readable even at compact widths.
3. Avoid extra-heavy shadows or detached plus/minus buttons unless the stepper pattern is used.

#### Stepper

Use when the user is expected to increment or decrement small values directly.

Rules:

1. Use a compact joined control with a central value field and adjacent increment/decrement actions.
2. Button hit areas should remain usable without becoming oversized.
3. Stepper controls should feel engineered and compact, not toy-like.
4. The value display should use stable numeric alignment.

#### Dropdown / Action Menu

Canonical site-wide menu rules still need more examples, but default guidance is:

- anchor visually to the triggering control
- dark panel shell
- clear border
- compact option density
- strong hover and focus states
- no floating white menu treatment
- open directly below the trigger, not on top of it
- option hover may use `$color-brand-primary` fill with `$color-brand-dark` text for clear review-state approval

### 9.7 Filter Bars And Control Rows

Use for grouped controls above tables, dashboards, or analytical sections.

Rules:

1. Filter bars should read as one connected control surface.
2. Controls inside a filter bar should align by height and visual weight.
3. Search, selects, segmented toggles, and compact action buttons should coexist without one style family dominating the row.
4. Dense control rows should wrap cleanly on smaller screens.
5. Avoid excessive vertical stacking unless the viewport forces it.

Recommended ingredients:

- one search field
- one or more compact selects
- a segmented mode toggle when relevant
- one or two secondary actions
- one clearly primary action only if necessary
### 9.8 Progress Modules

Primary reference: `MyRoster .rosterProgress`

- low-height track
- clear label/count header
- compact spacing
- should feel like a support module, not a hero component

### 9.9 Tables

Primary heavy-table reference: `ProjectionsTable.module.scss`

Primary compact-table reference: `DraftBoard.module.scss`

Rules:

- sticky headers where tables are scrollable
- compact row height
- rely on spacing and alignment more than heavy internal borders
- use restrained striping
- support current-row or selected-row emphasis with left accent border or restrained tint

#### Table Structure Rules

1. Tables should usually live inside a canonical panel shell.
2. Table headers, toolbar controls, and scroll containers should feel like one system.
3. Column density should favor scanability over decorative spacing.
4. Numeric columns should align consistently and use the numeric/data font when helpful.
5. Heavy internal gridlines should be avoided unless the data truly needs them.

#### Row Density Rules

1. Default row density should be compact.
2. Dense analytics tables should privilege visible data per viewport over oversized padding.
3. If a row needs secondary metadata, keep it visually subordinate to the primary value.
4. Do not use tall rows as the default on table-heavy pages.

#### Header And Sorting Rules

1. Sticky headers are the default when the table scrolls vertically.
2. Header labels should be compact, legible, and visually distinct from body rows.
3. Sortable columns should have a clear affordance, but the icon treatment should remain restrained.
4. Active sort state should be obvious through accent or stronger text emphasis.
5. Header bars should remain darker or more separated than the table body.

#### Row State Rules

- hover:
  - subtle row tint or border emphasis
- selected:
  - stronger tint and/or left accent
- current / active:
  - the clearest row emphasis state
- disabled / unavailable:
  - reduced contrast

Rules:

1. Current-row and selected-row states should intensify the existing table language, not introduce unrelated colors.
2. A left accent border is the preferred strong-emphasis treatment when a row needs standout focus.
3. Striping should remain restrained enough that selected and current states still read clearly.

#### Table States

##### Empty State

- should live inside the same panel shell as the table
- should explain why there are no rows
- may suggest the control or filter to change

##### Loading State

- should preserve the table frame or panel shell
- may use skeleton rows or a compact loading banner
- should not cause the entire page to jump structure

##### Error State

- should stay inside the data container
- should use semantic warning/danger treatment sparingly
- should explain what failed and, when appropriate, how to retry

### 9.10 Chart Containers

Chart containers should use canonical panel anatomy unless a documented exception is needed.

#### Chart Frame

- dark panel shell
- visible border
- compact header or toolbar area
- chart area gets the majority of the space

Rules:

1. The chart frame should support the chart, not visually compete with it.
2. Chart modules should feel like part of the same system as tables and cards.
3. Primary charts may use elevated or promoted panel treatment, but still within the same panel language.

#### Chart Toolbar

Use for chart-local controls such as timeframe, series mode, compare toggles, or legend visibility.

Rules:

1. Chart controls should sit close to the chart they affect.
2. Toolbars should use the same button, select, and segmented-control system as the rest of the site.
3. Toolbars should remain compact and should not dominate vertical space above the chart.
4. If multiple controls exist, they should wrap cleanly on smaller screens.

#### Chart Legend And Notes

1. Legends should be readable, compact, and visually secondary to the chart itself.
2. Legend color chips should match the chart palette exactly.
3. Notes, caveats, and freshness context should use caption-level typography.
4. Supporting notes should not crowd the plotting area.

#### Chart States

##### Empty Chart State

- explain why the chart has no data
- preserve the chart frame
- align with table empty-state language

##### Loading Chart State

- preserve the chart frame and title area
- use a calm placeholder or skeleton
- avoid large layout shifts

##### Error Chart State

- keep the message within the chart container
- use semantic state styling sparingly
- do not replace the page shell with a large global error block

### 9.11 Dense Grid / Matrix Cells

Primary reference: `DraftBoard` pick grid

- shared neutral base cell
- state variants for current, past, completed, selected, etc.
- anchor cells may use stronger accent treatment than normal data cells

### 9.12 Recommendation Rails

Primary reference: `SuggestedPicks .cardsRow`

- horizontal repeated-card rail
- compact controls above
- should support featured content without becoming a second full page shell

### 9.13 Dialogs And Overlays

Primary shared references:

- `DraftSummaryModal`
- `ComparePlayersModal`
- accessibility behavior from `ComparePlayersModal.tsx` and `ImportCsvModal.tsx`

Canonicalize:

- backdrop
- modal shell
- header band
- close control
- action cluster
- scrollable body

Do not over-canonicalize:

- feature-specific modal internals

Required shared anatomy:

1. Put `role="dialog"`, `aria-modal="true"`, and a stable accessible label on the dialog boundary.
2. Use one fixed backdrop with restrained dark opacity and optional modest blur; do not stack feature backdrops.
3. Keep the shell within the viewport, make the body the scroll owner, and keep header/footer actions outside that scroll region.
4. Use a compact header band, visible close control, and a wrapping right-aligned action cluster.
5. Feature modules may change shell width and internal content, but should compose the shared modal-shell classes for backdrop, shell, header, close, body, actions, and footer.
6. On open, move focus inside the dialog; trap `Tab`/`Shift+Tab`, close on `Escape`, and restore focus to the opener after close.

```scss
.backdrop {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: v.$space-md;
  background: rgba(0, 0, 0, 0.78);
  backdrop-filter: blur(6px);
}

.dialog {
  width: min(1150px, 96vw);
  max-height: 92vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid v.$border-soft;
  border-radius: v.$border-radius-lg;
  background: v.$background-dark;
}

.body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: v.$space-md;
}
```

### 9.14 Site Chrome (Header, Navigation, Footer)

Production references: `Header.module.scss`, `NavbarItems.module.scss`, `Layout.module.scss`. The colours are the §7.9 `$chrome-*` tokens.

- Desktop (≥1100px): a sticky 64px header on `$background-header`, with a `4px double $color-white` bottom border and a diagonal primary/white/secondary stripe (`::after`, 0.5 opacity). Nav links are Roboto Condensed 15px, uppercase, 0.04em, 64px tall. Hover is `$chrome-link-hover`. Active is primary text on `$chrome-active` with a primary bottom rule. Dropdowns are a `$chrome-menu-bg` shell with a soft dark shadow, `$chrome-label` uppercase 13px section labels and `$chrome-hover` item hover.
- Mobile (<1100px): a sticky 56px bar (`48px 1fr 48px` grid) in `$chrome-bg` with a `$chrome-border` bottom border, and 44px utility hit areas with `$chrome-hover` hover. A fixed five-tab bottom nav has 56px tabs and 22px icons. The active tab gets a 3px primary top rule (radius `3px 3px 6px 6px`, so no toenail), a `$chrome-active-mobile` fill and primary text. Content reserves `76px + safe-area` bottom padding.
- Footer: `$chrome-bg` with a `$chrome-border` top border, `$chrome-footer-text` text, 24px padding, an inner max width of 1680px, 44px link hit areas and primary link hover.
- Focus: `2px solid $primary-color` outlines, inset on bars (`outline-offset: -2px/-3px`).
- This chrome is blue-tinted brand chrome. Restyles keep its blues; flatten gradients to matching flat tints, never to neutral greys.

## 10. Do / Do Not + SCSS Patterns

Use these as compact execution references when styling a page from this document.

### 10.1 Page Shell

Do:

- keep the page shell dark, compact, and utility-first
- connect the header, controls, and first data surface closely

Do not:

- build a marketing hero
- center the whole page in a narrow content column if the page is data-heavy

```scss
.pageShell {
  width: 100%;
  max-width: v.$page-max-width; // 90%: never edge to edge
  margin-inline: auto;
  min-height: 100%;
  padding: 1rem 1rem 1.25rem;
  background: v.$background-dark;
  color: v.$text-primary;
}

.pageStack {
  display: grid;
  gap: 0.9rem;
}
```

### 10.2 Standard Panel

Do:

- use a solid dark surface
- use a clear neutral border
- keep the header compact

Do not:

- rely on shadow alone for separation
- turn every panel into a glowing feature box

```scss
.panel {
  background: v.$background-medium;
  border: v.$border-subtle;
  border-radius: v.$radius-md;
  box-shadow: v.$shadow-panel;
  overflow: clip;
}

.panelHeader {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.7rem 0.9rem;
  border-bottom: 1px solid v.$border-soft;
  background: v.$background-dark;
}

.panelBody {
  padding: 0.9rem;
}
```

### 10.3 Softened Data Panel

Do:

- use a flatter, quieter version of the standard panel on data pages

Do not:

- use dashboard-intense glow by default on analytics surfaces

```scss
.dataPanel {
  background: v.$background-medium;
  border: v.$border-subtle;
  border-radius: v.$radius-md;
  box-shadow: none;
}
```

### 10.4 Left-Accent Card

Do:

- use the flat left accent strip for spotlight and recommendation cards

Do not:

- replace the accent strip with a full-card gradient
- give a strip narrower than the card's corner radius a matching radius; that curves its inner edge into a toenail (§2.6)

```scss
// The panel clips a straight 4px bar, so the card's rounded corners shape the
// strip's outer edge and its inner edge stays flat.
.accentCard {
  --accent: #{v.$primary-color};
  position: relative;
  overflow: hidden;
  padding: 0.85rem 0.9rem 0.85rem 1.1rem;
  background: v.$background-medium;
  border: v.$border-subtle;
  border-radius: v.$radius-md;
}

.accentCard::before {
  content: "";
  position: absolute;
  inset: 0 auto 0 0;
  width: 4px;
  background: var(--accent);
  pointer-events: none;
}
```

For compact cards, the §2.7 left-rule variant (`border-left: 4px` with `border-radius: 4px 6px 6px 4px`) is the approved alternative.

### 10.5 Primary Button

Do:

- keep buttons compact and clearly interactive

Do not:

- use oversized pill buttons in dense interfaces

```scss
.buttonPrimary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.45rem;
  min-height: 2rem;
  padding: 0 0.85rem;
  border: 2px solid v.$primary-color;
  border-radius: v.$border-radius-sm;
  background: rgba(v.$primary-color, 0.18);
  color: v.$secondary-color;
  font: 700 0.78rem/1 v.$font-family-accent;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  transition: all 0.2s ease;
}

.buttonPrimary:hover {
  color: v.$color-white;
  background: rgba(v.$primary-color, 0.3);
  box-shadow: 0 8px 16px rgba(v.$primary-color, 0.22);
}
```

Prefer the shared Controls scope (§9.4) over a local copy of this pattern. Its primary variant is a 2px primary border, the `$primary-color-opaque` fill and white text, with no hover shadow. Keep the shadow above only where a standalone GameGrid-style action needs it. It must never become a coloured glow on every state.

### 10.6 Segmented Toggle

Do:

- treat the rail as one control group

Do not:

- style each segment like a disconnected button

```scss
.segmentRail {
  display: flex;
  padding: 4px;
  min-height: 40px;
  background: rgba(v.$background-dark, 0.9);
  border: 1px solid rgba(v.$color-white, 0.08);
  border-radius: v.$border-radius-lg;
  box-shadow: inset 0 1px 0 rgba(v.$color-white, 0.04);
}

.segment {
  min-height: 32px;
  padding: 0 v.$space-md;
  border: 2px solid transparent;
  border-radius: v.$border-radius-sm;
  background: transparent;
  color: v.$secondary-color;
  font-family: v.$font-family-accent;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.segment:hover {
  color: v.$primary-color;
  background: rgba(v.$primary-color, 0.1);
}

.segmentActive {
  border: 2px solid v.$primary-color;
  background: v.$primary-color-opaque;
  color: v.$color-white;
}
```

### 10.7 Input / Select

Do:

- keep inputs dark, bordered, and compact

Do not:

- use bright white inputs or oversized form chrome

```scss
.field {
  min-height: v.$control-height-md;
  padding: 0 v.$space-sm;
  border: v.$border-control; // 3:1 field edge (WCAG 1.4.11)
  border-radius: v.$radius-control;
  background: v.$background-dark;
  color: v.$text-primary;
}

.field:focus-visible {
  outline: none;
  border-color: v.$primary-color;
  box-shadow: 0 0 0 3px rgba(v.$primary-color, 0.2);
}

.field::placeholder {
  color: rgba(v.$text-secondary, 0.55);
  font-family: v.$font-family-primary, sans-serif;
  font-style: italic;
  opacity: 1;
}

.selectLike {
  min-height: v.$control-height-md;
  padding: v.$space-sm 2.5rem v.$space-sm v.$space-md;
  border: v.$border-control;
  border-radius: v.$radius-control;
  background: color.adjust(v.$background-dark, $lightness: -1%);
  color: v.$text-primary;
}

.selectLike:hover {
  background: v.$color-brand-primary;
  color: v.$color-brand-dark;
}
```

### 10.8 Table Shell

Do:

- keep headers sticky when scrolling
- use compact rows and strong numeric alignment

Do not:

- use heavy internal borders as the main organizing tool

```scss
.tableWrap {
  overflow: auto;
}

.table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
}

.table thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: v.$background-dark;
  border-bottom: 1px solid v.$border-soft;
  padding: 0.65rem 0.7rem;
}

.table tbody td {
  padding: 0.62rem 0.7rem;
  border-bottom: 1px solid v.$border-soft;
}
```

### 10.9 Chart Frame

Do:

- keep the chart inside a canonical panel shell

Do not:

- detach legends and controls into unrelated floating modules

```scss
.chartFrame {
  display: grid;
  gap: 0.75rem;
  padding: 0.9rem;
  background: v.$background-medium;
  border: v.$border-subtle;
  border-radius: v.$radius-md;
}

.chartToolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
}
```

### 10.10 Empty State

Do:

- preserve the parent panel shell
- explain what is empty and why

Do not:

- replace the whole page with a generic blank message

```scss
.emptyState {
  display: grid;
  gap: 0.35rem;
  justify-items: start;
  padding: 1rem;
  border: 1px dashed v.$border-soft;
  border-radius: v.$radius-md;
  color: v.$text-secondary;
}
```

## 11. Layout And Spacing

- Prefer CSS Grid for dashboard and data-page layouts.
- Cap every page workspace at `v.$page-max-width` (90%), centred. Edge to edge is not allowed.
- Keep gaps disciplined and reusable: `$panel-gap` (24px) between stacked dashboard panels, and 8–16px (`$space-sm`–`$space-md`) inside dense surfaces.
- Panels and controls should read as part of one system.
- Breakpoints: phones up to 640px (`$screen-small-max`), tablets 641–1007px, desktop from 1024px (`$screen-large`). The site navigation switches to its desktop bar at 1100px. Finer mobile steps are 320 / 375 / 414 / 480px.
- Touch targets are at least `$touch-target-min` (44px) on mobile, or 24px for inline text buttons.
- On mobile:
  - stack vertically
  - reduce spacing slightly (use the `$mobile-space-*` scale)
  - preserve the same hierarchy, not a different visual language
  - leave room for the fixed bottom nav (`76px + safe-area` bottom padding below 1100px)

## 12. Implementation Checklist For Codex

When styling a page per this document:

1. Import shared tokens first: `@use "styles/vars" as v;`
2. Import `sass:color` only if the module genuinely needs it.
3. Check whether a shared mixin belongs in `_panel.scss` before writing a local pattern.
4. Match the page archetype before matching individual components.
5. Reuse the canonical `DraftDashboard`-derived element family that best fits the use case.
6. Keep gradients restrained by default.
7. Treat glow, blur, and animation as optional emphasis layers.
8. Preserve accent-color identity where category, status, or position meaning matters.
9. If an element family is missing from this document, request a site example before finalizing a canonical rule.
10. Cap the page workspace at `v.$page-max-width` (90%).
11. Put controls inside the `Controls.module.scss` scope where possible, and use `$border-control` on form fields.
12. Before closing, sweep the rendered page for toenails, side-border miters and clipped corner radii (§2.6, §2.7), and check contrast: text 4.5:1, field edges and focus indicators 3:1.
13. After editing any `.module.scss`, confirm every selector is CSS-Modules *pure* (it contains a local class). Vitest stubs CSS, so an impure selector passes tests and only breaks the Next build.

## 13. Sandbox And Approval Workflow

The sandbox page is the canonical staging area for style approval before or during production rollout.

Primary sandbox surface:

- `web/pages/cssTestingGrounds.tsx`
- `web/pages/cssTestingGrounds.module.scss`

Rules:

1. Every new canonical element family should be represented in the sandbox when practical.
2. The sandbox should include dummy or reference examples for cards, tables, toggles, buttons, inputs, dropdowns, search boxes, chart frames, empty states, loading states, and other reusable primitives.
3. The sandbox is not a random demo page. It is the review surface for approving canonical UI behavior and appearance.
4. The sandbox must stay synchronized with this document and with the shared token system.

### 13.0 Canonical Approval Checklist

This is the required review order for canonical element approval.

Process rule:

1. Review exactly one checklist item at a time.
2. Use `DraftDashboard` as the canonical source first.
3. If `DraftDashboard` does not contain a strong enough example, use another rendered site surface and record that source explicitly.
4. Compare the sandbox or production implementation against the rendered reference before marking the item approved.
5. Do not move to the next item until the current item is marked `Approved`, `Rework Required`, or `Deferred`.

Checklist statuses:

- `Approved`: the family has an accepted canonical reference and an implementation direction strong enough for future Codex restyles.
- `Rework Required`: the family exists, but the current sandbox/production expression is not yet aligned well enough.
- `Deferred`: the family needs a stronger site example or a later dedicated pass before it should be treated as final canon.

| Review Order | Element Family | Primary Canonical Source | Current Status | Notes |
| --- | --- | --- | --- | --- |
| 1 | Page shell | `DraftDashboard` shell, then `underlying-stats` production pages for softened data pages | Approved | Use dashboard shell for operational layouts and the `underlying-stats` pages for calmer table-first shells. |
| 2 | Headers and title bands | `DraftDashboard` section headers, then `underlying-stats` / `playerStats` production headers | Approved | Includes page title, eyebrow, subtitle, utility row, and compact metadata context. |
| 3 | Panels and cards | `SuggestedPicks`, `MyRoster`, `DraftDashboard`, then production summary cards | Approved | Includes standard panels, softened data panels, left-accent cards, and compact summary cards. |
| 4 | Tables | `ProjectionsTable`, `DraftBoard`, `PlayerStatsTable`, `underlying-stats` production tables | Approved | Sticky headers, dense row spacing, numeric alignment, and compact footer/pagination behavior are canonical. |
| 5 | Buttons | `GameGrid.module.scss` (`.dateButtonPrev`) and compact dashboard utility buttons | Approved | `GameGrid` is the stronger dense-control reference than the earlier sandbox version. |
| 6 | Toggles | `GameGrid.module.scss` (`.modeToggle`) and `DraftSettings` segmented controls | Approved | Use the denser `GameGrid` behavior first, with `DraftSettings` as the grouped dashboard variant. |
| 7 | Inputs and selects | `ProjectionsTable`, `MyRoster`, `PlayerStatsFilters`, `DraftSettings` | Approved | Includes search boxes, text inputs, numeric inputs, selects, dropdown triggers, and field-row grouping. |
| 8 | State banners | `playerStats` and `underlying-stats` production pages | Approved | Loading, warning, error, stale-data, and empty-table banners should stay in-section, not page-replacing. |
| 9 | Chart frames | No locked `DraftDashboard` source; use strongest chart page reference when supplied | Deferred | Keep sandbox chart examples provisional until a stronger chart-first production example is documented. |
| 10 | Dialogs and overlays | Shared `ModalShell` composed by `DraftSummaryModal`, `ComparePlayersModal`, and `ImportCsvModal` | Approved | Canonicalize backdrop/shell/header/close/body/actions/footer; keep feature internals independent. |

Practical meaning:

- If a future Codex task says to restyle a page per this guide, it should follow this checklist order during implementation and approval.
- If the page introduces a new family not covered above, that work stops and moves into the missing-element workflow below.

### 13.0.1 Approval Matrix

Use this matrix when implementing or reviewing any canonical family.

| Element Family | Canonical Source Pattern | Source Type | Token Dependencies | Sandbox Example | Expected Interaction States |
| --- | --- | --- | --- | --- | --- |
| Page shell | `DraftDashboard` page shell for dashboard/bento layouts; `underlying-stats` production pages for softened data-page shells | `DraftDashboard` first, then other site surface | `$background-dark`, `$background-medium`, `$text-primary`, `$text-secondary`, `$border-soft`, `$shadow-panel`, `$radius-panel`, `panel-shell` | `cssTestingGrounds -> page-shells -> Dashboard shell`, `cssTestingGrounds -> page-shells -> Data-page shell` | Default, responsive stack, scroll behavior, compact utility-row alignment |
| Headers and title bands | `DraftDashboard` section headers for compact title bars; `underlying-stats` and `playerStats` production headers for data-page title/context treatment | Mixed: `DraftDashboard` plus production site surfaces | `$primary-color`, `$text-primary`, `$text-secondary`, `$background-dark`, `$border-soft`, `$radius-panel`, `panel-header`, `panel-shell` | `cssTestingGrounds -> page-shells` header examples | Default, compact/expanded density, responsive wrap, utility-link hover/focus |
| Panels and cards | `DraftDashboard` panel shell, `SuggestedPicks` left-accent cards, `MyRoster` compact summary cards, `underlying-stats` summary modules | `DraftDashboard` first, then other site surface | `$background-dark`, `$background-medium`, `$border-soft`, `$shadow-panel`, `$radius-card`, `$radius-panel`, `$primary-color`, `$text-primary`, `$text-secondary`, `panel-shell` | `cssTestingGrounds -> surfaces -> Standard panel`, `cssTestingGrounds -> surfaces -> Left-accent card` | Default, hover, selected/current, focus-visible, disabled when applicable |
| Tables | `ProjectionsTable` heavy analytics table, `DraftBoard` compact leaderboard table, `PlayerStatsTable`, `underlying-stats` production table shell | Mixed: `DraftDashboard` plus production site surfaces | `$background-dark`, `$background-medium`, `$border-soft`, `$text-primary`, `$text-secondary`, `$primary-color`, `$radius-panel`, `$shadow-panel`, `panel-shell`, `panel-scroll-surface` | `cssTestingGrounds -> data-display -> Analytics table` | Default, hover row, sticky header, sorted header, empty/loading/error-in-panel, pagination enabled/disabled |
| Buttons | `GameGrid.module.scss` dense date-nav buttons, with compact dashboard utility buttons from `DraftSettings` as secondary reference | Other site surface first, then `DraftDashboard` | `$control-height-sm`, `$control-height-md`, `$radius-control`, `$primary-color`, `$background-dark`, `$text-primary`, `$text-button`, `$border-soft`, `$focus-ring` | `cssTestingGrounds -> controls -> Button set` | Default, hover, active/pressed, focus-visible, disabled |
| Toggles | `GameGrid.module.scss` `.modeToggle` as the strongest dense segmented control; `DraftSettings` segmented rails as grouped dashboard variant | Other site surface first, then `DraftDashboard` | `$control-height-sm`, `$control-height-md`, `$radius-control`, `$primary-color`, `$background-dark`, `$text-primary`, `$text-secondary`, `$border-soft`, `$focus-ring` | `cssTestingGrounds -> controls -> Segmented toggle` | Default, hover, active/selected, focus-visible, disabled |
| Inputs and selects | `ProjectionsTable` / `MyRoster` search field behavior, `PlayerStatsFilters` select behavior, `DraftSettings` base select/input density | Mixed: `DraftDashboard` plus production site surfaces | `$control-height-md`, `$radius-control`, `$background-dark`, `$background-medium`, `$text-primary`, `$text-secondary`, `$primary-color`, `$color-brand-dark`, `$border-soft`, `$focus-ring`, `$font-family-primary` | `cssTestingGrounds -> controls -> Search and filter row` | Default, placeholder, hover, focus-visible, open menu, selected option, disabled |
| State banners | `playerStats` and `underlying-stats` production in-section loading/warning/error/empty banners | Other site surface | `$background-dark`, `$background-medium`, `$text-primary`, `$text-secondary`, `$primary-color`, `$warning-color`, `$danger-color`, `$border-soft`, `$radius-card` | `cssTestingGrounds -> surfaces -> Empty state / loading banner examples` | Loading, warning, error, empty, stale-data/cached-warning, optional secondary action |
| Chart frames | No locked chart-first production reference yet; use `start-chart` framing only as a temporary fallback until a stronger chart page is documented | Deferred to other site surface | `$background-dark`, `$background-medium`, `$border-soft`, `$text-primary`, `$text-secondary`, `$primary-color`, `$radius-panel`, `$shadow-panel`, `panel-shell` | `cssTestingGrounds -> data-display -> Chart frame` | Default, hover on toolbar controls, focus-visible on controls, legend visibility, loading/error/empty chart states |
| Dialogs and overlays | Shared `ModalShell` with Draft Summary, Compare Players, and CSV Import as production compositions | Mixed DraftDashboard production references | `$mobile-z-index-modal`, `$background-dark`, `$background-medium`, `$border-soft`, `$text-primary`, `$text-secondary`, `$primary-color`, `$control-height-md`, `$border-radius-lg`, `custom-scrollbar` | `cssTestingGrounds -> dialogs -> Canonical modal shell` | Open, bounded scroll, backdrop dismissal where supported, close focus/keyboard, wrapping actions, mobile viewport fit |

Source-selection note:

- `Source Type` should be copied into future implementation notes so it stays obvious whether the family is truly `DraftDashboard`-derived or was promoted from another site surface.
- When multiple sources are listed, the first one is the strongest visual reference and the others exist to fill gaps in behavior or density.

Token-usage note:

- The token list above is intentionally family-level, not exhaustive per selector.
- If a future implementation needs a new shared color, spacing, shadow, radius, or focus value beyond these, add it to `vars.scss` rather than introducing a feature-local literal.

### 13.1 Order Of New Showcase Items

When a new element is being actively reviewed:

1. Add the new showcase item near the top of `cssTestingGrounds`.
2. Do not bury newly added review items at the bottom of a long showcase page.
3. Once the item is approved, it may remain in place as a permanent reference or be reorganized into the stable showcase grouping.
4. During active iteration, optimization for fast review takes priority over long-term showcase ordering.

### 13.2 Approval Flow

For each new or revised canonical element:

1. identify the canonical source pattern or closest reference
2. define or verify tokens in `vars.scss` / `_panel.scss`
3. build the sandbox example
4. refine until approved visually
5. update `tasks/TASKS/rules/fhfh-styles.md` with the final canonical rule
6. apply the approved pattern in production pages/components

### 13.3 Sync Requirements

When a canonical styling decision changes, the following layers must stay aligned:

- `tasks/TASKS/rules/fhfh-styles.md`
- `tasks/TASKS/rules/brand-style-cheat-sheet.md` (token front matter and quick rules)
- `web/styles/vars.scss`
- `web/styles/_panel.scss`
- `cssTestingGrounds`
- production implementation files

If one of these changes without the others, the style system is drifting and should be corrected.

Required maintenance rule:

- A change is not complete just because the production page looks correct.
- Canonical styling work is only complete when the documentation layer, token/mixin layer, sandbox layer, and production layer agree with each other.

Layer responsibilities:

- `tasks/TASKS/rules/fhfh-styles.md`
  - defines the canonical rule, approval status, source references, and interaction expectations
- `web/styles/vars.scss`
  - defines shared tokens for colors, spacing, radii, shadows, focus, and control sizing
- `web/styles/_panel.scss`
  - defines shared surface primitives and shared panel/header/body helpers
- `cssTestingGrounds`
  - shows the canonical sandbox example for review and posterity
- production implementation files
  - prove that the pattern works in a real page/component context

When each layer must be touched:

- If the visual rule changes, update `tasks/TASKS/rules/fhfh-styles.md`.
- If a shared color, size, spacing, shadow, focus, or radius value changes, update `vars.scss`.
- If a shared shell/header/body surface rule changes, update `_panel.scss`.
- If the canonical example for the family changes, update `cssTestingGrounds`.
- If the change is being shipped on a real page, update the production implementation too.

Allowed exceptions:

- A production-only exploratory change may temporarily skip sandbox or guide updates while the pattern is still under active review.
- But that temporary state must be called out as provisional and cannot be treated as final canon.

Required drift check before closing a styling task:

1. Confirm the family exists in the checklist and matrix in `tasks/TASKS/rules/fhfh-styles.md`.
2. Confirm all referenced tokens and mixins exist.
3. Confirm the sandbox example matches the current approved production expression, or explicitly document why it is deferred.
4. Confirm the production implementation is using the shared token/mixin layer rather than local literals where reuse is expected.
5. Confirm any deferred items are labeled as deferred rather than implicitly approved.

What counts as drift:

- a new production button/card/table style that is not documented in the guide
- a new token used in production that is not represented in the canonical rules
- a sandbox primitive that no longer resembles the approved production/source reference
- a guide entry that describes a pattern no longer reflected in shipped pages
- an interaction state documented in the guide but missing from the sandbox or production implementation

Codex close-out rule:

- When finishing any future canonical styling task, explicitly mention which layers were updated and whether any layer was intentionally deferred.

### 13.4 Missing Element Workflow

If Codex encounters an element family that is not covered well enough here, it must treat that as a blocked canonicalization step rather than an invitation to improvise.

Trigger conditions:

- the element family does not appear in the approval checklist or matrix
- the guide mentions the family only as a gap or deferred item
- the closest existing reference is clearly a poor fit
- the sandbox example exists but is still marked provisional or deferred
- the element’s interaction model is materially different from any approved family already documented here

Required process:

1. Stop before inventing a final canonical pattern.
2. Identify the missing family in plain language.
3. Search `DraftDashboard` first for the closest usable analogue.
4. If `DraftDashboard` does not contain a strong enough reference, look for another rendered site surface.
5. If no strong rendered site surface exists, request a site example from the owner before writing a final canonical rule.
6. If the owner provides an example, record the source route/component in this guide.
7. Add or update any required shared tokens in `vars.scss` or `_panel.scss`.
8. Add the new family to `cssTestingGrounds` near the top of the page while it is under review.
9. Document the family in the approval checklist and approval matrix.
10. Only after those steps are complete should the family be rolled into production as canonical.

What Codex may do while blocked:

- use a temporary, clearly non-canonical local treatment only if needed to unblock unrelated work
- leave a note that the family is provisional and awaiting owner-supplied reference
- defer the element formally instead of pretending it is approved

What Codex must not do:

- silently invent a site-wide canonical style from general taste
- promote a one-off local implementation to canonical without documentation
- treat an unreviewed sandbox sketch as a final source of truth
- skip the owner-reference step when the family is still listed in `Known Gaps`

Owner request format:

When asking for a missing example, Codex should ask for:

1. a rendered route or page where the element already exists, if one exists
2. the specific element to copy from that page
3. any behavioral expectation that is not obvious from the screenshot alone

Required documentation after owner response:

- add the new family or variant to the checklist
- add the source type (`DraftDashboard` or other site surface) to the approval matrix
- add the sandbox example reference
- add the token dependencies
- note whether the family is now `Approved`, `Rework Required`, or `Deferred`

## 14. Known Gaps

The following element families still need site examples before their canonical rules should be considered final:

- chart-first layouts with large standalone charts, legends, and chart toolbars
- plain content sections for text-heavy explanatory pages
- advanced dropdown/action-menu popovers
- pagination/load-more patterns
- page-level empty states
- inline content-flow callouts and notices

### 14.1 Repository Reference Candidate Registry

The repository and current rendered routes are authoritative reference inputs. Recording a candidate here does not promote it to final canon; `Deferred` families still require an explicit later approval pass.

| Family | Current repository/rendered reference | Status |
| --- | --- | --- |
| Data-page hero/header with breadcrumbs and metadata | `underlying-stats/playerStats` and Team HQ production headers | Approved for the softened data-page archetype |
| Chart-first page/grid/toolbar/legend | `/wigoCharts`, `/trends`, and `/start-chart` | Candidate collected; chart-frame canon remains Deferred pending a focused comparison pass |
| Advanced dropdown/action menu | `cssTestingGrounds` control example plus current Game Grid/draft utility controls | Candidate collected; advanced popover canon remains Deferred |
| Load-more pagination | `underlying-stats/playerStats` first-100 plus bounded next-100 contract | Approved for table-heavy landing pages; numbered pagination remains valid for detail/admin contexts |
| Page-level empty state | Homepage off-season slate and current no-results landing shells | Candidate collected; page-level canon remains Deferred |
| Inline content callout | Rankings experimental-toolkit roadmap and current source/freshness notes | Candidate collected; content-flow callout canon remains Deferred |

### 14.2 Token Drift Register (2026-11-07)

These are known mismatches between this guide's intent and the shipped code. Each needs a code change, not just a docs change.

| Drift | Detail | Direction |
| --- | --- | --- |
| Chrome literals | Done 2026-11-07: Header, nav, bottom nav, footer and user menu now use the §7.9 `$chrome-*` tokens (compiled CSS unchanged) | Closed |
| Controls field contrast | Done 2026-11-07: `Controls.module.scss` input and select edges use `$border-control-color` (3.35:1); buttons, summary and checkboxes keep `$border-secondary` | Closed |
| Two radius scales | `$radius-*` (4/6/10/16) and `$border-radius-*` (4/8/12/16) both in use (35 vs 41 files) | New work uses `$radius-*`; migrate opportunistically |
| Two spacing scales | `$space-*` (2/4/8/16/24/32/48/64) and `$mobile-space-*` (4/8/12/16/20/24/32/40) | Keep both; don't add a third |
| Surface naming | `$background-medium` is darker than `$background-dark`; the body is `$background-light` `#202020` | Document only (renaming would churn about 100 files) |
| Faux-bold fonts | Done 2026-11-07: Roboto Condensed loads 300-700. Train One still has one weight | Train One rules move to 400 page by page in the toenail backlog |
| `$error-color` | Aliases the yellow `$focus-color` | Use `$danger-color` for errors; retire the alias |
| Position vs chart colours | `$draft-position-colors` differs from the legacy `$color-orange/-purple/-teal` | Position identity uses the map only |

## 15. Next Expansion Targets

This file structure is now the required framework. Later sub-tasks should expand it by:

1. defining explicit page-archetype rules
2. tightening the brand/non-negotiable rules
3. defining typography, color, and border rules more precisely
4. adding explicit SCSS examples for each component family
5. linking every canonical family to sandbox examples and approval workflow

## 16. External Extraction Cross-Check (designmd.me, 2026-11-06)

TJ ran a designmd.me extraction of production (6 pages, from `/draft-dashboard`). It measures rendered values, so it confirms what users see but cannot name tokens or intent. This is how its findings map onto the system:

| designmd token | Value | Actual source | Verdict |
| --- | --- | --- | --- |
| `primary` | `#14A2D2` | `$primary-color` | Confirmed |
| `canvas` | `#202020` | `globals.css` body / `$background-light` | Confirmed; added to §7.1 |
| `surface` | `#131518` | `$background-medium` | Confirmed; documented as darker than `$background-dark` |
| `link` | `#FFC857` | `$color-gold-400` | Mislabelled: gold is a highlight (§7.2), links are primary |
| `body` / `muted` | `#F4F8FB` / `#D9E2EA` | `$color-brand-white` / `$color-neutral-200` | Confirmed as cool UI greys |
| `success` | `#A7B4C0` | `$color-neutral-400` | Mislabelled: it is a neutral; success is `#00ff99` |
| `accent-1/4/5`, `link-hover` | `#B5C1CC`, `#122A34`, `#33414A`, `#263139` | Site chrome literals | Real; now §7.9 and the drift register |
| `accent-3` card, `card-2` violet | `#3B82F6`, `#A78BFA` | C and RW position colours | Not generic card styles; position identity only (§7.7) |
| Train One badges | 18px | Position and title labels via `$font-family-accent` | Train One is the accent font, not decorative-only |
| Roboto body, Roboto Condensed headings | various | `globals.css` default + `$font-family-primary` | Confirmed; loading facts added to §8 |
| Focus `rgb(255,193,8)` 3px on inputs | | `globals.css` / `$focus-color` | Confirmed as the fallback; canonical focus is primary (§9.6) |
| Card hover glow `0 0 18px` cyan | | Legacy page styles | Rejected as canon: no coloured glow (§2.6) |

Claims that are rejected outright:

- "No status ramp". The semantic tokens exist (§7.4); production simply showed few of them.
- "Derived light theme". The site is dark only (§2.1).
- "Spacious, breathing layouts, 48px section bands". This contradicts the density rules (§2.3).
- "Use primary liberally". The primary is dominant but should guide attention, not flood the page (§7.2).

Adopted from it: the DESIGN.md-style token front matter (now in `brand-style-cheat-sheet.md`), the measured typography calibration points (§8.5), the chrome inventory (§7.9, §9.14) and the drift list (§14.2).
