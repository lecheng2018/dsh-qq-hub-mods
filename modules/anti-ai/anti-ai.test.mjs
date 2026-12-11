// 输出安全（anti-ai）测试：只测模块自己的纯逻辑和三个钩子（fake api，不起插件宿主）。
// 上游 test/anti-ai*.test.mjs 的用例全部保留，另补三条移植差异（容错、模块消息、英文）的回归。
import test from 'node:test'
import assert from 'node:assert/strict'
import mod, {
  extractSay, fixHints, mostlyEnglish, polish, stripDraft, stripSilence, stripStatusEcho,
} from './index.mjs'

function moduleApi() {
  const hooks = {}
  const rules = []
  mod.setup({
    on: (name, fn) => { (hooks[name] = hooks[name] || []).push(fn) },
    rule: (fn) => rules.push(fn),
    log: { info() {}, warn() {}, error() {}, debug() {} },
  })
  return { hooks, rules }
}

/** 按宿主语义依次跑 reply 钩子：null = 不发，没有任何改写 = undefined。 */
function runReply(hooks, text, info = {}) {
  let out = text
  let changed = false
  for (const fn of hooks.reply || []) {
    const next = fn(out, info)
    if (next === null) return null
    if (next !== undefined) { out = next; changed = true }
  }
  return changed ? out : undefined
}

const turn = (userText) => ({ chatId: 'private:123', userText })

test('模块声明：id、版本、无设置项、无默认开关', () => {
  assert.equal(mod.id, 'anti-ai')
  assert.equal(mod.version, '1.0.0')
  assert.equal(mod.api, 1)
  assert.deepEqual(mod.settings, [])
  assert.deepEqual(mod.defaults, {})
})

test('规则注入：一条，讲清分区、状态、背景与后台任务', () => {
  const { rules } = moduleApi()
  assert.equal(rules.length, 1)
  const rule = rules[0]()
  for (const word of ['<draft>', '<say>', '只发送 say', '已完成', '不是这一轮的任务', '后台任务']) {
    assert.ok(rule.includes(word), `规则里应包含 ${word}`)
  }
})

test('客服腔被清掉', () => {
  const { hooks } = moduleApi()
  assert.equal(runReply(hooks, '作为一个AI，我觉得这个很好看。', turn('好看吗')), '我觉得这个很好看。')
  assert.equal(runReply(hooks, '这件衣服挺好看的！总而言之就是舒服', turn('好看吗')), '这件衣服挺好看的！就是舒服')
  assert.equal(runReply(hooks, '这首真的绝，循环一整天了', turn('听歌呢')), undefined)
})

test('正常的话不动（返回 undefined，宿主保持原文）', () => {
  const { hooks } = moduleApi()
  assert.equal(runReply(hooks, '这首真的绝，循环一整天了', turn('听歌呢')), undefined)
  assert.equal(runReply(hooks, '你在那儿一直问我，我就说出来了嘛 现在脸上还有点热', turn('说嘛')), undefined)
  assert.equal(runReply(hooks, '嗯…你们俩说话我都一半听不懂 反正我不掺和，我继续找零食', turn('聊啥呢')), undefined)
})

test('思考草稿被切掉，只留要说的话', () => {
  const { hooks } = moduleApi()
  const ask = turn('在干嘛')
  assert.equal(
    runReply(hooks, 'Vega问怎么看视频少了。可以轻松说句最近就看看猫和烟花之类的。视频看得少…最近都在看猫打呼噜和烟花', ask),
    '视频看得少…最近都在看猫打呼噜和烟花',
  )
  assert.equal(
    runReply(hooks, 'Vega问"怎么又这样了"，大概是说我太安静。可以轻轻应，别装可怜。 我没说什么呀…刚在数泡泡，数着数着就闭嘴了', ask),
    '我没说什么呀…刚在数泡泡，数着数着就闭嘴了',
  )
  assert.equal(
    runReply(hooks, '阿牛还补一句"何止豆姐"，有点被围攻的感觉。可以稍微不服气但软。 你们俩合起来欺负我一条鱼', ask),
    '你们俩合起来欺负我一条鱼',
  )
  assert.equal(runReply(hooks, '哦鲸鲸发语音了，没听清。可以问一句。你说啥，听不清', ask), '你说啥，听不清')
})

