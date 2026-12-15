import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Progress, Task, TaskStatus } from '../types'
import { block, gaugeLine, parse, options, strip, testBar, TEXT_PROPS, titleLabel, wrap } from './draw'
import type { Block, Line, Seg, StepStatus, Style } from './draw'
import { splitOptions } from './gates'
import { changeCounts, counts, diffLines, headLines, langOf, shortPath } from './files'
import { highlight } from './highlight'
import { inline, markdownPieces, restyle, urls } from './markdown'
import type { Piece } from './markdown'
import { splitSections } from './sections'
import { gather } from './progress'
import { recordReply, recordTool, sessionRefs, startTurn } from './arc'
import { addAnchor, anchorFrom, anchorIndex, nextNumber, pin, recall, turnsFromTranscript } from './anchors'
import type { Anchor } from './anchors'
import type { Turn } from './arc'
import type { Io, Snapshot } from './progress'
import { overview } from './overview'
import { applyColours, arrow, choicesFor, defaultOf, GROUPS, ROLES, stepColour, STOPS } from './colours'
import type { Role } from './colours'
import type { Row } from './overview'
import type { Tone } from './sections'

const TOOL = 'mcp__stainedglass__show'
const TASK_TOOLS = ['TodoWrite', 'TaskCreate', 'TaskUpdate']
const QUIET_TOOLS = [TOOL, ...TASK_TOOLS]
const OUTPUT_TAIL = 10
const TONE_STYLE: Record<Tone, Style> = { border: 'frame', ok: 'ok', warn: 'risk', bad: 'bad', ask: 'decision', plan: 'plan', find: 'find', change: 'change' }

const RUNS_KEPT = 8
const progress = atom({ plugin: 'stainedglass', key: 'progress' } as const, {} as Record<string, Progress>, { shape: 'progress-2' })
const arc = atom({ plugin: 'stainedglass', key: 'arc' } as const, [] as Turn[], { shape: 'arc-2' })
// Whether replies raise the prose component this session. stainedglass writes false at session start; a mod
// that wraps the units hooks state.set on this key and passes true, which also tells it replies are drawn
// here. Left false, a reply raises nothing and draws as it always has.
const raisesProse = atom({ plugin: 'stainedglass', key: 'prose' } as const, false)
// Which anchor a reply's text earned, keyed by replyKey, so the reply can show its chip.
const anchorOf = atom({ plugin: 'stainedglass', key: 'anchorOf' } as const, {} as Record<string, string>)
const RECALL = 'mcp__stainedglass__recall'
const replyKey = (text: string) => text.trim().slice(0, 200)
const RECALL_DESCRIPTION = `Look up an earlier turn of work in this repo, from this session or an earlier one. stainedglass keeps an anchor (a1, a2, …) for each turn that found something, asked for a decision, left work to do or committed; the latest are listed below.

Call it when the user points at earlier work ("what did we decide about the pane", "go back to a12", "why did we change X") or when you need why something was done, before re-reading files or transcripts.
- {id: "a12"}: that turn's full reply, what was asked, when, the branch, files and PRs
- {query: "progress lookup prefix"}: anchors ranked by the words they share with the query, one line each
- {}: the latest anchors`
const RECALL_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'An anchor id such as a12' },
    query: { type: 'string', description: 'Words to search the anchors for' },
  },
} as const
const ANCHOR = 'mcp__stainedglass__anchor'
const ANCHOR_DESCRIPTION = `Keep a decision the user settled, so later sessions find what was decided and why through recall.

Call it once, right after the user's reply settles a choice in their own words: they steer, turn something down, add a constraint, or pick something other than what you recommended. Do not call it for a plain go-ahead ("yes", "go", "1") on what you proposed, or for choices you made on your own.
- decision: the question, in a few words
- answer: what was decided, in the user's terms
- why: the reason they gave, or that the conversation makes plain`
const ANCHOR_SCHEMA = {
  type: 'object',
  properties: {
    decision: { type: 'string', description: 'The question that was settled, in a few words' },
    answer: { type: 'string', description: 'What was decided' },
    why: { type: 'string', description: 'Why, if known' },
  },
  required: ['decision', 'answer'],
} as const
// A record kept under an older shape is dropped and backfilled again under the new one.
const ANCHOR_SHAPE = 'anchors-7'
const OLD_SHAPES = ['anchors', 'anchors-2', 'anchors-3', 'anchors-4', 'anchors-5', 'anchors-6']
let anchorKey: string | undefined

async function gitOut($: EngineInterface, argv: string[], cwd: string) {
  return (await hostIo($).run(argv, cwd))?.trim() || undefined
}

// A read's answer is capped at 4 MiB as it crosses into the plugin, escapes included, so a transcript full of
// quotes is read in ranges well under that.
const READ_LIMIT = 1024 * 1024
const utf8Length = (t: string) => {
  let n = 0
  for (const ch of t) {
    const c = ch.codePointAt(0)!
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4
  }
  return n
}

// A larger file is read in ranges, each cut back to its last whole line, so no character or JSON line is split
// across two reads.
async function readLines($: EngineInterface, path: string, size: number): Promise<string> {
  if (!(size > READ_LIMIT)) return $.fs.read(path)
  const parts: string[] = []
  let offset = 0
  while (offset < size) {
    const chunk = await $.fs.read(path, { offset, length: Math.min(READ_LIMIT, size - offset) })
    const whole = offset + READ_LIMIT >= size ? chunk : chunk.slice(0, chunk.lastIndexOf('\n') + 1)
    if (!whole) break
    parts.push(whole)
    offset += utf8Length(whole)
  }
  return parts.join('')
}

type Kept = { anchors: Anchor[]; seen: Record<string, number> }
type Candidate = { turn: Turn; answer: string; session: string; branch?: string }
const START_BUDGET_MS = 2000
const RECALL_BUDGET_MS = 20_000
let ownTranscript: string | undefined

const readKept = async ($: EngineInterface): Promise<Kept> => {
  const kept = anchorKey ? ((await $.store.get(anchorKey)) as Kept | undefined) : undefined
  return { anchors: kept?.anchors ?? [], seen: kept?.seen ?? {} }
}

// Adds anchors to the record as it stands now, so two sessions writing at once each keep the other's.
async function keep($: EngineInterface, found: Candidate[], seen: Record<string, number> = {}): Promise<Anchor[]> {
  if (!anchorKey) return []
  const kept = await readKept($)
  let anchors = kept.anchors
  const added: Anchor[] = []
  for (const c of [...found].sort((x, y) => x.turn.at - y.turn.at)) {
    const a = anchorFrom(c.turn, c.answer, { session: c.session, ...(c.branch ? { branch: c.branch } : {}), n: nextNumber(anchors) })
    if (!a) continue
    const next = addAnchor(anchors, a)
    if (next !== anchors) added.push(a)
    anchors = next
  }
  await $.store.set(anchorKey, { anchors, seen: { ...kept.seen, ...seen } })
  return added
}

