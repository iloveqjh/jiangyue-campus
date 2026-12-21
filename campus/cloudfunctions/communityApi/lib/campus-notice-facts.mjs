const publisher = /发布(?:单位|方|机构)是谁|谁发布|谁发的|哪个(?:单位|部门|机构|主办方)发布|(?:发布(?:单位|方|机构)|(?:由|是)谁发布)(?:[是为叫哪呢]|什么|[?？。！!]?$)/u
const prize = /奖金|现金奖|奖励金额|奖项金额/u
const teamQuestions = [
  /(?:报名|参赛|组队|参加).{0,4}(?:要|得|需要|至少|最多)[凑找组齐满]{0,2}(?:几|多少)个?人/u,
  /(?:组队|组团|[每一]队|队伍|团队).{0,12}(?:几|多少|人数|上限|限制|能有|可以有|最[多少]|单人|一个人)|组队.{0,4}要求/u,
  /(?:几|多少|一|[\p{Nd}二两三四五六七八九十]+)个?人.{0,10}(?:组[一成]?队|一组|一队|组团|成队|参赛|参加|报名|能报)/u,
  /(?:几|多少)[位名].{0,6}(?:组[一成]?队|组一组)|单人.{0,8}(?:参赛|报名|参加|组队)/u,
]

function compact(question) {
  return question.normalize('NFKC').replace(/\s/gu, '')
}

function teamSizeReply(q) {
  if (/^(?:那|这场)?(?:报名|参赛|组队)?(?:要|得|需要|至少|最多)[凑找组齐满]{0,2}(?:几|多少)个?人(?:才行|才够)?[呢呀啊?。!]*$/u.test(q))
    return true
  if (/^(?:那么?)?(?:我们|咱们?)?(?:[两二三四五六七八九十\d]+(?:个|人|个人)|俩人?|仨人?)(?:能|可以)?(?:一起)?(?:跨校|本校)?(?:[拼组凑]一?[队组]|搭个?伙)(?:参赛|报名)?(?:行不行|可以|能报|行)?[吗呢呀啊?。!]*$/u.test(q))
    return true
  return /^(?:那么?)?(?:我们|咱们?|我和同学)?(?:[两二三四五六七八九十\d]+个?人|[俩仨])(?:一起|组队|一队)?(?:够(?:数|人数|了)?|够不够|行不行|行|可以|能报名?|能参加)[不吗么呢呀啊吧?。!]*$/u.test(q)
}

export function noticeFactQuestion(question) {
  const q = compact(question)
  if (publisher.test(q))
    return 'publisher'
  if (prize.test(q))
    return 'prize'
  if (teamSizeReply(q) || teamQuestions.some(pattern => pattern.test(q)))
    return 'team'
}

export function isNoticeFactFollowUp(question) {
  if (teamSizeReply(compact(question)))
    return true
  const q = compact(question)
    .replace(/^那(?:么?|再问一下)(?=[这谁发奖组队团要几现])/u, '')
    .replace(/^[这那][场个条份项]?(?:比赛|竞赛|大赛|活动|通知|公告|赛事)的?/u, '')
  if (/^(?:谁发布的|谁发的|发布单位(?:是谁|是哪家|是什么)?)[吗呢呀啊吧?。！!]*$/u.test(q))
    return true
  if (/^(?:这个|它的)?(?:有|有没有)?(?:现金奖(?:金|励)?|奖金|奖励金额)(?:没有?|吗)?,?(?:是多少|有多少|多少钱|多少)?[吗呢呀啊吧?。！!]*$/u.test(q))
    return true
  return /^(?:(?:组队|队伍|团队)(?:要求|人数|多少人|几个人|最[多少]几个人)|(?:要|得)?几个人组队|几人一队|几个人一组|(?:一个人|单人)(?:能不能|可不可以|能|可以)(?:报名|参赛|参加))[吗呢呀啊吧?。！!]*$/u.test(q)
}

const absent = {
  publisher: '这份通知没有写明发布单位，可以打开原件核对。',
  prize: '这份通知没有写明奖金金额，可以打开原件核对。',
  team: '这份通知没有写明组队人数，可以打开原件核对。',
}

export function noticeFactMissing(kind) {
  return absent[kind]
}

function parts(...texts) {
  return texts.flatMap(text => text?.split(/[\n。！？；;]+/u).map(part => part.trim()).filter(Boolean) ?? [])
}

const nonPrizeAmount = /报名|收费|费用|路费|交通|住宿|门票|奖品|代金券|代币|积分|设备|赞助/u
const currency = /[\p{Nd}一二两三四五六七八九十百千万亿]\s*(?:元|块|美元|港币|人民币)|[¥￥$€]\s*\p{Nd}/u
const undisclosedPrize = /未(?:公布|披露|列明|公开|说明|明确)|待(?:定|公布|确认)|(?:无|不设|没有)(?:任何)?(?:奖金|现金奖)|(?:奖金|现金奖励?)(?:为|是)?(?:暂无|无)/u
const prizeQualifier = /^[尚仍还]?待.{0,8}(?:确认|公布)|^(?:具体|最终|实际)(?:金额|标准|情况)?以.{1,24}为准/u
const membersPerTeam = /(?:每(?:支|个)?队伍?|一队|一组|团队|组队)[^，,。；\n]{0,15}[\p{Nd}一二两三四五六七八九十]\s*[人名位]|[\p{Nd}一二两三四五六七八九十]\s*[人名位][^，,。；\n]{0,8}(?:组(?:队|成)|一(?:队|组)|成队)/u
const soloEntry = /(?:可|允许|接受|不接受|不允许|不能|仅限)以?(?:单人|个人)(?:报名|参赛|参加)/u
const participationTotal = /累计|总共|共有|参赛总人数|预计.{0,12}参赛|参赛队伍共有/u

function prizeClause(part) {
  return prize.test(part) && (undisclosedPrize.test(part) || (!nonPrizeAmount.test(part) && currency.test(part)))
}

function prizePassage(parts) {
  for (const part of parts) {
    const clauses = part.split(/[，,]/u).map(clause => clause.trim())
    const index = clauses.findIndex(prizeClause)
    if (index !== -1)
      return [clauses[index], ...(prizeQualifier.test(clauses[index + 1] ?? '') ? [clauses[index + 1]] : [])].join('，')
  }
}

export function noticeFactEvidence(content, kind) {
  if (kind === 'publisher') {
    if (content.publisher?.trim())
      return `发布单位：${content.publisher.trim()}`
    return parts(content.originalText, content.summary).find(part => /(?:发布单位|发布方|发布机构)\s*[:：]\s*\S+|由[^，,。；\n]{2,30}(?:发布|发出)[本该这]?(?:条|份)?(?:通知|公告|安排)?$/u.test(part))
  }
  if (kind === 'team') {
    return parts(...(content.requirements ?? []), content.originalText, content.summary)
      .find(part => soloEntry.test(part) || (membersPerTeam.test(part) && !participationTotal.test(part)))
  }
  const amount = content.amount?.trim()
  if (amount && !nonPrizeAmount.test(amount))
    return `奖励金额：${amount}`
  return prizePassage(parts(amount, content.benefit, content.originalText, content.summary))
}
