import { expect, test } from 'claude-code/testing'

const clock = (on: any) => {
  let now = 1_000_000
  on('clock.now', () => ({ value: (now += 1000) }))
}

const engineDraws = (on: any) =>
  on('ui.render', ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{`engine ${typeof e.props.text === 'string' ? e.props.text : ''}`}</Text>
  })

const reply = (text: string, extra: Record<string, unknown> = {}) => ({
  plugin: 'stainedglass',
  surface: 'terminal',
  component: 'AssistantMessage',
  requestId: 'r1',
  viewport: { columns: 100, rows: 40 },
  props: { text, isFirstOfReply: true, ...extra },
})

const texts = async (ui: any) => (await ui.findAll({ type: 'Text' })).map((t: any) => t.text).join('\n')
const seg = async (ui: any, re: RegExp) => (await ui.findAll({ type: 'Text', text: re })).map((t: any) => t.props ?? {})

const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const titled = async (ui: any, title: string) => {
  const label = await ui.find({ type: 'Text', text: new RegExp(`^ ${esc(title)} $`) })
  return label?.props
}
const borders = async (ui: any) => (await ui.findAll({ type: 'Box' })).filter((b: any) => b.props.borderStyle).map((b: any) => b.props.borderColor)

const mount = async ($: any, on: any, text: string, extra?: Record<string, unknown>) => {
  clock(on)
  engineDraws(on)
  return $.ui.mount(reply(text, extra) as never)
}

test('plain prose is drawn by the mod with a reply bullet and coloured inline code', async ($, on) => {
  const ui = await mount($, on, 'Run `git status` in `hooks/register.tsx` **now**.')
  const drawn = await texts(ui)
  expect(drawn).not.toContain('engine')
  expect(drawn).toMatch(/^●/m)
  expect(drawn).toContain('Run git status in hooks/register.tsx now.')
  expect(await seg(ui, /^git status$/)).toContainEqual(expect.objectContaining({ color: 'blueBright' }))
  expect((await seg(ui, /^git status$/)).some((p: any) => p.backgroundColor)).toBe(false)
  expect(await seg(ui, /^hooks\/register\.tsx$/)).toContainEqual(expect.objectContaining({ color: 'blueBright' }))
  expect(await seg(ui, /^now$/)).toContainEqual(expect.objectContaining({ bold: true }))
  await ui.unmount()
})

test('a later block of the same reply has no bullet', async ($, on) => {
  const ui = await mount($, on, 'More.', { isFirstOfReply: false })
  expect(await texts(ui)).not.toContain('●')
  await ui.unmount()
})

test('a summary row stays the engine row', async ($, on) => {
  const ui = await mount($, on, 'Summed up.', { isSummary: true })
  expect(await texts(ui)).toBe('engine Summed up.')
  await ui.unmount()
})

const ENDS_ON_OPTIONS = `The refactor plans clean.

How should I ship it?

1. **Push the commit, then reply to both bot threads.**
2. Push only, and you handle the threads.
3. Hold locally so you can review the diff first.

I'd go with **1**.`

test('a closing question and numbered options draw as a decision box titled with the question', async ($, on) => {
  const ui = await mount($, on, ENDS_ON_OPTIONS)
  const drawn = await texts(ui)
  expect(drawn).toContain('The refactor plans clean.')
  expect(await titled(ui, 'How should I ship it?')).toBeTruthy()
  expect(drawn).toContain('[2] Push only, and you handle the threads.')
  expect(drawn).toContain("I'd go with 1.")
  expect(await seg(ui, /^Push the commit, then reply to both bot threads\.$/)).toContainEqual(expect.objectContaining({ color: 'green' }))
  expect(await borders(ui)).toContain('magenta')
  expect(await texts(ui)).not.toMatch(/[┌│└]/)
  await ui.unmount()
})

test('every box is the full width, long lines and options wrapping inside its padding', async ($, on) => {
  const long = 'Draft the release notes for the next version and check that every linked issue is closed and labelled before anything else'
  const ui = await mount($, on, `**Context**\n${long}\n\nNext?\n\n1. ${long}\n2. Leave it`)
  const boxes = (await ui.findAll({ type: 'Box' })).filter((b: any) => b.props.borderStyle)
  expect(boxes.map((b: any) => [b.props.width, b.props.paddingX])).toEqual([[96, 1], [96, 1]])
  const lines = (await ui.findAll({ type: 'Text' })).map((t: any) => t.text).filter((t: string) => t.includes('Draft') || t.includes('labelled'))
  expect(lines.length).toBeGreaterThan(2)
  for (const l of lines) expect([...l].length).toBeLessThanOrEqual(92)
  await ui.unmount()
})

