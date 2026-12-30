/**
 * 备份格式与校验（纯 JS）。
 * 备份结构：
 * {
 *   app: 'one-ledger',
 *   version: '3.0.0',
 *   exportedAt: ISO 时间戳,
 *   books: [{ id, name, createdAt }],
 *   records: { [bookId]: [record, ...] }
 * }
 */
import { CATEGORY_MAP, isRealDate, isRealTime, validateRecordInput } from './model.js'

export const BACKUP_APP = 'one-ledger'
export const BACKUP_VERSION = '3.0.0'

export function buildBackup(books, recordsByBook, now = new Date()) {
  const safeBooks = (Array.isArray(books) ? books : []).map((b) => ({
    id: b.id,
    name: b.name,
    createdAt: b.createdAt ?? null,
  }))
  const records = {}
  for (const b of safeBooks) {
    records[b.id] = (Array.isArray(recordsByBook[b.id]) ? recordsByBook[b.id] : []).map((r) => ({ ...r }))
  }
  return {
    app: BACKUP_APP,
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    books: safeBooks,
    records,
  }
}

/** 校验一条备份记录 */
function checkBackupRecord(r, label, errors) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) {
    errors.push(`${label}：记录必须是对象`)
    return
  }
  if (typeof r.id !== 'string' || !r.id) errors.push(`${label}：缺少 id`)
  if (!isRealDate(r.date)) errors.push(`${label}：date 不合法（${String(r.date)}）`)
  if (!isRealTime(r.time)) errors.push(`${label}：time 不合法（${String(r.time)}）`)
  if (!Number.isFinite(Number(r.amount)) || Number(r.amount) <= 0) {
    errors.push(`${label}：amount 必须是大于 0 的数字`)
  }
  if (r.kind !== 'expense' && r.kind !== 'income') {
    errors.push(`${label}：kind 只能是 expense / income`)
  }
  if (typeof r.cat !== 'string' || !r.cat || !CATEGORY_MAP.has(r.cat)) {
    errors.push(`${label}：分类不存在（${String(r.cat)}）`)
  }
  if (r.note !== undefined && r.note !== null && typeof r.note !== 'string') {
    errors.push(`${label}：note 必须是字符串`)
  }
}

/**
 * 校验备份对象结构；返回全部错误原因（最多保留 50 条）。
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateBackup(data) {
  const errors = []
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, errors: ['备份文件必须是一个 JSON 对象'] }
  }
  if (data.app !== undefined && data.app !== BACKUP_APP) {
    errors.push(`备份来源不认识：${String(data.app)}（需要 ${BACKUP_APP}）`)
  }
  if (typeof data.version !== 'string' || !data.version.trim()) {
    errors.push('缺少备份版本号 version')
  }

  const bookIds = new Set()
  if (!Array.isArray(data.books) || data.books.length === 0) {
    errors.push('books 必须是非空数组')
  } else {
    data.books.forEach((b, i) => {
      const label = `books[${i}]`
      if (!b || typeof b !== 'object' || Array.isArray(b)) {
        errors.push(`${label}：账本必须是对象`)
        return
      }
      if (typeof b.id !== 'string' || !b.id.trim()) errors.push(`${label}：缺少账本 id`)
      else if (bookIds.has(b.id)) errors.push(`${label}：账本 id 重复（${b.id}）`)
      else bookIds.add(b.id)
      if (typeof b.name !== 'string' || !b.name.trim()) errors.push(`${label}：缺少账本名称 name`)
    })
  }

  const records = data.records
  if (!records || typeof records !== 'object' || Array.isArray(records)) {
    errors.push('records 必须是按账本 id 分组的对象')
  } else {
    for (const id of bookIds) {
      if (!Array.isArray(records[id])) errors.push(`账本 ${id} 缺少记录数组 records[${id}]`)
    }
    for (const key of Object.keys(records)) {
      if (!bookIds.has(key)) errors.push(`records 含未知账本：${key}`)
      if (!Array.isArray(records[key])) {
        errors.push(`records[${key}] 必须是数组`)
        continue
      }
      records[key].forEach((r, i) => {
        const label = `records[${key}][${i}]`
        const before = errors.length
        checkBackupRecord(r, label, errors)
        if (errors.length !== before) return
        // 结构合法后再过一遍 validateRecordInput 归一化（amount 转数字、未知字段剔除、source 白名单）；
        // 直接写回 data.records，importBackup 确认后落盘的就是归一化后的记录。
        const normalized = validateRecordInput(r)
        if (!normalized.ok) {
          for (const msg of normalized.errors) errors.push(`${label}：${msg}`)
        } else {
          records[key][i] = normalized.value
        }
      })
    }
  }

  return { ok: errors.length === 0, errors: errors.slice(0, 50) }
}

/** @returns {{ ok: true, data: any } | { ok: false, error: string }} */
export function parseBackupText(text) {
  if (typeof text !== 'string') return { ok: false, error: '备份内容必须是 JSON 文本' }
  try {
    return { ok: true, data: JSON.parse(text) }
  } catch (err) {
    return { ok: false, error: `不是合法的 JSON：${err?.message ?? String(err)}` }
  }
}
