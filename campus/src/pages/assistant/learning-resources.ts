import type { CourseResource, CourseResourceGroup } from '../../types/course-resources'
import type { CampusAnswer } from './answers'
import type { PreviousQuestion } from './turns'
import { courseResourceFocus, courseResourceSummary, courseResourceTopics, isCourseResourceQuery, isPublicCourseResource, normalizeResourceQuestion, studyMinutes } from '../../utils/course-resources'
import { searchCourseResources } from '../../utils/search'
import { productAnswer } from './product-guide'
import { discussionGuide } from './product-navigation'

const quickReview = /考前|期末|冲刺|突击|速成|快速复习|太长|短一点/
const structuredStudy = /系统|零基础|从头|从零|没听懂|跟不上|补课|全程|全套|补(?:完整)?基础|基础补全|慢慢学|完整(?:一?点的?)?课/
const structuredResource = /系统(?:课|学习|补课|梳理)|零基础|从头|全程/
const courseProgress = /同步(?:网课|课程|教材)|教学进度|(?:老师|教师|课堂|教材|上课|本班).{0,12}(?:进度|同步|一致|一样|逐[章课]|逐单元)|(?:按|跟着?).{0,12}教材.{0,8}[教讲学]/
const examScope = /全包|考试范围|(?:覆盖|包含|讲完).{0,10}(?:考试|考点|要考|题型)|(?:考点|要考|题型).{0,8}(?:全|覆盖|包含)|保证.{0,8}题型|[老教]师.{0,5}划.{0,4}(?:范围|重点|考点)|(?:看[这它]|[对跟]着看|按这个看).{0,4}就够/
const pickVideo = /(?:挑|选|推荐)一?[个套门节条][^,。!?;]{0,22}(?:网课|视频|教程)/
const asksPresenter = /主讲|讲师|哪位|老师(?:是谁|叫什么)|谁来?[讲教]|作者|发布者/
const verification = /核[实验]/
const discussion = discussionGuide?.body ?? ''
const otherSubject = /图书馆|食堂|饭堂|驿站|公交|报名|准考证|有课(?!件|程)|第几节|几点上|上课地点|换教室|调课|停课|换个问题|学习资源入口|课程讨论|常用工具/

export function asksClassChoice(query: string) {
  return /(?:上课|课堂|本班|我们班|我们老师|班里|本校|任课|这学期|老师(?:[会要让]|一定|到底|规定)).{0,12}(?:[用买订]|教(?![材得]))/.test(query)
    && !pickVideo.test(query) && !/(?:想找|想看|想听|推荐).{0,14}(?:网课|视频)/.test(query)
}

function normalize(value: string) {
  return normalizeResourceQuestion(value.replace(/^演示\s*[·・]\s*/, ''))
}

// Split preferences before matching titles. A declined author, level or study style
// is a constraint, never a positive search hit.
function studyChoices(query: string) {
  const excluded: string[] = []
  const requested: string[] = []
  const clauses = query.replace(/是不是|要不要|用不用/g, '是否')
    .replace(/([一两二三四五六七八九十\d]+(?:个?小时|个钟))版?(?:以外|之外)/g, ',不要$1,')
    .replace(/(?:来不及|没空|没时间)[听看]((?:系统)?长[课篇])|((?:系统)?长[课篇])我?(?:[看听]不完|来不及[听看])/g, '不要$1$2,')
    .split(/[,。;!?]|(?=而是|改成|换成|只想|只要|我想)/)
  for (const clause of clauses) {
    if (!clause || /先(?:停|放一边|不看)/.test(clause))
      continue
    const negative = /而非|不想|不要|不用|不是|不看|别再?(?:给我?|推荐?|看)|不喜欢|听不惯|排除|除了/.exec(clause)
    if (!negative) {
      const [declined, choice] = clause.split(/[以之]外/)
      if (choice !== undefined)
        excluded.push(declined!)
      requested.push(choice ?? clause)
      continue
    }
    const before = clause.slice(0, negative.index)
    const [after, alternative] = clause.slice(negative.index + negative[0].length).split(/想[找学看听]|[以之]外|(?=还[有能])/u)
    excluded.push(after || before)
    if (before && after)
      requested.push(before)
    if (alternative)
      requested.push(alternative)
  }
  return { requested: requested.join(','), excluded: excluded.join(',') }
}

