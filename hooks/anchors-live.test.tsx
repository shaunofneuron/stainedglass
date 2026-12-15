import { expect, test } from 'claude-code/testing'

const FOUND = `Fixed.

**Root cause**
The renderer looked the run up by its exact text, so it missed the prefixed row.`

const OLD = [
  { type: 'user', timestamp: '2026-12-09T10:00:00Z', gitBranch: 'main', message: { content: 'so no visualizations there?' } },
  { type: 'assistant', timestamp: '2026-12-09T10:00:09Z', message: { content: [{ type: 'text', text: FOUND }] } },
].map(l => JSON.stringify(l)).join('\n')

const host = (on: any, store = new Map<string, unknown>(), reads: string[] = [], fs: { list?: any; read?: any } = {}, tools: Record<string, string> = {}) => {
  let now = Date.parse('2026-12-10T12:00:00Z')
  on('clock.now', () => ({ value: (now += 61_000) }))
  on('tool.register', (_: any, e: any) => ((tools[e.name] = e.description), { value: {} }))
  on('command.register', () => ({ value: {} }))
  on('session.cwd', () => ({ value: '/r' }))
  on('session.id', () => ({ value: 's-now' }))
  on('session.info', () => ({ value: { transcriptPath: '/t/s-now.jsonl' } }))
  on('store.get', (_: any, e: any) => ({ value: store.get(e.key) }))
  on('store.set', (_: any, e: any) => (store.set(e.key, e.value), { value: undefined }))
  on('fs.list', fs.list ?? ((_: any, e: any) => ({ value: e.path === '/t' ? [{ name: 's-old.jsonl', kind: 'file', size: 0 }, { name: 's-now.jsonl', kind: 'file', size: 0 }] : [] })))
  on('fs.read', fs.read ?? ((_: any, e: any) => (reads.push(e.path), e.path === '/t/s-old.jsonl' ? { value: OLD } : { deny: 'ENOENT' })))
  on('process.run', (_: any, e: any) => {
    const cmd = e.argv.join(' ')
    if (cmd === 'git rev-parse --show-toplevel') return { value: { exitCode: 0, stdout: '/r\n', stderr: '' } }
    if (cmd.startsWith('git rev-parse --abbrev-ref')) return { value: { exitCode: 0, stdout: 'shading\n', stderr: '' } }
    return { value: { exitCode: 1, stdout: '', stderr: '' } }
  })
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  on('store.delete', (_: any, e: any) => (store.delete(e.key), { value: { isDeleted: true, version: 0 } }))
  return { store, reads }
}

const ON = { options: { anchors: true } }
const start = ($: any) => $.session.start({ cwd: '/r', surface: 'terminal', isInteractive: true })
const recall = async ($: any, input: Record<string, unknown>) => ((await $.tool.call({ tool: 'mcp__stainedglass__recall', ...input } as never)) as any).result as string

test('the first session in a repo backfills anchors from its earlier transcripts, not its own, and lists the latest in the recall tool', ON, async ($, on) => {
  const tools: Record<string, string> = {}
  const { store, reads } = host(on, new Map([['anchors:/r', [{ id: 'a1' }]]]), [], {}, tools)
  await start($)
  expect(reads).toEqual(['/t/s-old.jsonl'])
  expect((store.get('anchors-7:/r') as any).anchors.map((a: any) => [a.id, a.title, a.session])).toEqual([['a1', 'Root cause', 's-old']])
  expect(store.has('anchors:/r')).toBe(false)
  expect(tools.recall).toMatch(/^a1 2026-12-09 /m)
  expect(await recall($, { id: 'a1' })).toContain('looked the run up by its exact text')
  expect(await recall($, { query: 'renderer prefixed row' })).toMatch(/^a1 /)
})

test('a later session reads the kept record and does not re-read transcripts', ON, async ($, on) => {
  const store = new Map<string, unknown>([['anchors-7:/r', { anchors: [], seen: { 's-old.jsonl': 0 } }]])
  const tools: Record<string, string> = {}
  const { reads } = host(on, store, [], {}, tools)
  await start($)
  expect(reads).toEqual([])
  expect(tools.recall).not.toMatch(/^a\d+ /m)
})

test('a turn that finds something becomes the next anchor and its reply carries the chip', ON, async ($, on) => {
  host(on)
  await start($)
  const answer = '**Found**\nThe gauge turned cyan because max was zero.'
  await ($ as any).turn.start({ text: 'why is the gauge cyan?', turnId: 'u1' })
  await ($ as any).turn.complete({ turnId: 'u1', reason: 'answer', durationMs: 1, isAborted: false, answer })
  expect(await recall($, { id: 'a2' })).toContain('max was zero')
  expect(await recall($, { id: 'a2' })).toContain('shading')
  const ui = await $.ui.mount({ plugin: 'stainedglass', surface: 'terminal', component: 'AssistantMessage', requestId: 'r1', viewport: { columns: 100, rows: 40 }, props: { text: answer, isFirstOfReply: true } } as never)
  const texts = (await ui.findAll({ type: 'Text' })).map((t: any) => t.text).join('\n')
  expect(texts).toMatch(/◆ a2 · gauge-turned-cyan-because/)
  await ui.unmount()
})

