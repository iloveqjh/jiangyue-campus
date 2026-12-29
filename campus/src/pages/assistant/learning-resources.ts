import type { CourseResource, CourseResourceGroup } from '../../types/course-resources'
import type { CampusAnswer } from './answers'
import { normalizeSearchText } from '../../utils/campus-query'
import { courseResourceTopics, isCourseResourceQuery, isPublicCourseResource } from '../../utils/course-resources'
import { searchCourseResources } from '../../utils/search'

const quickReview = /考前|期末|冲刺|突击|速成|快速复习|太长|短一点/
const structuredStudy = /系统|零基础|从头|没听懂|跟不上|补课|全程|全套/
const structuredResource = /系统(?:课|学习|补课|梳理)|零基础|从头|全程/
const discussion = '如果本机课表里有这门课，点课程后可选「同学讨论」向同学提问。'

function normalize(value: string) {
  return normalizeSearchText(value.normalize('NFKC').replace(/^演示\s*[·・]\s*/, ''))
}

function mentionsAuthor(resource: CourseResource, query: string) {
  return [resource.publisher, resource.source].some((name) => {
    if (!name || name === resource.platform)
      return false
    const short = normalize(name).replace(/(?:老师|程序员|师兄|教授)$/, '')
    return short.length >= 2 && query.includes(short)
  })
}

function hours(value: string) {
  const count = /(\d+|[一两二三四五六七八九十])(?:个?小时|个钟)/.exec(value)?.[1]
  return count ? Number(count) || '零一二三四五六七八九十'.indexOf(count.replace('两', '二')) : 0
}

function resourceAnswer(group: CourseResourceGroup, resource: CourseResource | undefined, stableLinks: boolean, query = '', keyword?: string): CampusAnswer | undefined {
  const [source] = searchCourseResources([group], keyword ?? resource?.title ?? group.canonicalName, stableLinks)
  if (!source)
    return
  if (!resource) {
    const pending = group.resources.some(item => item.status === 'pending') ? '其中有待核实的资源。' : ''
    return { text: `${group.canonicalName}的公开学习资源已收录，可点开目录查看各项的用途和来源。${pending}`, sources: [source] }
  }
  const credit = [...new Set([resource.source, resource.platform].filter(Boolean))].join(' · ')
  const pending = resource.status === 'pending' ? '这条资源仍待核实。' : ''
  const help = resource.searchKeyword && /搜索词|链接打不开/.test(query) ? '点开下方资源，选「复制搜索词」再到对应平台搜索。' : ''
  return {
    text: [resource.title, resource.description, credit ? `来源 · ${credit}` : '', pending, help].filter(Boolean).join('\n'),
    sources: [{ ...source, id: `${source.id}:${resource.id}`, resourceId: resource.id, title: resource.title }],
  }
}