function skillOf(text: string) {
  return /精听|听力|阅读/.exec(text)?.[0].replace('精听', '听力')
}

function levelOf(text: string) {
  return /四六级|四级|六级|cet-?[46]/.exec(text)?.[0].replace(/cet-?4/, '四级').replace(/cet-?6/, '六级')
}

// A new subject must survive removing the conversational lead-in, even when
// there are no resources for it in the current catalog.
function studyFollowUp(query: string) {
  const rest = query.replace(/^[啊唉那]?,?我?(?:临时|突然)?(?:有事|要?开会|有会)[,。!]?/, '')
    .replace(/^(?:快|马上)?(?:考试|期末)了?[,!。]?/, '')
    .replace(/^(?:课时?|视频|内容)?(?:太多|太长)?(?:[听看]不完|来不及),/, '')
    .replace(/^(?:[那请我想要找还偏换改成为个练看再,]|只(?!能)|有(?:没有)?|侧重|适合|来个)*/, '')
  const detail = /^(?:这[条门个套位]?(?:课|视频)?|它)?的?是?(?:哪位|谁讲|老师是谁|主讲|作者|来源|(?:目录里)?(?:已经?)?核[实验]|讲到|会讲|(?:能|可以)?学到|包括|覆盖|搜索词|[在去用]?(?:哪[个家]?|什么|啥)平台|平台|在哪[里儿]?能?[看听])/.test(rest)
    || (/^(?:[这它能]|光?看它|就?是|[老教]师|按这|可以|全包|考试范围|同步|跟教材)/.test(rest) && (courseProgress.test(rest) || examScope.test(rest)))
  const practice = /^(?:精听|听力|阅读|真题)/.test(rest)
  const preference = /^(?:这门课?)?(?:有(?:没有)?)?(?:期末|考前)?(?:速成|冲刺|突击|复习|系统|零基础|从头学|轻松(?:一点)?|[一两二三四五六七八九十\d]个?小时)(?:版|网课|课程?|视频|资料)?(?:[这那][个种]|[的吗么呢?。!])*$/.test(rest)
  const similar = /类似|同类/.test(rest)
  const budget = /^(?:现在)?[就还]?只能[\d.一两二三四五六七八九十个半小时分钟头]+(?:[了呢吧?。!]*$|,?(?:换(?:另?一)?个?[条套版短]|哪[版套]|[看听]完|复习|来得及))/.test(rest)
  const timeLimit = studyMinutes(rest) && (budget || (/^(?:现在)?[只就还]?(?:剩|最多|能(?:挤出|空出|抽出|[花留用看听]))/.test(rest)
    && /复习|哪[版套]|[看听]完|来得及|换(?:另?一|个)?[条套版短]/.test(rest)))
  const style = /^听?(?:风格|讲得?|讲解)?(?:更|稍微|比较)?轻松(?:一?点|些)?(?:的|教程|课程?|视频)?(?:[吗么呢?。!]*$|,)/.test(rest)
  const compareTeachers = /^(?:是?(?:打算|准备)?(?:从[头零]|系统)(?:慢慢)?学(?:习|的话)?[,。]?)?(?:找?谁的?|哪[个位]老师)讲(?:解|得)(?:更|比较)?(?:详细|细)/.test(rest)
  const related = similar || detail || practice || preference || timeLimit || style || compareTeachers || !!levelOf(rest)
    || /^(?:配套|指定)?的?(?:教材|课本|讲义|笔记|课件|题库)|^(?:老师|学校)指定|他家|同一个老师|说错|长一点|短一点|太长/.test(rest)
  return { related, detail: detail && !compareTeachers, practice, similar }
}

// A follow-up can omit the course entirely. Recheck the catalog before reusing its source.
export function needsLearningCatalog(question: string, previous?: PreviousQuestion) {
  if (isCourseResourceQuery(question))
    return true
  if (previous?.sourceIds.length !== 1 || (!previous.resourceId && !isCourseResourceQuery(previous.question)))
    return false
  const query = normalizeResourceQuestion(question)
  return !otherSubject.test(query) && !!studyFollowUp(studyChoices(query).requested).related
}

