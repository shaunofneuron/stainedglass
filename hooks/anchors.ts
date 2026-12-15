import { recordReply, recordTool, startTurn } from './arc'
import { splitSections } from './sections'
import type { Tone } from './sections'
import type { Anchor, Turn } from '../types'

export type { Anchor }

const KEPT = 300
const INDEXED = 15
const LISTED = 8
const GIST = 280
const TEXT = 4000
const DECIDED = 200
const SLUG_WORDS = 4
const FINDING_TONES: Tone[] = ['find', 'ok', 'warn', 'bad', 'change']
const STOP = new Set('the a an is are was were be been of to in on at for and or but it its this that with by from as so do did does why how what when which who i you we they there here just then'.split(' '))

const plain = (t: string) => t.replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim()
const sentences = (t: string, max: number) => {
  const out: string[] = []
  for (const s of plain(t).split(/(?<=[.!?])\s+/)) {
    if (out.length === 2 || (out.length && [...out, s].join(' ').length > max)) break
    out.push(s)
  }
  return out.join(' ').slice(0, max)
}
const TITLE = 90
const clip = (t: string, max: number) => (t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t)
const words = (t: string) => t.toLowerCase().split(/[^\w./-]+/).filter(w => w.length > 2 && !STOP.has(w))
const slugOf = (t: string) =>
  plain(t)
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length > 1 && /[a-z]/.test(w) && !STOP.has(w))
    .slice(0, SLUG_WORDS)
    .join('-')

export type AnchorContext = { session: string; branch?: string; n: number }

// A turn worth coming back to: it found something, asked for a decision, left work to do, or committed.
export function anchorFrom(turn: Turn, answer: string, c: AnchorContext): Anchor | null {
  const found = splitSections(answer).find(s => s.title && FINDING_TONES.includes(s.tone) && s.parts.some(p => 'text' in p))
  const body = found?.parts.find((p): p is { text: string } => 'text' in p)?.text
  const opening = answer.split(/\n\s*\n/)[0] ?? ''
  const [title, gist] = found
    ? [found.title!, sentences(body!, GIST)]
    : turn.decision
      ? [turn.decision, sentences(opening, GIST)]
      : turn.todos?.length
        ? ['Still to do', turn.todos.join('; ').slice(0, GIST)]
        : turn.commits
          ? [sentences(opening, GIST).split(/(?<=[.!?])\s+/)[0]!, sentences(opening, GIST)]
          : [null, '']
  if (!title) return null
  return {
    id: `a${c.n}`,
    slug: slugOf(gist || title),
    title: clip(plain(title), TITLE),
    gist,
    prompt: turn.prompt,
    ...(turn.asked ? { asked: turn.asked } : {}),
    at: turn.at,
    session: c.session,
    ...(c.branch ? { branch: c.branch } : {}),
    files: turn.files,
    prs: turn.prs ?? [],
    ...(turn.todos?.length ? { todos: turn.todos } : {}),
    text: answer.slice(0, TEXT),
  }
}

// A decision Claude kept with the anchor tool. Kept for the question the turn before asked, it takes that anchor's
// place and id, so the question's reply stays with the answer.
export type Pinned = { decision: string; answer: string; why?: string }
export type PinContext = { session: string; branch?: string; at: number; prompt: string; asked?: number; files: string[]; prs: number[] }

export function pin(record: Anchor[], p: Pinned, c: PinContext): { record: Anchor[]; id: string } {
  const decision = clip(plain(p.decision), TITLE)
  const decided = clip(plain(p.answer), DECIDED)
  const why = p.why?.trim() ? clip(plain(p.why), GIST) : undefined
  const kept = { slug: slugOf(`${decision} ${decided} ${why ?? ''}`), title: decision, gist: why ?? decided, decision, decided, ...(why ? { why } : {}), source: 'claude' as const }
  const text = [`Decision: ${decision}`, `Answer: ${decided}`, ...(why ? [`Why: ${why}`] : [])].join('\n')
  const i = c.asked === undefined ? -1 : record.findIndex(r => r.session === c.session && r.at === c.asked && r.source !== 'claude')
  if (i >= 0) {
    const was = record[i]!
    return { record: record.map((r, j) => (j === i ? { ...was, ...kept, text: `${text}\n\n${was.text}`.slice(0, TEXT) } : r)), id: was.id }
  }
  const a: Anchor = {
    id: `a${nextNumber(record)}`,
    ...kept,
    prompt: c.prompt,
    at: c.at,
    session: c.session,
    ...(c.branch ? { branch: c.branch } : {}),
    files: c.files,
    prs: c.prs,
    text,
  }
  return { record: [...record, a].slice(-KEPT), id: a.id }
}

const byClaude = (a: Anchor, b: Anchor) => (b.source === 'claude' ? 1 : 0) - (a.source === 'claude' ? 1 : 0)

export const nextNumber = (record: Anchor[]) => record.reduce((n, a) => Math.max(n, Number(a.id.slice(1)) || 0), 0) + 1

export function addAnchor(record: Anchor[], a: Anchor): Anchor[] {
  if (record.some(r => (r.session === a.session && r.at === a.at) || (r.title === a.title && r.gist === a.gist))) return record
  return [...record, a].slice(-KEPT)
}

