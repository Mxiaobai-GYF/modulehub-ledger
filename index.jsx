import LedgerView from './LedgerView.jsx'
import { createLedgerCore } from './src/core.js'
import { createLedgerDemoApi } from './src/demoApi.js'

/** 模块入口：壳 loadAll 时调用 mount(ctx) */
export function mount(ctx) {
  const core = createLedgerCore(ctx)
  const demoApi = createLedgerDemoApi(core)
  ctx.registerView({
    id: 'ledger-main',
    label: '账本',
    render: () => <LedgerView ctx={ctx} core={core} />,
  })
  // 只暴露受控的订单记账方法（M3 点餐联动）与演示模块要用的最小方法（M5），不暴露整个 core
  return {
    api: {
      ledgerRecordFromOrder: (payload) => core.ledgerRecordFromOrder(payload),
      ledgerDemoAdd: demoApi.ledgerDemoAdd,
      ledgerDemoReset: demoApi.ledgerDemoReset,
    },
  }
}

export function unmount() {}
