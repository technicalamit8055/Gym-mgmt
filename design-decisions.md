# Design decisions
Written by GUIdance. Edit a line here or run /guidance spacing or shape to change it. Review treats what is listed as intended.

- Product: GymBook — gym, library and coaching-institute management (staff desk app) plus each business's member/student app, for owners, front-desk staff and members, used on both desk and touch (README)
- Platforms: web, Android (Capacitor WebView), installable PWA (found in code)
- Stack: vanilla JS views + hand-written CSS, no framework or UI library; Node 22 / Express server (found in code)
- Style: house style (found in code)
- Light theme: yes (found in code)
- Dark theme: yes; switched by toggle, and the member app follows the system setting until the member picks; default dark for staff, system for members (found in code)
- Feel: bold, energetic for gyms; calm for library and coaching (judgment, from the palettes)
- Brand colour: one per vertical preset, chosen by the owner in Settings (`themes` in src/verticals.js) as primary (found in code)
- Surfaces: tinted with the preset's hue in dark mode, near-grey in light mode, true black for the member app's dark mode; accents: one (found in code)
- Density: default; tuned: --control-h 38px (44px on touch), --control-h-sm 32px (38px on touch); pages: none (found in code)
- Shape: soft; tuned: --radius 12px, --radius-sm 9px, --radius-lg 16px, --btn-radius 10px; pages: none (found in code)
- Token source: public/css/app.css (`:root`, the gym and library presets, "Derived theme tokens", "light mode"), public/css/coaching.css (coaching presets), public/css/site.css (`.site` palette for institute websites) (found in code)
- Off-scale values moved: layering (all floating z-index values onto --z-*), type and gap values that already matched a step (onto --text-* and --space-*) (judgment)
- Left as is: half-pixel font sizes (12.5px, 13.5px...) and off-scale spacing, because snapping them restyles every screen; tracked by tests/designSystem.test.js (judgment)
- Accepted risks: none

## Fixed-colour roles (not theme colours, on purpose)

These stay the same in every preset, so a meaning learned once never moves. They are intended, not findings:

- Check-in methods: blue code, orange QR, green biometrics, violet "who's inside" (`.ck-card`, `.topbar-icon[data-tone]`).
- Macros and diet: protein blue, carbs amber, fats coral, water sky, and only on the data marks (macro rings, bars and dots; the water in the glass). Labels, card backgrounds, icons and buttons on the Diet tab stay neutral. Calories use the accent (gauge, meal bars, the current meal). Meals have no colours of their own. Status keeps red (over budget) and green (on target). Like a YAZIO-style tracker: one accent, the macro set, neutrals. The Diet tab reads the shared `--macro-*` tokens, so Home and Diet show the same three colours.
- Member Home and Workout follow the same rule: neutral cards (no brand washes, tinted borders or per-tile tones), the accent on the primary action, the key ring or number, and links. Muscle groups get no colour of their own. Status chips (Booked) keep their green.
- The verified-food tick (`--verified`), the store tab bar's blue (`.portal-tabbar.is-store`).
- The Plans page's blue header action and plan-form dialog (`.pl-new`, `.pf-modal`, `.pf-form`, `.cl-page-btn.active`), and the Classes page's orange "New class" (`.cl-new`).
- The landing, operator console and coach-chat surfaces, which carry their own palettes.
- Rank tiers: `--tier-silver` … `--tier-radiant` (Silver, Gold, Platinum, Emerald, Diamond, Master, Grandmaster, Radiant), a bright set in dark mode and a deep set in light mode, each 4.5:1 on every preset's surfaces and its own 16% chip (`.rank-chip[data-tier]`).

A fixed role still has to pass contrast: in light mode its text is deepened (`color-mix(in srgb, <tone> 55–60%, #000)`).

## Rules for UI changes

Checked by `tests/designSystem.test.js`, which runs with `npm test`.

**Colour**
- Take every colour from a token: `--bg`, `--bg-alt`, `--surface`, `--surface-2`, `--border`, `--text`, `--muted`, the status set (`--green`, `--red`, `--amber`, `--blue`, `--violet`), and the brand set below. Never a hex in a component rule; new literals fail the ratchet.
- `--brand` is a **fill**. Brand-coloured **text, icons and focus** use `--brand-ink`: equal to `--brand` in dark mode, deepened per preset in light mode to hold 4.5:1 on a `--brand-soft` chip (WCAG 1.4.3).
- A label on a brand fill uses `--on-brand`. Each preset sets its own, because "readable on this colour" isn't a function of the colour. Don't write `color: #fff` on a brand fill.
- Adding a preset: add it to `themes` in src/verticals.js, give it a block with every surface token, `--brand`, `--brand-soft`, `--brand-glow` and `--on-brand`, plus a light-mode `--brand-ink` line. The test checks every preset in both modes for text, muted, brand ink, focus and label contrast.
- Light-mode status colours are the deep set (`#047857`, `#b91c1c`, `#92400e`, `#1d4ed8`, `#6d28d9`) so status text passes on its own tinted chip.

**Focus and keyboard** (WCAG 2.4.7, 1.4.11)
- Keyboard focus is `outline: var(--focus-width) solid var(--focus); outline-offset: var(--focus-offset)`. The global `:focus-visible` rule already does this: usually you write nothing.
- Fields whose border lights up use `border-color: var(--focus); box-shadow: var(--ring)` on `:focus`.
- Never `outline: none` on a focus rule without a replacement in the same rule. A tint (`background: … 6%`) or a soft glow is not a focus indicator.
- Prefer outline over box-shadow for focus: a later rule that restyles the shadow erases a shadow ring.
- `--brand-ink`, `--focus` and `--ring` resolve where they are declared (body). A component that rebinds `--brand` must rebind all three, as `.pf-modal` does.
- Forced-colour mode gets a `CanvasText` outline from one `@media (forced-colors: active)` block: the only sanctioned `!important` for focus.

**Type, spacing, layers**
- Font sizes: `--text-caption` 11, `--text-label` 12, `--text-small` 13, `--text-body` 14, `--text-body-lg` 15, `--text-lead` 16, `--text-title-sm` 18, `--text-title` 20, `--text-headline` 24, `--text-display-sm` 30, `--text-display` 40. New code uses a step, not a half pixel.
- Spacing: `--space-xs` 4, `--space-sm` 8, `--space-md` 12, `--space-lg` 16, `--space-xl` 24, `--space-2xl` 32, `--space-3xl` 48. Put gaps on the parent.
- Anything that floats over the page uses the `--z-*` scale (sticky 20 < bar 30 < nav 40 < fab 44 < modal 60 < drawer 70 < takeover 80 < toast 90 < popover 1000 < celebrate 1100 < splash 2000). Raw `z-index` 0–15 only for stacking inside one component.

**Cascade**
- Fix specificity instead of adding `!important`; the count can only fall.
- No per-theme override that re-colours one component (`body:not([data-theme=…]) .x { color: #fff }`): change a token instead.
