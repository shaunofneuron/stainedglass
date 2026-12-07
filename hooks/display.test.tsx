import { expect, test } from 'claude-code/testing'

const clock = (on: any) => {
  let now = 1_000_000
  on('clock.now', () => ({ value: (now += 1000) }))
}

const TOOL = 'mcp__stainedglass__show'

const row = (input: unknown, surface: 'terminal' | 'desktop') => ({
  plugin: 'stainedglass',
  surface,
  component: 'ToolUse',
  requestId: 't1',
  props: {
    tool_use_id: 't1',
    tool: TOOL,
    input,
    isRunning: false,
    isErrored: false,
    isInterrupted: false,
  },
} as const)

const SURFACES = ['terminal', 'desktop'] as const

test('the tool answers with a short acknowledgement', async ($, on) => {
  clock(on)
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ran = await $.tool.call({ tool: TOOL, title: 'x', blocks: [] } as never)

  const result = (ran as { result?: unknown }).result
  expect(typeof result).toBe('string')
  expect(result).toContain('Displayed')
})

test('a census table draws a gauge and a verdict-coloured size', async ($) => {
  const input = {
    title: 'Disk usage',
    blocks: [
      {
        type: 'table',
        title: 'Volumes',
        header: ['VOLUME', 'SIZE', 'FILL'],
        rows: [
          ['{id:vol-a}', '{bad:78.2 GiB}', { gauge: 78.2, max: 75, target: 70 }],
          ['{id:vol-b}', '{ok:12.0 GiB}', { gauge: 12, max: 75, target: 70 }],
        ],
      },
    ],
  }

  for (const surface of SURFACES) {
    const ui = await $.ui.mount(row(input, surface))
    expect((await ui.find({ type: 'Text', text: /vol-a/ }))?.text).toContain('vol-a')
    expect((await ui.find({ type: 'Text', text: /████/ }))?.text).toContain('█')
    expect((await ui.find({ type: 'Text', text: /░/ }))?.text).toContain('░')
    await ui.unmount()
  }
})

test('a timeline takes ISO timestamps, placing marks by time and labelling its ends HH:MM UTC', async ($) => {
  const input = {
    blocks: [
      {
        type: 'timeline',
        low: '2026-12-03T20:00:00Z',
        high: '2026-12-03T21:00:00Z',
        marks: [
          { at: '2026-12-03T20:30:00Z', kind: 'error', label: 'apply failed' },
          { at: '2026-12-03T20:15:00Z', kind: 'point' },
        ],
      },
    ],
  }

  for (const surface of SURFACES) {
    const ui = await $.ui.mount(row(input, surface))
    const axis = (await ui.find({ type: 'Text', text: /├/ }))?.text ?? ''
    const inside = [...axis].slice(1, -1)
    const quarter = (glyph: string) => Math.round((inside.indexOf(glyph) / inside.length) * 4) / 4
    expect(quarter('✗')).toBe(0.5)
    expect(quarter('▲')).toBe(0.25)
    expect((await ui.find({ type: 'Text', text: /20:00/ }))?.text).toContain('21:00')
    await ui.unmount()
  }
})

test('timeline labels that would overlap stack onto extra rows instead of being dropped', async ($) => {
  const input = {
    blocks: [
      {
        type: 'timeline',
        low: 0,
        high: 100,
        marks: [
          { at: 40, label: 'apply' },
          { at: 41, label: 'restart' },
          { at: 42, label: 'plan PASS' },
        ],
      },
    ],
  }

  for (const surface of SURFACES) {
    const ui = await $.ui.mount(row(input, surface))
    for (const label of ['apply', 'restart', 'plan PASS']) {
      expect((await ui.find({ type: 'Text', text: new RegExp(`\\^ ${label}`) }))?.text).toContain(label)
    }
    await ui.unmount()
  }
})

test('a segmented gauge cell splits one bar by kind, scaled to its max', async ($) => {
  const input = {
    blocks: [
      {
        type: 'table',
        header: ['KIND', 'STATE'],
        rows: [['{id:redis}', { segments: [{ value: 6, kind: 'ok' }, { value: 2, kind: 'active' }, { value: 1, kind: 'bad' }], max: 12 }]],
      },
    ],
  }

  for (const surface of SURFACES) {
    const ui = await $.ui.mount(row(input, surface))
    const colours = (await ui.findAll({ type: 'Text', text: /^[█░]+$/ })).map((t: any) => [t.text, t.props?.color ?? (t.props?.dimColor ? 'dim' : '')])
    expect(colours).toEqual([['██████', 'green'], ['██', 'cyan'], ['█', 'red'], ['░░░', 'dim']])
    await ui.unmount()
  }
})

