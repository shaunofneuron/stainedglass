import { TEXT_PROPS } from './draw'
import type { Style } from './draw'

export type Part = 'color' | 'backgroundColor'
export type Role = { style: Style; label: string; part: Part }
export type Colours = Partial<Record<Style, string>>

export const GROUPS: { title: string; roles: Role[] }[] = [
  {
    title: 'Frames',
    roles: [
      { style: 'find', label: 'findings', part: 'color' },
      { style: 'change', label: 'changes', part: 'color' },
      { style: 'risk', label: 'risks', part: 'color' },
      { style: 'bad', label: 'danger', part: 'color' },
      { style: 'plan', label: 'plans', part: 'color' },
      { style: 'ok', label: 'done', part: 'color' },
      { style: 'decision', label: 'questions', part: 'color' },
      { style: 'frame', label: 'other', part: 'color' },
    ],
  },
  {
    title: 'Inline',
    roles: [
      { style: 'code', label: 'code', part: 'color' },
      { style: 'path', label: 'paths', part: 'color' },
      { style: 'count', label: 'numbers', part: 'color' },
      { style: 'lead', label: 'lead-ins', part: 'color' },
      { style: 'link', label: 'links', part: 'color' },
      { style: 'bullet', label: 'bullets', part: 'color' },
    ],
  },
  {
    title: 'Shading',
    roles: [
      { style: 'mark', label: 'highlighter', part: 'backgroundColor' },
      { style: 'reply', label: 'reply chip', part: 'backgroundColor' },
    ],
  },
]

export const ROLES = GROUPS.flatMap(g => g.roles)

const NAMES = ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'gray']
const HEXES = ['#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#e5a04b', '#b8a557']
export const PALETTE = [...NAMES.flatMap(n => (n === 'gray' ? [n] : [n, `${n}Bright`])), ...HEXES]

const DEFAULTS = Object.fromEntries(ROLES.map(r => [r.style, { ...TEXT_PROPS[r.style] }])) as Record<Style, (typeof TEXT_PROPS)[Style]>

export const defaultOf = (r: Role) => DEFAULTS[r.style]![r.part]!

// Each role's colour, with the picks laid over the defaults; TEXT_PROPS is what every drawing reads.
export function applyColours(picked: Colours) {
  for (const r of ROLES) TEXT_PROPS[r.style] = { ...DEFAULTS[r.style], ...(picked[r.style] ? { [r.part]: picked[r.style] } : {}) }
}

export const choicesFor = (r: Role, current: string) => [...new Set([defaultOf(r), ...PALETTE, current])]

// The colour a step left (-1) or right (+1) from the current one lands on, wrapping at the ends.
export function stepColour(r: Role, current: string, by: number) {
  const list = choicesFor(r, current)
  return list[(list.indexOf(current) + by + list.length) % list.length]!
}

// The configure pane's rows, top to bottom, by element key.
export const STOPS = [...ROLES.map(r => `colour:${r.style}`), 'anchors', 'highlight', 'reset', 'done']
const STEPPED = new Set(STOPS.filter(k => k !== 'reset' && k !== 'done'))

// What an arrow key does in the pane: move the focus to another row, or step the focused row's value.
export function arrow(focused: string | undefined, key: string): { focus: string } | { step: number } | null {
  const at = focused ? STOPS.indexOf(focused) : -1
  if (key === 'up' || key === 'down') return { focus: STOPS[at < 0 ? 0 : Math.min(STOPS.length - 1, Math.max(0, at + (key === 'down' ? 1 : -1)))]! }
  if ((key === 'left' || key === 'right') && focused && STEPPED.has(focused)) return { step: key === 'right' ? 1 : -1 }
  return null
}