test('a transcript over the 4 MiB read limit, counted with its escapes, is read in line-aligned ranges, so its turns are not lost', ON, async ($, on) => {
  const store = new Map<string, unknown>()
  const filler = JSON.stringify({ type: 'mode', pad: 'é'.repeat(50), quoted: '"x"'.repeat(20) })
  const big = [...Array.from({ length: 30_000 }, () => filler), OLD, ...Array.from({ length: 30_000 }, () => filler)].join('\n')
  const bytes = new TextEncoder().encode(big)
  const LIMIT = 4 * 1024 * 1024
  host(on, store, [], {
    list: (_: any, e: any) => ({ value: e.path === '/t' ? [{ name: 's-big.jsonl', kind: 'file', size: bytes.length }] : [] }),
    read: (_: any, e: any) => {
    if (e.path !== '/t/s-big.jsonl') return { deny: 'ENOENT' }
    const offset = e.offset ?? 0
    const length = e.length ?? bytes.length - offset
    const text = new TextDecoder().decode(bytes.slice(offset, offset + length))
    // The cap is on the answer as it crosses into the plugin, escapes and all, not on the file's bytes.
    if (JSON.stringify(text).length > LIMIT) return { deny: 'over the limit' }
    return { value: text }
    },
  })
  await start($)
  expect((store.get('anchors-7:/r') as any).anchors.map((a: any) => a.title)).toEqual(['Root cause'])
})

const session = (prompt: string, title: string, at: string) =>
  [
    { type: 'user', timestamp: at, message: { content: prompt } },
    { type: 'assistant', timestamp: at, message: { content: [{ type: 'text', text: `**${title}**\nBody of ${title}.` }] } },
  ].map(l => JSON.stringify(l)).join('\n')

test('session start reads the newest transcripts first within its budget, and recall reads the rest before answering', ON, async ($, on) => {
  const files: Record<string, { text: string; mtimeMs: number }> = {
    's-a.jsonl': { text: session('first?', 'Found alpha', '2026-12-01T10:00:00Z'), mtimeMs: 1 },
    's-b.jsonl': { text: session('second?', 'Found beta', '2026-12-02T10:00:00Z'), mtimeMs: 2 },
  }
  const store = new Map<string, unknown>()
  const tools: Record<string, string> = {}
  host(on, store, [], {
    list: (_: any, e: any) => ({ value: e.path === '/t' ? Object.entries(files).map(([name, f]) => ({ name, kind: 'file', size: f.text.length, mtimeMs: f.mtimeMs })) : [] }),
    read: (_: any, e: any) => (files[e.path.slice(3)] ? { value: files[e.path.slice(3)]!.text } : { deny: 'ENOENT' }),
  }, tools)
  await start($)
  expect(tools.recall).toContain('Found beta')
  expect(tools.recall).not.toContain('Found alpha')
  expect(await recall($, { query: 'alpha body' })).toContain('Found alpha')
})

test('a transcript seen at the same size is not read again; one that grew adds only its new turns, and ids hold', ON, async ($, on) => {
  const files: Record<string, string> = { 's-a.jsonl': session('first?', 'Found alpha', '2026-12-01T10:00:00Z') }
  const store = new Map<string, unknown>()
  const reads: string[] = []
  host(on, store, reads, {
    list: (_: any, e: any) => ({ value: e.path === '/t' ? Object.entries(files).map(([name, text]) => ({ name, kind: 'file', size: text.length, mtimeMs: 1 })) : [] }),
    read: (_: any, e: any) => (reads.push(e.path), files[e.path.slice(3)] ? { value: files[e.path.slice(3)] } : { deny: 'ENOENT' }),
  })
  await start($)
  await recall($, {})
  expect(reads).toEqual(['/t/s-a.jsonl'])
  files['s-a.jsonl'] += '\n' + session('third?', 'Found gamma', '2026-12-03T10:00:00Z')
  expect(await recall($, { id: 'a1' })).toContain('Found alpha')
  expect(await recall($, { id: 'a2' })).toContain('Found gamma')
  expect(reads).toEqual(['/t/s-a.jsonl', '/t/s-a.jsonl'])
  expect((store.get('anchors-7:/r') as any).anchors.map((a: any) => a.id)).toEqual(['a1', 'a2'])
})

test('with anchors left off, as by default, nothing is read or kept and there is no recall tool', async ($, on) => {
  const tools: Record<string, string> = {}
  const { store, reads } = host(on, new Map(), [], {}, tools)
  await start($)
  await ($ as any).turn.start({ text: 'why is the gauge cyan?', turnId: 'u1' })
  await ($ as any).turn.complete({ turnId: 'u1', reason: 'answer', durationMs: 1, isAborted: false, answer: '**Found**\nThe gauge turned cyan because max was zero.' })
  expect(reads).toEqual([])
  expect([...store.keys()].filter(k => k.startsWith('anchors'))).toEqual([])
  expect(Object.keys(tools)).toContain('show')
  expect(Object.keys(tools)).not.toContain('recall')
  expect(Object.keys(tools)).not.toContain('anchor')
})

const ASKED = 'Two ways:\n\n1. Inline [recommended]\n2. Pane\n\nWhich one?'

test('Claude keeps a settled decision with the anchor tool, in place of the question it asked, and recall gives the answer and why', ON, async ($, on) => {
  const tools: Record<string, string> = {}
  const { store } = host(on, new Map(), [], {}, tools)
  await start($)
  expect(tools.anchor).toMatch(/own words/)
  await ($ as any).turn.start({ text: 'progress?', turnId: 'u1' })
  await ($ as any).turn.complete({ turnId: 'u1', reason: 'answer', durationMs: 1, isAborted: false, answer: ASKED })
  await ($ as any).turn.start({ text: 'go with 1, the pane pops up every time', turnId: 'u2' })
  const kept = (await $.tool.call({ tool: 'mcp__stainedglass__anchor', decision: 'Where should progress draw?', answer: 'inline under the command', why: 'the pane took focus every time' } as never)) as any
  expect(kept.result).toBe('Kept as a2.')
  expect((store.get('anchors-7:/r') as any).anchors.map((a: any) => [a.id, a.source ?? null])).toEqual([['a1', null], ['a2', 'claude']])
  expect(await recall($, { id: 'a2' })).toContain('why: the pane took focus every time')
})
