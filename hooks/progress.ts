import type { Block } from './draw'

export type Io = {
  read: (path: string) => Promise<string | null>
  list: (dir: string) => Promise<{ name: string; isDir: boolean }[]>
  run: (argv: string[], cwd: string) => Promise<string | null>
}
export type Snapshot = { at: string; done: string[]; open: number[]; merged: number[] }
export type Pr = { number: number; title: string; url?: string; state: string; mergedAt?: string | null; isDraft?: boolean; reviewDecision?: string | null }
export type PrLink = { number: number; title: string; url: string; status: string }
type Plan = { id: string; desc: string; done: boolean; wave: number; needsYou: boolean }
type Phase = { number: string; name: string; plans: Plan[] }
type Project = { title: string; phases: Phase[]; blockers: string[]; todos: string[] }
type Git = { unpushed: number | null; dirty: number | null; lastCommit: string | null }

const TITLE = /^#\s+(?:Roadmap:\s*)?(.+?)\s*$/m
const PHASE = /^- \[[ x]\] \*\*Phase ([\d.]+):\s*(.+?)\*\*/gm
const PLAN = /^- \[([ x])\] ([\d.]+-\d+)-PLAN\.md\s*[—–-]+\s*(.+?)\s*$/gm
const FRONT = /^(wave|autonomous):\s*(\S+)/gm
const DESC_MAX = 72
const DAY = 86_400_000

const short = (s: string, n = DESC_MAX) => (s.length <= n ? s : s.slice(0, n - 1).trimEnd() + '…')
const norm = (n: string) => {
  const [head = '0', ...tail] = n.split('.')
  return String(parseInt(head, 10)) + (tail.length ? '.' + tail.join('.') : '')
}
const join = (...parts: string[]) => parts.join('/').replace(/\/+/g, '/')
const parent = (p: string) => p.replace(/\/[^/]+\/?$/, '') || '/'
const base = (p: string) => p.replace(/\/+$/, '').split('/').pop() || p
const done = (ph: Phase) => ph.plans.filter(p => p.done).length
const status = (ph: Phase) => (!ph.plans.length ? 'locked' : done(ph) === ph.plans.length ? 'complete' : 'current')

function nextPlans(ph: Phase): Plan[] {
  const pending = ph.plans.filter(p => !p.done)
  if (!pending.length) return []
  const low = Math.min(...pending.map(p => p.wave))
  return pending.filter(p => p.wave === low)
}

function bullets(text: string, heading: string): string[] {
  const lines = text.split('\n')
  const at = lines.findIndex(l => new RegExp(`^#+\\s*${heading.replace(/[/\\^$*+?.()|[\]{}]/g, '\\$&')}\\s*$`).test(l))
  if (at < 0) return []
  const out: string[] = []
  for (const l of lines.slice(at + 1)) {
    if (l.startsWith('#')) break
    if (l.startsWith('- ')) out.push(l.slice(2).trim())
  }
  return out
}

async function findPlanning(io: Io, start: string): Promise<string | null> {
  for (let d = start; ; d = parent(d)) {
    if ((await io.read(join(d, '.planning/ROADMAP.md'))) !== null) return join(d, '.planning')
    if (d === '/' || d === parent(d)) return null
  }
}

