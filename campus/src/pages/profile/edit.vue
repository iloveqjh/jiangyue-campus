<script setup lang="ts">
import type { MediaAbortController } from '../../services/media/cancellation'
import type { CommunityProfile } from '../../types/community'
import { onHide, onLoad, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, getCurrentInstance, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue'
import CampusHeader from '../../components/CampusHeader.vue'
import { weChatMediaFailure } from '../../services/media-files'
import { createMediaAbortController } from '../../services/media/cancellation'
import { useCommunityStore } from '../../stores/community'
import { reducedMotion } from '../../utils/motion'
import { createProfileAvatarUpload, loadProfileAvatarCapability } from './avatar-cloud'
import { prepareProfileAvatar, profileAvatarSource } from './avatar-photo'

const store = useCommunityStore()
const instance = getCurrentInstance()
const form = reactive({ nickname: '', major: '', className: '' })
const saving = ref(false)
const initializing = ref(true)
const profileRead = ref(false)
const profileLoadIssue = ref('')
const setup = ref(false)
const required = ref(false)
const startingSetup = ref(false)
const savedAvatar = ref('')
const avatarDraft = shallowRef<Uint8Array | null>()
const avatarSource = computed(() => avatarDraft.value === undefined ? savedAvatar.value : avatarDraft.value ? profileAvatarSource(avatarDraft.value) : '')
const avatarImageFailed = ref(false)
const avatarPreparing = ref(false)
const avatarPicking = ref(false)
const avatarCapability = shallowRef<Awaited<ReturnType<typeof loadProfileAvatarCapability>>>()
const avatarCapabilityLoading = ref(false)
const avatarNote = ref('')
const nicknameNote = ref('')
const nicknameEdited = ref(false)
const wechat = process.env.UNI_PLATFORM !== 'h5' && typeof wx !== 'undefined'
const nativeAvatar = wechat && typeof wx.canIUse === 'function' && wx.canIUse('button.open-type.chooseAvatar')
const nativeNickname = wechat && typeof wx.canIUse === 'function' && wx.canIUse('input.type.nickname')
const nativeSetupUnavailable = computed(() => required.value && wechat && !(nativeAvatar && nativeNickname))
const visibleName = computed(() => form.nickname.trim() || '校园昵称')
const avatarLabel = computed(() => avatarSource.value ? '更换头像' : nativeAvatar ? '选择微信头像' : '选择头像')
const fieldsDisabled = computed(() => initializing.value || !profileRead.value || !!store.storageIssue)
const avatarBusy = computed(() => saving.value || avatarPreparing.value || avatarPicking.value)
const canChooseAvatar = computed(() => !fieldsDisabled.value && !avatarBusy.value && !nativeSetupUnavailable.value
  && store.accountState === 'active' && !store.ownDataBusy && (store.backendMode === 'local' || !!avatarCapability.value))
const profileScope = store.backendMode === 'local'
  ? '本机演示。资料只保存在这台设备上，不会发给其他同学。'
  : '头像和昵称会显示在校园帖子和评论旁，请只填写愿意公开的信息。'
let visible = true
let viewRevision = 0
let loadRequest = 0
let selection: MediaAbortController | undefined
let savingScope: MediaAbortController | undefined
let upload: ReturnType<typeof createProfileAvatarUpload> | undefined
let submittingAvatar: typeof upload

watch(avatarSource, () => {
  avatarImageFailed.value = false
})
function cancelAvatarWork() {
  selection?.abort()
  savingScope?.abort()
  selection = undefined
  avatarPreparing.value = false
  avatarPicking.value = false
  upload?.dispose(upload !== submittingAvatar)
  upload = undefined
}

watch(() => store.accountRevision, () => {
  viewRevision++
  loadRequest++
  profileRead.value = false
  profileLoadIssue.value = ''
  startingSetup.value = false
  initializing.value = false
  cancelAvatarWork()
  savedAvatar.value = ''
  avatarDraft.value = undefined
  avatarNote.value = nicknameNote.value = ''
  nicknameEdited.value = false
  avatarCapability.value = undefined
  avatarCapabilityLoading.value = false
  Object.assign(form, { nickname: '', major: '', className: '' })
}, { flush: 'sync' })

function currentProfile() {
  const revision = viewRevision
  const accountRevision = store.accountRevision
  const userId = store.currentUser.id
  return () => visible && revision === viewRevision && accountRevision === store.accountRevision
    && userId === store.currentUser.id && store.accountState === 'active'
}

async function checkAvatarCapability() {
  if (store.backendMode !== 'cloud' || !wechat || avatarCapability.value || avatarCapabilityLoading.value)
    return
  const isCurrent = currentProfile()
  avatarCapabilityLoading.value = true
  try {
    const value = await loadProfileAvatarCapability()
    if (isCurrent())
      avatarCapability.value = value
  }
  catch { /* Keep other profile fields available when the photo capability cannot be read. */ }
  finally {
    if (isCurrent())
      avatarCapabilityLoading.value = false
  }
}

async function loadProfile() {
  const request = ++loadRequest
  const revision = viewRevision
  const accountRevision = store.accountRevision
  initializing.value = true
  profileLoadIssue.value = ''
  try {
    if (required.value)
      await store.refreshCurrentUser()
    else
      await store.initialize()
    if (!visible || request !== loadRequest || revision !== viewRevision || accountRevision !== store.accountRevision)
      return
    if (required.value && store.currentUser.profileSetupComplete === true && !store.currentUser.profileSetupRequired) {
      uni.navigateBack()
      return
    }
    startingSetup.value = required.value && store.currentUser.profileSetupComplete !== true
    form.nickname = startingSetup.value || store.currentUser.usesDefaultNickname ? '' : store.currentUser.nickname
    nicknameEdited.value = false
    form.major = store.currentUser.major ?? ''
    form.className = store.currentUser.className ?? ''
    savedAvatar.value = startingSetup.value ? '' : (store.currentUser.avatar ?? '')
    profileRead.value = true
    void checkAvatarCapability()
  }
  catch {
    if (required.value && request === loadRequest)
      profileLoadIssue.value = '暂时无法核对头像和昵称，请重试。'
  }
  finally {
    if (request === loadRequest)
      initializing.value = false
  }
}

onLoad((options) => {
  setup.value = options?.setup === '1'
  required.value = options?.required === '1'
  void loadProfile()
})
onShow(() => {
  visible = true
  if (!profileRead.value && !initializing.value)
    void loadProfile()
  else if (profileRead.value)
    void checkAvatarCapability()
})
function leave() {
  visible = false
  viewRevision++
  loadRequest++
  initializing.value = false
  avatarCapabilityLoading.value = false
  cancelAvatarWork()
}
onHide(leave)
onUnload(leave)
onScopeDispose(leave)

function findAvatarCanvas() {
  return new Promise<WechatMiniprogram.Canvas | undefined>((resolve) => {
    const component = instance?.proxy
    if (!component) {
      resolve(undefined)
      return
    }
    const timer = setTimeout(resolve, 1500, undefined)
    uni.createSelectorQuery().in(component).select('#profile-avatar-canvas').fields({ node: true }, (result) => {
      clearTimeout(timer)
      resolve((result as { node?: WechatMiniprogram.Canvas } | null)?.node)
    }).exec()
  })
}

async function changeAvatar(path: string) {
  if (!path || !visible || !canChooseAvatar.value)
    return
  const isCurrent = currentProfile()
  const operation = createMediaAbortController()
  selection = operation
  avatarPreparing.value = true
  avatarNote.value = ''
  try {
    const bytes = await prepareProfileAvatar(path, findAvatarCanvas, operation.signal)
    if (isCurrent() && !operation.signal.aborted) {
      upload?.dispose(true)
      upload = undefined
      avatarDraft.value = bytes
    }
  }
  catch {
    if (isCurrent() && !operation.signal.aborted)
      avatarNote.value = '这张照片暂时无法处理，请重新选一张。'
  }
  finally {
    if (selection === operation) {
      selection = undefined
      avatarPreparing.value = false
    }
  }
}

function acceptWeChatAvatar(event: unknown) {
  const path = (event as { detail?: { avatarUrl?: unknown } } | null)?.detail?.avatarUrl
  if (typeof path === 'string')
    void changeAvatar(path)
}

async function pickAvatar() {
  if (!visible || !canChooseAvatar.value)
    return
  const isCurrent = currentProfile()
  avatarPicking.value = true
  let path: string | undefined
  try {
    const result = await uni.chooseImage({ count: 1, sizeType: ['compressed'] })
    path = typeof result.tempFilePaths === 'string' ? result.tempFilePaths : result.tempFilePaths[0]
  }
  catch (error) {
    if (isCurrent() && weChatMediaFailure(error) !== 'cancelled')
      avatarNote.value = '无法打开相册或相机，检查权限后重试。'
  }
  finally {
    if (isCurrent())
      avatarPicking.value = false
  }
  if (path && isCurrent())
    await changeAvatar(path)
}

function resetAvatar(remove = false) {
  if (avatarBusy.value)
    return
  upload?.dispose(true)
  upload = undefined
  avatarDraft.value = remove ? null : undefined
  avatarNote.value = ''
}

async function save(event?: { detail?: { value?: { nickname?: string } } }) {
  if (!visible || avatarBusy.value || fieldsDisabled.value || nativeSetupUnavailable.value)
    return
  // WeChat can clear a nickname during its blur-time safety check. On H5 an
  // unedited field can briefly submit an empty value while it mounts.
  const nativeValue = event?.detail?.value?.nickname
  if (required.value && nativeNickname && typeof nativeValue !== 'string') {
    nicknameNote.value = '微信暂未确认昵称，请重新选择或填写。'
    return
  }
  const hadInput = nicknameEdited.value || !!form.nickname.trim()
  if (typeof nativeValue === 'string' && (nativeNickname || nicknameEdited.value || nativeValue))
    form.nickname = nativeValue
  const submittedName = form.nickname
  const selectedAvatar = avatarDraft.value
  const keepDefault = !required.value && !hadInput && store.currentUser.usesDefaultNickname && selectedAvatar !== undefined
  const nickname = submittedName.trim() || (keepDefault ? store.currentUser.nickname : '')
  if (!nickname || nickname.length > 20) {
    nicknameNote.value = '请填写 1–20 个字符。'
    return
  }
  if (required.value && (!avatarSource.value || avatarImageFailed.value)) {
    avatarNote.value = nativeAvatar ? '请先选择微信头像。' : '请先选择头像。'
    return
  }
  nicknameNote.value = avatarNote.value = ''
  saving.value = true
  const submitted: CommunityProfile = { ...form, nickname }
  if (startingSetup.value)
    submitted.completeProfileSetup = true
  const isCurrent = currentProfile()
  const operation = createMediaAbortController()
  savingScope = operation
  let reservation: typeof upload
  try {
    if (selectedAvatar !== undefined) {
      if (store.backendMode === 'local') {
        submitted.avatar = selectedAvatar ? profileAvatarSource(selectedAvatar) : null
      }
      else if (!selectedAvatar) {
        submitted.avatarAssetId = null
      }
      else {
        if (!avatarCapability.value)
          throw new Error('头像服务暂不可用，可以撤销更换后先保存其余资料。')
        upload ??= createProfileAvatarUpload(selectedAvatar, avatarCapability.value)
        reservation = upload
        submitted.avatarAssetId = await reservation.approved(operation.signal)
        if (!isCurrent())
          return
        submittingAvatar = reservation
      }
    }
    await store.updateCurrentUser(submitted)
    reservation?.dispose(false)
    if (upload === reservation)
      upload = undefined
    if (!isCurrent())
      return
    if (required.value && (store.currentUser.profileSetupRequired || !store.currentUser.profileSetupComplete)) {
      avatarNote.value = '社区资料尚未确认，请稍后重试。'
      return
    }
    startingSetup.value = false
    savedAvatar.value = store.currentUser.avatar ?? ''
    avatarDraft.value = undefined
    if (form.nickname === submittedName && form.major === submitted.major && form.className === submitted.className) {
      uni.showToast({ title: '资料已保存', icon: 'success' })
      uni.navigateBack()
    }
    else {
      uni.showToast({ title: '本次资料已保存，等待期间的新输入仍保留，可继续保存。', icon: 'none' })
    }
  }
  catch (error) {
    if (isCurrent()) {
      const message = error instanceof Error ? error.message : '保存失败，请重试。'
      if (selectedAvatar === undefined)
        uni.showToast({ title: message, icon: 'none' })
      else
        avatarNote.value = message
    }
  }
  finally {
    if (submittingAvatar === reservation)
      submittingAvatar = undefined
    if (savingScope === operation)
      savingScope = undefined
    saving.value = false
  }
}
</script>

<template>
  <view class="edit-page">
    <CampusHeader v-if="required || setup" title="完善头像和昵称" :description="profileScope" />
    <form class="form-body" @submit="save">
      <text v-if="!required && !setup" class="privacy-note scope-note">{{ profileScope }}</text>
      <view class="identity-preview">
        <view class="avatar" :class="{ 'preview': avatarDraft && !avatarImageFailed, 'motion-on': !reducedMotion }" aria-hidden="true">
          <image v-if="avatarSource && !avatarImageFailed" :src="avatarSource" class="avatar-image" mode="aspectFill" @error="avatarImageFailed = true" />
          <text v-else>{{ Array.from(form.nickname.trim())[0] || '你' }}</text>
        </view>
        <view class="preview-main">
          <text class="preview-name">{{ visibleName }}</text>
          <view class="avatar-actions">
            <!-- #ifdef MP-WEIXIN -->
            <button v-if="nativeAvatar" class="avatar-action" open-type="chooseAvatar" :disabled="!canChooseAvatar" @chooseavatar="acceptWeChatAvatar">
              {{ avatarPreparing ? '正在处理…' : avatarLabel }}
            </button>
            <!-- #endif -->
            <button v-if="!nativeAvatar && !nativeSetupUnavailable" class="avatar-action" :disabled="!canChooseAvatar" @click="pickAvatar">
              {{ avatarPreparing ? '正在处理…' : avatarLabel }}
            </button>
            <button v-if="avatarDraft !== undefined" class="avatar-action quiet" :disabled="avatarBusy" @click="resetAvatar()">
              撤销更改
            </button>
            <button v-else-if="savedAvatar && !required" class="avatar-action quiet" :disabled="avatarBusy" @click="resetAvatar(true)">
              移除头像
            </button>
          </view>
        </view>
      </view>
      <text v-if="nativeSetupUnavailable" class="field-note" role="status">请更新微信后再选择头像和昵称。</text>
      <text v-else-if="avatarNote" class="field-error" role="alert">{{ avatarNote }}</text>
      <text v-else-if="avatarCapabilityLoading" class="field-note" role="status">正在确认头像服务…</text>
      <text v-else-if="store.backendMode === 'cloud' && !avatarCapability && !initializing && !store.storageIssue" class="field-note">{{ required ? '头像服务暂不可用，请稍后重试。' : '头像服务暂未开放，仍可填写昵称。' }}</text>
      <view v-if="store.storageIssue || (!profileRead && !initializing)" class="error-note">
        <text>{{ store.storageIssue || profileLoadIssue || '暂时无法读取社区资料。' }}</text>
        <button class="ny-button-secondary" :disabled="initializing" @click="loadProfile">
          {{ initializing ? '正在重试…' : '重新读取资料' }}
        </button>
      </view>
      <view v-if="profileRead" class="fields">
        <view class="field">
          <view class="label-row">
            <text class="label">昵称</text><text class="counter">{{ form.nickname.length }}/20</text>
          </view>
          <input v-model="form.nickname" name="nickname" :type="nativeNickname ? 'nickname' : 'text'" class="ny-field" :disabled="fieldsDisabled || nativeSetupUnavailable" :maxlength="20" :placeholder="nativeNickname ? (startingSetup ? '点此选择微信昵称' : '选择微信昵称或自行填写') : '填写校园昵称'" aria-label="昵称，1到20个字符" @input="nicknameEdited = true; nicknameNote = ''">
          <text v-if="nicknameNote" class="field-error" role="alert">{{ nicknameNote }}</text>
        </view>
        <view v-if="!required" class="field">
          <text class="label">专业 <text class="optional">选填</text></text><input v-model="form.major" class="ny-field" :disabled="fieldsDisabled" :maxlength="40" placeholder="你正在学习的专业" aria-label="专业，选填">
        </view>
        <view v-if="!required" class="field">
          <text class="label">班级 <text class="optional">选填</text></text><input v-model="form.className" class="ny-field" :disabled="fieldsDisabled" :maxlength="40" placeholder="填写班级" aria-label="班级，选填">
        </view>
      </view>
      <text class="privacy-note">社区资料不代表学校认证，也不会更改你的课表。</text>
      <button class="ny-button" :disabled="avatarBusy || fieldsDisabled || nativeSetupUnavailable" form-type="submit">
        {{ initializing ? '正在读取资料…' : saving ? '正在保存…' : '保存资料' }}
      </button>
    </form>
    <!-- #ifdef MP-WEIXIN -->
    <canvas id="profile-avatar-canvas" type="2d" class="avatar-canvas" aria-hidden="true" />
    <!-- #endif -->
  </view>
</template>

<style scoped>
.edit-page { min-height: 100vh; background: var(--ny-paper); color: var(--ny-ink); }
.form-body { display: block; padding: 16px var(--ny-page-gutter) calc(48rpx + env(safe-area-inset-bottom)); }
.identity-preview { display: flex; align-items: center; gap: 14px; padding: 16px; border-radius: var(--ny-radius-lg); background: var(--ny-surface); }
.preview-main { flex: 1; min-width: 0; }
.avatar { display: flex; flex: none; align-items: center; justify-content: center; width: 68px; height: 68px; overflow: hidden; border-radius: 50%; background: var(--ny-surface-tint); color: var(--ny-purple); font-size: 40rpx; font-weight: 650; }
.avatar { outline: 2px solid transparent; outline-offset: 2px; }
.avatar.preview { outline-color: var(--ny-purple); }
.avatar.motion-on { transition: outline-color var(--ny-motion-fast, 100ms); }
@media (prefers-reduced-motion: reduce) {
  .avatar.motion-on { transition: none; }
}
.avatar-image { display: block; width: 100%; height: 100%; }
.preview-name { display: block; font-size: 17px; font-weight: 650; overflow-wrap: anywhere; }
.avatar-actions { display: flex; flex-wrap: wrap; gap: 10rpx 14rpx; margin-top: 12rpx; }
.avatar-action { min-height: 44px; margin: 0; padding: 0 18rpx; border-radius: 14rpx; background: var(--ny-surface-tint); color: var(--ny-purple); font-size: 14px; font-weight: 600; line-height: 44px; }
.avatar-action::after { border: 0; }
.avatar-action.quiet { padding: 0 6rpx; background: transparent; color: var(--ny-ink-secondary); }
.avatar-action:focus-visible { outline: 2px solid var(--ny-purple); outline-offset: 2px; }
.avatar-canvas { position: fixed; top: -1000px; left: -1000px; width: 160px; height: 160px; pointer-events: none; }
.fields { margin-top: 30rpx; }
.field { margin-top: 30rpx; }
.label-row { display: flex; justify-content: space-between; align-items: baseline; }
.label { display: block; margin-bottom: 8px; font-size: 15px; font-weight: 600; }
.optional { margin-left: 12rpx; color: var(--ny-ink-tertiary); font-size: 22rpx; font-weight: 400; }
.counter, .field-note { color: var(--ny-ink-secondary); font-size: 23rpx; }
.field-note { display: block; margin-top: 10rpx; }
.field-error { display: block; margin-top: 12rpx; color: var(--ny-danger); font-size: 24rpx; }
.privacy-note { display: block; margin: 16px 0; color: var(--ny-ink-secondary); font-size: 13px; line-height: 1.6; }
.scope-note { margin-top: 0; }
.error-note { margin-top: 24rpx; color: var(--ny-danger); font-size: 25rpx; }
.error-note button { margin-top: 20rpx; }
</style>
