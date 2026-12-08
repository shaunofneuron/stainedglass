import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { Progress, Task, TaskStatus } from '../types'
import { block, gaugeLine, parse, options, strip, testBar, TEXT_PROPS, titleLabel, wrap } from './draw'
import type { Block, Line, Seg, StepStatus, Style } from './draw'
import { splitOptions } from './gates'
import { changeCounts, counts, diffLines, headLines, langOf, shortPath } from './files'
import { highlight } from './highlight'
import { inline, markdownPieces, urls } from './markdown'
import type { Piece } from './markdown'
import { splitSections } from './sections'
import { gather } from './progress'
import { arcBlocks, lead, recordReply, recordTool, sessionRefs, startTurn } from './arc'
import type { Turn } from './arc'
import type { Io, Snapshot } from './progress'
import type { Tone } from './sections'

const TOOL = 'mcp__stainedglass__show'
const TASK_TOOLS = ['TodoWrite', 'TaskCreate', 'TaskUpdate']
const QUIET_TOOLS = [TOOL, ...TASK_TOOLS]
const OUTPUT_TAIL = 10
const TONE_STYLE: Record<Tone, Style> = { border: 'frame', ok: 'ok', warn: 'risk', bad: 'bad', ask: 'decision', plan: 'plan', find: 'find', change: 'change' }

const PROGRESS_PANE = 'progress'
const REFRESH_MS = 5 * 60_000
const progress = atom({ plugin: 'stainedglass', key: 'progress' } as const, null as Progress | null, { shape: 'progress-1' })
const arc = atom({ plugin: 'stainedglass', key: 'arc' } as const, [] as Turn[], { shape: 'arc-2' })
// Whether replies raise the prose component this session. stainedglass writes false at session start; a mod
// that wraps the units hooks state.set on this key and passes true, which also tells it replies are drawn
// here. Left false, a reply raises nothing and draws as it always has.
const raisesProse = atom({ plugin: 'stainedglass', key: 'prose' } as const, false)
const PROGRESS_NAMES = ['progress', 'stainedglass-progress']
let progressName: string | undefined
let refreshTimer: Timer | undefined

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

async function refreshProgress($: EngineInterface, isNewBaseline: boolean) {
  const started = await $.clock.now()
  const root = await $.session.cwd()
  const key = `progress:${root}`
  const shown = await read($, progress)
  if (!shown) {
    const last = (await $.store.get(`${key}:last`)) as Progress | undefined
    if (last) await update($, progress, () => last)
  }
  const prev = ((isNewBaseline ? await $.store.get(key) : shown?.baseline) ?? null) as Snapshot | null
  const out = await gather(root, hostIo($), new Date(started), prev, sessionRefs(await read($, arc)))
  const next: Progress = { title: out.title, blocks: out.blocks, ms: (await $.clock.now()) - started, baseline: prev, isRepo: out.isRepo, prs: out.prs }
  if (isNewBaseline) await $.store.set(key, out.snap)
  await $.store.set(`${key}:last`, next)
  await update($, progress, () => next)
  return out
}

const REPO_GLANCE = ['banner', 'Open pull requests']

function composeProgress(shown: Progress | null, turns: Turn[], now: number, cols: number): Block[] {
  const repo = shown?.isRepo ? (shown.blocks as Block[]) : []
  if (!turns.length || lead(turns) === 'project') return [...repo, ...arcBlocks(turns, now, 'compact', cols)]
  const glance = repo.filter(b => REPO_GLANCE.includes(b.type === 'banner' ? 'banner' : String((b as { title?: string }).title)))
  return [...arcBlocks(turns, now, 'full', cols), ...glance]
}

