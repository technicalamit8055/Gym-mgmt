import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * Guard rails for the design system (design-decisions.md). Two kinds:
 *
 *  - Rules: hold at all times (brand text through --brand-ink, focus through
 *    --focus, layers through --z-*, every palette passes WCAG AA contrast).
 *  - Ratchets: debt that predates the rules (literal colours, half-pixel font
 *    sizes, !important). The count may fall, never rise. When a change brings
 *    one down, lower its baseline here in the same commit.
 */

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');
const FILES = ['public/css/app.css', 'public/css/coaching.css', 'public/css/site.css', 'public/css/trainer.css'];
const css = Object.fromEntries(FILES.map((f) => [f, read(f)]));

/** Innermost rules as { sel, body, line }; comments blanked so offsets hold. */
function rules(text) {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(clean))) {
    const line = clean.slice(0, m.index + m[1].length).split('\n').length;
    out.push({ sel: m[1].trim().replace(/\s+/g, ' '), body: m[2], line });
  }
  return out;
}
const RULES = Object.fromEntries(FILES.map((f) => [f, rules(css[f])]));
const decls = (body) => body.split(';').map((d) => d.trim()).filter(Boolean);
const where = (f, r) => `${f}:${r.line} ${r.sel.slice(0, 80)}`;

/* ---------------------------------------------------------- contrast maths */
const rgb = (h) => {
  const x = h.replace('#', '');
  const f = x.length === 3 ? x.split('').map((c) => c + c).join('') : x.slice(0, 6);
  return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16));
};
const lum = (c) => {
  const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [lo, hi] = [lum(rgb(a)), lum(rgb(b))].sort((p, q) => p - q);
  return Math.floor(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
};
/** The colour a translucent `fg` makes over an opaque `bg`. */
const over = (fg, alpha, bg) => '#' + rgb(fg).map((v, i) => Math.round(v * alpha + rgb(bg)[i] * (1 - alpha)).toString(16).padStart(2, '0')).join('');

/** Custom properties a selector sets, merged across every rule whose list contains it exactly. */
function tokens(f, selector) {
  const map = {};
  for (const r of RULES[f]) {
    if (!r.sel.split(',').map((s) => s.trim()).includes(selector)) continue;
    for (const d of decls(r.body)) {
      const m = d.match(/^(--[\w-]+)\s*:\s*(.+)$/);
      if (m) map[m[1]] = m[2].trim();
    }
  }
  return map;
}
const resolve = (map, v) => {
  for (let i = 0; i < 5 && v && v.startsWith('var('); i++) v = map[v.match(/var\((--[\w-]+)/)[1]];
  return v;
};

/* The palettes, from the same lists the settings page offers. */
const { VERTICALS } = await import('../src/verticals.js');

function palette(vertical, theme, mode) {
  const f = vertical === 'coaching' ? 'public/css/coaching.css' : 'public/css/app.css';
  const first = VERTICALS[vertical].themes[0];
  const base = `body[data-vertical='${vertical}']`;
  const themed = `${base}[data-theme='${theme}']`;
  const map = {
    ...tokens('public/css/app.css', ':root'),
    ...tokens(f, base),
    ...(theme === first ? {} : tokens(f, themed)),
    ...(theme === first ? tokens(f, themed) : {}),
  };
  if (mode === 'light') {
    Object.assign(map, tokens('public/css/app.css', "body[data-mode='light']"));
    Object.assign(map, tokens(f, `${base}[data-mode='light']`));
    Object.assign(map, tokens(f, `${themed}[data-mode='light']`));
  }
  map['--brand-ink'] ??= 'var(--brand)';
  const get = (k) => resolve(map, map[k]);
  return { get, ink: get('--brand-ink') };
}

describe('design system: every palette passes WCAG 2.2 AA contrast', () => {
  for (const vertical of Object.keys(VERTICALS)) {
    for (const theme of VERTICALS[vertical].themes) {
      for (const mode of ['dark', 'light']) {
        it(`${vertical}/${theme}/${mode}`, () => {
          const p = palette(vertical, theme, mode);
          const [s2, surface, bg, brand] = [p.get('--surface-2'), p.get('--surface'), p.get('--bg'), p.get('--brand')];
          for (const [name, v] of Object.entries({ s2, bg, brand, text: p.get('--text'), muted: p.get('--muted'), ink: p.ink, onBrand: p.get('--on-brand') })) {
            assert.match(v || '', /^#([0-9a-f]{3}|[0-9a-f]{6})$/i, `${name} should resolve to a hex colour, got ${v}`);
          }
          const tint = over(brand, 0.16, surface); // a --brand-soft chip on a card: avatars, selected options
          const checks = [
            ['text on surface-2', contrast(p.get('--text'), s2), 4.5],
            ['muted on surface-2', contrast(p.get('--muted'), s2), 4.5],
            ['brand ink on surface-2', contrast(p.ink, s2), 4.5],
            ['brand ink on a brand-soft chip', contrast(p.ink, tint), 4.5],
            ['focus (brand ink) against bg', contrast(p.ink, bg), 3],
            ['on-brand label on brand fill', contrast(p.get('--on-brand'), brand), 4.5],
          ];
          const failed = checks.filter(([, r, need]) => r < need).map(([n, r, need]) => `${n}: ${r} < ${need}`);
          assert.deepEqual(failed, [], `${vertical}/${theme}/${mode}`);
        });
      }
    }
  }

  // Rank tiers are fixed roles (one colour in every preset), so each has to
  // read as text on every palette's surfaces and on its own 16% chip.
  const TIERS = ['silver', 'gold', 'platinum', 'emerald', 'diamond', 'master', 'grandmaster', 'radiant'];
  it('rank-tier colours pass 4.5:1 on every palette, both modes', () => {
    const failed = [];
    for (const vertical of Object.keys(VERTICALS)) {
      for (const theme of VERTICALS[vertical].themes) {
        for (const mode of ['dark', 'light']) {
          const p = palette(vertical, theme, mode);
          for (const tier of TIERS) {
            const c = p.get(`--tier-${tier}`);
            assert.match(c || '', /^#[0-9a-f]{6}$/i, `--tier-${tier} (${mode}) should be a hex colour`);
            for (const s of [p.get('--surface'), p.get('--surface-2')]) {
              for (const [where, bg] of [['surface', s], ['chip', over(c, 0.16, s)]]) {
                const r = contrast(c, bg);
                if (r < 4.5) failed.push(`${vertical}/${theme}/${mode} ${tier} on ${where} ${s}: ${r}`);
              }
            }
          }
        }
      }
    }
    assert.deepEqual(failed, []);
  });

  it('every theme has its own --on-brand label colour', () => {
    for (const vertical of Object.keys(VERTICALS)) {
      const f = vertical === 'coaching' ? 'public/css/coaching.css' : 'public/css/app.css';
      for (const theme of VERTICALS[vertical].themes) {
        const t = { ...tokens(f, `body[data-vertical='${vertical}']`), ...tokens(f, `body[data-vertical='${vertical}'][data-theme='${theme}']`) };
        assert.ok(t['--on-brand'], `${vertical}/${theme} sets no --on-brand`);
      }
    }
  });
});

describe('design system: rules', () => {
  it('brand-coloured text goes through --brand-ink, never raw --brand', () => {
    const bad = [];
    for (const f of FILES) for (const r of RULES[f]) if (decls(r.body).some((d) => /^color\s*:\s*var\(--brand\)/.test(d))) bad.push(where(f, r));
    assert.deepEqual(bad, [], 'use color: var(--brand-ink) — raw --brand fails 4.5:1 on white for most presets');
  });

  it('focus outlines use --focus, never raw --brand', () => {
    const bad = [];
    for (const f of FILES) for (const r of RULES[f]) if (/outline\s*:[^;]*var\(--brand\)/.test(r.body)) bad.push(where(f, r));
    assert.deepEqual(bad, []);
  });

  it('--ring and --focus are not declared on :root (they would ignore the theme)', () => {
    const t = tokens('public/css/app.css', ':root');
    assert.equal(t['--ring'], undefined);
    assert.equal(t['--focus'], undefined);
    assert.ok(t['--focus-width'] && t['--focus-offset'], 'focus geometry tokens live on :root');
  });

  it('a component that rebinds --brand also rebinds --focus, or keeps a fixed role on purpose', () => {
    // Fixed-colour roles documented in design-decisions.md: they never show a focus ring of their own.
    const FIXED = /topbar-icon|\.ck-card \.ck-btn|is-store|\.pl-new|\.pf-form|\.cl-page-btn|\.cl-new/;
    const bad = [];
    for (const r of RULES['public/css/app.css']) {
      if (!/(?:^|;)\s*--brand\s*:/.test(r.body) || /data-vertical|data-brand|:root/.test(r.sel) || FIXED.test(r.sel)) continue;
      if (!/--focus\s*:/.test(r.body)) bad.push(where('public/css/app.css', r));
    }
    assert.deepEqual(bad, []);
  });

  it('floating layers use the --z-* scale (raw z-index only 15 and under)', () => {
    const bad = [];
    for (const f of FILES) {
      for (const r of RULES[f]) {
        for (const d of decls(r.body)) {
          const m = d.match(/^z-index\s*:\s*(\d+)/);
          if (m && +m[1] > 15 && !/coach-mentions/.test(r.sel)) bad.push(`${where(f, r)} z-index ${m[1]}`);
        }
      }
    }
    assert.deepEqual(bad, []);
  });

  it('no rule strips focus with nothing in its place', () => {
    // outline:none on a :focus/:focus-visible rule needs a replacement in the same rule.
    const bad = [];
    for (const f of FILES) {
      for (const r of RULES[f]) {
        if (!/:focus/.test(r.sel) || !/outline\s*:\s*(none|0)\b/.test(r.body)) continue;
        const replaced = /box-shadow\s*:\s*(?!none)/.test(r.body) || /border-color\s*:\s*var\(--focus\)/.test(r.body);
        // Inner element carries the ring (bottom nav), or the parent frame does (diet ruler).
        const delegated = /navbar-tab|ds-ruler-scroll|ds-slider|onboard-slug input|portal-pick-search input|coach-field|portal-ex-note|qt-qty/.test(r.sel);
        if (!replaced && !delegated) bad.push(where(f, r));
      }
    }
    assert.deepEqual(bad, []);
  });

  it('keyboard focus survives forced-colour (high contrast) mode', () => {
    assert.match(css['public/css/app.css'], /@media \(forced-colors: active\)\s*\{\s*:focus-visible\s*\{[^}]*CanvasText/);
  });
});

describe('design system: ratchets (lower these as debt is paid; never raise them)', () => {
  const count = (f, test) => RULES[f].reduce((n, r) => n + decls(r.body).filter(test).length, 0);
  const literalColour = (d) => !d.startsWith('--') && /#[0-9a-f]{3,8}\b|rgba?\(/i.test(d);
  const pxFont = (d) => /^font-size\s*:\s*[\d.]+px/.test(d);
  const important = (d) => /!important/.test(d);

  const BASELINE = {
    'public/css/app.css': { literalColour: 1038, pxFont: 736, important: 38 },
    'public/css/coaching.css': { literalColour: 142, pxFont: 53, important: 0 },
    'public/css/site.css': { literalColour: 144, pxFont: 37, important: 16 },
    // The search field's four !important resets beat app.css's global input chrome.
    'public/css/trainer.css': { literalColour: 0, pxFont: 0, important: 4 },
  };
  for (const f of FILES) {
    it(`${f}: literal colours outside token definitions`, () => assert.ok(count(f, literalColour) <= BASELINE[f].literalColour, `${count(f, literalColour)} > ${BASELINE[f].literalColour}: use a token (design-decisions.md)`));
    it(`${f}: off-scale px font sizes`, () => assert.ok(count(f, pxFont) <= BASELINE[f].pxFont, `${count(f, pxFont)} > ${BASELINE[f].pxFont}: use a --text-* step`));
    it(`${f}: !important`, () => assert.ok(count(f, important) <= BASELINE[f].important, `${count(f, important)} > ${BASELINE[f].important}: fix the specificity instead`));
  }
});
