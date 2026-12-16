import { expect, test } from 'claude-code/testing'

const ROADMAP = '# Roadmap: Widget\n\n- [ ] **Phase 1: Core** - x\n\n- [x] 01-01-PLAN.md — Parser\n- [ ] 01-02-PLAN.md — Evaluator\n'
const PR = { number: 317, title: 'Retire old cache passwords', url: 'https://github.com/o/r/pull/317', state: 'OPEN', isDraft: false, reviewDecision: null }

const host = (on: any, seen: { commands: string[]; tools: string[]; opened: string[]; refuse?: string; roadmap?: boolean } = { commands: [], tools: [], opened: [] }) => {
  let now = Date.parse('2026-12-04T12:00:00Z')
  const store = new Map<string, unknown>()
  on('clock.now', () => ({ value: (now += 61_000) }))
  on('tool.register', (_: any, e: any) => (seen.tools.push(e.name), { value: {} }))
  on('session.cwd', () => ({ value: '/r' }))
  on('store.get', (_: any, e: any) => ({ value: store.get(e.key) }))
  on('store.set', (_: any, e: any) => (store.set(e.key, e.value), { value: undefined }))
  on('fs.read', (_: any, e: any) => (seen.roadmap !== false && e.path === '/r/.planning/ROADMAP.md' ? { value: ROADMAP } : { deny: 'ENOENT' }))
  on('fs.list', () => ({ value: [] }))
  on('process.run', (_: any, e: any) => {
    const cmd = e.argv.join(' ')
    if (cmd.startsWith('git rev-parse')) return { value: { exitCode: 0, stdout: 'feat\n', stderr: '' } }
    if (cmd.startsWith('gh pr list --head feat')) return { value: { exitCode: 0, stdout: JSON.stringify([PR]), stderr: '' } }
    return { value: { exitCode: 1, stdout: '', stderr: '' } }
  })
  on('ui.open', (_: any, e: any) => (seen.opened.push(e.id), { value: { isPlaced: true } }))
  on('command.register', (_: any, e: any) => {
    if (e.name === seen.refuse) throw new Error(`"/${e.name}" refused: it is the user's /${e.name}`)
    seen.commands.push(e.name)
    return { value: {} }
  })
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  return store
}

const row = (text: string, command = 'progress') => ({
  plugin: 'stainedglass',
  surface: 'terminal',
  component: 'CommandOutput',
  requestId: 'c1',
  viewport: { columns: 100, rows: 40 },
  props: { command, args: '', text, isErrored: false },
}) as const

const drawn = async (ui: any) => (await ui.findAll({ type: 'Text' })).map((t: any) => t.text).join('\n')
const run = async ($: any, command = 'progress') => (await $.command.run({ command, args: '' } as never)) as any

test('/progress draws inline under its command, with no pane opened and nothing sent to the model', async ($, on) => {
  const seen = { commands: [] as string[], tools: [] as string[], opened: [] as string[] }
  host(on, seen)
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  const ran = await run($)
  expect(seen.opened).toEqual([])
  expect(ran.isTextDisplayOnly).toBe(true)
  expect(ran.text).toContain('Widget')
  const ui = await $.ui.mount(row(ran.text))
  const text = await drawn(ui)
  expect(text).toContain('Widget · feat')
  expect(text).toContain('Still to do')
  expect(text).not.toMatch(/refreshes every|Turns/)
  await ui.unmount()
})

test('pull requests the session touched draw as links', async ($, on) => {
  host(on)
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount(row((await run($)).text))
  const link = await ui.find({ type: 'Link' })
  expect(link?.props?.href).toBe('https://github.com/o/r/pull/317')
  expect(await drawn(ui)).toContain('Retire old cache passwords')
  await ui.unmount()
})

test('an earlier /progress keeps what it showed after a later run', async ($, on) => {
  host(on)
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  const first = (await run($)).text
  await ($ as any).turn.start({ text: 'next', turnId: 'u1' })
  await ($ as any).turn.complete({ turnId: 'u1', reason: 'answer', durationMs: 1, isAborted: false, answer: '**Still to do**\n- Cut the release' })
  const second = (await run($)).text
  expect(second).not.toBe(first)
  const old = await $.ui.mount(row(first))
  expect(await drawn(old)).not.toContain('Cut the release')
  await old.unmount()
  const fresh = await $.ui.mount(row(second))
  expect(await drawn(fresh)).toContain('Cut the release')
  await fresh.unmount()
})

test('another command\'s output is left to the engine', async ($, on) => {
  host(on)
  on('ui.render', ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  const ui = await $.ui.mount(row('Total cost: $1', 'cost'))
  expect(await drawn(ui)).toBe('engine')
  await ui.unmount()
})

test('when the user already owns /progress, the command registers under its own name and leaves theirs alone', async ($, on) => {
  const seen = { commands: [] as string[], tools: [] as string[], opened: [] as string[], refuse: 'progress' }
  host(on, seen)
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  expect(seen.tools).toContain('show')
  expect(seen.commands.filter((c: string) => c.endsWith('progress'))).toEqual(['stainedglass-progress'])
  const ran = await run($, 'stainedglass-progress')
  const ui = await $.ui.mount(row(ran.text, 'stainedglass-progress'))
  expect(await drawn(ui)).toContain('Widget · feat')
  await ui.unmount()
})

test('the row still draws when the engine prefixes the text with the plugin name', async ($, on) => {
  host(on)
  await $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount(row(`stainedglass: ${(await run($)).text}`))
  expect(await drawn(ui)).toContain('Still to do')
  await ui.unmount()
})
