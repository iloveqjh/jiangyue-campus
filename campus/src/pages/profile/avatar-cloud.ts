import type { MediaAbortSignal } from '../../services/media/cancellation'
import { clientRequestId } from '../../repositories/community/contract'
import { cloudTransport } from '../../repositories/community/runtime'
import { createWeChatMediaFiles } from '../../services/media-files'
import { createCloudMediaPorts, withMediaReadTimeout } from '../../services/media/cloud'
import { createMediaUploadQueue, waitForMediaRetry } from '../../services/media/upload'
import { avatarMaxBytes } from './avatar-photo'

const jpeg = 'image/jpeg'
interface AvatarCapability { ok: true, data: { avatarUpload: true } }

export async function loadProfileAvatarCapability(): Promise<AvatarCapability | undefined> {
  const result = await withMediaReadTimeout(() => cloudTransport('getMediaCapabilities', {})) as { ok?: unknown, data?: { avatarUpload?: unknown } } | null
  if (result?.ok === true && result.data?.avatarUpload === true)
    return result as AvatarCapability
}

export function createProfileAvatarUpload(bytes: Uint8Array, capability: AvatarCapability) {
  const files = createWeChatMediaFiles()
  const { upload } = createCloudMediaPorts(
    (action, input) => cloudTransport(action, action === 'reserveMediaUpload' ? { ...input, scope: 'community_avatar' } : input),
    { ...files, async read(_path, offset, length, signal) {
      signal.throwIfAborted()
      return bytes.slice(offset, offset + length)
    } },
    capability,
  )
  const queue = createMediaUploadQueue(upload, { maxImages: 1, maxBytes: avatarMaxBytes, mimes: [jpeg] }, clientRequestId)
  const id = queue.add([{ path: 'profile-avatar', bytes: bytes.length, mime: jpeg }]).added[0]!
  return {
    async approved(signal: MediaAbortSignal) {
      signal.throwIfAborted()
      await queue.run(id)
      for (const delay of [700, 1200, 2200]) {
        if (queue.snapshot()[0]?.state !== 'pending_review')
          break
        await waitForMediaRetry(delay, signal)
        signal.throwIfAborted()
        await queue.run(id)
      }
      signal.throwIfAborted()
      const row = queue.snapshot()[0]
      if (row?.state === 'ready')
        return queue.submission()[0]!
      if (row?.state === 'pending_review')
        throw new Error('头像正在审核，稍后再次保存即可继续。')
      if (row?.error === 'MEDIA_SESSION_EXPIRED')
        throw Object.assign(new Error('头像暂存已过期，请重新选择。'), { code: row.error })
      if (row?.error === 'MEDIA_REVIEW_BLOCKED' || row?.error === 'MEDIA_REVIEW_NEEDED')
        throw new Error('这张头像未通过审核，请换一张。')
      throw new Error('暂时无法完成头像审核，请稍后重试或换一张。')
    },
    dispose(cancel: boolean) {
      if (cancel)
        void queue.remove(id)
      queue.dispose()
    },
  }
}
