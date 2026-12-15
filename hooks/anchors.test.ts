import { expect, test } from 'claude-code/testing'
import { addAnchor, anchorFrom, anchorIndex, pin, recall, search, turnsFromTranscript } from './anchors'
import type { Anchor } from './anchors'
import { recordReply, recordTool, startTurn } from './arc'

const T0 = Date.parse('2026-12-10T09:00:00Z')
const ctx = (n: number) => ({ session: 's1', branch: 'progress-inline', n })

const FOUND = `Fixed.

**Root cause**
The engine stores the row as \`stainedglass: **Progress** · …\`. The renderer looked the run up by its exact text, so it missed and drew the plain fallback.

**Still to do:**
- Re-capture docs/progress.svg`

const turnOf = (prompt: string, answer: string, edit = false) => {
  let t = startTurn([], prompt, T0)
  if (edit) t = recordTool(t, { tool: 'Edit', input: { file_path: '/r/hooks/register.tsx' } })
  return recordReply(t, answer, T0 + 60_000)[0]!
}

test('a turn with a finding becomes an anchor titled by it, with a gist of its body and a slug to say aloud', () => {
  const a = anchorFrom(turnOf('so no visualizations there?', FOUND, true), FOUND, ctx(12))!
  expect(a.id).toBe('a12')
  expect(a.title).toBe('Root cause')
  expect(a.slug).toBe('engine-stores-row-stainedglass')
  expect(a.gist).toContain('looked the run up by its exact text')
  expect(a.prompt).toBe('so no visualizations there?')
  expect(a.files).toEqual(['/r/hooks/register.tsx'])
  expect(a.todos).toEqual(['Re-capture docs/progress.svg'])
  expect(a.branch).toBe('progress-inline')
})

test('a decision asked is an anchor; small talk is not', () => {
  const asked = 'Two ways:\n\n1. Inline [recommended]\n2. Pane\n\nWhich one?'
  expect(anchorFrom(turnOf('progress?', asked), asked, ctx(1))?.title).toBe('Which one?')
  expect(anchorFrom(turnOf('thanks', 'You are welcome.'), 'You are welcome.', ctx(2))).toBeNull()
})

test('the record keeps one anchor per turn, newest last, capped', () => {
  const a = anchorFrom(turnOf('x', FOUND), FOUND, ctx(1))!
  let r: Anchor[] = []
  r = addAnchor(r, a)
  r = addAnchor(r, a)
  expect(r).toHaveLength(1)
  for (let i = 0; i < 400; i++) r = addAnchor(r, { ...a, id: `a${i + 2}`, at: a.at + i + 1, gist: `gist ${i}` })
  expect(r.length).toBeLessThanOrEqual(300)
  expect(r.at(-1)!.id).toBe('a401')
})

test('search ranks anchors by the words they share with the query, across title, gist, prompt and files', () => {
  const r = [
    anchorFrom(turnOf('fix the gauge colour', '**Fixed**\nThe gauge was cyan when full.', true), '**Fixed**\nThe gauge was cyan when full.', ctx(1))!,
    anchorFrom(turnOf('so no visualizations there?', FOUND, true), FOUND, ctx(2))!,
  ]
  expect(search(r, 'why did progress draw plain text').map(a => a.id)).toEqual(['a2'])
  expect(search(r, 'cyan gauge').map(a => a.id)).toEqual(['a1'])
  expect(search(r, 'register.tsx').map(a => a.id).sort()).toEqual(['a1', 'a2'])
})

test('recall by id gives the full reply; by query a short list; with nothing the latest', () => {
  const r = [anchorFrom(turnOf('so no visualizations there?', FOUND, true), FOUND, ctx(7))!]
  expect(recall(r, { id: 'a7' })).toContain('The renderer looked the run up by its exact text')
  expect(recall(r, { id: 'a7' })).toContain('progress-inline')
  expect(recall(r, { query: 'exact text lookup' })).toMatch(/^a7 /m)
  expect(recall(r, {})).toMatch(/^a7 /m)
  expect(recall(r, { id: 'a99' })).toContain('No anchor a99')
})

