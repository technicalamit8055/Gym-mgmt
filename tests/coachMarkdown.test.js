import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inlineRuns, markdownBlocks, plainText } from '../public/js/coachMarkdown.js';

describe('Coach markdown', () => {
  it('reads headings, paragraphs, lists, tables, quotes and rules', () => {
    const blocks = markdownBlocks('## Plan\nTwo lines\nof text\n\n- a\n  - nested\n- b\n\n3. c\n4. d\n\n| X | Y |\n|---|---|\n| 1 | 2 |\n\n> note\n---');
    assert.deepEqual(blocks.map((b) => b.type), ['heading', 'para', 'list', 'list', 'table', 'quote', 'rule']);
    assert.deepEqual(blocks[2].items, [
      { text: 'a', depth: 0 },
      { text: 'nested', depth: 1 },
      { text: 'b', depth: 0 },
    ]);
    assert.equal(blocks[3].start, 3);
    assert.deepEqual(blocks[4], { type: 'table', head: ['X', 'Y'], rows: [['1', '2']] });
  });

  it('reads any prefix of an answer without failing', () => {
    const text = '# A\n\n- **bold** item\n\n| a | b |\n|---|---|\n| 1 | **2** |\n\n*it* `code` [x](http://evil)';
    for (let i = 0; i <= text.length; i++) for (const block of markdownBlocks(text.slice(0, i))) inlineRuns(block.text);
  });

  it('marks runs, with a bold one still being written already bold', () => {
    assert.deepEqual(inlineRuns('Eat **120g** of *lean* meat'), [
      { text: 'Eat ', kind: '' },
      { text: '120g', kind: 'bold' },
      { text: ' of ', kind: '' },
      { text: 'lean', kind: 'italic' },
      { text: ' meat', kind: '' },
    ]);
    assert.deepEqual(inlineRuns('Eat **120'), [
      { text: 'Eat ', kind: '' },
      { text: '120', kind: 'bold' },
    ]);
    assert.deepEqual(inlineRuns('3 * 10 * 2'), [{ text: '3 * 10 * 2', kind: '' }]);
  });

  it('keeps a link’s words and drops its address', () => {
    assert.deepEqual(inlineRuns('See [this](https://evil.test)'), [
      { text: 'See ', kind: '' },
      { text: 'this', kind: '' },
    ]);
  });

  it('gives plain text to copy', () => {
    assert.equal(plainText('## Do\n1. **Squat**\n2. Row'), 'Do\n\n1. Squat\n2. Row');
  });
});
