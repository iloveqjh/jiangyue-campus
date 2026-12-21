import { publicNoticeExcerpt, summarizeCampusNotice } from '../../../cloudfunctions/communityApi/lib/campus-notice.mjs'

const placeFields = {
  location: { label: '在哪里', limit: 160, long: false },
  hours: { label: '开放时间', limit: 160, long: false },
  usage: { label: '怎么办', limit: 500, long: true },
  highlights: { label: '值得推荐什么', limit: 500, long: true },
  budget: { label: '预算', limit: 120, long: false },
  description: { label: '介绍', limit: 1200, long: true },
}

const fieldKeys = {
  service: ['location', 'hours', 'usage', 'description'],
  nearby: ['location', 'highlights', 'budget', 'description'],
}

const placeholders = {
  location: '写楼层、门牌或附近好找的地标',
  hours: '例如工作日 09:00–17:30',
  usage: '怎样办理、需要带什么、能否自助',
  highlights: '点过什么、适合谁、有什么值得去',
  budget: '有把握的话，可写实际价格或人均花费',
  description: '简要说说你知道的情况',
}

export function isPlaceKind(kind) {
  return kind === 'service' || kind === 'nearby'
}

export function fieldsForPlaceProposal(kind) {
  return fieldKeys[kind].map(key => ({
    key,
    ...placeFields[key],
    label: kind === 'nearby' && key === 'description' ? '体验介绍' : placeFields[key].label,
    placeholder: placeholders[key],
  }))
}

export function emptyPlaceProposalFields() {
  return { location: '', hours: '', usage: '', highlights: '', budget: '', description: '' }
}

export function readPlaceProposalDetails(kind, input) {
  if (!isPlaceKind(kind) || !input || typeof input !== 'object' || Array.isArray(input))
    return
  const details = {}
  for (const key of fieldKeys[kind]) {
    const value = input[key]
    if (typeof value === 'string' && value.trim())
      details[key] = value.trim().slice(0, placeFields[key].limit)
  }
  return Object.keys(details).length ? details : undefined
}

const labelledPlaceFields = {
  location: /^(?:地点|位置|在哪里|所在位置|详细地址|地址|导航地址|怎么去|路线|怎么走)\s*[:：是在]\s*/u,
  hours: /^(?:开放时间|营业时间|服务时间|工作时间|开放时段)\s*[:：是为]\s*/u,
  usage: /^(?:怎么办理?|如何使用|怎么用|办理(?:方式|流程|步骤)|使用(?:方法|流程|步骤)|所需材料|需要带什么)\s*[:：]\s*/u,
  highlights: /^(?:推荐(?:什么|菜品|理由)?|值得推荐什么|必点|必吃|招牌菜?|特色菜?|好吃的是|值得一试)\s*[:：]\s*/u,
  budget: /^(?:实际花费|消费预算|人均(?:消费|花费)?|预算|价格|参考价)\s*[:：]\s*/u,
  description: /^(?:体验介绍|体验(?:感受)?|详细介绍|服务(?:介绍|简介)|介绍|简介|其他情况)\s*[:：]\s*/u,
}

const naturalPlaceFields = {
  location: /^(?:(?:位置|地址)?(?:就在|位于|坐落于)|从?(?:学校)?[东西南北]门(?:出来|出去|出门)|(?:换到|搬到|搬至)(?:教学楼|图书馆|宿舍|食堂))/u,
  hours: /^(?:(?:营业|开放|服务)(?:时间)?[是为从]|(?:工作日|周[一二三四五六日天末]|每天).{0,55}(?:开放|营业|休息|[:：]\d{2}|[点时]))/u,
  usage: /^(?:(?:要|想|如果要)办理|(?:办理|使用|借用|取件)时?|需要(?:[先带到]|准备)|(?:到|去)之前|(?:到了|到店后)?先(?:[刷带领拿扫去在]|出示)|接着|然后(?:[拿带去扫]|登记))/u,
  highlights: /^(?:(?:我|我们|个人|最)?(?:更|比较|最)?推荐|值得推荐|好吃的是|必点|必吃|招牌|特色|我最喜欢|点了|我们点了|最好吃)/u,
  budget: /^(?:人均|预算|参考价|标价|价格|每(?:人|份))[^。]{0,30}(?:\d|[一二三四五六七八九十两几]+[元块])/u,
}

