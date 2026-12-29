import type { BackendMode, CommunityApiErrorCode } from './contract'
import { CommunityApiError } from './contract'
import { MODERATION_MESSAGES } from './moderation'

const env = import.meta.env ?? {}
// Match the literal Vite access used by the repository factories.
export const communityBackend = (import.meta.env?.VITE_COMMUNITY_BACKEND || 'local') as BackendMode

interface CommunityRouting {
  cloudEnvironment: string
  cacheEnvironment: string
  functionName: string
  qaMode: boolean
  configured: boolean
}

export function resolveCommunityRouting(settings: Record<string, string | undefined>): CommunityRouting {
  const cloudEnvironment = (settings.VITE_CLOUDBASE_ENV_ID || '').trim()
  const mode = settings.VITE_COMMUNITY_QA_MODE || ''
  const name = settings.VITE_COMMUNITY_QA_FUNCTION_NAME || ''
  const scope = settings.VITE_COMMUNITY_QA_CACHE_SCOPE || ''
  if ((!mode || mode === '0') && !name && !scope)
    return { cloudEnvironment, cacheEnvironment: cloudEnvironment, functionName: 'communityApi', qaMode: false, configured: true }

  const configured = mode === '1' && /^[\w-]{6,128}$/.test(cloudEnvironment)
    && /^communityQaAb[A-Za-z0-9]{6,40}$/.test(name) && /^[\w-]{16,96}$/.test(scope)
  return {
    cloudEnvironment,
    cacheEnvironment: configured ? `${cloudEnvironment}::qa:${name}:${scope}` : `${cloudEnvironment}::qa-invalid`,
    functionName: configured ? name : '',
    qaMode: true,
    configured,
  }
}

const routing = resolveCommunityRouting(env)
// This value is a repository/cache identity. Only routing.cloudEnvironment may
// initialize wx.cloud; a same-environment QA preview must never reuse user caches.
export const communityEnvId = routing.cacheEnvironment
export const communityQaMode = routing.qaMode
export type CloudTransport = (action: string, input: unknown) => Promise<unknown>

const foregroundReadMs = 12_000
const assistantRequestMs = 20_000
const foregroundReads = new Set([
  'bootstrapCurrentUser',
  'listPosts',
  'listFeedV2',
  'probeFeedV2',
  'getPost',
  'listComments',
  'getComment',
  'getTask',
  'listMyTasks',
  'listMyProductFeedback',
  'getProductFeedback',
  'listMaterials',
  'listMaterialDiscussions',
  'getMaterialDiscussionPhotos',
  'listMaterialProposals',
  'getMaterialProposalReviewBadge',
  'getMaterial',
  'getMaterialPlacePhotos',
  'getCourseResourceCatalog',
  'getCampusAccountSession',
  'getStudentAccountSession',
  'getMyTimetable',
  'getMyAcademicRecords',
])
const foregroundShopReads = new Set(['listStores', 'listStoreReferences', 'findStore', 'getStore', 'listWallShares', 'listReplies', 'listMine', 'listReports', 'listMyReports', 'listPending', 'listManagedStores'])
const assistantRequests = new Set(['askCampusAgent', 'answerCampusQuestion', 'planCampusTask', 'draftCampusMaterial', 'draftMaterialProposal'])

function foregroundDeadline(action: string, input: unknown) {
  if (action === 'shops' && input && typeof input === 'object' && 'op' in input)
    return typeof input.op === 'string' && foregroundShopReads.has(input.op) ? foregroundReadMs : 0
  if (assistantRequests.has(action))
    return assistantRequestMs
  return foregroundReads.has(action) ? foregroundReadMs : 0
}

async function waitForForegroundRead<T>(operation: Promise<T>, waitMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(apiError('NETWORK_ERROR')), waitMs)
    })
    return await Promise.race([operation, deadline])
  }
  finally {
    clearTimeout(timer)
  }
}

const messages: Record<CommunityApiErrorCode, string> = {
  ...MODERATION_MESSAGES,
  UNAUTHORIZED: '无法确认微信身份，请重新打开小程序。',
  NOT_FOUND: '原内容已不存在或不可见。',
  POST_DELETED: '作者已删除这条分享。',
  POST_HIDDEN: '这条分享已被隐藏，暂不公开。',
  FORBIDDEN: '无权执行此操作。',
  INVALID_INPUT: '内容格式不正确，请检查后重试。',
  CONFLICT: '内容已变更或请求冲突，请刷新后重试。',
  RATE_LIMITED: '操作较频繁，请稍后重试。',
  INTERNAL_ERROR: '服务暂不可用，请稍后重试。',
  CLOUD_NOT_CONFIGURED: '云端社区尚未配置，请联系开发者。',
  NETWORK_ERROR: '网络异常，请稍后重试。',
  INVALID_RESPONSE: '服务返回异常，请稍后重试。',
  PROFILE_SETUP_REQUIRED: '请先完善头像和昵称，再发布。',
  ACCOUNT_REQUIRED: '社区尚未开通。请到「我的 → 数据与隐私」确认并开通。',
  ACCOUNT_DELETING: '社区数据正在删除。请到「我的 → 数据与隐私」继续处理，完成前暂不能使用社区。',
  DELETION_IN_PROGRESS: '内容已移除，相关副本仍在分批清理。请到「我的 → 数据与隐私」继续处理，完成前不会恢复公开。',
}

export function apiError(code: string): CommunityApiError {
  const known = Object.hasOwn(messages, code) ? code as CommunityApiErrorCode : 'INTERNAL_ERROR'
  return new CommunityApiError(known, messages[known])
}

export function createCloudTransport(env: string, platform: string, getCloud: () => typeof wx.cloud | undefined, target = { configured: true, functionName: 'communityApi' }): CloudTransport {
  let initialized = false
  return async (action, input) => {
    const cloud = getCloud()
    if (!env || !target.configured || !/^(?:communityApi|communityQaAb[A-Za-z0-9]{6,40})$/.test(target.functionName)
      || platform !== 'mp-weixin' || !cloud?.init || !cloud.callFunction) {
      console.error('Cloud Community is not configured. Check platform, Env ID and wx.cloud availability.')
      throw apiError('CLOUD_NOT_CONFIGURED')
    }
    try {
      if (!initialized) {
        cloud.init({ env, traceUser: true })
        initialized = true
      }
      const operation = cloud.callFunction({ name: target.functionName, data: { action, input } })
      const waitMs = foregroundDeadline(action, input)
      const response = await (waitMs ? waitForForegroundRead(operation, waitMs) : operation)
      return response.result
    }
    catch {
      throw apiError('NETWORK_ERROR')
    }
  }
}

// uni-app replaces this exact expression at compile time; no Node process import.
// eslint-disable-next-line node/prefer-global/process
export const cloudTransport = createCloudTransport(routing.cloudEnvironment, process.env.UNI_PLATFORM || '', () => typeof wx === 'undefined' ? undefined : wx.cloud, routing)
