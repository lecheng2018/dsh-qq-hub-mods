// 语料库测试：去重、上限、删除、过期清理、轮换抽取，以及坏文件不覆盖。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CORPUS_FILES, createCorpus, keyOf, rotate } from './lib/corpus.mjs'

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'self-learn-corpus-'))
  try { return fn(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('收条目：去重、按上限丢最旧的、条目只留白名单字段', () => withDir((dir) => {
  const corpus = createCorpus({ dir })
  assert.equal(corpus.add('bad', '作为AI助手，我无法提供此类信息', { why: '客服腔', score: 5, cap: 10 }), true)
  assert.equal(corpus.add('bad', '  作为AI助手，我无法提供此类信息  '), false, '折叠空白后重复')
  for (let i = 0; i < 12; i++) corpus.add('good', `第 ${i} 句有意思的真人话，结果我妈笑了`, { cap: 10 })
  assert.equal(corpus.list('good').length, 10)
  assert.ok(corpus.list('good').at(0).text.includes('第 11 句'), '新条目在最前')
  const saved = JSON.parse(readFileSync(join(dir, CORPUS_FILES.bad), 'utf8'))
  assert.deepEqual(Object.keys(saved.items[0]).sort(), ['at', 'score', 'source', 'text', 'why'])
  assert.equal(saved.version, 1)
}))

test('未知语料库直接拒绝，不会写错文件', () => withDir((dir) => {
  const corpus = createCorpus({ dir })
  assert.throws(() => corpus.add('weird', 'x'), /未知的语料库/)
  assert.throws(() => corpus.pathOf('other'), /未知的语料库/)
}))

test('删除单条与过期清理', () => withDir((dir) => {
  const corpus = createCorpus({ dir })
  corpus.add('bad', '作为AI助手，我无法提供此类信息', { at: 1 })
  corpus.add('bad', '很高兴为您服务，请问还有什么可以帮您', { at: Date.now() })
  assert.equal(corpus.remove('bad', '作为AI助手，我无法提供此类信息'), true)
  assert.equal(corpus.remove('bad', '没这条'), false)
  assert.equal(corpus.list('bad').length, 1)

  const removed = corpus.prune(Date.now() - 1000)
  assert.equal(removed.bad, 0, '第二句刚收，不该被清')
  assert.deepEqual(corpus.prune(0), { bad: 0, good: 0 }, 'cutoff 无效 = 不清')
}))

test('坏文件当空库，绝不把坏数据写回去', () => withDir((dir) => {
  writeFileSync(join(dir, CORPUS_FILES.good), '{ broken json', 'utf8')
  const corpus = createCorpus({ dir })
  assert.deepEqual(corpus.list('good'), [])
  assert.equal(corpus.add('good', '笑死，结果我妈说这不就是我吗'), true)
  assert.equal(JSON.parse(readFileSync(join(dir, CORPUS_FILES.good), 'utf8')).items.length, 1)
}))

test('写盘失败只报错、不抛，旧文件保留', () => withDir((dir) => {
  const errors = []
  const fsOps = {
    mkdirSync: () => {},
    readFileSync: () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }) },
    writeFileSync: () => { throw new Error('磁盘满了') },
    renameSync: () => {},
  }
  const corpus = createCorpus({ dir, log: (m) => errors.push(m), fsOps })
  assert.equal(corpus.add('bad', '作为AI助手，我无法提供此类信息'), false)
  assert.ok(errors[0].includes('磁盘满了'))
}))

test('轮换抽取：起点推进、条数收敛、空库返回空', () => {
  const items = [{ text: 'a' }, { text: 'b' }, { text: 'c' }, { text: 'd' }]
  assert.deepEqual(rotate(items, 2, 0).map((x) => x.text), ['a', 'b'])
  assert.deepEqual(rotate(items, 2, 1).map((x) => x.text), ['b', 'c'])
  assert.deepEqual(rotate(items, 2, 3).map((x) => x.text), ['d', 'a'])
  assert.deepEqual(rotate(items, 9, 0).map((x) => x.text), ['a', 'b', 'c', 'd'])
  assert.deepEqual(rotate(items, 0, 0), [])
  assert.deepEqual(rotate([], 3, 0), [])
  assert.deepEqual(rotate(items, 1, -5).map((x) => x.text), ['b'])
})

test('去重键：折叠空白、小写、只取前 80 字', () => {
  assert.equal(keyOf('  Hello   World  '), 'hello world')
  assert.equal(keyOf('x'.repeat(200)).length, 80)
})