test('the prompt index is short: the latest anchors, one line each, with how to fetch one', () => {
  const r = Array.from({ length: 40 }, (_, i) => ({ ...anchorFrom(turnOf('x', FOUND), FOUND, ctx(i + 1))!, at: T0 + i }))
  const text = anchorIndex(r)
  expect(text).toMatch(/^a40 /m)
  expect(text).not.toMatch(/^a1 /m)
  expect(text.split('\n').length).toBeLessThan(25)
  expect(anchorIndex([])).toBe('')
})

const line = (o: unknown) => JSON.stringify(o)
const JSONL = [
  line({ type: 'mode' }),
  line({ type: 'user', timestamp: '2026-12-09T10:00:00Z', gitBranch: 'main', message: { content: 'so no visualizations there?' } }),
  line({ type: 'assistant', timestamp: '2026-12-09T10:00:05Z', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: '/r/a.ts' } }] } }),
  line({ type: 'user', timestamp: '2026-12-09T10:00:06Z', message: { content: [{ type: 'tool_result', content: 'ok' }] } }),
  line({ type: 'assistant', timestamp: '2026-12-09T10:00:09Z', message: { content: [{ type: 'text', text: FOUND }] } }),
  line({ type: 'user', timestamp: '2026-12-09T10:01:00Z', isSidechain: true, message: { content: 'agent prompt' } }),
  line({ type: 'user', timestamp: '2026-12-09T10:02:00Z', isMeta: true, message: { content: 'meta' } }),
  'not json',
].join('\n')

test('a past transcript reads back as its turns: each prompt, its last reply, when, and the files it edited', () => {
  const turns = turnsFromTranscript(JSONL)
  expect(turns).toHaveLength(1)
  expect(turns[0]!.prompt).toBe('so no visualizations there?')
  expect(turns[0]!.answer).toBe(FOUND)
  expect(turns[0]!.branch).toBe('main')
  expect(turns[0]!.turn.files).toEqual(['/r/a.ts'])
})

test('a slug never starts with a dash or a bare number, and a long question is cut short as a title', () => {
  const answer = '- The model reads text tokens, never pixels.\n\nShould I go ahead and push the branch, open the PR, regenerate the README screenshots and bump the version to 0.14.0 for this release?'
  const a = anchorFrom(turnOf('x', answer), answer, ctx(1))!
  expect(a.slug).toBe('model-reads-text-tokens')
  expect(a.title.length).toBeLessThanOrEqual(90)
  expect(a.title.endsWith('…')).toBe(true)
})

test('a commit turn is titled by what its reply says, not a one-word prompt', () => {
  let t = startTurn([], 'Go', T0)
  t = recordTool(t, { tool: 'Bash', input: { command: 'git commit -qm "x"' } })
  const answer = 'Committed the shading as 863ca2b on shading; 144 tests pass.\n\nMore.'
  const a = anchorFrom(recordReply(t, answer, T0 + 1)[0]!, answer, ctx(1))!
  expect(a.title).toBe('Committed the shading as 863ca2b on shading; 144 tests pass.')
})

test('the same reply kept twice, as an eval run repeats it, is one anchor', () => {
  const a = anchorFrom(turnOf('x', FOUND), FOUND, ctx(1))!
  const r = addAnchor(addAnchor([], a), { ...a, id: 'a2', session: 's2', at: a.at + 5 })
  expect(r.map(x => x.id)).toEqual(['a1'])
})

test('search reaches into the whole reply, below what title and gist match', () => {
  const deep = 'Fixed. Run it again.\n\nThe engine prefixes the stored row with the plugin name, so the exact lookup missed.\n\nWant me to push it?'
  const r = [
    anchorFrom(turnOf('x', '**Found**\nA prefix on the gauge label.', true), '**Found**\nA prefix on the gauge label.', ctx(1))!,
    { ...anchorFrom(turnOf('so no visualizations there?', deep), deep, ctx(2))!, title: 'so no visualizations there?' },
  ]
  expect(search(r, 'engine prefixes stored row lookup')[0]!.id).toBe('a2')
})

