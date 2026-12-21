import type { CampusContext, CampusContextType } from '../types/community'
import type { ClassProfile, Course } from '../types/timetable'
import { getTemplateCourses } from '../data/timetable'

const CONTEXT_TYPES: CampusContextType[] = ['course', 'affair', 'service', 'event']

export function normalizeCanonicalCourseTitle(title: string): string {
  const normalized = typeof title.normalize === 'function' ? title.normalize('NFKC') : title
  return normalized.trim().replace(/\s+/g, ' ')
}

export function createCourseContext(canonicalTitle: string): CampusContext | undefined {
  const title = canonicalTitle.trim().replace(/\s+/g, ' ')
  const normalizedTitle = normalizeCanonicalCourseTitle(canonicalTitle)
  if (!title || !normalizedTitle)
    return undefined
  return {
    type: 'course',
    id: `course:${normalizedTitle.toLowerCase()}`,
    title,
  }
}

export function normalizeCampusContext(value: unknown): CampusContext | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return undefined
  const candidate = value as Partial<Record<keyof CampusContext, unknown>>
  const type = typeof candidate.type === 'string' && CONTEXT_TYPES.includes(candidate.type as CampusContextType)
    ? candidate.type as CampusContextType
    : undefined
  const id = typeof candidate.id === 'string' ? candidate.id.trim() : ''
  const title = typeof candidate.title === 'string' ? candidate.title.trim() : ''
  if (!type || !id || !title || id.length > 180 || title.length > 80)
    return undefined
  return { type, id, title }
}

export function sameCampusContext(a?: CampusContext, b?: CampusContext): boolean {
  return a?.type === b?.type && a?.id === b?.id && a?.title === b?.title
}

export function getCanonicalCourseContext(
  course: Course | undefined,
  profile: Pick<ClassProfile, 'classId' | 'className'> | null | undefined,
): CampusContext | undefined {
  if (!course || course.source !== 'class-template' || !profile)
    return undefined
  const templateId = course.templateCourseId || course.id
  const template = getTemplateCourses(profile).find(item => (item.templateCourseId || item.id) === templateId)
  return template ? createCourseContext(template.name) : undefined
}

export function getCourseContextsForProfile(
  profile: Pick<ClassProfile, 'classId' | 'className'> | null | undefined,
): CampusContext[] {
  if (!profile)
    return []
  const contexts = new Map<string, CampusContext>()
  const templates = getTemplateCourses(profile)
    .sort((a, b) => a.weekday - b.weekday || a.startSection - b.startSection || a.endSection - b.endSection || a.id.localeCompare(b.id))
  for (const template of templates) {
    const context = createCourseContext(template.name)
    if (context && !contexts.has(context.id))
      contexts.set(context.id, context)
  }
  return [...contexts.values()]
}

function decodeRouteValue(value: unknown): string {
  if (typeof value !== 'string')
    return ''
  try {
    return decodeURIComponent(value)
  }
  catch {
    return ''
  }
}

export function contextFromRoute(query: Record<string, unknown> | undefined): CampusContext | undefined {
  return normalizeCampusContext({
    type: decodeRouteValue(query?.contextType),
    id: decodeRouteValue(query?.contextId),
    title: decodeRouteValue(query?.contextTitle),
  })
}

export function navigateToCommunityContext(context: CampusContext): void {
  const value = normalizeCampusContext(context)
  if (!value) {
    uni.showToast({ title: '关联信息无效', icon: 'none' })
    return
  }
  const query = `contextType=${encodeURIComponent(value.type)}&contextId=${encodeURIComponent(value.id)}&contextTitle=${encodeURIComponent(value.title)}`
  uni.navigateTo({ url: `/pages/community/context?${query}` })
}

interface PublishContextBridge {
  setPendingPublishContext: (context: CampusContext) => void
  clearPendingPublishContext: () => void
}

export function navigateToContextPublisher(context: CampusContext, bridge: PublishContextBridge): void {
  const value = normalizeCampusContext(context)
  if (!value) {
    uni.showToast({ title: '关联信息无效', icon: 'none' })
    return
  }
  bridge.setPendingPublishContext(value)
  uni.switchTab({
    url: '/pages/publish',
    fail: () => {
      bridge.clearPendingPublishContext()
      uni.showToast({ title: '暂时无法打开发布页', icon: 'none' })
    },
  })
}
