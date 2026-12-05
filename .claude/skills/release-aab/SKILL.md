---
name: release-aab
description: GymBook's rule for building a Play Store bundle (.aab). Always bump versionName to the next version in android/app/build.gradle before running npm run android:bundle. Use whenever asked to build, rebuild or prepare a new aab, Play release or store build.
---

# Building a release .aab

Every new `.aab` gets a **new `versionName`**. Do this before building, without
being asked:

1. Read `versionName` in `android/app/build.gradle` (`defaultConfig`).
2. Bump it to the next version: minor by default (`1.2` -> `1.3`), or patch
   (`1.2.1`) if the user says it is a small hotfix. Never reuse the previous name.
3. `npm run android:bundle` (signed with the upload key; see `docs/PLAY_STORE_RELEASE.md`).
4. Report the new `versionName` and the `.aab` path:
   `android\app\build\outputs\bundle\gymvymRelease\app-gymvym-release.aab`.

`versionCode` needs no bump: it is minutes since 2024, so each build is higher.

If the build is only rebuilding the same unreleased bundle after a failed
build, say so and ask before bumping again.

Debug builds (`npm run android:run`) never bump the version.
