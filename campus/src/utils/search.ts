import type { CourseResourceGroup } from '../types/course-resources'
import type { CampusMaterial } from '../types/materials'
import type { SearchResult } from '../types/search'
import type { StudentAffair, StudentAffairTimeStatus } from '../types/student-affairs'
import { ACADEMIC_CALENDAR_EVENTS } from '../data/calendar'
import { COURSE_RESOURCE_GROUPS } from '../data/course-resources'
import { SERVICE_CATEGORIES } from '../data/services'
import { AFFAIR_CATEGORIES, AFFAIR_TIME_STATUS_LABELS } from '../data/student-affairs'
import { isWorkshopMaterial } from '../repositories/materials/workshop'
import { normalizeSearchText } from './campus-query'
import { courseResourceLink, courseResourceSummary, isCourseResourceGroupName, isPublicCourseResource, searchCourseResources as matchingCourseResources } from './course-resources'
import { materialPeriodLabel } from './material-display'
import { isNearbyDemo, materialTitle, NEARBY_CATEGORIES, NEARBY_EVIDENCE } from './nearby'
import { serviceDateLabel, serviceSummary } from './service-content'
import { affairTimeStatus, formatAffairDate } from './student-affairs'

export { normalizeSearchText }

type QuestionKind = 'hours' | 'deadline' | 'location' | 'route' | 'procedure' | 'materials'

const campusQuestions: { kind: QuestionKind, pattern: RegExp }[] = [
  { kind: 'hours', pattern: /^(.+?)(?:(?:几点|什么时候)(?:开门|关门|开放|营业|开饭|供餐|开)|营业到几点|开到几点|开放时间|营业时间)$/ },
  { kind: 'deadline', pattern: /^(.+?)(?:几点截止|什么时候截止|截止时间)$/ },
  { kind: 'location', pattern: /^(.+?)(?:在哪里|在哪儿|在哪|的位置)$/ },
  { kind: 'route', pattern: /^(.+?)(?:怎么坐|怎么去|怎么走|如何到达)$/ },
  { kind: 'route', pattern: /^(?:怎么去|怎么坐|如何到达)(.+)$/ },
  { kind: 'procedure', pattern: /^(.+?)(?:怎么办理|如何办理|怎么申请|如何申请)$/ },
  { kind: 'materials', pattern: /^(.+?)(?:需要什么材料|要哪些材料)$/ },
]
const resourceDirectoryKeywords = ['学习资源', '课程资源']

function campusQuestion(input: string) {
  const question = normalizeSearchText(input).replace(/^请问[，,]?/, '').replace(/[呀啊呢吗？?。！!]+$/, '')
  for (const { kind, pattern } of campusQuestions) {
    const subject = pattern.exec(question)?.[1]
    if (subject && subject.length >= 2)
      return { kind, subject }
  }
}

function hasQuestionInformation(item: CampusMaterial, kind: QuestionKind): boolean {
  switch (kind) {
    case 'hours':
      return item.kind === 'service' && Boolean(item.content.openingText || item.content.openingHours?.length)
    case 'deadline':
      return item.kind === 'affair' && Boolean(item.content.deadline)
    case 'location':
      return Boolean(item.content.location && (item.kind !== 'nearby' || item.content.locationVerified))
    case 'route':
      if (item.kind === 'service')
        return item.content.category === 'transport' && Boolean(item.content.sections?.length)
      return item.kind === 'nearby' && Boolean(item.content.outbound)
    case 'procedure':
      return item.kind === 'affair' && Boolean(item.content.process?.length)
    case 'materials':
      return item.kind === 'affair' && Boolean(item.content.materials?.length)
  }
}

function searchFields(title: string, aliases: string[], text: string[]) {
  return { title: normalizeSearchText(title), aliases: aliases.map(normalizeSearchText), text: text.filter(Boolean).map(normalizeSearchText) }
}

function materialSource(item: CampusMaterial) {
  const status = item.kind === 'affair' ? item.content.verificationStatus : item.kind === 'service' ? item.content.dataStatus : undefined
  // Workshop services retain the editor's collected/verified flag for later edits.
  if (status === 'demo' || (item.kind === 'nearby' ? isNearbyDemo(item) : isWorkshopMaterial(item.id)))
    return { badge: '本机演示资料' }
  if (status === 'pending')
    return { badge: '待核实' }
  const badge = item.kind === 'nearby' ? NEARBY_EVIDENCE[item.content.evidence] : status === 'collected' ? '作者整理' : '平台维护资料'
  const dateLabel = item.kind === 'service' ? serviceDateLabel(item.content) : item.content.verifiedAt ? `核对 ${item.content.verifiedAt}` : ''
  return { badge, dateLabel }
}