test('a question too long for the top border goes inside the box as a bold heading', async ($, on) => {
  const question = 'Which of the remaining follow-ups should I take on now that both pull requests have been opened and reviewed by the team?'
  const ui = await mount($, on, `${question}\n\n1. Apply\n2. Wait`)
  expect((await ui.findAll({ type: 'Box' })).map((b: any) => b.props.borderColor)).toContain('magenta')
  expect(await seg(ui, /^Which of the remaining follow-ups/)).toContainEqual(expect.objectContaining({ bold: true }))
  await ui.unmount()
})

test('a tradeoff after a dash goes dim on its own line under the option', async ($, on) => {
  const ui = await mount($, on, 'Next?\n\n1. **Build it** — costs a day, unblocks the release\n2. Skip it - nothing changes')
  const drawn = await texts(ui)
  expect(drawn).toMatch(/^\[1\] Build it$/m)
  expect(drawn).toMatch(/^    costs a day, unblocks the release$/m)
  expect(await seg(ui, /^costs a day, unblocks the release$/)).toContainEqual(expect.objectContaining({ dimColor: true }))
  await ui.unmount()
})

const CAUSES = `Some possible causes:

1. **The plugin menu.** You disabled something.
2. **A short session.** Little context so far.
   Turns slow as it grows.
3. Server load.

Open the plugin menu to check.`

test('each numbered item outside a section draws in its own box titled by its number and bold lead', async ($, on) => {
  const ui = await mount($, on, CAUSES)
  const drawn = await texts(ui)
  expect(drawn).toMatch(/^Some possible causes:$/m)
  expect(await titled(ui, '1. The plugin menu')).toBeTruthy()
  expect(drawn).toMatch(/^You disabled something\.$/m)
  expect(await titled(ui, '2. A short session')).toBeTruthy()
  expect(drawn).toMatch(/^Turns slow as it grows\.$/m)
  expect(await titled(ui, '3')).toBeTruthy()
  expect(drawn).toMatch(/^Server load\.$/m)
  expect(drawn).toMatch(/^Open the plugin menu to check\.$/m)
  await ui.unmount()
})

const ASKS_AFTER = `What do you want made fast? The \`show\` call felt quick, so I need a pointer.

1. **\`stainedglass\` render latency**: the show call itself [my guess]
2. **\`stainedglass\` load time**: plugin startup
3. **\`mytool\`**: something in the TUI

Which is it, and roughly how slow is it now?`

test('numbered options followed by a closing question draw as one decision box titled with that question', async ($, on) => {
  const ui = await mount($, on, ASKS_AFTER)
  const drawn = await texts(ui)
  expect(await titled(ui, 'Which is it, and roughly how slow is it now?')).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^ [123]\./ })).toBeFalsy()
  expect(drawn).toContain('[3] mytool: something in the TUI')
  expect(drawn).toMatch(/^What do you want made fast\? .*pointer\.$/m)
  expect(await borders(ui)).toContain('magenta')
  await ui.unmount()
})

test('inline code in a box title renders as code, not literal backticks', async ($, on) => {
  const ui = await mount($, on, 'Causes:\n\n1. **`stainedglass` render latency** the call\n2. **Load** startup')
  const drawn = await texts(ui)
  expect(await titled(ui, '1. stainedglass render latency')).toBeTruthy()
  expect(drawn).not.toContain('`')
  expect(await seg(ui, /^stainedglass$/)).toContainEqual(expect.objectContaining({ color: 'blueBright' }))
  await ui.unmount()
})

test('each bare paragraph draws in its own native single-border box at the full box width, no drawn edges', async ($, on) => {
  const ui = await mount($, on, 'First paragraph.\n\nSecond paragraph.')
  const drawn = await texts(ui)
  const boxes = (await ui.findAll({ type: 'Box' })).filter((b: any) => b.props.borderStyle)
  expect(boxes.map((b: any) => [b.props.borderStyle, b.props.borderColor, b.props.width, b.props.paddingX])).toEqual([
    ['single', '#b8a557', 96, 1],
    ['single', '#b8a557', 96, 1],
  ])
  expect(drawn).toMatch(/^First paragraph\.$/m)
  expect(drawn).toMatch(/^Second paragraph\.$/m)
  expect(drawn).not.toMatch(/[┌│└]/)
  await ui.unmount()
})

test('a fenced block indented under a plain item breaks out of the list box, unboxed', async ($, on) => {
  const ui = await mount($, on, 'Then:\n\n1. Add the file:\n   ```json\n   { "name": "x" }\n   ```\n2. Restart')
  const drawn = await texts(ui)
  expect(await titled(ui, '1')).toBeFalsy()
  expect(around(drawn.split('\n'), '{ "name": "x" }')).toEqual({ open: '```json', close: '```' })
  expect(drawn).toMatch(/^\{ "name": "x" \}$/m)
  expect(await borders(ui)).toEqual(['#b8a557', '#b8a557'])
  await ui.unmount()
})

