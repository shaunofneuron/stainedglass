import { expect, test } from 'claude-code/testing'
import { block, wrap } from './draw'

import { TEXT_PROPS } from './draw'
import type { Block, Line } from './draw'
import { inline, markdown, markdownPieces, sentences } from './markdown'

const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']
const plainOf = (lines: Line[]) => lines.map(l => l.map(s => s.text).join(''))
const styleOf = (lines: Line[], text: string) => lines.flat().find(s => s.text === text)?.style

test('every ANSI colour but plain blue and black has a job in the palette, plain blue being too dark to read and a black background too heavy behind code', async () => {
  const used = new Set(Object.values(TEXT_PROPS).flatMap(p => [p.color, p.backgroundColor]))
  for (const c of ANSI) {
    expect(used.has(c)).toBe(c !== 'blue' && c !== 'black')
    expect(used.has(`${c}Bright`)).toBe(true)
  }
})

test('inline markdown: code, paths, bold, italic and links take their own styles, markers dropped', async () => {
  const line = inline('Run `git status` on `hooks/register.tsx`, **then stop**, *maybe*, see [docs](https://x.y).')
  expect(line.map(s => s.text).join('')).toBe('Run git status on hooks/register.tsx, then stop, maybe, see docs.')
  expect(styleOf([line], 'git status')).toBe('code')
  expect(styleOf([line], 'hooks/register.tsx')).toBe('path')
  expect(styleOf([line], 'then stop')).toBe('strong')
  expect(styleOf([line], 'maybe')).toBe('em')
  expect(styleOf([line], 'docs')).toBe('link')
})

test('code inside bold keeps the code style', async () => {
  const line = inline('**ship `0.9.0`**')
  expect(styleOf([line], 'ship ')).toBe('strong')
  expect(styleOf([line], '0.9.0')).toBe('code')
})

test('paragraph lines keep their breaks and wrap to the width', async () => {
  const lines = markdown('one two three four five six\nshort', 12)
  expect(plainOf(lines)).toEqual(['one two', 'three four', 'five six', 'short'])
})

test('bullets become coloured markers with a hanging indent; numbers keep their digits', async () => {
  const lines = markdown('- alpha beta gamma delta\n  - nested\n1. first', 14)
  expect(plainOf(lines)).toEqual(['• alpha beta', '  gamma delta', '  • nested', '1. first'])
  expect(styleOf(lines, '•')).toBe('bullet')
  expect(TEXT_PROPS.bullet.color).toBe('cyan')
  expect(styleOf(lines, '1.')).toBe('bullet')
})

test('blank lines separate blocks once; headers are styled', async () => {
  const lines = markdown('### Title\n\n\ntext', 40)
  expect(plainOf(lines)).toEqual(['Title', '', 'text'])
  expect(styleOf(lines, 'Title')).toBe('header')
})

test('a markdown table draws as a ruled grid', async () => {
  const lines = markdown('| a | b |\n|---|---|\n| `1` | 2 |', 40)
  expect(plainOf(lines)).toEqual(['┌───┬───┐', '│ a │ b │', '├───┼───┤', '│ 1 │ 2 │', '└───┴───┘'])
})

test('a link in a table cell shows its label, so the row keeps to the width of its text', async () => {
  const drawn = plainOf(markdown('| Step | PR |\n|---|---|\n| Release | [#2](https://example.com/org/repo/pull/2) merged |', 80))
  expect(drawn).toContain('│ Release │ #2 merged │')
  expect(drawn.join('\n')).not.toContain('](')
})

test('numbers in prose are purple, including units, but not inside code', async () => {
  const line = inline('41 tests in 4m 29s, `v2` and 0.9.0')
  expect(styleOf([line], '41')).toBe('count')
  expect(styleOf([line], '4m')).toBe('count')
  expect(styleOf([line], '29s')).toBe('count')
  expect(styleOf([line], '0.9.0')).toBe('count')
  expect(styleOf([line], 'v2')).toBe('code')
  expect(TEXT_PROPS.count.color).toBe('magenta')
})

test('a bold lead-in at the start of a line or list item takes the lead style', async () => {
  const lines = markdown('- **Widths:** wrap\n**Note.** text\nmid **bold** stays', 80)
  expect(styleOf(lines, 'Widths:')).toBe('lead')
  expect(styleOf(lines, 'Note.')).toBe('lead')
  expect(styleOf(lines, 'bold')).toBe('strong')
  expect(TEXT_PROPS.lead).toEqual({ color: 'magentaBright', bold: true })
})

test('a wrap never breaks between two styled pieces of one word, so punctuation stays with its number', () => {
  const rows = wrap([{ text: 'restarts after it rotates: 2 files, +41 −' }, { text: '6', style: 'count' }, { text: ', and 38 tests pass.' }], 42)
  expect(rows.map(r => r.map(s => s.text).join(''))).toEqual(['restarts after it rotates: 2 files, +41', '−6, and 38 tests pass.'])
})

