/**
 * M5 演示模块用的最小账本接口：只接受演示前缀 id（demo- / order-u- / order-m-），
 * 不暴露整个 ledger core。纯 JS，index.jsx 与测试共用同一实现。
 */
import { LedgerError } from './core.js'

const DEMO_ID_RE = /^(demo-|order-[um]-)/
const isDemoRecordId = (id) => typeof id === 'string' && DEMO_ID_RE.test(id)

export function createLedgerDemoApi(core) {
  function ledgerDemoAdd(records = []) {
    const list = Array.isArray(records) ? records : []
    const existing = new Set(core.getRecords().map((r) => r.id))
    let added = 0
    for (const r of list) {
      if (!isDemoRecordId(r?.id)) {
        throw new LedgerError('E_DEMO_RECORD_ID', 'ledgerDemoAdd 只接受演示前缀 id（demo- / order-u- / order-m-）')
      }
      if (existing.has(r.id)) continue
      core.addRecord(r)
      existing.add(r.id)
      added += 1
    }
    return { added }
  }

  function ledgerDemoReset({ recordIds = [] } = {}) {
    const ids = Array.isArray(recordIds) ? recordIds : []
    const existing = new Set(core.getRecords().map((r) => r.id))
    let removed = 0
    for (const id of ids) {
      if (!isDemoRecordId(id)) {
        throw new LedgerError('E_DEMO_RECORD_ID', 'ledgerDemoReset 只接受演示前缀 id（demo- / order-u- / order-m-）')
      }
      if (!existing.has(id)) continue
      core.deleteRecord(id)
      existing.delete(id)
      removed += 1
    }
    return { removed }
  }

  return { ledgerDemoAdd, ledgerDemoReset }
}