export function answerCourseResourceQuestion(question: string, groups: readonly CourseResourceGroup[], stableLinks: boolean, previousId?: string, previousQuestion = '', previousResourceId?: string): CampusAnswer | undefined {
  const query = normalize(question)
  if (/课表|课程详情/.test(query) && /没找到|没有|缺少/.test(query) && /教材|资料|资源/.test(query) && /问同学|问同班|讨论/.test(query))
    return { text: discussion, sources: [] }
  if (/图书馆|食堂|驿站|公交|报名|准考证|有课(?!件|程)|第几节|几点上|上课地点|换教室|调课|停课|换个问题/.test(query))
    return
  const continuing = previousId && /^(?:[那这换]|(?:还有|有没有|有)?(?:教材|课本|讲义|笔记|课件|题库))|他家|同一个老师|说错|也有|长一点|短一点|配套|指定|太长/.test(query)
  const previous = continuing ? groups.find(group => group.id === previousId) : undefined
  const priorItem = previous?.resources.find(item => item.id === previousResourceId && !item.archived && isPublicCourseResource(item))
  if (continuing && previousResourceId && !priorItem && /他家|这门|这套|同一个老师/.test(query))
    return { text: '上一条学习资料已无法核对，请重新查找课程。', sources: [] }
  if (!isCourseResourceQuery(query) && !previous)
    return
  if (courseResourceTopics(query).length && !previous && !/课程?|资源|资料|网课|教材|讲解|视频|入门|基础|教程|学习|复习|练习|搜索词|有没有|想[找学看]/.test(query))
    return
  const publicGroups = groups.map(group => ({
    ...group,
    resources: group.resources.filter(item => !item.archived && isPublicCourseResource(item)),
  })).filter(group => group.resources.length)
  const titles = publicGroups.flatMap(group => group.resources.flatMap((resource) => {
    const title = normalize(resource.title)
    return title.length >= 4 && query.includes(title) ? [{ group, resource, length: title.length }] : []
  })).sort((a, b) => b.length - a.length)
  const exact = titles[0] && titles[0].length !== titles[1]?.length ? titles[0] : undefined
  const courses = publicGroups.flatMap((group) => {
    const names = [group.canonicalName, ...group.aliases].map(normalize).filter(name => name.length >= 2 && query.includes(name))
    return names.length ? [{ group, length: Math.max(...names.map(name => name.length)) }] : []
  }).sort((a, b) => b.length - a.length)
  const matched = courses[0]?.length !== courses[1]?.length ? courses[0]?.group : undefined
  const author = /他家|同一个老师/.test(query) && previous ? normalize(priorItem?.source ?? previousQuestion) : query
  const named = (matched ? [matched] : publicGroups).flatMap(group => group.resources
    .filter(item => mentionsAuthor(item, author))
    .map(resource => ({ group, resource })))
  const inherited = previous ? publicGroups.find(group => group.id === previous.id) : undefined
  const group = exact?.group ?? matched ?? (named.length === 1 ? named[0]?.group : undefined) ?? inherited
  if (!group || (!exact && !matched && !named.length && !/教材|课本|笔记|课件|讲义|题库|真题|听力|阅读|这门|换个|(?:长|短)一点|小时|太长/.test(query)))
    return

  if (/同步网课|同步课程|老师指定|学校指定|官方推荐|指定教材/.test(query)) {
    if (/同步/.test(query) && group.description?.includes('不代表'))
      return { text: group.description, sources: searchCourseResources([group], group.canonicalName, stableLinks) }
    return { text: '现有目录不能确认学校或老师指定的教材、版本或网课，请以任课老师通知为准。', sources: [] }
  }
  const prior = inherited?.id === group.id ? normalize(priorItem?.title ?? previousQuestion) : ''
  const requested = query.replace(/(?:不要|不用|不是)(?:[四六]级|c\+\+|python)|[四六]级的?(?:不用|不要)/g, '')
  const languages = courseResourceTopics(requested)
  if (languages.length > 1)
    return resourceAnswer(group, undefined, stableLinks)
  const language = languages[0] ?? courseResourceTopics(prior)[0]
  const skill = /听力|阅读/.exec(requested)?.[0] ?? (/真题/.test(requested) && /听力|阅读/.exec(prior)?.[0])
  const level = /四六级|四级|六级|cet-?[46]/.exec(requested)?.[0]?.replace(/cet-?4/, '四级').replace(/cet-?6/, '六级')
  const duration = hours(query)
  const textbook = /教材|课本/.test(query)
  const pastPapers = /真题/.test(query)
  const kind = /笔记|课件|题库|讲义/.exec(query)?.[0]
  const candidates = group.resources.filter((item) => {
    const title = normalize(item.title)
    if (named.length && !named.some(row => row.resource === item))
      return false
    if (textbook && item.type !== 'textbook')
      return false
    if (kind && !(kind === '笔记' && item.type === 'notes') && !title.includes(kind))
      return false
    if (pastPapers && !title.includes('真题'))
      return false
    if (language && !title.includes(language))
      return false
    if (skill && !title.includes(skill))
      return false
    if (level && level !== '四六级' && !title.includes('四六级') && !title.includes(level) && !title.includes(level === '四级' ? 'cet-4' : 'cet-6'))
      return false
    return !duration || hours(title) === duration
  })
  if (!candidates.length) {
    const missing = textbook ? '教材' : kind || [level, skill, pastPapers ? '真题' : ''].filter(Boolean).join('') || '符合这些条件的资料'
    return { text: `${group.canonicalName}的公开目录暂未收录${missing}。${discussion}`, sources: [] }
  }
  if (exact && candidates.includes(exact.resource))
    return resourceAnswer(group, exact.resource, stableLinks, query)
  if (candidates.length === 1 && (named.length || language || skill || level || duration || textbook || pastPapers || kind)) {
    const filter = language && group.resources.filter(item => normalize(item.title).includes(language)).length === 1 ? language : undefined
    return resourceAnswer(group, candidates[0], stableLinks, query, filter)
  }
  const preference = /轻松|不想听培训/.test(query) ? /轻松/ : /长一点|全一点|按专题/.test(query) ? /更完整|按主题/ : undefined
  const wantsReview = quickReview.test(query)
  const wantsStructure = structuredStudy.test(query)
  if (preference || wantsReview !== wantsStructure) {
    const relevant = candidates.filter((item) => {
      const label = [item.title, item.appliesTo].filter(Boolean).join(' ')
      if (preference)
        return preference.test(item.description ?? '')
      if (wantsReview)
        return quickReview.test(label)
      return !quickReview.test(label) && structuredResource.test(`${label} ${item.description ?? ''}`)
    })
    if (relevant.length === 1)
      return resourceAnswer(group, relevant[0], stableLinks, query)
  }
  return resourceAnswer(group, undefined, stableLinks, query, language)
}
