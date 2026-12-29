import type { CourseResource, CourseResourceGroup, CourseResourceSnapshot, CourseResourceType } from '../types/course-resources'
import { COURSE_RESOURCE_GROUPS, RESOURCE_TYPE_LABELS } from '../data/course-resources'

const programmingTopics = new Set(['c++', 'python'])
const examTopics = new Set(['四级', '六级', 'cet4', 'cet-4', 'cet6', 'cet-6'])

export function courseResourceTopics(query: string) {
  return [...programmingTopics].filter(topic => query.includes(topic))
}

export function normalizeResourceQuestion(query: string) {
  return query.normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/派森/g, 'python')
    .replace(/c加加/g, 'c++')
    .replace(/(^|[^施竣加手])工图(?!纸)/g, '$1工程制图')
    .replace(/浙大/g, '浙江大学')
}

// Read the time in a request or resource title, never a comparison in its description.
export function studyMinutes(text: string) {
  if (!/小时|钟/.test(text))
    return 0
  const digit = (s: string) => '零一二三四五六七八九'.indexOf(s.replace('两', '二'))
  const normalized = text.replace(/[一两二三四五六七八九十]+/g, (value) => {
    const [tens, ones] = value.split('十')
    const count = ones === undefined ? digit(value) : digit(tens || '一') * 10 + digit(ones || '零')
    return count > 0 ? String(count) : value
  })
  const part = /(?:(\d+(?:\.\d+)?)个?多?(半)?|半)(小时|钟头?|分钟)(?:(半)|(\d+)分钟)?/.exec(normalized)
  if (!part)
    return 0
  const count = Number(part[1] || 0) + (!part[1] || part[2] || part[4] ? 0.5 : 0)
  return part[3] === '分钟' ? count : count * 60 + Number(part[5] || 0)
}

export function isCourseResourceQuery(query: string, groups: readonly CourseResourceGroup[] = COURSE_RESOURCE_GROUPS) {
  const q = normalizeResourceQuestion(query)
  if (/学习资源|学习资料|课程资料|课程资源|复习资料|网课|教材|课件|题库|辅导课|公开课|练习题|考前突击课|期末速成课|c\+\+|python/.test(q))
    return true
  // In conversational requests the subject can be a course or a presenter.
  // A generic video, event or beginner question should not fetch the catalog.
  if (/报名|准考证|截止|监控|会议|开会|发视频|上传/.test(q))
    return false
  if (/核[实验]/.test(q) && /习题|教学视频|复习视频|学习视频|课程(?!表)/.test(q))
    return true
  if (!/哪一?[个门]课程组|资源(?:目录|里|库)|课本|笔记|讲义|真题|习题|精听|听力|阅读|视频|备考|复习|速成|冲刺|突击|零基础|从零|从头|入门|系统课|完整|补基础|更全|编程语言|哪本书|搜索词|几小时|长课|(?:大学|高校)(?:老师|教师|教授)/.test(q) && !studyMinutes(q))
    return false
  return groups.some(group => [group.canonicalName, ...group.aliases, ...group.resources.flatMap(item => [item.source, item.publisher])]
    .some(name => name && name.length >= 2 && q.includes(normalizeResourceQuestion(name))))
}

export function isPublicCourseResource(item: CourseResource) {
  return item.status !== 'demo' && Boolean(item.source && (item.url?.startsWith('https://') || item.searchKeyword))
}

function normalizeCourseName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase()
}

export function isCourseResourceGroupName(group: CourseResourceGroup, input: string): boolean {
  const term = normalizeResourceQuestion(input)
  return !programmingTopics.has(term) && !examTopics.has(term)
    && [group.canonicalName, ...group.aliases].some(name => normalizeResourceQuestion(name) === term)
}

export function findCourseResourceGroup(
  courseName: string,
  groups: readonly CourseResourceGroup[] = COURSE_RESOURCE_GROUPS,
): CourseResourceGroup | undefined {
  const normalized = normalizeCourseName(courseName)
  if (!normalized)
    return undefined
  return groups.find(group => [group.canonicalName, ...group.aliases]
    .some(name => normalizeCourseName(name) === normalized))
}

export function courseResourceLink(group: Pick<CourseResourceGroup, 'id' | 'canonicalName'>, query = '', resourceId = '') {
  const name = encodeURIComponent(group.canonicalName)
  const id = group.id ? `&groupId=${encodeURIComponent(group.id)}` : ''
  const resource = resourceId ? `&resourceId=${encodeURIComponent(resourceId)}` : ''
  const filter = query ? `&q=${encodeURIComponent(query)}` : ''
  return `/pages/course-resources/index?course=${name}${id}${resource}${filter}`
}

export function decodeCourseResourceParam(value: unknown, limit: number) {
  if (typeof value !== 'string')
    return ''
  try {
    return decodeURIComponent(value).trim().slice(0, limit)
  }
  catch {
    return value.trim().slice(0, limit)
  }
}

