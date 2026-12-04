# GymBook

## UI changes

Before creating, editing or restyling anything in `public/` (views, components, layout, CSS, copy on screen), load the `ui-craft` skill (`.claude/skills/ui-craft/SKILL.md`) and follow it. This applies to small tweaks too, not only redesigns. Its banned "AI slop" patterns and token rules override any request to make a screen "modern" or "polished".

Also load the `dark-steel` skill (`.claude/skills/dark-steel/SKILL.md`) for every UI change and follow its design pattern: the accent kept for actions, timers and key numbers; borders instead of shadows; `--num-*` tokens for workout numbers; `--sheet-*` for overlays; `--tier-*` for rank colours; and theme work done through tokens only.

Also load the `screen-architecture` skill (`.claude/skills/screen-architecture/SKILL.md`) for every UI change that adds, moves or removes a card, section, button or screen, and for any new tab or screen. It decides where things go: one job per view, one entry point per feature, the main action first, extra views only once they have data. Run its placement test before adding anything to an existing tab.

Never draw or generate artwork yourself (emblems, badges, illustrations, banners, mascots, celebration or empty-state art, new 3D icons). Load the `art-requests` skill (`.claude/skills/art-requests/SKILL.md`): build the feature with a slot and a plain fallback, give the user image-generation prompts, and ask them to send the images. They make them with ChatGPT image creation.

Finish every UI change by running `npm test` (the design-system ratchet in `tests/designSystem.test.js`) and checking desktop and mobile screenshots with the `run-gymbook` skill.
