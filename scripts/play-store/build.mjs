// Builds the Play Store listing graphics into docs/play-store/ (step 2 of 2), from the
// screens capture.mjs saved: app icon, feature graphic and framed phone screenshots.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(repo, 'package.json'));
const sharp = require('sharp');
const { chromium } = require('playwright');

const shotsDir = path.join(os.tmpdir(), 'gymvym-store-shots');
const outDir = path.join(repo, 'docs', 'play-store');
fs.mkdirSync(path.join(outDir, 'screenshots'), { recursive: true });

const fg = path.join(repo, 'android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png');
const dataUri = (p) => `data:image/png;base64,${fs.readFileSync(p).toString('base64')}`;

// ── 1. App icon 512x512: full-bleed square (Play applies its own rounding) ──
const fgBuf = await sharp(fg).resize(690, 690, { kernel: 'lanczos3' }).extract({ left: 89, top: 89, width: 512, height: 512 }).png().toBuffer();
await sharp({ create: { width: 512, height: 512, channels: 4, background: '#0A0A0A' } })
  .composite([{ input: fgBuf }])
  .png({ compressionLevel: 9 })
  .toFile(path.join(outDir, 'app-icon-512.png'));

// Trimmed runner mark (no padding) for use inside graphics.
const runner = await sharp(fg).trim().resize({ height: 600, kernel: 'lanczos3' }).png().toBuffer();
const runnerUri = `data:image/png;base64,${runner.toString('base64')}`;

const font = pathToFileURL(path.join(repo, 'public/fonts/inter-latin-wght-normal.woff2')).href;
const baseCss = `
@font-face { font-family: Inter; src: url('${font}') format('woff2'); font-weight: 100 900; }
* { margin: 0; padding: 0; box-sizing: border-box; }
html, body { font-family: Inter, sans-serif; -webkit-font-smoothing: antialiased; }
.phone { position: absolute; background: #111; border-radius: 64px; padding: 16px;
  box-shadow: 0 0 0 2px #2a2a2a, 0 40px 90px rgba(0,0,0,.55), 0 0 120px rgba(255,107,26,.18); }
.phone img { display: block; width: 100%; border-radius: 50px; }
.phone::before { content: ''; position: absolute; top: 34px; left: 50%; width: 22px; height: 22px;
  margin-left: -11px; border-radius: 50%; background: #050505; box-shadow: 0 0 0 3px #1c1c1c; z-index: 2; }
.orange { background: linear-gradient(90deg, #FFB020, #FF6A1A 55%, #FF3D2E); -webkit-background-clip: text; color: transparent; }
`;

const browser = await chromium.launch({ channel: 'msedge', headless: true });

async function render(html, w, h, file) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  const png = await page.screenshot({ type: 'png' });
  await page.close();
  // Play requires no alpha on feature graphic; flatten everything to be safe.
  await sharp(png).flatten({ background: '#0A0A0A' }).png({ compressionLevel: 9 }).toFile(file);
}

const shot = (name) => dataUri(path.join(shotsDir, `${name}.png`));

