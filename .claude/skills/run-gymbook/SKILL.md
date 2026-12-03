---
name: run-gymbook
description: Run, start, seed, drive and screenshot the GymBook app (staff dashboard, member app, partner-shop panel, operator console) on a throwaway database. Use when asked to run the app, take a screenshot of a screen, check a UI change in the real app, call the API as owner/member/seller/operator, or run the tests.
---

# Run GymBook

GymBook is one Node 22 + Express server (`src/server.js`) that serves four
web front ends from `public/`: gym staff (`/g/<slug>/#/…`), the member app
(`/g/<slug>/#/portal/…`), the partner-shop panel (`/#/seller`) and the
platform operator console (`/#/platform`). There's no build step.

The agent path is **`.claude/skills/run-gymbook/driver.mjs`**. It works like this:

- It starts the server in its own process on port 3199, against throwaway databases in `<os tmp>/gymbook-run`.
- It stubs Open Food Facts and Razorpay, and keeps mail in memory.
- It seeds a gym (`ironworks`) with five members, diet logs, a partner dark store that offers 10-minute express, and a product on the gym's shelf.
- It saves every role's token to `session.json`.

You then screenshot any route as any role in headless Edge, or call the API with that role's token.

All paths below are relative to the repo root. Run every command from there.

## Prerequisites

- Node 22 (`node:sqlite` is used; you'll see an ExperimentalWarning, which is harmless).
- `npm install`. Playwright comes from devDependencies, but its own browsers are **not** installed. The driver uses the system Microsoft Edge (`channel: 'msedge'`), so it works on this Windows PC without `npx playwright install`.

## Run (agent path)

1. Start and seed the server, and leave it running. In the Bash tool, run it with `run_in_background: true`:
   ```bash
   node .claude/skills/run-gymbook/driver.mjs serve
   ```
   It prints `ready http://localhost:3199 …` after about 10 s. Wait until the session file exists:
   ```bash
   for i in $(seq 1 60); do [ -f "$TEMP/gymbook-run/session.json" ] && break; sleep 1; done
   ```

2. Take screenshots. Usage is `shot <role> <route> <out.png> [--wait <text or .css>] [--mobile] [--full] [--click <text>]`:
   ```bash
   D=.claude/skills/run-gymbook/driver.mjs; O="$TEMP/gymbook-run/shots"
   node $D shot owner    '/g/ironworks/#/billing/store/demand' $O/owner.png  --wait 'High demand at your gym'
   node $D shot member   '/g/ironworks/#/portal/diet'          $O/member.png --mobile --wait .portal-diet-hero
   node $D shot seller   '/#/seller'                           $O/seller.png --wait '10-minute express is live'
   node $D shot operator '/#/platform'                         $O/operator.png --click 'Store & monetization'
   ```
   - Roles are `owner`, `trainer` (Dinesh — four clients, a class today; shoot `#/trainer` with `--mobile`), `member` (Asha), `fresh` (Bilal), `seller` (QuickFit Dark Store), `operator` and `anon`.
   - Asha has finished the guided diet setup. Bilal has not, so the member app opens the setup over his first screen (`--wait .ds-flow`). Once a member saves or skips it, it is not shown again, so use another member's token from `session.json` to repeat it.
   - `--mobile` uses a 390×844 viewport. Use it for the member app.
   - Every command prints the absolute PNG path. **Open the PNG with Read and look at it.** If it shows the marketing landing page or the login card, the session didn't apply (see Gotchas).
   - Page errors and console errors are printed after the path. The exit code is 1 if `--wait` timed out, and a screenshot is still saved.

3. Call the API as a role. The driver adds the bearer token and `X-Tenant-Slug` for you:
   ```bash
   node $D api owner  GET /api/store-hub/demand
   node $D api member GET 'api/portal/diets/gap-picks?protein_left=60'
   ```
   It prints the status, then the JSON (truncated at 4000 chars). For a body, pass JSON as the 4th argument.

4. Stop:
   ```bash
   node .claude/skills/run-gymbook/driver.mjs stop
   ```
   The background task then reports "failed with exit code 1". That's expected, because a Windows kill isn't a clean exit.

The seed data is in `serve()` in the driver. `session.json` also lists the stub barcodes (`WHEY`, `BAR`, `PB`), the other members' tokens, and human logins:

| Role | Login |
|---|---|
| Owner | `owner@iron.test` / `ownerpass123` |
| Trainer | `dinesh@iron.test` / `trainerpass123` |
| Operator | `ops@gymbook.test` / `operator-pass-123` |
| Members | `member-pass-123` |

For a flow beyond one click, such as typing into the food search or adding to the cart, copy `shot()` into a scratch script and keep going with Playwright. The selectors used before were `.qt-sheet input`, `.qt-row-main`, `.qt-shop-cta` and `.bk-cart`.

## Run (human path)

`npm start` serves the app on http://localhost:3000. It uses `data/` and the real `.env`, so Open Food Facts lookups, mail and Razorpay go to the real services. Open it in a browser and stop it with Ctrl-C. Don't use this to verify changes. Use the driver.

## Test

```bash
npm test                                                           # whole suite, ~90 s, 1500+ tests
node --no-warnings=ExperimentalWarning --test tests/foodDemand.test.js   # one file
```

## Gotchas

- **Git Bash rewrites arguments that start with `/`.**
  - `/api/x` becomes `C:/Program Files/Git/api/x`.
  - `/g/ironworks/#/…` becomes `G:/ironworks/#/…`, because a one-letter first segment reads as a drive.
  - The driver undoes both. If you call other tools with such arguments, prefix `MSYS_NO_PATHCONV=1`, or write the route without the leading slash.
- **Sessions are per-tenant localStorage keys**, not cookies:
  - staff: `gymbook.token.<slug>` + `gymbook.user.<slug>`
  - member: `gymbook.member.token.<slug>` + `gymbook.member.user.<slug>`
  - seller: `gymbook.seller.token`
  - operator: `gymbook.platform.token`
  
  A route under the wrong tenant (or none) shows the landing page or the login card.
- **API tenant routing** uses the `X-Tenant-Slug` header (or a `/g/<slug>` path). Seller and operator routes take **no** tenant header.
- **The Diet and Workout member routes return 402** until the fitness add-on is disabled (`PUT /api/fitness-addons/settings {enabled:false}`) or paid for. The seed disables it.
- **New member logins use a temporary password** that has to be changed (`POST /api/portal/password`) before the token works for normal routes.
- **The city is ignored at signup.** Set it with `PATCH /api/platform/tenant`.
- **Importing `src/server.js` starts listening at once.** That's how the driver runs it in-process. Set env vars *before* the dynamic import, and don't import it from a scratch script just to reach a helper: import `src/app.js` or the module itself instead.
- **The tenant `.env` is still loaded**, but the driver sets every service variable first, and `process.loadEnvFile` doesn't override variables that are already set.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Cannot navigate to invalid URL` / `Failed to parse URL from http://localhost:3199C:/Program Files/Git/...` | The MSYS path rewrite. Update the driver (it handles this now), or use `MSYS_NO_PATHCONV=1`. |
| Screenshot shows the landing page or member login although the role is set | The route lost its `/g/ironworks` prefix (it was rewritten to `G:/…`). Same fix as above. |
| `not running — start it with …` (exit 2) | `serve` isn't running, or `session.json` is stale. Run `serve` in the background again. |
| `already running (pid N)` | Run `driver.mjs stop` first. |
| `EADDRINUSE` on 3199 | Another server is on the port. Start with `RUN_PORT=3299 node … serve`; the other commands read the port from `session.json`. |
