export type TaskStatus = 'pending' | 'in_progress' | 'completed'
export type Task = { id: string; subject: string; activeForm?: string; status: TaskStatus; blockedBy: string[] }
export type Progress = { rows: unknown[]; ms: number }
export type Counts = { read: number; cmd: number; edit: number; agent: number; web: number; failed: number }
export type Finding = { title: string; tone: 'border' | 'ok' | 'warn' | 'bad' | 'ask' | 'plan' | 'find' | 'change' }
export type Turn = {
  prompt: string
  asked?: string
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
  todos?: string[]
}
// A turn worth coming back to, kept per repo across sessions: `id` is aN, numbered in order.
export type Anchor = {
  id: string
  slug: string
  title: string
  gist: string
  prompt: string
  asked?: string
  at: number
  session: string
  branch?: string
  files: string[]
  prs: number[]
  todos?: string[]
  decision?: string
  decided?: string
  why?: string
  source?: 'claude'
  text: string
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
      progress: Shaped<Record<string, Progress>>
      arc: Shaped<Turn[]>
      prose: boolean
      anchorOf: Record<string, string>
      colours: Record<string, string>
      draft: Record<string, string>
      switches: { anchors: boolean; highlight: boolean }
    }
  }
  interface PluginComponents {
    'stainedglass': {
      prose: Prose
    }
  }
}
