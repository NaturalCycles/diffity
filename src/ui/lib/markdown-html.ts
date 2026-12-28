interface MarkdownNode {
  type: string
  value?: string
  url?: string
  alt?: string | null
  children?: MarkdownNode[]
}

const HTML_COMMENTS = /<!--[\s\S]*?-->/g
const IMAGE_TAGS = /<img\b[^>]*>/gi

/** Whether the text says anything on GitHub, which shows no HTML comments, such as a template's hints. */
export function hasVisibleText(markdown: string): boolean {
  return markdown.replaceAll(HTML_COMMENTS, '').trim() !== ''
}

/**
 * A remark plugin. HTML shows as its source here, so its comments are left out, as on GitHub. The page may not load
 * images from other sites, so an image becomes a link to it, also one written as HTML, as GitHub writes a pasted one.
 */
export function readableHtml() {
  return (tree: MarkdownNode): void => tidy(tree, false)
}

function tidy(node: MarkdownNode, inLink: boolean): void {
  node.children = node.children?.flatMap(child => {
    if (child.type === 'image') {
      return [imageLink(child.url ?? '', child.alt ?? '', inLink)]
    }
    if (child.type === 'html') {
      return readable(child, inLink)
    }
    tidy(child, inLink || child.type === 'link')
    return [child]
  })
}

function readable(html: MarkdownNode, inLink: boolean): MarkdownNode[] {
  const value = (html.value ?? '').replaceAll(HTML_COMMENTS, '')
  if (value.trim() === '') {
    return []
  }
  const images = value.match(IMAGE_TAGS)
  if (!images || value.replaceAll(IMAGE_TAGS, '').trim() !== '') {
    return [{ ...html, value }]
  }
  return images.flatMap((tag, index) => [
    ...(index > 0 ? [{ type: 'text', value: ' ' }] : []),
    imageLink(attribute(tag, 'src'), attribute(tag, 'alt'), inLink),
  ])
}

function imageLink(url: string, alt: string, inLink: boolean): MarkdownNode {
  const text = { type: 'text', value: alt ? `Image: ${alt}` : 'Image' }
  // A path without a site is one in the repository, which this page does not serve.
  return inLink || !/^https?:\/\//i.test(url) ? text : { type: 'link', url, children: [text] }
}

function attribute(tag: string, name: string): string {
  return new RegExp(`\\s${name}=["']([^"']*)["']`, 'i').exec(tag)?.[1] ?? ''
}