// Reads the repo's other transcripts into the record, newest first, each once per size it has been seen at, so a
// session that grew is read again and adds only its new turns. Stops once the budget is spent; the rest waits for
// the next call.
async function ingest($: EngineInterface, budgetMs: number) {
  if (!anchorKey || !ownTranscript) return
  const dir = ownTranscript.slice(0, ownTranscript.lastIndexOf('/'))
  const { seen } = await readKept($)
  const files = (await $.fs.list(dir).catch(() => []))
    .filter(f => f.kind !== 'dir' && f.name.endsWith('.jsonl') && `${dir}/${f.name}` !== ownTranscript && seen[f.name] !== f.size)
    .sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0))
  const started = await $.clock.now()
  for (const f of files) {
    const text = await readLines($, `${dir}/${f.name}`, f.size).catch(err => {
      $.ui.log(`anchors: could not read ${f.name}: ${err instanceof Error ? err.message : String(err)}`, { to: 'debug' })
      return null
    })
    if (text === null) continue
    const session = f.name.replace(/\.jsonl$/, '')
    await keep($, turnsFromTranscript(text).map(t => ({ turn: t.turn, answer: t.answer, session, ...(t.branch ? { branch: t.branch } : {}) })), { [f.name]: f.size })
    if ((await $.clock.now()) - started > budgetMs) break
  }
}

// The record of each repo's anchors; the index of the latest goes in the recall tool's description at session start.
async function startAnchors($: EngineInterface, cwd: string): Promise<string> {
  const root = (await gitOut($, ['git', 'rev-parse', '--show-toplevel'], cwd)) ?? cwd
  anchorKey = `${ANCHOR_SHAPE}:${root}`
  for (const old of OLD_SHAPES) await $.store.delete(`${old}:${root}`).catch(() => undefined)
  ownTranscript = (await $.session.info()).transcriptPath
  await ingest($, START_BUDGET_MS)
  return anchorIndex((await readKept($)).anchors)
}

// Claude keeps a decision with the anchor tool; one kept for the question the turn before asked takes its place.
async function pinAnchor($: EngineInterface, input: { decision?: string; answer?: string; why?: string }): Promise<string> {
  if (!anchorKey) return 'Nothing kept: anchors are off in this session.'
  if (!input.decision?.trim() || !input.answer?.trim()) return 'Nothing kept: give the decision and the answer.'
  const turns = (await read($, arc)) ?? []
  const now = turns.at(-1)
  const before = turns.at(-2)
  const branch = await gitOut($, ['git', 'rev-parse', '--abbrev-ref', 'HEAD'], await $.session.cwd())
  const kept = await readKept($)
  const { record, id } = pin(kept.anchors, { decision: input.decision, answer: input.answer, ...(input.why ? { why: input.why } : {}) }, {
    session: await $.session.id(),
    ...(branch ? { branch } : {}),
    at: await $.clock.now(),
    prompt: now?.prompt ?? '',
    ...(before?.decision ? { asked: before.at } : {}),
    files: now?.files ?? [],
    prs: now?.prs ?? [],
  })
  await $.store.set(anchorKey, { ...kept, anchors: record })
  return `Kept as ${id}.`
}

async function keepAnchor($: EngineInterface, answer: string) {
  const turn = ((await read($, arc)) ?? []).at(-1)
  if (!anchorKey || !turn) return
  const branch = await gitOut($, ['git', 'rev-parse', '--abbrev-ref', 'HEAD'], await $.session.cwd())
  const [a] = await keep($, [{ turn, answer, session: await $.session.id(), ...(branch ? { branch } : {}) }])
  if (a) await update($, anchorOf, map => ({ ...(map ?? {}), [replyKey(answer)]: `${a.id} · ${a.slug}` }))
}

const PROGRESS_NAMES = ['progress', 'stainedglass-progress']
let progressName: string | undefined

const hostIo = ($: EngineInterface): Io => ({
  read: path => $.fs.read(path).catch(() => null),
  list: async dir => (await $.fs.list(dir)).map(e => ({ name: e.name, isDir: e.kind === 'dir' })),
  run: async (argv, cwd) => {
    try {
      const ran = await $.process.run(argv, { cwd, timeoutMs: 30_000 })
      return ran.exitCode === 0 ? ran.stdout : null
    } catch {
      return null
    }
  },
})

const unmark = (s: string) => s.replace(/\{\w+:([^{}]*)\}/g, '$1')

function progressText(rows: Row[], at: number): string {
  const banner = rows[0]?.block as { title?: string } | undefined
  const left = rows.find(r => r.block?.type === 'box' && r.block.title === 'Still to do')?.block as { lines?: string[] } | undefined
  const prs = rows.flatMap(r => (r.prs ? r.prs.map(p => `- ${r.title}: [#${p.number}](${p.url}) ${p.title}`) : []))
  return [`**Progress** · ${banner?.title ?? ''} · ${new Date(at).toISOString().slice(11, 19)}Z`, ...(left?.lines ?? []).map(l => `- ${unmark(l)}`), ...prs].join('\n')
}

async function runProgress($: EngineInterface) {
  const started = await $.clock.now()
  const root = await $.session.cwd()
  const key = `progress:${root}`
  const turns = await read($, arc)
  const prev = ((await $.store.get(key)) ?? null) as Snapshot | null
  const { snap, ...repo } = await gather(root, hostIo($), new Date(started), prev, sessionRefs(turns))
  await $.store.set(key, snap)
  const rows = overview(repo.isRepo ? repo : null, turns, await read($, tasks), started)
  const text = progressText(rows, started)
  const shown: Progress = { rows, ms: (await $.clock.now()) - started }
  await update($, progress, runs => Object.fromEntries([...Object.entries(runs ?? {}), [text, shown] as const].slice(-RUNS_KEPT)))
  return text
}

function drawProgress($: EngineInterface, e: any, shown: Progress) {
  const { Box, Text, Link } = $.ui.resolve(e) as any
  const outer = outerOf(e)
  const segs = (line: Line) => merged(line).map(seg => (seg.style ? <Text {...TEXT_PROPS[seg.style]}>{seg.text}</Text> : seg.text))
  const parts = (shown.rows as Row[]).map((r, i) => {
    const gap = i ? <Text> </Text> : null
    if (r.prs)
      return (
        <Box flexDirection="column">
          {gap}
          <Text {...TEXT_PROPS.heading}>{r.title}</Text>
          {r.prs.map(pr => (
            <Box flexDirection="row">
              <Link href={pr.url} label={`#${pr.number}`} />
              <Text wrap="truncate-end">
                {'  '}
                {segs([...parse(pr.status), { text: ` · ${pr.title}` }])}
              </Text>
            </Box>
          ))}
        </Box>
      )
    return (
      <Box flexDirection="column">
        {gap}
        {paint($, e, block(r.block!, outer))}
      </Box>
    )
  })
  return (
    <Box flexDirection="column">
      {parts}
      {paint($, e, [[], [{ text: `gathered in ${shown.ms}ms · run /${progressName ?? 'progress'} again to update`, style: 'info' }]])}
    </Box>
  )
}

const tasks = atom({ plugin: 'stainedglass', key: 'tasks' } as const, [] as Task[], { shape: 'tasks-1' })

const STEP_OF: Record<TaskStatus, StepStatus> = { completed: 'complete', in_progress: 'current', pending: 'locked' }

type Input = { title?: string; blocks?: Block[] }