function noticeTiming(affair: StudentAffair, status: StudentAffairTimeStatus) {
  const label = AFFAIR_TIME_STATUS_LABELS[status]
  if (status === 'upcoming')
    return `${label} · ${formatAffairDate(affair.startAt)}开始`
  if (status === 'ended')
    return `${label} · ${formatAffairDate(affair.deadline)}`
  if (status === 'open')
    return `${label} · ${formatAffairDate(affair.deadline)}截止`
  return label
}

function score(query: string, fields: ReturnType<typeof searchFields>, subjectOnly = false): number {
  if (!query)
    return 1
  if (fields.title === query)
    return 4
  if (fields.title.includes(query))
    return 3
  if (fields.aliases.some(value => value.includes(query)))
    return 2
  return !subjectOnly && fields.text.some(value => value.includes(query)) ? 1 : 0
}
function resourceIndex(groups: readonly CourseResourceGroup[]) {
  return groups.flatMap((group) => {
    const resources = group.resources.filter(isPublicCourseResource)
    if (!resources.length)
      return []
    const fields = searchFields(group.canonicalName, [...group.aliases, ...resourceDirectoryKeywords, ...resources.map(item => item.title)], [group.description || '', ...resources.flatMap(item => [item.description || '', item.searchKeyword || '', item.platform || '', item.source || '', item.publisher || ''])])
    return [{ group, resources, fields }]
  })
}

function searchResourceIndex(index: ReturnType<typeof resourceIndex>, input: string, stableLinks: boolean): SearchResult[] {
  const resourceQuery = input.trim().slice(0, 100)
  const query = normalizeSearchText(input)
  if (!query)
    return []
  return index.flatMap(({ group, resources, fields }) => {
    const relevance = score(query, fields) || (resourceQuery.split(/\s+/).some(term => isCourseResourceGroupName(group, term)) ? 2 : 0)
    if (!relevance)
      return []
    const matches = resourceDirectoryKeywords.includes(query) ? resources : matchingCourseResources({ ...group, resources }, resourceQuery)
    if (!matches.length)
      return []
    const narrowed = matches.length > 0 && matches.length < resources.length
    const precise = matches.length === 1 && (narrowed || (!isCourseResourceGroupName(group, resourceQuery) && normalizeSearchText(matches[0]!.title).includes(query)))
    const resource = stableLinks && precise ? matches[0] : undefined
    const summary = (resource && courseResourceSummary(resource)) || group.description || '公开学习资源导航'
    return [{
      id: `course-resource:${group.id}`,
      type: 'course-resource' as const,
      sourceId: group.id,
      title: resource?.title ?? group.canonicalName,
      snippet: resource?.status === 'pending' ? `待核实 · ${summary}` : summary,
      metadata: ['辅助学习资源', `${narrowed ? matches.length : resources.length} 项`],
      ...(narrowed && { resourceQuery }),
      ...(stableLinks && { resourceGroupName: group.canonicalName, ...(resource && { resourceId: resource.id }) }),
      relevance,
    }]
  })
}
export function searchCourseResources(groups: readonly CourseResourceGroup[], input: string, stableLinks = false): SearchResult[] {
  return searchResourceIndex(resourceIndex(groups), input, stableLinks)
}

