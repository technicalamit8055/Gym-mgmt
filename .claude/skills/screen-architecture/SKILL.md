---
name: screen-architecture
description: GymBook's rules for how a screen is organised so members never have to hunt for anything — one job per view, one entry point per feature, the main action first, more views revealed only once they are useful. Use when a member-app tab or screen feels crowded or confusing, before adding a new card, feature, shortcut or section to an existing tab, when designing a new tab or screen, or when asked to restructure, declutter or simplify navigation. Use with ui-craft and dark-steel, which cover how things look; this covers where things go.
---

# Screen architecture

A member opens the app between sets, with one thing in mind. A screen works when
the thing they came for is the first thing they see, and every other feature has
exactly one obvious home. Clutter is rarely "too many features". Usually it's
features with different jobs stacked in one scroll, or the same feature reachable
from several places.

The reference implementation is the Workout tab (`renderWorkoutTab` in
`public/js/views/portal.js`, cards in `public/js/views/portalWorkout.js`). Copy
its pattern before inventing a new one.

## 1. Audit first

Before changing a crowded screen, list every block on it, top to bottom, for a
member who has data (an empty account hides most of the problem). For each block, write:

- **Job:** *do* (act now: start, log, pay, book), *review* (look back: charts,
  records, history, ranks) or *manage* (set up: plans, settings, library).
- **Duplicates:** any other place on the same screen that opens the same thing
  (a quick action and a "See all" link to one screen, two cards showing ranks,
  a switcher sheet and a rail both changing plans).
- **Frequency:** daily, weekly, or set-once.

Show the user this list with the proposal, and wait for agreement before building it.

## 2. Rules

1. **One job per view.** Don't let *do*, *review* and *manage* share a scroll. When a tab
   has more than one job, split it into views behind a segmented switch under
   the title (`workoutHeader({ views, current, onView })`), at most 3 views, each
   named for its job in one word (Today · Progress · History).
2. **The main action first.** The first view leads with the one thing most visits are
   for (the plan card with Start). Everything else in that view is quieter:
   `secondaryActions()` for other ways in, plain buttons with no accent.
3. **One entry point per feature on a screen.** If two things on the same view open the
   same screen or show the same data, remove one. Merge cards that answer the same
   question (the rank line now heads the body card instead of being a second card).
   A detail screen may link sideways; the tab itself never repeats itself.
4. **Manage lives in a pushed screen.** Lists of plans, libraries and editors go
   behind one row or button (`openScreen`, like the Plans screen). Don't use a
   sideways rail of them on a daily view.
5. **Set-once settings leave the daily screen.** Units, preferences and toggles go
   in Profile → Settings/Training (`profileRow` with a `control`), plus where they
   matter mid-task (the logger's own menu). Keep them out of a tab's header.
6. **Reveal views as they become useful.** A new member sees one view and no switch.
   Progress and History appear once there is something to show (`logs.length`).
   Empty states stay short and point at the main action.
7. **No shortcut grids.** A row of icon tiles ("Statistics", "Leaderboard",
   "Exercises") is a sign the screen has no structure. Give each tile's feature its
   home in the right view, as a section link (`workoutSection(title, link)`) or a
   `linkRow()`, and check whether the feature is already linked elsewhere (Main
   exercises was already in Statistics).
8. **Every section gets at most one header link**, to its own detail screen
   ("Statistics ›", "Heat map ›", "View all 3 ›"). No section heading may repeat the
   view's name.
9. **Load per view.** A view fetches its own data the first time it opens (the
   Progress view's stats and ranks). The first view must not wait on data only
   another view uses.
10. **Keep the view across visits, but reset to the main action when it matters.**
    The chosen view stays for the session (`workoutView`); a running session forces
    Today.

## 3. Placement test for anything new

Before adding a card, button or section to an existing tab, answer in order:

1. Which job is it: *do*, *review* or *manage*? It goes in that view, or in that view's
   pushed screen.
2. Does something on that view already open it or show it? If yes, extend that
   instead of adding a second entry.
3. Is it used daily? If not, it goes behind a row or link, not as a card on the first
   view.
4. Would a new member see it empty? If yes, hide it until it has data.

If it fits no view, say so to the user and propose where it belongs (another tab,
Profile, a pushed screen) rather than appending it to the bottom of the scroll.

## 4. Fixed constraints in GymBook

- The member tab bar is full (Home, Workout, Diet, Store, Profile; CoachBook and
  the library vertical have their own sets). Split inside a tab; never add a tab
  for one feature.
- Pinned headers: a tab with views pins only the switch (`.wo-top.has-views`,
  `--pin-tuck` hides the date and title), so another view is always one tap away.
- View content sits in a `display: contents` slot (`.wo-view`) so the tab's
  column spacing carries over. Switching a view scrolls to the top and calls
  `syncPins(content)`.
- Offline renders (`renderOfflineWorkoutTab`) stay single-view: only what works
  without a signal.

## 5. Verify

- Walk each view as three members: one with lots of data, one with a plan and no
  logs, one brand new (the `run-gymbook` driver's Asha, Chitra and Esha). Check for
  no duplicate entry points, the main action above the fold on a 390×844 phone,
  and no switch for the brand-new member.
- Then the usual: `npm test` and desktop and mobile screenshots (`run-gymbook`),
  in the default theme and in Dark Steel.
- In the summary, list every feature that moved and where it went. Say so when
  something was dropped because it was a duplicate, so the user can object.
