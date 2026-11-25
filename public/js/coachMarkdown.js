/**
 * The coach's chat answers as blocks to draw: the small part of Markdown the
 * coach is asked to write (headings, lists, tables, quotes, bold, italic).
 * Reading never fails on half-written text, since an answer is drawn while it
 * is still arriving. Links become their text: the coach has none to give, and
 * one it made up must not be tappable.
 *
 * No DOM here, so the rules are tested in node (tests/coachMarkdown.test.js).
 */

const LIST_ITEM = /^(\s*)(?:([-*•+])|(\d{1,3})[.)])\s+(.*)$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*$/;
const DIVIDER = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const isRow = (line) => /^\s*\|.*\|\s*$/.test(line);
const cells = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((cell) => cell.trim());

/**
 * @param {string} source the answer, or as much of it as has arrived
 * @returns {Array<object>} blocks: { type: 'heading', level, text },
 *   { type: 'list', ordered, start, items: [{ text, depth }] },
 *   { type: 'table', head, rows }, { type: 'quote', text }, { type: 'rule' },
 *   { type: 'para', text }
 */
export function markdownBlocks(source) {
  const blocks = [];
  const lines = String(source ?? '').replace(/\r\n/g, '\n').split('\n');
  let para = [];
  const endPara = () => {
    if (para.length) blocks.push({ type: 'para', text: para.join('\n') });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) {
      endPara();
      continue;
    }
    // A code fence is not asked for; its lines are read as plain text.
    if (/^\s*```/.test(line)) continue;
    const heading = HEADING.exec(line);
    if (heading) {
      endPara();
      blocks.push({ type: 'heading', level: Math.min(3, heading[1].length), text: heading[2] });
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      endPara();
      blocks.push({ type: 'rule' });
      continue;
    }
    if (isRow(line) && DIVIDER.test(lines[i + 1] ?? '')) {
      endPara();
      const head = cells(line);
      const rows = [];
      i += 2;
      while (i < lines.length && isRow(lines[i])) rows.push(cells(lines[i++]));
      i -= 1;
      blocks.push({ type: 'table', head, rows });
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      endPara();
      const ordered = item[3] !== undefined;
      const depth = item[1].length >= 2 ? 1 : 0;
      const last = blocks.at(-1);
      const entry = { text: item[4], depth };
      // A nested item joins the list above it whichever kind it is.
      if (last?.type === 'list' && (depth || last.ordered === ordered)) last.items.push(entry);
      else blocks.push({ type: 'list', ordered, start: ordered ? Number(item[3]) : 1, items: [entry] });
      continue;
    }
    if (/^\s*>/.test(line)) {
      endPara();
      const text = line.replace(/^\s*>\s?/, '');
      const last = blocks.at(-1);
      if (last?.type === 'quote') last.text += `\n${text}`;
      else blocks.push({ type: 'quote', text });
      continue;
    }
    // An indented line straight after a list item goes on with it.
    if (/^\s{2,}/.test(line) && !para.length && blocks.at(-1)?.type === 'list' && lines[i - 1]?.trim()) {
      blocks.at(-1).items.at(-1).text += ` ${line.trim()}`;
      continue;
    }
    para.push(line.trim());
  }
  endPara();
  return blocks;
}

const INLINE = /\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|`([^`\n]+)`|\[([^\]\n]+)\]\([^)\n]*\)|(?<![\w*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\w*])/g;

/** A line's runs: [{ text, kind: '' | 'bold' | 'italic' | 'code' }]. */
export function inlineRuns(source) {
  const text = String(source ?? '');
  const runs = [];
  let at = 0;
  const push = (value, kind) => {
    if (value) runs.push({ text: value, kind });
  };
  for (const m of text.matchAll(INLINE)) {
    push(text.slice(at, m.index), '');
    if (m[1] ?? m[2]) push(m[1] ?? m[2], 'bold');
    else if (m[3]) push(m[3], 'code');
    else if (m[4]) push(m[4], '');
    else push(m[5], 'italic');
    at = m.index + m[0].length;
  }
  const rest = text.slice(at);
  // A bold run still being written is already bold.
  const open = rest.indexOf('**');
  if (open !== -1) {
    push(rest.slice(0, open), '');
    push(rest.slice(open + 2), 'bold');
  } else {
    push(rest, '');
  }
  return runs;
}

/** The answer as plain text, for copying and for reading aloud. */
export function plainText(source) {
  const line = (text) => inlineRuns(text).map((run) => run.text).join('');
  return markdownBlocks(source)
    .map((block) => {
      if (block.type === 'list') {
        let number = block.start - 1;
        return block.items
          .map((item) => `${item.depth ? '  • ' : block.ordered ? `${(number += 1)}. ` : '• '}${line(item.text)}`)
          .join('\n');
      }
      if (block.type === 'table') return [block.head, ...block.rows].map((row) => row.map(line).join(' | ')).join('\n');
      if (block.type === 'rule') return '';
      return line(block.text);
    })
    .filter(Boolean)
    .join('\n\n');
}