function applyTask(list: Task[], tool: string, input: any, result: any): Task[] {
  switch (tool) {
    case 'TodoWrite':
      return (input.todos ?? []).map((t: any, i: number): Task => ({
        id: String(i + 1),
        subject: t.content,
        activeForm: t.activeForm,
        status: t.status,
        blockedBy: [],
      }))
    case 'TaskCreate': {
      const id = result?.task?.id
      if (!id) return list
      return [...list, { id: String(id), subject: input.subject, activeForm: input.activeForm, status: 'pending', blockedBy: [] }]
    }
    case 'TaskUpdate': {
      if (input.status === 'deleted') return list.filter(t => t.id !== input.taskId)
      return list.map(t =>
        t.id !== input.taskId
          ? t
          : {
              ...t,
              subject: input.subject ?? t.subject,
              activeForm: input.activeForm ?? t.activeForm,
              status: input.status ?? t.status,
              blockedBy: [...new Set([...t.blockedBy, ...(input.addBlockedBy ?? [])])],
            },
      )
    }
    case 'TaskList':
      return (result?.tasks ?? []).map((t: any): Task => ({
        id: String(t.id),
        subject: t.subject,
        activeForm: list.find(o => o.id === String(t.id))?.activeForm,
        status: t.status,
        blockedBy: t.blockedBy ?? [],
      }))
  }
  return list
}

function stripLine(list: Task[]): Line {
  const current = list.findIndex(t => t.status === 'in_progress')
  const done = list.filter(t => t.status === 'completed').length
  const task = list[current]
  const tail = task ? `  ${current + 1}/${list.length} ${task.activeForm ?? task.subject}` : `  ${done}/${list.length} done`
  return [...strip(list.map(t => ({ status: STEP_OF[t.status] ?? 'locked' }))), { text: '  ' }, ...gaugeLine(done, list.length, undefined, 'ok'), { text: tail }]
}

function taskRow(task: Task, list: Task[]): Line {
  const [glyph, style] = task.status === 'completed' ? ['✓', 'ok'] : task.status === 'in_progress' ? ['●', 'id'] : ['○', 'info']
  const waiting = task.blockedBy.filter(id => list.find(t => t.id === id)?.status !== 'completed')
  const text = task.status === 'in_progress' ? (task.activeForm ?? task.subject) : task.subject
  return [
    { text: glyph, style: style as Style },
    { text: ' ' },
    { text, style: task.status === 'pending' ? undefined : task.status === 'completed' ? 'info' : 'id' },
    ...(waiting.length ? [{ text: `  blocked by ${waiting.map(id => `#${id}`).join(', ')}`, style: 'info' as Style }] : []),
  ]
}

function boardLines(list: Task[], maxRows: number): Line[] {
  const room = Math.max(1, maxRows - 1)
  let shown = list
  if (shown.length > room) {
    const open = list.filter(t => t.status !== 'completed')
    const done = list.filter(t => t.status === 'completed').slice(-(Math.max(0, room - 1 - open.length)))
    shown = list.filter(t => open.includes(t) || done.includes(t)).slice(0, room - 1)
  }
  const hidden = list.length - shown.length
  const rows = [stripLine(list), ...shown.map(t => taskRow(t, list))]
  if (hidden > 0) rows.push([{ text: `+${hidden} more`, style: 'info' }])
  return rows
}

function compactTaskRow(tool: string, input: any, output: any, list: Task[]): Line | undefined {
  if (tool === 'TodoWrite') {
    const todos = (input.todos ?? []) as { status: TaskStatus }[]
    const done = todos.filter(t => t.status === 'completed').length
    return [...strip(todos.map(t => ({ status: STEP_OF[t.status] ?? 'locked' }))), { text: `  ${done}/${todos.length} todos`, style: 'info' }]
  }
  if (tool === 'TaskCreate') {
    const id = output?.task?.id
    return [{ text: '○ ', style: 'info' }, { text: id ? `#${id} ` : '', style: 'id' }, { text: input.subject ?? '' }, { text: ' created', style: 'info' }]
  }
  if (tool === 'TaskUpdate') {
    const task = list.find(t => t.id === input.taskId)
    const subject = input.subject ?? task?.subject ?? ''
    const status = input.status as TaskStatus | 'deleted' | undefined
    const [glyph, style]: [string, Style] =
      status === 'completed' ? ['✓', 'ok'] : status === 'in_progress' ? ['●', 'id'] : status === 'deleted' ? ['✗', 'info'] : ['○', 'info']
    const change = status ? ` → ${status}` : ' updated'
    return [{ text: glyph, style }, { text: ` #${input.taskId} ${subject}` }, { text: change, style: status ? style : 'info' }]
  }
  return undefined
}

const SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'Optional heading drawn above the blocks.' },
    blocks: {
      type: 'array',
      description: 'Blocks drawn top to bottom.',
      items: {
        type: 'object',
        properties: {
          type: { enum: ['banner', 'box', 'text', 'kv', 'table', 'gauge', 'timeline', 'phases', 'options'] },
          title: { type: 'string' },
          lines: { type: 'array', items: { type: 'string' } },
          rows: { type: 'array', description: 'kv: [key, value] pairs. table: arrays of cells; a cell is a string, {gauge, max, target?}, {segments: [{value, kind: ok|active|warn|bad}], max?}, or {heat, max?, label?}.' },
          footer: { type: 'array', description: 'table: a totals row drawn below a rule, cells as in rows.' },
          header: { type: 'array', items: { type: 'string' } },
          value: { type: 'number' },
          max: { type: 'number' },
          target: { type: 'number' },
          label: { type: 'string' },
          caption: { type: 'string' },
          low: { type: ['number', 'string'], description: 'A number, or an ISO 8601 timestamp such as 2026-12-03T20:15:00Z' },
          high: { type: ['number', 'string'], description: 'A number, or an ISO 8601 timestamp such as 2026-12-03T20:15:00Z' },
          lowLabel: { type: 'string' },
          highLabel: { type: 'string' },
          density: { type: 'array', items: { type: 'number' }, description: 'Values spread evenly across the range, drawn as ▁..█.' },
          marks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                at: { type: ['number', 'string'], description: 'A number, or an ISO 8601 timestamp such as 2026-12-03T20:15:00Z' },
                kind: { enum: ['highlight', 'point', 'active', 'error', 'marker', 'reference'] },
                label: { type: 'string' },
              },
              required: ['at'],
            },
          },
          legend: { type: 'boolean' },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: { name: { type: 'string' }, status: { enum: ['complete', 'current', 'locked'] } },
              required: ['name', 'status'],
            },
          },
          options: {
            type: 'array',
            items: {
              type: 'object',
              properties: { key: { type: 'string' }, label: { type: 'string' }, disabled: { type: 'string' } },
              required: ['key', 'label'],
            },
          },
        },
        required: ['type'],
      },
    },
  },
  required: ['blocks'],
}

