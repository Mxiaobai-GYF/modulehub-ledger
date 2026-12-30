/**
 * OneLedger 账本核心（纯 JS，经壳的 ctx.storage 读写，不直连 localStorage）。
 *
 * 存储键（逻辑键，壳负责加 `modulehub.mod.one-ledger.` 物理前缀）：
 *   个人（guest / user）：
 *     ledger.books.v3          账本列表 { version:3, activeId, books:[{id,name,createdAt}] }
 *     ledger.records.v3        当前账本记录（与 v2.0.0 同键同形状，旧数据直接可用）
 *     ledger.meta.v3           旧版元信息键（保留，不覆盖）
 *     ledger.book.v3:<bookId>  非当前账本的记录
 *   商家（merchant）：
 *     ledger.merchant.books.v3 / .records.v3 / .meta.v3 / .book.v3:<bookId>
 *   角色作用域由壳裁决（越权抛 E_STORAGE_DENIED 并写审计）。
 */
import {
  todayStr,
  timeStr,
  validateRecordInput,
  isRecordLike,
  summarize as summarizeRecords,
  categoryTotals,
  monthlyTrend,
  monthTotals,
  todayIncome,
  buildCsv,
  addMonths,
  monthKeyOf,
} from './model.js'
import { buildBackup, validateBackup, parseBackupText } from './backup.js'
import { runTool, parseLocalCommand } from './tools.js'

export class LedgerError extends Error {
  constructor(code, message, extra = {}) {
    super(message)
    this.name = 'LedgerError'
    this.code = code
    Object.assign(this, extra)
  }
}

export function scopeKeys(role) {
  if (role === 'merchant') {
    return {
      scope: 'merchant',
      books: 'ledger.merchant.books.v3',
      meta: 'ledger.merchant.meta.v3',
      records: 'ledger.merchant.records.v3',
      bookPrefix: 'ledger.merchant.book.v3:',
    }
  }
  return {
    scope: 'personal',
    books: 'ledger.books.v3',
    meta: 'ledger.meta.v3',
    records: 'ledger.records.v3',
    bookPrefix: 'ledger.book.v3:',
  }
}

const DEFAULT_BOOK_ID = 'book-default'

function normalizeMeta(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (!Array.isArray(raw.books)) return null
  const seen = new Set()
  const books = []
  for (const b of raw.books) {
    if (!b || typeof b !== 'object') continue
    if (typeof b.id !== 'string' || !b.id || seen.has(b.id)) continue
    seen.add(b.id)
    books.push({
      id: b.id,
      name: typeof b.name === 'string' && b.name.trim() ? b.name : '我的账本',
      createdAt: typeof b.createdAt === 'string' ? b.createdAt : null,
    })
  }
  if (books.length === 0) return null
  const activeId = books.some((b) => b.id === raw.activeId) ? raw.activeId : books[0].id
  return { version: 3, activeId, books }
}

function trimText(value, max = 120) {
  return String(value ?? '').trim().slice(0, max)
}

/**
 * @param {object} ctx 壳注入的上下文（role / storage / log / events）
 * @param {{ now?: () => Date }} [options]
 */
