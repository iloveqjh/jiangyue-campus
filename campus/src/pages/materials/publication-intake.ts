import type { CourseResourceType } from '../../types/course-resources'
import { apiError, cloudTransport } from '../../repositories/community/runtime'

export const resourceTypes: { value: CourseResourceType, label: string }[] = [
  { value: 'video-course', label: '视频课程' },
  { value: 'textbook', label: '教材' },
  { value: 'notes', label: '笔记' },
  { value: 'exercise', label: '练习' },
  { value: 'tool', label: '工具' },
  { value: 'other', label: '其他' },
]

export type PublicationKind = 'affair' | 'course-resource'

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw apiError('INVALID_RESPONSE')
  return value as Record<string, unknown>
}

export async function callPublication(action: string, input: unknown) {
  const response = record(await cloudTransport(action, input))
  if (response.ok === false) {
    const error = record(response.error)
    const fallback = apiError(String(error.code))
    if (typeof error.message === 'string' && error.message.length <= 160)
      fallback.message = error.message
    throw fallback
  }
  if (response.ok !== true || !Object.hasOwn(response, 'data'))
    throw apiError('INVALID_RESPONSE')
  return response.data
}

export async function generatePublicationDraft(kind: PublicationKind, notice: string, workshop: boolean): Promise<unknown> {
  const source = notice.trim()
  if (!source || source.length > 6000)
    throw new Error('请粘贴 1–6000 字可公开原文。')
  if (!workshop) {
    const result = record(await callPublication('draftCampusMaterial', { kind, notice: source }))
    return result.draft
  }

  // This offline preview reads explicitly labelled lines. The cloud route uses DeepSeek.
  const lines = source.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const field = (label: string) => lines.find(line => line.startsWith(`${label}：`) || line.startsWith(`${label}:`))?.slice(label.length + 1).trim() || ''
  const title = (field('标题') || lines[0]).slice(0, 100)
  const publisher = (field('发布单位') || field('作者')).slice(0, 100)
  const sourceUrl = field('原通知链接').slice(0, 500)
  const facts = { title, publisher, source: (field('来源') || title).slice(0, 500), sourceUrl }
  if (kind === 'course-resource') {
    return { schema: 'jy-course-resource-draft/v1', type: 'other', ...facts, groupName: field('课程'), description: field('简介'), url: field('资源链接'), searchKeyword: field('备用搜索词'), platform: field('平台'), appliesTo: field('适用对象') }
  }
  return {
    schema: 'jy-affair-draft/v1',
    category: 'competition',
    ...facts,
    summary: field('简介').slice(0, 600),
    applicableTo: field('适用对象').slice(0, 300),
    startAt: field('报名开始'),
    deadline: field('报名截止'),
    process: field('报名步骤') ? [field('报名步骤').slice(0, 300)] : [],
  }
}
