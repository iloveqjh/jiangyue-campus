import { cloudTransport, communityBackend } from './community/runtime'

export interface ShopStore {
  id: string
  name: string
  scope: 'campus' | 'nearby'
  campus: string
  category: string
  district?: string
  location?: string
  hours?: string
  verifiedAt?: string
  materialRefs?: ShopMaterialRef[]
  primaryMaterial?: ShopMaterialRef
  state?: ShopStoreState
  revision?: number
}
export interface ShopMaterialRef { kind: 'service' | 'nearby', materialId: string }
export type ShopStoreState = 'draft' | 'published' | 'paused' | 'withdrawn'
export interface ShopReview {
  id: string
  storeId: string
  storeName?: string
  score: number
  content: string
  authorName: string
  publishedAt?: number
  revision: number
  publicRevision?: number
  status: 'pending' | 'public' | 'rejected' | 'withdrawn' | 'hidden'
  mine?: boolean
  shared?: boolean
  photos?: string[]
  visible?: boolean
  moderationReason?: string
  photoCount?: number
}
export interface ShopReply {
  id: string
  reviewId?: string
  parentId?: string
  authorName: string
  content: string
  createdAt: number
}
export interface ShopWallShare {
  id: string
  storeId: string
  storeName: string
  reviewId: string
  score: number
  content: string
  authorName: string
  sharedAt: number
}
export interface ShopNotification {
  id: string
  storeId: string
  reviewId: string
  replyId?: string
  actorName?: string
  createdAt: number
  readAt?: number | null
  targetUnavailable?: boolean
  type?: string
  text?: string
}
export interface ShopReport {
  id: string
  reviewId: string
  storeId: string
  storeName: string
  reason: string
  status: 'open' | 'resolved'
  type: 'report' | 'appeal'
  revision: number
  replyId?: string
  decision?: string
  targetPreview?: string
  currentRevision?: number
  createdAt: number
}
export interface ShopDetail {
  store: ShopStore
  reviews: ShopReview[]
  reviewPage?: Pick<ShopPage<ShopReview>, 'hasMore' | 'cursor'>
  focusedReview?: ShopReview
  rating: { count: number, average?: number }
  canWrite: boolean
  canModerate: boolean
  imagesEnabled: boolean
  myReview?: ShopReview
}
type ShopPreviewActor = 'guest' | 'a' | 'b' | 'c' | 'admin'
interface ShopMutation { requestId: string }
interface ShopPage<T> { items: T[], cursor?: string, hasMore: boolean }

export class ShopRepositoryError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message)
  }
}
const env = import.meta.env ?? {}
const miniOrigin = env.VITE_SHOPS_MINI_PREVIEW_URL || ''
// eslint-disable-next-line node/prefer-global/process
const previewPlatform = process.env.UNI_PLATFORM
const previewMini = previewPlatform === 'mp-weixin' && /^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(miniOrigin)
export const shopPreviewOrigin = previewMini ? miniOrigin : ''
export const shopPreviewEnabled = env.VITE_SHOPS_PREVIEW === '1' && communityBackend === 'local' && (previewPlatform === 'h5' || previewMini)
export const shopPreviewActorEvent = 'shop-preview-actor-changed'
export const shopPreviewActors = [
  { id: 'guest', label: '访客' },
  { id: 'a', label: '合成甲' },
  { id: 'b', label: '合成乙' },
  { id: 'c', label: '合成丙' },
  { id: 'admin', label: '合成负责人' },
] as const
export const shopPreviewPhotos = [
  { id: 'shop_demo_blue', label: '合成图 A' },
  { id: 'shop_demo_amber', label: '合成图 B' },
  { id: 'shop_demo_rose', label: '合成图 C' },
] as const
const previewActorKey = 'nanyue:shops:preview-actor:v1'
export function shopFeatureAvailable() {
  return shopPreviewEnabled || (communityBackend === 'cloud' && env.VITE_SHOPS_ENABLED === '1')
}
export function getShopPreviewActor(): ShopPreviewActor {
  if (!shopPreviewEnabled)
    return 'guest'
  const saved = uni.getStorageSync(previewActorKey)
  return shopPreviewActors.find(actor => actor.id === saved)?.id ?? 'a'
}
export function setShopPreviewActor(actor: ShopPreviewActor) {
  if (shopPreviewEnabled && shopPreviewActors.some(item => item.id === actor)) {
    uni.setStorageSync(previewActorKey, actor)
    uni.$emit(shopPreviewActorEvent, actor)
  }
}
export function shopPhotoUrl(storeId: string, reviewId: string, token: string) {
  if (shopPreviewEnabled && (shopPreviewPhotos.some(photo => photo.id === token) || /^shop_local_[a-f\d]{64}$/.test(token)))
    return `${shopPreviewOrigin}/__shops/photo/${encodeURIComponent(token)}?storeId=${encodeURIComponent(storeId)}&reviewId=${encodeURIComponent(reviewId)}`
  return undefined
}
export function shopDetailUrl(id: string, reviewId?: string, replyId?: string) {
  const review = reviewId ? `&reviewId=${encodeURIComponent(reviewId)}` : ''
  const reply = reviewId && replyId ? `&replyId=${encodeURIComponent(replyId)}` : ''
  return `/pages/shops/detail?id=${encodeURIComponent(id)}${review}${reply}`
}
let requestCounter = 0
export function shopRequestId() {
  return `shop_${Date.now().toString(36)}_${(++requestCounter).toString(36)}_${Math.random().toString(36).slice(2, 12)}`
}
export function shopMutationRequest() {
  let key = ''
  let requestId = ''
  return {
    id(payload: unknown) {
      const serialized = JSON.stringify(payload)
      if (key !== serialized || !requestId) {
        requestId = shopRequestId()
        key = serialized
      }
      return requestId
    },
    clear() {
      key = ''
      requestId = ''
    },
  }
}
function previewRequest(input: Record<string, unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => uni.request({
    url: `${shopPreviewOrigin}/__shops/api`,
    method: 'POST',
    header: { 'Content-Type': 'application/json', ...(previewMini && { 'X-JY-Shops-Preview': 'mini-devtools' }) },
    data: { action: 'shops', input, actor: getShopPreviewActor() },
    success: response => resolve(response.data),
    fail: () => reject(new ShopRepositoryError('NETWORK_ERROR', '本地点评服务未连接，请启动体验服务后重试。')),
  }))
}
async function request<T>(op: string, input: object = {}): Promise<T> {
  if (!shopFeatureAvailable())
    throw new ShopRepositoryError('FEATURE_DISABLED', '门店点评暂未开放。')
  const payload = { ...input, op }
  const response = (shopPreviewEnabled ? await previewRequest(payload) : await cloudTransport('shops', payload)) as {
    ok?: boolean
    data?: T
    error?: { code?: string, message?: string }
  } | null
  if (response?.ok === true && response.data !== undefined)
    return response.data
  throw new ShopRepositoryError(response?.error?.code || 'INVALID_RESPONSE', response?.error?.message || '点评服务暂不可用，请刷新后重试。')
}