async function load(io: Io, planning: string): Promise<Project> {
  const text = (await io.read(join(planning, 'ROADMAP.md'))) ?? ''
  const roadmap = new Map([...text.matchAll(PLAN)].map(m => [m[2]!, { done: m[1] === 'x', desc: m[3]! }]))
  const dirs = new Map<string, string>()
  for (const e of await io.list(join(planning, 'phases')).catch(() => [])) {
    const head = e.name.split('-')[0]!
    if (e.isDir && /^[\d.]+$/.test(head)) dirs.set(norm(head), join(planning, 'phases', e.name))
  }
  const phases = await Promise.all(
    [...text.matchAll(PHASE)].map(async (m): Promise<Phase> => {
      const num = norm(m[1]!)
      const dir = dirs.get(num)
      const files = dir ? (await io.list(dir)).map(e => e.name) : []
      const ids = new Set(files.filter(f => f.endsWith('-PLAN.md')).map(f => f.slice(0, -'-PLAN.md'.length)))
      for (const id of roadmap.keys()) if (norm(id.slice(0, id.lastIndexOf('-'))) === num) ids.add(id)
      const plans = await Promise.all(
        [...ids].sort().map(async (id): Promise<Plan> => {
          const rp = roadmap.get(id)
          const plan: Plan = { id, desc: rp?.desc ?? '', done: !!rp?.done, wave: 1, needsYou: false }
          if (dir && files.includes(`${id}-PLAN.md`)) {
            const front = ((await io.read(join(dir, `${id}-PLAN.md`))) ?? '').split('\n---')[0]!
            const meta = Object.fromEntries([...front.matchAll(FRONT)].map(f => [f[1]!, f[2]!]))
            plan.wave = parseInt(meta.wave ?? '1', 10) || 1
            plan.needsYou = (meta.autonomous ?? 'true').toLowerCase() === 'false'
          }
          plan.done ||= files.includes(`${id}-SUMMARY.md`)
          return plan
        }),
      )
      return { number: num, name: m[2]!.trim(), plans }
    }),
  )
  const state = (await io.read(join(planning, 'STATE.md'))) ?? ''
  return { title: text.match(TITLE)?.[1] ?? base(parent(planning)), phases, blockers: bullets(state, 'Blockers/Concerns'), todos: bullets(state, 'Pending Todos') }
}

export function snapshot(project: Project | null, prs: Pr[], at: string): Snapshot {
  return {
    at,
    done: project ? project.phases.flatMap(ph => ph.plans.filter(p => p.done).map(p => p.id)).sort() : [],
    open: prs.filter(p => p.state === 'OPEN').map(p => p.number).sort((a, b) => a - b),
    merged: prs.filter(p => p.state === 'MERGED').map(p => p.number).sort((a, b) => a - b),
  }
}

export function delta(prev: Snapshot, cur: Snapshot): string[] {
  return [
    ...cur.done.filter(i => !prev.done.includes(i)).map(i => `{ok:${i} done}`),
    ...cur.merged.filter(n => !prev.merged.includes(n)).map(n => `{ok:#${n} merged}`),
    ...cur.open.filter(n => !prev.open.includes(n) && !prev.merged.includes(n)).map(n => `{info:#${n} opened}`),
  ]
}

const ago = (then: string, now: Date) => {
  const mins = (now.getTime() - Date.parse(then)) / 60_000
  if (mins < 90) return `${Math.round(mins)}m ago`
  if (mins < 60 * 36) return `${Math.round(mins / 60)}h ago`
  return `${Math.round(mins / 1440)}d ago`
}
const hhmm = (d: Date) => d.toISOString().slice(11, 16) + 'Z'

function prStatus(pr: Pr): string {
  if (pr.state === 'MERGED') return '{ok:merged}'
  if (pr.state === 'CLOSED') return '{bad:closed}'
  if (pr.isDraft) return '{info:draft}'
  if (pr.reviewDecision === 'APPROVED') return '{ok:approved}'
  if (pr.reviewDecision === 'CHANGES_REQUESTED') return '{bad:changes requested}'
  return '{warn:needs review}'
}

const PHASE_STATUS: Record<string, string> = { complete: '{ok:complete}', current: '{warn:in progress}', locked: '{info:not started}' }

function prBlock(prs: Pr[]): Block | null {
  const open = prs.filter(p => p.state === 'OPEN')
  if (!open.length) return null
  return { type: 'kv', title: 'Open pull requests', rows: open.map(p => [`{id:#${p.number}}`, `${prStatus(p)} · ${short(p.title, 60)}`]) }
}