test('each index line carries a short gist after the title, so the list says what each turn was about', () => {
  const text = anchorIndex([anchorFrom(turnOf('x', FOUND), FOUND, ctx(3))!])
  expect(text).toMatch(/^a3 \S+ \S+ — Root cause: The engine stores the row/m)
  expect(text.split('\n').at(-1)!.length).toBeLessThanOrEqual(200)
  let t = startTurn([], 'Go', T0)
  t = recordTool(t, { tool: 'Bash', input: { command: 'git commit -qm "x"' } })
  const answer = 'Committed it as 863ca2b. Tests pass.'
  const line = anchorIndex([anchorFrom(recordReply(t, answer, T0 + 1)[0]!, answer, ctx(4))!]).split('\n').at(-1)!
  expect(line).toMatch(/ — Committed it as 863ca2b\. Tests pass\.$/)
})

test('a search that shares only one word with a longer query finds nothing, rather than an unrelated turn', () => {
  const r = [anchorFrom(turnOf('x', FOUND), FOUND, ctx(1))!]
  expect(search(r, 'plain reply frame colour yellow')).toEqual([])
  expect(search(r, 'renderer')).toHaveLength(1)
})

test('an anchor keeps the whole message that asked for it, since the why is often past its first line', () => {
  const asked = 'Not sure about the progress pane.\nThe turn by turn piece is not really all that useful.'
  const a = anchorFrom(startTurn([], asked, T0).length ? recordReply(startTurn([], asked, T0), FOUND, T0 + 1)[0]! : null!, FOUND, ctx(1))!
  expect(a.prompt).toBe('Not sure about the progress pane.')
  expect(a.asked).toBe(asked)
  expect(recall([a], { id: 'a1' })).toContain('The turn by turn piece is not really all that useful.')
  expect(search([a], 'turn by turn useful').map(x => x.id)).toEqual(['a1'])
})

const PINNED = { decision: 'Where should progress draw?', answer: 'inline under the command', why: 'the pane popped up every time and took focus' }
const pinAt = (n: number) => ({ session: 's1', branch: 'anchors-opt-in', at: T0 + n * 1e6, prompt: 'go with 1, the pane pops up every time', files: [], prs: [] })
const ASKED = 'Two ways:\n\n1. Inline [recommended]\n2. Pane\n\nWhich one?'

test('a decision Claude keeps is an anchor with the answer and why, found by search, ranked first and shown with its answer', () => {
  const f = anchorFrom(turnOf('x', FOUND), FOUND, ctx(1))!
  const { record, id } = pin([f], PINNED, pinAt(1))
  expect(id).toBe('a2')
  expect(record.find(r => r.id === 'a2')).toMatchObject({ source: 'claude', decision: 'Where should progress draw?', decided: 'inline under the command', why: 'the pane popped up every time and took focus', branch: 'anchors-opt-in' })
  expect(recall(record, { id: 'a2' })).toMatch(/answered: inline under the command\nwhy: the pane popped up/)
  expect(recall(record, { query: 'pane focus' })).toMatch(/^a2 /)
  expect(anchorIndex(record).split('\n')[1]).toMatch(/^a2 .*Where should progress draw\?.* → "inline under the command"$/)
  const guessed = { ...anchorFrom(turnOf('progress?', 'The pane popped up.\n\nShould it?'), 'The pane popped up.\n\nShould it?', ctx(9))!, at: T0 + 9e6 }
  expect(search([...record, guessed], 'pane').map(a => a.id)).toEqual(['a2', 'a9'])
})

test('a decision Claude keeps for the question it just asked takes that anchor\'s place and id, in that session only', () => {
  const asked = anchorFrom(turnOf('progress?', ASKED), ASKED, ctx(1))!
  const { record, id } = pin([asked], PINNED, { ...pinAt(1), asked: asked.at })
  expect(id).toBe('a1')
  expect(record).toHaveLength(1)
  expect(record[0]).toMatchObject({ source: 'claude', decided: 'inline under the command' })
  expect(record[0]!.text).toContain('Which one?')
  expect(pin([asked], PINNED, { ...pinAt(1), session: 's2', asked: asked.at }).record).toHaveLength(2)
})
