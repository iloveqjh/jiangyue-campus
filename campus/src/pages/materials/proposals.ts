import type { MaterialProposalKind } from '../../repositories/materials/proposal-entry'
import type { PlaceProposalDetails } from './place-proposal.mjs'
import type { ProposalDraftInput } from './proposal-draft'
import { isPlacePhotoCount, isPlacePhotoThumbnail, materialPlacePhotoLimit } from '../../repositories/materials/place-photo-format.mjs'
import { materialPlacePhotosEnabled, readMaterialPlacePhotos } from '../../repositories/materials/place-photos'
import { isMaterialProposalKind, isPlaceProposal, materialProposalsEnabled, materialProposalTrial, materialProposalWorkshop } from '../../repositories/materials/proposal-entry'
import { notifyProposalReviewChanged, proposalWorkshopStorageKey } from '../../repositories/materials/proposal-review-state'
import { getWorkshopActor } from '../../repositories/materials/workshop'
import { isPlaceKind, readPlaceProposalDetails } from './place-proposal.mjs'
import { cleanProposalNotice, localProposalDraft, proposalSubmissionSource, readProposalDraftResponse, workshopProposalDraft } from './proposal-draft'
import { callPublication, record } from './publication-intake'

export { materialPlacePhotosEnabled, materialProposalsEnabled, materialProposalWorkshop }
export type { PlaceProposalDetails } from './place-proposal.mjs'
export { maxProposalNoticeLength } from './proposal-draft'
export const materialProposalCloudDraftEnabled = materialProposalsEnabled && !materialProposalWorkshop
  && import.meta.env?.VITE_MATERIAL_PROPOSAL_AI_ENABLED === '1'
export const materialProposalDraftEnabled = materialProposalWorkshop || materialProposalTrial || materialProposalCloudDraftEnabled

export async function draftMaterialProposal(input: ProposalDraftInput) {
  const place = isPlaceKind(input.kind)
  if (!materialProposalDraftEnabled && !(materialProposalsEnabled && place))
    throw new Error('资料整理暂未开放，可以手工填写。')
  const source = cleanProposalNotice(input)
  if (materialProposalWorkshop) {
    if (getWorkshopActor() === 'maintainer')
      throw new Error('请先选择一位演示同学。')
    return workshopProposalDraft(source)
  }
  if (place || !materialProposalCloudDraftEnabled)
    return localProposalDraft(source)
  return readProposalDraftResponse(await callPublication('draftMaterialProposal', source), source)
}

type ProposalStatus = 'pending' | 'published' | 'returned' | 'withdrawn'
interface Destination {
  materialId?: string
  groupId?: string
  resourceId?: string
}
export interface MaterialProposal extends Destination {
  id: string
  kind: MaterialProposalKind
  title: string
  sourceUrl: string
  note: string
  placeDetails?: PlaceProposalDetails
  placePhotoCount?: number
  status: ProposalStatus
  revision: number
  createdAt: number
  updatedAt: number
  reason?: string
}
interface ProposalPage {
  items: MaterialProposal[]
  hasMore: boolean
  cursor?: string
}
interface SubmitInput {
  kind: MaterialProposalKind
  title: string
  sourceUrl: string
  note?: string
  placeDetails?: PlaceProposalDetails
  placePhotos?: string[]
  clientRequestId: string
}
interface ActionInput {
  proposalId: string
  expectedRevision: number
  clientRequestId: string
}
interface AffairPublicationInput {
  title: string
  summary: string
  clientRequestId: string
}
interface WorkshopProposal extends MaterialProposal {
  owner: string
  publicationUntil?: number
}
interface WorkshopData {
  rows: WorkshopProposal[]
  receipts: Record<string, { id: string, payload: string }>
}

const storageKey = proposalWorkshopStorageKey
const pageSize = 20

