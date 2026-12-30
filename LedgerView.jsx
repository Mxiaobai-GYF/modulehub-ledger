import { useEffect, useState } from 'react'
import {
  categoriesOf,
  categoryName,
  todayStr,
  timeStr,
  byTimeDesc,
} from './src/model.js'
import { LOCAL_COMMAND_HINT } from './src/tools.js'
import './src/ledger.css'

function fmt(n) {
  return Number(n || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function defaultForm(kind = 'expense') {
  return { kind, cat: kind === 'income' ? 'living' : 'food', amount: '', date: todayStr(), time: timeStr(), note: '' }
}

function PieChart({ data }) {
  const total = data.reduce((n, d) => n + d.amount, 0)
  if (total <= 0) return <p className="ol-empty">本月还没有支出。</p>
  const cx = 80
  const cy = 80
  const r = 70
  let angle = -Math.PI / 2
  const slices = data.map((d) => {
    const sweep = (d.amount / total) * Math.PI * 2
    const x1 = cx + r * Math.cos(angle)
    const y1 = cy + r * Math.sin(angle)
    const x2 = cx + r * Math.cos(angle + sweep)
    const y2 = cy + r * Math.sin(angle + sweep)
    const large = sweep > Math.PI ? 1 : 0
    angle += sweep
    return { ...d, d: `M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z` }
  })
  return (
    <div className="ol-pie">
      <svg viewBox="0 0 160 160" width="160" height="160" role="img" aria-label="本月支出分类饼图">
        {data.length === 1 ? (
          <circle cx={cx} cy={cy} r={r} fill={data[0].color} />
        ) : (
          slices.map((s) => <path key={s.cat} d={s.d} fill={s.color} stroke="#fff" strokeWidth="1" />)
        )}
      </svg>
      <ul className="ol-legend">
        {data.map((d) => (
          <li key={d.cat}>
            <span className="ol-dot" style={{ background: d.color }} />
            {d.name} ¥{fmt(d.amount)}
            <em>{((d.amount / total) * 100).toFixed(0)}%</em>
          </li>
        ))}
      </ul>
    </div>
  )
}

function LineChart({ trend }) {
  const W = 440
  const H = 210
  const padL = 52
  const padR = 16
  const padT = 16
  const padB = 30
  const max = Math.max(1, ...trend.flatMap((t) => [t.income, t.expense]))
  const stepX = trend.length > 1 ? (W - padL - padR) / (trend.length - 1) : 0
  const x = (i) => padL + stepX * i
  const y = (v) => padT + (1 - v / max) * (H - padT - padB)
  const pathOf = (key) =>
    trend.map((t, i) => `${i === 0 ? 'M' : 'L'} ${x(i).toFixed(1)} ${y(t[key]).toFixed(1)}`).join(' ')
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="ol-line" role="img" aria-label="近 6 个月收支折线图">
      {[0, 0.5, 1].map((k) => (
        <g key={k}>
          <line x1={padL} x2={W - padR} y1={y(max * k)} y2={y(max * k)} stroke="currentColor" strokeOpacity="0.15" />
          <text x={padL - 6} y={y(max * k) + 4} textAnchor="end" fontSize="10" fill="currentColor" opacity="0.65">
            {Math.round(max * k)}
          </text>
        </g>
      ))}
      {trend.map((t, i) => (
        <text key={t.month} x={x(i)} y={H - 10} textAnchor="middle" fontSize="10" fill="currentColor" opacity="0.65">
          {t.label}
        </text>
      ))}
      <path d={pathOf('income')} fill="none" stroke="#2A9D8F" strokeWidth="2" />
      <path d={pathOf('expense')} fill="none" stroke="#E07A5F" strokeWidth="2" />
      {trend.map((t, i) => (
        <g key={`pt-${t.month}`}>
          <circle cx={x(i)} cy={y(t.income)} r="2.5" fill="#2A9D8F" />
          <circle cx={x(i)} cy={y(t.expense)} r="2.5" fill="#E07A5F" />
        </g>
      ))}
    </svg>
  )
}

export default function LedgerView({ ctx, core }) {
  const [tick, setTick] = useState(0)
  const [month, setMonth] = useState(() => core.currentMonth())
  const [editingId, setEditingId] = useState(null)
  const [form, setForm] = useState(() => defaultForm('expense'))
  const [message, setMessage] = useState(null)
  const [armedBookId, setArmedBookId] = useState(null)
  const [pendingImport, setPendingImport] = useState(null)
  const [aiInput, setAiInput] = useState('')
  const [aiReply, setAiReply] = useState('')
  const role = ctx.role

  useEffect(() => {
    try {
      core.init()
    } catch (err) {
      setMessage({ type: 'error', text: err?.message ?? String(err) })
    }
    setEditingId(null)
    setArmedBookId(null)
    setPendingImport(null)
    setAiReply('')
    setTick((n) => n + 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role])

  const run = (fn) => {
    try {
      fn()
      setTick((n) => n + 1)
      return true
    } catch (err) {
      setMessage({ type: 'error', text: err?.message ?? String(err) })
      setTick((n) => n + 1)
      return false
    }
  }

  const bookState = core.listBooks()
  const records = core.getRecords()
  const stats = core.statsFor(records, month)
  const monthRecords = records.filter((r) => String(r.date).startsWith(month)).sort(byTimeDesc)
  const activeBook = bookState.books.find((b) => b.id === bookState.activeId) ?? bookState.books[0]
  const scopeLabel = bookState.scope === 'merchant' ? '商家账本' : '个人账本'
  void tick

  const changeKind = (kind) => {
    setForm((f) => ({ ...f, kind, cat: kind === 'income' ? 'living' : 'food' }))
  }

  const submitRecord = (e) => {
    e.preventDefault()
    const payload = {
      kind: form.kind,
      cat: form.cat,
      amount: Number(form.amount),
      date: form.date,
      time: form.time,
      note: form.note,
    }
    run(() => {
      if (editingId) {
        core.updateRecord(editingId, payload)
        setMessage({ type: 'ok', text: '已保存修改' })
      } else {
        core.addRecord(payload)
        setMessage({ type: 'ok', text: '已记一笔' })
      }
      setEditingId(null)
      setArmedBookId(null)
      setForm((f) => ({ ...defaultForm(f.kind), date: f.date || todayStr() }))
    })
  }

  const startEdit = (r) => {
    setEditingId(r.id)
    setForm({
      kind: r.kind,
      cat: r.cat,
      amount: String(r.amount),
      date: r.date,
      time: r.time,
      note: r.note ?? '',
    })
    setMessage(null)
    setArmedBookId(null)
  }

  const removeRecord = (r) => {
    const label = `${r.date} ${categoryName(r.cat)} ¥${fmt(r.amount)}`
    if (!window.confirm(`删除这笔记录？\n${label}`)) return
    run(() => {
      core.deleteRecord(r.id)
      if (editingId === r.id) {
        setEditingId(null)
        setForm(defaultForm('expense'))
      }
      setMessage({ type: 'ok', text: '已删除 1 笔' })
    })
  }

  const switchBook = (id) => {
    run(() => {
      core.switchBook(id)
      setEditingId(null)
      setArmedBookId(null)
      setPendingImport(null)
      setMessage({ type: 'ok', text: '已切换账本' })
    })
  }

  const newBook = () => {
    const name = window.prompt('新账本名称（最多 30 字）', '')
    if (name === null) return
    run(() => {
      const book = core.createBook(name)
      core.switchBook(book.id)
      setMessage({ type: 'ok', text: `已新建并切换到「${book.name}」` })
    })
  }

  const renameBook = () => {
    if (!activeBook) return
    const name = window.prompt('账本新名称（最多 30 字）', activeBook.name)
    if (name === null) return
    run(() => {
      core.renameBook(activeBook.id, name)
      setMessage({ type: 'ok', text: '已改名' })
    })
  }

  const deleteBook = () => {
    if (!activeBook) return
    if (armedBookId !== activeBook.id) {
      setArmedBookId(activeBook.id)
      return
    }
    run(() => {
      core.deleteBook(activeBook.id, { confirm: true })
      setArmedBookId(null)
      setEditingId(null)
      setPendingImport(null)
      setMessage({ type: 'ok', text: '已删除账本' })
    })
  }

  const download = (filename, content, mime) => {
    const blob = new Blob([content], { type: mime })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const exportBackup = () => {
    run(() => {
      const data = core.exportBackup()
      download(`OneLedger-备份-${todayStr()}.json`, JSON.stringify(data, null, 2), 'application/json')
      setMessage({ type: 'ok', text: `已导出备份：${data.books.length} 个账本` })
    })
  }

  const pickImport = (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const res = core.importBackup(String(reader.result ?? ''), { confirm: false })
        setPendingImport({ text: String(reader.result ?? ''), summary: res.summary })
        setMessage(null)
      } catch (err) {
        setPendingImport(null)
        setMessage({ type: 'error', text: err?.message ?? String(err) })
      }
      setTick((n) => n + 1)
    }
    reader.onerror = () => setMessage({ type: 'error', text: '读取文件失败' })
    reader.readAsText(file)
  }

  const confirmImport = () => {
    if (!pendingImport) return
    run(() => {
      core.importBackup(pendingImport.text, { confirm: true })
      setPendingImport(null)
      setEditingId(null)
      setArmedBookId(null)
      setMessage({ type: 'ok', text: '备份已导入，当前角色全部账本已覆盖' })
    })
  }

  const exportCsv = () => {
    run(() => {
      const csv = core.exportCsv()
      download(`OneLedger-全部账本-${todayStr()}.csv`, '\ufeff' + csv, 'text/csv;charset=utf-8')
      setMessage({ type: 'ok', text: '已导出 CSV（全部账本）' })
    })
  }

  const runAi = () => {
    setArmedBookId(null)
    run(() => {
      const res = core.runLocalCommand(aiInput)
      setAiReply(res.reply)
      if (res.ok) setAiInput('')
    })
  }

  const loadDemo = () => {
    run(() => {
      const res = core.runAiTool('reset_demo_data', {})
      setMessage({ type: res.ok ? 'ok' : 'error', text: res.reply })
    })
  }

  const cats = categoriesOf(form.kind)

  return (
    <section className="ol-root">
      <header className="ol-head">
        <div>
          <h2 className="ol-title">OneLedger 账本</h2>
          <p className="ol-sub">
            {scopeLabel} · 当前账本：{activeBook?.name ?? '—'} · 数据经壳存储读写（模块 one-ledger）
          </p>
        </div>
        <div className="ol-bookbar">
          <select
            aria-label="切换账本"
            value={bookState.activeId}
            onChange={(e) => switchBook(e.target.value)}
          >
            {bookState.books.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          <button type="button" className="ol-btn" onClick={newBook}>
            新建账本
          </button>
          <button type="button" className="ol-btn" onClick={renameBook}>
            改名
          </button>
          <button
            type="button"
            className={armedBookId === bookState.activeId ? 'ol-btn ol-btn--danger' : 'ol-btn'}
            onClick={deleteBook}
          >
            {armedBookId === bookState.activeId ? '再点一次确认删除' : '删除账本'}
          </button>
        </div>
      </header>

      {message && (
        <p className={message.type === 'error' ? 'ol-msg ol-msg--err' : 'ol-msg'} role="status">
          {message.text}
        </p>
      )}

      <div className="ol-cards">
        <div className="ol-card ol-card--accent">
          <span>今日收入</span>
          <strong>¥{fmt(stats.todayIncome)}</strong>
        </div>
        <div className="ol-card">
          <span>本月收入</span>
          <strong>¥{fmt(stats.month.income)}</strong>
        </div>
        <div className="ol-card">
          <span>本月支出</span>
          <strong>¥{fmt(stats.month.expense)}</strong>
        </div>
        <div className="ol-card">
          <span>本月结余</span>
          <strong>¥{fmt(stats.month.balance)}</strong>
        </div>
        <div className="ol-card ol-card--wide">
          <span>总账单（当前账本全部记录）</span>
          <strong>
            收入 ¥{fmt(stats.total.income)} · 支出 ¥{fmt(stats.total.expense)} · 结余 ¥{fmt(stats.total.balance)}
          </strong>
          <small>{stats.total.count} 笔</small>
        </div>
      </div>

      <div className="ol-grid">
        <div className="ol-panel">
          <div className="ol-panelhead">
            <h3>本月支出分类</h3>
            <label className="ol-month">
              月份
              <input type="month" value={month} onChange={(e) => setMonth(e.target.value || core.currentMonth())} />
            </label>
          </div>
          <PieChart data={stats.pie} />
        </div>
        <div className="ol-panel">
          <div className="ol-panelhead">
            <h3>近 6 个月收支</h3>
            <span className="ol-legendtext">
              <i style={{ background: '#2A9D8F' }} />收入 <i style={{ background: '#E07A5F' }} />支出
            </span>
          </div>
          <LineChart trend={stats.trend} />
        </div>
      </div>

      <div className="ol-grid">
        <form className="ol-panel" onSubmit={submitRecord}>
          <div className="ol-panelhead">
            <h3>{editingId ? '编辑记录' : '记一笔'}</h3>
            {editingId && (
              <button
                type="button"
                className="ol-btn"
                onClick={() => {
                  setEditingId(null)
                  setForm(defaultForm(form.kind))
                }}
              >
                取消编辑
              </button>
            )}
          </div>
          <div className="ol-form">
            <div className="ol-kinds" role="group" aria-label="收支类型">
              <button
                type="button"
                className={form.kind === 'expense' ? 'ol-kind is-active' : 'ol-kind'}
                onClick={() => changeKind('expense')}
              >
                支出
              </button>
              <button
                type="button"
                className={form.kind === 'income' ? 'ol-kind is-active' : 'ol-kind'}
                onClick={() => changeKind('income')}
              >
                收入
              </button>
            </div>
            <label>
              分类
              <select value={form.cat} onChange={(e) => setForm((f) => ({ ...f, cat: e.target.value }))}>
                {cats.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              金额
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0.01"
                required
                placeholder="0.00"
                value={form.amount}
                onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}
              />
            </label>
            <label>
              日期
              <input
                type="date"
                required
                value={form.date}
                onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))}
              />
            </label>
            <label>
              时间
              <input
                type="time"
                value={form.time}
                onChange={(e) => setForm((f) => ({ ...f, time: e.target.value }))}
              />
            </label>
            <label className="ol-note">
              备注
              <input
                type="text"
                maxLength={120}
                placeholder="可选"
                value={form.note}
                onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))}
              />
            </label>
            <button type="submit" className="ol-btn ol-btn--primary">
              {editingId ? '保存修改' : '记一笔'}
            </button>
          </div>
        </form>

        <div className="ol-panel">
          <div className="ol-panelhead">
            <h3>流水（{month}，{monthRecords.length} 笔）</h3>
            {records.length === 0 && (
              <button type="button" className="ol-btn" onClick={loadDemo}>
                载入演示数据
              </button>
            )}
          </div>
          {monthRecords.length === 0 ? (
            <p className="ol-empty">这个月还没有记录。</p>
          ) : (
            <ul className="ol-list">
              {monthRecords.map((r) => (
                <li key={r.id} className={editingId === r.id ? 'is-editing' : ''}>
                  <span className="ol-date">
                    {String(r.date).slice(5)} {r.time}
                  </span>
                  <span className="ol-cat">
                    {categoryName(r.cat)}
                    {r.note ? ` · ${r.note}` : ''}
                    {r.source === 'ai' ? <em className="ol-tag">AI 工具</em> : null}
                  </span>
                  <strong className={r.kind === 'income' ? 'ol-amt ol-amt--in' : 'ol-amt'}>
                    {r.kind === 'income' ? '+' : '-'}¥{fmt(r.amount)}
                  </strong>
                  <span className="ol-rowactions">
                    <button type="button" className="ol-link" onClick={() => startEdit(r)}>
                      编辑
                    </button>
                    <button type="button" className="ol-link ol-link--danger" onClick={() => removeRecord(r)}>
                      删除
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="ol-grid">
        <div className="ol-panel">
          <div className="ol-panelhead">
            <h3>备份与导出</h3>
          </div>
          <div className="ol-actions">
            <button type="button" className="ol-btn" onClick={exportBackup}>
              导出备份（JSON，全部账本）
            </button>
            <label className="ol-btn ol-filebtn">
              导入备份…
              <input type="file" accept="application/json,.json" onChange={pickImport} />
            </label>
            <button type="button" className="ol-btn" onClick={exportCsv}>
              导出 CSV（全部账本）
            </button>
          </div>
          {pendingImport && (
            <div className="ol-confirm" role="alertdialog" aria-label="确认导入备份">
              <p>
                备份校验通过：{pendingImport.summary.books} 个账本、{pendingImport.summary.records} 条记录
                {pendingImport.summary.exportedAt ? `（导出于 ${pendingImport.summary.exportedAt}）` : ''}
                。导入会覆盖当前角色（{scopeLabel}）的全部账本与记录。
              </p>
              <div className="ol-actions">
                <button type="button" className="ol-btn ol-btn--danger" onClick={confirmImport}>
                  确认覆盖导入
                </button>
                <button
                  type="button"
                  className="ol-btn"
                  onClick={() => {
                    setPendingImport(null)
                    setMessage({ type: 'ok', text: '已取消导入，现有数据未变' })
                  }}
                >
                  取消
                </button>
              </div>
            </div>
          )}
          <p className="ol-hint">备份包含全部账本列表与每条记录；非法 JSON 或字段不合法会被拒绝并写入壳日志。</p>
        </div>

        <div className="ol-panel">
          <div className="ol-panelhead">
            <h3>AI 助手（本地模拟）</h3>
          </div>
          <p className="ol-hint">
            本轮不接在线 AI；以下指令按本地规则解析，再走受控工具写入当前账本并留痕（ledger.ai_tool）。
            通知自动记账 M2 未接入。
          </p>
          <div className="ol-actions">
            <input
              type="text"
              aria-label="本地模拟指令"
              placeholder="记一笔 支出 餐饮 25 午饭"
              value={aiInput}
              onChange={(e) => setAiInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') runAi()
              }}
            />
            <button type="button" className="ol-btn ol-btn--primary" onClick={runAi}>
              执行
            </button>
          </div>
          {aiReply && <pre className="ol-ai">{aiReply}</pre>}
          <p className="ol-hint">{LOCAL_COMMAND_HINT}</p>
        </div>
      </div>
    </section>
  )
}
