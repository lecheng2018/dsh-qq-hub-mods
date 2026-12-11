// 语感判定：一句话像不像「一眼人机」、够不够「真人金句」。
//
// 规则表移植自 aureth-labs/dsh-aurabot-qq-mods 的 modules/anti-bot（作者 旭光Ⅺ，MIT），
// 阈值和正则原样保留：那边调出来的经验值，不重调。区别是这里自己采集、自己判定、
// 自己消费，不依赖 anti-bot 模块。
//
// 都是纯函数，不读文件、不发网络，随便测。

/** 一句话最长按多少字判定；再长的截断，避免大段文本拖住正则。 */
export const MAX_SCORE_CHARS = 400

/** 一眼人机的特征：命中越多越像。 */
export const BOT_TELLS = [
  { id: 'assistant_voice', w: 5, re: /(作为(一个|一名)?\s*(AI|人工智能|AI\s*助手|语言模型|大模型)|我是(一个|一名)?\s*(AI|人工智能|语言模型)|我(无法|不能)提供|我无法(回答|评价|判断)|希望(这|以上)?(能|对)(对)?你(有(所)?帮助)?|很高兴(为您|为你)|为您服务|请问还有什么)/i, why: '客服腔/AI 自述' },
  { id: 'listy', w: 5, re: /(首先[，,].{0,40}其次|第一[，,、].{0,40}第二|1[.、].{0,30}\n?.{0,10}2[.、]|以下几点|(总结|归纳)一下|综上|值得一提|需要注意的(几点|是))/s, why: '列点/总结体' },
  { id: 'heading', w: 3, re: /(^|\n)\s*(#+\s|\*\*[^*\n]{2,24}\*\*|【[^】\n]{2,20}】\s*($|\n))/m, why: '标题/加粗排版' },
  { id: 'balanced', w: 3, re: /(总的来说|总体而言|总之|需要指出的是|值得注意的是|不可否认|综上所述|客观(地)?(来)?看|从某种(意义|角度))/, why: '公文体转折' },
  { id: 'emoji_wall', w: 2, re: /((?:[\u{1F300}-\u{1FAFF}]|\[[^\]]{1,10}\])\s*){3,}/u, why: '表情堆砌' },
  { id: 'overpolite', w: 2, re: /(感谢(您的)?(分享|观看|支持|阅读)|祝您|希望(这|以上)?(能|对)(对)?你(有(所)?帮助)?|如有(任何)?(疑问|问题).{0,10}欢迎|欢迎(随时)?(留言|评论|讨论))/, why: '过度客套' },
  { id: 'hedge', w: 1, re: /(可能(会|有)一定|在一定程度上|可以说是|从某种(意义|角度)上说|相对而言)/, why: '模糊限定词堆砌' },
  { id: 'too_complete', w: 2, re: /^[\s\S]{150,}$/, why: '一条评论写成长文' },
  { id: 'parallel', w: 1, re: /(既.{2,12}又.{2,12}还|不仅.{2,12}而且.{2,12}更)/, why: '排比套话' },
]

/** 真人味：命中这些要减分，别把真人误判成人机。 */
export const HUMAN_MARKS = [
  /(草|卧槽|我靠|啊这|笑死|哈哈哈哈|hhh|233|绷不住|离谱|绝了|好耶|牛|6+|真的服|救命|awsl|乐|麻了|破防|上头|逆天)/i,
  /(我也|我上次|我之前|我昨天|刚刚|刚才|我室友|我妈|我爸|我朋友|我们班)/,
  /^[^。！？\n]{1,10}$/,               // 很短
  /(\.{3,}|…{2,})/,                  // 省略号留白
  /[？?]{2,}/,                       // 连问
]

/** 「真人说得有意思」的信号：有这些才算金句。 */
export const WIT_MARKS = [
  { id: 'reversal', w: 2, re: /(结果|没想到|居然是|反而|笑不活了|白给|翻车|打脸|反转|也就图一乐|还真得看|还得看|不过是)/, why: '有反转/对比' },
  { id: 'metaphor', w: 2, re: /(像极了?|跟.{1,10}一样|活像|简直是|堪比|犹如|仿佛|像.{1,20}的(我|手|命))/, why: '有比喻' },
  { id: 'selfmock', w: 2, re: /(我是废物|我不配|就我|只有我|我人麻了|我寄了|菜就多练|我哭死|我没了|我也是孩子|月份大了点|没清醒的认知)/, why: '自嘲' },
  { id: 'concrete', w: 2, re: /(\d+[块元岁次天年个遍集小时分钟秒]|[一二两三四五六七八九十][次集天年个遍小时分钟秒]|第[一二三四五六七八九十\d]+[次集天]|我妈|我爸|我室友|我们班|楼下|隔壁|昨天|前天|上次)/, why: '具体细节' },
  { id: 'punchy', w: 1, re: /^[^。\n]{4,20}[！!？?]?$/, why: '短促有力' },
  { id: 'dialect', w: 1, re: /(咱|俺|弄啥|整|搁|得嘞|属实|贼|贼拉|老铁|巴适|安逸|俺们)/, why: '口语/方言' },
  { id: 'emojiOne', w: 1, re: /[😂🤣😭😅🤡💀🔥👏🙏]$/, why: '结尾一个表情刚好' },
  // B 站评论爱用的 [doge][笑哭] 这类站内表情：一个 = 有情绪，堆三个以上 = 表情堆砌（判人机用）
  { id: 'siteEmoji', w: 1, re: /\[[^\]]{1,10}\]/, why: '站内表情当语气' },
  { id: 'hyperbole', w: 2, re: /(可观测宇宙|全宇宙|全世界最|人类史上|史上最|宇宙级|天花板|封神|永远的神)/, why: '夸张到好笑' },
  { id: 'parody', w: 2, re: /(今犹在|不见当年|此情可待|人生若只如|雕栏玉砌|犹抱琵琶|安得广厦|何以解忧|问君能有)/, why: '化用古诗' },
  { id: 'summary', w: 1, re: /^(省流|一句话|总结)[:：]/, why: '简洁断言' },
  { id: 'absurd', w: 2, re: /(也就图一乐|真.{1,6}还得看|图一乐|专业人士|一看就是|这波啊|这操作|属于是)/, why: '嘴上吐槽' },
]

