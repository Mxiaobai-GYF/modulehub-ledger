/**
 * OneLedger 数据模型（纯 JS，无 DOM/React 依赖）。
 * 分类、记录形状与 v2.0.0 保持一致：
 *   { id, date:'YYYY-MM-DD', time:'HH:mm', cat:<分类id>, note, amount:<number>, kind:'expense'|'income', source:'manual'|'ai' }
 */

export const EXPENSE_CATEGORIES = Object.freeze([
  { id: 'food', name: '正餐', color: '#E07A5F' },
  { id: 'snack', name: '零食', color: '#F2CC8F' },
  { id: 'daily', name: '日用', color: '#81B29A' },
  { id: 'utility', name: '缴费', color: '#3D8FA3' },
  { id: 'fruit', name: '水果', color: '#E9C46A' },
  { id: 'fun', name: '娱乐', color: '#9D7BD8' },
  { id: 'transfer', name: '转账', color: '#B5838D' },
  { id: 'transport', name: '交通', color: '#4F9DDE' },
  { id: 'education', name: '教育', color: '#2A9D8F' },
  { id: 'express', name: '快递代取', color: '#D4A373' },
  { id: 'digital', name: '数码', color: '#5E6472' },
  { id: 'saving', name: '存款', color: '#264653' },
  { id: 'other', name: '其他', color: '#8D99AE' },
])

export const INCOME_CATEGORIES = Object.freeze([
  { id: 'living', name: '生活费', color: '#2A9D8F' },
  { id: 'knowledge', name: '知识收入', color: '#4F9DDE' },
  { id: 'transferIn', name: '转入', color: '#B5838D' },
])

export const CATEGORY_MAP = new Map(
  [...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES].map((c) => [c.id, c]),
)

export const CATEGORY_ALIASES = Object.freeze({
  吃饭: 'food',
  餐饮: 'food',
  饭: 'food',
  零食: 'snack',
  日用: 'daily',
  日用品: 'daily',
  缴费: 'utility',
  水电: 'utility',
  水电网费: 'utility',
  水果: 'fruit',
  娱乐: 'fun',
  玩乐: 'fun',
  转账: 'transfer',
  交通: 'transport',
  出行: 'transport',
  教育: 'education',
  学习: 'education',
  快递: 'express',
  代取: 'express',
  快递代取: 'express',
  数码: 'digital',
  存款: 'saving',
  存钱: 'saving',
  其他: 'other',
  生活费: 'living',
  知识收入: 'knowledge',
  稿费: 'knowledge',
  知识: 'knowledge',
  转入: 'transferIn',
})

export function categoriesOf(kind) {
  return kind === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES
}

export function categoryName(id) {
  return CATEGORY_MAP.get(id)?.name ?? id
}

export function categoryColor(id) {
  return CATEGORY_MAP.get(id)?.color ?? '#8D99AE'
}

/** 只认精确分类 id / 分类名 / 别名；找不到返回 null */
export function resolveCategory(nameOrId, kind) {
  if (nameOrId === undefined || nameOrId === null) return null
  const raw = String(nameOrId).trim()
  if (!raw) return null
  if (CATEGORY_ALIASES[raw]) {
    const c = CATEGORY_MAP.get(CATEGORY_ALIASES[raw])
    if (c) return c
  }
  const pool = kind ? categoriesOf(kind) : [...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES]
  return pool.find((c) => c.id === raw || c.name === raw) ?? null
}

export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100
}

export function pad2(n) {
  return String(n).padStart(2, '0')
}

export function todayStr(now = new Date()) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
}

export function timeStr(now = new Date()) {
  return `${pad2(now.getHours())}:${pad2(now.getMinutes())}`
}

export function monthKeyOf(date) {
  return String(date).slice(0, 7)
}

