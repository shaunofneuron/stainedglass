import { table, wrap } from './draw'
import type { Line, Style } from './draw'

const URL = /https?:\/\/[^\s<>()`\]]*[^\s<>()`\].,;:!?'"]/g
const INLINE = new RegExp(/`([^`]+)`|\*\*(.+?)\*\*|__(.+?)__|\[([^\]]+)\]\(([^)\s]+)\)|\*([^*\s](?:[^*]*[^*\s])?)\*/.source + `|(${URL.source})` + /|==([^=\n]+?)==/.source, 'g')
const ASK_VERB = /\b(?:say|reply|type|answer|respond|send)(?:\s+(?:with|back))?\s+/gi
const APPROVAL = /^(?:go ahead|ship it|go|yes|proceed|approve|continue|lgtm|ok(?:ay)?)\b/i
const QUOTES: Record<string, string> = { '"': '"', '“': '”', "'": "'" }
const KEY_MAX = 24
const PATH = /^(?:~|\.{1,2})?\/?(?:[\w.@-]+\/)+[\w.@-]*(?::\d+)?$|^[\w.-]+\.(?:rb|ts|tsx|js|jsx|json|ya?ml|md|py|go|tf|hcl|sh|toml|lock|css|html|erb|sql)(?::\d+)?$/
const COUNT = /\b\d+(?:[.,:]\d+)*(?:%|ms|[smhkx]|KB|MB|GB|KiB|MiB|GiB)?\b/g
const BULLET = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
const HEADER = /^#{1,6}\s+(.*)$/
const TABLE_ROW = /^\s*\|.*\|\s*$/
const TABLE_RULE = /^\s*\|?\s*:?-{2,}/

export function inline(text: string, base?: Style, urlBelow = false): Line {
  const line: Line = []
  const plain = (t: string) => {
    if (!t) return
    if (base) return void line.push({ text: t, style: base })
    let last = 0
    for (const m of t.matchAll(COUNT)) {
      if (m.index! > last) line.push({ text: t.slice(last, m.index) })
      line.push({ text: m[0], style: 'count' })
      last = m.index! + m[0].length
    }
    if (last < t.length) line.push({ text: t.slice(last) })
  }
  let last = 0
  for (const m of text.matchAll(INLINE)) {
    plain(text.slice(last, m.index))
    if (m[1] !== undefined) line.push({ text: m[1], style: PATH.test(m[1]) ? 'path' : 'code' })
    else if (m[2] !== undefined || m[3] !== undefined) line.push(...inline((m[2] ?? m[3])!, 'strong', urlBelow))
    else if (m[4] !== undefined) line.push({ text: m[4], style: 'link' })
    else if (m[6] !== undefined) line.push(...inline(m[6], 'em', urlBelow))
    // Code, bold and links inside a mark keep its shading, so the highlight runs unbroken.
    else if (m[8] !== undefined) line.push(...inline(m[8], 'mark', urlBelow).map(seg => ({ ...seg, style: 'mark' as const })))
    else line.push({ text: urlBelow ? '(link below)' : m[7]!, style: 'link' })
    last = m.index! + m[0].length
  }
  plain(text.slice(last))
  return base ? line : replyKeys(line)
}

export function restyle(line: Line, from: number, to: number, style: Style): Line {
  let at = 0
  return line.flatMap(seg => {
    const start = at
    at += seg.text.length
    if (at <= from || start >= to) return [seg]
    const a = Math.max(from, start) - start
    const b = Math.min(to, at) - start
    return [{ ...seg, text: seg.text.slice(0, a) }, { text: seg.text.slice(a, b), style }, { ...seg, text: seg.text.slice(b) }].filter(s => s.text)
  })
}

// The word a reader types to approve ("say go", "reply `yes`") is shaded as a key, so the go-ahead is found at a glance.
function replyKeys(line: Line): Line {
  const text = line.map(s => s.text).join('')
  const keys: [number, number][] = []
  for (const m of text.matchAll(ASK_VERB)) {
    const p = m.index! + m[0].length
    let start = 0
    const seg = line.find(s => (start += s.text.length) > p && start - s.text.length === p)
    const close = QUOTES[text[p]!] ? text.indexOf(QUOTES[text[p]!]!, p + 1) : -1
    if (seg && (seg.style === 'code' || seg.style === 'strong') && seg.text.length <= KEY_MAX) keys.push([p, p + seg.text.length])
    else if (close > p + 1 && close - p <= KEY_MAX) keys.push([p + 1, close])
    else {
      const word = text.slice(p).match(APPROVAL)
      if (word) keys.push([p, p + word[0].length])
    }
  }
  return keys.reduce((l, [from, to]) => restyle(l, from, to, 'reply'), line)
}

export const urls = (text: string): string[] => [...new Set(text.match(URL) ?? [])]

// A cell shows a link's label; the URL gets its own link row under the frame, as a sentence's does.
const LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g
const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map(c => c.trim().replace(LINK, '$1').replace(/[`*]/g, ''))

