# GymVym: Google Play store listing

Copy-paste text and graphics for **Play Console → Grow → Store presence → Main store listing**.
Policy URLs, Data safety and reviewer login are in [PLAY_STORE_RELEASE.md](../PLAY_STORE_RELEASE.md).

## Graphics

| Play field | File | Size |
|---|---|---|
| App icon | [app-icon-512.png](app-icon-512.png) | 512 × 512, GymVym runner on `#0A0A0A` (same as the launcher icon) |
| Feature graphic | [feature-graphic-1024x500.png](feature-graphic-1024x500.png) | 1024 × 500, no transparency |
| Phone screenshots | [screenshots/](screenshots/) | 5 × 1080 × 1920 (9:16), upload in number order |

Screenshot order: 1 Home · 2 Workout plan · 3 Body-map statistics · 4 Diet & macros · 5 Digital pass.

Use the files in this folder, not `public/icons/icon-512.png`. That one is the old dumbbell web icon, not the GymVym logo.

To regenerate after a UI change, run `node scripts/play-store/capture.mjs` and then
`node scripts/play-store/build.mjs`, with the run-gymbook driver serving (see that skill).

## App details

**App name** (30 max)

```
GymVym: Gym Member App
```

**Short description** (80 max)

```
Gym pass, workouts, diet tracking and membership in one app for gym members.
```

**Full description** (4,000 max)

```
GymVym is the member app for your gym. Check in, follow your workout plan, track your diet and manage your membership, all from your phone.

GymVym works with gyms that use GymVym. Ask your gym's front desk for your member ID and password to sign in.

━━━━━━━━━━━━━━━━━━━━
YOUR MEMBERSHIP, AT A GLANCE
━━━━━━━━━━━━━━━━━━━━
• See your plan, its expiry date and how many days are left
• Digital QR pass: scan in at the desk, no card needed
• Renew or clear dues by UPI, straight to your gym
• Every invoice and payment in one place
• Book classes and see your gym's timetable
• Reminders for water, meals and workouts, plus gym announcements like closures and holiday hours

━━━━━━━━━━━━━━━━━━━━
TRAIN WITH A PLAN
━━━━━━━━━━━━━━━━━━━━
• Follow the routine your trainer assigns, or build your own
• Start a freestyle session and log whatever you train
• Log every set: weight, reps, set type and effort (RPE)
• Built-in rest timer and your last numbers for each exercise
• Personal records detected automatically
• Weekly goal tracker and streaks to keep you consistent

━━━━━━━━━━━━━━━━━━━━
SEE YOUR PROGRESS
━━━━━━━━━━━━━━━━━━━━
• A 7-day body map shows which muscles you trained and which you missed
• Sets per muscle group, volume and strength trends over time
• Gym leaderboard: compare lifts with other members (opt-in)

━━━━━━━━━━━━━━━━━━━━
TRACK YOUR DIET
━━━━━━━━━━━━━━━━━━━━
• Daily calorie target with protein, carbs and fat
• Log meals from a large food library, including Indian foods
• Scan a packet's barcode to log it in seconds
• Track water and body weight
• Nutrition insights for fibre, sugar and weekly trends
• Calories from your workouts are added to the day's target

━━━━━━━━━━━━━━━━━━━━
WORKS WITH HEALTH CONNECT
━━━━━━━━━━━━━━━━━━━━
• See today's steps and distance next to your gym activity
• Save finished workouts, meals, water and weigh-ins to Health Connect, so they show in Google Fit and Samsung Health
• You choose what to share, and you can disconnect at any time

━━━━━━━━━━━━━━━━━━━━
AI COACH (WHERE YOUR GYM OFFERS IT)
━━━━━━━━━━━━━━━━━━━━
• Ask questions about your training and nutrition
• Get a workout plan built from your gym's own exercises
• Optional daily check-ins from your coach

━━━━━━━━━━━━━━━━━━━━
PRIVATE BY DESIGN
━━━━━━━━━━━━━━━━━━━━
• No ads and no advertising trackers
• Your data is never sold
• Delete your account from Profile at any time

Some features depend on what your gym has turned on.

Questions or feedback? Write to us at the support email below.
```

## Categorisation

| Field | Value |
|---|---|
| App category | **Health & Fitness** |
| Tags (up to 5) | Fitness tracker, Workout, Diet & nutrition, Gym, Personal trainer (choose the closest ones Play Console offers) |

## Contact details

| Field | Value |
|---|---|
| Email (required, shown publicly) | `<support address>` |
| Website | `https://slotify.duckdns.org` |
| Phone | Leave blank |

Use a dedicated support inbox, such as `support@<your domain>` or a separate Gmail like `gymvym.support@gmail.com`, not a personal address, because Play shows this email to everyone.
Set the same address as `PRIVACY_CONTACT_EMAIL` on the server, so the privacy and account-deletion pages match the listing.
