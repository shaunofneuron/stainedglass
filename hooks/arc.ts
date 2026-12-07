import type { Block } from './draw'
import { splitOptions } from './gates'
import { splitSections } from './sections'
import type { Tone } from './sections'
import type { Counts, Finding, Turn } from '../types'

export type { Turn }

export type ToolEvent = { tool: string; input: any; output?: string | null; isError?: boolean; tests?: { pass: number; fail: number } | null }
export type Refs = { prs: number[]; branches: string[] }

const PR_URL = /\/pull\/(\d+)/g
const PR_HASH = /(?:^|[\s(])#(\d{1,6})\b/g
const GH_PR = /\bgh\s+pr\s+(?:view|merge|checks|diff|edit|comment|review|close|reopen|ready)\s+(\d+)/g
const union = <T>(a: T[], b: T[]) => [...a, ...b.filter((x, i) => !a.includes(x) && b.indexOf(x) === i)]

function prsIn(text: string, withHash: boolean): number[] {
  const found = [...text.matchAll(PR_URL), ...text.matchAll(GH_PR), ...(withHash ? text.matchAll(PR_HASH) : [])].map(m => [m.index!, Number(m[1])] as const)
  return union([], found.sort((a, b) => a[0] - b[0]).map(([, n]) => n))
}

function pushedBranches(command: string): string[] {
  return [...command.matchAll(/\bgit\s+push\b([^\n;&|]*)/g)].flatMap(m => {
    const [, refspec] = m[1]!.trim().split(/\s+/).filter(t => t && !t.startsWith('-'))
    const branch = refspec?.includes(':') ? refspec.split(':')[1] : refspec
    return branch && branch !== 'HEAD' ? [branch.replace(/^refs\/heads\//, '')] : []
  })
}

export function sessionRefs(turns: Turn[]): Refs {
  return turns.reduce<Refs>((r, t) => ({ prs: union(r.prs, t.prs ?? []), branches: union(r.branches, t.branches ?? []) }), { prs: [], branches: [] })
}

const READ = ['Read', 'Grep', 'Glob', 'LS', 'NotebookRead']
const EDIT = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']
const AGENT = ['Agent', 'Task']
const WEB = ['WebSearch', 'WebFetch']
const FINDING_TONES: Tone[] = ['find', 'ok', 'warn', 'bad', 'change']
const MAX_TURNS = 200

const zero = (): Counts => ({ read: 0, cmd: 0, edit: 0, agent: 0, web: 0, failed: 0 })
const short = (s: string, n: number) => (s.length <= n ? s : s.slice(0, n - 1).trimEnd() + '…')
const withLast = (turns: Turn[], fn: (t: Turn) => Turn) => (turns.length ? [...turns.slice(0, -1), fn(turns[turns.length - 1]!)] : turns)

export function startTurn(turns: Turn[], prompt: string, at: number): Turn[] {
  const tag = prompt.match(/^\s*<([a-z][\w-]*)[^>]*>/)?.[1]
  const first =
    tag && tag !== 'pasted_content'
      ? `↳ ${tag.replace(/[-_]/g, ' ')}`
      : (prompt.replace(/<\/?pasted_content[^>]*>/g, '').split('\n').find(l => l.trim())?.trim() ?? '')
  return [...turns, { prompt: first, at, counts: zero(), files: [], agents: [], commits: 0, findings: [], prs: tag && tag !== 'pasted_content' ? [] : prsIn(prompt, true), branches: [] }].slice(-MAX_TURNS)
}

export function recordTool(turns: Turn[], e: ToolEvent): Turn[] {
  return withLast(turns, t => {
    const counts = { ...t.counts }
    const kind = READ.includes(e.tool) ? 'read' : EDIT.includes(e.tool) ? 'edit' : AGENT.includes(e.tool) ? 'agent' : WEB.includes(e.tool) ? 'web' : e.tool === 'Bash' ? 'cmd' : null
    if (kind) counts[kind]++
    if (e.isError) counts.failed++
    const path = EDIT.includes(e.tool) ? String(e.input?.file_path ?? e.input?.notebook_path ?? '') : ''
    const command = e.tool === 'Bash' ? String(e.input?.command ?? '') : ''
    return {
      ...t,
      counts,
      files: path && !t.files.includes(path) ? [...t.files, path] : t.files,
      agents: AGENT.includes(e.tool) && e.input?.description ? [...t.agents, String(e.input.description)] : t.agents,
      commits: t.commits + (/\bgit\s+commit\b/.test(command) && !e.isError ? 1 : 0),
      tests: e.tests ?? t.tests,
      prs: union(t.prs ?? [], prsIn(`${command}\n${e.tool === 'Bash' ? (e.output ?? '') : ''}`, false)),
      branches: union(t.branches ?? [], pushedBranches(command)),
    }
  })
}

export function recordReply(turns: Turn[], text: string, at: number): Turn[] {
  return withLast(turns, t => {
    const findings = splitSections(text)
      .filter(s => s.title && FINDING_TONES.includes(s.tone))
      .map(s => ({ title: s.title!, tone: s.tone }))
    const asked = splitOptions(text)?.question || text.trim().split('\n').reverse().find(l => l.trim().endsWith('?'))?.trim()
    return { ...t, ms: at - t.at, findings, decision: asked || undefined, prs: union(t.prs ?? [], prsIn(text, true)) }
  })
}

export function lead(turns: Turn[]): 'project' | 'arc' {
  return turns.some(t => t.counts.edit > 0 || t.commits > 0) ? 'project' : 'arc'
}

const sum = (turns: Turn[], k: keyof Counts) => turns.reduce((n, t) => n + t.counts[k], 0)
const took = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : ms < 3_600_000 ? `${Math.round(ms / 60_000)}m` : `${(ms / 3_600_000).toFixed(1)}h`)
const TONE_STYLE: Record<string, string> = { find: 'find', ok: 'ok', warn: 'risk', bad: 'bad', change: 'change' }

function tally(c: Counts): string {
  const parts = [c.read && `${c.read}r`, c.cmd && `${c.cmd}c`, c.edit && `{ok:${c.edit}e}`, c.agent && `${c.agent}a`, c.web && `${c.web}w`, c.failed && `{bad:✗${c.failed}}`].filter(Boolean)
  return parts.join(' ') || '{info:talk}'
}

function activity(c: Counts): string {
  const parts = [
    c.read && `${c.read} read`,
    c.cmd && `${c.cmd} cmd`,
    c.edit && `{ok:${c.edit} edit}`,
    c.agent && `${c.agent} agent`,
    c.web && `${c.web} web`,
    c.failed && `{bad:${c.failed} ✗}`,
  ].filter(Boolean)
  return parts.join(' · ') || '{info:talk}'
}

function stage(t: Turn): string {
  if (t.tests?.fail) return '{bad:tests failing}'
  if (t.decision) return '{warn:needs you}'
  if (t.tests) return '{ok:verified}'
  if (t.counts.edit) return '{ok:changed}'
  if (t.findings.length) return '{id:found}'
  return '{info:explored}'
}

function strip(turns: Turn[]) {
  const last = turns[turns.length - 1]
  const reached = (ok: boolean) => (ok ? 'complete' : 'locked')
  return {
    type: 'phases' as const,
    steps: [
      { name: 'Asked', status: reached(turns.length > 0) },
      { name: 'Found', status: reached(turns.some(t => t.findings.some(f => f.tone !== 'change'))) },
      { name: 'Changed', status: reached(turns.some(t => t.counts.edit > 0)) },
      { name: 'Verified', status: reached(turns.some(t => t.tests && !t.tests.fail)) },
      { name: 'Waiting on you', status: last?.decision ? 'current' : 'locked' },
    ] as { name: string; status: 'complete' | 'current' | 'locked' }[],
  }
}

function turnTable(turns: Turn[], count: number, cols: number): Block {
  const narrow = cols < 90
  const withTime = cols >= 70
  const asked = Math.max(12, Math.min(48, cols - (narrow ? 44 : 56)))
  const from = Math.max(0, turns.length - count)
  return {
    type: 'table',
    title: from ? `Last ${count} of ${turns.length} turns` : 'Turns',
    header: ['turn', 'stage', 'asked', 'activity', ...(withTime ? ['took'] : [])],
    rows: turns.slice(from).map((t, i) => [
      `{id:T${from + i + 1}}`,
      stage(t),
      short(t.prompt, asked),
      narrow ? tally(t.counts) : activity(t.counts),
      ...(withTime ? [t.ms === undefined ? '{info:running}' : took(t.ms)] : []),
    ]),
  }
}

export function arcBlocks(turns: Turn[], now: number, mode: 'full' | 'compact', cols = 110): Block[] {
  if (!turns.length) return []
  if (mode === 'compact') return [strip(turns), turnTable(turns, 5, cols)]
  const last = turns[turns.length - 1]!
  const total = (k: keyof Counts) => sum(turns, k)
  const blocks: Block[] = [
    {
      type: 'banner',
      title: `Session · ${turns.length} turns · ${took(now - turns[0]!.at)}`,
      lines: [
        `{measure:${total('read')}} reads · {measure:${total('cmd')}} commands · {measure:${total('edit')}} edits · {measure:${total('agent')}} agents · {measure:${total('web')}} web` +
          (total('failed') ? ` · {bad:${total('failed')} failed}` : ''),
        `{info:started on} ${short(turns[0]!.prompt, 80)}`,
      ],
    },
    strip(turns),
    turnTable(turns, 12, cols),
  ]
  const findings = turns.flatMap((t, i) => t.findings.map(f => `{id:T${i + 1}} {${TONE_STYLE[f.tone] ?? 'id'}:●} ${short(f.title, 80)}`))
  if (findings.length) blocks.push({ type: 'box', title: 'Findings', lines: findings.slice(-12) })
  const agents = turns.flatMap((t, i) => t.agents.map(a => `{id:T${i + 1}} ${short(a, 80)}`))
  if (agents.length) blocks.push({ type: 'box', title: `Agents (${agents.length})`, lines: agents.slice(-10) })
  if (last.decision) blocks.push({ type: 'box', title: 'Waiting on you', lines: [`{warn:▶} ${short(last.decision, 100)}`] })
  return blocks
}
