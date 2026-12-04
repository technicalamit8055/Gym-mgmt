---
name: dark-steel
description: GymBook's tactical, low-glare design pattern (the Dark Steel preset) — accent restraint, crisp borders over shadows, bold workout-number tokens (--num-*), frosted overlay sheets (--sheet-*), rank-tier colours (--tier-*), and the token-only way to add or tune a theme preset. Use together with ui-craft on every UI change in `public/`, especially member-app workout screens, numbers, overlays, badges and theme presets.
---

# Dark Steel design pattern

The house direction for GymBook UI, member app first: a dim gym floor, read at
arm's length mid-set. Load `ui-craft` too; its rules still apply, and where they
conflict, ui-craft wins.

The pattern lives in tokens in `public/css/app.css` (`:root`, the
`body[data-vertical='gym'][data-theme='steel']` preset, "Derived theme tokens",
"light mode"). New UI uses these tokens so it looks right in Dark Steel **and**
stays unchanged in every other preset. Never hard-code steel colours into a
component.

## 1. Principles

- **Low glare.** Surfaces step apart by shade (`--bg` < `--surface` < `--surface-2`), separated by a 1px `--border` and `--hairline`. Use `--shadow-sm` / `--shadow` / `--shadow-lg`, never a literal shadow: steel sets them close to flat.
- **The accent is earned.** `--brand` (fill) / `--brand-ink` (text, icons) goes on the one primary action, live timers, and the key live number. Labels, headings, icons for navigation and secondary buttons stay neutral (`--text`, `--muted`, `--surface-2`). If a screen has more than ~3 accent spots, remove some.
- **No decorative glow.** No brand-tinted radial washes, coloured drop shadows or glow rings on new components. Where a wash already exists, route it through a token (like `--sheet-glow`) so a preset can switch it off.
- **Off-white, not white.** Text is `--text`; never `#fff` on a surface. Label on a brand fill is `--on-brand` (steel's accent is light, so white text on it is unreadable).

## 2. Workout numbers (`--num-*`)

Any weight, rep count, timer, target or session total uses the role tokens, plus `font-variant-numeric: tabular-nums`:

| Role | Size | Weight |
|---|---|---|
| Rest/countdown timer | `--num-size-timer` | `--num-weight-timer` |
| Weight / reps typed into a set | `--num-size-input` | `--num-weight-input` |
| Session totals (duration, volume, sets) | `--num-size-stat` | `--num-weight-stat` |
| A logged (ticked) set | — | `--num-weight-done` |

- Tracking: `letter-spacing: var(--num-tracking)`.
- Colour of the single key live number: `var(--num-accent)` (plain text by default, the accent in steel).
- Units ("kg", "reps") and captions stay `--muted` at `--text-label` / `--text-small`, so the figure dominates.
- A new number role? Add a token on `:root` whose default keeps today's look, then tune it in the steel block.

## 3. Overlays (`--sheet-*`)

Dialogs, bottom sheets and floating panels over content:
`background: radial-gradient(…, var(--sheet-glow), transparent …), var(--sheet-surface)`, `backdrop-filter: var(--sheet-blur)`, `box-shadow: var(--sheet-shadow)`; backdrops use `var(--backdrop-glow)`. Frost (blur + translucency) is only for things that float over content, never for cards on a solid page (ui-craft bans that).

## 4. Rank tiers (`--tier-*`)

Silver, Gold, Platinum, Emerald, Diamond, Master, Grandmaster, Radiant: `--tier-silver` … `--tier-radiant`. Fixed roles, the same in every preset; light mode swaps in a deep set automatically.

- Use the component: `<span class="rank-chip" data-tier="gold">Gold</span>` (tier text on a 16% tint of itself).
- For other tier visuals, colour text/icons with `var(--tier-x)` and fills with `color-mix(in srgb, var(--tier-x) 16%, transparent)`. Don't invent new tier hexes or use raw tier colours as large solid fills behind text.
- `tests/designSystem.test.js` checks every tier at 4.5:1 on every preset's surfaces and its chip, in both modes. Changing a tier colour means re-passing it.

## 5. Adding or tuning a preset

1. Add the id to `themes` in `src/verticals.js` and to the swatch list in `public/js/views/settings.js`.
2. Add a `body[data-vertical='…'][data-theme='…']` block with every surface token, `--brand`, `--brand-soft`, `--brand-glow`, `--on-brand`; optionally `--shadow*`, `--num-*`, `--sheet-*`, `--num-accent`.
3. Add a light-mode block if its surfaces differ from the shared light set (reset shadows and `--sheet-*` there: the dark block outranks `body[data-mode='light']`), plus its light `--brand-ink` line.
4. If the member app's true-black dark mode should not apply, add a `body[data-app='member'][data-mode='dark'][data-vertical='…'][data-theme='…']` block.
5. Never write `body[data-theme='x'] .component { … }`. If a component looks wrong in one preset, give it a token (e.g. `--f-on-accent`) and set that.

## 6. Verify

- `npm test`: contrast for every preset, tier contrast, ratchets. Lower a ratchet baseline when your change reduces the count.
- Screenshots with `run-gymbook`: switch the gym to `steel` (`api owner PATCH api/platform/tenant '{"theme":"steel"}'`), then check dark and light (`member_app_mode` / `app_mode` in localStorage), mobile and desktop. Then switch back to `flame` and confirm the existing look is unchanged.
