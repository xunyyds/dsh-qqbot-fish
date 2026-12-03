// 身份与关系：全项目唯一判定入口，只有 admin / user 两态。
// 业务代码不许自己比 openid、不许自己读 relation_stage —— 都从这里拿。
import { masterOpenid, personStageLabel } from './soul.js'
import { RELATION_CLOSE } from './copy.js'

/** 关系里算「亲密」的阶段。只保留一档，输出也只有一个词。 */
const CLOSE_STAGES = new Set(['close', 'close_friend'])

/**
 * 一个人是不是管理员。
 * @param {{openid?:string, person?:object}} who
 */
export function isAdmin(who) {
  const openid = String((who && who.openid) || '').toUpperCase()
  if (!openid) return false
  // person 表里标成 master 的，或者与配置里的管理员一致
  const canonical = String((who && who.person && who.person.canonical_id) || '')
  if (canonical === 'master') return true
  const master = String(masterOpenid() || '').toUpperCase()
  return !!master && openid === master
}

/**
 * 关系是否算亲密。只看阶段，不输出阶段原始值。
 * @param {object} person person 表行
 */
export function isClose(person) {
  if (!person) return false
  return CLOSE_STAGES.has(String(person.relation_stage || ''))
}

/**
 * 统一的身份判定：**只返回两态** + 关系（未命中为空串）。
 * @param {{openid?:string, person?:object}} who
 * @returns {{role:'admin'|'user', relation:string, stageLabel:string}}
 */
export function identityOf(who) {
  const person = (who && who.person) || null
  return {
    role: isAdmin(who) ? 'admin' : 'user',
    relation: isClose(person) ? RELATION_CLOSE : '',
    // 面板内部用，不给用户看
    stageLabel: personStageLabel(person),
  }
}

/** 只给判断用的快捷方式（工具门禁等）。 */
export function isAdminOpenid(openid) {
  return isAdmin({ openid })
}
