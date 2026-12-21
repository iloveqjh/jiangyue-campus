<script setup lang="ts">
import type { StudentAccountTarget, StudentResetReceipt } from '../../services/student-reset-admin'
import { onHide, onShow, onUnload } from '@dcloudio/uni-app'
import { ref } from 'vue'
import CampusState from '../../components/CampusState.vue'
import { PendingRequest } from '../../repositories/community/pending-request'
import { createStudentAccountAdmin, normalizeAdminStudentNumber, resetReasons, revokeReasons, studentAccountAdminEnabled } from '../../services/student-reset-admin'
import { copyText } from '../../utils/clipboard'

const admin = createStudentAccountAdmin()
const access = ref<'loading' | 'denied' | 'ready' | 'error'>('loading')
const studentNumber = ref('')
const target = ref<StudentAccountTarget>()
const receipt = ref<StudentResetReceipt & { rebind: boolean }>()
const busy = ref(false)
const message = ref('')
const error = ref('')
const statuses = { ready: '已启用', not_activated: '待首次启用', unbound: '尚未绑定微信', ineligible: '已失去账号资格' }
const pending = new PendingRequest(() => `student-admin-${Date.now()}-${Math.random().toString(36).slice(2, 14)}`)
const descriptions = {
  reset: { title: '签发重置凭证', content: '学生用原微信和凭证设置新密码。签发后，旧密码和旧会话立即失效。' },
  rebind: { title: '签发微信换绑凭证', content: '请先核验学生身份。学生用新微信首次使用此凭证时会换绑并设置新密码。签发后，旧密码和旧会话立即失效。' },
  revoke: { title: '撤销账号资格', content: '撤销后，学生会退出登录并无法获取本人教务数据。' },
}
let generation = 0
let expiryTimer: ReturnType<typeof setTimeout> | undefined

function clearReceipt() {
  clearTimeout(expiryTimer)
  receipt.value = undefined
}

function clearSelection() {
  target.value = undefined
  clearReceipt()
  message.value = ''
  error.value = ''
}

function leavePage() {
  generation++
  access.value = 'loading'
  busy.value = false
  studentNumber.value = ''
  clearSelection()
  pending.abandon()
}

async function refreshAccess() {
  leavePage()
  const visit = generation
  if (!studentAccountAdminEnabled) {
    access.value = 'denied'
    return
  }
  try {
    const canManage = await admin.canManage()
    if (visit === generation)
      access.value = canManage ? 'ready' : 'denied'
  }
  catch {
    if (visit === generation)
      access.value = 'error'
  }
}

function handleError(cause: unknown) {
  const code = cause instanceof Error && 'code' in cause ? cause.code : ''
  if (code === 'FORBIDDEN' || code === 'UNAUTHORIZED') {
    leavePage()
    access.value = 'denied'
    return
  }
  error.value = code === 'NOT_FOUND'
    ? '名单中没有这个学号，请核对后重试。'
    : code === 'CONFLICT' ? '账号状态已变化，请重新查询后操作。' : '暂时无法确认结果，请重试。'
}

function updateStudentNumber(value: string) {
  if (busy.value || studentNumber.value === value)
    return
  studentNumber.value = value
  clearSelection()
  pending.abandon()
}

async function findStudent() {
  if (busy.value || access.value !== 'ready')
    return
  clearSelection()
  const number = normalizeAdminStudentNumber(studentNumber.value)
  if (!/^[A-Z0-9]{4,32}$/.test(number)) {
    error.value = '请输入 4 至 32 位字母或数字的完整学号。'
    return
  }
  studentNumber.value = number
  busy.value = true
  const visit = generation
  try {
    const result = await admin.find(number)
    if (visit === generation)
      target.value = result
  }
  catch (cause) {
    if (visit === generation)
      handleError(cause)
  }
  finally {
    if (visit === generation)
      busy.value = false
  }
}

async function chooseReason<T extends string>(reasons: readonly (readonly [T, string])[]) {
  try {
    const { tapIndex } = await uni.showActionSheet({ itemList: reasons.map(([, text]) => text) })
    return reasons[tapIndex]?.[0]
  }
  catch {
    return undefined
  }
}

async function confirmOperation(operation: keyof typeof descriptions, account: StudentAccountTarget) {
  try {
    const { title, content } = descriptions[operation]
    const response = await uni.showModal({ title, content: `${account.maskedStudentNumber} · ${content}`, confirmText: '确认' })
    return response.confirm
  }
  catch {
    return false
  }
}

function displayReceipt(result: StudentResetReceipt, rebind: boolean) {
  if (!result.resetCredential) {
    message.value = '这次签发已完成。凭证只显示一次。如未能取得，请重新核验后签发新凭证。'
    return
  }
  const remaining = result.expiresAt - Date.now()
  if (remaining <= 0) {
    message.value = '这份凭证已过期，请重新签发。'
    return
  }
  receipt.value = { ...result, rebind }
  expiryTimer = setTimeout(() => {
    clearReceipt()
    message.value = '这份凭证已过期，请重新签发。'
  }, remaining)
}

