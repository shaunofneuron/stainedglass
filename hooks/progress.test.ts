import { expect, test } from 'claude-code/testing'
import { gather } from './progress'
import type { Io, Snapshot } from './progress'

const ROADMAP = `# Roadmap: Widget rewrite

- [x] **Phase 1: Foundations** - base
- [ ] **Phase 2: Engine** - core
- [ ] **Phase 3: Polish** - later

## Phase 2
- [x] 02-01-PLAN.md — Parser
- [ ] 02-02-PLAN.md — Evaluator
`

const STATE = `# State

## Blockers/Concerns
- Waiting on API keys

## Pending Todos
- Write the changelog
`

const FILES: Record<string, string> = {
  '/r/.planning/ROADMAP.md': ROADMAP,
  '/r/.planning/STATE.md': STATE,
  '/r/.planning/phases/01-foundations/01-01-PLAN.md': '---\nwave: 1\n---\nbody',
  '/r/.planning/phases/01-foundations/01-01-SUMMARY.md': 'done',
  '/r/.planning/phases/02-engine/02-02-PLAN.md': '---\nwave: 2\nautonomous: false\n---\nbody',
  '/r/.planning/phases/02-engine/02-03-PLAN.md': '---\nwave: 2\n---\nbody',
}

const PRS = [
  { number: 7, title: 'Parser', url: 'https://x/pull/7', state: 'MERGED', mergedAt: '2026-12-03T12:00:00Z', isDraft: false, reviewDecision: 'APPROVED' },
  { number: 9, title: 'Evaluator', url: 'https://x/pull/9', state: 'OPEN', mergedAt: null, isDraft: false, reviewDecision: 'APPROVED' },
]

const io = (files = FILES): Io => ({
  read: async path => files[path] ?? null,
  list: async dir => {
    const names = new Map<string, boolean>()
    for (const p of Object.keys(files)) {
      if (!p.startsWith(dir + '/')) continue
      const [head, ...rest] = p.slice(dir.length + 1).split('/')
      names.set(head!, rest.length > 0)
    }
    return [...names].map(([name, isDir]) => ({ name, isDir }))
  },
  run: async argv => {
    const cmd = argv.join(' ')
    if (cmd.startsWith('git rev-parse')) return 'main\n'
    if (cmd.startsWith('git log --reverse')) return '2026-12-01T09:00:00Z\n2026-12-02T09:00:00Z\n'
    if (cmd.startsWith('git log -1')) return '2026-12-04T10:00:00Z\n'
    if (cmd.startsWith('git log')) return '2026-12-01T09:00:00Z\n2026-12-01T10:00:00Z\n2026-12-03T09:00:00Z\n'
    if (cmd.startsWith('git rev-list')) return '2\n'
    if (cmd.startsWith('git status')) return ' M a.ts\n'
    if (cmd.startsWith('gh pr view')) return JSON.stringify(PRS.find(p => cmd.startsWith(`gh pr view ${p.number} `)) ?? null)
    if (cmd.startsWith('gh pr list --head feat-eval')) return JSON.stringify([{ number: 12, title: 'Evaluator branch', state: 'OPEN', isDraft: true, reviewDecision: null, url: 'https://x/pull/12' }])
    if (cmd.startsWith('gh pr list')) return JSON.stringify([...PRS, { number: 99, title: 'Someone else', state: 'OPEN', isDraft: false, reviewDecision: null }])
    return null
  },
})

const NOW = new Date('2026-12-04T12:00:00Z')
const text = (blocks: unknown) => JSON.stringify(blocks)

test('the banner counts plans done across phases, from summaries and roadmap ticks', async () => {
  const out = await gather('/r/sub', io(), NOW, null, { prs: [7, 9], branches: [] })
  expect(out.title).toBe('Widget rewrite')
  const banner = out.blocks[0] as any
  expect(banner.type).toBe('banner')
  expect(banner.title).toBe('Widget rewrite · 2 / 4 plans')
  expect(banner.lines[0]).toContain('{measure:50%}')
  expect(banner.lines[1]).toContain('first run')
})

test('phases are complete, current or not started, and the next plans are the lowest open wave', async () => {
  const out = await gather('/r', io(), NOW, null, { prs: [7, 9], branches: [] })
  expect((out.blocks[1] as any).steps.map((s: any) => s.status)).toEqual(['complete', 'current', 'locked'])
  const phases = out.blocks.find((b: any) => b.title === 'Phases') as any
  expect(phases.rows[1].slice(2)).toEqual(['1/3', '{warn:in progress}', '02-02, 02-03'])
  expect(text(out.blocks)).toContain('{warn:needs you}')
})

test('the watch list carries todos, blockers, unpushed commits and approved PRs', async () => {
  const out = await gather('/r', io(), NOW, null, { prs: [7, 9], branches: [] })
  const watch = (out.blocks.find((b: any) => b.title === 'Watch list') as any).lines.join('\n')
  expect(watch).toContain('Write the changelog')
  expect(watch).toContain('{bad:blocker} Waiting on API keys')
  expect(watch).toContain('{warn:2 unpushed}')
  expect(watch).toContain('{ok:#9 approved}')
})

test('the timeline bins commits per day since .planning/ started and marks merged PRs', async () => {
  const out = await gather('/r', io(), NOW, null, { prs: [7, 9], branches: [] })
  const tl = out.blocks.find((b: any) => b.type === 'timeline') as any
  expect(tl.density).toEqual([2, 0, 1, 0])
  expect(tl.marks.map((m: any) => m.label)).toEqual(['#7 Parser'])
})

test('a second run says what changed since the snapshot', async () => {
  const prev: Snapshot = { at: '2026-12-04T09:00:00Z', done: ['01-01'], open: [7, 9], merged: [] }
  const out = await gather('/r', io(), NOW, prev, { prs: [7, 9], branches: [] })
  expect((out.blocks[0] as any).lines[1]).toContain('{ok:02-01 done}')
  expect((out.blocks[0] as any).lines[1]).toContain('{ok:#7 merged}')
  expect(out.snap.done).toEqual(['01-01', '02-01'])
})

test('outside a planning folder the pane summarises the repo without calling out what is missing', async () => {
  const out = await gather('/elsewhere', io({}), NOW, null, { prs: [9], branches: [] })
  expect((out.blocks[0] as any).title).toBe('elsewhere')
  expect(text(out.blocks)).not.toContain('.planning')
  expect(out.blocks.map((b: any) => b.type)).toEqual(['banner', 'kv'])
})

test('only pull requests this session touched are fetched and shown', async () => {
  const out = await gather('/r', io(), NOW, null, { prs: [7, 9], branches: ['feat-eval'] })
  expect(out.prs.map(p => p.number).sort((a, b) => a - b)).toEqual([9, 12])
  expect(text(out.blocks)).not.toContain('Someone else')
  expect(text(out.blocks)).toContain('Evaluator branch')
})

test('a session that touched no pull requests shows none', async () => {
  const out = await gather('/r', io(), NOW, null, { prs: [], branches: [] })
  expect(out.blocks.some((b: any) => b.title === 'Open pull requests')).toBe(false)
  expect(text(out.blocks)).not.toContain('#9')
})
