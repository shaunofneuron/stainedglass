import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'stainedglass',
  component: 'Pane',
  requestId: 'progress',
  props: { title: 'Progress', isFocused: false, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const ROADMAP = '# Roadmap: Widget\n\n- [ ] **Phase 1: Core** - x\n\n- [x] 01-01-PLAN.md — Parser\n- [ ] 01-02-PLAN.md — Evaluator\n'

const host = (on: any, seen: { commands: string[]; tools: string[]; refuse?: string } = { commands: [], tools: [] }) => {
  let now = Date.parse('2026-12-04T12:00:00Z')
  const store = new Map<string, unknown>()
  on('clock.now', () => ({ value: (now += 250) }))
  on('clock.every', () => ({ value: null }))
  on('tool.register', (_: any, e: any) => (seen.tools.push(e.name), { value: {} }))
  on('session.cwd', () => ({ value: '/r' }))
  on('store.get', (_: any, e: any) => ({ value: store.get(e.key) }))
  on('store.set', (_: any, e: any) => (store.set(e.key, e.value), { value: undefined }))
  on('fs.read', (_: any, e: any) => (e.path === '/r/.planning/ROADMAP.md' ? { value: ROADMAP } : { deny: 'ENOENT' }))
  on('fs.list', () => ({ value: [] }))
  on('process.run', (_: any, e: any) => ({ value: { exitCode: e.argv[0] === 'git' && e.argv[1] === 'rev-parse' ? 0 : 1, stdout: 'main\n', stderr: '' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', (_: any, e: any) => {
    if (e.name === seen.refuse) throw new Error(`"/${e.name}" refused: it is the user's /${e.name}`)
    seen.commands.push(e.name)
    return { value: {} }
  })
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  return store
}

test('/progress fills the pane from the repo with no model in the loop, and says how long it took', async ($, on) => {
  host(on)
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  const ran = (await $.command.run({ command: 'progress', args: '' } as never)) as any
  expect(ran.text).toContain('Widget · 1 / 2 plans')
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const drawn = (await ui.findAll({ type: 'Text' })).map((t: any) => t.text).join('\n')
    expect(drawn).toContain('Widget · 1 / 2 plans')
    expect(drawn).toMatch(/fetched in \d+ms · refreshes every 5m/)
    expect(await ui.find({ type: 'Button', text: /refresh/ })).toBeTruthy()
    await ui.unmount()
  }
})

test('a second /progress compares with the first run', async ($, on) => {
  host(on)
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'progress', args: '' } as never)
  await $.command.run({ command: 'progress', args: '' } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const drawn = (await ui.findAll({ type: 'Text' })).map((t: any) => t.text).join('\n')
  expect(drawn).toContain('Δ since last run')
  await ui.unmount()
})

test('before any run the pane says it is loading', async ($, on) => {
  on('clock.now', () => ({ value: 0 }))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text' }))?.text).toMatch(/Loading progress/)
  await ui.unmount()
})

const T0 = Date.parse('2026-12-07T09:00:00Z')
const turn = (extra: Record<string, unknown>) => ({ prompt: 'why did it 504?', at: T0, ms: 60_000, counts: { read: 3, cmd: 1, edit: 0, agent: 1, web: 0, failed: 0 }, files: [], agents: ['Survey logs'], commits: 0, findings: [{ title: 'Root cause', tone: 'find' }], prs: [], branches: [], ...extra })
const REPO = { title: 'infra', blocks: [{ type: 'banner', title: 'infra', lines: ['PRs open {measure:2}'] }, { type: 'kv', title: 'Open pull requests', rows: [['{id:#1}', 'x']] }, { type: 'kv', title: 'Where things stand', rows: [['branch', 'main']] }], ms: 900, baseline: null, isRepo: true }

const seeded = (on: any, turns: unknown[]) => {
  on('clock.now', () => ({ value: T0 + 10 * 60_000 }))
  on('state.get', (_: any, e: any) => ({
    value: { value: e.key === 'arc' ? { shape: 'arc-2', value: turns } : { shape: 'progress-1', value: REPO }, version: 1 },
  }))
}
const drawnText = async (ui: any) => (await ui.findAll({ type: 'Text' })).map((t: any) => t.text).join('\n')

test('an investigating session leads with its arc, and the repo shrinks to its banner and PRs', async ($, on) => {
  seeded(on, [turn({})])
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const drawn = await drawnText(ui)
  expect(drawn.indexOf('Session · 1 turns')).toBeGreaterThan(-1)
  expect(drawn.indexOf('Session · 1 turns')).toBeLessThan(drawn.indexOf('infra'))
  expect(drawn).toContain('Root cause')
  expect(drawn).not.toContain('Where things stand')
  await ui.unmount()
})

test('a session that changed code leads with the project, and the arc follows compact', async ($, on) => {
  seeded(on, [turn({ counts: { read: 1, cmd: 0, edit: 2, agent: 0, web: 0, failed: 0 }, files: ['/r/a.ts'] })])
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const drawn = await drawnText(ui)
  expect(drawn).toContain('Where things stand')
  expect(drawn.indexOf('infra')).toBeLessThan(drawn.indexOf('Turns'))
  expect(drawn).not.toContain('Session · ')
  await ui.unmount()
})

test('turns, tool calls and replies are recorded live into the arc the pane draws', async ($, on) => {
  let now = T0
  on('clock.now', () => ({ value: (now += 30_000) }))
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  on('tool.call', () => ({ result: { stdout: '', stderr: '' } }))
  await ($ as any).turn.start({ text: 'why did staging 504?', turnId: 'u1' })
  await $.tool.call({ tool: 'Grep', pattern: 'x' } as never)
  await $.tool.call({ tool: 'Agent', description: 'Survey proxy logs', prompt: 'p' } as never)
  await ($ as any).turn.complete({ turnId: 'u1', reason: 'answer', durationMs: 1000, isAborted: false, answer: '**Root cause**\nThe pods never restarted.\n\nShould I run the pod-age check?' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const drawn = await drawnText(ui)
  expect(drawn).toContain('Session · 1 turns')
  expect(drawn).toContain('why did staging 504?')
  expect(drawn).toContain('Survey proxy logs')
  expect(drawn).toContain('Root cause')
  expect(drawn).toContain('Should I run the pod-age check?')
  await ui.unmount()
})

test('open pull requests in the pane are links to the PR', async ($, on) => {
  const repo = { ...REPO, prs: [{ number: 317, title: 'Retire old cache passwords', url: 'https://github.com/o/r/pull/317', status: '{warn:needs review}' }] }
  on('clock.now', () => ({ value: T0 }))
  on('state.get', (_: any, e: any) => ({ value: { value: e.key === 'arc' ? { shape: 'arc-2', value: [] } : { shape: 'progress-1', value: repo }, version: 1 } }))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const link = await ui.find({ type: 'Link' })
  expect(link?.props?.href).toBe('https://github.com/o/r/pull/317')
  expect(await drawnText(ui)).toContain('Retire old cache passwords')
  await ui.unmount()
})

test('when the user already owns /progress, the command registers under its own name and leaves theirs alone', async ($, on) => {
  const seen = { commands: [] as string[], tools: [] as string[], refuse: 'progress' }
  host(on, seen)
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  expect(seen.tools).toContain('show')
  expect(seen.commands).toEqual(['stainedglass-progress'])
  const ran = (await $.command.run({ command: 'stainedglass-progress', args: '' } as never)) as any
  expect(ran.text).toContain('Widget · 1 / 2 plans')
})
