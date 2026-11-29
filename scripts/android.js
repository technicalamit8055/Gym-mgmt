/**
 * Builds a member app's debug APK (android/, a Capacitor project bundling
 * public/) pointed at one server. --app picks which store app: `gymvym` (the
 * default) serves every gym on that server, and `coachbook` is the students'
 * app, for coaching institutes only. Either way members pick theirs on the
 * finder screen. With --gym it is that one business's own app, and never asks.
 *
 *   npm run android:apk
 *   npm run android:apk -- --app coachbook
 *   npm run android:apk -- --server https://gymbook.fly.dev --install
 *   npm run android:apk -- --gym amit-gym
 *
 * --server defaults to this PC's LAN address and PORT, so a phone on the same
 * Wi-Fi reaches the local dev server. --install puts the APK on whatever
 * device `adb devices` lists (a USB phone or a running emulator).
 *
 * The choice is written to public/native-config.json, which only the app reads
 * (see public/js/api.js) — rerun this to point it somewhere else.
 *
 * --release builds the signed Play Store bundle (.aab) instead:
 *
 *   npm run android:bundle                    (GymVym, https://slotify.duckdns.org)
 *   npm run android:bundle -- --server https://other.example.com
 *
 * It only takes an https:// server, needs the upload key (android/keystore.properties
 * or ANDROID_RELEASE_* env vars — see docs/PLAY_STORE_RELEASE.md), and refuses
 * to build an app whose push notifications are not set up in Firebase.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ANDROID = path.join(ROOT, 'android');

/** The product flavors in android/app/build.gradle, and their applicationIds. */
const APPS = {
  gymvym: { appId: 'com.gymbook.member', finder: 'gym finder', picks: 'members pick their gym' },
  coachbook: { appId: 'com.gymbook.coachbook', finder: 'institute finder', picks: 'students pick their institute' },
};

const { values: args } = parseArgs({
  options: {
    app: { type: 'string', default: 'gymvym' },
    gym: { type: 'string' },
    server: { type: 'string' },
    install: { type: 'boolean', default: false },
    device: { type: 'string' },
    release: { type: 'boolean', default: false },
  },
});

/** The live server a store build talks to, unless --server says otherwise. */
const PRODUCTION_SERVER = 'https://slotify.duckdns.org';

function fail(message) {
  console.error(message);
  process.exit(1);
}

function run(command, commandArgs, options = {}) {
  console.log(`\n> ${command} ${commandArgs.join(' ')}`);
  const result = spawnSync(command, commandArgs, { stdio: 'inherit', cwd: ROOT, ...options });
  if (result.error) fail(result.error.message);
  if (result.status !== 0) process.exit(result.status ?? 1);
}

/** http://<first LAN IPv4>:<PORT> — what a phone on the same Wi-Fi can reach. */
function lanServerUrl() {
  try {
    process.loadEnvFile(path.join(ROOT, '.env'));
  } catch {
    // .env is optional.
  }
  const lan = Object.values(os.networkInterfaces())
    .flat()
    .find((iface) => iface?.family === 'IPv4' && !iface.internal && !iface.address.startsWith('169.254.'));
  if (!lan) fail('No LAN address found — pass --server <url> instead.');
  return `http://${lan.address}:${process.env.PORT || 3000}`;
}

function resolveServerUrl() {
  if (args.server) return args.server.replace(/\/+$/, '');
  // Never whatever the last debug build pointed at (often a LAN address).
  if (args.release) return PRODUCTION_SERVER;
  const configPath = path.join(ROOT, 'public', 'native-config.json');
  try {
    if (fs.existsSync(configPath)) {
      const existing = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (existing?.serverUrl) return existing.serverUrl.replace(/\/+$/, '');
    }
  } catch {
    // Fallback to LAN
  }
  return lanServerUrl().replace(/\/+$/, '');
}

const app = APPS[args.app];
if (!app) fail(`--app is one of: ${Object.keys(APPS).join(', ')}`);
const flavor = args.app[0].toUpperCase() + args.app.slice(1);
const APK = path.join(ANDROID, 'app', 'build', 'outputs', 'apk', args.app, 'debug', `app-${args.app}-debug.apk`);
const AAB = path.join(ANDROID, 'app', 'build', 'outputs', 'bundle', `${args.app}Release`, `app-${args.app}-release.aab`);

if (args.gym && !/^[a-z][a-z0-9-]{2,39}$/.test(args.gym)) fail(`"${args.gym}" is not a valid gym slug.`);
const serverUrl = resolveServerUrl();

/**
 * The upload key's four settings, from android/keystore.properties or the
 * ANDROID_RELEASE_* env vars (the same lookup android/app/build.gradle does),
 * or a list of what is missing.
 */
function releaseSigning() {
  const props = {};
  const file = path.join(ANDROID, 'keystore.properties');
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([\w.]+)\s*[=:]\s*(.*?)\s*$/);
      if (m && !line.trim().startsWith('#')) props[m[1]] = m[2];
    }
  }
  const settings = {
    storeFile: process.env.ANDROID_RELEASE_STORE_FILE || props.storeFile,
    storePassword: process.env.ANDROID_RELEASE_STORE_PASSWORD || props.storePassword,
    keyAlias: process.env.ANDROID_RELEASE_KEY_ALIAS || props.keyAlias,
    keyPassword: process.env.ANDROID_RELEASE_KEY_PASSWORD || props.keyPassword,
  };
  const missing = Object.entries(settings).filter(([, v]) => !v).map(([k]) => k);
  if (!missing.length && !fs.existsSync(path.resolve(ANDROID, settings.storeFile))) {
    missing.push(`storeFile (${path.resolve(ANDROID, settings.storeFile)} does not exist)`);
  }
  return missing;
}

