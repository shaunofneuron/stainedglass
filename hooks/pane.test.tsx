import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'stainedglass',
  component: 'Pane',
  requestId: 'progress',
  props: { title: 'Progress', isFocused: false, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const ROADMAP = '# Roadmap: Widget\n\n- [ ] **Phase 1: Core** - x\n\n- [x] 01-01-PLAN.md — Parser\n- [ ] 01-02-PLAN.md — Evaluator\n'

const host = (on: any) => {
  let now = Date.parse('2026-12-04T12:00:00Z')
  const store = new Map<string, unknown>()
  on('clock.now', () => ({ value: (now += 250) }))
  on('clock.every', () => ({ value: null }))
  on('tool.register', () => ({ value: {} }))
  on('session.cwd', () => ({ value: '/r' }))
  on('store.get', (_: any, e: any) => ({ value: store.get(e.key) }))
  on('store.set', (_: any, e: any) => (store.set(e.key, e.value), { value: undefined }))
  on('fs.read', (_: any, e: any) => (e.path === '/r/.planning/ROADMAP.md' ? { value: ROADMAP } : { deny: 'ENOENT' }))
  on('fs.list', () => ({ value: [] }))
  on('process.run', (_: any, e: any) => ({ value: { exitCode: e.argv[0] === 'git' && e.argv[1] === 'rev-parse' ? 0 : 1, stdout: 'main\n', stderr: '' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: {} }))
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

test('before any run the pane says it is loading', async ($) => {
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text' }))?.text).toMatch(/Loading progress/)
  await ui.unmount()
})