// Index only the published editions returned by the selected materials repository.
export function createCampusSearch(materials: readonly CampusMaterial[], resources = COURSE_RESOURCE_GROUPS as readonly CourseResourceGroup[], stableResourceLinks = false) {
  const index = materials.filter(item => item.state === 'published').map((item) => {
    const content = item.content
    const title = materialTitle(item)
    const details = [content.summary, content.source || '', content.notes || '', item.applicableTo]
    const aliases: string[] = []
    const customCategory = item.kind === 'affair' ? undefined : item.content.categoryLabel
    if (customCategory)
      details.push(customCategory)
    if (item.kind === 'service') {
      aliases.push(...(item.content.aliases || []))
      details.push(item.content.openingText || '', ...(item.content.sections || []).flatMap(section => [section.title, section.text]))
      details.push(item.content.location || '', item.content.phone || '', SERVICE_CATEGORIES.find(category => category.value === item.content.category)?.label || '')
    }
    else if (item.kind === 'affair') {
      aliases.push(...(item.content.aliases || []))
      details.push(item.content.publisher || '', item.content.originalText || '')
      details.push(item.content.contact || '', item.content.location || '', ...(item.content.materials || []), ...(item.content.requirements || []), ...(item.content.process || []), item.content.periodText || '', item.content.benefit || '', item.content.amount || '', item.content.startAt || '', item.content.deadline || '', item.content.sourceUrl || '', item.content.academicYear || '', item.content.term || '', item.content.versionLabel || '', AFFAIR_CATEGORIES.find(category => category.value === item.content.category)?.label || '')
    }
    else {
      const place = item.content
      aliases.push(...(place.aliases || []))
      details.push(...(place.sections || []).flatMap(section => [section.title, section.text]))
      details.push(place.suitableFor, place.reason, place.departurePoint, place.location || '', place.outbound || '', place.returnTrip || '', place.travelTime || '', place.budget || '', place.limitations || '', place.sourceUrl || '', '江粤周边', NEARBY_CATEGORIES.find(category => category.value === place.category)?.label || '')
    }
    const type = item.kind === 'service' ? 'campus-service' as const : item.kind === 'affair' ? 'student-affair' as const : 'nearby-place' as const
    const { badge, dateLabel } = materialSource(item)
    const snippet = item.kind === 'service' ? serviceSummary(item.content) : content.summary
    const distinction = item.kind === 'affair'
      ? [item.content.academicYear, item.content.term, item.content.publisher]
      : [item.kind === 'nearby' && !item.content.locationVerified ? undefined : item.content.location]
    const metadata = [customCategory, item.applicableTo, ...distinction, materialPeriodLabel(item), dateLabel].filter((value): value is string => !!value)
    const result = { id: `${item.kind}:${item.id}`, type, sourceId: item.id, title, snippet, metadata, badge }
    return { item, result, fields: searchFields(title, aliases, details) }
  })
  function searchMaterials(query: string, now: Date, questionKind?: QuestionKind): SearchResult[] {
    const matches: SearchResult[] = []
    for (const { item, result, fields } of index) {
      if (questionKind && !hasQuestionInformation(item, questionKind))
        continue
      // A venue mentioned only in directions is not the subject of a question.
      const relevance = score(query, fields, !!questionKind)
      if (!relevance)
        continue
      if (item.kind === 'affair') {
        const status = affairTimeStatus(item.content, now)
        matches.push({
          ...result,
          snippet: status === 'ended' ? '本次安排已截止，仅供查阅。' : result.snippet,
          metadata: [noticeTiming(item.content, status), ...result.metadata],
          relevance,
        })
      }
      else {
        matches.push({ ...result, relevance })
      }
    }
    return matches.sort((a, b) => b.relevance - a.relevance)
  }
  let indexedResources: ReturnType<typeof resourceIndex> | undefined
  return (input: string, now = new Date()): SearchResult[] => {
    let answers = searchMaterials(normalizeSearchText(input), now)
    if (!answers.length) {
      const question = campusQuestion(input)
      if (question)
        answers = searchMaterials(question.subject, now, question.kind)
    }
    if (!input.trim())
      return answers
    indexedResources ??= resourceIndex(resources)
    return [...answers, ...searchResourceIndex(indexedResources, input, stableResourceLinks)]
  }
}

export function searchCampus(materials: readonly CampusMaterial[], input: string): SearchResult[] {
  return createCampusSearch(materials)(input)
}
export function searchResultDestination(result: SearchResult): { url: string, isTab?: boolean } | undefined {
  if (result.type === 'calendar-event') {
    const day = result.calendarDate
    if (day !== undefined) {
      const event = ACADEMIC_CALENDAR_EVENTS.find(item => !item.isDemo && item.id === result.sourceId)
      // Recheck the cited range before switching from an event link to a day link.
      if (!event?.endDate || typeof day !== 'string' || day < event.startDate || day > event.endDate
        || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) {
        return
      }
      return { url: `/pages/calendar/index?date=${day}` }
    }
    return { url: `/pages/calendar/index?eventId=${encodeURIComponent(result.sourceId)}` }
  }
  if (result.type === 'campus-service')
    return { url: `/pages/services/detail?id=${encodeURIComponent(result.sourceId)}` }
  if (result.type === 'student-affair')
    return { url: `/pages/student-affairs/detail?id=${encodeURIComponent(result.sourceId)}` }
  if (result.type === 'nearby-place')
    return { url: `/pages/nearby/detail?id=${encodeURIComponent(result.sourceId)}` }
  if (result.type === 'course-resource') {
    if (result.resourceGroupName)
      return { url: courseResourceLink({ id: result.sourceId, canonicalName: result.resourceGroupName }, result.resourceQuery, result.resourceId) }
    const group = COURSE_RESOURCE_GROUPS.find(item => item.id === result.sourceId)
    if (group)
      return { url: courseResourceLink({ id: '', canonicalName: group.canonicalName }, result.resourceQuery) }
  }
}