export function addMonths(monthKey, delta) {
  const [y, m] = String(monthKey).split('-').map(Number)
  const d = new Date(y, m - 1 + delta, 1)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`
}

export function monthBounds(monthKey) {
  const [y, m] = String(monthKey).split('-').map(Number)
  const last = new Date(y, m, 0).getDate()
  return { from: `${monthKey}-01`, to: `${monthKey}-${pad2(last)}` }
}

export function isRealDate(str) {
  if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return false
  const [y, m, d] = str.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d
}

export function isRealTime(str) {
  if (typeof str !== 'string' || !/^\d{2}:\d{2}$/.test(str)) return false
  const [h, m] = str.split(':').map(Number)
  return h >= 0 && h <= 23 && m >= 0 && m <= 59
}

export function newId(prefix = 'r') {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
}

export function isRecordLike(r) {
  return Boolean(r && typeof r === 'object' && !Array.isArray(r) && typeof r.id === 'string' && r.id)
}

/** 按日期+时间倒序（新在前） */
export function byTimeDesc(a, b) {
  if (a.date !== b.date) return String(a.date) < String(b.date) ? 1 : -1
  if (a.time !== b.time) return String(a.time) < String(b.time) ? 1 : -1
  return String(a.id) < String(b.id) ? 1 : -1
}

/**
 * 校验并归一化一条记录（新增用完整校验；更新时先合并再调用）。
 * @returns {{ ok: boolean, errors: string[], value: object|null }}
 */
export function validateRecordInput(input, { fallbackDate, fallbackTime } = {}) {
  const errors = []
  const src = input && typeof input === 'object' ? input : {}
  const kind = src.kind === 'income' ? 'income' : 'expense'
  if (src.kind !== undefined && src.kind !== 'income' && src.kind !== 'expense') {
    errors.push('kind 只能是 expense 或 income')
  }
  const amount = Number(src.amount)
  if (!Number.isFinite(amount) || amount <= 0) errors.push('金额必须是大于 0 的数字')
  const date = src.date === undefined || src.date === null || src.date === '' ? fallbackDate : String(src.date)
  if (!isRealDate(date)) errors.push(`日期不合法：${String(src.date)}（需要 YYYY-MM-DD）`)
  const time = src.time === undefined || src.time === null || src.time === '' ? fallbackTime : String(src.time)
  if (!isRealTime(time)) errors.push(`时间不合法：${String(src.time)}（需要 HH:mm）`)
  const cat = src.cat === undefined || src.cat === null ? '' : String(src.cat)
  if (!cat) errors.push('缺少分类 cat')
  else if (CATEGORY_MAP.has(cat)) {
    if (!categoriesOf(kind).some((c) => c.id === cat)) {
      errors.push(`分类 ${categoryName(cat)} 不属于${kind === 'income' ? '收入' : '支出'}分类`)
    }
  } else {
    errors.push(`未知分类：${cat}`)
  }
  const note = src.note === undefined || src.note === null ? '' : String(src.note)
  if (note.length > 120) errors.push('备注不能超过 120 个字')
  const source = src.source === 'ai' ? 'ai' : 'manual'
  if (errors.length > 0) return { ok: false, errors, value: null }
  return {
    ok: true,
    errors,
    value: {
      id: typeof src.id === 'string' && src.id ? src.id : newId('r'),
      date,
      time,
      cat,
      note,
      amount: round2(amount),
      kind,
      source,
    },
  }
}

function sum(records) {
  return records.reduce((n, r) => n + (Number(r.amount) || 0), 0)
}

/** 总账单：全部记录的收支合计 */
export function summarize(records) {
  const list = Array.isArray(records) ? records : []
  const income = round2(sum(list.filter((r) => r.kind === 'income')))
  const expense = round2(sum(list.filter((r) => r.kind === 'expense')))
  return { count: list.length, income, expense, balance: round2(income - expense) }
}

export function monthTotals(records, month) {
  const list = (Array.isArray(records) ? records : []).filter((r) => String(r.date).startsWith(month))
  return summarize(list)
}

export function todayIncome(records, today) {
  return round2(
    sum(
      (Array.isArray(records) ? records : []).filter(
        (r) => r.kind === 'income' && String(r.date) === today,
      ),
    ),
  )
}

/** 某月某类型按分类汇总（金额倒序） */
export function categoryTotals(records, month, kind = 'expense') {
  const totals = new Map()
  for (const r of Array.isArray(records) ? records : []) {
    if (r.kind !== kind || !String(r.date).startsWith(month)) continue
    totals.set(r.cat, (totals.get(r.cat) ?? 0) + (Number(r.amount) || 0))
  }
  return [...totals.entries()]
    .map(([cat, amount]) => ({
      cat,
      name: categoryName(cat),
      color: categoryColor(cat),
      amount: round2(amount),
    }))
    .sort((a, b) => b.amount - a.amount)
}

/** 近 count 个月（含 endMonth）收支折线数据 */
export function monthlyTrend(records, endMonth, count = 6) {
  const list = Array.isArray(records) ? records : []
  const out = []
  for (let i = count - 1; i >= 0; i -= 1) {
    const month = addMonths(endMonth, -i)
    const t = monthTotals(list, month)
    out.push({ month, label: month.slice(5), income: t.income, expense: t.expense })
  }
  return out
}

function csvCell(value) {
  const s = String(value ?? '')
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/**
 * CSV 导出（全部账本）：表头 时间,类型,分类,金额,备注,所属账本
 * 每条记录一行，时间列为 `日期 时间`。
 */
export function buildCsv(books, recordsByBook) {
  const lines = ['时间,类型,分类,金额,备注,所属账本']
  let rows = 0
  for (const book of books) {
    const records = [...((recordsByBook[book.id] ?? []))].sort(byTimeDesc)
    for (const r of records) {
      lines.push(
        [
          csvCell(`${r.date} ${r.time}`),
          csvCell(r.kind === 'income' ? '收入' : '支出'),
          csvCell(categoryName(r.cat)),
          Number(r.amount).toFixed(2),
          csvCell(r.note ?? ''),
          csvCell(book.name),
        ].join(','),
      )
      rows += 1
    }
  }
  return { csv: lines.join('\n'), rows }
}

/** 演示数据（reset_demo_data 工具用）：固定 6 笔，日期相对 today */
export function buildDemoRecords(today = todayStr()) {
  const month = monthKeyOf(today)
  return [
    { id: 'demo-1', date: `${month}-02`, time: '08:30', cat: 'food', note: '早餐豆浆油条', amount: 8, kind: 'expense', source: 'ai' },
    { id: 'demo-2', date: `${month}-05`, time: '12:10', cat: 'food', note: '午饭盖饭', amount: 22, kind: 'expense', source: 'ai' },
    { id: 'demo-3', date: `${month}-09`, time: '18:40', cat: 'transport', note: '地铁', amount: 6, kind: 'expense', source: 'ai' },
    { id: 'demo-4', date: `${month}-12`, time: '20:15', cat: 'fun', note: '电影票', amount: 45, kind: 'expense', source: 'ai' },
    { id: 'demo-5', date: `${month}-15`, time: '09:00', cat: 'living', note: '本月生活费', amount: 1500, kind: 'income', source: 'ai' },
    { id: 'demo-6', date: `${month}-18`, time: '14:20', cat: 'daily', note: '洗衣液', amount: 32.5, kind: 'expense', source: 'ai' },
  ]
}
