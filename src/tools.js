/**
 * AI 受控工具（从 OneLedger v2.0.0 src/tools.js 迁移，口径一致）。
 *
 * - 7 个工具：add_record / update_record / delete_records / delete_recent /
 *   query_records / wipe_month / reset_demo_data
 * - runTool(name, args, records) 是纯函数：不直接碰存储，返回
 *   { ok, records, reply, summary?, record? }，由调用方（core）经 ctx.storage 写回并留痕。
 * - 本轮不接在线 AI：界面用 parseLocalCommand 做「本地规则模拟」（离线）。
 */
import {
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
  categoryName,
  resolveCategory,
  categoriesOf,
  isRealDate,
  isRealTime,
  todayStr,
  timeStr,
  round2,
  newId,
  byTimeDesc,
  monthKeyOf,
  monthBounds,
  addMonths,
  buildDemoRecords,
} from './model.js'

export const TOOLS = Object.freeze([
  {
    type: 'function',
    function: {
      name: 'add_record',
      description: '新增一条收支记录',
      parameters: {
        type: 'object',
        properties: {
          amount: { type: 'number', description: '金额，必须大于 0' },
          category: { type: 'string', description: '分类名（支出/收入分类之一）' },
          type: { type: 'string', enum: ['expense', 'income'], description: '类型，默认 expense' },
          date: { type: 'string', description: '日期 YYYY-MM-DD，默认今天' },
          time: { type: 'string', description: '时间 HH:mm，默认当前' },
          note: { type: 'string', description: '备注' },
        },
        required: ['amount', 'category'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_record',
      description: '按 id 修改一条记录',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '记录 id' },
          amount: { type: 'number', description: '新金额' },
          category: { type: 'string', description: '新分类' },
          type: { type: 'string', enum: ['expense', 'income'], description: '新类型' },
          date: { type: 'string', description: '新日期 YYYY-MM-DD' },
          time: { type: 'string', description: '新时间 HH:mm' },
          note: { type: 'string', description: '新备注' },
        },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_records',
      description: '按 id 列表删除记录',
      parameters: {
        type: 'object',
        properties: {
          ids: { type: 'array', items: { type: 'string' }, description: '要删除的记录 id 列表' },
        },
        required: ['ids'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_recent',
      description: '删除最近 N 笔记录（按日期+时间倒序）',
      parameters: {
        type: 'object',
        properties: {
          count: { type: 'number', description: '删除笔数 1~20，默认 1' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'query_records',
      description: '按条件查询记录（from/to/type/category/keyword/limit）',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: '起始日期 YYYY-MM-DD' },
          to: { type: 'string', description: '结束日期 YYYY-MM-DD' },
          type: { type: 'string', enum: ['expense', 'income'], description: '类型' },
          category: { type: 'string', description: '分类' },
          keyword: { type: 'string', description: '备注关键词' },
          limit: { type: 'number', description: '返回条数 1~100，默认 30' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'wipe_month',
      description: '清空某个月份的全部记录',
      parameters: {
        type: 'object',
        properties: {
          month: { type: 'string', description: '月份 YYYY-MM' },
        },
        required: ['month'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'reset_demo_data',
      description: '用演示数据替换当前账本记录',
      parameters: { type: 'object', properties: {} },
    },
  },
])

export function describe(item) {
  const type = item.kind === 'income' ? '收入' : '支出'
  return `${String(item.date).slice(5)} ${type} ${categoryName(item.cat)} ¥${round2(item.amount)}${item.note ? ` ${item.note}` : ''}`
}

function unknownCategoryMessage(raw, kind) {
  const text = String(raw ?? '（空）')
  const other = kind === 'income' ? '支出' : '收入'
  const otherPool = other === '收入' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES
  const pool = categoriesOf(kind)
  if (otherPool.some((c) => c.id === text || c.name === text)) {
    return `分类「${text}」不属于${kind === 'income' ? '收入' : '支出'}分类，请使用${kind === 'income' ? '收入' : '支出'}分类`
  }
  return `分类不存在：${text}（可用：${pool.map((c) => c.name).join('、')}）`
}

function sumOf(records) {
  return round2(records.reduce((n, r) => n + (Number(r.amount) || 0), 0))
}

/**
 * 纯函数：在给定记录列表上执行工具，返回新列表与新回复。
 * @returns {{ ok: boolean, records: Array, reply: string, summary?: any, record?: any }}
 */
export function runTool(name, args = {}, records = []) {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
  const list = Array.isArray(records) ? records : []
  const fail = (reply) => ({ ok: false, records: list, reply })

  switch (name) {
    case 'add_record': {
      const kind = a.type === 'income' ? 'income' : 'expense'
      const amount = Number(a.amount)
      if (!Number.isFinite(amount) || amount <= 0) return fail('金额必须大于 0')
      const category = resolveCategory(a.category, kind)
      if (!category) return fail(unknownCategoryMessage(a.category, kind))
      const date = a.date === undefined || a.date === null || a.date === '' ? todayStr() : String(a.date)
      if (!isRealDate(date)) return fail(`日期不合法：${date}（需要 YYYY-MM-DD）`)
      const time = a.time === undefined || a.time === null || a.time === '' ? timeStr() : String(a.time)
      if (!isRealTime(time)) return fail(`时间不合法：${time}（需要 HH:mm）`)
      const note = typeof a.note === 'string' ? a.note.trim().slice(0, 120) : ''
      const record = {
        id: newId('m'),
        date,
        time,
        cat: category.id,
        note,
        amount: round2(amount),
        kind,
        source: 'ai',
      }
      return {
        ok: true,
        records: [record, ...list],
        reply: `已记账：${describe(record)}`,
        summary: describe(record),
        record,
      }
    }

    case 'update_record': {
      const id = String(a.id ?? '')
      const idx = list.findIndex((r) => r.id === id)
      if (idx < 0) return fail(`找不到记录：${id || '（缺少 id）'}`)
      const existing = list[idx]
      const kind = a.type === 'income' || a.type === 'expense' ? a.type : existing.kind
      let cat = existing.cat
      if (a.category !== undefined && a.category !== '') {
        const c = resolveCategory(a.category, kind)
        if (!c) return fail(unknownCategoryMessage(a.category, kind))
        cat = c.id
      } else if (a.type !== undefined && kind !== existing.kind) {
        const c = resolveCategory(existing.cat, kind)
        if (!c) {
          return fail(
            `原分类 ${categoryName(existing.cat)} 不属于${kind === 'income' ? '收入' : '支出'}分类，请同时指定 category`,
          )
        }
        cat = c.id
      }
      const next = { ...existing, kind, cat }
      if (a.amount !== undefined) {
        const amount = Number(a.amount)
        if (!Number.isFinite(amount) || amount <= 0) return fail('金额必须大于 0')
        next.amount = round2(amount)
      }
      if (a.date !== undefined) {
        const date = String(a.date)
        if (!isRealDate(date)) return fail(`日期不合法：${date}（需要 YYYY-MM-DD）`)
        next.date = date
      }
      if (a.time !== undefined) {
        const time = String(a.time)
        if (!isRealTime(time)) return fail(`时间不合法：${time}（需要 HH:mm）`)
        next.time = time
      }
      if (a.note !== undefined) next.note = String(a.note).trim().slice(0, 120)
      const out = [...list]
      out[idx] = next
      return { ok: true, records: out, reply: `已更新：${describe(next)}`, summary: describe(next), record: next }
    }

    case 'delete_records': {
      const ids = Array.isArray(a.ids) ? a.ids.map(String) : []
      if (ids.length === 0) return fail('需要提供要删除的记录 ids')
      const set = new Set(ids)
      const hit = list.filter((r) => set.has(r.id))
      if (hit.length === 0) return fail('没有找到要删除的记录')
      const next = list.filter((r) => !set.has(r.id))
      return {
        ok: true,
        records: next,
        reply: `已删除 ${hit.length} 笔：${hit.map(describe).join('；')}`,
        summary: { count: hit.length },
      }
    }

    case 'delete_recent': {
      const count = a.count === undefined ? 1 : Number(a.count)
      if (!Number.isInteger(count) || count < 1 || count > 20) return fail('count 必须是 1~20 的整数')
      if (list.length === 0) return fail('当前账本没有记录')
      const drop = new Set([...list].sort(byTimeDesc).slice(0, count).map((r) => r.id))
      const hit = list.filter((r) => drop.has(r.id))
      const next = list.filter((r) => !drop.has(r.id))
      return {
        ok: true,
        records: next,
        reply: `已删除最近 ${hit.length} 笔：${hit.map(describe).join('；')}`,
        summary: { count: hit.length },
      }
    }

    case 'query_records': {
      const from = a.from ? String(a.from) : ''
      const to = a.to ? String(a.to) : ''
      if (from && !isRealDate(from)) return fail(`from 不合法：${from}（需要 YYYY-MM-DD）`)
      if (to && !isRealDate(to)) return fail(`to 不合法：${to}（需要 YYYY-MM-DD）`)
      const type = a.type === 'income' || a.type === 'expense' ? a.type : ''
      let cat = ''
      if (a.category !== undefined && a.category !== null && a.category !== '') {
        const c = type
          ? resolveCategory(a.category, type)
          : resolveCategory(a.category, 'expense') ?? resolveCategory(a.category, 'income')
        if (!c) return fail(unknownCategoryMessage(a.category, type || 'expense'))
        cat = c.id
      }
      const keyword = typeof a.keyword === 'string' ? a.keyword.trim().toLowerCase() : ''
      const limit = a.limit === undefined ? 30 : Number(a.limit)
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) return fail('limit 必须是 1~100 的整数')
      const all = list
        .filter((r) => {
          if (from && r.date < from) return false
          if (to && r.date > to) return false
          if (type && r.kind !== type) return false
          if (cat && r.cat !== cat) return false
          if (keyword) {
            const hay = `${r.note ?? ''} ${categoryName(r.cat)} ${r.amount}`.toLowerCase()
            if (!hay.includes(keyword)) return false
          }
          return true
        })
        .sort(byTimeDesc)
      const shown = all.slice(0, limit)
      const reply = JSON.stringify({
        命中: all.length,
        返回: shown.length,
        合计: {
          收入: sumOf(all.filter((r) => r.kind === 'income')),
          支出: sumOf(all.filter((r) => r.kind === 'expense')),
        },
        记录: shown.map((r) => ({
          id: r.id,
          date: r.date,
          time: r.time,
          type: r.kind === 'income' ? '收入' : '支出',
          category: categoryName(r.cat),
          amount: r.amount,
          note: r.note,
        })),
      })
      return { ok: true, records: list, reply }
    }

    case 'wipe_month': {
      const month = String(a.month ?? '')
      if (!/^\d{4}-\d{2}$/.test(month)) return fail('month 必须是 YYYY-MM')
      const hit = list.filter((r) => String(r.date).startsWith(month))
      if (hit.length === 0) return { ok: true, records: list, reply: `${month} 没有记录，无需清空` }
      const next = list.filter((r) => !String(r.date).startsWith(month))
      return {
        ok: true,
        records: next,
        reply: `已清空 ${month} 共 ${hit.length} 笔：收入 ¥${sumOf(hit.filter((r) => r.kind === 'income'))}，支出 ¥${sumOf(hit.filter((r) => r.kind === 'expense'))}`,
        summary: { count: hit.length },
      }
    }

    case 'reset_demo_data': {
      const demo = buildDemoRecords(todayStr())
      return { ok: true, records: demo, reply: `已重置为演示数据（${demo.length} 笔）`, summary: { count: demo.length } }
    }

    default:
      return fail(`未知工具：${String(name)}`)
  }
}

/**
 * 本地规则模拟（离线，不接在线 AI）：
 *   记一笔 支出 餐饮 25 午饭 / 记一笔 收入 生活费 1500 本月生活费
 *   撤销最近 1 笔 / 删除最近 2 笔
 *   查 本月 / 查 上个月 餐饮 / 查 收入 / 查 本月 支出 餐饮
 * 返回 { name, args }（交给 runTool 执行）或 null（无法理解）。
 */
export function parseLocalCommand(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return null

  let m = raw.match(/^(?:记一笔|记一笔账|记账|记一下)\s*(支出|收入)?\s*([^\s\d]+)\s*[¥￥]?(\d+(?:\.\d{1,2})?)\s*(.*)$/)
  if (m) {
    const kind = m[1] === '收入' ? 'income' : 'expense'
    const args = { type: kind, category: m[2], amount: Number(m[3]) }
    if (m[4].trim()) args.note = m[4].trim()
    return { name: 'add_record', args }
  }

  m = raw.match(/^(?:撤销|删掉|删除)\s*(?:最近|最后)\s*(\d+)?\s*(?:笔|条)?$/)
  if (m) return { name: 'delete_recent', args: { count: m[1] ? Number(m[1]) : 1 } }

  m = raw.match(/^(?:查一下|查询|查)\s*(.*)$/)
  if (m) {
    let rest = m[1].trim()
    const args = {}
    if (/上个月|上月/.test(rest)) {
      const month = monthKeyOf(todayStr())
      const prevBounds = monthBounds(addMonths(month, -1))
      args.from = prevBounds.from
      args.to = prevBounds.to
      rest = rest.replace(/上个月|上月/g, '')
    } else if (/本月|这月|这个月/.test(rest)) {
      const bounds = monthBounds(monthKeyOf(todayStr()))
      args.from = bounds.from
      args.to = bounds.to
      rest = rest.replace(/本月|这月|这个月/g, '')
    }
    if (/收入/.test(rest)) {
      args.type = 'income'
      rest = rest.replace(/收入/g, '')
    } else if (/支出|花销|花费/.test(rest)) {
      args.type = 'expense'
      rest = rest.replace(/支出|花销|花费/g, '')
    }
    const all = [...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES].sort((a, b) => b.name.length - a.name.length)
    for (const c of all) {
      if (rest.includes(c.name)) {
        const hit = resolveCategory(c.name, args.type)
        if (hit) {
          args.category = c.name
          rest = rest.replace(c.name, '')
          break
        }
      }
    }
    rest = rest.replace(/[，。,.！!？?\s]+/g, '')
    if (rest) args.keyword = rest
    return { name: 'query_records', args }
  }

  return null
}

export const LOCAL_COMMAND_HINT =
  '本地规则模拟（离线，不接在线 AI）：记一笔 支出 餐饮 25 午饭 ｜ 撤销最近 1 笔 ｜ 查 本月 餐饮'

export { categoryName }
