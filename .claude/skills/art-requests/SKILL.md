---
name: art-requests
description: GymBook's rule for artwork. Claude never draws or generates illustrative visuals itself; it writes image-generation prompts and asks the user to make the images (they use ChatGPT image creation), then prepares and wires in the files they send. Use whenever a feature needs a picture beyond the existing icon sets: rank or achievement emblems, badges, illustrations, empty-state art, hero or banner images, mascots, onboarding or celebration art, posters, backgrounds, share-card art, or a new 3D icon.
---

# Art requests

The user makes GymBook's artwork with ChatGPT image creation. **Don't hand-draw
illustrative art (detailed SVG illustrations, painted or 3D-looking pictures,
emblems, mascots) and present it as the final visual.** Write the prompts, ask
the user for the images, and wire in what they send.

## What counts

- **Ask for it:** emblems and badges (rank tiers, achievements, streaks), illustrations (empty states, onboarding, errors), hero and banner images, mascots or characters, celebration art, posters and share-card art, decorative backgrounds, and any new 3D icon that the existing set doesn't have.
- **Not art, build it yourself:**
  - layout, CSS and tokens;
  - the line icons in `public/js/ui.js` (`renderIcon`) and existing art icons in `public/js/artIcons.js`;
  - functional glyphs (chevrons, close, progress bars, charts);
  - images produced by existing scripts (`npm run icons:gen:*`, `og:gen`) when you're only re-running them.

## Process

1. **Build the feature first, with a slot for the art.**
   - Leave a named slot: one path per image (e.g. `/images/ranks/<tier>.webp`), switched on by a list or flag in the code, so an image that doesn't exist yet is never requested.
   - Until the art arrives, show an existing asset or a plain placeholder made from tokens. A simple shape is fine as a fallback, but call it a fallback, not the finished visual.
   - Never block the feature waiting for art.
2. **Write the request.** For each image give:
   - the filename;
   - where it will be shown and how big (px);
   - the surfaces it must read on: true-black dark mode **and** the light theme;
   - the format: square PNG with a transparent background unless the slot needs otherwise. Ask for 1024 px; you resize it.
3. **Write the prompts** (house style below):
   - **One shared style prompt** for a set, so the images match. Ask the user to generate the whole set in **one ChatGPT conversation**.
   - **Then one short line per image.** Use a table for a set.
   - Name colours with the app's own hex values (tokens in `public/css/app.css`, e.g. `--tier-*`).
   - Always include: "no text, no letters, no numbers" (the app sets labels itself), "transparent background", and "original design, not based on any existing game, brand or character".
4. **Ask and continue.** End your reply by asking the user to generate the images and send them, with the exact filenames you want. Record the open request in `references/` (one file per request) so a later session knows it is pending.
5. **When files arrive:**
   - Open each one with Read and look at it. Check that it matches the request, has no stray text, and that the background really is transparent.
   - Prepare it with the helper (resizes and compresses to WebP, keeping transparency):
     ```bash
     node .claude/skills/art-requests/prepare.mjs <in.png> <out.webp> [size=512] [quality=0.9]
     ```
   - Put it under `public/images/<feature>/` and switch the slot on.
   - Screenshot dark and light, mobile and desktop, with the `run-gymbook` skill.
   - Mark the request in `references/` as delivered.

## House style for prompts

- **Member-app art icons** (`public/images/icons3d`, drawn by `scripts/gen-icons-3d.js`): soft, glossy 3D, one light source from the top left, rounded extruded shapes, saturated but friendly colours. A new icon in that set should match, so describe that style in the prompt.
- **Emblems and badges:** symmetrical heraldic crests, polished metal and gems, crisp edges. Each tier or level in a series is more elaborate than the last.
- **Read at a glance:** the art must work small (the Workout tab card shows emblems at 44 px) and on both true black and near-white. Ask for a thin dark outline and no outer glow, haze or scenery.
- **Restraint (dark-steel skill):** no purple-pink "AI" gradients, no sparkle clutter, and no text baked into the image.
- **Gym tone:** bold, energetic and confident; never cartoonish-childish, never stock-photo.

## Requests

- [references/rank-emblems.md](references/rank-emblems.md): the eight rank-tier emblems (delivered 2026-12-04).
- [references/meal-icons.md](references/meal-icons.md): six meal-slot icons for the Nutrition tab (delivered 2026-12-04).
- [references/track-food-empty-art.md](references/track-food-empty-art.md): four empty-state pictures for the Track food tabs (delivered 2026-12-04).
