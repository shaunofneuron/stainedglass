import { expect, test } from 'claude-code/testing'

const host = (on: any, store = new Map<string, unknown>()) => {
  const opened: any[] = []
  const configured: any[] = []
  const commands: string[] = []
  let now = 1_000_000
  on('clock.now', () => ({ value: (now += 1000) }))
  on('tool.register', () => ({ value: {} }))
  on('command.register', (_: any, e: any) => (commands.push(e.name), { value: {} }))
  on('store.get', (_: any, e: any) => ({ value: store.get(e.key) }))
  on('store.set', (_: any, e: any) => (store.set(e.key, e.value), { value: undefined }))
  on('ui.open', (_: any, e: any) => (opened.push(e), { value: { isPlaced: true } }))
  on('config.set', (_: any, e: any) => (configured.push([e.key, e.value]), { value: e.value }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('ui.focus', () => ({}))
  on('ui.key', () => ({}))
  on('ui.close', () => ({ value: undefined }))
  on('ui.render', ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  return { store, opened, configured, commands }
}

const start = ($: any) => $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
const at = (component: string, props: Record<string, unknown>, requestId = 'r1') =>
  ({ plugin: 'stainedglass', surface: 'terminal', component, requestId, viewport: { columns: 100, rows: 40 }, props }) as never
const pane = ($: any) => $.ui.mount(at('Pane', { id: 'configure' }, 'configure'))
const FINDING = '**Root cause**\nThe gauge turned cyan because max was zero.'
const borders = async (ui: any) => (await ui.findAll({ type: 'Box' })).filter((b: any) => b.props.borderStyle).map((b: any) => b.props.borderColor)

test('/stainedglass-configure opens a focused pane with a colour picker for each role and the feature switches', async ($, on) => {
  const { opened, commands } = host(on)
  await start($)
  expect(commands).toContain('stainedglass-configure')
  await ($ as any).command.run({ command: 'stainedglass-configure', args: '' })
  expect(opened.map(o => [o.id, o.focus])).toEqual([['configure', true]])
  const ui = await pane($)
  const keys = (await ui.findAll({ type: 'Select' })).map((s: any) => s.key)
  expect(keys).toEqual(expect.arrayContaining(['colour:find', 'colour:change', 'colour:risk', 'colour:frame', 'colour:code', 'colour:mark', 'colour:reply', 'anchors', 'highlight']))
  expect((await ui.find({ key: 'colour:find' }))?.props.value).toBe('blueBright')
  await ui.unmount()
})

test('a colour picked in the pane is kept at once, and replies on screen take it once, when the pane closes; reset puts the defaults back', async ($, on) => {
  const { store } = host(on)
  await start($)
  const reply = await $.ui.mount(at('AssistantMessage', { text: FINDING, isFirstOfReply: true }))
  expect(await borders(reply)).toContain('blueBright')
  const ui = await pane($)
  await ui.select({ key: 'colour:find', value: 'magenta' })
  expect(store.get('colours')).toEqual({ find: 'magenta' })
  // Redrawing the whole transcript on every step clears the terminal, so the transcript waits for the close.
  expect(await borders(reply)).toContain('blueBright')
  await ui.press({ key: 'done' })
  expect(await borders(reply)).toContain('magenta')
  await ui.press({ key: 'reset' })
  expect(store.get('colours')).toEqual({})
  await ui.press({ key: 'done' })
  expect(await borders(reply)).toContain('blueBright')
  await ui.unmount()
  await reply.unmount()
})

test('kept colours apply from session start, shading included', async ($, on) => {
  host(on, new Map<string, unknown>([['colours', { find: 'magenta', mark: '#98c379' }]]))
  await start($)
  const reply = await $.ui.mount(at('AssistantMessage', { text: `${FINDING}\n\nPlease ==push it==.`, isFirstOfReply: true }))
  expect(await borders(reply)).toContain('magenta')
  expect((await reply.findAll({ type: 'Text', text: /^push it$/ })).map((t: any) => t.props.backgroundColor)).toContain('#98c379')
  await reply.unmount()
})

test('the anchors switch sets the plugin option', async ($, on) => {
  const { configured } = host(on)
  await start($)
  const ui = await pane($)
  expect((await ui.find({ key: 'anchors' }))?.props.value).toBe('off')
  await ui.select({ key: 'anchors', value: 'on' })
  expect(configured).toEqual([['stainedglass.anchors', true]])
  await ui.unmount()
})

test('the highlight switch, turned off, drops the highlight guidance from the prompt and keeps the rest', async ($, on) => {
  const { store } = host(on)
  on('prompt.compose', () => ({ sections: [] }))
  await start($)
  const compose = async () => ((await ($ as any).prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [] })) as any).sections.map((s: any) => s.id)
  expect(await compose()).toContain('stainedglass:highlight')
  const ui = await pane($)
  await ui.select({ key: 'highlight', value: 'off' })
  expect(store.get('highlight')).toBe(false)
  expect(await compose()).toEqual(['stainedglass:copy'])
  await ui.unmount()
})

test('the pane shows how its keys work', async ($, on) => {
  host(on)
  await start($)
  const ui = await pane($)
  expect(await ui.find({ type: 'Text', text: /↑↓ move/ })).toBeTruthy()
  await ui.unmount()
})