test('a numbered list inside a labelled section stays in that one box', async ($, on) => {
  const ui = await mount($, on, '**Steps**\n1. Add the file\n2. Restart')
  const drawn = await texts(ui)
  expect(await titled(ui, 'Steps')).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^ 1/ })).toBeFalsy()
  await ui.unmount()
})

const SECTIONED = `0.6.0 is built.

**What changed**
\`\`\`diff
+ a gauge on the strip
\`\`\`

---

**Not verified live**
The verdict line needs a real test run.

> Running it twice duplicates the records.

## Cleanup
The old pane closes itself.`

test('labelled chunks, headers and quotes draw as boxes titled in their top border, coloured by tone', async ($, on) => {
  const ui = await mount($, on, SECTIONED)
  const drawn = await texts(ui)
  expect(await seg(ui, /^What changed$/)).toContainEqual(expect.objectContaining({ color: '#c678dd' }))
  expect(await titled(ui, 'Not verified live')).toEqual(expect.objectContaining({ color: '#e5a04b' }))
  expect(await titled(ui, 'Important')).toEqual(expect.objectContaining({ color: 'red' }))
  expect(await titled(ui, 'Cleanup')).toBeTruthy()
  const overlays = (await ui.findAll({ type: 'Box' })).filter((b: any) => b.props.position === 'absolute')
  expect(overlays.map((b: any) => [b.props.top, b.props.left])).toEqual([[0, 1], [0, 1], [0, 1], [0, 1]])
  expect(await borders(ui)).toEqual(['#b8a557', '#e5a04b', 'red', '#b8a557'])
  expect(drawn).toMatch(/^The verdict line needs a real test run\.$/m)
  expect(drawn).not.toMatch(/[┌│└]/)
  expect(drawn).not.toContain('---')
  expect(drawn).not.toContain('**')
  const added = (await ui.findAll({ type: 'Text', text: /^\+ a gauge on the strip +$/ })).find((t: any) => t.props?.backgroundColor)
  expect(added?.props).toEqual(expect.objectContaining({ backgroundColor: '#1f6b35', color: 'whiteBright' }))
  expect([...added.text].length).toBe(96)
  await ui.unmount()
})

test('a fenced block draws unboxed and highlighted, so it copies cleanly', async ($, on) => {
  const ui = await mount($, on, 'Run this:\n\n```bash\ngit status --short\n```\n\nThen check.')
  const drawn = await texts(ui)
  expect(drawn).toContain('Run this:')
  expect(await borders(ui)).toEqual(['#b8a557', '#b8a557'])
  expect(drawn).toMatch(/^git status --short$/m)
  expect(await titled(ui, 'bash')).toBeFalsy()
  expect(drawn).toContain('Then check.')
  expect(await seg(ui, /^--short$/)).toContainEqual(expect.objectContaining({ color: 'cyanBright' }))
  expect(await seg(ui, /^git$/)).toContainEqual(expect.objectContaining({ color: 'whiteBright', bold: true }))
  await ui.unmount()
})

const LONG_REPLY = `The probe says stainedglass's own code isn't what makes streaming slow. Its times are cumulative, so per draw they are tiny:

- **Assistant message (\`AM\`):** 29ms over 12 draws, about 2.4ms each, for the markdown parse and the boxes.
- **Strip above the prompt (\`AP\`):** 37ms over 4 draws, about 9ms each, almost all of it the engine's \`next(e)\`.
- **Tool rows (\`TG\`, \`TU\`, \`TR\`):** small.

Two things the probe can't see:

1. **Tree size.** Each reply is about 323 nodes: \`paint\` makes a \`Text\` for every piece and a \`Box\` for every block.
2. **Fewer redraws.** Only 12 draws suggests the engine calls the async hook less often than it redraws plain text.

Start one session with \`CLAUDE_CODE_PLUGIN_DIRS=\` and compare how the same long reply streams in.`

test('a long styled reply stays a small tree: unstyled text is bare, one-style lines carry the style on the line, every box uses the native border', async ($, on) => {
  const ui = await mount($, on, LONG_REPLY)
  const nodes = (await ui.findAll({ type: 'Text' })).length + (await ui.findAll({ type: 'Box' })).length
  expect(nodes).toBeLessThan(80)
  expect(await texts(ui)).toMatch(/^Each reply is about 323 nodes: paint makes a Text for every piece and a Box for every block\.$/m)
  await ui.unmount()
})

