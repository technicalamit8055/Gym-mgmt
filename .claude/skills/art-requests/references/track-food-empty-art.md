# Track food empty-state art — DELIVERED 2026-12-04

Pictures for the empty tabs of the member Track food page (`emptyState` in
`openFoodSearch`, `public/js/views/portal.js`). Shown at 120 px above the
title and one line of text, on the page background: true-black dark mode and
the near-white light theme. Match the meal-slot icons (`public/images/meals/`):
soft glossy 3D, light from the top left.

Requested files (1024 px square PNG, transparent background):

| File | Slot key | Tab, shown when |
|---|---|---|
| empty-recent.png | recent | Recent, nothing logged yet (the one asked for first) |
| empty-favorites.png | favorites | Favourites, none saved |
| empty-meals.png | meals | Meals, no saved meals |
| empty-plans.png | plans | Plans, no saved coach plans |

When they arrive: `node .claude/skills/art-requests/prepare.mjs <in.png> public/images/empty/<key>.webp 240`,
then add the key to `QT_EMPTY_ART` in `public/js/views/portal.js`. Any subset
works; a key not in the set keeps the round line icon.

Delivered: all four as `public/images/empty/<key>.webp` (240 px, 9-14 KB each), switched on in `QT_EMPTY_ART`; checked on true-black dark and light, 390 px wide.
