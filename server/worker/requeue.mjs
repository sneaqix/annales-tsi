// @ts-check
// Jobs abandonnés à cause d'une limite d'abonnement non reconnue (avant la v7 du worker).

/** Filtre Supabase (ilike) des erreurs dues au message « You've hit your … limit ». */
export const LIMIT_ERROR_PATTERN = '%hit your%limit%'

/**
 * Choisit les jobs à remettre dans la file : un seul par sujet, et seulement si aucun autre job
 * (fait, en file ou en cours) ne couvre déjà ce sujet. Les autres types de jobs sont tous relancés.
 * @param {{ id: number, type: string, payload: any }[]} lost  jobs en erreur à cause de la limite
 * @param {{ type: string, payload: any }[]} live  jobs qui ne sont pas en erreur
 * @returns {number[]} ids à relancer
 */
export function pickRequeue(lost, live) {
  const covered = new Set(live.filter((j) => j.type === 'extract').map((j) => j.payload?.exam_id))
  const ids = []
  for (const j of [...lost].sort((a, b) => a.id - b.id)) {
    if (j.type !== 'extract') { ids.push(j.id); continue }
    const exam = j.payload?.exam_id
    if (exam == null || covered.has(exam)) continue
    covered.add(exam)
    ids.push(j.id)
  }
  return ids
}
