# GymBook

## UI changes

Before creating, editing or restyling anything in `public/` (views, components, layout, CSS, copy on screen), load the `ui-craft` skill (`.claude/skills/ui-craft/SKILL.md`) and follow it. This applies to small tweaks too, not only redesigns. Its banned "AI slop" patterns and token rules override any request to make a screen "modern" or "polished".

Finish every UI change by running `npm test` (the design-system ratchet in `tests/designSystem.test.js`) and checking desktop and mobile screenshots with the `run-gymbook` skill.