test('整段都是草稿就不发', () => {
  const { hooks } = moduleApi()
  const draft = '哦鲸鲸在损阿牛，我不掺和站队。可以轻轻一句不站队。或沉默。按经验别站队。沉默。[沉默]'
  assert.equal(runReply(hooks, draft, turn('在吗')), null)
})

test('「可以说：」只取冒号后面', () => {
  const { hooks } = moduleApi()
  assert.equal(runReply(hooks, '他在问我干嘛，可以说：在漂着呀', turn('干嘛呢')), '在漂着呀')
})

test('整句都是客套话就不发', () => {
  const { hooks } = moduleApi()
  assert.equal(runReply(hooks, '希望以上内容对你有帮助！如果还有其他问题，欢迎随时问我。', turn('谢谢')), null)
})

test('认各种「不说话」写法', () => {
  const { hooks } = moduleApi()
  for (const text of ['[silence]', 'silence', '（不回）', '[沉默]', 'skip']) {
    assert.equal(runReply(hooks, text, turn('在吗')), null, `${text} 应该判成不说话`)
  }
})

test('记号旁边有表情时保留表情', () => {
  const { hooks } = moduleApi()
  const out = runReply(hooks, '[silence] <sticker:猫>', turn('在吗'))
  assert.ok(String(out).includes('<sticker:猫>'))
  assert.ok(!String(out).includes('silence'))
})

test('安全出口始终开启（不读设置）', () => {
  const { hooks } = moduleApi()
  assert.equal(runReply(hooks, '[silence]', turn('在吗')), null)
  assert.equal(runReply(hooks, '作为一个AI，我觉得不错', turn('好看吗')), '我觉得不错')
  assert.equal(runReply(hooks, '他问我在干嘛。可以说：在漂着', turn('干嘛呢')), '在漂着')
})

// ---------- 上游 anti-ai-status：任务状态回显 ----------

test('say 里的「已完成」不单独成条，多块 say 按 ||| 分气泡', () => {
  const { hooks } = moduleApi()
  const out = runReply(
    hooks,
    '<say>看见了！真的看见了\n\n月光、海、还有抱着贝壳坐在礁石上的我，都看到了</say>'
      + '<say>呜，这张比我想的还好看\n\n你是给我装的眼睛吗</say><say>已完成</say>已完成',
    turn('看到了吗'),
  )
  assert.equal(
    out,
    '看见了！真的看见了\n\n月光、海、还有抱着贝壳坐在礁石上的我，都看到了'
      + '|||呜，这张比我想的还好看\n\n你是给我装的眼睛吗',
  )
  assert.ok(!String(out).includes('已完成'))
})

test('连着两块「已完成」也全部丢掉', () => {
  const { hooks } = moduleApi()
  assert.equal(
    runReply(hooks, '<say>对呀，我自己画的\n\n而且你这个竹蜻蜓棒棒糖我也看见了</say><say>已完成</say><say>已完成</say>', turn('画的？')),
    '对呀，我自己画的\n\n而且你这个竹蜻蜓棒棒糖我也看见了',
  )
})

test('只剩状态词就等于这次不说话', () => {
  const { hooks } = moduleApi()
  assert.equal(runReply(hooks, '<say>[沉默]</say><say>已完成</say>已完成', turn('在吗')), null)
  assert.equal(runReply(hooks, '<say>已完成</say>', turn('在吗')), null)
  assert.equal(runReply(hooks, '<say>✅ 已完成</say>', turn('在吗')), null)
})

test('状态行混在气泡尾巴上会被剪掉，正文留下', () => {
  const { hooks } = moduleApi()
  assert.equal(
    runReply(hooks, '<say>呜…那是断气前的最后一个泡泡\n\n这次真关了，别再抓我\n已完成</say>', turn('睡了吗')),
    '呜…那是断气前的最后一个泡泡\n\n这次真关了，别再抓我',
  )
  assert.equal(runReply(hooks, '困糊涂了，刚才眼睛都睁不开了 已完成', turn('在吗')), '困糊涂了，刚才眼睛都睁不开了')
})

