// 判定规则测试：人机特征、金句信号、占位符与太短的保护，以及门槛边界。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isBotlike, isGoodLine, meaningfulChars, sanitizeLine, scoreBot, scoreWit, plainText,
} from './lib/classify.mjs'

const BOT_LINE = '作为AI助手，我无法提供此类信息，希望这能对你有帮助'
const GOOD_LINE = '笑死，结果我妈说这不就是我吗'
const PLAIN_LINE = '今天天气不错'

test('一眼人机的发言能认出来，并给出命中的特征', () => {
  const scored = scoreBot(BOT_LINE)
  assert.ok(scored.score >= 5)
  assert.ok(scored.hits.includes('客服腔/AI 自述'))
  assert.equal(isBotlike(BOT_LINE, 4), true)
  // 门槛调高就不再算人机
  assert.equal(isBotlike(BOT_LINE, 10), false)
})

test('列点/总结体和表情堆砌也算人机；真人短句不算', () => {
  assert.ok(scoreBot('首先，这个问题要分三点。其次，值得注意的是，第二点更重要。').score >= 6)
  assert.ok(scoreBot('[doge][笑哭][大哭][打脸]').score >= 2)
  assert.equal(isBotlike('哈哈哈哈这个太离谱了吧', 4), false)
  assert.equal(isBotlike(PLAIN_LINE, 4), false)
})

test('真人金句要既有真人味又有结构', () => {
  const scored = scoreWit(GOOD_LINE)
  assert.ok(scored.score >= 3, JSON.stringify(scored))
  assert.ok(scored.hits.includes('有反转/对比'))
  assert.equal(isGoodLine(GOOD_LINE, 3), true)
  // 普通陈述句：是真人话，但没有值得学的架子
  assert.equal(isGoodLine(PLAIN_LINE, 3), false)
  // 太短
  assert.equal(isGoodLine('好耶', 1), false)
})

test('占位符、纯表情、纯数字没有语感可学', () => {
  for (const text of ['[图片]', '[合并转发]', '😀😀😀', '1234567']) {
    assert.equal(scoreWit(text).score, -9, text)
  }
  // 占位符 + 实字：占位符不计入实在字数
  assert.ok(meaningfulChars('[图片][动画表情]') < 3)
  assert.ok(meaningfulChars('这个猫也太会做饭了吧') >= 3)
})

test('人机判定优先：像人机的句子不会被同时当成金句', () => {
  const scored = scoreWit(BOT_LINE)
  assert.equal(scored.score, -9)
  assert.deepEqual(scored.hits, ['先被认定成人机'])
})

test('入库前折叠空白、截断长度', () => {
  assert.equal(sanitizeLine('  a\n\n  b   c  '), 'a b c')
  assert.equal(sanitizeLine('x'.repeat(500)).length, 300)
  assert.equal(sanitizeLine(null), '')
  assert.equal(plainText('跑题了[图片]😂'), '跑题了')
})

test('打分只看前 400 字，超长文本不会拖住判定', () => {
  const long = '正常的一句话。'.repeat(200)
  assert.equal(scoreBot(long).score, scoreBot(long.slice(0, 400)).score)
  assert.equal(scoreWit(long).score, scoreWit(long.slice(0, 400)).score)
  assert.ok(Number.isFinite(scoreWit(long).score))
})
