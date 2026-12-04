export const MINUTE_MS = 60_000
export const HOUR_MS = 60 * MINUTE_MS
export const DAY_MS = 24 * HOUR_MS

export const SESSION_FILE = 'session.v4.jsonl.zstd'
export const SESSION_ID_PREFIX = 'session-'

export const MASTER_ID = 'master'
export const MASTER_OWNER = 'user:master'
export const OWNER_PREFIX = 'user:'
export const IS_ADMIN = 'admin'
export const ROLE_USER = 'user'

export function ownerOf(canonicalId) {
  const id = String(canonicalId || '')
  if (!id) return ''
  return id === MASTER_ID ? MASTER_OWNER : OWNER_PREFIX + id
}

export function isMasterId(canonicalId) {
  return String(canonicalId || '') === MASTER_ID
}