test('prose splits into sentences after a stop, never inside inline code or bold', async () => {
  expect(sentences('Run it. Then check `a. B` again! Done?')).toEqual(['Run it.', 'Then check `a. B` again!', 'Done?'])
  expect(sentences('**One. Two** stays whole. Next.')).toEqual(['**One. Two** stays whole.', 'Next.'])
  expect(sentences('file.ts is fine and 1.5 too.')).toEqual(['file.ts is fine and 1.5 too.'])
  expect(sentences('Use e.g. `foo` here. Cats vs. dogs differ. Next.')).toEqual(['Use e.g. `foo` here.', 'Cats vs. dogs differ.', 'Next.'])
  expect(sentences('See [One. Two](https://x.io/a.b) first. Then go.')).toEqual(['See [One. Two](https://x.io/a.b) first.', 'Then go.'])
})

test('a piece draws as markdown() does, and its units are its sentences, each on lines of its own', async () => {
  const text = 'First one. Second one.\n\n- **Lead** item. More here.'
  const pieces = markdownPieces(text, 60, 60)
  expect(pieces.flatMap(p => p.lines)).toEqual(markdown(text, 60))
  expect(pieces.map(p => p.source)).toEqual(['First one. Second one.', '', '- **Lead** item. More here.'])
  expect(pieces[0]!.units.map(u => plainOf(u.lines))).toEqual([['First one.'], ['Second one.']])
  expect(pieces[2]!.units.map(u => plainOf(u.lines))).toEqual([['• Lead item.'], ['  More here.']])
  expect(styleOf(pieces[2]!.units[0]!.lines, 'Lead')).toBe('lead')
})

test('a table piece has a unit per row, with its rules as units of no source', async () => {
  const text = '| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |'
  const [piece] = markdownPieces(text, 60, 60)
  expect(piece!.source).toBe(text)
  expect(piece!.units.map(u => u.source)).toEqual(['', '| a | b |', '', '| 1 | 2 |', '| 3 | 4 |', ''])
  expect(piece!.units.flatMap(u => u.lines)).toEqual(piece!.lines)
})

test('units may wrap narrower than their piece, leaving room beside each', async () => {
  const text = 'A sentence long enough to wrap at twenty cells. Short one.'
  const [piece] = markdownPieces(text, 30, 20)
  expect(piece!.lines).toEqual(markdown(text, 30))
  expect(piece!.units.flatMap(u => plainOf(u.lines)).every(l => [...l].length <= 20)).toBe(true)
})

test('without a unit width a piece draws no units', async () => {
  expect(markdownPieces('One. Two.\n\n| a |\n|---|\n| 1 |', 60).every(p => p.units.length === 0)).toBe(true)
})

test('a long kv value wraps under its own column, not back under the keys', () => {
  const b: Block = { type: 'kv', title: 'Blockers', rows: [['#334', '{bad:blocks plans} · cleanup applied, never merged · plan no-op · needs review from two people before Monday, and the rest waits on it']] }
  const lines = block(b, 80).map(l => l.map(s => s.text).join(''))
  expect(lines[1]).toMatch(/^│ #334  blocks plans/)
  expect(lines[2]).toMatch(/^│       \S/)
})

test('==text== is a highlighter mark: the markers drop and the text takes the mark style', async () => {
  const line = inline('The fix is ==one line== in `draw.ts`.')
  expect(line.map(s => s.text).join('')).toBe('The fix is one line in draw.ts.')
  expect(styleOf([line], 'one line')).toBe('mark')
  expect(TEXT_PROPS.mark.backgroundColor).toBeTruthy()
  const nested = inline('Should I ==check each against `main` and **list** 3== of them?')
  expect(nested.filter(s => /main|list|3|check/.test(s.text)).map(s => s.style)).toEqual(nested.filter(s => /main|list|3|check/.test(s.text)).map(() => 'mark'))
  expect(styleOf([nested], 'main')).toBe('mark')
})

test('the word to reply with to approve is shaded as a reply key, quoted, coded, bolded or a known approval word', async () => {
  expect(styleOf([inline('Say **go** to run all five.')], 'go')).toBe('reply')
  expect(styleOf([inline('Reply "yes" and I push.')], 'yes')).toBe('reply')
  expect(styleOf([inline('Type `ship it` when ready.')], 'ship it')).toBe('reply')
  expect(styleOf([inline('Just say go when you are set.')], 'go')).toBe('reply')
  expect(inline('I can say more later.').some(s => s.style === 'reply')).toBe(false)
  expect(TEXT_PROPS.reply.backgroundColor).toBeTruthy()
})

test('{mark:x} in a show block is a highlighter mark too', async () => {
  const lines = block({ type: 'text', lines: ['the {mark:slow} one'] }, 40)
  expect(styleOf(lines, 'slow')).toBe('mark')
})

test('a heat cell shades its whole cell darker to brighter by its share of max, labelled with its value', async () => {
  const lines = block({ type: 'table', header: ['SVC', 'P99'], rows: [['a', { heat: 10, max: 100 }], ['b', { heat: 100, max: 100 }], ['c', { heat: 55, max: 100, label: '55ms' }]] } as Block, 60)
  const cell = (text: RegExp) => lines.flat().find(s => text.test(s.text))!
  const low = cell(/^ 10 +$/)
  const high = cell(/^ 100 +$/)
  expect(low.style).not.toBe(high.style)
  expect(TEXT_PROPS[low.style!].backgroundColor).toBeTruthy()
  expect(TEXT_PROPS[high.style!].backgroundColor).toBeTruthy()
  expect(cell(/^ 55ms +$/).style).toMatch(/^heat/)
  const row = plainOf(lines).find(l => l.includes('55ms'))!
  expect(row).toMatch(/│ c +│ 55ms +│/)
})