const DESCRIPTION = `Draw a boxed terminal display inline in the transcript for the user: framed sections, key/value panels, unicode tables with gauges, step strips and option boxes.

Reach for it where layout helps the user act or keep their bearings: a plan's steps and where you are in them, the options at a decision point side by side, a task or status panel, a summary of what changed or what a review found, a comparison across many items. Keep each display focused; one or two per answer at most. The timeline block is for the rare case where the spread of values along a range is itself the point.

When something you were watching finishes (a background task, a Monitor, a rollout, a plan or apply, a gate check's PASS/FAIL) or several resources share one status, draw one status panel at that milestone without being asked: phases for where the workflow is, a table with a row per resource (gauges for N of M ready or rolled), a timeline of the events, and a kv of what is still open and who acts next. Draw a failure as loudly as a success, so silence never reads as OK. One panel per milestone, not one per poll. The user sees the display; you only read an acknowledgement, so state anything the user must act on in prose too.

Blocks (each {type, ...}):
- banner {title, lines?}            magenta-framed header
- box {title?, lines}               grey titled frame
- text {lines}                      unframed lines
- kv {title?, rows: [[key, value]]} aligned key/value, framed when titled
- table {title?, header, rows, footer?}  cells are strings, {gauge, max, target?}, {segments: [{value, kind}], max?}: one bar split ok green, active cyan, warn yellow, bad red, rest dim; or {heat, max?, label?}: the cell shaded dark to bright blue by heat/max, so a column reads as a heatmap; footer is a totals row
- gauge {label?, value, max, target?, caption?}  12-cell bar. No target means progress: cyan while it fills, green when complete. A target means capacity: tick at target, green below, yellow from target, red at max
- timeline {title?, low, high, lowLabel?, highLabel?, density?, marks?: [{at, kind?, label?}], legend?}  low/high/at take numbers or ISO timestamps; timestamp ends label as HH:MM UTC
    kinds: highlight ★, point ▲, active ●, error ✗, marker ◆, reference ·
- phases {steps: [{name, status: complete|current|locked}]}  ✓●○ strip
- options {options: [{key, label, disabled?}]}  [k] label grid; q sorts last; disabled rows dim with reason

Any string may carry inline styles: {id:name} cyan, {range:a..b} bright blue, {measure:42} bold, {heading:x} bold, {ok:x} green, {warn:x} yellow, {bad:x} red, {info:x} dim, {mark:x} a yellow highlighter behind the one thing to notice.`

function merged(line: Line): Seg[] {
  const out: Seg[] = []
  for (const seg of line) {
    const last = out[out.length - 1]
    if (last && last.style === seg.style) out[out.length - 1] = { ...last, text: last.text + seg.text }
    else out.push(seg)
  }
  return out
}

function lineText($: EngineInterface, e: any, line: Line, plainProps: Record<string, unknown> = {}) {
  const { Text } = $.ui.resolve(e) as any
  const segs = merged(line)
  if (segs.length <= 1)
    return (
      <Text wrap="truncate-end" {...(segs[0]?.style ? TEXT_PROPS[segs[0].style] : plainProps)}>
        {segs[0]?.text || ' '}
      </Text>
    )
  return <Text wrap="truncate-end" {...plainProps}>{segs.map(seg => (seg.style ? <Text {...TEXT_PROPS[seg.style]}>{seg.text}</Text> : seg.text))}</Text>
}

function paint($: EngineInterface, e: any, lines: Line[], paddingLeft = 0, plainProps: Record<string, unknown> = {}) {
  const { Box } = $.ui.resolve(e) as any
  return (
    <Box flexDirection="column" paddingLeft={paddingLeft}>
      {lines.map(line => lineText($, e, line, plainProps))}
    </Box>
  )
}

const BANDED: Style[] = ['added', 'removed']

function band(lines: Line[], inner: number): Line[] {
  return lines.map(line => {
    const style = line[0]?.style
    if (line.length !== 1 || !style || !BANDED.includes(style)) return line
    return [{ text: line[0]!.text.padEnd(inner), style }]
  })
}

function rule(label: Line, outer: number, tone: Style): Line {
  if (!label.length) return [{ text: '─'.repeat(outer), style: tone }]
  const used = 4 + label.reduce((n, seg) => n + [...seg.text].length, 0)
  return [{ text: '── ', style: tone }, ...label, { text: ' ' + '─'.repeat(Math.max(0, outer - used)), style: tone }]
}

const fence = (label: Line = []): Line => [{ text: '```', style: 'fence' }, ...label]

const codeLines = (part: { lang: string; code: string }, outer: number, title?: Line): Line[] => [
  ...(title?.length ? [title] : []),
  fence(part.lang ? [{ text: part.lang, style: 'comment' }] : []),
  ...band(highlight(part.lang, part.code).flatMap(l => wrap(l, outer)), outer),
  fence(),
]

const linkBlocks = (text: string, outer: number, tone: Style = 'border') =>
  urls(text).map(url => ({
    code: [rule([{ text: 'link', style: 'comment' }], outer, tone), ...wrap([{ text: url, style: 'link' }], outer), rule([], outer, tone)],
  }))

function glyph(p: any): Seg {
  if (p.isRunning) return { text: '●', style: 'id' }
  if (p.isInterrupted) return { text: '▲', style: 'warn' }
  if (p.isErrored) return { text: '✗', style: 'bad' }
  return { text: '✓', style: 'ok' }
}

function fileRow(p: any): Line | undefined {
  const input = p.input ?? {}
  const head: Line = [glyph(p), { text: ' ' }, { text: p.tool, style: 'command' }, { text: ' ' }, { text: shortPath(input.file_path), style: 'path' }]
  if (p.tool === 'Read') {
    const range: Line =
      input.offset !== undefined && input.limit !== undefined
        ? [{ text: ' · lines ', style: 'info' }, { text: `${input.offset}–${input.offset + input.limit - 1}`, style: 'count' }]
        : []
    return [...head, ...range]
  }
  if (p.tool === 'Edit' || p.tool === 'Write') return [...head, { text: '  ' }, ...counts(...changeCounts(input, p.output))]
  return undefined
}

function fileResult(tool: string, output: any, inner: number): Line[] | undefined {
  if (tool === 'Read' && typeof output?.file?.numLines === 'number')
    return [[{ text: '  ' }, { text: String(output.file.numLines), style: 'count' }, { text: ' of ', style: 'info' }, { text: String(output.file.totalLines), style: 'count' }, { text: ' lines', style: 'info' }]]
  if (tool !== 'Edit' && tool !== 'Write') return undefined
  const lang = langOf(output?.filePath)
  if (Array.isArray(output?.structuredPatch) && output.structuredPatch.length) return diffLines(output.structuredPatch, lang, inner)
  if (output?.type === 'create' && typeof output.content === 'string') return headLines(output.content, lang, inner)
  return undefined
}

const outerOf = (e: any) => Math.max(30, Math.min(110, (e.viewport?.columns ?? 80) - 4))