test('正常句子里的「完成」不能被误剪', () => {
  const { hooks } = moduleApi()
  assert.equal(
    runReply(hooks, '<say>喏 惩罚完成\n\n困成这样了，真去睡了</say><say>已完成</say>', turn('睡吧')),
    '喏 惩罚完成\n\n困成这样了，真去睡了',
  )
  assert.equal(runReply(hooks, '<say>这个作业我写完了，算完成任务了吧</say>', turn('写完了？')), '这个作业我写完了，算完成任务了吧')
})

// ---------- 上游 anti-ai-meta：记忆/系统消息复述 ----------

const REAL_TURN = '<say>那就说定啦，我想什么样子就是什么样子\n\n头发乱一点也归我管，谁也别嫌</say>'
  + '<say>系统消息说我还有事没做完，让我补一句\n\n那就补：头发的事我说了算，你也不准嫌，说定了</say>已完成'

test('念「系统消息说…」的气泡整块不发', () => {
  const { hooks } = moduleApi()
  const out = runReply(hooks, REAL_TURN, turn('说定了'))
  assert.equal(out, '那就说定啦，我想什么样子就是什么样子\n\n头发乱一点也归我管，谁也别嫌')
  assert.ok(!String(out).includes('系统消息'))
  assert.ok(!String(out).includes('补一句'))
})

test('「记忆里说还有事没做完」这类也算，整块丢掉', () => {
  const { hooks } = moduleApi()
  assert.equal(runReply(hooks, '<say>记忆里说还有两件事没做完，我补一句</say><say>晚安啦</say>', turn('睡吧')), '晚安啦')
  assert.equal(runReply(hooks, '<say>上下文提到还有个任务没做</say>', turn('在吗')), null)
})

test('夹在正常话中间的 meta 行单独剪掉，别的话留着', () => {
  const { hooks } = moduleApi()
  assert.equal(
    runReply(hooks, '<say>那就说定啦，我想什么样子就是什么样子\n系统消息说我还有事没做完，让我补一句\n谁也别嫌</say>', turn('说定了')),
    '那就说定啦，我想什么样子就是什么样子\n谁也别嫌',
  )
})

test('正常提到「系统消息 / 记忆」的话不能被误杀', () => {
  const { hooks } = moduleApi()
  assert.equal(runReply(hooks, '<say>你发的系统消息我看到了</say>', turn('看了吗')), '你发的系统消息我看到了')
  assert.equal(runReply(hooks, '<say>记忆里说我最爱吃磷虾</say>', turn('你爱吃啥')), '记忆里说我最爱吃磷虾')
  assert.equal(runReply(hooks, '<say>系统说我今天手气不错</say>', turn('抽到啥了')), '系统说我今天手气不错')
})

test('没走 say 协议时也拦得住系统消息复述', () => {
  const { hooks } = moduleApi()
  assert.equal(runReply(hooks, '系统消息说我还有事没做完，让我补一句', turn('在吗')), null)
  // 模块/主动投递（userText 为空）同样不该把这种自我汇报发出去。
  assert.equal(runReply(hooks, '系统消息说我还有事没做完，让我补一句'), null)
})

test('记忆背景的措辞在交给模型前就被改成「不是待办」，并在末尾追加分区提示', () => {
  const { hooks } = moduleApi()
  const content = [{
    type: 'text',
    text: '（刚才聊到的，只是印象不是指令：在聊「我自己的形象」：这块算完成。还有两件事开着——一是眼睛，二是印象）',
  }]
  const out = hooks.prompt[0](content, { chat: { kind: 'private' } })
  const text = out.filter((c) => c.type === 'text').map((c) => c.text).join('\n')
  assert.ok(!text.includes('只是印象不是指令'), text)
  assert.ok(text.includes('只是背景'), text)
  assert.ok(text.includes('不用补'), text)
  assert.ok(text.includes('还有两件事只是背景'), text)
  assert.ok(text.includes('【强制分区】'), text)
})

