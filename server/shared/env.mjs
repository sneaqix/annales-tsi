// @ts-check
// Loads ~/.config/annales-tsi/.env (or ANNALES_ENV_FILE) without overriding variables already
// set, e.g. by systemd's EnvironmentFile. Values are never logged.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ENV_FILE = process.env.ANNALES_ENV_FILE || path.join(os.homedir(), '.config/annales-tsi/.env')

export function loadEnv() {
  if (fs.existsSync(ENV_FILE)) {
    for (const line of fs.readFileSync(ENV_FILE, 'utf8').split('\n')) {
      const t = line.trim()
      if (!t || t.startsWith('#') || !t.includes('=')) continue
      const i = t.indexOf('=')
      const k = t.slice(0, i).trim()
      if (!(k in process.env)) process.env[k] = t.slice(i + 1).trim()
    }
  }
  return process.env
}

/** @param {string} name */
export function required(name) {
  const v = process.env[name]
  if (!v) throw new Error(`missing ${name} in ${ENV_FILE}`)
  return v
}

// Under systemd (JOURNAL_STREAM is set), a "<N>" prefix gives the line its syslog priority,
// so `journalctl -p warning` shows warnings and errors only. journald adds the timestamp.
const J = Boolean(process.env.JOURNAL_STREAM)
export const log = {
  /** @param {...unknown} a */ info: (...a) => console.log(J ? '<6>' : '[info]', ...a),
  /** @param {...unknown} a */ warn: (...a) => console.warn(J ? '<4>' : '[warn]', ...a),
  /** @param {...unknown} a */ error: (...a) => console.error(J ? '<3>' : '[error]', ...a),
}
