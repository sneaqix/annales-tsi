// Coverage tables: one column per paper "slot" instead of one per paper name.
//
// Paper names changed over the years without the number of papers changing, for example:
//   CCINP TSI:     Mathématiques 1 + Mathématiques 2 + Physique (until 2014), then Mathématiques + Physique - Chimie
//   Centrale TSI:  Physique 1 + Physique 2 (until 2011), Physique + Physique-chimie (2012-2014),
//                  then Physique-chimie 1 + Physique-chimie 2
// Keyed by name, a bank showed up to 8 mostly empty columns. Here, within a year, the papers of one
// family (maths, physics, chemistry) are ordered and given slots 1, 2... so the table has as many
// columns per family as the busiest year. Two papers of the same year never share a slot, so no paper
// is hidden; each cell keeps its real name (see `cellLabel`).

type Paper = { year: number; epreuve_key: string; epreuve_label: string }

const FAMILIES = [
  { id: 'maths', label: 'Mathématiques', short: 'Maths', match: /^maths(?:-(\d))?$/ },
  { id: 'physique', label: 'Physique-chimie', short: 'Physique-chimie', match: /^(physique|physique-chimie)(?:-(\d))?$/ },
  { id: 'chimie', label: 'Chimie', short: 'Chimie', match: /^chimie(?:-(\d))?$/ },
]

function family(key: string) {
  for (const [i, f] of FAMILIES.entries()) {
    const m = f.match.exec(key)
    if (m) {
      const num = Number(m[m.length - 1] ?? 0)
      // Order inside a year: paper number first, then "physique" before "physique-chimie".
      const rank = num * 10 + (f.id === 'physique' && m[1] === 'physique-chimie' ? 1 : 0)
      return { i, rank }
    }
  }
  return null
}

export interface Column { id: string; label: string }

/** Columns for a bank's papers, and the column of each paper (by year and key). */
export function epreuveColumns<T extends Paper>(papers: T[]) {
  const colOf = new Map<string, string>()   // `${year}|${key}` -> column id
  const slots = new Map<number, number>()   // family index -> number of slots
  const others = new Map<string, string>()  // papers outside the families: one column per key
  const byYear = new Map<number, T[]>()
  for (const p of papers) byYear.set(p.year, [...(byYear.get(p.year) ?? []), p])
  for (const [year, list] of byYear) {
    const groups = new Map<number, { p: T; rank: number }[]>()
    for (const p of list) {
      const f = family(p.epreuve_key)
      if (!f) { others.set(p.epreuve_key, others.get(p.epreuve_key) ?? p.epreuve_label); colOf.set(`${year}|${p.epreuve_key}`, `k:${p.epreuve_key}`); continue }
      groups.set(f.i, [...(groups.get(f.i) ?? []), { p, rank: f.rank }])
    }
    for (const [i, g] of groups) {
      g.sort((a, b) => a.rank - b.rank || a.p.epreuve_key.localeCompare(b.p.epreuve_key))
      g.forEach(({ p }, n) => colOf.set(`${year}|${p.epreuve_key}`, `${FAMILIES[i].id}:${n + 1}`))
      slots.set(i, Math.max(slots.get(i) ?? 0, g.length))
    }
  }
  const columns: Column[] = []
  FAMILIES.forEach((f, i) => {
    const n = slots.get(i) ?? 0
    for (let s = 1; s <= n; s++) columns.push({ id: `${f.id}:${s}`, label: n === 1 ? f.label : `${f.short} ${s}` })
  })
  for (const [key, label] of [...others].sort()) columns.push({ id: `k:${key}`, label })
  const find = (year: number, col: string) => papers.find((p) => p.year === year && colOf.get(`${year}|${p.epreuve_key}`) === col)
  return { columns, find }
}

// "Maths 1" = "Mathématiques 1", "Physique - Chimie" = "Physique-chimie".
const norm = (s: string) => s.toLowerCase().replace(/\s*-\s*/g, '-').replace(/^math[a-zéèê]*/, 'math').trim()
/** The paper's real name when it differs from its column header, to show in the cell. */
export function cellLabel(p: Paper, col: Column): string | null {
  return norm(p.epreuve_label) === norm(col.label) ? null : p.epreuve_label
}