function mentionsAuthor(resource: CourseResource, query: string) {
  return [resource.publisher, resource.source].some((name) => {
    if (!name || name === resource.platform)
      return false
    return name.split(/\s+/).some((part) => {
      const short = normalize(part).replace(/(?:老师|程序员|师兄|教授)$/, '')
      return short.length >= 2 && query.includes(short)
    })
  })
}

function namedCourse(groups: CourseResourceGroup[], query: string) {
  const matches = groups.flatMap((group) => {
    const names = [group.canonicalName, ...group.aliases].map(normalize).filter(name => name.length >= 2 && query.includes(name))
    return names.length ? [{ group, length: Math.max(...names.map(name => name.length)) }] : []
  }).sort((a, b) => b.length - a.length)
  return matches[0]?.length !== matches[1]?.length ? matches[0]?.group : undefined
}

function scopeNote(group: CourseResourceGroup, query: string, resource?: CourseResource) {
  if (examScope.test(query))
    return `${group.description || ''}公开资料仅供辅助复习，不能保证覆盖本班全部考点和题型，请以任课老师划定的范围为准。`
  if (courseProgress.test(query))
    return `${group.description || ''}公开资源不能保证与本班教学进度一致，请以任课老师的安排为准。`
  const topic = /(?:讲到|教到|学到|会讲到?|涉及|包括)([\p{Script=Han}a-z+]{2,16}?)[吗么呢?。!]*$/u.exec(query)?.[1]
  if (resource && topic && ![resource.title, resource.description, resource.appliesTo].some(part => part && normalize(part).includes(topic)))
    return '公开简介未提及这个知识点，暂时无法确认是否讲到。'
  return ''
}

function resourceAnswer(group: CourseResourceGroup, resource: CourseResource | undefined, stableLinks: boolean, query = '', keyword?: string): CampusAnswer | undefined {
  const [source] = searchCourseResources([group], keyword ?? resource?.title ?? group.canonicalName, stableLinks)
  if (!source)
    return
  const scope = scopeNote(group, query, resource)
  if (!resource) {
    const pending = group.resources.some(item => item.status === 'pending') ? '其中有待核实的资源。' : ''
    const intro = scope || `${group.canonicalName}的公开学习资源已收录，可点开目录查看各项的用途和来源。`
    return { text: intro + pending, sources: [source] }
  }
  const course = /哪一?[门个]课|课程组/.test(query) || examScope.test(query) ? `课程组 · ${group.canonicalName}` : ''
  const credit = [...new Set([resource.source, resource.platform].filter(Boolean))].join(' · ')
  const origin = /平台|在哪[里儿]?能?[看听]/.test(query)
    ? resource.platform ? `目录标注的平台 · ${resource.platform}` : '目录未注明播放平台。'
    : credit ? `来源 · ${credit}` : ''
  const presenter = resource.publisher ? `作者或发布者 · ${resource.publisher}` : asksPresenter.test(query) && resource.source === resource.platform ? '目录未注明主讲人。' : ''
  const status = resource.status === 'pending' ? '这条资源仍待核实。' : '目录标注为已核实。'
  const authority = /学校|校方/.test(query) && verification.test(query) ? '目录不能确认是否由学校核实。' : ''
  const help = resource.searchKeyword && /搜索词|链接打不开/.test(query) ? '点开下方资源，选「复制搜索词」再到对应平台搜索。' : ''
  // Do not repeat a cross-recommendation of a study style the student rejected.
  const summary = courseResourceSummary(resource)
  const description = quickReview.test(studyChoices(query).excluded)
    ? summary?.replace(/；[^；]*$/, clause => quickReview.test(clause) ? '。' : clause)
    : summary
  return {
    text: [course, resource.title, description, scope, presenter, origin, status + authority, help].filter(Boolean).join('\n'),
    sources: [{ ...source, id: `${source.id}:${resource.id}`, resourceId: resource.id, title: resource.title }],
  }
}

