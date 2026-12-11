// 每日小结测试：文本内容、日期校验、落盘与读回。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildReport, readReportFile, reportPath, writeReportFile } from './lib/report.mjs'

const state = {
  runs: 2,
  bots: 7,
  goods: 3,
  chatLines: 5,
  lastError: '',
  history: [
    { at: new Date(2026, 0, 2, 9, 5).getTime(), reason: '定时', bots: 4, goods: 2, chatLines: 0, detail: '《猫猫做饭》20 条' },
  ],
}

test('小结里有轮数、条数和每一轮的明细', () => {
  const text = buildReport({ day: '2026-01-02', state, settings: { maxRunsPerDay: 6 } })
  assert.ok(text.startsWith('# 2026-01-02 学到的东西'))
  assert.ok(text.includes('跑了 2 轮（上限 6）'))
  assert.ok(text.includes('收进人机反例：7 条'))
  assert.ok(text.includes('收进真人金句：3 条'))
  assert.ok(text.includes('09:05 定时｜反例 4｜金句 2｜真人 0｜《猫猫做饭》20 条'))
})

test('没跑过、有错误时也写得出来', () => {
  const text = buildReport({ day: '2026-01-03', state: { lastError: 'B站返回 -404' }, settings: {} })
  assert.ok(text.includes('跑了 0 轮'))
  assert.ok(text.includes('最近一次出错：B站返回 -404'))
  assert.ok(text.includes('（今天还没跑过）'))
})

test('日期不合法一律拒绝，不拿外部字符串拼路径', () => {
  assert.throws(() => reportPath('/tmp/x', '../../etc/passwd'), /无效的日期/)
  assert.throws(() => reportPath('/tmp/x', ''), /无效的日期/)
})

test('写盘失败返回 ok:false 不抛；读回同一天的内容', () => {
  const dir = mkdtempSync(join(tmpdir(), 'self-learn-report-'))
  try {
    const text = buildReport({ day: '2026-01-02', state, settings: {} })
    const written = writeReportFile({ dir, day: '2026-01-02', text })
    assert.equal(written.ok, true)
    assert.equal(readReportFile({ dir, day: '2026-01-02' }), text)
    assert.equal(readReportFile({ dir, day: '2026-01-05' }), '')

    const failed = writeReportFile({
      dir, day: '2026-01-02', text,
      fsOps: { mkdirSync: () => {}, writeFileSync: () => { throw new Error('只读文件系统') } },
    })
    assert.equal(failed.ok, false)
    assert.ok(failed.error.includes('只读文件系统'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