function leadIn(line: Line): Line {
  const end = line.findIndex(s => s.style !== 'strong')
  if (end === 0) return line
  return line.map((s, i) => (end === -1 || i < end ? { ...s, style: 'lead' as Style } : s))
}

// A piece is one source line, list item or table, drawn as markdown() draws it. Its units are the same
// piece a sentence or a table row at a time, each drawn on lines of its own, for a mod that lets a
// reader point at one. A unit with no source is a table's rule: drawn, never pointed at.
export type Unit = { source: string; lines: Line[] }
export type Piece = { source: string; lines: Line[]; units: Unit[] }

const SENTENCE_END = /(?<=[.!?])\s+(?=[A-Z0-9`*_"'([])/
const ABBREVIATION = /\b(?:e\.g|i\.e|vs|etc|cf|approx|incl|esp|Mr|Mrs|Ms|Dr|St|No)\.$/i
const count = (text: string, mark: string) => text.split(mark).length - 1
const isOpen = (text: string) => count(text, '`') % 2 === 1 || count(text, '**') % 2 === 1 || count(text, '[') > count(text, ']')

// Splits prose after a sentence's end, never after an abbreviation or inside inline code, bold or a link label.
export function sentences(text: string): string[] {
  const out: string[] = []
  for (const part of text.split(SENTENCE_END)) {
    const last = out[out.length - 1]
    if (last !== undefined && (isOpen(last) || ABBREVIATION.test(last))) out[out.length - 1] = `${last} ${part}`
    else out.push(part)
  }
  return out.filter(s => s.trim())
}

const said = (text: string, isFirst: boolean) => (isFirst ? leadIn(inline(text, undefined, true)) : inline(text, undefined, true))

// Units are drawn only when `unitInner` is given, wrapped at it: a caller may set it narrower than the piece,
// to leave room beside each unit.
export function markdownPieces(text: string, inner: number, unitInner?: number): Piece[] {
  const drawsUnits = unitInner !== undefined
  const unitWidth = unitInner ?? inner
  const out: Piece[] = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (!line.trim()) {
      const last = out[out.length - 1]?.lines.at(-1)
      if (last?.length) out.push({ source: '', lines: [[]], units: [] })
      continue
    }
    if (TABLE_ROW.test(line) && TABLE_RULE.test(lines[i + 1] ?? '')) {
      const start = i
      const header = cells(line)
      const rows: string[][] = []
      const sources: string[] = []
      i += 2
      while (i < lines.length && TABLE_ROW.test(lines[i]!)) {
        sources.push(lines[i]!.trim())
        rows.push(cells(lines[i++]!))
      }
      i -= 1
      // table() draws a top rule, the header, a rule, a line per row and a bottom rule.
      const drawn = table(header, rows)
      const units: Unit[] = [
        { source: '', lines: [drawn[0]!] },
        { source: line.trim(), lines: [drawn[1]!] },
        { source: '', lines: [drawn[2]!] },
        ...sources.map((source, r) => ({ source, lines: [drawn[3 + r]!] })),
        { source: '', lines: [drawn[drawn.length - 1]!] },
      ]
      out.push({ source: lines.slice(start, i + 1).join('\n'), lines: drawn, units: drawsUnits ? units : [] })
      continue
    }
    const header = line.match(HEADER)
    if (header) {
      const drawn = wrap(inline(header[1]!, 'header', true), inner)
      out.push({ source: line, lines: drawn, units: drawsUnits ? [{ source: line, lines: drawn }] : [] })
      continue
    }
    const bullet = line.match(BULLET)
    if (bullet) {
      const indent = bullet[1]!
      const marker = /^\d/.test(bullet[2]!) ? bullet[2]! : '•'
      const hang = indent.length + marker.length + 1
      const lead = [{ text: indent }, { text: marker, style: 'bullet' as Style }, { text: ' ' }]
      const units = !drawsUnits
        ? []
        : sentences(bullet[3]!).map((source, k) => ({
            source,
            lines: wrap([...(k ? [{ text: ' '.repeat(hang) }] : lead), ...said(source, k === 0)], unitWidth, hang),
          }))
      out.push({ source: line, lines: wrap([...lead, ...said(bullet[3]!, true)], inner, hang), units })
      continue
    }
    const indent = line.length - line.trimStart().length
    const pad = { text: ' '.repeat(indent) }
    const units = !drawsUnits ? [] : sentences(line.trim()).map((source, k) => ({ source, lines: wrap([pad, ...said(source, k === 0)], unitWidth, indent) }))
    out.push({ source: line, lines: wrap([pad, ...said(line.trim(), true)], inner, indent), units })
  }
  while (out.length) {
    const last = out[out.length - 1]!
    while (last.lines.length && !last.lines[last.lines.length - 1]!.length) last.lines.pop()
    if (last.lines.length) break
    out.pop()
  }
  const clean = (drawn: Line[]) => drawn.map(l => l.filter(s => s.text))
  return out.map(p => ({ ...p, lines: clean(p.lines), units: p.units.map(u => ({ ...u, lines: clean(u.lines) })) }))
}

export function markdown(text: string, inner: number): Line[] {
  return markdownPieces(text, inner).flatMap(p => p.lines)
}
