import type { CourseResource, CourseResourceGroup } from '../../types/course-resources'
import type { CampusAnswer } from './answers'
import { normalizeSearchText } from '../../utils/campus-query'
import { courseResourceTopics, isCourseResourceQuery, isPublicCourseResource } from '../../utils/course-resources'
import { searchCourseResources } from '../../utils/search'

const quickReview = /考前|期末|冲刺|突击|速成|快速复习/
const structuredStudy = /系统|零基础|从头|没听懂|跟不上|补课|全程/
const structuredResource = /系统(?:课|学习|补课|梳理)|零基础|从头|全程/

function normalize(value: string) {
  return normalizeSearchText(value.normalize('NFKC').replace(/^演示\s*[·・]\s*/, ''))
}

function resourceAnswer(group: CourseResourceGroup, resource: CourseResource | undefined, stableLinks: boolean): CampusAnswer | undefined {
  const [source] = searchCourseResources([group], resource?.title ?? group.canonicalName, stableLinks)
  if (!source)
    return
  if (!resource) {
    const pending = group.resources.some(item => item.status === 'pending') ? '其中有待核实的资源。' : ''
    return { text: `${group.canonicalName}的公开学习资源已收录，可点开目录查看各项的用途和来源。${pending}`, sources: [source] }
  }
  const credit = [...new Set([resource.source, resource.platform].filter(Boolean))].join(' · ')
  const pending = resource.status === 'pending' ? '这条资源仍待核实。' : ''
  return {
    text: [resource.title, resource.description, credit ? `来源 · ${credit}` : '', pending].filter(Boolean).join('\n'),
    sources: [{ ...source, title: resource.title }],
  }
}

export function answerCourseResourceQuestion(question: string, groups: readonly CourseResourceGroup[], stableLinks: boolean) {
  const query = normalize(question)
  if (!isCourseResourceQuery(query) || courseResourceTopics(query).length)
    return
  const publicGroups = groups.map(group => ({
    ...group,
    resources: group.resources.filter(isPublicCourseResource),
  })).filter(group => group.resources.length)

  const titles = publicGroups.flatMap(group => group.resources.flatMap((resource) => {
    const title = normalize(resource.title)
    return title.length >= 4 && query.includes(title) ? [{ group, resource, length: title.length }] : []
  })).sort((a, b) => b.length - a.length)
  if (titles[0] && titles[0].length !== titles[1]?.length)
    return resourceAnswer(titles[0].group, titles[0].resource, stableLinks)

  const courses = publicGroups.flatMap((group) => {
    const names = [group.canonicalName, ...group.aliases].map(normalize).filter(name => name.length >= 2 && query.includes(name))
    return names.length ? [{ group, length: Math.max(...names.map(name => name.length)) }] : []
  }).sort((a, b) => b.length - a.length)
  const matched = courses[0]?.length !== courses[1]?.length ? courses[0]?.group : undefined
  const named = (matched ? [matched] : publicGroups).flatMap(group => group.resources
    .filter(item => [item.publisher, item.source].some(name => name && normalize(name).length >= 2 && query.includes(normalize(name))))
    .map(resource => ({ group, resource })))
  if (named.length === 1)
    return resourceAnswer(named[0]!.group, named[0]!.resource, stableLinks)
  if (!matched)
    return

  const wantsReview = quickReview.test(query)
  const wantsStructure = structuredStudy.test(query)
  if (wantsReview !== wantsStructure) {
    const relevant = matched.resources.filter((item) => {
      const label = [item.title, item.appliesTo].filter(Boolean).join(' ')
      if (wantsReview)
        return quickReview.test(label)
      return !quickReview.test(label) && structuredResource.test(`${label} ${item.description ?? ''}`)
    })
    if (relevant.length === 1)
      return resourceAnswer(matched, relevant[0], stableLinks)
  }
  return resourceAnswer(matched, undefined, stableLinks)
}