function parseRow(value: unknown): MaterialProposal {
  const row = record(value)
  if (typeof row.id !== 'string' || !row.id || !isMaterialProposalKind(row.kind)
    || typeof row.title !== 'string' || typeof row.sourceUrl !== 'string'
    || !['pending', 'published', 'returned', 'withdrawn'].includes(String(row.status))
    || typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) || row.revision < 1
    || typeof row.createdAt !== 'number' || !Number.isFinite(row.createdAt)
    || typeof row.updatedAt !== 'number' || !Number.isFinite(row.updatedAt)) {
    throw new Error('推荐资料回执格式无效。')
  }
  const string = (input: unknown) => typeof input === 'string' && input ? input : undefined
  const placeDetails = readPlaceProposalDetails(row.kind, row.placeDetails)
  const placePhotoCount = row.placePhotoCount
  if (placePhotoCount !== undefined && (!isPlaceProposal(row.kind) || !isPlacePhotoCount(placePhotoCount)))
    throw new Error('推荐资料照片回执格式无效。')
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    sourceUrl: row.sourceUrl,
    note: string(row.note) || '',
    ...(placeDetails && { placeDetails }),
    ...(placePhotoCount !== undefined && { placePhotoCount }),
    status: row.status as ProposalStatus,
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    reason: string(row.reason),
    materialId: string(row.materialId),
    resourceId: string(row.resourceId),
    groupId: string(row.groupId),
  }
}

function parsePage(value: unknown): ProposalPage {
  const data = record(value)
  if (!Array.isArray(data.items) || typeof data.hasMore !== 'boolean'
    || (data.hasMore && (typeof data.cursor !== 'string' || !data.cursor))) {
    throw new Error('推荐资料列表回执格式无效。')
  }
  return { items: data.items.map(parseRow), hasMore: data.hasMore, cursor: typeof data.cursor === 'string' ? data.cursor : undefined }
}

