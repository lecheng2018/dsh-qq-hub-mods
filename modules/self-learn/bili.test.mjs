// B 站采集测试：热门/视频/评论的解析、失败与边界、逛过的视频索引、轮次错开。
// 全部走注入的 fetch，不打真网络。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MAX_BODY_BYTES, cleanComment, chooseVideos, createBiliClient, isBvid, readVisitedVideos,
} from './lib/bili.mjs'

const ok = (payload) => ({ ok: true, status: 200, text: async () => JSON.stringify(payload) })
const httpError = (status) => ({ ok: false, status, text: async () => '' })

const POPULAR = {
  code: 0,
  data: {
    list: [
      { aid: 101, bvid: 'BV1MyCWzkE84', title: '甲视频' },
      { aid: 102, bvid: 'BV1xx411c7mD', title: '乙视频' },
      { aid: 0, bvid: '', title: '脏数据' },
    ],
  },
}

const COMMENTS = {
  code: 0,
  data: { replies: [{ content: { message: ' 第一条\n评论 ' } }, { content: { message: '' } }, { content: { message: '第二条评论' } }] },
}

test('热门榜解析：跳过没有 aid 的脏条目，条数有上限', async () => {
  const urls = []
  const client = createBiliClient({ fetchImpl: async (url) => { urls.push(url); return ok(POPULAR) } })
  const list = await client.popular(1)
  assert.deepEqual(list, [{ bvid: 'BV1MyCWzkE84', aid: 101, title: '甲视频' }])
  assert.ok(urls[0].includes('/x/web-interface/popular'))
})

test('评论解析：折叠换行、丢掉空评论、条数收敛', async () => {
  const client = createBiliClient({ fetchImpl: async () => ok(COMMENTS) })
  assert.deepEqual(await client.comments(101, 5), ['第一条 评论', '第二条评论'])
  assert.deepEqual(await client.comments(101, 1), ['第一条 评论'])
  assert.equal(cleanComment('  a \n b  '), 'a b')
})

test('视频信息：bvid 不合法直接 null；接口报错抛出去让调用方兜', async () => {
  let calls = 0
  const client = createBiliClient({ fetchImpl: async () => { calls++; return ok({ code: 0, data: { aid: 101, bvid: 'BV1MyCWzkE84', title: '甲视频' } }) } })
  assert.deepEqual(await client.videoOf('BV1MyCWzkE84'), { bvid: 'BV1MyCWzkE84', aid: 101, title: '甲视频' })
  assert.equal(await client.videoOf('not-a-bvid'), null)
  assert.equal(calls, 1)

  const failing = createBiliClient({ fetchImpl: async () => ok({ code: -404, message: '啥都木有' }) })
  await assert.rejects(() => failing.videoOf('BV1MyCWzkE84'), /B站返回 -404/)
})

test('网络层：HTTP 失败、非 JSON、超大响应都要报错而不是静默', async () => {
  const httpFail = createBiliClient({ fetchImpl: async () => httpError(403) })
  await assert.rejects(() => httpFail.popular(3), /HTTP 403/)

  const notJson = createBiliClient({ fetchImpl: async () => ({ ok: true, status: 200, text: async () => '<html>被 WAF 挡了</html>' }) })
  await assert.rejects(() => notJson.popular(3), /返回不是 JSON/)

  const huge = createBiliClient({ fetchImpl: async () => ({ ok: true, status: 200, text: async () => 'x'.repeat(MAX_BODY_BYTES + 1) }) })
  await assert.rejects(() => huge.popular(3), /响应过大/)
})

test('逛过的视频索引：只认合法 bvid、去重、坏文件当没有', () => {
  const dir = mkdtempSync(join(tmpdir(), 'self-learn-bili-'))
  try {
    const file = join(dir, 'index.json')
    writeFileSync(file, JSON.stringify({
      items: [
        { bvid: 'BV1MyCWzkE84', title: '甲' },
        { bvid: 'BV1MyCWzkE84', title: '甲重复' },
        { bvid: 'bad', title: '脏' },
        { bvid: 'BV1xx411c7mD', title: '乙' },
      ],
    }), 'utf8')
    assert.deepEqual(readVisitedVideos(file, 5), [{ bvid: 'BV1MyCWzkE84', title: '甲' }, { bvid: 'BV1xx411c7mD', title: '乙' }])
    assert.equal(readVisitedVideos(file, 1).length, 1)

    writeFileSync(join(dir, 'broken.json'), ' oops', 'utf8')
    assert.deepEqual(readVisitedVideos(join(dir, 'broken.json')), [])
    assert.deepEqual(readVisitedVideos(''), [])
    assert.deepEqual(readVisitedVideos(join(dir, 'missing.json')), [])
    assert.equal(isBvid('BV1MyCWzkE84'), true)
    assert.equal(isBvid('bv1MyCWzkE84'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('挑视频：先跟着逛过的走，查不到再退热门榜，热门榜也按轮次错开', async () => {
  const client = {
    async videoOf(bvid) {
      if (bvid === 'BV1brokenX9') throw new Error('接口挂了')
      return { bvid, aid: 201, title: '逛过的' }
    },
    async popular() { return [{ bvid: 'BV1MyCWzkE84', aid: 101, title: '甲' }, { bvid: 'BV1xx411c7mD', aid: 102, title: '乙' }] },
  }
  const followed = await chooseVideos({ client, count: 1, visited: [{ bvid: 'BV1visited11', title: '逛过的' }] })
  assert.deepEqual(followed, [{ bvid: 'BV1visited11', aid: 201, title: '逛过的' }])

  const logs = []
  const mixed = await chooseVideos({
    client, count: 3, offset: 1, log: (m) => logs.push(m),
    visited: [{ bvid: 'BV1visited11', title: '逛过的' }, { bvid: 'BV1brokenX9', title: '挂了的' }],
  })
  assert.deepEqual(mixed.map((v) => v.bvid), ['BV1visited11', 'BV1xx411c7mD', 'BV1MyCWzkE84'])
  assert.ok(logs[0].includes('挂了的'))

  // 热门榜也挂了：返回已经拿到的那部分，不抛
  const empty = await chooseVideos({
    client: { ...client, popular: async () => { throw new Error('热门挂了') } },
    count: 2, visited: [], log: () => {},
  })
  assert.deepEqual(empty, [])
})
