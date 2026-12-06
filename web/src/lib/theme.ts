// Colour themes and light/dark mode, saved per device (same choices as the flashcards site).

export const THEMES = [
  ['cahier', 'Cahier', 'Papier quadrillé, encre bleue'],
  ['tableau', 'Tableau', 'Ardoise et craie ; feutre en clair'],
  ['epure', 'Épuré', 'Style iOS ; noir pur en sombre'],
  ['biblio', 'Bibliothèque', 'Papier crème, typo à empattements'],
  ['brutal', 'Néo-brutal', 'Couleurs franches, contours noirs'],
  ['pastel', 'Pastel', 'Lavande, coins très ronds'],
  ['terminal', 'Terminal', 'Vert phosphore, monospace'],
] as const

export const MODES = [
  ['light', 'Clair'],
  ['dark', 'Sombre'],
  ['auto', 'Auto'],
] as const

export type ThemeId = (typeof THEMES)[number][0]
export type ModeId = (typeof MODES)[number][0]
export interface ThemeChoice { theme: ThemeId; mode: ModeId }

const LS = 'at.theme'
const FONTS: Partial<Record<ThemeId, string>> = {
  tableau: 'family=Kalam:wght@700',
  biblio: 'family=Fraunces:opsz,wght@9..144,600;9..144,800&family=Literata:opsz,wght@7..72,400;7..72,600',
  brutal: 'family=Space+Grotesk:wght@400;600;700',
  pastel: 'family=Nunito:wght@400;600;800',
  terminal: 'family=JetBrains+Mono:wght@400;500;700',
}

export function readTheme(): ThemeChoice {
  try {
    const t = JSON.parse(localStorage.getItem(LS) || '{}')
    return {
      theme: THEMES.some(([id]) => id === t.theme) ? t.theme : 'cahier',
      mode: MODES.some(([m]) => m === t.mode) ? t.mode : 'auto',
    }
  } catch {
    return { theme: 'cahier', mode: 'auto' }
  }
}

export function loadThemeFonts(ids: ThemeId[], linkId: string) {
  const fam = ids.map((id) => FONTS[id]).filter(Boolean)
  let link = document.getElementById(linkId) as HTMLLinkElement | null
  if (!fam.length) { link?.remove(); return }
  const url = 'https://fonts.googleapis.com/css2?' + fam.join('&') + '&display=swap'
  if (!link) {
    link = document.createElement('link')
    link.rel = 'stylesheet'
    link.id = linkId
    document.head.appendChild(link)
  }
  if (link.href !== url) link.href = url
}

export function applyTheme(t: ThemeChoice = readTheme()) {
  const html = document.documentElement
  html.dataset.theme = t.theme
  html.dataset.mode = t.mode
  loadThemeFonts([t.theme], 'themeFont')
  requestAnimationFrame(() => {
    const meta = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null
    const c = getComputedStyle(document.body).getPropertyValue('--paper').trim()
    if (meta && c) meta.content = c
  })
}

export function saveTheme(t: ThemeChoice) {
  try { localStorage.setItem(LS, JSON.stringify(t)) } catch { /* storage unavailable */ }
  applyTheme(t)
}
