// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MarkdownContent } from './markdown-content.js'

const SHOT = 'https://github.com/user-attachments/assets/shot'

afterEach(cleanup)

describe('HTML and images in Markdown', () => {
  it.each([
    {
      name: 'leave out a comment on lines of its own',
      content: 'Why\n\n<!-- Say why.\nIn a few lines. -->\n\nBecause',
      text: 'Why Because',
    },
    {
      name: 'leave out a comment within a line',
      content: 'Fixes it <!-- the issue --> now',
      text: 'Fixes it now',
    },
    {
      name: 'show other HTML as its source',
      content: '<details>Long</details>',
      text: '<details>Long</details>',
    },
    {
      name: 'show a comment in code',
      content: '`<!-- kept -->`',
      text: '<!-- kept -->',
    },
    {
      name: 'link to an image',
      content: `Before ![the cart](${SHOT})`,
      text: 'Before Image: the cart',
      href: SHOT,
    },
    {
      name: 'link to an image written as HTML',
      content: `<img width="300" alt="the cart" src="${SHOT}" />`,
      text: 'Image: the cart',
      href: SHOT,
    },
    {
      name: 'name an image of the repository without a link',
      content: '![the cart](docs/cart.png)',
      text: 'Image: the cart',
    },
    {
      name: 'link to an image whose attributes hold quotes, a bracket, and encoded characters',
      content: `<img alt="Reader's cart > before" src="https://example.com/reader's.png?w=6&amp;h=4">`,
      text: "Image: Reader's cart > before",
      href: "https://example.com/reader's.png?w=6&h=4",
    },
    {
      name: 'leave out a comment without an end, and what follows it',
      content: 'Because\n\n<!-- Say why.\n\nIn a few lines.',
      text: 'Because',
    },
    {
      name: 'keep the text after an empty comment',
      content: 'Fixes <!--> it',
      text: 'Fixes it',
    },
    {
      name: 'link to an image within other HTML, which still shows as its source',
      content: `<p align="center">\n<img src="${SHOT}">\n</p>`,
      text: '<p align="center"> Image </p>',
      href: SHOT,
    },
    {
      name: 'link to an image whose address is defined elsewhere',
      content: `![the cart][Shot]\n\n[shot]: ${SHOT}\n[shot]: https://example.com/second`,
      text: 'Image: the cart',
      href: SHOT,
    },
    {
      name: 'keep a link defined elsewhere around an image',
      content: `[![build](${SHOT})][ci]\n\n[ci]: https://ci.example.com/`,
      text: 'Image: build',
      href: 'https://ci.example.com/',
    },
    {
      name: 'keep the link around an image',
      content: `[![build](${SHOT})](https://ci.example.com/)`,
      text: 'Image: build',
      href: 'https://ci.example.com/',
    },
    {
      name: 'link nowhere for an address that is not a web page',
      content: '<img alt="x" src="javascript:alert(1)">',
      text: 'Image: x',
    },
  ])('should $name', ({ content, text, href }) => {
    const { container } = render(<MarkdownContent content={content} />)
    expect(container.textContent?.replaceAll(/\s+/g, ' ').trim()).toBe(text)
    expect([...container.querySelectorAll('a')].map(link => link.getAttribute('href'))).toEqual(
      href ? [href] : [],
    )
    expect(container.querySelector('img')).toBeNull()
  })
})
