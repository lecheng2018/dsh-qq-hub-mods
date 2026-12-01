// 契约观察者（T4.1）：只被动记录真实宿主 emit / filter 路径送到的事件，绝不接管任何事件。
// 它不是被测机制的替身：模块加载器、groupGate、reply-delivery、SharedOutbox、ledger 全部是真实宿主实现。
export default {
  id: 'group-observer',
  name: '群参与契约观察者',
  version: '1.0.0',
  api: 1,
  setup(api) {
    const box = () => globalThis.__hostContractParticipation
    api.on('group/result', (result) => { box().results.push(result) })
    api.on('reply', (text, info) => { box().replies.push({ text, info }) })
    api.on('reply/items', (items, info) => { box().items.push({ items, info }) })
    return {}
  },
}
