import { masterOpenid, personStageLabel } from './soul.js'
import { RELATION_CLOSE } from './copy.js'

const CLOSE_STAGES = new Set(['close', 'close_friend'])

export function isAdmin(who) {
  const openid = String((who && who.openid) || '').toUpperCase()
  if (!openid) return false
  const canonical = String((who && who.person && who.person.canonical_id) || '')
  if (canonical === 'master') return true
  const master = String(masterOpenid() || '').toUpperCase()
  return !!master && openid === master
}

export function isClose(person) {
  if (!person) return false
  return CLOSE_STAGES.has(String(person.relation_stage || ''))
}

export function identityOf(who) {
  const person = (who && who.person) || null
  return {
    role: isAdmin(who) ? 'admin' : 'user',
    relation: isClose(person) ? RELATION_CLOSE : '',
    stageLabel: personStageLabel(person),
  }
}

export function isAdminOpenid(openid) {
  return isAdmin({ openid })
}
