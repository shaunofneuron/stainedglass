import { expect, test } from 'claude-code/testing'

const engine = (on: any) => on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'You are Claude Code.', scope: 'shared' }] }))
const compose = async ($: any, surfaces: string[]) => ((await $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces, tools: [], outputStyle: null, traits: [] })) as any).sections

test('where replies draw in the terminal, the prompt asks for one highlighter mark, on the action asked of the user', async ($, on) => {
  engine(on)
  const sections = await compose($, ['terminal'])
  const ours = sections.find((s: any) => s.id === 'stainedglass:highlight')
  expect(ours.scope).toBe('session')
  expect(ours.text).toMatch(/==push it==/)
  expect(ours.text).not.toMatch(/==isn't pushed==/)
  expect(ours.text).toMatch(/at most once/i)
  expect(sections[0].id).toBe('intro')
})

test('where nothing draws in the terminal, the prompt is left as it was', async ($, on) => {
  engine(on)
  expect((await compose($, [])).map((s: any) => s.id)).toEqual(['intro'])
})
