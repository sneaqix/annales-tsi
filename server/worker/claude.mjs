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

/** Finds the reset time in a usage-limit message ("…|1765000000" or "resets 3am"), if any. */
export function parseReset(/** @type {string} */ text) {
  const epoch = /\|(\d{10})\b/.exec(text)
  if (epoch) return new Date(Number(epoch[1]) * 1000)
  return null
}

const LIMIT_RE = /usage limit|limit reached|rate.?limit|out of (extra )?usage|quota/i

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
        if (LIMIT_RE.test(text)) return reject(new UsageLimitError(text.trim().slice(0, 300), parseReset(text)))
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