function bashText(output: unknown): string {
  const text = typeof output === 'string' ? output : [(output as any)?.stdout, (output as any)?.stderr].filter(t => typeof t === 'string' && t.trim()).join('\n')
  return String(text ?? '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\s+$/, '')
}

function outcome(p: any): Seg {
  if (p.isRunning) return { text: '● running', style: 'id' }
  if (p.isInterrupted || p.output?.interrupted) return { text: '▲ interrupted', style: 'warn' }
  if (p.isErrored) return { text: '✗ failed', style: 'bad' }
  if (p.output?.backgroundTaskId) return { text: '◆ in background', style: 'info' }
  return { text: '✓ done', style: 'ok' }
}

function outputLines(text: string): Line[] {
  const lines = text.split('\n')
  const hidden = lines.length - OUTPUT_TAIL
  return [
    ...(hidden > 0 ? [[{ text: `${hidden} earlier lines · ctrl+o`, style: 'info' as Style }]] : []),
    ...lines.slice(-OUTPUT_TAIL).map((text): Line => [{ text }]),
  ]
}

function testCounts(text: string): { pass: number; fail: number } | null {
  const bunPass = text.match(/^\s*(\d+) pass\s*$/m)
  const bunFail = text.match(/^\s*(\d+) fail\s*$/m)
  if (bunPass && bunFail) return { pass: Number(bunPass[1]), fail: Number(bunFail[1]) }
  const rspec = text.match(/(\d+) examples?, (\d+) failures?/)
  if (rspec) return { pass: Number(rspec[1]) - Number(rspec[2]), fail: Number(rspec[2]) }
  const jest = text.match(/Tests:\s+(?:(\d+) failed, )?(\d+) passed/)
  if (jest) return { pass: Number(jest[2]), fail: Number(jest[1] ?? 0) }
  return null
}

function verdictLine(counts: { pass: number; fail: number }): Line {
  const label = `${counts.fail ? '✗' : '✓'} ${counts.pass} pass · ${counts.fail} fail`
  return [{ text: label, style: counts.fail ? 'bad' : 'ok' }, { text: '  ' }, ...testBar(counts.pass, counts.fail)]
}

function groupLine(calls: readonly { tool: string }[]): string {
  const count = (tools: string[]) => calls.filter(c => tools.includes(c.tool)).length
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
  const reads = count(['Read'])
  const searches = count(['Grep', 'Glob'])
  const others = calls.length - reads - searches
  return [
    reads ? `read ${plural(reads, 'file')}` : '',
    searches ? `searched ${plural(searches, 'pattern')}` : '',
    others ? `${plural(others, 'other call')}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

const drawAbovePrompt = async ($: any, e: any, next: any) => {
  const list = await read($, tasks)
  if (e.props.hasSurvey || !list.some(t => t.status !== 'completed')) return next(e)
  const { Box } = $.ui.resolve(e) as any
  return <Box key="band">{paint($, e, boardLines(list, e.props.maxRows))}</Box>
}

const isQuestion = (paragraph: string) => {
  const text = paragraph.trim()
  return text.endsWith('?') && !text.includes('\n') && text.length <= 200
}

// `copy` is what a press on the box's title puts on the clipboard, where the body's pieces do not say it.
type Bordered = { body: Line[]; border: Style; title: Line; pieces?: Piece[]; content?: unknown; shade?: string; copy?: string }

// A callout's tint, dark enough that its text is drawn bright on it in a light theme as in a dark one.
const SHADE: Partial<Record<Style, string>> = { bad: '#3a1f24', risk: '#3a2e1a' }
const ON_SHADE = { color: 'whiteBright' }

const bordered = (body: Line[], inner: number, border: Style = 'border', title: Line = []): Bordered => ({
  body: body.flatMap(line => wrap(line, inner)),
  border,
  title,
})

// A frame of prose keeps its pieces, so placeProse can hand its units to the prose component.
const prose = (pieces: Piece[], inner: number, border: Style = 'border', title: Line = []): Bordered => ({
  ...bordered(pieces.flatMap(p => p.lines), inner, border, title),
  pieces,
})

// The ask word inside a question, shaded as the reply key: the "Go" of "… Go?".
function keyed(line: Line, word: string): Line {
  const at = line.map(s => s.text).join('').lastIndexOf(word)
  return at < 0 ? line : restyle(line, at, at + word.length, 'reply')
}

const SPACER: Piece = { source: '', lines: [[]], units: [] }

const sourceOf = (pieces: Piece[]) => pieces.map(piece => piece.source).join('\n')

// Units are drawn this many cells narrower than their frame, so a mod wrapping them has room for a mark
// beside a unit (a count, a gutter) without cutting its text.
const UNIT_ROOM = 4

// A piece that is one unit: a title, an option's question, a line after the options.
const whole = (source: string, lines: Line[]): Piece => ({ source, lines, units: [{ source, lines }] })

// An unboxed fenced block keeps its markdown, so it is raised as one unit.
type Code = { code: Line[]; source?: string; content?: unknown }
const fenced = (part: { lang: string; code: string }) => '```' + part.lang + '\n' + part.code + '\n```'

// Each frame of a reply, and each fenced block, is raised as stainedglass's `prose` component: the body as
// drawn here, and the same body as units, each sentence, list item sentence, table row, option and fenced
// block drawn on lines of its own with an id unique in the reply, so another mod can wrap the units one by
// one. stainedglass's own hook on it answers with the body as before, so the tree is unchanged; where the
// raise fails the body is painted as before.
async function placeProse($: EngineInterface, e: any, blocks: (Bordered | Code)[], inner: number) {
  const fit = (lines: Line[]) => paint($, e, lines.flatMap(line => wrap(line, inner)))
  let n = 0
  for (const b of blocks) {
    if ('code' in b ? !b.source : !b.pieces) continue
    const id = String(n++)
    const props =
      'code' in b
        ? { id, source: b.source!, tone: 'code', drawn: paint($, e, b.code), units: [{ id: `${id}.0`, source: b.source!, drawn: paint($, e, b.code) }] }
        : {
            id,
            source: b.pieces!.map(piece => piece.source).join('\n'),
            tone: b.border,
            drawn: paint($, e, b.body),
            units: b.pieces!.flatMap((piece, p) =>
              piece.source
                ? piece.units.map((u, k) => ({ id: `${id}.${p}.${k}`, source: u.source, drawn: fit(u.lines) }))
                : [{ id: `${id}.${p}`, source: '', drawn: fit(piece.lines) }],
            ),
          }
    try {
      b.content = await $.ui.render({ plugin: 'stainedglass', component: 'prose', props } as never)
    } catch {}
  }
}

// A box of prose copies its markdown as written, unwrapped and without the border; a box that sets `copy`
// (the markdown its title was cut from, then the body) copies that. A box with neither has nothing to copy.
const copyText = (b: Bordered) => b.copy ?? (b.pieces && sourceOf(b.pieces))

async function copyBox($: EngineInterface, text: string, surface: any) {
  const done = await $.ui.copy({ text, surface })
  const rows = text.split('\n').length
  $.ui.toast(done.isCopied ? `Copied ${rows} line${rows === 1 ? '' : 's'}` : `Nothing copied (${done.reason})`)
}

const COPY_LABEL = titleLabel('copy', 'info')

// The title of a box that has something to copy is a button that copies it; an untitled one gets a dim
// `copy` where its title would be.
function drawBordered($: EngineInterface, e: any, b: Bordered, outer: number, props: Record<string, unknown> = {}) {
  const { Box, Button } = $.ui.resolve(e) as any
  const box = (boxProps: Record<string, unknown>) => (
    <Box {...boxProps} borderStyle="single" borderColor={TEXT_PROPS[b.border].color} width={outer} paddingX={1} {...(b.shade ? { backgroundColor: b.shade } : {})}>
      {(b.content as never) ?? paint($, e, b.body, 0, b.shade ? ON_SHADE : {})}
    </Box>
  )
  const text = copyText(b)
  const copies = !!text?.trim()
  if (!b.title.length && !copies) return box(props)
  const button = (label: Line) => (
    <Button key={`copy:${String(props.key ?? 'box')}`} plain onPress={(press: any) => copyBox($, text!, press.surface)}>
      {lineText($, e, label)}
    </Button>
  )
  const title = !copies ? paint($, e, [b.title]) : button(b.title.length ? b.title : COPY_LABEL)
  return (
    <Box {...props} flexDirection="column">
      {box({})}
      <Box position="absolute" top={0} left={1}>
        {title}
      </Box>
    </Box>
  )
}

const drawAssistantMessage = async ($: any, e: any, next: any) => {
  if (e.props.isSummary || !e.props.text.trim()) return next(e)
  const { Box, Text } = $.ui.resolve(e) as any
  const outer = outerOf(e)
  const inner = outer - 4
  const found = splitOptions(e.props.text)
  // Units are drawn, and frames raised, only while a mod has asked for them.
  const wantsUnits = (await read($, raisesProse)) === true
  const unitInner = wantsUnits ? inner - UNIT_ROOM : undefined
  const blocks: (Bordered | Code)[] = []
  let source: string = found ? found.before : e.props.text
  const paragraphs = source.trimEnd().split(/\n\s*\n/)
  const closing = !found && paragraphs.length > 1 && isQuestion(paragraphs[paragraphs.length - 1]!) ? paragraphs.pop()! : undefined
  if (closing) source = paragraphs.join('\n\n')
  for (const section of splitSections(source)) {
    if (section.title && !section.parts.length) {
      blocks.push(prose([whole(section.title, [inline(section.title)])], inner, 'frame'))
      continue
    }
    if (section.title) {
      const tone = TONE_STYLE[section.tone]
      const titleStyle: Style = section.tone === 'border' ? 'header' : tone
      let pending: Piece[] = []
      let pendingText = ''
      let titled = false
      const flushPending = () => {
        if (!pending.length) return
        const framed = prose(pending, inner, tone, titled ? [] : titleLabel(inline(section.title!), titleStyle))
        // The first box of a titled section copies the markdown its title was cut from, then its body. A
        // quote's `Important` is drawn, not written, so a quote has none.
        const copied = titled || section.head === undefined ? framed : { ...framed, copy: section.head + sourceOf(pending) }
        blocks.push(section.isQuote ? { ...copied, shade: SHADE[tone] } : copied)
        blocks.push(...linkBlocks(pendingText, outer, tone))
        titled = true
        pending = []
        pendingText = ''
      }
      for (const part of section.parts) {
        if ('lang' in part) {
          flushPending()
          const heading = titled ? undefined : inline(section.title!).map(seg => ({ ...seg, style: seg.style ?? titleStyle }))
          titled = true
          blocks.push({ code: codeLines(part, outer, heading), source: fenced(part) })
          continue
        }
        pending.push(...(pending.length ? [SPACER] : []), ...markdownPieces(part.text, inner, unitInner))
        pendingText += '\n' + part.text
      }
      flushPending()
      continue
    }
    for (const part of section.parts) {
      if ('lang' in part) {
        blocks.push({ code: codeLines(part, outer), source: fenced(part) })
        continue
      }
      for (const paragraph of part.text.split(/\n\s*\n/)) {
        if (!paragraph.trim()) continue
        const tone: Style = isQuestion(paragraph) ? 'decision' : 'frame'
        blocks.push(prose(markdownPieces(paragraph, inner, unitInner), inner, tone), ...linkBlocks(paragraph, outer, tone))
      }
    }
  }
  if (closing) blocks.push(prose(markdownPieces(closing.trim(), inner, unitInner), inner, 'decision'), ...linkBlocks(closing, outer, 'decision'))
  if (found?.approve) {
    const word = found.approve
    const fits = [...found.question].length <= outer - 6
    const asked = inline(found.question)
    const ask = found.question.trim().split(/(?<=[.!?])\s+/).pop()!.replace(/\?$/, '')
    const title = ask.toLowerCase() === word ? keyed(asked, ask) : asked
    const hang = (o: { key: string }) => o.key.length + 2
    const step = (o: (typeof found.options)[number], w: number) =>
      wrap([{ text: `${o.key}.`, style: 'bullet' as Style }, { text: ' ' }, ...inline(o.detail ? `${o.label} - ${o.detail}` : o.label)], w, hang(o))
    const said = (o: (typeof found.options)[number]) => `${o.key}. ${o.label}${o.detail ? ` - ${o.detail}` : ''}`
    const n = found.options.length
    const footer: Line = [{ text: 'reply ', style: 'info' }, { text: ` ${word} `, style: 'reply' }, { text: ` to run all ${n} step${n === 1 ? '' : 's'} · or say what to change`, style: 'info' }]
    const pieces: Piece[] = [
      ...(fits ? [] : [whole(found.question, [title.map(seg => ({ ...seg, style: seg.style ?? ('heading' as Style) }))])]),
      ...found.options.map(o => ({ source: said(o), lines: step(o, inner), units: wantsUnits ? [{ source: said(o), lines: step(o, inner - UNIT_ROOM) }] : [] })),
      SPACER,
      whole(word, [footer]),
    ]
    blocks.push(prose(pieces, inner, 'decision', fits ? titleLabel(title) : []))
    if (found.after.length) blocks.push(prose(found.after.map(line => whole(line, [inline(line)])), inner, 'frame'))
  } else if (found) {
    const fits = [...found.question].length <= outer - 6
    const heading = fits ? [] : [[{ text: found.question, style: 'heading' as Style }]]
    // Units draw each option on its own line, in the order options() lists them.
    const listed = [...found.options.filter(o => o.key !== 'q'), ...found.options.filter(o => o.key === 'q')]
    const said = (o: (typeof listed)[number]) => `${o.key}. ${o.label}${o.detail ? ` - ${o.detail}` : ''}`
    const choices: Piece[] = [
      ...(fits ? [] : [whole(found.question, heading)]),
      { source: found.options.map(said).join('\n'), lines: options(found.options, inner), units: wantsUnits ? listed.map(o => ({ source: said(o), lines: options([o], inner - UNIT_ROOM) })) : [] },
    ]
    blocks.push({ ...prose(choices, inner, 'decision', fits ? titleLabel(found.question) : []), copy: found.source })
    if (found.after.length) blocks.push(prose(found.after.map(line => whole(line, [inline(line)])), inner, 'frame'))
  }
  if (wantsUnits) await placeProse($, e, blocks, inner)
  const anchored = ((await read($, anchorOf)) ?? {})[replyKey(e.props.text)]
  return (
    <Box key="reply" flexDirection="row">
      <Box width={2} flexShrink={0}>
        <Text>{e.props.isFirstOfReply ? '●' : ' '}</Text>
      </Box>
      <Box flexDirection="column">
        {blocks.map((b, i) =>
          'code' in b ? (
            <Box key={`block-${i}`} marginTop={i ? 1 : 0}>
              {(b.content as never) ?? paint($, e, b.code)}
            </Box>
          ) : (
            drawBordered($, e, b, outer, { key: `block-${i}`, marginTop: i ? 1 : 0 })
          ),
        )}
        {anchored ? <Text dimColor>{`◆ ${anchored}`}</Text> : null}
      </Box>
    </Box>
  )
}

const drawToolGroup = async ($: any, e: any, next: any) => {
  if (e.props.isExpanded || !e.props.isCallsOnly) return next(e)
  const { Text } = $.ui.resolve(e) as any
  return <Text dimColor>{`${e.props.isActive ? '●' : '✓'} ${groupLine(e.props.calls)}`}</Text>
}

const HEREDOC = /<<-?\s*(['"]?)(\w+)\1/

function heredocLang(line: string): string {
  if (/\bpython3?\b/.test(line)) return 'python'
  if (/\b(node|tsx|deno|bun)\b/.test(line)) return 'ts'
  if (/\bruby\b/.test(line)) return 'ruby'
  const target = line.match(/>\s*(\S+)/)?.[1]
  return target ? langOf(target) : ''
}

export function commandLines(command: string): Line[] {
  const lines = command.split('\n')
  const out: Line[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    out.push(line ? highlight('bash', line)[0]! : [])
    const doc = line.match(HEREDOC)
    if (!doc) continue
    const end = lines.findIndex((l, j) => j > i && l.trim() === doc[2])
    const stop = end < 0 ? lines.length : end
    out.push(...highlight(heredocLang(line), lines.slice(i + 1, stop).join('\n')))
    if (end >= 0) out.push([{ text: lines[end]! }])
    i = stop
  }
  return out
}

const drawToolUse = async ($: any, e: any, next: any) => {
  if (e.props.isExpanded) return next(e)
  if (e.props.tool === 'Bash') {
    const { Box, Text } = $.ui.resolve(e) as any
    const input = (e.props.input ?? {}) as { command?: string; description?: string }
    const status = outcome(e.props)
    return (
      <Box flexDirection="column">
        <Text>
          <Text bold>Command:</Text>
          {input.description ? <Text dimColor>{`  ${input.description}`}</Text> : null}
        </Text>
        {commandLines(String(input.command ?? '')).map(line => (
          <Text wrap="wrap">
            {'  '}
            {merged(line).map(seg => (seg.style ? <Text {...TEXT_PROPS[seg.style]}>{seg.text}</Text> : seg.text))}
          </Text>
        ))}
        <Text {...TEXT_PROPS[status.style!]}>{status.text}</Text>
      </Box>
    )
  }
  const file = fileRow(e.props)
  if (file) return paint($, e, [file])
  if (e.props.isErrored) return next(e)
  if (e.props.tool === TOOL) {
    const input = (e.props.input ?? {}) as Input
    const outer = outerOf(e)
    const lines: Line[] = []
    if (input.title) lines.push([{ text: input.title, style: 'heading' }])
    for (const b of input.blocks ?? []) {
      if (lines.length) lines.push([])
      lines.push(...block(b, outer))
    }
    return paint($, e, lines, 2)
  }
  if (TASK_TOOLS.includes(e.props.tool)) {
    const row = compactTaskRow(e.props.tool, e.props.input ?? {}, e.props.output, await read($, tasks))
    if (row) return paint($, e, [row])
  }
  return next(e)
}

const drawToolResult = async ($: any, e: any, next: any) => {
  if (e.props.isExpanded) return next(e)
  const { Box } = $.ui.resolve(e)
  if (e.props.tool === 'Bash') {
    const text = bashText(e.props.output)
    if (!text) return <Box />
    const counts = testCounts(text)
    const outer = outerOf(e)
    const box = { ...bordered(outputLines(text), outer - 4, e.props.isErrored ? 'bad' : 'border', titleLabel('Output')), copy: text }
    return (
      <Box flexDirection="column" marginLeft={2}>
        {counts ? paint($, e, [verdictLine(counts)]) : null}
        {drawBordered($, e, box, outer)}
      </Box>
    )
  }
  if (QUIET_TOOLS.includes(e.props.tool)) return e.props.isErrored ? next(e) : <Box />
  if (e.props.isErrored && typeof e.props.output === 'string' && e.props.output.trim()) {
    const message = e.props.output.replace(/<\/?tool_use_error>/g, '').trim()
    const outer = outerOf(e)
    const box = { ...bordered(message.split('\n').map((text: string) => [{ text }]), outer - 4, 'bad', titleLabel('Error', 'bad')), copy: message }
    return drawBordered($, e, box, outer, { marginLeft: 2 })
  }
  const lines = fileResult(e.props.tool, e.props.output, outerOf(e) - 4)
  if (!lines) return next(e)
  if (e.props.tool === 'Read') return paint($, e, lines)
  return drawBordered($, e, bordered(lines, outerOf(e) - 4), outerOf(e), { marginLeft: 2 })
}

const HIGHLIGHT = {
  id: 'stainedglass:highlight',
  scope: 'session' as const,
  text: `Replies here are drawn by stainedglass, which draws ==text== with a yellow highlighter. When a reply asks the user to approve or do something, put it on that action, a few words such as "Should I ==push it== and open the PR?"; with no ask, on the one fact they must act on, such as ==3 tests fail==. At most once in a reply, never a whole sentence, and not when nothing needs the user's eye.`,
}
const COPY = {
  id: 'stainedglass:copy',
  scope: 'session' as const,
  text: 'Text the user will copy or send on (a draft message, an email, a PR or commit description) goes in a ```text fence, which stainedglass draws unframed so it copies cleanly; never in a > quote, which draws as a red Important callout. Keep > for warnings the user must not miss.',
}

export const register: Register = (on, options) => {
  anchorsOn = options.anchors === true
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    if (!e.surfaces.includes('terminal')) return composed
    const highlightOn = (await $.store.get('highlight').catch(() => undefined)) !== false
    return { ...composed, sections: [...composed.sections, ...(highlightOn ? [HIGHLIGHT] : []), COPY] }
  })

  on('session.start', async ($, e, next) => {
    await $.tool.register({ name: 'show', description: DESCRIPTION, inputSchema: SCHEMA, isDeferred: false })
    if (options.anchors === true) {
      const index = await startAnchors($, e.cwd).catch(() => '')
      await $.tool.register({ name: 'recall', description: index ? `${RECALL_DESCRIPTION}\n\n${index}` : RECALL_DESCRIPTION, inputSchema: RECALL_SCHEMA, isDeferred: false })
      await $.tool.register({ name: 'anchor', description: ANCHOR_DESCRIPTION, inputSchema: ANCHOR_SCHEMA, isDeferred: false })
    }
    await update($, raisesProse, () => false)
    const kept = ((await $.store.get('colours')) ?? {}) as Record<string, string>
    await update($, colours, () => kept)
    await update($, draft, () => kept)
    const highlight = (await $.store.get('highlight').catch(() => undefined)) !== false
    await update($, switches, () => ({ anchors: anchorsOn, highlight }))
    await $.command.register({ name: 'stainedglass-configure', description: "Choose stainedglass's colours and switch its features on or off", immediate: true }).catch(() => undefined)
    for (const name of PROGRESS_NAMES) {
      try {
        await $.command.register({ name, description: 'Where this work stands: what shipped, what is in review and what is still to do', immediate: true })
        progressName = name
        break
      } catch {}
    }
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const input = e as any
    const tool = e.tool as string
    if (tool === TOOL) return { result: 'Displayed to the user inline. Do not repeat its contents verbatim.' } as never
    if (tool === ANCHOR) return { result: await pinAnchor($, input) } as never
    if (tool === RECALL) {
      await ingest($, RECALL_BUDGET_MS)
      return { result: recall((await readKept($)).anchors, { id: input.id, query: input.query }) } as never
    }
    const ran = (await next(e)) as any
    if (!input.agentId && tool !== TOOL) {
      const tests = tool === 'Bash' ? testCounts(bashText(ran.result) ?? '') : null
      const output = tool === 'Bash' ? bashText(ran.result) : null
      await update($, arc, turns => recordTool(turns ?? [], { tool, input, output, isError: !!ran.isError, tests }))
    }
    if (!input.agentId && !ran.isError && [...TASK_TOOLS, 'TaskList'].includes(tool)) {
      await update($, tasks, list => applyTask(list ?? [], tool, input, ran.result))
    }
    return ran as never
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'stainedglass-configure' }, async $ => {
    await $.ui.open({ id: CONFIGURE, title: 'stainedglass colours', focus: true, closeOnEscape: true })
    return {}
  })

  on('command.run', async ($, e, next) => {
    if (!progressName || e.command !== progressName) return next(e)
    return { text: await runProgress($), isTextDisplayOnly: true as const }
  }).catch(($, e, next) => next(e))

  // /clear, /resume and /branch go on under another session id with this session's values gone and no
  // session.start, so the prose flag is written again there, for a mod that wraps the units to turn on.
  on('command.run', { command: ['clear', 'resume', 'branch'] }, async ($, e, next) => {
    const session = await $.session.id()
    const result = await next(e)
    if ((await $.session.id()) !== session) await update($, raisesProse, () => false)
    return result
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'CommandOutput' }, async ($, e, next) => {
    if (!progressName || e.props.command !== progressName) return next(e)
    const runs = (await read($, progress)) ?? {}
    const stamp = Object.keys(runs).find(text => e.props.text.includes(text.split('\n')[0]!))
    const shown = stamp ? runs[stamp] : undefined
    return shown ? drawProgress($, e, shown) : next(e)
  })

  on('turn.start', async ($, e, next) => {
    const now = await $.clock.now()
    if (!e.agentId) await update($, arc, turns => startTurn(turns ?? [], e.text, now))
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    const now = await $.clock.now()
    if (!e.agentId && typeof e.answer === 'string') {
      await update($, arc, turns => recordReply(turns ?? [], e.answer, now))
      await keepAnchor($, e.answer).catch(() => undefined)
    }
    return done
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => (await tint($), drawAbovePrompt($, e, next)))

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => (await tint($), drawAssistantMessage($, e, next)))

  // Runs after any other mod's hook on the prose component: draws the frame's body as it always has.
  on('ui.render', { plugin: 'stainedglass', component: 'prose' }, async ($, e) => e.props.drawn as never)

  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => (await tint($), drawToolGroup($, e, next)))

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => (await tint($), drawToolUse($, e, next)))

  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => (await tint($), drawToolResult($, e, next)))

  // Arrow keys in the configure pane: up and down move between rows, left and right change the row's value.
  on('ui.focus', { requestId: CONFIGURE }, async ($, e, next) => {
    focused = e.element
    return next(e)
  })

  // The key is taken at once and the work runs after: a key hook that holds past 50 ms lets the key go on.
  on('ui.key', { requestId: CONFIGURE }, async ($, e, next) => {
    const did = arrow(focused, e.key)
    if (!did) return next(e)
    const row = focused
    void (async () => {
      if ('focus' in did) return $.ui.focus({ requestId: CONFIGURE, key: did.focus })
      const role = ROLES.find(r => `colour:${r.style}` === row)
      if (role) return pickColour($, role.style, stepColour(role, ((await read($, draft)) ?? {})[role.style] ?? defaultOf(role), did.step))
      if (row === 'anchors' || row === 'highlight') return flip($, row, !((await read($, switches)) ?? { anchors: anchorsOn, highlight: true })[row])
    })().catch(() => undefined)
    return {}
  })

  // Replies on screen take the picks once, as the pane closes.
  on('ui.close', async ($, e, next) => {
    const closed = await next(e)
    if (e.id === CONFIGURE) await applyPicks($)
    return closed
  })

  on('ui.render', { component: 'Pane', requestId: CONFIGURE }, ($, e) => drawConfigure($, e))
}

