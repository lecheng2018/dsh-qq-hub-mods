// 自主学习面板（qq-hub 版）：今天学了多少 / 语料库里有什么 / 试一句看看判定。
// 开关和阈值走上面的宿主自动表单，这里只画状态和动作。
// 闭包可用：React, h, ui（Card/Btn/Switch/Row/Empty/Select）, call(path[, body]), settings/save/toast, reload。
// 路由：GET /state · GET /now · GET /make-report · GET /report-text?day= · GET /corpus?kind=&limit=
//       POST /corpus/del {kind,text} · POST /classify {text}
const { useState, useEffect, useCallback } = React

const clock = (ts) => {
  const n = Number(ts)
  if (!n || !Number.isFinite(n)) return '—'
  const d = new Date(n)
  const pad = (x) => String(x).padStart(2, '0')
  return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

const kindLabel = (kind) => (kind === 'bad' ? '反面教材' : '真人金句')

return function SelfLearnPanel({ toast }) {
  const [state, setState] = useState(null)
  const [corpusKind, setCorpusKind] = useState('bad')
  const [items, setItems] = useState([])
  const [busy, setBusy] = useState('')
  const [report, setReport] = useState('')
  const [probe, setProbe] = useState('哈哈哈哈结果我妈说这不就是我吗')
  const [verdict, setVerdict] = useState(null)

  const refresh = useCallback(async () => {
    try {
      const [s, c] = await Promise.all([call('/state'), call('/corpus?kind=' + corpusKind)])
      setState(s)
      setItems((c && c.items) || [])
    } catch (e) { if (toast) toast(e.message) }
  }, [corpusKind])

  useEffect(() => { refresh() }, [refresh])

  const run = async (path, body, note) => {
    setBusy(path)
    try {
      const r = await call(path, body)
      if (r && r.ok === false && r.message && toast) toast(r.message)
      else if (note && toast) toast(note)
      return r
    } catch (e) { if (toast) toast(e.message); return null }
    finally { setBusy(''); refresh() }
  }

  const s = state || {}
  const today = s.today || {}
  const stats = s.corpus || {}
  const history = s.history || []

  return h('div', null,
    h(ui.Card, { title: '今天学了什么' },
      h('div', { className: 'ab-small' },
        '跑了 ' + (today.runs || 0) + '/' + (s.maxRunsPerDay || 0) + ' 轮 · ',
        '人机反例 ' + (today.bots || 0) + ' · 真人金句 ' + (today.goods || 0) + ' · 聊天流水 ' + (today.chatLines || 0)),
      h('div', { className: 'ab-small', style: { marginTop: 4 } },
        '库里：反例 ' + (stats.bad || 0) + ' 条、金句 ' + (stats.good || 0) + ' 条 · ',
        today.lastAt ? '上次 ' + clock(today.lastAt) + '（' + (s.nextInMinutes ? s.nextInMinutes + ' 分钟后可再跑' : '现在就可以跑') + '）' : '还没跑过'),
      h('div', { className: 'ab-small', style: { marginTop: 4 } },
        '来源：' + (s.learnBili ? 'B站 ' : '') + (s.learnChatlog ? (s.onlyGroupChat ? '群聊流水' : '聊天流水') : '') + ' ·',
        ' 注入：' + (s.injectWhere === 'off' ? '不注入' : s.injectWhere === 'both' ? '私聊+群聊' : s.injectWhere === 'private' ? '仅私聊' : '仅群聊') + ' ·',
        ' ' + (s.chatlogSource || '')),
      today.lastError ? h('div', { className: 'ab-small', style: { marginTop: 4, color: '#b45309' } }, '最近出错：' + String(today.lastError).slice(0, 120)) : null,
      h('div', { className: 'ab-flex', style: { gap: 6, marginTop: 10, flexWrap: 'wrap' } },
        h(ui.Btn, { small: true, disabled: !!busy, onClick: async () => {
          const r = await run('/now', undefined, '学完了')
          if (r && r.message) { if (toast) toast(r.message) }
        } }, busy === '/now' ? '正在学…' : '现在就学一轮'),
        h(ui.Btn, { small: true, disabled: !!busy, onClick: async () => {
          const r = await run('/make-report', undefined, '')
          if (r && r.ok) setReport(r.text || '')
          else if (toast) toast((r && r.message) || '没写成')
        } }, '写今天的小结'))),

    report ? h(ui.Card, { title: '今天的小结' },
      h('pre', { className: 'ab-small', style: { whiteSpace: 'pre-wrap', margin: 0 } }, report)) : null,

    history.length ? h(ui.Card, { title: '最近几轮' },
      history.map((item) => h('div', { key: String(item.at), className: 'ab-small', style: { borderTop: '1px solid #eee', padding: '4px 0' } },
        clock(item.at) + ' ' + (item.reason || '定时') + '｜反例 ' + item.bots + '｜金句 ' + item.goods + '｜真人 ' + item.chatLines,
        item.detail ? h('div', { className: 'ab-muted' }, String(item.detail).slice(0, 160)) : null))) : null,

    h(ui.Card, { title: '语料库' },
      h(ui.Row, null,
        h(ui.Btn, { small: true, onClick: () => setCorpusKind('bad') }, (corpusKind === 'bad' ? '● ' : '') + '反面教材 ' + (stats.bad || 0)),
        h(ui.Btn, { small: true, onClick: () => setCorpusKind('good') }, (corpusKind === 'good' ? '● ' : '') + '真人金句 ' + (stats.good || 0))),
      items.length
        ? items.map((item) => h('div', { key: item.text, style: { borderTop: '1px solid #eee', padding: '6px 0' } },
          h('div', { className: 'ab-small' }, '「' + String(item.text).slice(0, 120) + '」'),
          h('div', { className: 'ab-muted ab-small' }, (item.why || '') + ' · ' + (item.score || 0) + ' 分 · ' + (item.source || '') + ' · ' + clock(item.at)),
          h(ui.Btn, { small: true, disabled: !!busy, onClick: () => run('/corpus/del', { kind: item.kind || corpusKind, text: item.text }, '删掉了') }, '删掉')))
        : h(ui.Empty, null, '这本库还是空的：等它自己学，或者把阈值调低一点')),

    h(ui.Card, { title: '试一句' },
      h('div', { className: 'ab-small' }, '看看这句话会被判成人机还是金句（用当前门槛，不写库）。'),
      h('textarea', {
        className: 'ab-input', rows: 3, value: probe, style: { width: '100%', marginTop: 6 },
        onChange: (e) => setProbe(e.target.value),
      }),
      h('div', { className: 'ab-flex', style: { gap: 6, marginTop: 6 } },
        h(ui.Btn, { small: true, disabled: !!busy, onClick: async () => setVerdict(await run('/classify', { text: probe })) }, '判一下')),
      verdict ? h('div', { className: 'ab-small', style: { marginTop: 8 } },
        '人机味 ' + verdict.botScore + ' 分' + (verdict.botlike ? '（算人机）' : '') + (verdict.botHits && verdict.botHits.length ? '：' + verdict.botHits.join('、') : ''),
        h('div', null, '金句分 ' + verdict.witScore + (verdict.good ? '（够格）' : '') + (verdict.witHits && verdict.witHits.length ? '：' + verdict.witHits.join('、') : ''))) : null),

    h(ui.Card, { title: '小结存档' },
      (s.reports || []).length
        ? (s.reports || []).map((day) => h('div', { key: day, className: 'ab-small', style: { borderTop: '1px solid #eee', padding: '4px 0' } },
          h('span', null, day + ' '),
          h(ui.Btn, { small: true, onClick: async () => {
            const r = await call('/report-text?day=' + day)
            if (r && r.ok) setReport(r.text || '')
            else if (toast) toast((r && r.message) || '读不到')
          } }, '看看')))
        : h(ui.Empty, null, '还没有小结：到点会自动写，也可以点上面的「写今天的小结」')))
}