export function answerCourseResourceQuestion(question: string, groups: readonly CourseResourceGroup[], stableLinks: boolean, previousId?: string, previousQuestion = '', previousResourceId?: string): CampusAnswer | undefined {
  const query = normalizeResourceQuestion(question)
  if (discussionGuide && /课表|课程详情/.test(query) && /没找到|没有|缺少|没(?:资料|资源|课件|教材|讲义)/.test(query)
    && /教材|资料|资源|讲义|课件/.test(query) && !/微信|公众号|网站|投稿/.test(query)
    && /问问?(?:上过(?:这门?课)?的?)?同[学班]|讨论|问上过?这门课的人|发.{0,12}(?:关联|课.{0,4}挂|帖问)/.test(query)) {
    return productAnswer(discussionGuide)
  }
  if (otherSubject.test(query))
    return
  if (/复制/.test(query) && /链接|网址|地址/.test(query) && !/复制(?:它的|这条|这个)?搜索词/.test(query))
    return
  const { requested, excluded } = studyChoices(query)
  const { related, detail, practice, similar } = studyFollowUp(requested)
  const lastGroup = previousId ? groups.find(group => group.id === previousId) : undefined
  const negativeOnly = !requested && excluded && (quickReview.test(excluded) || structuredStudy.test(excluded) || verification.test(excluded)
    || /轻松|培训|长课|长篇/.test(excluded) || studyMinutes(excluded) || skillOf(excluded) || lastGroup?.resources.some(item => mentionsAuthor(item, excluded)))
  const classChoice = asksClassChoice(requested)
  const continuing = previousId && (related || negativeOnly || (classChoice && /[这那][本套个门]|哪[种门]语言/.test(requested)))
  const previous = continuing ? lastGroup : undefined
  const priorItem = previous?.resources.find(item => item.id === previousResourceId && !item.archived && isPublicCourseResource(item))
  if (continuing && previousResourceId && !priorItem && (detail || similar || /他家|这门|这套|同一个老师/.test(query)))
    return { text: '上一条学习资料已无法核对，请重新查找课程。', sources: [] }
  if (!isCourseResourceQuery(query, groups) && !previous)
    return
  if (courseResourceTopics(query).length && !previous && !classChoice && !/课|资源|资料|教材|轻松|讲解|视频|入门|基础|教程|学习|复习|练习|搜索词|有没有|想[找学看]|从零|从头/.test(query))
    return
  const verifiedOnly = /[待未没]核[实验]/.test(excluded)
    || (/(?:已经?核[实验]|核[实验]过)的|只.{0,6}核[实验]/.test(requested) && !/是否|核[实验]过?的?[吗么]/.test(requested))
  const publicGroups = groups.map(group => ({
    ...group,
    resources: group.resources.filter(item => !item.archived && isPublicCourseResource(item)),
  })).filter(group => group.resources.length)
  const titles = publicGroups.flatMap(group => group.resources.flatMap((resource) => {
    const title = normalize(resource.title)
    return title.length >= 4 && requested.includes(title) ? [{ group, resource, length: title.length }] : []
  })).sort((a, b) => b.length - a.length)
  const exact = titles[0] && titles[0].length !== titles[1]?.length ? titles[0] : undefined
  const rejectedAuthor = excluded && publicGroups.some(group => group.resources.some(item => mentionsAuthor(item, excluded)))
  const matched = namedCourse(publicGroups, requested)
    ?? (rejectedAuthor || structuredStudy.test(excluded) || quickReview.test(excluded) ? namedCourse(publicGroups, excluded) : undefined)
  const sameAuthor = /他家|同一个老师/.test(requested)
  const author = priorItem?.publisher || (priorItem?.source !== priorItem?.platform ? priorItem?.source : undefined)
  const named = (matched ? [matched] : publicGroups).flatMap(group => group.resources
    .filter(item => sameAuthor ? author && [item.publisher, item.source].includes(author) : mentionsAuthor(item, requested))
    .map(resource => ({ group, resource })))
  if (sameAuthor && !named.length)
    return { text: '现有目录无法确认同一作者的相关资料。', sources: [] }
  const inherited = previous && !similar ? publicGroups.find(group => group.id === previous.id) : undefined
  const group = exact?.group ?? matched ?? (named.length === 1 ? named[0]?.group : undefined) ?? inherited
  if (!group && groups.length && verifiedOnly) {
    const topic = /核[实验]过?的([\p{Script=Han}a-z+]{2,18}?(?:视频|课程|资料|教材|讲义|课件))/u.exec(requested)?.[1]
    return { text: `公开目录暂未找到已核实的${topic || '相关学习资料'}。${discussion}`, sources: [] }
  }
  if (!group)
    return

  const prior = inherited?.id === group.id ? normalize(priorItem?.title ?? previousQuestion) : ''
  if (/老师指定|学校指定|官方推荐|指定教材|(?:统一|必须|要求)(?:购?买|订购|用).{0,12}(?:教材|课本|本书|版本|[这那]本)/.test(query)
    || (classChoice && !courseProgress.test(query) && /教材|课本|哪本书|[这那]本/.test(query))) {
    return { text: '现有目录不能确认学校或老师指定的教材、版本或网课，请以任课老师通知为准。', sources: [] }
  }
  if (classChoice && (courseResourceTopics(query).length || /编程语言/.test(query) || courseResourceTopics(prior).length))
    return { text: '公开网课只供辅助学习，不能确认本班使用的编程语言，请核对任课老师的要求。', sources: [] }
  if (detail && priorItem && prior && !verifiedOnly && !skillOf(requested) && !levelOf(requested))
    return resourceAnswer(group, priorItem, stableLinks, query)

  // A language in the title of an excluded presenter's course can still name the desired subject.
  const pick = pickVideo.exec(requested)?.[0]
  const selected = courseResourceTopics(pick ?? '')
  const explicitLanguages = selected.length ? selected : courseResourceTopics(requested)
  const languages = explicitLanguages.length || !rejectedAuthor ? explicitLanguages : courseResourceTopics(excluded)
  if (languages.length > 1)
    return resourceAnswer(group, undefined, stableLinks)
  const language = languages[0] ?? courseResourceTopics(prior)[0]
  const priorLevel = practice && prior ? levelOf(studyChoices(normalizeResourceQuestion(previousQuestion)).requested) ?? levelOf(prior) : undefined
  const level = levelOf(requested) ?? priorLevel
  const skill = skillOf(requested) ?? ((level || /真题/.test(requested)) && skillOf(prior))
  const duration = studyMinutes(requested)
  const compare = /比.+(?:小时|个钟).{0,12}?(完整|[长短全多少])/.exec(requested)?.[1]
  const moreComplete = compare === '完整' || compare === '全'
  const timeLimit = duration && !compare && /只剩|就剩|还剩|只有|只能|最多|以内|之内|不超过|来得及|[看听]得?完/.test(requested)
  const longCourse = /长课|长篇/.test(requested)
  const university = /(?:大学|高校)(?:老师|教师|教授)/.test(requested)
  const textbook = /教材|课本/.test(requested) && !courseProgress.test(requested)
  const video = /网课|视频|教程/.test(requested) && !textbook
  const pastPapers = /真题/.test(requested)
  const kind = /笔记|课件|题库|讲义/.exec(requested)?.[0]
  const avoidReview = quickReview.test(excluded)
  const avoidStructure = structuredStudy.test(excluded)
  const avoidDuration = studyMinutes(excluded)
  const avoidSkill = skillOf(excluded)
  const avoidLevel = levelOf(excluded)
  const avoidLanguages = courseResourceTopics(excluded).filter(topic => !languages.includes(topic))
  const avoidLightStyle = /轻松/.test(excluded)
  const preference = /轻松/.test(requested) || /培训/.test(excluded)
    ? /轻松/
    : /长一点|全一点|按专题|更完整|更全|讲(?:解|得)(?:更|比较)?(?:详细|细)/.test(requested) || moreComplete ? /更完整|按主题|讲解较细/ : undefined
  const wantsStructure = structuredStudy.test(requested) && !avoidStructure
  const wantsReview = (quickReview.test(requested) || (similar && !!priorItem && courseResourceFocus(priorItem) === 'exam')) && !avoidReview && (!wantsStructure || /冲刺|突击|速成/.test(requested))
  const candidates = group.resources.filter((item) => {
    const title = normalize(item.title)
    const length = studyMinutes(title)
    const itemSkill = skillOf(title)
    const itemLevel = levelOf(title)
    if (verifiedOnly && item.status !== 'verified')
      return false
    if (excluded && (mentionsAuthor(item, excluded) || excluded.includes(title)
      || (avoidDuration && avoidDuration === length) || (avoidSkill && avoidSkill === itemSkill)
      || (avoidLevel && avoidLevel === itemLevel) || avoidLanguages.some(topic => title.includes(topic)))) {
      return false
    }
    if (named.length && !named.some(row => row.resource === item))
      return false
    if (textbook && item.type !== 'textbook')
      return false
    if (video && item.type !== 'video-course' && !/视频/.test(title))
      return false
    if (kind && !(kind === '笔记' && item.type === 'notes') && !title.includes(kind))
      return false
    if (pastPapers && !title.includes('真题'))
      return false
    if (language && !title.includes(language))
      return false
    if (skill && itemSkill !== skill)
      return false
    if (level && level !== '四六级' && itemLevel !== '四六级' && itemLevel !== level)
      return false
    const long = /长课|长篇|课时较?[长多]/.test(title + (item.description ?? ''))
    if ((longCourse && !long) || (long && /长课|长篇/.test(excluded)))
      return false
    if (university && !/大学|学院|高校/.test([item.source, item.publisher].join(' ')))
      return false
    if (duration && !compare && (timeLimit ? !length || length > duration : length !== duration))
      return false
    if (compare && !moreComplete && (!length || (/[短少]/.test(compare) ? length >= duration : length <= duration)))
      return false
    if (moreComplete && (length === duration || !/更完整/.test(item.description ?? '')))
      return false
    const label = [item.title, item.appliesTo].filter(Boolean).join(' ')
    const focus = courseResourceFocus(item)
    const review = focus === 'exam' || quickReview.test(label)
    const structured = !review && (focus === 'full' || structuredResource.test(`${label} ${item.description ?? ''}`))
    if ((avoidReview && review) || (avoidStructure && structured))
      return false
    if (avoidLightStyle && /轻松/.test(item.description ?? ''))
      return false
    if (preference)
      return preference.test(item.description ?? '')
    if (wantsReview !== wantsStructure && !exact && !duration && !skill && !textbook && !kind)
      return wantsReview ? review : structured
    return true
  })
  if (!candidates.length) {
    if (timeLimit)
      return { text: '按目录标注的时长，暂未找到能在这段时间内看完的资料。', sources: [] }
    const subject = [level, skill, pastPapers ? '真题' : ''].filter(Boolean).join('')
    const missing = textbook ? '教材' : kind || subject || (verifiedOnly ? '相关资料' : '符合这些条件的资料')
    return { text: `${group.canonicalName}的公开目录暂未收录${verifiedOnly ? '已核实的' : ''}${missing}。${discussion}`, sources: [] }
  }
  if (exact && candidates.includes(exact.resource))
    return resourceAnswer(group, exact.resource, stableLinks, query)
  if (pick && language && candidates.length > 1)
    return resourceAnswer(group, candidates[0], stableLinks, query)
  const narrowed = candidates.length < group.resources.length && (verifiedOnly || excluded || longCourse || university || preference)
  if (candidates.length > 1 && (timeLimit || narrowed)) {
    const choices = candidates.slice(0, 3)
    const sources = choices.flatMap(item => resourceAnswer(group, item, stableLinks, query)?.sources ?? [])
    const text = choices.map(item => `${item.title}（${item.status === 'verified' ? '已核实' : '待核实'}）`).join('\n')
    return { text, sources }
  }
  if (candidates.length === 1 && (named.length || language || skill || level || duration || textbook || pastPapers || kind
    || longCourse || university || excluded || verifiedOnly || preference || wantsReview !== wantsStructure || asksPresenter.test(requested) || verification.test(requested))) {
    const filter = language && group.resources.filter(item => normalize(item.title).includes(language)).length === 1 ? language : undefined
    return resourceAnswer(group, candidates[0], stableLinks, query, filter)
  }
  return resourceAnswer(group, undefined, stableLinks, query, language)
}
