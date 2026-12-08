export type TaskStatus = 'pending' | 'in_progress' | 'completed'
export type Task = { id: string; subject: string; activeForm?: string; status: TaskStatus; blockedBy: string[] }
export type Progress = { title: string; blocks: unknown[]; ms: number; baseline: unknown; isRepo: boolean; prs?: { number: number; title: string; url: string; status: string }[] }
export type Counts = { read: number; cmd: number; edit: number; agent: number; web: number; failed: number }
export type Finding = { title: string; tone: 'border' | 'ok' | 'warn' | 'bad' | 'ask' | 'plan' | 'find' | 'change' }
export type Turn = {
  prompt: string
  at: number
  ms?: number
  counts: Counts
  files: string[]
  agents: string[]
  commits: number
  tests?: { pass: number; fail: number }
  findings: Finding[]
  decision?: string
  prs: number[]
  branches: string[]
}
export type Choice = { key: string; label: string; detail?: string; recommended?: boolean }
// One unit of a frame: a sentence, a list item's sentence, a table row, an option or a fenced block, drawn on
// lines of its own. A table rule or the blank line between pieces has an empty source. `id` is unique in the reply.
export type ProseUnit = { id: string; source: string; drawn: unknown }
// A frame of a reply's prose as stainedglass draws it (`drawn`), its border style (`tone`), and its units.
// `id` is unique in the reply, which the site's requestId names.
export type Prose = { id: string; source: string; tone: string; drawn: unknown; units: ProseUnit[] }

declare module 'claude-code' {
  interface PluginState {
    'stainedglass': {
      tasks: Shaped<Task[]>
      progress: Shaped<Progress | null>
      arc: Shaped<Turn[]>
      prose: boolean
    }
  }
  interface PluginComponents {
    'stainedglass': {
      prose: Prose
    }
  }
}
