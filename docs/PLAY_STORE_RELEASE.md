# Releasing GymVym on Google Play

The GymVym member app (`com.gymbook.member`, flavor `gymvym`) as a signed
Android App Bundle, and what to enter in Play Console. CoachBook
(`com.gymbook.coachbook`) uses the same command with `--app coachbook` once
it has its own entry in `android/app/google-services.json`.

## 1. The upload key (once, ever)

```sh
keytool -genkeypair -v -keystore android/gymvym-upload.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000
```

(`keytool` is in `%JAVA_HOME%\bin`.) Then create `android/keystore.properties`:

```properties
storeFile=gymvym-upload.jks
storePassword=<the store password you chose>
keyAlias=upload
keyPassword=<the key password you chose>
```

Both files are gitignored (`*.jks`, `android/keystore.properties`). The repo is public, so never commit them.
Back both up somewhere safe outside the repo. Every future update must be signed with this key.
On CI, set `ANDROID_RELEASE_STORE_FILE`, `ANDROID_RELEASE_STORE_PASSWORD`,
`ANDROID_RELEASE_KEY_ALIAS` and `ANDROID_RELEASE_KEY_PASSWORD` instead of writing the file.

Enrol in **Play App Signing** when Play Console offers it (the default). Google
then holds the app signing key, and a lost upload key can be reset.

## 2. Build

```sh
npm run android:bundle
```

This points the app at `https://slotify.duckdns.org` (use `-- --server https://…` for another server).
It refuses an `http://` server, a missing key, or an app missing from Firebase.
Output: `android/app/build/outputs/bundle/gymvymRelease/app-gymvym-release.aab`.

What a release build is:
- HTTPS only (`src/release/res/xml/network_security_config.xml`). Cleartext is allowed only for the app's own in-process `http://localhost` pages; debug builds still allow a LAN dev server.
- Push notifications on: Firebase Cloud Messaging config comes from `google-services.json`, and the server sends with its FCM service account (`FCM_CREDENTIALS` / `FCM_PROJECT_ID` in the server's `.env`).
- `versionCode` is minutes since 2024, so every build is higher than the last. `versionName` is in `android/app/build.gradle`.

## 3. Play Console

### Store listing and policy URLs

| Field | Value |
|---|---|
| Privacy policy | `https://slotify.duckdns.org/privacy` |
| Account deletion URL (Data safety → Data deletion) | `https://slotify.duckdns.org/delete-account` |

The in-app route is **Profile → Delete account** (password + type DELETE). The
web page explains that route and takes requests from people who can't sign in.
Requests are stored in the registry table `account_deletion_requests` and emailed
to `PLATFORM_ADMIN_EMAIL`. Set `PRIVACY_CONTACT_EMAIL` on the server to show a
different contact address on both pages.

### App access (reviewer login)

Choose "All or some functionality is restricted", and add one set of instructions:

1. Open the app. On "Find your gym", enter gym code **`<DEMO GYM CODE>`**, or search for **`<Demo gym name>`**.
2. Sign in with member ID **`<M-xxxx>`** and password **`<password>`**.
3. Health Connect is under Profile → Connected apps. The AI coach is the coach button on the Workout and Diet tabs.

To set that up on the live server: in a demo gym's staff app, add a member
(for example "Play Reviewer"), give them an active membership, open the member →
App login → Show password, then sign in once in the app and set a permanent
password. Leave that member active, and keep the gym's fitness add-on on so the
Workout, Diet and Health Connect screens are reachable.

### Data safety

Data is encrypted in transit: **Yes**. Users can request that data be deleted: **Yes**.
Data is **not sold** and **not shared**. Google Gemini, Firebase Cloud Messaging,
Razorpay and hosting process it as service providers on our behalf, which Play
does not count as sharing.

| Data type | Collected | Optional? | Purposes |
|---|---|---|---|
| Personal info → Name | Yes | Required | App functionality, Account management |
| Personal info → Email address | Yes | Optional | App functionality, Account management |
| Personal info → User IDs (member ID) | Yes | Required | App functionality, Account management |
| Personal info → Phone number | Yes | Required | App functionality, Account management |
| Personal info → Address | Yes | Optional | App functionality |
| Personal info → Other info (date of birth, gender, emergency contact) | Yes | Optional | App functionality |
| Financial info → Purchase history | Yes | Required | App functionality |
| Health and fitness → Health info (weight, nutrition, health notes) | Yes | Optional | App functionality, Personalization |
| Health and fitness → Fitness info (workouts, steps, activity) | Yes | Optional | App functionality, Personalization |
| Messages → Other in-app messages (AI coach chats) | Yes | Optional | App functionality |
| Photos and videos → Photos (profile photo; photos sent to the coach are processed ephemerally) | Yes | Optional | App functionality |
| Audio → Voice or sound recordings (coach voice mode, processed ephemerally, not stored) | Yes | Optional | App functionality |
| App activity → Other actions (check-ins, bookings) | Yes | Required | App functionality |
| Device or other IDs (push notification token) | Yes | Optional | App functionality |

**Not collected:** location, contacts, calendar, SMS, files, web history,
installed apps, crash logs, diagnostics, advertising ID. There are no
analytics or ads SDKs. Card and UPI details are entered in Razorpay's checkout
and never reach our servers.

### Health Connect permissions declaration

Use: tracking workouts and nutrition in a gym member app. Link the privacy policy above.

| Permission | Why the app needs it |
|---|---|
| READ_STEPS | Shows the member's daily steps on Home, next to their gym activity. |
| READ_ACTIVE_CALORIES_BURNED | Adds the calories a watch or phone measured beyond everyday movement to the day's diet target. |
| READ_DISTANCE | Shows daily distance walked or run alongside steps. |
| READ_EXERCISE | Counts exercise sessions from other apps toward the daily activity summary. |
| WRITE_EXERCISE | Saves workouts finished in the app to Health Connect, so Fit and Samsung Health show them. |
| WRITE_NUTRITION | Saves meals logged in the app's diet tracker. |
| WRITE_WEIGHT | Saves weigh-ins logged in the app. |
| WRITE_HYDRATION | Saves water logged in the app. |

Statements that match the code and the policy: the app reads only the last 7
days, only while open. Data is never sent to AI, advertisers or third parties,
and never sold or used for training. Disconnecting deletes synced data. The
rationale screen (`HealthPermissionsRationaleActivity`) links to the policy.

Also complete **App content → Health apps** (category: Fitness / Nutrition).