async function operate(operation: keyof typeof descriptions) {
  const account = target.value
  if (busy.value || receipt.value || access.value !== 'ready' || !account
    || !(operation === 'reset' ? account.canReset : operation === 'rebind' ? account.canRebind : account.canRevoke)) {
    return
  }
  const visit = generation
  const number = studentNumber.value
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    const request = operation === 'revoke'
      ? { operation, reason: await chooseReason(revokeReasons) }
      : { operation, reason: await chooseReason(resetReasons) }
    if (!request.reason || visit !== generation || !await confirmOperation(operation, account) || visit !== generation)
      return

    const key = JSON.stringify([operation, number, request.reason])
    const requestId = pending.requestId(key)
    const result = request.operation === 'revoke'
      ? await admin.revoke(number, request.reason, requestId)
      : await admin.issue(number, request.reason, requestId, request.operation === 'rebind')
    if (visit !== generation)
      return

    pending.succeeded(key, requestId)
    if (result) {
      displayReceipt(result, operation === 'rebind')
    }
    else {
      target.value = { ...account, state: 'ineligible', canReset: false, canRebind: false, canRevoke: false }
      message.value = '已撤销账号资格。'
    }
  }
  catch (cause) {
    if (visit === generation)
      handleError(cause)
  }
  finally {
    if (visit === generation)
      busy.value = false
  }
}

function expiryTime(time: number) {
  return new Date(time).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

async function copyCredential() {
  const current = receipt.value
  if (!current || current.expiresAt <= Date.now())
    return
  const copied = await copyText(current.resetCredential)
  if (receipt.value === current && !copied.ok)
    uni.showToast({ title: '复制失败，请重试', icon: 'none' })
}

function finishReceipt() {
  clearSelection()
  studentNumber.value = ''
}

onShow(refreshAccess)
onHide(leavePage)
onUnload(leavePage)
</script>

<template>
  <view class="account-manage">
    <CampusState v-if="access === 'loading'" title="正在检查管理权限" tone="loading" />
    <CampusState v-else-if="access === 'denied'" title="当前微信无法管理学生账号" description="请使用已获准的管理微信。" />
    <CampusState v-else-if="access === 'error'" title="暂时无法检查管理权限" tone="error">
      <button class="ny-button-secondary" @click="refreshAccess">
        重试
      </button>
    </CampusState>
    <template v-else>
      <view v-if="!receipt" class="lookup">
        <label for="admin-student-number">学生学号</label>
        <view class="lookup-row">
          <input id="admin-student-number" class="ny-field" :value="studentNumber" :maxlength="32" :disabled="busy" placeholder="输入完整学号" confirm-type="search" aria-label="学生学号" @input="updateStudentNumber($event.detail.value)" @confirm="updateStudentNumber($event.detail.value); findStudent()">
          <button class="ny-button" :loading="busy && !target" :disabled="busy" @click="findStudent">
            查询
          </button>
        </view>
      </view>
      <view v-if="target" class="target">
        <text class="target-number">{{ target.maskedStudentNumber }}</text>
        <text>{{ statuses[target.state] }}</text>
      </view>
      <view v-if="receipt" class="credential">
        <text class="credential-label">{{ receipt.rebind ? '一次性换绑凭证' : '一次性重置凭证' }}</text>
        <text class="credential-value">{{ receipt.resetCredential }}</text>
        <text class="help">有效至 {{ expiryTime(receipt.expiresAt) }}。只发给已核验的学生本人，请对方使用{{ receipt.rebind ? '新微信' : '原微信' }}操作。</text>
        <button class="ny-button" @click="copyCredential">
          复制凭证
        </button>
        <button class="ny-link" @click="finishReceipt">
          完成并收起
        </button>
      </view>
      <view v-else-if="target" class="actions">
        <button v-if="target.canReset" class="ny-button" :disabled="busy" @click="operate('reset')">
          签发重置凭证
        </button>
        <button v-if="target.canRebind" class="ny-button-secondary" :disabled="busy" @click="operate('rebind')">
          签发换绑凭证
        </button>
        <button v-if="target.canRevoke" class="ny-link danger" :disabled="busy" @click="operate('revoke')">
          撤销账号资格
        </button>
      </view>
      <text v-if="message" class="help" role="status">{{ message }}</text>
      <text v-if="error" class="help danger" role="alert">{{ error }}</text>
    </template>
  </view>
</template>

<style scoped>
.account-manage { box-sizing: border-box; max-width: 480px; min-height: 100vh; margin: 0 auto; padding: 52rpx var(--ny-page-gutter) 72rpx; color: var(--ny-ink); }
.lookup label, .credential-label { display: block; margin-bottom: 12rpx; font-size: 27rpx; font-weight: 600; }
.lookup-row { display: flex; gap: 16rpx; }
.lookup-row input { flex: 1; min-width: 0; }
.lookup-row button { flex-shrink: 0; width: auto; }
.target { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 20rpx; margin-top: 30rpx; padding: 24rpx 0; border-top: 1rpx solid var(--ny-line); border-bottom: 1rpx solid var(--ny-line); color: var(--ny-ink-secondary); font-size: 25rpx; }
.target-number { overflow-wrap: anywhere; color: var(--ny-ink); font-size: 30rpx; font-weight: 600; }
.actions, .credential { display: flex; flex-direction: column; gap: 16rpx; margin-top: 28rpx; }
.actions button, .credential button { width: 100%; }
.help { display: block; margin: 12rpx 0; color: var(--ny-ink-secondary); font-size: 25rpx; line-height: 1.65; }
.danger { color: var(--ny-danger); }
.credential-value { padding: 24rpx; background: var(--ny-surface-tint); font-family: monospace; font-size: 32rpx; line-height: 1.5; overflow-wrap: anywhere; }
</style>
