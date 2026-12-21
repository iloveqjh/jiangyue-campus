import type { MaterialKind } from '../../types/materials'
import type { ServiceSection } from '../../types/services'
import { isPlacePhotoCount } from '../../repositories/materials/place-photo-format.mjs'

export interface ShopDraft {
  id: string
  kind: MaterialKind
  category: string
  form: Record<string, string | boolean> & { title: string }
  sections: ServiceSection[]
  materialId?: string
  expectedRevision?: number
  localRevision?: number
  publishRequest?: { id: string, input: string }
  proposal?: { id: string, revision: number, note?: string, placePhotoCount?: number }
}

export function shopDraftKey(environment: string, userId: string, kind?: MaterialKind, linked = false): string {
  if (!environment.trim() || !userId.trim())
    throw new Error('暂无法确认维护账号或环境，请重新进入资料维护。')
  // Keep the storage key so existing service and nearby drafts stay available.
  const key = `nanyue:shop-drafts:v1:${encodeURIComponent(environment)}:${encodeURIComponent(userId)}`
  return kind && linked ? `${key}:${kind}:proposal` : kind === 'affair' ? `${key}:affair` : key
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function positiveRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function validForm(value: unknown): boolean {
  if (!record(value) || typeof value.title !== 'string' || !value.title.trim() || value.title.length > 100)
    return false
  return Object.entries(value).every(([key, field]) => {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype')
      return false
    return key === 'locationVerified' || key === 'longTerm' ? typeof field === 'boolean' : typeof field === 'string'
  })
}

function validSection(value: unknown): boolean {
  return record(value) && typeof value.title === 'string' && typeof value.text === 'string'
    && (value.images === undefined || (Array.isArray(value.images) && value.images.every(key => ['gate3', 'yield-sign', 'bus-board'].includes(key))))
}

function validDraft(value: unknown): value is ShopDraft {
  if (!record(value) || typeof value.id !== 'string' || !value.id.trim()
    || (value.kind !== 'service' && value.kind !== 'nearby' && value.kind !== 'affair') || typeof value.category !== 'string'
    || !validForm(value.form) || !Array.isArray(value.sections) || !value.sections.every(validSection)) {
    return false
  }
  const original = value.materialId === undefined && value.expectedRevision === undefined
  const edit = typeof value.materialId === 'string' && !!value.materialId.trim() && positiveRevision(value.expectedRevision)
  const request = value.publishRequest
  const proposal = value.proposal
  return (original || edit) && (value.localRevision === undefined || positiveRevision(value.localRevision))
    && (request === undefined || (record(request) && typeof request.id === 'string' && /^[\w-]{1,128}$/.test(request.id)
      && typeof request.input === 'string' && !!request.input))
    && (proposal === undefined || (original && record(proposal)
      && typeof proposal.id === 'string' && /^[\w-]{1,128}$/.test(proposal.id) && positiveRevision(proposal.revision)
      && (proposal.placePhotoCount === undefined || (value.kind !== 'affair' && isPlacePhotoCount(proposal.placePhotoCount)))
      && (proposal.note === undefined || (typeof proposal.note === 'string' && proposal.note.length <= 500))))
}

export function listShopDrafts(key: string): ShopDraft[] {
  let saved: unknown
  try {
    if (!uni.getStorageInfoSync().keys.includes(key))
      return []
    saved = uni.getStorageSync(key)
  }
  catch {
    throw new Error('无法读取本机资料草稿，请重试。')
  }
  if (!record(saved) || saved.version !== 1 || !Array.isArray(saved.drafts)
    || !saved.drafts.every(draft => validDraft(draft) && positiveRevision(draft.localRevision))
    || new Set(saved.drafts.map(draft => draft.id)).size !== saved.drafts.length) {
    throw new Error('本机资料草稿版本或内容无法读取，原记录已保留。')
  }
  return saved.drafts
}

function writeDrafts(key: string, drafts: ShopDraft[]): ShopDraft[] {
  try {
    uni.setStorageSync(key, { version: 1, drafts })
  }
  catch {
    throw new Error('本机草稿未保存，请检查设备存储后重试。')
  }
  return drafts
}

export function saveShopDraft(key: string, draft: ShopDraft): ShopDraft[] {
  if (!draft.form.title.trim())
    throw new Error('请先填写资料名称。')
  if (!validDraft(draft))
    throw new Error('无法保存当前资料草稿，请检查名称和表单内容。')
  const drafts = listShopDrafts(key)
  const previous = drafts.find(item => item.id === draft.id)
  if (previous?.localRevision !== draft.localRevision)
    throw new Error('这份本机草稿已变更，请重新打开后再保存。')
  if (previous?.proposal && (draft.kind !== previous.kind || draft.proposal?.id !== previous.proposal.id || draft.proposal.revision !== previous.proposal.revision))
    throw new Error('审核表单与原投稿不一致，请重新打开。')
  const next: ShopDraft = {
    ...draft,
    form: { ...draft.form },
    sections: draft.sections.map(section => ({ ...section, ...(section.images && { images: [...section.images] }) })),
    ...(draft.publishRequest && { publishRequest: { ...draft.publishRequest } }),
    ...(draft.proposal && { proposal: { ...draft.proposal } }),
    localRevision: (previous?.localRevision ?? 0) + 1,
  }
  return writeDrafts(key, [next, ...drafts.filter(item => item.id !== draft.id)])
}

export function removeShopDraft(key: string, id: string, expectedLocalRevision?: number): ShopDraft[] {
  const drafts = listShopDrafts(key)
  const previous = drafts.find(item => item.id === id)
  if (!previous)
    return drafts
  if (expectedLocalRevision !== undefined && previous.localRevision !== expectedLocalRevision)
    throw new Error('这份本机草稿已有新修改，已保留最新草稿。')
  return writeDrafts(key, drafts.filter(item => item.id !== id))
}