function drawProgress($: EngineInterface, e: any, shown: Progress | null, turns: Turn[], now: number) {
  const { Box, Text, Button, Link } = $.ui.resolve(e) as any
  const outer = Math.max(40, (e.props?.bodyColumns ?? 100) - 2)
  const blocks = composeProgress(shown, turns, now, outer)
  if (!blocks.length) return <Text dimColor>Loading progress…</Text>
  const segs = (line: Line) => merged(line).map(seg => (seg.style ? <Text {...TEXT_PROPS[seg.style]}>{seg.text}</Text> : seg.text))
  const parts = blocks.map((b, i) => {
    const gap = i ? <Text> </Text> : null
    if (b.type === 'kv' && b.title === 'Open pull requests' && shown?.prs?.length)
      return (
        <Box flexDirection="column">
          {gap}
          <Text {...TEXT_PROPS.heading}>Open pull requests</Text>
          {shown.prs.map(pr => (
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
        {paint($, e, block(b, outer))}
      </Box>
    )
  })
  return (
    <Box flexDirection="column">
      {parts}
      {shown ? paint($, e, [[], [{ text: `fetched in ${shown.ms}ms · refreshes every ${REFRESH_MS / 60_000}m`, style: 'info' }]]) : null}
      <Button hotkey="r" onPress={() => void refreshProgress($, false).catch(() => {})}>
        refresh
      </Button>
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
          rows: { type: 'array', description: 'kv: [key, value] pairs. table: arrays of cells; a cell is a string, {gauge, max, target?}, or {segments: [{value, kind: ok|active|warn|bad}], max?}.' },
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
- table {title?, header, rows, footer?}  cells are strings, {gauge, max, target?}, or {segments: [{value, kind}], max?}: one bar split ok green, active cyan, warn yellow, bad red, rest dim; footer is a totals row
- gauge {label?, value, max, target?, caption?}  12-cell bar. No target means progress: cyan while it fills, green when complete. A target means capacity: tick at target, green below, yellow from target, red at max
- timeline {title?, low, high, lowLabel?, highLabel?, density?, marks?: [{at, kind?, label?}], legend?}  low/high/at take numbers or ISO timestamps; timestamp ends label as HH:MM UTC
    kinds: highlight ★, point ▲, active ●, error ✗, marker ◆, reference ·
- phases {steps: [{name, status: complete|current|locked}]}  ✓●○ strip
- options {options: [{key, label, disabled?}]}  [k] label grid; q sorts last; disabled rows dim with reason

Any string may carry inline styles: {id:name} cyan, {range:a..b} bright blue, {measure:42} bold, {heading:x} bold, {ok:x} green, {warn:x} yellow, {bad:x} red, {info:x} dim.`

function merged(line: Line): Seg[] {
  const out: Seg[] = []
  for (const seg of line) {
    const last = out[out.length - 1]
    if (last && last.style === seg.style) out[out.length - 1] = { ...last, text: last.text + seg.text }
    else out.push(seg)
  }
  return out
}

function paint($: EngineInterface, e: any, lines: Line[], paddingLeft = 0) {
  const { Box, Text } = $.ui.resolve(e) as any
  return (
    <Box flexDirection="column" paddingLeft={paddingLeft}>
      {lines.map(line => {
        const segs = merged(line)
        if (segs.length <= 1)
          return (
            <Text wrap="truncate-end" {...(segs[0]?.style ? TEXT_PROPS[segs[0].style] : {})}>
              {segs[0]?.text || ' '}
            </Text>
          )
        return <Text wrap="truncate-end">{segs.map(seg => (seg.style ? <Text {...TEXT_PROPS[seg.style]}>{seg.text}</Text> : seg.text))}</Text>
      })}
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

type Bordered = { body: Line[]; border: Style; title: Line; pieces?: Piece[]; content?: unknown }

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

const SPACER: Piece = { source: '', lines: [[]], units: [] }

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

function drawBordered($: EngineInterface, e: any, b: Bordered, outer: number, props: Record<string, unknown> = {}) {
  const { Box } = $.ui.resolve(e) as any
  const box = (boxProps: Record<string, unknown>) => (
    <Box {...boxProps} borderStyle="single" borderColor={TEXT_PROPS[b.border].color} width={outer} paddingX={1}>
      {(b.content as never) ?? paint($, e, b.body)}
    </Box>
  )
  if (!b.title.length) return box(props)
  return (
    <Box {...props} flexDirection="column">
      {box({})}
      <Box position="absolute" top={0} left={1}>
        {paint($, e, [b.title])}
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
        blocks.push(prose(pending, inner, tone, titled ? [] : titleLabel(inline(section.title!), titleStyle)))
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
  if (found) {
    const fits = [...found.question].length <= outer - 6
    const heading = fits ? [] : [[{ text: found.question, style: 'heading' as Style }]]
    // Units draw each option on its own line, in the order options() lists them.
    const listed = [...found.options.filter(o => o.key !== 'q'), ...found.options.filter(o => o.key === 'q')]
    const said = (o: (typeof listed)[number]) => `${o.key}. ${o.label}${o.detail ? ` - ${o.detail}` : ''}`
    const choices: Piece[] = [
      ...(fits ? [] : [whole(found.question, heading)]),
      { source: found.options.map(said).join('\n'), lines: options(found.options, inner), units: wantsUnits ? listed.map(o => ({ source: said(o), lines: options([o], inner - UNIT_ROOM) })) : [] },
    ]
    blocks.push(prose(choices, inner, 'decision', fits ? titleLabel(found.question) : []))
    if (found.after.length) blocks.push(prose(found.after.map(line => whole(line, [inline(line)])), inner, 'frame'))
  }
  if (wantsUnits) await placeProse($, e, blocks, inner)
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
    const box = bordered(outputLines(text), outer - 4, e.props.isErrored ? 'bad' : 'border', titleLabel('Output'))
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
    return drawBordered($, e, bordered(message.split('\n').map((text: string) => [{ text }]), outer - 4, 'bad', titleLabel('Error', 'bad')), outer, { marginLeft: 2 })
  }
  const lines = fileResult(e.props.tool, e.props.output, outerOf(e) - 4)
  if (!lines) return next(e)
  if (e.props.tool === 'Read') return paint($, e, lines)
  return drawBordered($, e, bordered(lines, outerOf(e) - 4), outerOf(e), { marginLeft: 2 })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.tool.register({ name: 'show', description: DESCRIPTION, inputSchema: SCHEMA, isDeferred: false })
    await update($, raisesProse, () => false)
    for (const name of PROGRESS_NAMES) {
      try {
        await $.command.register({ name, description: "Show this session's progress, and the repo's, in a pane that refreshes itself", immediate: true })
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

  on('command.run', async ($, e, next) => {
    if (!progressName || e.command !== progressName) return next(e)
    void $.ui.open({ id: PROGRESS_PANE, title: 'Progress' })
    const out = await refreshProgress($, true)
    refreshTimer?.cancel?.()
    refreshTimer = $.clock.every(REFRESH_MS, () => void refreshProgress($, false).catch(() => {}))
    const banner = out.blocks[0] as { title?: string }
    return { text: `Progress: ${banner.title ?? out.title}` }
  }).catch(($, e, next) => next(e))

  // /clear, /resume and /branch go on under another session id with this session's values gone and no
  // session.start, so the prose flag is written again there, for a mod that wraps the units to turn on.
  on('command.run', { command: ['clear', 'resume', 'branch'] }, async ($, e, next) => {
    const session = await $.session.id()
    const result = await next(e)
    if ((await $.session.id()) !== session) await update($, raisesProse, () => false)
    return result
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PROGRESS_PANE }, async ($, e) => drawProgress($, e, await read($, progress), await read($, arc), await $.clock.now()))

  on('turn.start', async ($, e, next) => {
    const now = await $.clock.now()
    if (!e.agentId) await update($, arc, turns => startTurn(turns ?? [], e.text, now))
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    const now = await $.clock.now()
    if (!e.agentId && typeof e.answer === 'string') await update($, arc, turns => recordReply(turns ?? [], e.answer, now))
    return done
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, drawAbovePrompt)

  on('ui.render', { component: 'AssistantMessage' }, drawAssistantMessage)

  // Runs after any other mod's hook on the prose component: draws the frame's body as it always has.
  on('ui.render', { plugin: 'stainedglass', component: 'prose' }, async ($, e) => e.props.drawn as never)

  on('ui.render', { component: 'ToolGroup' }, drawToolGroup)

  on('ui.render', { component: 'ToolUse' }, drawToolUse)

  on('ui.render', { component: 'ToolResult' }, drawToolResult)
}
