import ReactMarkdown, { type Components } from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkMath from 'remark-math'
import 'katex/dist/katex.min.css'
import { SUPABASE_URL } from '../config'

// Figures cropped from the papers are stored as `figures/exam-12/<hash>.png` in the Markdown:
// a path in the public Storage bucket `figures`.
export function figureUrl(src: string): string {
  return src.startsWith('figures/') ? `${SUPABASE_URL}/storage/v1/object/public/${src}` : src
}

const components: Components = {
  // A figure: the image on a white card (readable in dark mode), its caption below, tap to zoom.
  img: ({ src, alt }) => {
    const url = typeof src === 'string' ? figureUrl(src) : ''
    if (!url) return null
    return (
      <span className="figure">
        <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={alt ?? ''} loading="lazy" /></a>
        {alt && <span className="figcaption">{alt}</span>}
      </span>
    )
  },
}

// Markdown with $inline$ and $$display$$ LaTeX, rendered by KaTeX in the browser.
export function MathText({ children, className }: { children: string; className?: string }) {
  return (
    <div className={'math-text ' + (className ?? '')}>
      <ReactMarkdown remarkPlugins={[remarkMath]} rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: 'ignore' }]]}
        components={components}>
        {children}
      </ReactMarkdown>
    </div>
  )
}