test('drawing replies never writes to the status line', async ($, on) => {
  const statuses: unknown[] = []
  on('ui.status', ($: any, e: any) => {
    statuses.push(e)
    return { value: undefined }
  })
  clock(on)
  engineDraws(on)
  for (let i = 0; i < 3; i++) {
    const ui = await $.ui.mount(reply(LONG_REPLY) as never)
    await ui.unmount()
  }
  expect(statuses).toEqual([])
})

test('a numbered item that is only its bold lead draws the lead as its body, not an empty titled box', async ($, on) => {
  const ui = await mount($, on, 'Done:\n\n1. **Version is `0.11.0`.**\n2. **Icon:** a tile')
  const drawn = await texts(ui)
  expect(drawn).toMatch(/^1\. Version is 0\.11\.0$/m)
  expect(await titled(ui, '1. Version is 0.11.0')).toBeFalsy()
  expect(await titled(ui, '2. Icon')).toBeTruthy()
  await ui.unmount()
})

test('a lone short question paragraph gets the magenta question border', async ($, on) => {
  const ui = await mount($, on, 'The move is a separate step.\n\nWhich ticket should the branch use?')
  expect(await borders(ui)).toEqual(['#b8a557', 'magenta'])
  await ui.unmount()
})

test('a list under its own label stays in that section; a question after it is its own box, not that list as options', async ($, on) => {
  const ui = await mount($, on, 'Done.\n\n**Next steps**\n\n1. Check the colours.\n2. Pick a branch.\n\nWhich repo should it go to?')
  const drawn = await texts(ui)
  expect(await titled(ui, 'Next steps')).toEqual(expect.objectContaining({ color: 'cyan' }))
  expect(drawn).not.toContain('[1]')
  expect(drawn).toMatch(/^Which repo should it go to\?$/m)
  expect(await borders(ui)).toEqual(['#b8a557', 'cyan', 'magenta'])
  await ui.unmount()
})

test('a plain numbered list stays in one box, titled and coloured by its intro line', async ($, on) => {
  const ui = await mount($, on, 'Plan:\n1. Make a fresh folder.\n2. Remove the references.\n3. Add a license.')
  const drawn = await texts(ui)
  expect(await titled(ui, 'Plan')).toEqual(expect.objectContaining({ color: 'cyan' }))
  expect(await borders(ui)).toEqual(['cyan'])
  expect(drawn).toMatch(/1\. Make a fresh folder\./)
  expect(drawn).toMatch(/3\. Add a license\./)
  expect(await titled(ui, '1')).toBeFalsy()
  await ui.unmount()
})

test('a plain numbered list with no intro is one untitled box', async ($, on) => {
  const ui = await mount($, on, 'Some context first.\n\n1. One thing\n2. Another thing')
  expect(await borders(ui)).toEqual(['#b8a557', '#b8a557'])
  expect(await titled(ui, '1')).toBeFalsy()
  expect(await texts(ui)).toMatch(/2\. Another thing/)
  await ui.unmount()
})

test('a yes/no question after a list of findings is its own box; the findings are not options', async ($, on) => {
  const ui = await mount($, on, 'Some gaps:\n\n1. **At the bottom.** It should move up.\n2. **No update line.** Add one.\n\nShould I go ahead?')
  const drawn = await texts(ui)
  expect(drawn).not.toContain('[1]')
  expect(await titled(ui, '1. At the bottom')).toBeTruthy()
  expect(await borders(ui)).toEqual(['#b8a557', '#b8a557', '#b8a557', 'magenta'])
  await ui.unmount()
})

test('a line that is only inline code draws unboxed between fences, so it copies cleanly', async ($, on) => {
  const ui = await mount($, on, 'Run this to see them:\n\n`! kubectl get ns`\n\nThen tell me what you find.')
  const { open, close } = around((await texts(ui)).split('\n'), '! kubectl get ns')
  expect(open).toBe('```')
  expect(close).toBe('```')
  expect(await borders(ui)).toEqual(['#b8a557', '#b8a557'])
  await ui.unmount()
})

test('inline code inside a sentence stays in its box', async ($, on) => {
  const ui = await mount($, on, 'Run `git status` first, then `git push`.')
  expect(await borders(ui)).toEqual(['#b8a557'])
  expect((await texts(ui)).split('\n')).not.toContain('```')
  await ui.unmount()
})

const MARKED = `I'd rank auth lower. An auth failure usually comes back as a 401, not a 504 HTML page.

Either cause leads to the same next step:

1. **Run \`pod-age\` for staging (read-only).** It shows whether the pods restarted after 18:03Z. [recommended]
2. If pods are still stale, re-run \`deploy restart --env staging\` (a write; needs your yes).

Want me to run the check? I still need your yes on the two config changes above as well.`

