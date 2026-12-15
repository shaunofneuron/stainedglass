import type { Choice } from '../types'

const OPTION = /^\s*(\d+)[.)]\s+(.+)$/
const TRAILING_LINES = 2
const YES_NO = /^(should|shall|can|could|may|do|does|did|is|are|want|would|will)\b/i
const TRADEOFF = /\s+[—–-]\s+/
const RECOMMENDED = /\[(recommended|rec)\]|\(recommended\)/i
const CHOICE = /^(options|choose|pick)|\b(choices?|choose|options|decide|decision|pick one)\b/i
const SECTION_HEAD = /^\s*(\*\*[^*]{1,60}\*\*[.:]?|#{1,6}\s+.+)\s*$/

export function plain(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s*\[(recommended|rec)\]\s*/gi, ' ')
    .trim()
}

function isRecommended(raw: string, boldIsSignal: boolean): boolean {
  return (boldIsSignal && /^\*\*/.test(raw.trim())) || RECOMMENDED.test(raw)
}

const GO_AHEAD: [RegExp, string][] = [
  [/^(?:go|go ahead|good to go)\?$/i, 'go'],
  [/^proceed\?$/i, 'proceed'],
  [/^ship it\?$/i, 'ship it'],
  [/^(?:sounds? good|ok(?:ay)?|ready|shall i (?:go ahead|proceed)|ok(?:ay)? to (?:run|do|start|go ahead with|proceed with)(?: (?:these|this|them|it|all \w+))?)\?$/i, 'yes'],
]

// The word a person types to approve a plan put up with a one-line go-ahead ask, or undefined for any other question.
export function goAhead(question: string): string | undefined {
  const ask = question.trim().split(/(?<=[.!?])\s+/).pop() ?? ''
  return GO_AHEAD.find(([re]) => re.test(ask))?.[1]
}

// `source` is the question and its options as written, for a copy of the decision box.
export type Split = { before: string; question: string; options: Choice[]; after: string[]; source: string; approve?: string }

export function splitOptions(answer: string): Split | null {
  const lines = answer.split('\n')
  const at = (i: number) => lines[i] ?? ''
  let end = lines.length - 1
  while (end >= 0 && !OPTION.test(at(end))) end--
  if (end < 0) return null
  const after = lines.slice(end + 1).filter(l => l.trim())
  if (after.length > TRAILING_LINES) return null

  let start = end
  while (start > 0 && (OPTION.test(at(start - 1)) || (!at(start - 1).trim() && OPTION.test(at(start - 2))))) start--
  const rows = lines.slice(start, end + 1).filter(l => OPTION.test(l))
  if (rows.length < 2) return null

  let q = start - 1
  while (q >= 0 && !at(q).trim()) q--
  let question = q >= 0 ? plain(at(q)).replace(/:$/, '') : ''
  let trailing = after
  let askedLine: string | undefined
  let beforeEnd = Math.max(0, q)
  const yesNo = (asked: string) => YES_NO.test(asked) && !/\bor\b|\bwhich\b/i.test(asked)
  const marked = rows.some(raw => RECOMMENDED.test(raw))
  if (question.endsWith('?')) {
    if (yesNo(question) && !marked && !goAhead(question)) return null
  } else if (!CHOICE.test(question)) {
    const asked = after.findIndex(l => plain(l).endsWith('?'))
    const usable = asked >= 0 && !yesNo(plain(after[asked]!)) && !(q >= 0 && SECTION_HEAD.test(at(q)))
    if (usable) {
      question = plain(after[asked]!)
      askedLine = after[asked]
      trailing = after.filter((_, i) => i !== asked)
      beforeEnd = start
    } else if (!marked || !question) return null
  }

  const pointedAt = trailing.join(' ').match(/go with \**(\d+)/i)?.[1]
  const bolded = rows.filter(raw => /^\*\*/.test((raw.match(OPTION)?.[2] ?? '').trim())).length
  const options = rows.map((raw): Choice => {
    const [, key = '', text = ''] = raw.match(OPTION) ?? []
    const [label = '', ...rest] = plain(text).split(TRADEOFF)
    const detail = rest.join(' — ') || undefined
    return { key, label, detail, recommended: isRecommended(text, bolded === 1) || key === pointedAt || undefined }
  })
  const approve = goAhead(question)
  const source = [...lines.slice(askedLine === undefined && q >= 0 ? q : start, end + 1), ...(askedLine === undefined ? [] : [askedLine])].join('\n')
  return { before: lines.slice(0, beforeEnd).join('\n').trimEnd(), question, options, after: trailing.map(plain), source, ...(approve ? { approve } : {}) }
}