export function newProposalRequestId() {
  return `proposal_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
}

export function proposalDestination(proposal: MaterialProposal) {
  if (proposal.status !== 'published')
    return ''
  if (proposal.kind === 'affair' && proposal.materialId)
    return `/pages/student-affairs/detail?id=${encodeURIComponent(proposal.materialId)}`
  if ((proposal.kind === 'service' || proposal.kind === 'nearby') && proposal.materialId)
    return `/pages/${proposal.kind === 'service' ? 'services' : 'nearby'}/detail?id=${encodeURIComponent(proposal.materialId)}`
  if (proposal.kind === 'course-resource' && proposal.groupId && proposal.resourceId)
    return `/pages/course-resources/index?groupId=${encodeURIComponent(proposal.groupId)}&resourceId=${encodeURIComponent(proposal.resourceId)}`
  return ''
}

function readWorkshop(): WorkshopData {
  const raw: unknown = uni.getStorageSync(storageKey)
  if (!raw)
    return { rows: [], receipts: {} }
  const data = record(raw)
  if (!Array.isArray(data.rows))
    throw new Error('本机推荐记录暂时无法读取。')
  const rows = data.rows.map((item) => {
    const row = record(item)
    if (typeof row.owner !== 'string')
      throw new Error('本机推荐记录暂时无法读取。')
    return { ...parseRow(row), owner: row.owner, publicationUntil: typeof row.publicationUntil === 'number' ? row.publicationUntil : undefined }
  })
  return { rows, receipts: record(data.receipts) as WorkshopData['receipts'] }
}

export function readWorkshopPlacePhotoOwner(id: string) {
  if (!materialProposalWorkshop)
    return
  const row = readWorkshop().rows.find(row => row.id === id && row.status === 'pending' && isPlaceProposal(row.kind))
  if (row?.owner === 'student-a' || row?.owner === 'student-b')
    return row.owner
}

function findProposal(data: WorkshopData, id: string) {
  const index = data.rows.findIndex(row => row.id === id)
  if (index < 0)
    throw new Error('这条推荐暂不可见。')
  return { index, row: data.rows[index] }
}

function requirePending(row: WorkshopProposal, revision: number) {
  if (row.status !== 'pending' || row.revision !== revision)
    throw new Error('推荐状态已变化，请刷新后重试。')
}

function requireNotPublishing(row: WorkshopProposal) {
  if (row.publicationUntil && row.publicationUntil > Date.now())
    throw new Error('资料正在核对发布，请稍后刷新。')
}

function requireMaintainer() {
  if (getWorkshopActor() !== 'maintainer')
    throw new Error('需要资料维护权限。')
}

function writeWorkshop(action: string, requestId: string, input: unknown, edit: (data: WorkshopData) => WorkshopProposal) {
  const data = readWorkshop()
  const key = `${getWorkshopActor()}:${action}:${requestId}`
  const payload = JSON.stringify(input)
  const existing = data.receipts[key]
  if (existing) {
    if (existing.payload !== payload)
      throw new Error('本次输入已变化，请重新提交。')
    return parseRow(findProposal(data, existing.id).row)
  }
  const row = edit(data)
  data.receipts[key] = { id: row.id, payload }
  uni.setStorageSync(storageKey, data)
  notifyProposalReviewChanged()
  return parseRow(row)
}

const workshopRepository = {
  async list(scope: 'mine' | 'pending', cursor?: string): Promise<ProposalPage> {
    if (scope === 'pending')
      requireMaintainer()
    const rows = readWorkshop().rows.filter(row => scope === 'mine' ? row.owner === getWorkshopActor() : row.status === 'pending')
    rows.sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
    const start = cursor ? rows.findIndex(row => row.id === cursor) + 1 : 0
    if (cursor && !start)
      throw new Error('推荐列表已变化，请重新读取。')
    const items = rows.slice(start, start + pageSize).map(parseRow)
    const hasMore = start + items.length < rows.length
    return { items, hasMore, cursor: hasMore ? items.at(-1)?.id : undefined }
  },
  async submit(input: SubmitInput) {
    const title = input.title.trim()
    const note = input.note?.trim() || ''
    const placeDetails = input.placeDetails
    if (!isMaterialProposalKind(input.kind) || !title || title.length > 100 || note.length > 500)
      throw new Error('请填写推荐类型与标题，备注最多 500 字。')
    const url = proposalSubmissionSource(input.sourceUrl, note, isPlaceProposal(input.kind), placeDetails)
    return writeWorkshop('submit', input.clientRequestId, input, (data) => {
      const now = Date.now()
      const row: WorkshopProposal = {
        id: newProposalRequestId(),
        owner: getWorkshopActor(),
        kind: input.kind,
        title,
        sourceUrl: url,
        note,
        ...(placeDetails && { placeDetails }),
        status: 'pending',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      }
      data.rows.push(row)
      return row
    })
  },
  async withdraw(input: ActionInput) {
    return writeWorkshop('withdraw', input.clientRequestId, input, (data) => {
      const { row, index } = findProposal(data, input.proposalId)
      if (row.owner !== getWorkshopActor())
        throw new Error('这条推荐暂不可见。')
      requirePending(row, input.expectedRevision)
      requireNotPublishing(row)
      return data.rows[index] = { ...row, status: 'withdrawn', revision: row.revision + 1, updatedAt: Date.now() }
    })
  },
  async return(input: ActionInput & { reason: string }) {
    requireMaintainer()
    const reason = input.reason.trim()
    if (!reason || reason.length > 300)
      throw new Error('请填写退回原因，最多 300 字。')
    return writeWorkshop('return', input.clientRequestId, input, (data) => {
      const { row, index } = findProposal(data, input.proposalId)
      requirePending(row, input.expectedRevision)
      requireNotPublishing(row)
      return data.rows[index] = { ...row, reason, status: 'returned', revision: row.revision + 1, updatedAt: Date.now() }
    })
  },
}

function verifyOpen() {
  if (!materialProposalsEnabled)
    throw new Error('推荐资料当前暂未开放。')
}

export const materialProposals = {
  async list(scope: 'mine' | 'pending', cursor?: string) {
    verifyOpen()
    return materialProposalWorkshop
      ? workshopRepository.list(scope, cursor)
      : parsePage(await callPublication('listMaterialProposals', { scope, cursor, limit: pageSize }))
  },
  async submit(input: SubmitInput) {
    verifyOpen()
    const { placeDetails, placePhotos, ...rest } = input
    const details = readPlaceProposalDetails(input.kind, placeDetails)
    if (placePhotos?.length && (!materialPlacePhotosEnabled || !isPlaceProposal(input.kind)
      || placePhotos.length > materialPlacePhotoLimit || !placePhotos.every(isPlacePhotoThumbnail))) {
      throw new Error('照片无法提交，请重新选择。')
    }
    const payload = { ...rest, ...(details && { placeDetails: details }), ...(placePhotos?.length && { placePhotos }) }
    return materialProposalWorkshop
      ? workshopRepository.submit(payload)
      : parseRow(await callPublication('submitMaterialProposal', payload))
  },
  readPlacePhotos(proposalId: string) {
    return readMaterialPlacePhotos({ proposalId })
  },
  async withdraw(input: ActionInput) {
    verifyOpen()
    return materialProposalWorkshop
      ? workshopRepository.withdraw(input)
      : parseRow(await callPublication('withdrawMaterialProposal', input))
  },
  async return(input: ActionInput & { reason: string }) {
    verifyOpen()
    return materialProposalWorkshop
      ? workshopRepository.return(input)
      : parseRow(await callPublication('returnMaterialProposal', input))
  },
  async publishAffair(proposal: MaterialProposal, input: AffairPublicationInput) {
    verifyOpen()
    const title = input.title.trim()
    const summary = input.summary.trim()
    if (proposal.kind !== 'affair' || !title || title.length > 100 || summary.length > 600)
      throw new Error('请核对标题和公开简介。简介最多 600 字。')
    const result = record(await callPublication('publishAffairProposal', {
      proposalId: proposal.id,
      expectedProposalRevision: proposal.revision,
      clientRequestId: input.clientRequestId,
      confirmedSource: true,
      title,
      summary,
    }))
    if (result.kind !== 'affair' || result.state !== 'published' || typeof result.id !== 'string' || !result.id)
      throw new Error('发布结果暂未确认，请重试。')
    return result.id
  },
}

// The cloud saves the material and its receipt in one transaction. The local
// demo reserves the review while the existing device-only publisher runs.
export async function withWorkshopPublication<T>(proposal: Pick<MaterialProposal, 'id' | 'revision' | 'kind'>, publish: () => Promise<T> | T, destination: (result: T) => Destination): Promise<T> {
  requireMaintainer()
  const data = readWorkshop()
  const { index, row } = findProposal(data, proposal.id)
  requirePending(row, proposal.revision)
  requireNotPublishing(row)
  if (row.kind !== proposal.kind)
    throw new Error('推荐类型与当前资料不一致。')
  const publicationUntil = Date.now() + 30_000
  data.rows[index] = { ...row, publicationUntil }
  uni.setStorageSync(storageKey, data)
  let result: T
  try {
    result = await publish()
  }
  catch (error) {
    const latest = readWorkshop()
    const prior = findProposal(latest, proposal.id)
    if (prior.row.status === 'pending' && prior.row.publicationUntil === publicationUntil) {
      latest.rows[prior.index] = { ...prior.row, publicationUntil: undefined }
      uni.setStorageSync(storageKey, latest)
    }
    throw error
  }
  const latest = readWorkshop()
  const prior = findProposal(latest, proposal.id)
  requirePending(prior.row, proposal.revision)
  if (prior.row.publicationUntil !== publicationUntil)
    throw new Error('发布回执已变化，请刷新后核对。')
  const linked = { ...prior.row, ...destination(result), status: 'published' as const, revision: prior.row.revision + 1, updatedAt: Date.now(), publicationUntil: undefined }
  if (!proposalDestination(linked))
    throw new Error('发布回执没有可用的资料链接。')
  latest.rows[prior.index] = linked
  uni.setStorageSync(storageKey, latest)
  notifyProposalReviewChanged()
  return result
}