export function createLedgerCore(ctx, { now = () => new Date() } = {}) {
  const keysFor = () => scopeKeys(ctx.role)

  const log = (level, action, detail = null) => {
    ctx.log({ level, action, detail })
  }

  const emitChanged = (detail = null) => {
    try {
      ctx.events.emit('ledger:changed', detail)
    } catch {
      /* 事件失败不影响账本写入 */
    }
  }

  const readRecords = (keys) => {
    const value = ctx.storage.get(keys.records)
    return Array.isArray(value) ? value.filter(isRecordLike) : []
  }

  const writeRecords = (keys, records) => {
    ctx.storage.set(keys.records, records)
  }

  const ensureBooks = (keys) => {
    let meta = normalizeMeta(ctx.storage.get(keys.books))
    if (meta) return meta
    meta = {
      version: 3,
      activeId: DEFAULT_BOOK_ID,
      books: [
        {
          id: DEFAULT_BOOK_ID,
          name: keys.scope === 'merchant' ? '商家账本' : '我的账本',
          createdAt: now().toISOString(),
        },
      ],
    }
    // guest 个人账本只读：默认账本只在内存返回，不写 storage（角色策略会拒写）
    if (!(ctx.role === 'guest' && keys.scope === 'personal')) {
      ctx.storage.set(keys.books, meta)
    }
    return meta
  }

  const bookState = (meta, scope) => ({
    scope,
    activeId: meta.activeId,
    books: meta.books.map((b) => ({ ...b })),
  })

  const stashPrefix = (keys, bookId) => `${keys.bookPrefix}${bookId}`

  function listBooks() {
    const keys = keysFor()
    const meta = ensureBooks(keys)
    return bookState(meta, keys.scope)
  }

  function init() {
    const keys = keysFor()
    const hadMeta = normalizeMeta(ctx.storage.get(keys.books)) !== null
    const meta = ensureBooks(keys)
    const records = readRecords(keys)
    if (!hadMeta) {
      log('info', 'ledger.default_book_created', {
        scope: keys.scope,
        role: ctx.role,
        bookId: meta.activeId,
        recordsKept: records.length,
      })
    }
    log('info', 'ledger.loaded', {
      scope: keys.scope,
      role: ctx.role,
      activeId: meta.activeId,
      books: meta.books.length,
      records: records.length,
    })
    return bookState(meta, keys.scope)
  }

  function getRecords() {
    const keys = keysFor()
    ensureBooks(keys)
    return readRecords(keys)
  }

  function addRecord(input) {
    const keys = keysFor()
    const meta = ensureBooks(keys)
    const t = now()
    const result = validateRecordInput(input, { fallbackDate: todayStr(t), fallbackTime: timeStr(t) })
    if (!result.ok) {
      throw new LedgerError('E_RECORD_INVALID', `记录不合法：${result.errors.join('；')}`)
    }
    const record = result.value
    const records = readRecords(keys)
    writeRecords(keys, [record, ...records])
    log('info', 'ledger.record_added', {
      scope: keys.scope,
      bookId: meta.activeId,
      id: record.id,
      amount: record.amount,
      kind: record.kind,
      cat: record.cat,
    })
    emitChanged({ reason: 'record_added', id: record.id })
    return record
  }

  function updateRecord(id, patch) {
    const keys = keysFor()
    const meta = ensureBooks(keys)
    const records = readRecords(keys)
    const idx = records.findIndex((r) => r.id === id)
    if (idx < 0) throw new LedgerError('E_RECORD_NOT_FOUND', `找不到记录：${String(id)}`)
    const existing = records[idx]
    const p = patch && typeof patch === 'object' ? patch : {}
    const merged = {
      ...existing,
      ...(p.date !== undefined ? { date: p.date } : {}),
      ...(p.time !== undefined ? { time: p.time } : {}),
      ...(p.cat !== undefined ? { cat: p.cat } : {}),
      ...(p.kind !== undefined ? { kind: p.kind } : {}),
      ...(p.amount !== undefined ? { amount: p.amount } : {}),
      ...(p.note !== undefined ? { note: p.note } : {}),
      id: existing.id,
      source: existing.source,
    }
    const t = now()
    const result = validateRecordInput(merged, { fallbackDate: todayStr(t), fallbackTime: timeStr(t) })
    if (!result.ok) {
      throw new LedgerError('E_RECORD_INVALID', `记录不合法：${result.errors.join('；')}`)
    }
    const next = [...records]
    next[idx] = result.value
    writeRecords(keys, next)
    log('info', 'ledger.record_updated', {
      scope: keys.scope,
      bookId: meta.activeId,
      id,
      fields: Object.keys(p).filter((k) => k !== 'id'),
    })
    emitChanged({ reason: 'record_updated', id })
    return result.value
  }

  function deleteRecord(id) {
    const keys = keysFor()
    const meta = ensureBooks(keys)
    const records = readRecords(keys)
    if (!records.some((r) => r.id === id)) {
      throw new LedgerError('E_RECORD_NOT_FOUND', `找不到记录：${String(id)}`)
    }
    writeRecords(keys, records.filter((r) => r.id !== id))
    log('info', 'ledger.record_deleted', { scope: keys.scope, bookId: meta.activeId, id })
    emitChanged({ reason: 'record_deleted', id })
  }

  /** 工具 / 批量操作写回：调用方指定留痕 action */
  function replaceRecords(records, { action = 'ledger.records_replaced', detail = null, level = 'info' } = {}) {
    const keys = keysFor()
    ensureBooks(keys)
    if (!Array.isArray(records)) throw new LedgerError('E_RECORD_INVALID', '记录列表必须是数组')
    writeRecords(keys, records)
    log(level, action, detail)
    emitChanged({ reason: action })
    return records
  }

  function createBook(name) {
    const keys = keysFor()
    const clean = trimText(name, 40)
    if (!clean) throw new LedgerError('E_BOOK_NAME', '账本名称不能为空')
    if (clean.length > 30) throw new LedgerError('E_BOOK_NAME', '账本名称不能超过 30 个字')
    const meta = ensureBooks(keys)
    const book = { id: `book-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: clean, createdAt: now().toISOString() }
    meta.books.push(book)
    ctx.storage.set(keys.books, meta)
    log('info', 'ledger.book_created', { scope: keys.scope, id: book.id, name: book.name })
    emitChanged({ reason: 'book_created', id: book.id })
    return { id: book.id, name: book.name, createdAt: book.createdAt }
  }

  function switchBook(id) {
    const keys = keysFor()
    const meta = ensureBooks(keys)
    if (typeof id !== 'string' || !meta.books.some((b) => b.id === id)) {
      throw new LedgerError('E_BOOK_NOT_FOUND', `账本不存在：${String(id)}`)
    }
    if (id === meta.activeId) return bookState(meta, keys.scope)
    const from = meta.activeId
    const current = readRecords(keys)
    ctx.storage.set(stashPrefix(keys, from), current)
    const stored = ctx.storage.get(stashPrefix(keys, id))
    const targetRecords = Array.isArray(stored) ? stored.filter(isRecordLike) : []
    writeRecords(keys, targetRecords)
    ctx.storage.remove(stashPrefix(keys, id))
    meta.activeId = id
    ctx.storage.set(keys.books, meta)
    log('info', 'ledger.book_switched', { scope: keys.scope, from, to: id })
    emitChanged({ reason: 'book_switched', from, to: id })
    return bookState(meta, keys.scope)
  }

  function renameBook(id, name) {
    const keys = keysFor()
    const clean = trimText(name, 40)
    if (!clean) throw new LedgerError('E_BOOK_NAME', '账本名称不能为空')
    if (clean.length > 30) throw new LedgerError('E_BOOK_NAME', '账本名称不能超过 30 个字')
    const meta = ensureBooks(keys)
    const book = meta.books.find((b) => b.id === id)
    if (!book) throw new LedgerError('E_BOOK_NOT_FOUND', `账本不存在：${String(id)}`)
    const from = book.name
    if (from === clean) return { ...book }
    book.name = clean
    ctx.storage.set(keys.books, meta)
    log('info', 'ledger.book_renamed', { scope: keys.scope, id, from, to: clean })
    emitChanged({ reason: 'book_renamed', id })
    return { ...book }
  }

  function deleteBook(id, { confirm } = {}) {
    if (confirm !== true) {
      log('warn', 'ledger.book_delete_denied', { scope: keysFor().scope, id, reason: 'E_CONFIRM_REQUIRED' })
      throw new LedgerError('E_CONFIRM_REQUIRED', '删除账本需要二次确认（confirm: true）')
    }
    const keys = keysFor()
    let meta = ensureBooks(keys)
    if (meta.books.length <= 1) {
      log('warn', 'ledger.book_delete_denied', { scope: keys.scope, id, reason: 'E_LAST_BOOK' })
      throw new LedgerError('E_LAST_BOOK', '至少保留一个账本，不能删除最后一个账本')
    }
    const target = meta.books.find((b) => b.id === id)
    if (!target) throw new LedgerError('E_BOOK_NOT_FOUND', `账本不存在：${String(id)}`)
    if (id === meta.activeId) {
      const next = meta.books.find((b) => b.id !== id)
      switchBook(next.id)
      meta = normalizeMeta(ctx.storage.get(keys.books))
    }
    const stash = ctx.storage.get(stashPrefix(keys, id))
    const droppedRecords = Array.isArray(stash) ? stash.length : 0
    ctx.storage.remove(stashPrefix(keys, id))
    const remaining = normalizeMeta(ctx.storage.get(keys.books)) ?? meta
    const nextMeta = { ...remaining, books: remaining.books.filter((b) => b.id !== id) }
    ctx.storage.set(keys.books, nextMeta)
    log('info', 'ledger.book_deleted', {
      scope: keys.scope,
      id,
      name: target.name,
      droppedRecords,
      activeId: nextMeta.activeId,
    })
    emitChanged({ reason: 'book_deleted', id })
    return bookState(nextMeta, keys.scope)
  }

  function collectAll() {
    const keys = keysFor()
    const meta = ensureBooks(keys)
    const activeRecords = readRecords(keys)
    const recordsByBook = {}
    for (const b of meta.books) {
      if (b.id === meta.activeId) {
        recordsByBook[b.id] = activeRecords
      } else {
        const stored = ctx.storage.get(stashPrefix(keys, b.id))
        recordsByBook[b.id] = Array.isArray(stored) ? stored.filter(isRecordLike) : []
      }
    }
    return { keys, meta, recordsByBook }
  }

  function exportBackup() {
    const { keys, meta, recordsByBook } = collectAll()
    const data = buildBackup(meta.books, recordsByBook, now())
    const total = Object.values(recordsByBook).reduce((n, list) => n + list.length, 0)
    log('info', 'ledger.backup_exported', { scope: keys.scope, books: meta.books.length, records: total })
    return data
  }

  /**
   * 导入备份：先解析+校验，不合法拒绝并留痕；不带 confirm:true 时只返回预览。
   * @returns {{ ok: true, needsConfirm?: boolean, imported?: boolean, summary: object }}
   */
  function importBackup(text, { confirm } = {}) {
    const keys = keysFor()
    const parsed = parseBackupText(text)
    if (!parsed.ok) {
      log('warn', 'ledger.backup_rejected', { scope: keys.scope, reason: parsed.error })
      throw new LedgerError('E_BACKUP_INVALID', `备份文件不合法：${parsed.error}`)
    }
    const check = validateBackup(parsed.data)
    if (!check.ok) {
      log('warn', 'ledger.backup_rejected', {
        scope: keys.scope,
        reason: check.errors.slice(0, 5).join('；'),
        errors: check.errors.length,
      })
      throw new LedgerError('E_BACKUP_INVALID', `备份文件不合法：${check.errors.slice(0, 5).join('；')}`, {
        errors: check.errors,
      })
    }
    const data = parsed.data
    const total = data.books.reduce((n, b) => n + data.records[b.id].length, 0)
    const summary = {
      books: data.books.length,
      records: total,
      exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : null,
    }
    if (confirm !== true) {
      return { ok: true, needsConfirm: true, summary }
    }

    const oldMeta = normalizeMeta(ctx.storage.get(keys.books))
    if (oldMeta) {
      for (const b of oldMeta.books) ctx.storage.remove(stashPrefix(keys, b.id))
    }
    const newBooks = data.books.map((b) => ({
      id: b.id,
      name: String(b.name).trim(),
      createdAt: typeof b.createdAt === 'string' ? b.createdAt : null,
    }))
    const activeId = newBooks.some((b) => b.id === oldMeta?.activeId) ? oldMeta.activeId : newBooks[0].id
    for (const b of newBooks) {
      if (b.id === activeId) continue
      ctx.storage.set(stashPrefix(keys, b.id), data.records[b.id])
    }
    writeRecords(keys, data.records[activeId])
    ctx.storage.set(keys.books, { version: 3, activeId, books: newBooks })
    log('info', 'ledger.backup_imported', { scope: keys.scope, ...summary, activeId })
    emitChanged({ reason: 'backup_imported' })
    return { ok: true, imported: true, summary: { ...summary, activeId } }
  }

  function exportCsv() {
    const { keys, meta, recordsByBook } = collectAll()
    const { csv, rows } = buildCsv(meta.books, recordsByBook)
    log('info', 'ledger.csv_exported', { scope: keys.scope, books: meta.books.length, rows })
    return csv
  }

  /** AI 受控工具执行入口：纯函数结果 + 写回 + 留痕（ledger.ai_tool） */
  function runAiTool(name, args = {}) {
    const keys = keysFor()
    ensureBooks(keys)
    const before = readRecords(keys)
    const result = runTool(name, args, before)
    if (result.ok && result.records !== before) {
      writeRecords(keys, result.records)
      log('info', 'ledger.ai_tool', {
        scope: keys.scope,
        tool: String(name),
        ok: true,
        summary: result.summary ?? null,
      })
      emitChanged({ reason: 'ai_tool', tool: String(name) })
    } else {
      log(result.ok ? 'info' : 'warn', 'ledger.ai_tool', {
        scope: keys.scope,
        tool: String(name),
        ok: Boolean(result.ok),
        reply: result.ok ? result.reply : result.reply,
      })
    }
    return result
  }

  /** 本地规则模拟：解析一句话 → runAiTool */
  function runLocalCommand(text) {
    const parsed = parseLocalCommand(text)
    if (!parsed) {
      return {
        ok: false,
        reply: '没听懂这句。本地模拟只支持：记一笔 支出 餐饮 25 午饭 ｜ 撤销最近 1 笔 ｜ 查 本月 餐饮',
      }
    }
    return runAiTool(parsed.name, parsed.args)
  }

  /** 界面用统计（全部基于当前账本记录） */
  function statsFor(records, month) {
    const today = todayStr(now())
    return {
      total: summarizeRecords(records),
      month: monthTotals(records, month),
      todayIncome: todayIncome(records, today),
      pie: categoryTotals(records, month, 'expense'),
      trend: monthlyTrend(records, month, 6),
      months: [addMonths(month, -5), addMonths(month, -4), addMonths(month, -3), addMonths(month, -2), addMonths(month, -1), month],
      today,
    }
  }

  const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100

  /**
   * 点餐模块受控记账入口（M3）：
   *   side='user'     → 个人账本 expense，分类 food
   *   side='merchant' → 商家账本 income，分类 transferIn（OneLedger 无独立「餐饮收入」分类，
   *                     以 transferIn + 备注「餐饮收入」承载），并返回成本/利润
   * 不信任调用方：side 必须与当前壳角色一致，否则 E_LEDGER_ROLE_DENIED；同一订单按固定 recordId 幂等。
   */
  function recordFromOrder(payload) {
    const { side, order } = payload && typeof payload === 'object' ? payload : {}
    if (side !== 'user' && side !== 'merchant') {
      throw new LedgerError('E_ORDER_INVALID', 'side 只能是 user 或 merchant')
    }
    const expectedRole = side === 'merchant' ? 'merchant' : 'user'
    if (ctx.role !== expectedRole) {
      throw new LedgerError('E_LEDGER_ROLE_DENIED', `当前角色 ${ctx.role} 不能以 ${side} 侧记账`, {
        role: ctx.role,
        side,
      })
    }
    const orderId = typeof order?.id === 'string' ? order.id.trim().slice(0, 80) : ''
    if (!orderId) throw new LedgerError('E_ORDER_INVALID', '订单缺少 id')
    const total = round2(order?.total)
    if (!Number.isFinite(total) || total <= 0) {
      throw new LedgerError('E_ORDER_INVALID', '订单金额不合法')
    }
    const shopName = String(order?.shopName ?? '').trim().slice(0, 40) || '点餐商家'
    const keys = keysFor()
    const meta = ensureBooks(keys)
    const records = readRecords(keys)
    const isMerchant = side === 'merchant'
    const cost = isMerchant ? round2(Math.max(0, Number(order?.cost) || 0)) : 0
    const profit = isMerchant ? round2(total - cost) : null
    const recordId = `order-${isMerchant ? 'm' : 'u'}-${orderId}`
    const existing = records.find((r) => r.id === recordId)
    if (existing) {
      return {
        ok: true,
        side,
        scope: keys.scope,
        recordId: existing.id,
        duplicate: true,
        record: { ...existing },
        cost,
        profit,
      }
    }
    const t = now()
    const note = (
      isMerchant
        ? `餐饮收入 ${shopName} 订单${orderId} 成本${cost} 利润${profit}`
        : `点餐 ${shopName} 订单${orderId}`
    ).slice(0, 120)
    const created = addRecord({
      id: recordId,
      date: todayStr(t),
      time: timeStr(t),
      kind: isMerchant ? 'income' : 'expense',
      cat: isMerchant ? 'transferIn' : 'food',
      note,
      amount: total,
      source: 'manual',
    })
    log('info', 'ledger.order_recorded', {
      scope: keys.scope,
      side,
      bookId: meta.activeId,
      orderId,
      recordId: created.id,
      amount: total,
      cat: created.cat,
    })
    return {
      ok: true,
      side,
      scope: keys.scope,
      recordId: created.id,
      duplicate: false,
      record: { ...created },
      cost,
      profit,
    }
  }

  return {
    keys: () => keysFor(),
    role: () => ctx.role,
    init,
    listBooks,
    getRecords,
    addRecord,
    updateRecord,
    deleteRecord,
    replaceRecords,
    createBook,
    switchBook,
    renameBook,
    deleteBook,
    exportBackup,
    importBackup,
    exportCsv,
    runAiTool,
    runLocalCommand,
    statsFor,
    ledgerRecordFromOrder: recordFromOrder,
    currentMonth: () => monthKeyOf(todayStr(now())),
  }
}