if (args.release) {
  if (args.install) fail('--install is for debug APKs. A release bundle (.aab) is uploaded to Play Console instead.');
  if (!/^https:\/\//.test(serverUrl)) fail(`A store build must use an https:// server, not ${serverUrl}.`);
  const missing = releaseSigning();
  if (missing.length) {
    fail(
      `No release signing key: missing ${missing.join(', ')}.\n` +
        'Create the upload key once (keep the file and passwords safe — every Play update needs them):\n' +
        '  keytool -genkeypair -v -keystore android/gymvym-upload.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000\n' +
        'then write android/keystore.properties (gitignored):\n' +
        '  storeFile=gymvym-upload.jks\n  storePassword=...\n  keyAlias=upload\n  keyPassword=...\n' +
        'or set ANDROID_RELEASE_STORE_FILE, ANDROID_RELEASE_STORE_PASSWORD, ANDROID_RELEASE_KEY_ALIAS and ANDROID_RELEASE_KEY_PASSWORD.',
    );
  }
}

// Without Firebase's config the push plugin crashes the app when asked to
// register, so the app is told to leave notifications off instead. Each app
// needs its own entry in google-services.json: a flavor that is missing from
// it builds without Firebase (see android/app/build.gradle).
const servicesFile = path.join(ANDROID, 'app', 'google-services.json');
const push = fs.existsSync(servicesFile) && fs.readFileSync(servicesFile, 'utf8').includes(`"${app.appId}"`);
if (!push && args.release) {
  fail(`${app.appId} is not in android/app/google-services.json: add it to the Firebase project and download the file again before a store build, or its push notifications would never work.`);
}
if (!push) console.warn(`${app.appId} is not in android/app/google-services.json — push notifications are off in this build.`);

const nativeConfig = args.gym ? { serverUrl, gymSlug: args.gym, push } : { serverUrl, push };
fs.writeFileSync(path.join(ROOT, 'public', 'native-config.json'), `${JSON.stringify(nativeConfig, null, 2)}\n`);
console.log(
  args.gym
    ? `App is locked to one gym: ${serverUrl}/g/${args.gym}/#/portal`
    : `App opens the ${app.finder} on ${serverUrl} — ${app.picks} by QR, code or search`,
);

// Called through node, not npx/gradlew.bat: Windows .cmd shims break on a
// project path containing "&".
run(process.execPath, [path.join(ROOT, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor'), 'sync', 'android']);

const gradleArgs = [
  args.release ? `bundle${flavor}Release` : `assemble${flavor}Debug`,
  `-PprivacyPolicyUrl=${serverUrl}/privacy`,
];
if (process.platform === 'win32') {
  const javaHome = process.env.JAVA_HOME;
  if (!javaHome) fail('JAVA_HOME is not set — point it at a JDK 21+ (Android Studio ships one in its jbr folder).');
  run(
    path.join(javaHome, 'bin', 'java.exe'),
    ['-classpath', path.join(ANDROID, 'gradle', 'wrapper', 'gradle-wrapper.jar'), 'org.gradle.wrapper.GradleWrapperMain', ...gradleArgs],
    { cwd: ANDROID },
  );
} else {
  run('./gradlew', gradleArgs, { cwd: ANDROID });
}

if (args.release) {
  console.log(`\nSigned release bundle: ${AAB}`);
  console.log(`Server: ${serverUrl} · push notifications on · privacy policy ${serverUrl}/privacy`);
  console.log('Upload it in Play Console → your app → Test and release. See docs/PLAY_STORE_RELEASE.md.');
  console.log('\nThe next debug build reuses this server; pass --server to point it back at your dev server.');
  process.exit(0);
}
console.log(`\nDebug APK: ${APK}`);

if (args.install) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  const adb = sdk ? path.join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb') : 'adb';

  // Check connected devices
  const devResult = spawnSync(adb, ['devices', '-l'], { encoding: 'utf8' });
  const lines = (devResult.stdout || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const devices = [];
  for (const line of lines) {
    const match = line.match(/^(\S+)\s+device\b/);
    if (match) devices.push({ id: match[1], isEmulator: match[1].startsWith('emulator-'), raw: line });
  }

  if (devices.length === 0) {
    fail('No Android devices or emulators found. Connect your phone via USB with USB Debugging enabled, or start an emulator.');
  }

  let targetId = args.device;
  if (!targetId) {
    const physical = devices.filter((d) => !d.isEmulator);
    if (physical.length > 0) {
      targetId = physical[0].id;
    } else {
      targetId = devices[0].id;
    }
  }

  console.log(`\nTarget device: ${targetId}`);
  run(adb, ['-s', targetId, 'install', '-r', APK]);

  // Port forward dev server ports so USB connected device can reach localhost:3001/3000
  spawnSync(adb, ['-s', targetId, 'reverse', 'tcp:3001', 'tcp:3001']);
  spawnSync(adb, ['-s', targetId, 'reverse', 'tcp:3000', 'tcp:3000']);

  // Launch the app
  console.log('\nLaunching app on device...');
  run(adb, ['-s', targetId, 'shell', 'am', 'start', '-n', `${app.appId}/com.gymbook.member.MainActivity`]);
  console.log('\nApp launched successfully!');
}
