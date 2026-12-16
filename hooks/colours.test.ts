import { expect, test } from 'claude-code/testing'
import { arrow, ROLES, stepColour, STOPS } from './colours'

const role = (style: string) => ROLES.find(r => r.style === style)!

test('up and down move between the pane rows, stopping at the ends; with nothing focused they start at the top', () => {
  expect(arrow('colour:find', 'down')).toEqual({ focus: 'colour:change' })
  expect(arrow('colour:change', 'up')).toEqual({ focus: 'colour:find' })
  expect(arrow('colour:find', 'up')).toEqual({ focus: 'colour:find' })
  expect(arrow('done', 'down')).toEqual({ focus: 'done' })
  expect(arrow(undefined, 'down')).toEqual({ focus: STOPS[0] })
  expect(arrow('highlight', 'down')).toEqual({ focus: 'reset' })
})

test('left and right change the focused row; other keys and the buttons are left to the pane', () => {
  expect(arrow('colour:find', 'right')).toEqual({ step: 1 })
  expect(arrow('anchors', 'left')).toEqual({ step: -1 })
  expect(arrow('reset', 'right')).toBeNull()
  expect(arrow('colour:find', 'return')).toBeNull()
  expect(arrow(undefined, 'right')).toBeNull()
})

test('a colour steps through the default and the palette, wrapping at both ends', () => {
  expect(stepColour(role('change'), '#c678dd', 1)).toBe('red')
  expect(stepColour(role('change'), 'red', -1)).toBe('#c678dd')
  expect(stepColour(role('find'), 'blueBright', -1)).toBe('#b8a557')
  expect(stepColour(role('find'), '#b8a557', 1)).toBe('blueBright')
})