// ── 2. Feature graphic 1024x500 ──
await render(`<!doctype html><html><head><style>${baseCss}
body { width: 1024px; height: 500px; overflow: hidden; position: relative;
  background: radial-gradient(700px 420px at 78% 60%, rgba(255,106,26,.30), transparent 70%),
              radial-gradient(500px 300px at 0% 0%, rgba(255,176,32,.10), transparent 70%), #0A0A0A; }
.grid { position: absolute; inset: 0; background-image: linear-gradient(rgba(255,255,255,.035) 1px, transparent 1px),
  linear-gradient(90deg, rgba(255,255,255,.035) 1px, transparent 1px); background-size: 40px 40px;
  mask-image: linear-gradient(90deg, #000 0%, transparent 60%); }
.brand { position: absolute; left: 64px; top: 70px; display: flex; align-items: center; gap: 18px; }
.brand img { height: 74px; }
.brand span { font-size: 56px; font-weight: 800; letter-spacing: -2px; color: #fff; }
h1 { position: absolute; left: 64px; top: 192px; width: 600px; white-space: nowrap; font-size: 54px; line-height: 1.06; font-weight: 800; letter-spacing: -1.6px; color: #fff; }
.chips { position: absolute; left: 64px; top: 340px; display: flex; gap: 10px; flex-wrap: wrap; width: 520px; }
.chip { font-size: 17px; font-weight: 600; color: #ffd9c2; padding: 9px 16px; border-radius: 999px;
  background: rgba(255,106,26,.12); border: 1px solid rgba(255,106,26,.35); }
.p1 { width: 250px; left: 760px; top: 60px; transform: rotate(6deg); border-radius: 40px; padding: 10px; }
.p2 { width: 250px; left: 560px; top: 110px; transform: rotate(-5deg); border-radius: 40px; padding: 10px; }
.p1 img, .p2 img { border-radius: 31px; }
.p1::before, .p2::before { top: 20px; width: 12px; height: 12px; margin-left: -6px; }
</style></head><body><div class="grid"></div>
<div class="brand"><img src="${runnerUri}"><span>GymVym</span></div>
<h1>Your gym life,<br><span class="orange">in one app</span></h1>
<div class="chips"><span class="chip">Digital pass</span><span class="chip">Workout plans</span><span class="chip">Macro tracking</span></div>
<div class="phone p2"><img src="${shot('workout')}"></div>
<div class="phone p1"><img src="${shot('home')}"></div>
</body></html>`, 1024, 500, path.join(outDir, 'feature-graphic-1024x500.png'));

// ── 3. Phone screenshots 1080x1920 ──
const screens = [
  ['home', 'Your gym,', 'in your pocket', 'Membership, days left and quick actions at a glance'],
  ['workout', 'Train with', 'a real plan', 'Follow your routine, log every set and beat your last lift'],
  ['stats', 'See every muscle', 'you trained', 'A 7-day body map shows what you hit and what you missed'],
  ['diet', 'Hit your macros', 'every day', 'Calories, protein, carbs and fat, tracked in seconds'],
  ['pass', 'Check in with', 'one scan', 'A secure QR pass replaces your gym card'],
];

let n = 0;
for (const [name, l1, l2, sub] of screens) {
  n += 1;
  await render(`<!doctype html><html><head><style>${baseCss}
body { width: 1080px; height: 1920px; overflow: hidden; position: relative;
  background: radial-gradient(900px 700px at 50% 85%, rgba(255,106,26,.28), transparent 70%),
              radial-gradient(600px 400px at 100% 0%, rgba(255,176,32,.10), transparent 70%), #0A0A0A; }
.top { position: absolute; top: 110px; left: 0; right: 0; text-align: center; padding: 0 70px; }
.mark { display: inline-flex; align-items: center; gap: 12px; color: #fff; font-weight: 700; font-size: 30px; letter-spacing: -.5px; opacity: .9; }
.mark img { height: 40px; }
h1 { margin-top: 42px; color: #fff; font-size: 92px; line-height: 1.02; font-weight: 800; letter-spacing: -3px; }
p { margin: 30px auto 0; max-width: 820px; color: #b9b9be; font-size: 36px; line-height: 1.3; text-wrap: balance; font-weight: 500; }
.phone { width: 760px; left: 160px; top: 640px; }
</style></head><body>
<div class="top">
  <div class="mark"><img src="${runnerUri}">GymVym</div>
  <h1>${l1}<br><span class="orange">${l2}</span></h1>
  <p>${sub}</p>
</div>
<div class="phone"><img src="${shot(name)}"></div>
</body></html>`, 1080, 1920, path.join(outDir, 'screenshots', `${n}-${name}.png`));
  console.log('screenshot', n, name);
}

await browser.close();
console.log('done', outDir);