test('a list with an item marked [recommended] is one decision box, even when the closing ask is yes/no', async ($, on) => {
  const ui = await mount($, on, MARKED)
  const drawn = await texts(ui)
  expect(await titled(ui, 'Either cause leads to the same next step')).toBeTruthy()
  expect(drawn).toContain('[1] Run pod-age for staging (read-only).')
  expect(drawn).toContain('[2] If pods are still stale')
  expect(await titled(ui, '1. Run pod-age for staging (read-only)')).toBeFalsy()
  expect(await borders(ui)).toEqual(['#b8a557', 'magenta', '#b8a557'])
  await ui.unmount()
})

test('an intro that names a choice turns the list under it into one decision box, with no question or marker', async ($, on) => {
  const ui = await mount($, on, 'That still leaves the rollout choice:\n\n1. **Fix the controller.** Rerun the connector e2e.\n2. Keep the controller as is, and prove it on dev only.\n3. Give the kind-local test a real sink.')
  const drawn = await texts(ui)
  expect(await titled(ui, 'That still leaves the rollout choice')).toBeTruthy()
  expect(drawn).toContain('[2] Keep the controller as is, and prove it on dev only.')
  expect(await borders(ui)).toEqual(['magenta'])
  await ui.unmount()
})

test('a yes/no question above a list of evidence is its own box; the evidence is not options', async ($, on) => {
  const ui = await mount($, on, 'I checked each cluster.\n\nShould I run both teardowns now?\n\n1. AWS Backup created both clusters.\n2. Nothing has used them.\n\nOne thing looks alarming but is not.')
  const drawn = await texts(ui)
  expect(drawn).not.toContain('[1]')
  expect(drawn).toMatch(/^1\. AWS Backup created both clusters\.$/m)
  expect(await titled(ui, 'Should I run both teardowns now?')).toBeFalsy()
  await ui.unmount()
})

test('bold marks the recommended option only when exactly one option is bold', async ($, on) => {
  const allBold = await mount($, on, 'Next?\n\n1. **Push** it now\n2. **Hold** it for review')
  for (const label of [/^Push it now$/, /^Hold it for review$/]) {
    expect((await seg(allBold, label)).some((p: any) => p.color === 'green')).toBe(false)
  }
  await allBold.unmount()
})

test('a single bold option is the recommended one', async ($, on) => {
  const ui = await mount($, on, 'Next?\n\n1. **Push** it now\n2. Hold it for review')
  expect(await seg(ui, /^Push it now$/)).toContainEqual(expect.objectContaining({ color: 'green' }))
  expect((await seg(ui, /^Hold it for review$/)).some((p: any) => p.color === 'green')).toBe(false)
  await ui.unmount()
})

test('code inside a section breaks the box: titled box, unboxed code, then the rest in the same colour', async ($, on) => {
  const ui = await mount($, on, '**Steps**\nRun this:\n```bash\nls -la\n```\nThen check the output.')
  const drawn = await texts(ui)
  expect(await titled(ui, 'Steps')).toBeTruthy()
  expect(await borders(ui)).toEqual(['cyan', 'cyan'])
  expect(drawn).toMatch(/^ls -la$/m)
  expect(drawn).toMatch(/^Then check the output\.$/m)
  await ui.unmount()
})

test('a code line uses the full reply width before it wraps', async ($, on) => {
  const command = 'echo ' + 'x'.repeat(89)
  const ui = await mount($, on, 'Run:\n\n```bash\n' + command + '\n```')
  expect((await ui.findAll({ type: 'Text' })).some((t: any) => t.text === command)).toBe(true)
  await ui.unmount()
})