function render(project: Project | null, o: { prs: Pr[]; commits: string[]; start: string | null; branch: string; now: Date; name: string; git: Git; prev: Snapshot | null }): Block[] {
  const { prs, commits, start, branch, now, git, prev } = o
  const stamp = `{info:branch ${branch} · as of ${hhmm(now)}}`
  if (!project) {
    const pr = prBlock(prs)
    const open = prs.filter(p => p.state === 'OPEN').length
    const lead = `PRs open {measure:${open}}` + (git.unpushed ? ` · {warn:${git.unpushed}} unpushed` : '') + (git.dirty ? ` · {warn:${git.dirty}} uncommitted` : '')
    return [{ type: 'banner', title: o.name, lines: [lead, stamp] }, ...(pr ? [pr] : [])]
  }
  const doneN = project.phases.reduce((n, ph) => n + done(ph), 0)
  const total = project.phases.reduce((n, ph) => n + ph.plans.length, 0)
  const pct = total ? Math.round((100 * doneN) / total) : 0
  const complete = project.phases.filter(ph => status(ph) === 'complete').length
  const active = project.phases.filter(ph => status(ph) === 'current')
  const open = prs.filter(p => p.state === 'OPEN')
  const change = !prev
    ? '{info:first run · nothing to compare yet}'
    : (d => `Δ since last run (${hhmm(new Date(prev.at))}): ` + (d.length ? d.join(' · ') : '{info:no changes}'))(delta(prev, snapshot(project, prs, now.toISOString())))
  const blocks: Block[] = [
    {
      type: 'banner',
      title: `${project.title} · ${doneN} / ${total} plans`,
      lines: [
        `{measure:${pct}%} of written plans done · phases {ok:${complete}} complete · {warn:${active.length}} in progress · ${project.phases.length - complete - active.length} not started · PRs open {measure:${open.length}}`,
        change,
        stamp,
      ],
    },
    { type: 'phases', steps: project.phases.map(ph => ({ name: `${ph.number} ${ph.name}`, status: status(ph) as any })) },
    { type: 'gauge', label: 'Plans', value: doneN, max: Math.max(total, 1), caption: `${pct}% · ${total - doneN} to go` },
    {
      type: 'table',
      title: 'Phases',
      header: ['phase', 'plans', 'n', 'status', 'next'],
      rows: project.phases.map(ph => {
        const nxt = nextPlans(ph)
        return [
          `{id:${ph.number}} ${ph.name}`,
          ph.plans.length ? { gauge: done(ph), max: ph.plans.length } : '{info:not planned}',
          ph.plans.length ? `${done(ph)}/${ph.plans.length}` : '—',
          PHASE_STATUS[status(ph)]!,
          nxt.length ? nxt.map(p => p.id).join(', ') : '—',
        ]
      }),
    },
  ]
  const watch: string[] = []
  for (const ph of active) {
    const nxt = nextPlans(ph)
    blocks.push({
      type: 'table',
      title: `Phase ${ph.number} · ${ph.name} · ${done(ph)}/${ph.plans.length}`,
      header: ['plan', 'wave', 'status', 'what'],
      rows: ph.plans.map(p => [`{id:${p.id}}`, String(p.wave), p.done ? '{ok:done}' : nxt.includes(p) ? (p.needsYou ? '{warn:needs you}' : '{warn:ready}') : '{info:waiting}', short(p.desc)]),
    })
    watch.push(...nxt.map(p => `▶ {id:${p.id}} ${short(p.desc, 70)} · ` + (p.needsYou ? '{warn:needs you}' : '{ok:ready}')))
  }
  blocks.push({
    type: 'kv',
    title: 'Where things stand',
    rows: [
      ['branch', `{id:${branch}}`],
      ['unpushed', git.unpushed === null ? '{info:no upstream}' : git.unpushed ? `{warn:${git.unpushed}} commits` : '{ok:0}'],
      ['uncommitted', git.dirty === null ? '{info:?}' : git.dirty ? `{warn:${git.dirty}} files` : '{ok:clean}'],
      ['last commit', git.lastCommit ? ago(git.lastCommit, now) : '{info:?}'],
      ['open PRs', open.map(p => `${prStatus(p)} #${p.number}`).join(', ') || '{ok:none}'],
      ['next up', active.flatMap(ph => nextPlans(ph).map(p => `{id:${p.id}}`)).join(', ') || '—'],
    ],
  })
  watch.push(...project.todos.map(x => `▲ {warn:todo} ${short(x, 90)}`))
  watch.push(...project.blockers.map(x => `▲ {bad:blocker} ${short(x, 90)}`))
  if (git.unpushed) watch.push(`▲ {warn:${git.unpushed} unpushed} commits on {id:${branch}}`)
  watch.push(...open.filter(p => p.reviewDecision === 'APPROVED').map(p => `▲ {ok:#${p.number} approved}, waiting to merge`))
  if (watch.length) blocks.push({ type: 'box', title: 'Watch list', lines: watch })
  if (start) {
    const s = Date.parse(start)
    const span = (now.getTime() - s) / DAY
    const bins = new Array(Math.max(Math.ceil(span), 1)).fill(0) as number[]
    for (const c of commits) {
      const i = Math.floor((Date.parse(c) - s) / DAY)
      if (i >= 0 && i < bins.length) bins[i]!++
    }
    const marks = prs
      .filter(p => p.mergedAt && Date.parse(p.mergedAt) >= s)
      .sort((a, b) => Date.parse(a.mergedAt!) - Date.parse(b.mergedAt!))
      .map(p => ({ at: Math.round(((Date.parse(p.mergedAt!) - s) / DAY) * 100) / 100, kind: 'highlight' as const, label: `#${p.number} ${short(p.title, 28)}` }))
    blocks.push({
      type: 'timeline',
      title: `Commits per day (${bins.reduce((a, b) => a + b, 0)}) and merged PRs (${marks.length})`,
      low: 0,
      high: Math.round(Math.max(span, 1) * 100) / 100,
      lowLabel: new Date(s).toISOString().slice(0, 10),
      highLabel: now.toISOString().slice(0, 10),
      density: bins,
      marks,
      legend: true,
    })
  }
  const pr = prBlock(prs)
  if (pr) blocks.push(pr)
  return blocks
}

