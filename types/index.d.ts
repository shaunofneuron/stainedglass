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

declare module 'claude-code' {
  interface PluginState {
    'stainedglass': {
      tasks: Shaped<Task[]>
      progress: Shaped<Progress | null>
      arc: Shaped<Turn[]>
    }
  }
}