export function resolveCourseResourceLink(snapshot: Pick<CourseResourceSnapshot, 'groups' | 'tombstones'>, input: { groupId: string, courseName: string, resourceId: string, explicit: boolean }) {
  const { groupId, courseName, resourceId, explicit } = input
  const group = groupId ? snapshot.groups.find(item => item.id === groupId) : findCourseResourceGroup(courseName, snapshot.groups)
  if (!group) {
    const withdrawn = groupId ? snapshot.tombstones.groups.some(item => item.id === groupId) : snapshot.tombstones.groups.some(item => [item.canonicalName, ...item.aliases].some(name => normalizeCourseName(name) === normalizeCourseName(courseName)))
    return { state: withdrawn ? 'withdrawn' as const : explicit || groupId || resourceId ? 'invalid' as const : 'preparing' as const }
  }
  if (resourceId && !group.resources.some(item => item.id === resourceId)) {
    const withdrawn = snapshot.tombstones.resources.some(item => item.groupId === group.id && item.resourceId === resourceId)
    return { state: withdrawn ? 'withdrawn' as const : 'invalid' as const }
  }
  return { state: 'available' as const, group }
}

export function filterCourseResources(
  resources: readonly CourseResource[],
  type: CourseResourceType | 'all',
): CourseResource[] {
  return resources.filter(resource => type === 'all' || resource.type === type)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
}

// Explicit catalog labels take precedence over wording used to find a video on another platform.
export function courseResourceFocus(resource: CourseResource) {
  if (resource.type !== 'video-course')
    return
  const label = [resource.title, resource.appliesTo].join(' ')
  const full = /完整(?:课|讲解|教学)|全程|系统课/.test(label)
  const exam = /考前|期末|速成|冲刺|突击|复习/.test(label)
  return full === exam ? undefined : full ? 'full' : 'exam'
}

export function courseResourceSummary(resource: CourseResource) {
  const quick = /速成|冲刺|突击/.exec(resource.searchKeyword ?? '')?.[0]
  if (quick && courseResourceFocus(resource) === 'full')
    return `搜索词含「${quick}」，是否讲全请先核对平台上的课程章节。`
  // A direct link, search or type filter may have hidden the neighboring resource.
  return resource.description?.replace(/(^|[；。])[^；。]*。?$/, (clause, separator) => {
    if (!/[上下]方.{0,12}(?:课|资源|资料)/.test(clause))
      return clause
    return separator ? '。' : ''
  })
}

export function searchCourseResources(group: CourseResourceGroup, query: string): CourseResource[] {
  const terms = normalizeCourseName(query).split(' ').filter(Boolean)
  if (!terms.length)
    return group.resources.slice()
  const course = normalizeCourseName(group.canonicalName)
  const aliases = group.aliases.map(normalizeCourseName)
  const indexed = group.resources.map(resource => ({
    resource,
    names: [resource.title, resource.publisher, resource.source, resource.platform].map(name => normalizeCourseName(name ?? '')),
    text: [resource.title, resource.description, resource.platform, resource.searchKeyword, resource.source, resource.publisher, resource.appliesTo, resource.reviewer, RESOURCE_TYPE_LABELS[resource.type]]
      .filter(Boolean)
      .join(' ')
      .toLowerCase(),
  }))
  // An ordinary alias selects the course even when one resource happens to mention it.
  // Language and exam choices can still narrow the resources within the course.
  const resourceTerms = terms.filter(term => !course.includes(term) && !isCourseResourceGroupName(group, term)
    && (programmingTopics.has(term) || indexed.some(row => row.text.includes(term)) || !aliases.some(alias => alias.includes(term))))
  const exact = resourceTerms.filter(term => indexed.some(row => row.names.includes(term)))
  const full = resourceTerms.some(term => /^(?:完整|系统|全程)(?:课程?|讲解|教学)?$/.test(term))
  const exam = resourceTerms.some(term => /^(?:考前|期末)?(?:速成|冲刺|突击|复习)课?$|^(?:考前|期末)$/.test(term))
  return indexed.filter((row) => {
    if (!exact.every(term => row.names.includes(term)) || !resourceTerms.every(term => row.text.includes(term)))
      return false
    const focus = courseResourceFocus(row.resource)
    return !(full && focus === 'exam') && !(exam && focus === 'full')
  }).map(row => row.resource)
}

export function resourceCopyActions(resource: CourseResource): Array<{ label: string, value: string }> {
  const actions: Array<{ label: string, value: string }> = []
  if (resource.url?.trim())
    actions.push({ label: '复制链接', value: resource.url.trim() })
  if (resource.searchKeyword?.trim())
    actions.push({ label: '复制搜索词', value: resource.searchKeyword.trim() })
  if (resource.sourceUrl?.trim() && resource.sourceUrl !== resource.url)
    actions.push({ label: '复制来源链接', value: resource.sourceUrl.trim() })
  return actions
}
