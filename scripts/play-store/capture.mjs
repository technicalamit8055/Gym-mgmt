// Captures member-app screens at 3x for the Play listing (step 1 of 2; build.mjs is step 2).
// Needs the run-gymbook driver serving (node .claude/skills/run-gymbook/driver.mjs serve).
// For screens that look in use, first give the seeded member a membership, a routine,
// a workout and meals logged today through the driver's `api` command.
// Usage: node scripts/play-store/capture.mjs [home workout diet pass stats ...]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(repo, 'package.json'));
const { chromium } = require('playwright');
const s = JSON.parse(fs.readFileSync(path.join(os.tmpdir(), 'gymbook-run', 'session.json'), 'utf8'));
const out = path.join(os.tmpdir(), 'gymvym-store-shots');
fs.mkdirSync(out, { recursive: true });
const only = process.argv.slice(2);

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
await ctx.addInitScript((entries) => { for (const [k, v] of Object.entries(entries)) localStorage.setItem(k, v); }, s.roles.member.storage);

async function open(tab) {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('  pageerror', e.message));
  await page.goto(`${s.base}/g/ironworks/#/portal/${tab}`);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(900);
  const notNow = page.getByText('Not now', { exact: true });
  if (await notNow.count()) { await notNow.first().click().catch(() => {}); await page.waitForTimeout(500); }
  return page;
}

const jobs = {
  async home() { return open('home'); },
  async workout() { return open('workout'); },
  async diet() { return open('diet'); },
  async pass() { return open('pass'); },
  async stats() {
    const p = await open('workout');
    await p.getByText('Statistics', { exact: true }).first().click();
    await p.waitForLoadState('networkidle'); await p.waitForTimeout(1200);
    return p;
  },
  async coach() {
    const p = await open('workout');
    const btn = p.locator('[aria-label*="oach" i], [title*="oach" i]').first();
    console.log('  coach buttons', await p.locator('[aria-label*="oach" i], [title*="oach" i]').count());
    await btn.click();
    await p.waitForLoadState('networkidle'); await p.waitForTimeout(1500);
    return p;
  },
  async leaderboard() {
    const p = await open('workout');
    await p.getByText('Leaderboard', { exact: true }).first().click();
    await p.waitForLoadState('networkidle'); await p.waitForTimeout(1200);
    return p;
  },
};

for (const [name, job] of Object.entries(jobs)) {
  if (only.length && !only.includes(name)) continue;
  try {
    const page = await job();
    await page.screenshot({ path: path.join(out, `${name}.png`) });
    console.log('ok', name);
    await page.close();
  } catch (err) {
    console.log('FAIL', name, err.message.split('\n')[0]);
  }
}
await browser.close();