const around = (lines: string[], code: string) => {
  const at = lines.lastIndexOf(code)
  const rows = (from: number, step: number) => {
    for (let i = from; i >= 0 && i < lines.length; i += step) if (step < 0 && lines[i] === '```' && lines[i - 1]?.startsWith('```')) return lines[i - 1]
    else if (/^```/.test(lines[i]!) || (/^──/.test(lines[i]!) && [...lines[i]!].length === 96)) return lines[i]
  }
  return { open: rows(at - 1, -1), close: rows(at + 1, 1) }
}

test('a code block sits between dark green markdown fences, the opening one naming its language, so a copy pastes as markdown', async ($, on) => {
  const ui = await mount($, on, 'Run this:\n\n```bash\ngit status --short\n```\n\nThen check.')
  const drawn = await texts(ui)
  const { open, close } = around(drawn.split('\n'), 'git status --short')
  expect(open).toBe('```bash')
  expect(close).toBe('```')
  expect(drawn).not.toMatch(/─{4}/)
  expect(await seg(ui, /^bash$/)).toContainEqual(expect.objectContaining({ color: 'blackBright' }))
  expect((await seg(ui, /^```$/))[0]).toEqual(expect.objectContaining({ color: '#3d7a3d' }))
  await ui.unmount()
})

test('an unlabelled fence gets a bare opening fence', async ($, on) => {
  const ui = await mount($, on, 'Run:\n\n```\nmake\n```')
  const { open, close } = around((await texts(ui)).split('\n'), 'make')
  expect(open).toBe('```')
  expect(close).toBe('```')
  await ui.unmount()
})

test('code that opens a section has the section title on its own line above the fence, in the section colour', async ($, on) => {
  const ui = await mount($, on, '**Steps**\n```bash\nls -la\n```\nThen check the output.')
  const lines = (await texts(ui)).split('\n')
  const { open, close } = around(lines, 'ls -la')
  expect(open).toBe('```bash')
  expect(close).toBe('```')
  expect(lines[lines.indexOf('```bash') - 1]).toBe('Steps')
  expect(await seg(ui, /^Steps$/)).toContainEqual(expect.objectContaining({ color: 'cyan' }))
  await ui.unmount()
})

test('a bare URL is drawn once, on its own row between link rules, with a pointer left in its sentence', async ($, on) => {
  const ui = await mount($, on, 'Here it is: https://github.com/o/r/pull/5')
  const drawn = await texts(ui)
  expect(drawn).toMatch(/^Here it is: \(link below\)$/m)
  expect(drawn).not.toMatch(/it is: https/)
  expect(await borders(ui)).toEqual(['#b8a557'])
  const { open, close } = around(drawn.split('\n'), 'https://github.com/o/r/pull/5')
  expect(open).toBe('── link ' + '─'.repeat(88))
  expect(close).toBe('─'.repeat(96))
  expect(await seg(ui, /^5$/)).toEqual([])
  await ui.unmount()
})

test('a markdown link keeps its text in the sentence and its URL gets its own row', async ($, on) => {
  const ui = await mount($, on, 'Opened [the PR](https://x.io/pull/7) for review.')
  const drawn = await texts(ui)
  expect(drawn).toMatch(/^Opened the PR for review\.$/m)
  expect(around(drawn.split('\n'), 'https://x.io/pull/7').open).toBe('── link ' + '─'.repeat(88))
  await ui.unmount()
})

test('a table cell holding a link draws its label in the table and its URL on a link row under the frame', async ($, on) => {
  const ui = await mount($, on, 'Merged.\n\n| Step | PR |\n|---|---|\n| Release | [#2](https://example.com/org/repo/pull/2) merged |')
  const drawn = await texts(ui)
  expect(drawn).toMatch(/│ Release │ #2 merged │/)
  expect(drawn).not.toContain('](')
  expect(drawn).toMatch(/^https:\/\/example\.com\/org\/repo\/pull\/2$/m)
  await ui.unmount()
})

test('trailing punctuation is not part of the copied URL, and a repeated URL gets one row', async ($, on) => {
  const ui = await mount($, on, 'See https://a.io/c. Again: https://a.io/c, done.')
  const lines = (await texts(ui)).split('\n')
  expect(lines.filter((l: string) => l.startsWith('── link ')).length).toBe(1)
  expect(around(lines, 'https://a.io/c').open).toBe('── link ' + '─'.repeat(88))
  await ui.unmount()
})

test('a URL inside a titled section gets its row after that box, in the section colour', async ($, on) => {
  const ui = await mount($, on, '**Done**\nMerged https://x.io/pull/9 into main.')
  const drawn = await texts(ui)
  expect(around(drawn.split('\n'), 'https://x.io/pull/9').open).toBe('── link ' + '─'.repeat(88))
  expect(await seg(ui, /^─{96}$/)).toContainEqual(expect.objectContaining({ color: 'green' }))
  await ui.unmount()
})

test('a finding draws in a bright blue box and a change recap in purple', async ($, on) => {
  const ui = await mount($, on, '**Root cause**\nThe shell predated the edit.\n\n**What changed**\nTwo rules around code.')
  expect(await borders(ui)).toEqual(['blueBright', '#c678dd'])
  expect(await titled(ui, 'Root cause')).toEqual(expect.objectContaining({ color: 'blueBright' }))
  expect(await titled(ui, 'What changed')).toEqual(expect.objectContaining({ color: '#c678dd' }))
  await ui.unmount()
})

test('a URL in a closing question gets its link row in the question colour', async ($, on) => {
  const ui = await mount($, on, 'The branch is pushed.\n\nShould I merge https://x.io/pull/3?')
  const drawn = await texts(ui)
  expect(around(drawn.split('\n'), 'https://x.io/pull/3').open).toBe('── link ' + '─'.repeat(88))
  expect(await seg(ui, /^─{96}$/)).toContainEqual(expect.objectContaining({ color: 'magenta' }))
  await ui.unmount()
})

test('a URL inside inline code also gets a link row', async ($, on) => {
  const ui = await mount($, on, 'Open `https://x.io/docs` to read more.')
  expect(around((await texts(ui)).split('\n'), 'https://x.io/docs').open).toBe('── link ' + '─'.repeat(88))
  await ui.unmount()
})

// A mod that wraps the units turns stainedglass's flag on; a test reads it as that mod left it.
const wrapsUnits = (on: any) => on('state.get', { plugin: 'stainedglass', key: 'prose' }, () => ({ value: { value: true, version: 1 } }))

test('a mod hooked on the prose component gets each frame with its sentences and rows drawn apart, and draws them its own way', async ($, on) => {
  const seen: any[] = []
  wrapsUnits(on)
  on('ui.render', { plugin: 'stainedglass', component: 'prose' }, ($: any, e: any) => {
    seen.push(e.props)
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        {e.props.units.map((u: any) => (
          <Box key={`u:${u.id}`} flexDirection="row">
            <Text>{u.source ? '> ' : '  '}</Text>
            {u.drawn}
          </Box>
        ))}
      </Box>
    )
  })
  const ui = await mount($, on, 'One here. Two here.\n\n| a | b |\n|---|---|\n| 1 | 2 |')
  const drawn = await texts(ui)
  expect(drawn).toMatch(/^> \nOne here\.$/m)
  expect(drawn).toMatch(/^> \nTwo here\.$/m)
  expect(seen.flatMap(p => p.units.map((u: any) => u.source)).filter(Boolean)).toEqual(['One here.', 'Two here.', '| a | b |', '| 1 | 2 |'])
  const ids = seen.flatMap(p => p.units.map((u: any) => u.id))
  expect(new Set(ids).size).toBe(ids.length)
  await ui.unmount()
})

test('with no mod asking for units a reply raises nothing and draws as it always has', async ($, on) => {
  const raised: unknown[] = []
  on('ui.render', { plugin: 'stainedglass', component: 'prose' }, ($: any, e: any, next: any) => {
    raised.push(e.props)
    return next(e)
  })
  const ui = await mount($, on, 'One here. Two here.')
  expect(raised).toEqual([])
  expect(await texts(ui)).toMatch(/^One here\. Two here\.$/m)
  await ui.unmount()
})

test('options, a fenced block and a title-only section are raised as units too: one per option, one per block', async ($, on) => {
  const seen: any[] = []
  wrapsUnits(on)
  on('ui.render', { plugin: 'stainedglass', component: 'prose' }, ($: any, e: any) => {
    seen.push(e.props)
    return e.props.drawn
  })
  const text = '**Status**\n\n**Next**\nRun this:\n\n```sh\necho hi\n```\n\nWhich one?\n\n1. Ship it - today\n2. Wait'
  const ui = await mount($, on, text)
  const units = seen.flatMap(p => p.units.map((u: any) => u.source)).filter(Boolean)
  expect(units).toContain('Status')
  expect(units).toContain('```sh\necho hi\n```')
  expect(units).toContain('1. Ship it - today')
  expect(units).toContain('2. Wait')
  expect(seen.find(p => p.tone === 'code')?.units).toHaveLength(1)
  await ui.unmount()
})

test('a press on an element another mod draws around a unit reaches that mod', async ($, on) => {
  const pressed: string[] = []
  wrapsUnits(on)
  on('ui.render', { plugin: 'stainedglass', component: 'prose' }, ($: any, e: any) => {
    const { Box, Button } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        {e.props.units.map((u: any) => (
          <Box key={`u:${u.id}`} flexDirection="row">
            {u.source ? <Button key={`pick:${u.id}`} plain label="pick" onPress={() => void pressed.push(u.source)} /> : null}
            {u.drawn}
          </Box>
        ))}
      </Box>
    )
  })
  const ui = await mount($, on, 'One here. Two here.')
  await $.ui.press({ plugin: 'test', key: 'pick:0.0.1' })
  expect(pressed).toEqual(['Two here.'])
  await ui.unmount()
})

const PROPOSAL = `The cache is now out of scope too. That leaves the importer and the export job. Go?

1. Rebuild the index and wait for it to finish.
2. Deploy the importer, then poll until it is healthy.
3. Restart the worker and the app.`

test('a plan put up for a go-ahead draws its steps numbered, not as keyed choices, with the reply word shaded', async ($, on) => {
  const ui = await mount($, on, PROPOSAL)
  const drawn = await texts(ui)
  expect(drawn).not.toContain('[1]')
  expect(drawn).toMatch(/^1\. Rebuild the index/m)
  const chips = await seg(ui, /^ ?go ?$/i)
  expect(chips.some((p: any) => p.backgroundColor)).toBe(true)
  expect(drawn).toMatch(/run all 3 steps/)
  await ui.unmount()
})

test('a quote callout is shaded, not only framed', async ($, on) => {
  const ui = await mount($, on, 'Done.\n\n> Running it twice duplicates the records.')
  const shaded = (await ui.findAll({ type: 'Box' })).filter((b: any) => b.props.borderStyle && b.props.backgroundColor)
  expect(shaded.length).toBe(1)
  await ui.unmount()
})

test('a draft quoted after a colon draws as a plain text block to copy, with no red Important box', async ($, on) => {
  const ui = await mount($, on, 'Draft for the team:\n\n> Quick update: the cache is up.\n> Expect 5 minutes of downtime.\n\nWant me to send it?')
  expect(await titled(ui, 'Important')).toBeUndefined()
  expect(await borders(ui)).not.toContain('red')
  expect(await texts(ui)).toMatch(/^```text$/m)
  expect(await texts(ui)).toMatch(/Quick update: the cache is up\./)
  await ui.unmount()
})

// Stand-ins for the clipboard and the toast a copy shows; `copied` gets each text in order.
const clipboard = (on: any) => {
  const seen = { copied: [] as string[], toasts: [] as string[] }
  on('ui.copy', (_: any, e: any) => {
    seen.copied.push(e.text)
    return { value: { isCopied: true } }
  })
  on('ui.toast', (_: any, e: any) => {
    seen.toasts.push(e.text)
    return { value: undefined }
  })
  return seen
}

test("an untitled box's copy label copies its markdown as written, unwrapped and without the border", async ($, on) => {
  const seen = clipboard(on)
  const paragraph = `Run \`git status\` in **the repo**, then read ${'the long tail of this sentence '.repeat(5)}to the end.\n- one [link](https://x.io/a)\n- two`
  const ui = await mount($, on, paragraph)
  const button = await ui.find({ type: 'Button' })
  expect(button).toBeTruthy()
  // One dim glyph where the title would sit: it marks the box as copyable without taking a word's room.
  const mark = await ui.find({ type: 'Text', text: /^ ⧉ $/ })
  expect(mark?.props).toEqual(expect.objectContaining({ dimColor: true }))
  expect(await ui.find({ type: 'Text', text: /copy/ })).toBeFalsy()
  await $.ui.press({ plugin: 'stainedglass', key: 'copy:block-0' })
  expect(seen.copied).toEqual([paragraph])
  expect(seen.toasts).toEqual(['Copied 3 lines'])
  await ui.unmount()
})

test("a titled box's title is what copies, and it copies the markdown the box came from, heading and all", async ($, on) => {
  const seen = clipboard(on)
  const ui = await mount($, on, '## Risk\nThe apply replaces **two** nodes.\n\nPlan it first.')
  expect(await titled(ui, 'Risk')).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^ ⧉ $/ })).toBeFalsy()
  await $.ui.press({ plugin: 'stainedglass', key: 'copy:block-0' })
  expect(seen.copied).toEqual(['## Risk\nThe apply replaces **two** nodes.\n\nPlan it first.'])
  await ui.unmount()
})

const TITLE_COPIES: [string, string, string][] = [
  ['a bold label with text after it copies the whole line as written', '**Why it broke:** the cache was `cold`.\n\nMore here.', '**Why it broke:** the cache was `cold`.\n\nMore here.'],
  ['a bold-led item copies its whole line', '1. **Lead** the rest of it\n2. **Next** more', '1. **Lead** the rest of it'],
  ['an intro line copies with its list', 'Next steps:\n1. Ship it\n2. Watch `it`', 'Next steps:\n1. Ship it\n2. Watch `it`'],
  ['a decision box copies its question and options as written', 'Which **one**?\n\n1. Ship it - today\n2. Wait', 'Which **one**?\n\n1. Ship it - today\n2. Wait'],
  ['a quote leaves out the Important it is drawn with', '> Careful with **prod**.', 'Careful with **prod**.'],
]
for (const [name, text, copied] of TITLE_COPIES)
  test(name, async ($, on) => {
    const seen = clipboard(on)
    const ui = await mount($, on, text)
    await $.ui.press({ plugin: 'stainedglass', key: 'copy:block-0' })
    expect(seen.copied).toEqual([copied])
    await ui.unmount()
  })

test('a failed copy says why in its toast', async ($, on) => {
  const seen = { toasts: [] as string[] }
  on('ui.copy', () => ({ value: { isCopied: false, reason: 'no-clipboard' } }))
  on('ui.toast', (_: any, e: any) => {
    seen.toasts.push(e.text)
    return { value: undefined }
  })
  const ui = await mount($, on, 'Copy me.')
  await $.ui.press({ plugin: 'stainedglass', key: 'copy:block-0' })
  expect(seen.toasts).toEqual(['Nothing copied (no-clipboard)'])
  await ui.unmount()
})
