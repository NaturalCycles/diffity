import { describe, it, expect } from 'vitest'
import type { FlowItemKind } from './flow-items.js'
import { moveSection } from './flow-section-order.js'

describe('moveSection', () => {
  const all: FlowItemKind[] = ['finding', 'decision', 'interface']

  it.each([
    ['down one', all, all, 'finding', 1, ['decision', 'finding', 'interface']],
    ['to the end', all, all, 'finding', 2, ['decision', 'interface', 'finding']],
    ['to the start', all, all, 'interface', 0, ['interface', 'finding', 'decision']],
    ['nowhere', all, all, 'decision', 1, all],
    ['past the end, to the end', all, all, 'finding', 9, ['decision', 'interface', 'finding']],
    [
      'around a hidden section, which keeps its index',
      all,
      ['finding', 'interface'],
      'finding',
      1,
      ['interface', 'decision', 'finding'],
    ],
    [
      'with the hidden section first',
      all,
      ['decision', 'interface'],
      'interface',
      0,
      ['finding', 'interface', 'decision'],
    ],
    [
      'a section that is not shown, which changes nothing',
      all,
      ['finding', 'decision'],
      'interface',
      0,
      all,
    ],
  ] satisfies [string, FlowItemKind[], FlowItemKind[], FlowItemKind, number, FlowItemKind[]][])(
    'moves a section %s',
    (...row) => {
      const [, order, shown, kind, to, expected] = row
      expect(moveSection(order, shown, kind, to)).toEqual(expected)
    },
  )
})
