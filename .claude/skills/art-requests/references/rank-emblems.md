# Rank-tier emblems

**Status:** delivered 2026-12-04. All eight are in `public/images/ranks/<tier>.webp`
(512 px, 26–111 KB) and listed in `RANK_ART`. The user also sent a bronze shield
that matches no tier; it was not used.

**For:** muscle ranks (`public/js/views/portalRanks.js`). The emblems are shown
on the rank-up takeover (128 px), the ranks screen's athlete hero (64 px), the
Workout tab's ranks card (44 px) and the pillar rows (32 px). The SVG shield
(`rankEmblem`) stays as the fallback for any tier without art. The division
("Gold II") is always written next to the emblem, so there is one picture per
tier. To replace one, run the steps below with the new PNG; the filename stays
the same.

**Files wanted:** `silver.png`, `gold.png`, `platinum.png`, `emerald.png`,
`diamond.png`, `master.png`, `grandmaster.png`, `radiant.png`. Square,
transparent PNG, about 1024 px.

**When they arrive:**
1. Prepare each one: `node .claude/skills/art-requests/prepare.mjs <tier>.png public/images/ranks/<tier>.webp 512`.
2. Add the tier names to `RANK_ART` in `public/js/views/portalRanks.js`.
3. Screenshot the rank-up and the ranks screen (dark and light, mobile and desktop).
4. Set the status here to delivered.

## Shared style prompt (send first, then one tier at a time)

> Original fantasy-sport rank emblem for a fitness app, centered, front-facing, symmetrical heraldic crest, polished metal and gem materials, crisp clean edges, soft studio lighting, a thin dark outline so it reads on both black and white backgrounds, transparent background, no text, no letters, no numbers, no background glow or scenery, square 1:1. Each tier in this series looks more elaborate than the last, all in one consistent style. Not based on any existing game's rank icons.

## Per tier

Colours are the app's `--tier-*` tokens (dark-mode set) in `public/css/app.css`.

| # | Tier | Add to the prompt |
|---|---|---|
| 1 | Silver | Brushed silver (#c4ccd6), plain shield with small swept wings, minimal ornament |
| 2 | Gold | Bright gold (#f3c64f), shield framed by a laurel wreath |
| 3 | Platinum | Polished platinum with aqua-teal accents (#8fe0dc), wider wings, small central gem |
| 4 | Emerald | Green metal with a large cut emerald at the centre (#41d99a), layered wings |
| 5 | Diamond | Ice-blue crystal (#85c6ff), faceted diamond crest, sharp crystalline points |
| 6 | Master | Lavender-violet (#cfaeff), crowned crest with an amethyst, ornate wings |
| 7 | Grandmaster | Crimson-coral (#ff9494), crowned crest with stylised horns and flame-shaped wings |
| 8 | Radiant | Rose-pink and pearl-white (#ffa3da), crest with a sunburst halo of light rays behind it, the grandest of all |
