import type { MaterialProposalKind } from '../../repositories/materials/proposal-entry'
import type { PlaceProposalDetails } from './place-proposal.mjs'
import { isNoticeSourceLine, preferredNoticeSource, publicNotice, stripNoticeLinks } from '../../../cloudfunctions/communityApi/lib/campus-notice-input.mjs'
import { publicNoticeExcerpt, summarizeCampusNotice } from '../../../cloudfunctions/communityApi/lib/campus-notice.mjs'
import { extractPlaceProposalDraft, isPlaceKind } from './place-proposal.mjs'

export const maxProposalNoticeLength = 6000

export interface ProposalDraftInput {
  kind: MaterialProposalKind
  notice: string
}

export interface ProposalDraftResult {
  draft: { kind: MaterialProposalKind, title: string, sourceUrl: string, note: string, placeDetails?: PlaceProposalDetails }
  sourceOptions?: string[]
}

export function pastedProposalSource(value: string) {
  const { links } = publicNotice(value)
  return links.length === 1 ? links[0] : ''
}

export function proposalSubmissionSource(value: string, note: string, allowLocationClue: boolean, details?: PlaceProposalDetails) {
  const source = pastedProposalSource(value)
  if (source)
    return source
  if (value.trim())
    throw new Error('请只粘贴一个能公开打开的 HTTPS 来源链接。')
  if (!allowLocationClue)
    throw new Error('请补上公开来源链接。')
  if (!details?.location?.trim() && !details?.description?.trim() && !note.trim())
    throw new Error('请填写地点、介绍或给审核者的线索。')
  return ''
}

export function cleanProposalNotice({ kind, notice }: ProposalDraftInput): ProposalDraftInput {
  const text = notice.trim()
  if (!text || text.length > maxProposalNoticeLength)
    throw new Error('请输入 1–6000 字公开原文。')
  return { kind, notice: publicNotice(text.replace(/\\(?=\r?\n|$)/gu, '')).notice }
}

// The device-only workshop demonstrates the form without connecting to a model.
export function workshopProposalDraft({ kind, notice }: ProposalDraftInput): ProposalDraftResult {
  if (isPlaceKind(kind))
    return localProposalDraft({ kind, notice })
  const input = publicNotice(notice)
  const sourceOptions = input.links.slice(0, 8)
  const lines = input.notice.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
  const source = preferredNoticeSource(sourceOptions, input.labelledSources)
  const facts = lines.filter(line => !isNoticeSourceLine(line) && !/^(?:https?:\/\/|联系人\s*[：:]|联系方式\s*[：:]|电话\s*[：:]|手机\s*[：:]|邮箱\s*[：:]|学号\s*[：:]|身份证\s*[：:])/iu.test(line))
  const first = stripNoticeLinks(facts[0] || '').replace(/^标题\s*[：:]\s*/u, '').trim()
  const title = first.split(/[。！？；!?;]/u)[0].trim().slice(0, 100)
  if (!title)
    throw new Error('暂时找不到标题，可以在下方手工填写。')
  const rest = facts.slice(1).join('\n') || first.slice(title.length).replace(/^[。！？；!?;\s]+/u, '')
  const note = stripNoticeLinks(rest).trim().slice(0, 500)
  return { draft: { kind, title, sourceUrl: source, note }, sourceOptions }
}

export function localProposalDraft({ kind, notice }: ProposalDraftInput): ProposalDraftResult {
  if (isPlaceKind(kind)) {
    const { title, sourceUrl, sourceOptions, placeDetails } = extractPlaceProposalDraft(kind, notice)
    if (!title && !placeDetails)
      throw new Error('没找到可用的地点资料，可直接手工填写。')
    return { draft: { kind, title, sourceUrl, note: '', ...(placeDetails && { placeDetails }) }, sourceOptions }
  }
  const summary = summarizeCampusNotice(notice)
  if (summary.title === '发现多项活动或通知')
    throw new Error('请一次粘贴一项活动或资料的原文。')
  if (summary.title === '原文未标明标题')
    throw new Error('暂时找不到标题，可以在原文开头补上标题再试。')

  const sourceOptions = summary.sources.map(({ url }) => url)
  const labelled = summary.sources.filter(source => source.kind === 'official-label').map(({ url }) => url)
  const sourceUrl = preferredNoticeSource(sourceOptions, labelled)
  const facts = summary.facts.filter(fact => fact.attribution === 'notice')
  const priority = ['deadline', 'schedule', 'audience', 'eligibility', 'registration']
    .map(category => facts.find(fact => fact.category === category))
    .filter(fact => fact !== undefined)
  const lines: string[] = []
  let length = 0
  for (const fact of new Set([...priority, ...facts])) {
    if (length + fact.text.length + 1 > 500)
      continue
    lines.push(fact.text)
    length += fact.text.length + 1
  }
  const note = lines.join('\n') || (kind !== 'affair' ? publicNoticeExcerpt(notice, summary.title, 500) : '')
  return { draft: { kind, title: summary.title, sourceUrl, note }, sourceOptions }
}

export function readProposalDraftResponse(value: unknown, input: ProposalDraftInput): ProposalDraftResult {
  const result = value as Partial<ProposalDraftResult> | null
  const draft = result?.draft
  if (!draft || draft.kind !== input.kind || typeof draft.title !== 'string' || !draft.title.trim() || draft.title.length > 100
    || typeof draft.note !== 'string' || draft.note.length > 500 || typeof draft.sourceUrl !== 'string') {
    throw new Error('暂时没有得到可用的整理结果，可以重试或手工填写。')
  }
  const parsed = publicNotice(input.notice)
  const links = new Set(parsed.links)
  const validLink = (link: unknown): link is string => typeof link === 'string' && links.has(link)
  const sourceOptions = Array.isArray(result.sourceOptions) ? [...new Set(result.sourceOptions.filter(validLink))].slice(0, 8) : []
  const sourceUrl = validLink(draft.sourceUrl) ? draft.sourceUrl : !draft.sourceUrl ? preferredNoticeSource(sourceOptions, parsed.labelledSources) : ''
  return { draft: { kind: input.kind, title: draft.title.trim(), sourceUrl, note: draft.note.trim() }, sourceOptions }
}
