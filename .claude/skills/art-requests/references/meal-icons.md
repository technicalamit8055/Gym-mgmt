# Meal-slot art icons — DELIVERED 2026-12-04

Six 3D art icons for the meal rows in the member Nutrition tab
(`MEAL_SLOTS` in `public/js/views/portal.js`, rendered in `.dt-meal-node`).
Shown at ~36–40 px inside the round node, on true-black dark and near-white light.

Requested files (1024 px square PNG, transparent background):

| File | Slot key |
|---|---|
| meal-breakfast.png | breakfast |
| meal-lunch.png | lunch |
| meal-dinner.png | dinner |
| meal-snack.png | snack |
| meal-pre-workout.png | pre_workout |
| meal-post-workout.png | post_workout |

Delivered: `public/images/meals/<art>.webp` (160 px, 5-11 KB each), wired via the `art` field on MEAL_SLOTS and `.dt-meal-art` (32 px in the 44 px node); line icon remains the fallback for a slot without `art`.