/** 有这些就算「有结构」，是值得学的真人写法（单纯的具体细节不够）。 */
const STRONG_HITS = new Set(['有反转/对比', '有比喻', '自嘲', '夸张到好笑', '化用古诗', '嘴上吐槽'])

/** 折叠空白、截断：入库前先规整成一行。 */
export function sanitizeLine(text, limit = 300) {
  return String(text ?? '').replace(/\s*\n+\s*/g, ' ').replace(/\s+/g, ' ').trim().slice(0, Math.max(1, limit))
}

/** 去掉占位符、emoji、空白和标点后剩下的「实在字」。 */
export function plainText(text) {
  return String(text ?? '')
    .replace(/\[[^\]]{0,30}\]/g, '')          // [图片]、[合并转发] 这类占位符
    .replace(/[\u{1F300}-\u{1FAFF}]/gu, '')   // emoji
    .replace(/[\s\p{P}]/gu, '')               // 空白和标点
}

/** 一句话还剩多少实在字。 */
export function meaningfulChars(text) {
  return plainText(text).length
}

/** 像不像人机：返回 { score, hits }。 */
export function scoreBot(text) {
  const t = String(text ?? '').trim().slice(0, MAX_SCORE_CHARS)
  if (!t) return { score: 0, hits: [] }
  let score = 0
  const hits = []
  for (const tell of BOT_TELLS) {
    if (tell.re.test(t)) { score += tell.w; hits.push(tell.why) }
  }
  for (const re of HUMAN_MARKS) {
    if (re.test(t)) score -= 1
  }
  // 太短的（「好」「哈哈」）没法说人家是人机
  if (t.length < 6) score -= 3
  return { score, hits }
}

/** 够不够「真人金句」：返回 { score, hits }。 */
export function scoreWit(text) {
  const t = String(text ?? '').trim().slice(0, MAX_SCORE_CHARS)
  if (!t) return { score: 0, hits: [] }
  if (scoreBot(t).score >= 4) return { score: -9, hits: ['先被认定成人机'] }
  const plain = plainText(t)
  if (plain.length < 3) return { score: -9, hits: ['没实质文字（占位符/表情）'] }
  // 剩下全是数字/符号（比如只回一个 1234567）也没什么语感可学
  if (!/[\u4e00-\u9fa5A-Za-z]/.test(plain)) return { score: -9, hits: ['没实质文字'] }
  if (t.length < 6) return { score: 0, hits: ['太短'] }
  if (t.length > 80) return { score: 0, hits: ['太长了，不像评论'] }

  let score = 0
  const hits = []
  let human = 0
  for (const re of HUMAN_MARKS) if (re.test(t)) human++
  if (/我/.test(t)) human++
  if (/(啊|吧|呢|嘛|呗|咯|哈|诶|欸|唉|哦|噢)/.test(t)) human++
  score += Math.min(human, 3)

  for (const mark of WIT_MARKS) {
    if (mark.re.test(t)) { score += mark.w; hits.push(mark.why) }
  }

  // 命中「强结构」本身就说明是真人写的：再加 1 分基础人味，
  // 免得「faker v bin 今犹在，不见当年斧王酱」这种既没口癖也没第一人称的好句子卡在门槛下
  const strong = hits.filter((h) => STRONG_HITS.has(h))
  if (strong.length) score += 1

  // 没有强结构、只有「具体细节」的，是句真人话但没有值得学的架子，收进去只会稀释库
  const dense = hits.filter((h) => h !== '短促有力').length
  if (!strong.length) return { score: Math.min(score, 2), hits }
  return { score: dense >= 1 ? score : Math.min(score, 1), hits }
}

export function isBotlike(text, threshold = 4) {
  return scoreBot(text).score >= numberOr(threshold, 4)
}

export function isGoodLine(text, threshold = 3) {
  return scoreWit(text).score >= numberOr(threshold, 3)
}

function numberOr(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}
