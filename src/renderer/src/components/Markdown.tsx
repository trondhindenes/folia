import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

const EXTERNAL = /^(https?:|mailto:)/i

interface HastNode {
  type: string
  position?: { start: { line: number } }
  properties?: Record<string, unknown>
}

// Stamps each top-level block with the source line it starts on (data-line), which is
// what reading-mode bookmarks anchor to. Source lines survive reflow and font changes.
function rehypeBlockLines() {
  return (tree: { children: HastNode[] }) => {
    for (const child of tree.children) {
      if (child.type === 'element' && child.position) child.properties = { ...child.properties, dataLine: child.position.start.line }
    }
  }
}

// Web links open in the default browser (main's window-open handler routes target=_blank
// there) and show their URL on hover. Anything else, like in-app attachment links, is left alone.
const components: Components = {
  a: ({ href, children, node: _node, ...rest }) => {
    if (href && EXTERNAL.test(href)) {
      return (
        <a href={href} title={href} target="_blank" rel="noopener noreferrer" {...rest}>
          {children}
        </a>
      )
    }
    return (
      <a href={href} title={href} {...rest}>
        {children}
      </a>
    )
  }
}

export function Markdown({ children }: { children: string }) {
  return (
    <div className="prose-chat">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeBlockLines]} components={components}>
        {children}
      </ReactMarkdown>
    </div>
  )
}
