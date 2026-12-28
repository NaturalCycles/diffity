// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { hasVisibleText } from './markdown-html.js'

describe('hasVisibleText', () => {
  it.each([
    { name: 'nothing for an empty text', markdown: ' \n', expected: false },
    {
      name: 'nothing for the hints of a template',
      markdown: '<!-- Say why. -->\n\n<!-- Say\nhow. -->\n',
      expected: false,
    },
    { name: 'nothing for a hint without an end', markdown: '<!-- Say why.', expected: false },
    {
      name: 'nothing for addresses that nothing refers to',
      markdown: '[ci]: https://ci.example.com/',
      expected: false,
    },
    { name: 'a text beside a hint', markdown: '<!-- Say why. -->\nBecause', expected: true },
    { name: 'a comment in an indented code block', markdown: '    <!-- kept -->', expected: true },
    {
      name: 'a comment in a fenced code block',
      markdown: '```html\n<!-- kept -->\n```',
      expected: true,
    },
    {
      name: 'an image alone',
      markdown: '<img src="https://example.com/shot.png">',
      expected: true,
    },
  ])('should see $name', ({ markdown, expected }) => {
    expect(hasVisibleText(markdown)).toBe(expected)
  })
})
