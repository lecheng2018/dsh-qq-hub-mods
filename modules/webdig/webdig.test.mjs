// webdig 模块测试：地址闸单测 + 入口工具层校验 + lib 抓取脚本的本地回环集成。
// 外部网络一律不碰：集成用例把数据站在 127.0.0.1 上现起现拆（网络守卫允许回环）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import definition from './index.mjs';
import { isPrivateHost, parseTarget } from './lib/guard.mjs';

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = join(HERE, 'lib', 'webdig.mjs');

// ---------- 清单与入口一致性 ----------

test('manifest and entry stay consistent', () => {
  const manifest = JSON.parse(readFileSync(join(HERE, 'module.json'), 'utf8'));
  assert.equal(definition.id, manifest.id);
  assert.equal(definition.version, manifest.version);
  assert.equal(manifest.api, 1);
  assert.equal(typeof definition.setup, 'function');
  assert.ok(existsSync(join(HERE, 'lib', 'guard.mjs')));
});

// ---------- 地址闸 ----------

test('address gate rejects local, private and non-http targets', () => {
  const blocked = [
    'http://127.0.0.1/', 'http://localhost:8080/x', 'http://a.localhost/', 'http://bot.internal/api',
    'http://10.1.2.3/', 'http://172.16.0.1/', 'http://192.168.10.10/', 'http://169.254.169.254/latest/meta-data',
    'http://100.64.0.1/', 'http://0.0.0.0/', 'http://224.0.0.5/',
    'http://[::1]:8080/x', 'http://[fe80::1]/', 'http://[fd12::34]/', 'http://[::ffff:127.0.0.1]/',
    'http://[0:0:0:0:0:ffff:7f00:1]/', 'http://[::127.0.0.1]/', // 内嵌 IPv4 的十六进制规范化写法
    'http://2130706433/', // 十进制 127.0.0.1，URL 规范化后必须仍然被拦
  ];
  for (const raw of blocked) {
    const r = parseTarget(raw);
    assert.equal(r.ok, false, `should block ${raw}`);
  }
  assert.equal(parseTarget('data:text/html,hello').ok, false);
  assert.equal(parseTarget('file:///etc/passwd').ok, false);
  assert.equal(parseTarget('https://user:pass@example.com/').ok, false);
  assert.equal(parseTarget('not a url').ok, false);
  assert.equal(parseTarget('').ok, false);

  const allowed = ['https://example.com', 'http://8.8.8.8/ping', 'http://172.15.0.1/', 'https://[2606:4700:4700::1111]/', 'http://[::ffff:8.8.8.8]/'];
  for (const raw of allowed) {
    const r = parseTarget(raw);
    assert.equal(r.ok, true, `should allow ${raw}`);
    assert.match(r.url.href, /^https?:\/\//);
  }
  assert.equal(parseTarget('http://127.0.0.1:9/', { allowPrivate: true }).ok, true);
  assert.equal(isPrivateHost(''), true);
});

// ---------- 工具注册与输入校验（不真正起抓取进程） ----------

function harness() {
  const rules = [];
  const builders = [];
  definition.setup({
    rule: (fn) => { rules.push(fn); },
    tool: (b) => { builders.push(b); },
    defineTool: (d) => d,
    dataDir: (...parts) => join(tmpdir(), 'webdig-should-not-be-used', ...parts),
  });
  return {
    makeTool: (where) => builders[0](where),
    ruleLines: rules.map((fn) => [].concat(fn('chat', {}))).flat(),
  };
}

test('tool is visible only for real chats and gates its input first', async () => {
  const h = harness();
  assert.deepEqual(h.makeTool({}), []);
  assert.deepEqual(h.makeTool({ chat: { kind: 'system' } }), []);
  const tool = h.makeTool({ chat: { kind: 'group' } });
  assert.equal(tool.name, 'qq_web_dig');
  assert.ok(tool.slow, 'long runs should carry a slow notice');
  assert.deepEqual(tool.required, ['url']);
  assert.ok(h.ruleLines.length >= 3);
  assert.ok(h.ruleLines.some((line) => line.includes('内网')));

  const bad = [
    [{ url: 'ftp://example.com' }, /http\(s\)|协议/],
    [{ url: 'https://user:pw@example.com' }, /账号密码/],
    [{ url: 'http://169.254.169.254/latest' }, /内网/],
    [{ url: '   ' }, /网址/],
  ];
  for (const [args, pattern] of bad) {
    const result = await tool.execute(args);
    assert.equal(result.ok, false, `should reject ${JSON.stringify(args)}`);
    assert.match(result.message, pattern);
  }
});

// ---------- lib 抓取脚本：本地回环集成 ----------

const PAGES = {
  '/robots.txt': { type: 'text/plain', body: 'User-agent: *\nDisallow: /private/\n' },
  '/': {
    type: 'text/html',
    body: `<!doctype html><html><head>
<script type="application/ld+json">{"@type":"WebSite","name":"demo"}</script>
<script id="__NEXT_DATA__" type="application/json">{"props":{"works":[{"id":1,"t":"a"},{"id":2,"t":"b"},{"id":3,"t":"c"}]}}</script>
</head><body><h1>demo site</h1>
<script src="/app.js"></script>
<script>fetch('data.json'); fetch('/private/secret.json'); axios.get('/api/list');</script>
</body></html>`,
  },
  '/app.js': { type: 'application/javascript', body: 'const x = fetch("/moved.json"); fetch("big.json");' },
  '/data.json': { type: 'application/json', body: JSON.stringify([{ id: 1, name: 'n1' }, { id: 2, name: 'n2' }, { id: 3, name: 'n3' }]) },
  '/api/list': { type: 'application/json', body: JSON.stringify({ list: [{ k: 1 }, { k: 2 }] }) },
  '/private/secret.json': { type: 'application/json', body: JSON.stringify({ leak: true }) },
  '/final.json': { type: 'application/json', body: JSON.stringify({ arr: [{ z: 9 }, { z: 8 }] }) },
  '/big.json': { type: 'application/json', body: 'x'.repeat(5 * 1024 * 1024) },
};

function startServer(t) {
  const requested = [];
  const server = createServer((req, res) => {
    const path = req.url.split('?')[0];
    requested.push(path);
    if (path === '/moved.json') {
      res.writeHead(302, { Location: '/final.json' });
      res.end();
      return;
    }
    const page = PAGES[path];
    if (!page) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('nope');
      return;
    }
    res.writeHead(200, { 'Content-Type': page.type, 'Content-Length': Buffer.byteLength(page.body) });
    res.end(page.body);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      t.after(() => new Promise((done) => server.close(done)));
      resolve({ server, requested, origin: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

test('lib digs embedded data and endpoints, honors robots and caps, follows gated redirects', async (t) => {
  const { requested, origin } = await startServer(t);
  const out = mkdtempSync(join(tmpdir(), 'webdig-e2e-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const { stdout } = await execFileAsync(process.execPath, [
    LIB, `${origin}/`, '--out', out, '--allow-private', '--delay', '0', '--max', '10', '--budget', '60000',
  ], { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 });

  const summary = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8'));
  assert.match(stdout, /落盘：/);

  // robots.txt 被读到，禁止路径一次都没请求
  assert.equal(summary.robots.exists, true);
  assert.deepEqual(summary.robots.disallow, ['/private/']);
  assert.ok(!requested.includes('/private/secret.json'), 'robots-disallowed path must never be fetched');
  assert.ok(summary.notes.some((n) => n.includes('robots.txt 里明确禁止')), 'blocked path should be recorded as a note');

  // 内嵌数据命中
  const embedded = summary.jsonFiles.filter((j) => j.url.includes('内嵌'));
  assert.equal(embedded.length, 2, 'ld+json and __NEXT_DATA__ should both land');
  assert.ok(existsSync(join(out, 'embedded-ld_json.json')));
  assert.ok(existsSync(join(out, 'embedded-__NEXT_DATA__.json')));

  // 页面/脚本里的地址挖到并抓回
  const dugUrls = summary.jsonFiles.map((j) => j.url);
  assert.ok(dugUrls.some((u) => u.endsWith('/data.json')), 'relative fetch base should resolve to page root');
  assert.ok(dugUrls.some((u) => u.endsWith('/api/list')));
  assert.ok(requested.includes('/moved.json') && requested.includes('/final.json'), '302 hop should be followed');
  assert.ok(dugUrls.some((u) => u.endsWith('/moved.json')));

  // 内容线索指向数组字段
  const clue = summary.arrays.map((a) => `${a.path}:${a.count}`);
  assert.ok(clue.includes('props.works:3'), `next-data array missing in ${clue.join(', ')}`);
  assert.ok(clue.includes('(root):3'));
  assert.ok(clue.includes('list:2'));
  assert.ok(clue.includes('arr:2'));

  // 超大响应被拦下，且不落盘
  assert.ok(summary.notes.some((n) => /太大/.test(n)), 'oversized response should be noted');
  assert.ok(!dugUrls.some((u) => u.endsWith('/big.json')));
  assert.ok(existsSync(join(out, 'index.html')));
});

test('lib refuses non-loopback-looking entry even with a plausible port, and dies when home is unreachable', async (t) => {
  // 不带 --allow-private 时，回环入口本身就该被地址闸拒绝
  const out1 = mkdtempSync(join(tmpdir(), 'webdig-gate-'));
  t.after(() => rmSync(out1, { recursive: true, force: true }));
  const gate = await execFileAsync(process.execPath, [LIB, 'http://127.0.0.1:9/', '--out', out1], { timeout: 30_000 })
    .then(() => null, (error) => error);
  assert.ok(gate, 'entry gate should fail the run');
  assert.match(String(gate.stderr), /地址不过闸/);

  // 允许回环但端口没人监听：如实失败（exit 2），不编结果
  const out2 = mkdtempSync(join(tmpdir(), 'webdig-down-'));
  t.after(() => rmSync(out2, { recursive: true, force: true }));
  const down = await execFileAsync(process.execPath, [LIB, 'http://127.0.0.1:9/', '--out', out2, '--allow-private', '--delay', '0'], { timeout: 30_000 })
    .then(() => null, (error) => error);
  assert.ok(down);
  assert.equal(down.code, 2);
  assert.match(String(down.stderr), /首页抓不到/);
});