// Colours picked in /stainedglass-configure. Every drawing reads `colours` first, so a write repaints the whole
// transcript, which in the terminal clears the screen: picks go to `draft`, which only the pane reads, and reach
// `colours` once, when the pane closes.
const colours = atom({ plugin: 'stainedglass', key: 'colours' } as const, {} as Record<string, string>)
const draft = atom({ plugin: 'stainedglass', key: 'draft' } as const, {} as Record<string, string>)
async function tint($: any) {
  applyColours((await read($, colours)) ?? {})
}

const CONFIGURE = 'configure'
let focused: string | undefined
let anchorsOn = false
const switches = atom({ plugin: 'stainedglass', key: 'switches' } as const, { anchors: false, highlight: true })

async function flip($: any, name: 'anchors' | 'highlight', on: boolean) {
  if (name === 'anchors') await $.config.set({ key: 'stainedglass.anchors', value: (anchorsOn = on) })
  else await $.store.set('highlight', on)
  await update($, switches, s => ({ ...(s ?? { anchors: anchorsOn, highlight: true }), [name]: on }))
}
async function applyPicks($: any) {
  const picked = (await read($, draft)) ?? {}
  await update($, colours, () => picked)
}
const ON_OFF = [{ value: 'on' }, { value: 'off' }]

