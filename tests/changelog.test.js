import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { changelogEntries } from '../src/changelog.js';

function setup(entries) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'changelog-'));
  const file = path.join(dir, 'changelog.json');
  const releasedFile = path.join(dir, 'data', 'changelog-released.json');
  const write = (list) => {
    fs.writeFileSync(file, JSON.stringify({ entries: list }));
    // Force a new mtime even on filesystems with coarse timestamps.
    const t = new Date(Date.now() + Math.random() * 1e6);
    fs.utimesSync(file, t, t);
  };
  write(entries);
  return { file, releasedFile, write };
}

const entry = (key, date, extra = {}) => ({ key, date, type: 'new', title: `Entry ${key}`, ...extra });

test('first run dates existing entries by their commit, not today', () => {
  const { file, releasedFile } = setup([entry('a', '2026-01-02T10:00:00Z'), entry('b', '2026-03-04T10:00:00Z')]);
  const now = () => new Date('2026-11-22T00:00:00Z');
  const entries = changelogEntries({ file, releasedFile, now });
  assert.deepEqual(entries.map((e) => [e.key, e.released]), [
    ['b', '2026-03-04T10:00:00Z'],
    ['a', '2026-01-02T10:00:00Z'],
  ]);
  assert.ok(fs.existsSync(releasedFile));
});

test('an entry that arrives later is dated the day this server first saw it', () => {
  const { file, releasedFile, write } = setup([entry('a', '2026-01-02T10:00:00Z')]);
  changelogEntries({ file, releasedFile, now: () => new Date('2026-02-01T00:00:00Z') });

  // Committed long ago but only deployed now.
  write([entry('late', '2025-12-01T10:00:00Z'), entry('a', '2026-01-02T10:00:00Z')]);
  const entries = changelogEntries({ file, releasedFile, now: () => new Date('2026-11-22T08:00:00Z') });
  assert.equal(entries[0].key, 'late', 'newest release first, whatever its commit date');
  assert.equal(entries[0].released, '2026-11-22T08:00:00.000Z');
  assert.equal(entries[1].released, '2026-01-02T10:00:00Z', 'an earlier release date is kept');
});

test('hidden entries are left out and untagged ones belong to every product', () => {
  const { file, releasedFile } = setup([
    entry('shown', '2026-01-02T10:00:00Z'),
    entry('secret', '2026-01-03T10:00:00Z', { hidden: true }),
    entry('coach', '2026-01-04T10:00:00Z', { products: ['coaching'] }),
  ]);
  const entries = changelogEntries({ file, releasedFile });
  assert.deepEqual(entries.map((e) => e.key), ['coach', 'shown']);
  assert.deepEqual(entries[0].products, ['coaching']);
  assert.deepEqual(entries[1].products, ['gym', 'library', 'coaching']);
});

test('a broken changelog.json keeps serving the last good read', () => {
  const { file, releasedFile } = setup([entry('a', '2026-01-02T10:00:00Z')]);
  assert.equal(changelogEntries({ file, releasedFile }).length, 1);
  fs.writeFileSync(file, '{ not json');
  const t = new Date(Date.now() + 5e6);
  fs.utimesSync(file, t, t);
  assert.equal(changelogEntries({ file, releasedFile }).length, 1);
});