test('a table footer draws below a rule as a totals row', async ($) => {
  const input = {
    blocks: [
      {
        type: 'table',
        header: ['KIND', 'DONE'],
        rows: [['redis', '6'], ['solr', '2']],
        footer: ['{heading:total}', '{heading:8}'],
      },
    ],
  }

  for (const surface of SURFACES) {
    const ui = await $.ui.mount(row(input, surface))
    const lines = (await ui.findAll({ type: 'Text' })).map((t: any) => t.text)
    const at = lines.findIndex((l: string) => /│ total/.test(l))
    expect(at).toBeGreaterThan(-1)
    expect(lines.slice(0, at).reverse().find((l: string) => /^[├┌└]/.test(l))).toMatch(/^├/)
    expect(lines[at]).toMatch(/│ total\s+│ 8\s+│/)
    await ui.unmount()
  }
})

test('a gauge with no target is progress: cyan while it fills, green when complete', async ($) => {
  const input = {
    blocks: [
      { type: 'gauge', label: 'Plans', value: 4, max: 4 },
      { type: 'gauge', label: 'Rows', value: 2, max: 4 },
      { type: 'table', header: ['K', 'DONE'], rows: [['a', { gauge: 3, max: 3 }]] },
    ],
  }
  for (const surface of SURFACES) {
    const ui = await $.ui.mount(row(input, surface))
    const bars = (await ui.findAll({ type: 'Text', text: /^[█░]+$/ })).map((t: any) => [t.text, t.props?.color])
    expect(bars).toEqual([['████████████', 'green'], ['██████░░░░░░', 'cyan'], ['████████████', 'green']])
    await ui.unmount()
  }
})

test('a gauge with a target is capacity: red once it reaches its max', async ($) => {
  const input = { blocks: [{ type: 'gauge', value: 75, max: 75, target: 70 }] }
  const ui = await $.ui.mount(row(input, 'terminal'))
  expect((await ui.find({ type: 'Text', text: /█/ }))?.props?.color).toBe('red')
  await ui.unmount()
})

test('kv keys take inline styles instead of printing their braces', async ($) => {
  const input = { blocks: [{ type: 'kv', rows: [['{id:#331}', 'needs review'], ['plain', 'x']] }] }
  const ui = await $.ui.mount(row(input, 'terminal'))
  const drawn = (await ui.findAll({ type: 'Text' })).map((t: any) => t.text).join('\n')
  expect(drawn).not.toContain('{id:')
  expect((await ui.find({ type: 'Text', text: /^#331$/ }))?.props?.color).toBe('cyan')
  await ui.unmount()
})

test('a timeline draws its axis, marks and end labels', async ($) => {
  const input = {
    blocks: [
      {
        type: 'timeline',
        title: 'Latency spread',
        low: 0,
        high: 100,
        lowLabel: '80000000',
        highLabel: 'ffffffff',
        density: [1, 4, 9, 2],
        marks: [
          { at: 50, kind: 'highlight', label: 'c0000000' },
          { at: 20, kind: 'error' },
        ],
      },
    ],
  }

  for (const surface of SURFACES) {
    const ui = await $.ui.mount(row(input, surface))
    expect((await ui.find({ type: 'Text', text: /├/ }))?.text).toMatch(/├[─★✗]+┤/)
    expect((await ui.find({ type: 'Text', text: /80000000/ }))?.text).toContain('ffffffff')
    expect((await ui.find({ type: 'Text', text: /c0000000/ }))?.text).toContain('c0000000')
    await ui.unmount()
  }
})

test('options and phases draw their glyphs', async ($) => {
  const input = {
    blocks: [
      { type: 'phases', steps: [{ name: 'Preflight', status: 'complete' }, { name: 'Plan', status: 'current' }, { name: 'Ship', status: 'locked' }] },
      { type: 'options', options: [{ key: 'r', label: 'refresh' }, { key: 'q', label: 'quit' }, { key: 's', label: 'ship', disabled: 'no plan yet' }] },
    ],
  }

  for (const surface of SURFACES) {
    const ui = await $.ui.mount(row(input, surface))
    expect((await ui.find({ type: 'Text', text: /✓/ }))?.text).toContain('2/3 Plan')
    expect((await ui.find({ type: 'Text', text: /\[r\]/ }))?.text).toContain('refresh')
    expect((await ui.find({ type: 'Text', text: /no plan yet/ }))?.text).toContain('[s] ship')
    await ui.unmount()
  }
})

test('ctrl+o shows the engine row', async ($, on) => {
  clock(on)
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  const base = row({ blocks: [] }, 'terminal')
  const ui = await $.ui.mount({ ...base, props: { ...base.props, isExpanded: true } })
  expect((await ui.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
  await ui.unmount()
})

