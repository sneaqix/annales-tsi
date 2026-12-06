import ReactMarkdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkMath from 'remark-math'
import 'katex/dist/katex.min.css'

// Markdown with $inline$ and $$display$$ LaTeX, rendered by KaTeX in the browser.
export function MathText({ children, className }: { children: string; className?: string }) {
  return (
    <div className={'math-text ' + (className ?? '')}>
      <ReactMarkdown remarkPlugins={[remarkMath]} rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: 'ignore' }]]}>
        {children}
      </ReactMarkdown>
    </div>
  )
}