const labelledTitle = /^(?:投稿标题|标题|服务名称|店名|地点名称|(?:店铺|店家|餐厅|去处|门店)?名称|名字)\s*[:：叫是为]\s*([^，,。；;！!?？]{1,100})/u
const naturalTitle = /(?:(?:这家|那家|门口那家)(?:店|餐馆|小馆)?叫|(?:店名|名字)(?:叫|是)|(?:这项|这个)服务叫|一家叫[“「])\s*([^”」，,。；;！!?？]{1,100})[”」]?/u
const placeClause = /[。；！？;!?]+|[，,](?=\s*(?:位于|就在|人均|预算|我(?:最|还)?推荐|(?:营业|开放)时间|地址|地点|工作日|周[一二三四五六日末]))/u
const recognizedLabel = /^(?:时间|地点|位置|官网|来源|参考链接|去过时间|体验日期)\s*[:：]/u

function keyForClause(clause, keys) {
  return keys.find(key => labelledPlaceFields[key].test(clause))
    ?? keys.find(key => naturalPlaceFields[key]?.test(clause))
}

export function extractPlaceProposalDraft(kind, notice) {
  const noticeSummary = summarizeCampusNotice(notice)
  const sourceOptions = noticeSummary.sources.map(source => source.url)
  const namedSources = noticeSummary.sources.filter(source => source.kind === 'official-label')
  const sourceUrl = namedSources.length === 1 ? namedSources[0].url : sourceOptions.length === 1 ? sourceOptions[0] : ''
  // Apply the shared privacy filter before classifying individual place fields.
  const lines = publicNoticeExcerpt(notice, '', notice.length).split(/\r?\n/u).filter(Boolean)
  const candidate = lines.find(line => labelledTitle.test(line) || naturalTitle.test(line))
  const named = candidate?.match(labelledTitle)?.[1] ?? candidate?.match(naturalTitle)?.[1]
  const first = lines[0] ?? ''
  const firstUnlabelled = first.length <= 48 && !recognizedLabel.test(first)
    && !/[。；;！？!?]/u.test(first) && !keyForClause(first, fieldKeys[kind])
    && !/^(?:[我请想帮嗨]|刚刚|今天|昨天|上周)/u.test(first)
  const title = named?.trim() || (firstUnlabelled ? first : '')
  const chunks = { location: [], hours: [], usage: [], highlights: [], budget: [], description: [] }
  for (const line of lines) {
    const body = line === candidate ? line.replace(labelledTitle, '').replace(naturalTitle, '').replace(/^[，,：:\s]+/u, '') : line
    if (line === title || !body || /^(?:https?:\/\/|参考来源\s*[:：])/u.test(body))
      continue
    const field = keyForClause(body, fieldKeys[kind])
    if (!field && recognizedLabel.test(body))
      continue
    const explicit = field && labelledPlaceFields[field].test(body)
    const clauses = explicit ? [body] : body.split(placeClause)
    for (const part of clauses) {
      const clause = part.trim()
      if (!clause)
        continue
      const key = keyForClause(clause, fieldKeys[kind]) ?? 'description'
      const value = clause.replace(labelledPlaceFields[key], '').trim()
      if (value)
        chunks[key].push(value)
    }
  }
  const values = Object.fromEntries(fieldKeys[kind].map(key => [key, [...new Set(chunks[key])].join(key === 'description' ? '\n' : '；')]))
  const placeDetails = readPlaceProposalDetails(kind, values)
  return { title, sourceUrl, sourceOptions, placeDetails }
}