export const shopRepository = {
  listStores: (input: { scope: 'campus' | 'nearby' | 'all', cursor?: string }) => request<ShopPage<ShopStore>>('listStores', input),
  listStoreReferences: (storeIds: string[]) => request<{ items: Pick<ShopStore, 'id' | 'name'>[] }>('listStoreReferences', { storeIds }),
  findStore: (input: { kind: 'service' | 'nearby', materialId: string }) => request<{ storeId?: string }>('findStore', input),
  getStore: (input: { storeId: string, cursor?: string, limit?: number, reviewId?: string }) => request<ShopDetail>('getStore', input),
  listMine: (cursor?: string) => request<ShopPage<ShopReview>>('listMine', cursor ? { cursor } : {}),
  submit: (input: ShopMutation & { storeId: string, score: number, content: string, expectedRevision: number, photos?: string[] }) => request<unknown>('submit', input),
  withdraw: (input: ShopMutation & { reviewId: string, expectedRevision: number }) => request<unknown>('withdraw', input),
  share: (input: ShopMutation & { reviewId: string, expectedRevision?: number }) => request<unknown>('share', input),
  unshare: (input: ShopMutation & { reviewId: string, expectedRevision?: number }) => request<unknown>('unshare', input),
  listWallShares: (input: { cursor?: string, limit?: number } = {}) => request<ShopPage<ShopWallShare>>('listWallShares', input),
  listReplies: (input: { reviewId: string, expectedPublicRevision?: number, replyId?: string, cursor?: string }) => request<ShopPage<ShopReply> & { focusedReply?: ShopReply | null }>('listReplies', input),
  reply: (input: ShopMutation & { reviewId: string, expectedPublicRevision: number, content: string, parentId?: string }) => request<unknown>('reply', input),
  listNotifications: (input: { cursor?: string, limit?: number } = {}) => request<ShopPage<ShopNotification> & { unreadCount: number }>('listNotifications', input),
  markNotificationRead: (input: { id: string }) => request<unknown>('markNotificationRead', input),
  markAllNotificationsRead: () => request<unknown>('markAllNotificationsRead'),
  report: (input: ShopMutation & { reviewId: string, expectedPublicRevision: number, reason: string, replyId?: string }) => request<unknown>('report', input),
  appeal: (input: ShopMutation & { reviewId: string, reason: string }) => request<unknown>('appeal', input),
  listReports: (cursor?: string) => request<ShopPage<ShopReport>>('listReports', cursor ? { cursor } : {}),
  listMyReports: (cursor?: string) => request<ShopPage<ShopReport>>('listMyReports', cursor ? { cursor } : {}),
  listManagedStores: (input: { cursor?: string } = {}) => request<ShopPage<ShopStore>>('listManagedStores', input),
  saveStore: (input: ShopMutation & { storeId?: string, expectedRevision: number, state: ShopStoreState, verifiedShop: boolean, scope: ShopStore['scope'], campus: string, category: string, district?: string, hours?: string, materialRefs: ShopMaterialRef[] }) => request<{ id: string, revision: number }>('saveStore', input),
  setStoreReviewAvailability: (input: ShopMutation & { storeId: string, expectedRevision: number, state: ShopStoreState }) => request<{ id: string, revision: number }>('setStoreReviewAvailability', input),
  listPending: (cursor?: string) => request<ShopPage<ShopReview>>('listPending', cursor ? { cursor } : {}),
  resolveReport: (input: ShopMutation & { reportId: string, decision: 'dismiss' | 'hide' | 'restore' }) => request<unknown>('resolveReport', input),
  reviewDecision: (input: ShopMutation & { reviewId: string, revision: number, decision: 'approve' | 'reject', photoId?: string }) => request<unknown>('reviewDecision', input),
}
