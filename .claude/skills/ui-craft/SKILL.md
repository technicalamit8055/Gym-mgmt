---
name: ui-craft
description: Enforce GymBook's house design system and prevent generic "AI slop" UI whenever creating, editing, or redesigning any front-end view, component, layout, or CSS in `public/`. Use on every UI, styling, layout, or visual change.
---

# UI Craft & Anti-AI-Slop Rules

Every UI change in GymBook must look like an intentional, cohesive part of this product—never a generic AI-generated SaaS template.

Before writing or editing any UI or CSS, read [`design-decisions.md`](../../../design-decisions.md) if you haven't already in this session, and inspect the target view (`public/js/views/`) and its existing styles (`public/css/`) so your change matches the screen's existing structure and density.

## 1. Banned "AI Slop" Patterns

Do **not** introduce any of the following, even when asked to "make it look modern" or "polish the UI":

- **Generic AI gradients & glow soup**: No purple/indigo/pink mesh gradients, no gradient text on headings, no `linear-gradient(...)` backgrounds on cards, badges, or every button. Reserve `--brand-glow` / `--brand-soft` for their intended subtle roles.
- **Gratuitous glassmorphism**: Do not slap `backdrop-filter: blur(...)` and translucent backgrounds onto cards or panels that sit on solid `--surface` / `--bg`.
- **Emoji as UI icons**: Never use `✨`, `🚀`, `🔥`, `💡`, `✅`, etc. as section icons, button icons, or status badges. Use the project's SVG icon helpers (`public/js/navIcons.js`, `public/js/artIcons.js`) or clean inline SVGs.
- **SaaS marketing fluff inside operational screens**: No "Unlock your potential" hero banners, no decorative AI sparkles, no filler subtitles explaining obvious controls. Write concise, operational copy for front-desk staff, owners, and members.
- **Cookie-cutter bento/KPI-card bloat**: Do not force every screen into "3–4 identical stat cards + chart + table" when a focused list, toolbar, or single-purpose flow fits better.
- **Over-rounded pills & bouncy micro-animations**: Do not use `border-radius: 9999px` on cards or large containers, and do not add `transform: scale(...)` hover bounces, pulse rings, or shimmer/fade-in-up animations on static UI.
- **Competing primary CTAs**: One clear primary action per view or modal using `--brand` + `--on-brand`. Secondary actions stay neutral (`--surface-2` / `--border`).
- **New frameworks or utility classes**: GymBook is vanilla JS + hand-written CSS. Never introduce Tailwind-style utility soup, inline `style="..."` layout hacks, or external UI libraries.

## 2. GymBook House Style & Token Rules

All rules below are checked by `tests/designSystem.test.js` (runs with `npm test`).

### Colour & Contrast
- **Tokens only**: Use `--bg`, `--bg-alt`, `--surface`, `--surface-2`, `--border`, `--text`, `--muted`, status tokens (`--green`, `--red`, `--amber`, `--blue`, `--violet`), and brand tokens. **Never write raw hex colors in component rules.**
- **Brand roles**:
  - `--brand` is a **fill**.
  - Brand-coloured **text, icons, and focus** use `--brand-ink`.
  - Text/icons **on** a brand fill use `--on-brand` (never `color: #fff`).
- **Fixed-colour roles**: Check-in methods, macro/diet tones, `.pl-new`, `.pf-modal`, `.cl-new`, landing/operator/coach-chat surfaces have intentional fixed roles—do not re-theme them.

### Typography, Spacing & Shape
- **Font**: Self-hosted `Inter Variable` (already configured in `public/css/app.css`). Use `font-variant-numeric: tabular-nums` for numbers, prices, timers, counts, and tables so columns align cleanly.
- **Type scale**: Use `--text-caption` (11px), `--text-label` (12px), `--text-small` (13px), `--text-body` (14px), `--text-body-lg` (15px), `--text-lead` (16px), `--text-title-sm` (18px), `--text-title` (20px), `--text-headline` (24px), `--text-display-sm` (30px), `--text-display` (40px). Never introduce half-pixel sizes in new code.
- **Spacing scale**: Use `--space-xs` (4px), `--space-sm` (8px), `--space-md` (12px), `--space-lg` (16px), `--space-xl` (24px), `--space-2xl` (32px), `--space-3xl` (48px). Put `gap` on the parent container rather than ad-hoc margins on children.
- **Radius & Controls**: Use `--radius` (12px), `--radius-sm` (9px), `--radius-lg` (16px), `--btn-radius` (10px), and `--control-h` / `--control-h-sm` so mixed toolbars align.
- **Elevation & Motion**: Use `--shadow-sm`, `--shadow`, `--shadow-lg`, `--hairline` (1px inset top highlight), and `--ease` (`cubic-bezier(0.2, 0.7, 0.2, 1)`).
- **Layers**: Anything floating over the page must use the `--z-*` scale (`sticky` 20 → `splash` 2000). Raw `z-index` (0–15) is only for local stacking inside one component.

### Focus, Cascade & Themes
- **Focus**: Never write `outline: none` on `:focus` / `:focus-visible` without a replacement in the same rule. Let the global `:focus-visible` rule handle buttons/links; inputs that highlight their border use `border-color: var(--focus); box-shadow: var(--ring)`.
- **Cascade**: Fix selector specificity instead of adding `!important`. Never write per-theme component overrides like `body:not([data-theme=...]) .x { ... }`—change a token instead.
- **Themes & Platforms**: Every UI change must hold up in **both dark and light modes** (including the member app's true-black dark mode) and **both desktop and mobile / Android WebView** (44px touch targets, no horizontal overflow).

## 3. Workflow for Every UI Change

1. **Reuse before inventing**: Check `public/js/ui.js`, `public/js/widgets.js`, and `public/css/app.css` (or `coaching.css` / `site.css` / `trainer.css` when editing those surfaces) for existing cards, toolbars, modals, chips, and empty states.
2. **Design with restraint**: Establish clear visual hierarchy through spacing (`--space-*`), type scale (`--text-*`), and surface contrast (`--bg` vs `--surface` vs `--surface-2` + `--border` + `--hairline`)—not decoration.
3. **Run the design-system ratchet**:
   ```bash
   npm test
   ```
   Fix any token, contrast, `!important`, or focus violations reported by `tests/designSystem.test.js`.
4. **Visually verify**: Use the `run-gymbook` skill (`node .claude/skills/run-gymbook/driver.mjs`) to capture desktop and `--mobile` screenshots of the changed screen and inspect them before finishing.
