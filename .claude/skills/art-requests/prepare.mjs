// Resizes and compresses an image the user generated into a web-ready WebP,
// keeping transparency. There is no Python or image library on this PC, so it
// draws the image onto a canvas in headless Edge (Playwright, as the
// run-gymbook driver does) and asks the canvas for a WebP.
//
// usage: node .claude/skills/art-requests/prepare.mjs <in.png|jpg|webp> <out.webp> [size=512] [quality=0.9]
// `size` is the longest side in px; the aspect ratio is kept.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const [input, output, sizeArg = '512', qualityArg = '0.9'] = process.argv.slice(2);
if (!input || !output) {
  console.error('usage: prepare.mjs <in.png> <out.webp> [size=512] [quality=0.9]');
  process.exit(2);
}
const size = Number(sizeArg);
const quality = Number(qualityArg);
const ext = path.extname(input).slice(1).toLowerCase();
const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' }[ext];
if (!mime) {
  console.error(`unsupported input type: .${ext}`);
  process.exit(2);
}

const repo = path.resolve(import.meta.dirname, '..', '..', '..');
const { chromium } = createRequire(path.join(repo, 'package.json'))('playwright');
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const page = await browser.newPage();
  const dataUrl = `data:${mime};base64,${fs.readFileSync(input).toString('base64')}`;
  const result = await page.evaluate(
    async ({ dataUrl, size, quality }) => {
      const img = new Image();
      img.src = dataUrl;
      await img.decode();
      const scale = Math.min(1, size / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * scale);
      const h = Math.round(img.naturalHeight * scale);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, w, h);
      // Is the background really transparent? Sample the four corners.
      const corners = [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]].map(([x, y]) => ctx.getImageData(x, y, 1, 1).data[3]);
      return {
        webp: canvas.toDataURL('image/webp', quality),
        from: [img.naturalWidth, img.naturalHeight],
        to: [w, h],
        transparentCorners: corners.every((a) => a === 0),
      };
    },
    { dataUrl, size, quality },
  );
  fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
  const bytes = Buffer.from(result.webp.split(',')[1], 'base64');
  fs.writeFileSync(output, bytes);
  console.log(
    `${path.resolve(output)}  ${result.from.join('×')} → ${result.to.join('×')}  ${(bytes.length / 1024).toFixed(1)} KB` +
      (result.transparentCorners ? '' : '  WARNING: corners are not transparent; the background may be solid'),
  );
} finally {
  await browser.close();
}