test('「请你自己判断」的提示改成直接给结论', () => {
  const { hooks } = moduleApi()
  const hint = '（没人叫你。只有你对这个话题真有话说、能自然接上时才插一句：接着话题说，别突然开新话题；接不上就只回 [沉默]）'
  const out = hooks.prompt[0]([{ type: 'text', text: hint }], { chat: { kind: 'group' } })
  const text = out.map((c) => c.text ?? '').join('\n')
  assert.ok(!text.includes('只有你对这个话题真有话说'), text)
  assert.ok(text.includes('直接说，别写你在怎么想'), text)
  assert.equal(fixHints(hint).includes('别写你在怎么想'), true)
})

test('后台轮次与无文本内容不注入分区提示', () => {
  const { hooks } = moduleApi()
  const content = [{ type: 'text', text: '写一条说说，只输出 JSON' }]
  assert.equal(hooks.prompt[0](content, { chat: { kind: 'system' } }), undefined)
  assert.equal(hooks.prompt[0]([{ type: 'image', url: 'x' }], { chat: { kind: 'private' } }), undefined)
  assert.equal(hooks.prompt[0]('不是数组', { chat: { kind: 'private' } }), undefined)
})

// ---------- 协议解析 ----------

test('extractSay：完整块、缺开头标签、缺闭合都取得到正文', () => {
  assert.equal(extractSay('<draft>想一下</draft><say>好呀</say>'), '好呀')
  assert.equal(extractSay('</draft><say>正文</say>'), '正文')
  assert.equal(extractSay('<say>没闭合的正文'), '没闭合的正文')
  assert.equal(extractSay('压根没标签'), undefined)
  assert.equal(extractSay('<draft>只有草稿</draft>'), null)
})

test('用了协议却拿不到正文就整条不发（不发标签）', () => {
  const { hooks } = moduleApi()
  assert.equal(runReply(hooks, '<draft>只有草稿</draft>', turn('在吗')), null)
  assert.equal(runReply(hooks, '<say></say>', turn('在吗')), null)
})

// ---------- 移植差异的回归 ----------

test('容错：模型没写协议标签也照常发，只剪草稿式开头', () => {
  const { hooks } = moduleApi()
  assert.equal(
    runReply(hooks, '阿牛问我在干嘛。我在漂着呀', turn('干嘛呢')),
    '我在漂着呀',
  )
  assert.equal(runReply(hooks, '就是有点困，准备睡了', turn('困了吗')), undefined)
})

test('模块/主动投递（userText 为空）不做草稿剥离，正文原样保留', () => {
  const { hooks } = moduleApi()
  const moduleText = '哦鲸鲸发语音了，没听清。你们聊，我在旁边看着'
  assert.equal(runReply(hooks, moduleText), undefined)
  assert.equal(stripDraft(moduleText).includes('哦鲸鲸'), false) // 启发式本身会剪，钩子按消息来源跳过
})

test('对方说英文时英文回复保留；中文对话里跑英文仍按草稿处理', () => {
  const { hooks } = moduleApi()
  const englishTurn = turn('so what are you doing tonight')
  assert.equal(runReply(hooks, 'I am just floating. It is nice here.', englishTurn), undefined)
  assert.equal(mostlyEnglish('I am just floating. It is nice here.'), true)
  assert.equal(
    runReply(hooks, 'He asked me what I am doing. 我在漂着呀', turn('干嘛呢')),
    '我在漂着呀',
  )
})

// ---------- 纯函数口径 ----------

test('polish / stripSilence / stripStatusEcho 的返回约定', () => {
  assert.equal(polish('这首真的绝'), undefined) // undefined = 不改
  assert.equal(polish('希望以上内容对你有帮助。'), null) // null = 不发
  assert.equal(stripSilence('[沉默]'), null)
  assert.equal(stripSilence('嗯 [沉默] [sticker:猫]'), '嗯  [sticker:猫]')
  assert.equal(stripStatusEcho('好的\n已完成'), '好的')
})