const haystack = (a: Anchor) => [a.id, a.slug, a.title, a.gist, a.decided ?? '', a.why ?? '', a.asked ?? a.prompt, ...a.files, ...(a.todos ?? []), ...a.prs.map(n => `#${n}`)].join(' ').toLowerCase()

export function search(record: Anchor[], query: string, limit = LISTED): Anchor[] {
  const wanted = words(query)
  return record
    .map((a, i) => {
      const meta = haystack(a)
      const text = a.text.toLowerCase()
      return { a, i, score: wanted.reduce((n, w) => n + (meta.includes(w) ? 2 : text.includes(w) ? 1 : 0), 0) }
    })
    .filter(x => x.score >= Math.min(3, wanted.length + 1))
    .sort((x, y) => y.score - x.score || byClaude(x.a, y.a) || y.i - x.i)
    .slice(0, limit)
    .map(x => x.a)
}

const byTime = (record: Anchor[]) => [...record].sort((a, b) => a.at - b.at)
const day = (at: number) => new Date(at).toISOString().slice(0, 10)
const answered = (a: Anchor) => (a.decided ? ` → "${clip(a.decided, 80)}"` : '')
const row = (a: Anchor) => `${a.id} ${day(a.at)} ${a.slug} — ${a.title}${a.gist && a.gist !== a.title ? `: ${a.gist}` : ''}${answered(a)}`

export type RecallInput = { id?: string; query?: string }

export function recall(record: Anchor[], input: RecallInput): string {
  if (input.id) {
    const a = record.find(r => r.id === input.id?.trim())
    if (!a) return `No anchor ${input.id}. Call recall with a query to search, or with nothing for the latest.`
    return [
      `${a.id} · ${new Date(a.at).toISOString().slice(0, 16).replace('T', ' ')}Z${a.branch ? ` · ${a.branch}` : ''} · ${a.title}`,
      `asked: ${a.asked ?? a.prompt}`,
      ...(a.decided ? [`answered: ${a.decided}`] : []),
      ...(a.why ? [`why: ${a.why}`] : []),
      ...(a.files.length ? [`files: ${a.files.join(', ')}`] : []),
      ...(a.prs.length ? [`PRs: ${a.prs.map(n => `#${n}`).join(', ')}`] : []),
      '',
      a.text,
    ].join('\n')
  }
  const hits = input.query?.trim() ? search(record, input.query) : byTime(record).slice(-LISTED).reverse()
  if (!hits.length) return `No anchors match "${input.query}". Try fewer or other words, or recall with nothing for the latest.`
  return hits.map(row).join('\n')
}

// A title the gist starts with says nothing the gist does not.
const about = (a: Anchor) => (!a.gist || a.gist.startsWith(a.title.replace(/…$/, '')) ? clip(a.gist || a.title, TITLE) : `${a.title}: ${clip(a.gist, TITLE)}`)

export function anchorIndex(record: Anchor[]): string {
  if (!record.length) return ''
  return [
    'Latest anchors in this repo:',
    ...byTime(record).slice(-INDEXED).reverse().map(a => `${a.id} ${day(a.at)} ${a.slug} — ${about(a)}${answered(a)}`),
  ].join('\n')
}

export type PastTurn = { prompt: string; answer: string; at: number; branch?: string; turn: Turn }

// Reads a transcript file (JSON lines) back as its main-thread turns: each prompt and the last text the reply ended on.
export function turnsFromTranscript(jsonl: string): PastTurn[] {
  const out: PastTurn[] = []
  let turns: Turn[] = []
  let open: { prompt: string; branch?: string; answer: string; at: number } | null = null
  const close = () => {
    if (open?.answer) {
      turns = recordReply(turns, open.answer, open.at)
      out.push({ prompt: turns.at(-1)!.prompt, answer: open.answer, at: turns.at(-1)!.at, ...(open.branch ? { branch: open.branch } : {}), turn: turns.at(-1)! })
    }
    open = null
  }
  for (const raw of jsonl.split('\n')) {
    let d: any
    try {
      d = JSON.parse(raw)
    } catch {
      continue
    }
    if ((d?.type !== 'user' && d?.type !== 'assistant') || d.isSidechain || d.isMeta) continue
    const at = Date.parse(d.timestamp) || 0
    const content = d.message?.content
    const blocks: any[] = Array.isArray(content) ? content : []
    if (d.type === 'user') {
      if (blocks.some(b => b?.type === 'tool_result')) continue
      const prompt = typeof content === 'string' ? content : blocks.filter(b => b?.type === 'text').map(b => b.text).join('\n')
      if (!prompt.trim()) continue
      close()
      turns = startTurn(turns, prompt, at)
      open = { prompt, ...(d.gitBranch ? { branch: d.gitBranch } : {}), answer: '', at }
      continue
    }
    if (!open) continue
    for (const b of blocks) {
      if (b?.type === 'tool_use') turns = recordTool(turns, { tool: String(b.name), input: b.input ?? {} })
      if (b?.type === 'text' && String(b.text).trim()) {
        open.answer = String(b.text)
        open.at = at
      }
    }
  }
  close()
  return out
}
