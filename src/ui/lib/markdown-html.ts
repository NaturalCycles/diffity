import { fromMarkdown } from 'mdast-util-from-markdown'

interface MarkdownNode {
  type: string
  value?: string
  url?: string
  alt?: string | null
  /** Of a definition, and of the images and links that refer to it. */
  identifier?: string
  children?: MarkdownNode[]
}

const HTML_COMMENTS = /<!--[\s\S]*?-->/g
const IMAGE_TAG = /(<img\b[^>]*>)/i

/** Whether the text says anything on GitHub, which shows no HTML comments, such as a template's hints. */
export function hasVisibleText(markdown: string): boolean {
  const tree: MarkdownNode = fromMarkdown(markdown)
  readableHtml()(tree)
  return (tree.children ?? []).some(({ type }) => type !== 'definition')
}

/**
 * A remark plugin. HTML shows as its source here, so its comments are left out, as on GitHub. The page may not load
 * images from other sites, so an image becomes a link to it, also one written as HTML, as GitHub writes a pasted one.
 */
export function readableHtml() {
  return (tree: MarkdownNode): void => tidy(tree, definedUrls(tree), false)
}

/** The addresses that images refer to by name. The first definition of a name counts. */
function definedUrls(node: MarkdownNode, urls = new Map<string, string>()): Map<string, string> {
  const { type, identifier, url } = node
  if (type === 'definition' && identifier !== undefined && !urls.has(identifier)) {
    urls.set(identifier, url ?? '')
  }
  for (const child of node.children ?? []) {
    definedUrls(child, urls)
  }
  return urls
}

function tidy(node: MarkdownNode, urls: Map<string, string>, inLink: boolean): void {
  node.children = node.children?.flatMap(child => {
    switch (child.type) {
      case 'image': {
        return [imageLink(child.url ?? '', child.alt ?? '', inLink)]
      }
      case 'imageReference': {
        return [imageLink(urls.get(child.identifier ?? '') ?? '', child.alt ?? '', inLink)]
      }
      case 'html': {
        return readable(child, inLink)
      }
      default: {
        tidy(child, urls, inLink || child.type === 'link' || child.type === 'linkReference')
        return [child]
      }
    }
  })
}

function readable(html: MarkdownNode, inLink: boolean): MarkdownNode[] {
  const value = (html.value ?? '').replaceAll(HTML_COMMENTS, '')
  if (value.trim() === '') {
    return []
  }
  // The split keeps the image tags, as every second part. A space keeps two images apart.
  return value
    .split(IMAGE_TAG)
    .map((part, index) =>
      index % 2 === 1
        ? imageLink(attribute(part, 'src'), attribute(part, 'alt'), inLink)
        : { type: 'html', value: part || ' ' },
    )
}

function imageLink(url: string, alt: string, inLink: boolean): MarkdownNode {
  const text = { type: 'text', value: alt ? `Image: ${alt}` : 'Image' }
  // A path without a site is one in the repository, which this page does not serve.
  return inLink || !/^https?:\/\//i.test(url) ? text : { type: 'link', url, children: [text] }
}

function attribute(tag: string, name: string): string {
  return new RegExp(`\\s${name}=["']([^"']*)["']`, 'i').exec(tag)?.[1] ?? ''
}
