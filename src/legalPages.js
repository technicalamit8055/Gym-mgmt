import { config } from './config.js';
import { escapeHtml } from './htmlShell.js';

/**
 * The public privacy policy (/privacy) and account-deletion page
 * (/delete-account) that Google Play links to from the GymVym and CoachBook
 * listings, and the member app links to from Profile. Plain server-rendered
 * HTML with no script: a store reviewer, a crawler and a phone with
 * JavaScript off all read the same page, on any address the server answers.
 *
 * Keep the policy true to the code. If what the app collects or who it shares
 * with changes, change the section here in the same commit.
 */

export const POLICY_UPDATED = '29 November 2026';

const contactLine = () =>
  config.privacyContactEmail
    ? `email <a href="mailto:${escapeHtml(config.privacyContactEmail)}">${escapeHtml(config.privacyContactEmail)}</a>, or use the <a href="/delete-account">account deletion page</a>`
    : 'use the <a href="/delete-account">account deletion page</a>, which also takes privacy questions';

function page({ title, description, body }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<meta name="robots" content="index, follow">
<style>
  :root { --bg: #ffffff; --fg: #1b1b1f; --muted: #5d5d66; --line: #e3e3e8; --accent: #b07d00; --card: #f6f6f8; --ok: #17803d; --err: #b3261e; }
  @media (prefers-color-scheme: dark) { :root { --bg: #0e0e10; --fg: #ececf0; --muted: #a2a2ab; --line: #2a2a30; --accent: #ffc51f; --card: #17171a; --ok: #5bd28a; --err: #ff8a80; } }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.6 -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }
  main { max-width: 760px; margin: 0 auto; padding: 32px 16px 64px; }
  h1 { font-size: 1.8rem; line-height: 1.25; margin: 0 0 4px; }
  h2 { font-size: 1.2rem; margin: 2rem 0 .5rem; padding-top: 1rem; border-top: 1px solid var(--line); }
  h3 { font-size: 1rem; margin: 1.25rem 0 .25rem; }
  p, li { color: var(--fg); }
  .muted { color: var(--muted); }
  a { color: var(--accent); }
  ul { padding-left: 1.25rem; }
  table { width: 100%; border-collapse: collapse; margin: .5rem 0; font-size: .95rem; }
  th, td { text-align: left; vertical-align: top; padding: 8px; border-bottom: 1px solid var(--line); }
  th { color: var(--muted); font-weight: 600; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 16px; margin: 1rem 0; }
  label { display: block; font-weight: 600; margin: 1rem 0 .25rem; }
  input, textarea { width: 100%; font: inherit; color: var(--fg); background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; }
  textarea { min-height: 96px; }
  button { margin-top: 1.25rem; font: inherit; font-weight: 700; color: #111; background: #ffc51f; border: 0; border-radius: 10px; padding: 12px 20px; cursor: pointer; }
  .ok { color: var(--ok); } .err { color: var(--err); }
  nav { margin-bottom: 1.5rem; font-size: .95rem; }
</style>
</head>
<body><main>
<nav><a href="/privacy">Privacy policy</a> · <a href="/delete-account">Delete your account</a></nav>
${body}
</main></body>
</html>`;
}

export function privacyPolicyHtml() {
  return page({
    title: 'Privacy Policy – GymVym',
    description:
      'How the GymVym and CoachBook member apps collect, use, share and protect your account, fitness, Health Connect, camera, microphone and notification data.',
    body: `
<h1>Privacy Policy</h1>
<p class="muted">GymVym and CoachBook member apps · Last updated ${POLICY_UPDATED}</p>

<p>GymVym is the member app for gyms, libraries and fitness studios that use our software to run their business, and CoachBook is the student app for coaching institutes on the same platform. This policy covers both apps on Android, and the same member portal in a web browser. "We" means the operator of the platform; "your gym" means the gym, library or institute you are a member of.</p>

<p>Your gym decides what membership details it records about you and is responsible for them; we run the apps and servers that store and process them for your gym, and we are responsible for what the apps themselves collect. We do not sell your data, show ads, or share data with advertisers or data brokers.</p>

<h2>1. Information we collect</h2>
<h3>Account and membership information</h3>
<ul>
  <li>Your name, member ID, phone number and email address, and any of gender, date of birth, address, emergency contact and health notes that your gym records when you join.</li>
  <li>Your app password, stored only as a salted scrypt hash. We never see or store it in readable form.</li>
  <li>A profile photo, if you or your gym add one.</li>
  <li>Your memberships, payments, receipts, class bookings, check-ins and attendance, and for students, courses, batches, fees, test marks and assignments.</li>
  <li>The devices you are signed in on: the device name from your browser or app, and when it was last active, so you can see and sign out devices under Profile → Devices.</li>
</ul>

<h3>Fitness and nutrition information you enter</h3>
<ul>
  <li>Workouts, sets, weights, personal records and routines; meals and foods you log, water, body weight, nutrition goals and body stats (height, weight, age, activity level).</li>
  <li>Messages you send to the in-app AI coach, and the coach's replies.</li>
</ul>

<h3>Health Connect data (Android)</h3>
<p>If you connect Health Connect under Profile → Connected apps, and only for the permissions you grant:</p>
<table>
  <tr><th>We read</th><td>Steps, active calories burned, distance and exercise sessions, for the last 7 days.</td></tr>
  <tr><th>We write</th><td>Workouts you finish (exercise), meals (nutrition), weigh-ins (weight) and water (hydration) that you log in the app.</td></tr>
</table>
<p>We read and write Health Connect only while the app is open. Daily totals are sent to your account so the Home screen can show your activity and your diet can count the extra calories your watch or phone measured. Your steps are shown only to you; your gym's trainer can see the calories added to your diet.</p>
<p><strong>Health Connect data is used only to provide these features to you.</strong> It is never sold, never used for advertising, never shared with third parties except as needed to run the feature for you, never sent to the AI coach or any other AI service, and never used to train AI models. Our use of information received from Health Connect complies with the <a href="https://support.google.com/googleplay/android-developer/answer/12991134">Health Connect Permissions policy</a>, including its Limited Use requirements.</p>
<p>To stop, choose Profile → Connected apps → Disconnect Health Connect, which also deletes the totals already synced to your account. You can also turn off the app's access at any time in Health Connect's own settings.</p>

<h3>Camera</h3>
<p>The app asks for the camera only when you use a feature that needs it: scanning a food or product barcode, scanning your gym's QR code to check in or find your gym, scanning an answer sheet (CoachBook), taking a profile photo, or sending a photo to the AI coach. Barcodes and QR codes are read on your phone; only the code itself is sent. A profile photo is uploaded to your account when you save it. A photo you send to the AI coach is passed to the AI service to answer that message and is not stored by us.</p>

<h3>Microphone</h3>
<p>The microphone is used only when you tap the microphone to talk to the AI coach (voice mode). The recording is sent to our server and to the AI service to turn it into text, and the audio is not kept: we store only the text of your question, as part of your chat.</p>

<h3>Push notifications</h3>
<p>If you allow notifications, your phone gives the app a push token from Google Firebase Cloud Messaging (or, in a browser, a web push subscription). We store it against your account to send the reminders and alerts you choose: membership renewals, class reminders, workout and diet reminders, and announcements from your gym. You can change these under Profile → Notifications &amp; Sounds or in your phone's settings. Signing out removes this device's token; deleting your account removes all of them.</p>

<h3>Information collected automatically</h3>
<p>Our servers log your IP address and request details for security, such as limiting repeated failed sign-ins, and to keep the service running. We do not use advertising identifiers or third-party analytics or tracking SDKs.</p>

<h2>2. How we use information</h2>
<ul>
  <li>To run your membership with your gym: sign-in, your pass and check-ins, bookings, payments and receipts.</li>
  <li>To provide the fitness features: workout and diet tracking, progress, streaks, leaderboards you choose to join, and the AI coach.</li>
  <li>To send the notifications you allow.</li>
  <li>To keep accounts and the service secure, and to fix problems.</li>
</ul>

<h2>3. Who we share it with</h2>
<ul>
  <li><strong>Your gym's staff</strong> see your membership details and the information your gym's features need (for example, a trainer sees the workout and diet plans they set for you).</li>
  <li><strong>AI service (Google Gemini API)</strong>: when you use the AI coach, your message, any photo or voice clip you send, and the workout and diet context it needs to answer are sent to Google to generate the reply. Health Connect data is never included.</li>
  <li><strong>Google Firebase Cloud Messaging</strong> delivers push notifications.</li>
  <li><strong>Razorpay</strong> processes online payments you make in the app. We do not receive or store your card or UPI details.</li>
  <li><strong>WhatsApp and email</strong>: your gym can send you messages, receipts and sign-in details from its own WhatsApp number or by email.</li>
  <li><strong>Hosting and backup providers</strong> that store our servers' data on our behalf.</li>
  <li><strong>Food databases</strong> (Open Food Facts, USDA FoodData Central): when you scan or search a food we do not have yet, only the barcode or search words are sent, never who you are.</li>
  <li>Authorities, where the law requires it.</li>
</ul>

<h2>4. How we protect it</h2>
<ul>
  <li>All traffic between the app and our servers is encrypted with HTTPS (TLS).</li>
  <li>Each gym's data is kept in its own separate database, and staff accounts are limited by role.</li>
  <li>Passwords are stored only as salted hashes; sign-in attempts are rate-limited; you can see and sign out every device on your account.</li>
</ul>

<h2>5. How long we keep it, and deleting your account</h2>
<p>We keep your information while you have an account with your gym. You can delete your account at any time:</p>
<ul>
  <li><strong>In the app:</strong> Profile → Delete account. You confirm with your password, and the deletion happens straight away.</li>
  <li><strong>On the web:</strong> if you can no longer sign in, request it on the <a href="/delete-account">account deletion page</a>. We confirm the request with you and complete it within 30 days.</li>
</ul>
<p>Deleting your account permanently deletes your profile details, photo, password, workouts, diet and weight logs, Health Connect data, AI coach chats, documents, bookings, check-ins, devices and push tokens. Your gym's record of the payments it received and the memberships or fees they paid for is kept, because businesses are required to keep financial records. It is kept with your name and contact details removed, as "Deleted member" and the member number on your receipts. Copies in our backups are overwritten within 30 days.</p>

<h2>6. Your choices and rights</h2>
<p>You can see and correct much of your information in the app (Profile), change your password, turn notifications and Health Connect off, and delete your account. For anything else, such as a copy of your data or a correction your gym has to make, ask your gym or contact us as below. Depending on where you live, including under India's Digital Personal Data Protection Act, 2023, you may have further rights to access, correct, or erase your data, and to complain to a regulator.</p>

<h2>7. Children</h2>
<p>The apps are not meant for children to sign up to on their own. Accounts are created by your gym or institute; for students under 18, the institute enrols them with their parent or guardian's involvement. If you believe a child's data is in the app without that consent, contact us and we will delete it.</p>

<h2>8. Changes</h2>
<p>We will update this page when the apps change what they collect, and change the date at the top.</p>

<h2>9. Contact</h2>
<p>For privacy questions or requests, ${contactLine()}.</p>
`,
  });
}

/** Lengths the form takes; also its server-side validation. */
export const DELETION_FIELDS = {
  gym: { label: 'Gym or institute', max: 80, required: true, hint: 'Its name, or the gym code you joined with.' },
  identifier: { label: 'Your member ID or phone number', max: 60, required: true, hint: 'The one you sign in with.' },
  contact: { label: 'Phone or email to confirm with you', max: 120, required: true, hint: 'We only use it for this request.' },
  details: { label: 'Anything else (optional)', max: 1000, required: false },
};

export function deletionPageHtml({ values = {}, error = null, done = null } = {}) {
  const field = (name) => {
    const f = DELETION_FIELDS[name];
    const value = escapeHtml(values[name] ?? '');
    const input = name === 'details'
      ? `<textarea id="${name}" name="${name}" maxlength="${f.max}">${value}</textarea>`
      : `<input id="${name}" name="${name}" maxlength="${f.max}" value="${value}"${f.required ? ' required' : ''}>`;
    return `<label for="${name}">${f.label}</label>${input}${f.hint ? `<div class="muted">${f.hint}</div>` : ''}`;
  };

  const form = done
    ? `<div class="card"><p class="ok"><strong>Request received.</strong> Your reference is #${done.id}.</p>
       <p>We will confirm it with you on the phone or email you gave, then delete your account and data within 30 days.</p></div>`
    : `<form method="post" action="/delete-account" class="card">
        ${error ? `<p class="err">${escapeHtml(error)}</p>` : ''}
        ${field('gym')}${field('identifier')}${field('contact')}${field('details')}
        <button type="submit">Request account deletion</button>
      </form>`;

  return page({
    title: 'Delete your account – GymVym',
    description: 'How to delete your GymVym or CoachBook member account and data, in the app or from this page.',
    body: `
<h1>Delete your account</h1>
<p class="muted">GymVym and CoachBook member apps</p>

<h2>Fastest: in the app</h2>
<ol>
  <li>Open the app and sign in.</li>
  <li>Go to <strong>Profile</strong> and tap <strong>Delete account</strong>.</li>
  <li>Enter your password and type DELETE to confirm.</li>
</ol>
<p>Your account is deleted straight away and every device is signed out.</p>

<h2>Can't sign in? Request it here</h2>
<p>Tell us which gym and account it is. We confirm the request with you through the phone number or email on your account, so nobody else can delete it, and then delete it within 30 days.</p>
${form}

<h2>What is deleted, and what is kept</h2>
<p><strong>Deleted:</strong> your name, phone, email, date of birth, address, emergency contact, health notes, profile photo and password; workouts, routines, diet, water and weight logs; Health Connect data; AI coach chats; ID documents; class bookings and check-ins; devices, push notification tokens and passkeys.</p>
<p><strong>Kept:</strong> your gym's record of payments it received and the memberships or fees they paid for, which businesses must keep for their accounts and tax. They are kept with your name and contact details removed, as "Deleted member" and your member number. Backup copies are overwritten within 30 days.</p>
<p>See the <a href="/privacy">privacy policy</a> for more. Questions: ${contactLine()}.</p>
`,
  });
}