const lines = (out: string | null) => (out === null ? null : out.split('\n').filter(l => l.trim()).length)

export type Related = { prs: number[]; branches: string[] }
const PR_FIELDS = 'number,title,url,state,mergedAt,isDraft,reviewDecision'

const json = <T>(raw: string | null, fallback: T): T => {
  try {
    return raw ? (JSON.parse(raw) ?? fallback) : fallback
  } catch {
    return fallback
  }
}

export async function gather(root: string, io: Io, now: Date, prev: Snapshot | null, related: Related): Promise<{ title: string; blocks: Block[]; snap: Snapshot; repo: string; isRepo: boolean; prs: PrLink[] }> {
  const planning = await findPlanning(io, root)
  const repo = planning ? parent(planning) : root
  const [branch, first, ahead, dirty, last, project] = await Promise.all([
    io.run(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], repo),
    planning ? io.run(['git', 'log', '--reverse', '--format=%cI', '--', '.'], planning) : Promise.resolve(null),
    io.run(['git', 'rev-list', '--count', '@{u}..HEAD'], repo),
    io.run(['git', 'status', '--porcelain', '--', '.'], repo),
    io.run(['git', 'log', '-1', '--format=%cI'], repo),
    planning ? load(io, planning) : Promise.resolve(null),
  ])
  const start = (first ?? '').split(/\s+/).filter(Boolean)[0] ?? null
  const commits = start ? ((await io.run(['git', 'log', '--format=%cI', '--', '.'], repo)) ?? '').split(/\s+/).filter(Boolean) : []
  const current = branch?.trim()
  const branches = [...new Set([...related.branches, ...(current && !/^(main|master|HEAD|\?)$/.test(current) ? [current] : [])])]
  const found = await Promise.all([
    ...related.prs.map(async n => [json<Pr | null>(await io.run(['gh', 'pr', 'view', String(n), '--json', PR_FIELDS], repo), null)].filter((p): p is Pr => !!p)),
    ...branches.map(async b => json<Pr[]>(await io.run(['gh', 'pr', 'list', '--head', b, '--state', 'all', '--json', PR_FIELDS], repo), [])),
  ])
  const prs = [...new Map(found.flat().map(p => [p.number, p])).values()]
  const git: Git = { unpushed: ahead && /^\d+$/.test(ahead.trim()) ? parseInt(ahead, 10) : null, dirty: lines(dirty), lastCommit: last?.trim() || null }
  const name = base(root)
  const blocks = render(project, { prs, commits, start, branch: branch?.trim() || '?', now, name, git, prev })
  const links = prs.filter(p => p.state === 'OPEN' && p.url).map(p => ({ number: p.number, title: short(p.title, 60), url: p.url!, status: prStatus(p) }))
  return { title: project?.title ?? name, blocks, snap: snapshot(project, prs, now.toISOString()), repo, isRepo: branch !== null, prs: links }
}
