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
