import { expect, test } from 'claude-code/testing'
import { arcBlocks, lead, recordReply, recordTool, sessionRefs, startTurn } from './arc'
import { block, width } from './draw'
import type { Turn } from './arc'

const T0 = Date.parse('2026-12-07T09:00:00Z')

function investigation(): Turn[] {
  let t: Turn[] = []
  t = startTurn(t, 'why did the staging restart 504 after the config change?\nmore detail', T0)
  t = recordTool(t, { tool: 'Read', input: { file_path: '/x/a.log' } })
  t = recordTool(t, { tool: 'Grep', input: {} })
  t = recordTool(t, { tool: 'Bash', input: { command: 'kubectl get pods' }, isError: true })
  t = recordTool(t, { tool: 'Agent', input: { description: 'Survey proxy logs' } })
  t = recordTool(t, { tool: 'WebSearch', input: {} })
  t = recordReply(t, '**Root cause**\nPods never restarted.\n\n**Not verified**\nVPN was down.', T0 + 5 * 60_000)
  t = startTurn(t, 'ok what next', T0 + 6 * 60_000)
  t = recordReply(t, 'Either cause leads to the same next step:\n\n1. Run pod-age [recommended]\n2. Restart again', T0 + 8 * 60_000)
  return t
}

test('a turn records its prompt, what its tools did, and what its reply found or asked', () => {
  const [first, second] = investigation()
  expect(first!.prompt).toBe('why did the staging restart 504 after the config change?')
  expect(first!.counts).toEqual({ read: 2, cmd: 1, edit: 0, agent: 1, web: 1, failed: 1 })
  expect(first!.agents).toEqual(['Survey proxy logs'])
  expect(first!.findings).toEqual([{ title: 'Root cause', tone: 'find' }, { title: 'Not verified', tone: 'warn' }])
  expect(first!.ms).toBe(5 * 60_000)
  expect(second!.decision).toBe('Either cause leads to the same next step')
})

test('edits and test runs are counted with the files they touched', () => {
  let t = startTurn([], 'fix the gauge colour', T0)
  t = recordTool(t, { tool: 'Edit', input: { file_path: '/r/hooks/draw.ts' } })
  t = recordTool(t, { tool: 'Write', input: { file_path: '/r/hooks/draw.test.ts' } })
  t = recordTool(t, { tool: 'Edit', input: { file_path: '/r/hooks/draw.ts' } })
  t = recordTool(t, { tool: 'Bash', input: { command: 'claude plugin test .' }, tests: { pass: 101, fail: 0 } })
  expect(t[0]!.files).toEqual(['/r/hooks/draw.ts', '/r/hooks/draw.test.ts'])
  expect(t[0]!.counts.edit).toBe(3)
  expect(t[0]!.tests).toEqual({ pass: 101, fail: 0 })
})

test('edits or commits make the project lead; reading, running and researching make the arc lead', () => {
  expect(lead(investigation())).toBe('arc')
  let t = startTurn([], 'ship it', T0)
  t = recordTool(t, { tool: 'Edit', input: { file_path: '/r/a.ts' } })
  expect(lead(t)).toBe('project')
  let c = startTurn([], 'commit', T0)
  c = recordTool(c, { tool: 'Bash', input: { command: 'git commit -qm "x"' } })
  expect(lead(c)).toBe('project')
})

test('the arc strip marks each stage the session reached and what it is waiting on', () => {
  const blocks = arcBlocks(investigation(), T0 + 10 * 60_000, 'full') as any[]
  const strip = blocks.find(b => b.type === 'phases')
  expect(strip.steps.map((s: any) => [s.name, s.status])).toEqual([
    ['Asked', 'complete'],
    ['Found', 'complete'],
    ['Changed', 'locked'],
    ['Verified', 'locked'],
    ['Waiting on you', 'current'],
  ])
  const text = JSON.stringify(blocks)
  expect(text).toContain('{find:●} Root cause')
  expect(text).toContain('{risk:●} Not verified')
  const drawn = block(blocks.find(b => b.title === 'Findings'), 80).map(l => l.map(seg => seg.text).join('')).join('\n')
  expect(drawn).not.toContain('{')
  expect(text).toContain('Survey proxy logs')
  expect(text).toContain('Either cause leads to the same next step')
  expect(blocks[0].title).toMatch(/^Session · 2 turns · 10m$/)
})

test('the compact arc is a strip and the last turns only', () => {
  const blocks = arcBlocks(investigation(), T0 + 10 * 60_000, 'compact') as any[]
  expect(blocks.map(b => b.type)).toEqual(['phases', 'table'])
})

test('a pasted prompt is recorded by its text, not its paste wrapper', () => {
  const [t] = startTurn([], '<pasted_content id="3994">\nReply with exactly the following markdown\nmore\n</pasted_content>', T0)
  expect(t!.prompt).toBe('Reply with exactly the following markdown')
})

test('the turn table fits a narrow pane by shortening what was asked', () => {
  const blocks = arcBlocks(investigation(), T0 + 10 * 60_000, 'compact', 60) as any[]
  const table = blocks.find(b => b.type === 'table')
  const lines = block(table, 60)
  expect(Math.max(...lines.map(width))).toBeLessThanOrEqual(60)
})

test('a turn started by a background agent or task reporting back is labelled as that, not by its raw tag', () => {
  const [a, b] = startTurn(startTurn([], '<agent-message from="Survey decision-box tests">\nThe tests cover…\n</agent-message>', T0), '<task-notification>\n<task-id>b1</task-id>\n</task-notification>', T0)
  expect(a!.prompt).toBe('↳ agent message')
  expect(b!.prompt).toBe('↳ task notification')
})

test('a turn records the pull requests and branches it touched', () => {
  let t = startTurn([], 'can you check #317 and https://github.com/o/r/pull/331 for me', T0)
  t = recordTool(t, { tool: 'Bash', input: { command: 'gh pr view 340 --json state' } })
  t = recordTool(t, { tool: 'Bash', input: { command: 'gh pr create --title x' }, output: 'https://github.com/o/r/pull/345\n' })
  t = recordTool(t, { tool: 'Bash', input: { command: 'git push -u origin fix-gauges' } })
  t = recordReply(t, 'Merged #350; #12 is not a PR I touched? It is.', T0 + 1000)
  expect(t[0]!.prs).toEqual([317, 331, 340, 345, 350, 12])
  expect(t[0]!.branches).toEqual(['fix-gauges'])
})

test('the session refs gather every turn\'s pull requests and branches once', () => {
  let t = startTurn([], 'look at #317', T0)
  t = startTurn(t, 'and #317 again, then #318', T0 + 1)
  t = recordTool(t, { tool: 'Bash', input: { command: 'git push origin HEAD:feat-a' } })
  expect(sessionRefs(t)).toEqual({ prs: [317, 318], branches: ['feat-a'] })
})
