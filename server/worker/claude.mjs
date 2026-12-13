// @ts-check
// Runs Claude Code headless (claude -p) on the user's subscription, sandboxed:
//   - reads only inside its working directory, writes only inside ./out/
//   - no shell, no web, no MCP servers, no project settings, no saved session
//   - a minimal environment: the worker's secrets are not passed on
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const CLAUDE_BIN = process.env.CLAUDE_BIN || path.join(os.homedir(), '.local/bin/claude')

export class UsageLimitError extends Error {
  /** @param {string} message @param {Date | null} resetAt */
  constructor(message, resetAt) { super(message); this.resetAt = resetAt }
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 }

/** Offset (ms) of a time zone at a given instant: local wall time in `tz` minus UTC. */
function tzOffset(/** @type {number} */ t, /** @type {string} */ tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(t)).map((p) => [p.type, p.value]))
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - Math.floor(t / 1000) * 1000
}

/** UTC instant of a wall-clock time in `tz`. */
function zoned(/** @type {number} */ y, /** @type {number} */ mo, /** @type {number} */ d, /** @type {number} */ h, /** @type {number} */ mi, /** @type {string} */ tz) {
  const guess = Date.UTC(y, mo, d, h, mi)
  const t = guess - tzOffset(guess, tz)
  return t - (tzOffset(t, tz) - tzOffset(guess, tz)) // passage heure d'été / d'hiver
}

/**
 * Finds the reset time in a usage-limit message, if any:
 *   "…|1765000000", "resets 3:40am (Europe/Paris)", "resets 3am", "resets Dec 16, 3pm (Europe/Paris)".
 * Without a time zone in the message, the worker's own zone is used.
 */
export function parseReset(/** @type {string} */ text, now = new Date()) {
  const epoch = /\|(\d{10})\b/.exec(text)
  if (epoch) return new Date(Number(epoch[1]) * 1000)
  const m = /resets\s+(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s*(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:\(([^)]+)\))?/i.exec(text)
  if (!m) return null
  let tz = m[6]?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }) } catch { tz = Intl.DateTimeFormat().resolvedOptions().timeZone }
  let h = Number(m[3])
  const mi = Number(m[4] ?? 0)
  const ap = m[5]?.toLowerCase()
  if (ap === 'pm' && h < 12) h += 12
  if (ap === 'am' && h === 12) h = 0
  if (h > 23 || mi > 59) return null
  // Today's date in that zone.
  const local = new Date(now.getTime() + tzOffset(now.getTime(), tz))
  let y = local.getUTCFullYear()
  let mo = local.getUTCMonth()
  let d = local.getUTCDate()
  const month = m[1] ? MONTHS[/** @type {keyof typeof MONTHS} */ (m[1].toLowerCase())] : undefined
  if (month !== undefined) {
    mo = month
    d = Number(m[2])
    if (zoned(y, mo, d, h, mi, tz) < now.getTime() - 86400_000) y += 1
    return new Date(zoned(y, mo, d, h, mi, tz))
  }
  let t = zoned(y, mo, d, h, mi, tz)
  if (t <= now.getTime()) t = zoned(y, mo, d + 1, h, mi, tz)
  return new Date(t)
}

// "You've hit your 5-hour limit · resets 3:40am (Europe/Paris)" is today's wording.
const LIMIT_RE = /usage limit|limit reached|rate.?limit|out of (extra )?usage|quota|hit your [\w -]*limit/i

/** True if Claude's error text is a subscription usage limit (the job should wait, not fail). */
export function isUsageLimit(/** @type {string} */ text) {
  return LIMIT_RE.test(text)
}

/**
 * @param {{ cwd: string, prompt: string, timeoutMs?: number, model?: string }} opts
 * @returns {Promise<{ result: string, usage: object, costUsd: number | null, durationMs: number, turns: number }>}
 */
export function runClaude({ cwd, prompt, timeoutMs = 40 * 60_000, model }) {
  fs.mkdirSync(path.join(cwd, 'out'), { recursive: true })
  const mcp = path.join(cwd, '.mcp-empty.json')
  fs.writeFileSync(mcp, '{"mcpServers":{}}')
  const args = [
    '-p', prompt,
    '--output-format', 'json',
    '--allowedTools', 'Read(./**)', 'Edit(./out/**)',
    '--disallowedTools', 'Bash', 'WebFetch', 'WebSearch', 'Agent', 'NotebookEdit',
    '--permission-mode', 'dontAsk',
    '--strict-mcp-config', '--mcp-config', mcp,
    '--no-session-persistence',
    '--setting-sources', '',
  ]
  if (model) args.push('--model', model)
  const env = {
    HOME: os.homedir(),
    PATH: `${path.dirname(CLAUDE_BIN)}:/usr/local/bin:/usr/bin:/bin`,
    LANG: process.env.LANG || 'fr_FR.UTF-8',
    TERM: 'dumb',
  }
  return new Promise((resolve, reject) => {
    const child = spawn(CLAUDE_BIN, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    const timer = setTimeout(() => { child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 10_000) }, timeoutMs)
    child.on('error', (e) => { clearTimeout(timer); reject(e) })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      if (signal) return reject(new Error(`claude arrêté (${signal}) après ${Math.round(timeoutMs / 60000)} min au plus`))
      /** @type {any} */
      let data = null
      try { data = JSON.parse(out) } catch { /* not JSON */ }
      const text = `${data?.result ?? ''}\n${err}\n${data ? '' : out}`
      if (!data || data.is_error || code !== 0) {
        if (isUsageLimit(text)) return reject(new UsageLimitError(text.trim().slice(0, 300), parseReset(text)))
        return reject(new Error(`claude a échoué (code ${code}) : ${text.trim().slice(0, 500)}`))
      }
      resolve({
        result: String(data.result ?? ''),
        usage: data.usage ?? {},
        costUsd: typeof data.total_cost_usd === 'number' ? data.total_cost_usd : null,
        durationMs: data.duration_ms ?? 0,
        turns: data.num_turns ?? 0,
      })
    })
  })
}
