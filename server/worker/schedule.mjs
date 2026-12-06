// @ts-check
// Night window computations for extraction jobs.

/** Hours and minutes now in the given time zone. */
export function localTime(/** @type {Date} */ d, /** @type {string} */ tz) {
  const parts = new Intl.DateTimeFormat('fr-FR', { timeZone: tz, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(d)
  const get = (/** @type {string} */ t) => Number(parts.find((p) => p.type === t)?.value)
  return { hour: get('hour'), minute: get('minute') }
}

/** Whether we are inside the window, and when the current window started. */
export function windowState(/** @type {Date} */ now, /** @type {{ start_hour: number, end_hour: number, timezone: string }} */ w) {
  const { hour, minute } = localTime(now, w.timezone)
  const m = hour * 60 + minute
  const start = w.start_hour * 60
  const end = w.end_hour * 60
  const inside = start <= end ? m >= start && m < end : m >= start || m < end
  const sinceStart = (m - start + 1440) % 1440
  return { inside, startedAt: new Date(now.getTime() - sinceStart * 60_000 - now.getSeconds() * 1000) }
}