async function pickColour($: any, style: string, value: string) {
  const role = ROLES.find(r => r.style === style)!
  const next = await update($, draft, c => {
    const { [style]: _, ...rest } = c ?? {}
    return value === defaultOf(role) ? rest : { ...rest, [style]: value }
  })
  await $.store.set('colours', next)
}

async function drawConfigure($: any, e: any) {
  const { Box, Text, Select, Button } = $.ui.resolve(e)
  const picked = (await read($, draft)) ?? {}
  applyColours(picked)
  const { anchors: anchorsOn, highlight: highlightOn } = (await read($, switches)) ?? { anchors: false, highlight: true }
  const sample = (r: Role) =>
    r.part === 'backgroundColor' ? <Text {...TEXT_PROPS[r.style]}> {r.label} </Text> : <Text {...TEXT_PROPS[r.style]}>{'━━ ' + r.label}</Text>
  return (
    <Box flexDirection="column" paddingX={1}>
      {GROUPS.map(g => (
        <Box key={g.title} flexDirection="column" marginBottom={1}>
          <Text {...TEXT_PROPS.heading}>{g.title}</Text>
          {g.roles.map(r => {
            const current = picked[r.style] ?? defaultOf(r)
            return (
              <Box key={r.style} flexDirection="row">
                <Box width={18}>{sample(r)}</Box>
                <Select
                  key={`colour:${r.style}`}
                  options={choicesFor(r, current).map(value => ({ value, label: value === defaultOf(r) ? `${value} (default)` : value }))}
                  value={current}
                  onSelect={(value: string) => void pickColour($, r.style, value)}
                />
              </Box>
            )
          })}
        </Box>
      ))}
      <Text {...TEXT_PROPS.heading}>Features</Text>
      <Box flexDirection="row">
        <Box width={18}><Text>anchors</Text></Box>
        <Select key="anchors" options={ON_OFF} value={anchorsOn ? 'on' : 'off'} onSelect={(value: string) => void flip($, 'anchors', value === 'on')} />
      </Box>
      <Box flexDirection="row" marginBottom={1}>
        <Box width={18}><Text>highlight guidance</Text></Box>
        <Select key="highlight" options={ON_OFF} value={highlightOn ? 'on' : 'off'} onSelect={(value: string) => void flip($, 'highlight', value === 'on')} />
      </Box>
      <Text {...TEXT_PROPS.info}>↑↓ move · ←→ change · enter lists the choices · esc closes</Text>
      <Box flexDirection="row" gap={2}>
        <Button key="reset" label="Reset colours" onPress={async () => { await update($, draft, () => ({})); await $.store.set('colours', {}) }} />
        <Button key="done" label="Done" onPress={async () => { await applyPicks($); await $.ui.close({ id: CONFIGURE }) }} />
      </Box>
    </Box>
  )
}
