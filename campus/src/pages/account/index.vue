<script setup lang="ts">
import type { AccountForm } from '../../stores/campus-account'
import { onHide, onLoad, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, ref } from 'vue'
import CampusState from '../../components/CampusState.vue'
import { useCampusAccount } from '../../stores/campus-account'
import { useCommunityStore } from '../../stores/community'
import { reducedMotion } from '../../utils/motion'

const account = useCampusAccount()
const community = useCommunityStore()
const mode = ref<AccountForm>('login')
const recoveryView = ref<'start' | 'help' | null>(null)
const titles = { login: '登录江粤校园', activate: '首次启用学生账号', change: '修改校园密码', reset: '使用管理员凭证重设密码', candidateReset: '使用考生号重设密码' }
const actions = { login: '登录', activate: '启用并登录', change: '保存新密码', reset: '重设并登录', candidateReset: '重设并登录' }
const name = ref('')
const studentNumber = ref('')
const password = ref('')
const proof = ref('')
const error = ref('')
const studentLoginRequested = ref(false)
const showDetails = computed(() => !!account.identity && mode.value === 'login' && (account.schoolSession || !studentLoginRequested.value))
const onlineActivation = computed(() => mode.value === 'activate' && account.studentWechatLifecycle)
const resetCredential = computed(() => account.studentWechatLifecycle ? '重置或换绑凭证' : '重置凭证')
const needsName = computed(() => mode.value === 'activate' || mode.value === 'candidateReset')
const proofLabel = computed(() => ({
  login: '',
  activate: onlineActivation.value ? '出生日期' : '',
  change: '当前校园密码',
  reset: resetCredential.value,
  candidateReset: '高考考生号',
})[mode.value])
const needsProof = computed(() => !!proofLabel.value)
const passwordLabel = computed(() => ({
  login: '江粤校园密码',
  activate: onlineActivation.value ? '新的校园密码' : '初始密码',
  change: '新的校园密码',
  reset: '新的校园密码',
  candidateReset: '新的校园密码',
})[mode.value])
const resetting = computed(() => mode.value === 'reset' || mode.value === 'candidateReset')
const rosterSide = computed(() => account.rosterPilot === 'a' ? '甲端' : '乙端')
const canAskPrivately = computed(() => community.backendMode === 'cloud' && community.loaded && community.accountState === 'active'
  && !!community.currentUser.id && !community.ownDataBusy && !community.ownDataError && !community.storageIssue)
let visible = false

function clearFields() {
  name.value = ''
  password.value = ''
  proof.value = ''
}
function changeMode(next: AccountForm) {
  mode.value = next
  recoveryView.value = null
  studentLoginRequested.value = false
  error.value = ''
  clearFields()
}
function openStudentLogin() {
  changeMode('login')
  studentLoginRequested.value = true
}
function openRecovery(view: 'start' | 'help') {
  changeMode('login')
  recoveryView.value = view
}
function openDemo() {
  uni.navigateTo({ url: '/pages/academic/identity' })
}
function askAboutRecovery() {
  if (canAskPrivately.value)
    uni.navigateTo({ url: '/pages/feedback/index' })
}
onLoad((options) => {
  if (options?.mode === 'activate')
    changeMode('activate')
})
onShow(() => {
  visible = true
  void account.refresh()
})
function leavePage() {
  visible = false
  studentNumber.value = ''
  clearFields()
}
onHide(leavePage)
onUnload(leavePage)

function completeSignIn(action: AccountForm) {
  studentNumber.value = ''
  changeMode('login')
  if (visible && action === 'change')
    uni.showToast({ title: '密码已修改', icon: 'success' })
  else if (visible && getCurrentPages().length > 1)
    uni.navigateBack()
}

async function submit() {
  if (account.submitting || recoveryView.value)
    return
  error.value = ''
  const action = mode.value
  const submittedProof = action === 'change' ? proof.value : proof.value.trim()
  if (needsProof.value && !submittedProof)
    error.value = `请填写${proofLabel.value}。`
  else if (needsProof.value && submittedProof === password.value)
    error.value = '请设置一个与原凭证不同的新密码。'
  if (error.value)
    return
  try {
    await account.signIn(action, { name: name.value, studentNumber: studentNumber.value, password: password.value, proof: submittedProof })
    completeSignIn(action)
  }
  catch (cause) {
    const code = cause instanceof Error && 'code' in cause ? cause.code : undefined
    if (action === 'activate' && account.studentWechatLifecycle && code === 'NETWORK_ERROR') {
      error.value = '暂时没收到启用结果。请返回登录页试微信快捷登录。若仍未启用，再重新提交。'
    }
    else if ((action === 'reset' || action === 'candidateReset') && code === 'INVALID_CREDENTIALS') {
      clearFields()
      error.value = action === 'candidateReset'
        ? '请核对姓名、学号、考生号和原绑定微信。也可以联系管理员领取重置凭证。'
        : account.studentWechatLifecycle
          ? '请核对学号、凭证和当前微信。如凭证失效，请重新领取。'
          : '请核对学号和重置凭证。如凭证失效，请重新领取。'
    }
    else {
      error.value = cause instanceof Error ? cause.message : '账号服务暂时不可用，请重试。'
    }
  }
}

async function useWechatLogin() {
  if (account.submitting || mode.value !== 'login' || recoveryView.value)
    return
  error.value = ''
  clearFields()
  try {
    await account.signInWithWechat()
    completeSignIn('login')
  }
  catch (cause) {
    error.value = cause instanceof Error && 'code' in cause && cause.code === 'BINDING_REQUIRED'
      ? '当前微信无法快捷登录。请先启用学生账号，也可用学号和密码登录或找回。'
      : cause instanceof Error ? cause.message : '微信登录暂时不可用，请重试。'
  }
}
function confirmPassword(event: { detail: { value: string } }) {
  if (recoveryView.value)
    return
  password.value = event.detail.value
  void submit()
}
function updateProofOnBlur(event: { detail: { value: string } }) {
  if (!recoveryView.value && needsProof.value)
    proof.value = event.detail.value
}

async function logout() {
  if (account.submitting)
    return
  error.value = ''
  try {
    await account.signOut()
    studentNumber.value = ''
    changeMode('login')
  }
  catch (cause) {
    error.value = cause instanceof Error ? cause.message : '退出失败，请重试。'
  }
}
</script>

<template>
  <view class="account-page">
    <template v-if="recoveryView">
      <text :key="recoveryView" class="title" :class="{ 'ny-enter': !reducedMotion }">{{ recoveryView === 'start' ? '忘记密码' : '如何领取凭证' }}</text>
      <template v-if="recoveryView === 'start'">
        <button v-if="account.candidateRecoveryEnabled" class="ny-button recovery-action" @click="changeMode('candidateReset')">
          用高考考生号找回
        </button>
        <button class="ny-button recovery-action" @click="changeMode('reset')">
          使用{{ resetCredential }}
        </button>
        <button class="ny-button-secondary recovery-action" @click="openRecovery('help')">
          如何领取凭证
        </button>
        <button class="ny-link switch" @click="openStudentLogin">
          返回登录
        </button>
      </template>
      <template v-else>
        <text class="help intro">{{ account.rosterPilot || account.demoAccountsEnabled ? '请私下联系试点管理员核验身份。联系不上时，可向提供试用账号的人询问。' : '请私下联系江粤校园管理员核验身份。不清楚联系方式时，可先向辅导员询问。' }}</text>
        <view v-if="account.studentWechatLifecycle" class="recovery-steps">
          <view class="recovery-step">
            <text class="recovery-heading">还能使用原微信</text>
            <text class="help">{{ account.candidateRecoveryEnabled ? '领取重置凭证或用高考考生号找回，均需使用原微信。' : '领取重置凭证，用原微信重设密码。' }}</text>
          </view>
          <view class="recovery-step">
            <text class="recovery-heading">已换微信或发现账号被他人绑定</text>
            <text class="help">向管理员说明情况，领取换绑凭证，用新微信重设密码并绑定。</text>
          </view>
        </view>
        <text v-else class="help">首次启用请领取初始密码。已启用但忘记密码，请领取重置凭证。</text>
        <text class="help">不要在校园墙或群聊公开学号、生日等个人信息。密码和凭证不要发给任何人。</text>
        <template v-if="canAskPrivately">
          <button class="ny-link switch" @click="askAboutRecovery">
            通过意见反馈询问办理方式
          </button>
          <text class="help">只需说明遇到的问题，无需附上个人资料。</text>
        </template>
        <button class="ny-button submit" @click="changeMode('reset')">
          使用{{ resetCredential }}
        </button>
        <view class="form-links">
          <button class="ny-link switch" @click="changeMode('activate')">
            首次启用学生账号
          </button>
          <button class="ny-link switch" @click="openRecovery('start')">
            返回找回密码
          </button>
        </view>
      </template>
    </template>
    <CampusState v-else-if="account.checking && !account.identity" title="正在核实登录状态" tone="loading" />
    <CampusState v-else-if="account.statusIssue && !account.identity" title="登录状态暂时无法确认" :description="account.statusIssue" tone="error">
      <button class="ny-button-secondary" @click="account.refresh()">
        重试
      </button>
    </CampusState>
    <template v-else-if="showDetails && account.identity">
      <text class="title">我的校园账号</text>
      <view class="account-details">
        <view class="row">
          <text>学号</text><text>{{ account.identity.maskedStudentNumber }}</text>
        </view>
        <view class="row">
          <text>学生账号</text><text>{{ account.schoolSession ? '已启用' : '尚未启用' }}</text>
        </view>
        <view v-if="account.schoolSession && account.studentWechatLifecycle" class="row">
          <text>微信绑定</text><text>已绑定当前微信</text>
        </view>
      </view>
      <text v-if="!account.schoolSession" class="help">{{ account.studentWechatLifecycle ? '你当前使用体验账号。可在线启用学生账号。' : '你当前使用体验账号。收到初始密码后可启用学生账号。' }}</text>
      <text v-if="account.demoAccountsEnabled && account.schoolSession" class="help">本机体验使用虚构名单与示例课表。</text>
      <text v-if="account.rosterPilot" class="help">当前使用合成名单{{ rosterSide }}账号。</text>
      <text v-if="account.statusIssue" class="help">{{ account.statusIssue }}</text>
      <text v-if="error" class="error" role="alert">{{ error }}</text>
      <button v-if="account.schoolSession" class="ny-button-secondary submit" @click="changeMode('change')">
        修改校园密码
      </button>
      <button v-else class="ny-button submit" @click="openStudentLogin">
        登录学生账号
      </button>
      <text v-if="community.accountState === 'active'" class="help">
        {{ community.backendMode === 'cloud' ? '退出后，社区仍使用当前微信身份。' : '退出后，本机社区身份不变，反馈和草稿仍可在本机查看。' }}
      </text>
      <button class="ny-link switch" :loading="account.submitting" :disabled="account.submitting" @click="logout">
        退出江粤校园账号
      </button>
    </template>
    <template v-else>
      <text class="title">{{ account.demoAccountsEnabled && mode === 'login' ? '演示账号登录' : titles[mode] }}</text>
      <view v-if="account.demoAccountsEnabled" class="demo-hint">
        <text>本机演示，请用虚构学号和密码。</text>
        <button v-if="mode === 'login'" class="ny-link switch" :disabled="account.submitting" @click="openDemo">
          免登录看演示课表
        </button>
      </view>
      <text v-else-if="account.rosterPilot" class="demo-hint">仅使用合成名单{{ rosterSide }}的资料，请勿填写真实信息。</text>
      <text v-if="mode === 'reset'" class="help intro">{{ account.studentWechatLifecycle ? '重置凭证请用原微信，换绑凭证请用新微信。重设成功后，账号将绑定当前微信。' : '输入管理员发放的重置凭证，设置新密码。' }}</text>
      <text v-else-if="mode === 'candidateReset'" class="help intro">请使用原绑定微信。已换微信可联系管理员。</text>
      <text v-else-if="onlineActivation" class="help intro">输入学籍信息并设置新密码。启用后绑定当前微信，出生日期仅用于本次核对。</text>
      <text v-else-if="mode === 'activate' && !account.rosterPilot && !account.demoAccountsEnabled" class="help intro">
        使用学校发放的初始密码。
      </text>
      <view v-if="needsName" class="field">
        <label for="campus-name">姓名</label>
        <input id="campus-name" v-model="name" class="ny-field" :maxlength="128" :disabled="account.submitting" placeholder="输入学籍登记的姓名" aria-label="姓名" @blur="name = $event.detail.value">
      </view>
      <view v-if="mode !== 'change'" class="field">
        <label for="campus-number">学号</label>
        <input id="campus-number" v-model="studentNumber" class="ny-field" :maxlength="32" :disabled="account.submitting" placeholder="输入完整学号" aria-label="学号" @blur="studentNumber = $event.detail.value">
      </view>
      <view v-if="needsProof" class="field">
        <label for="campus-proof">{{ proofLabel }}</label>
        <input id="campus-proof" :key="mode" v-model="proof" class="ny-field" password :maxlength="onlineActivation ? 8 : mode === 'candidateReset' ? 32 : 160" :disabled="account.submitting" :placeholder="onlineActivation ? '例：20080409' : `输入${proofLabel}`" :aria-label="proofLabel" @blur="updateProofOnBlur">
      </view>
      <view class="field">
        <label for="campus-password">{{ passwordLabel }}</label>
        <input id="campus-password" :key="mode" v-model="password" class="ny-field" password :maxlength="144" :disabled="account.submitting" :placeholder="needsProof ? '设置 8–72 个字符的新密码' : `输入${passwordLabel}`" :aria-label="passwordLabel" confirm-type="done" @blur="!recoveryView && (password = $event.detail.value)" @confirm="confirmPassword">
      </view>
      <text v-if="error" class="error" role="alert">{{ error }}</text>
      <button class="ny-button submit" :loading="account.submitting" :disabled="account.submitting" @click="submit">
        {{ actions[mode] }}
      </button>
      <button v-if="mode === 'login' && account.studentWechatLifecycle" class="ny-button-secondary wechat-login" :disabled="account.submitting" @click="useWechatLogin">
        微信快捷登录
      </button>
      <view class="form-links">
        <button v-if="mode === 'login'" class="ny-link switch" :disabled="account.submitting" @click="changeMode('activate')">
          首次启用学生账号
        </button>
        <button v-if="mode === 'login'" class="ny-link switch" :disabled="account.submitting" @click="openRecovery('start')">
          忘记密码
        </button>
        <button v-if="resetting" class="ny-link switch" :disabled="account.submitting" @click="openRecovery('start')">
          返回找回密码
        </button>
        <button v-if="mode === 'activate'" class="ny-link switch" :disabled="account.submitting" @click="openStudentLogin">
          返回登录
        </button>
        <button v-if="mode === 'change' || (mode === 'login' && studentLoginRequested && account.identity)" class="ny-link switch" :disabled="account.submitting" @click="changeMode('login')">
          {{ account.identity ? '返回账号' : '返回登录' }}
        </button>
      </view>
    </template>
  </view>
</template>

<style scoped>
.account-page { box-sizing: border-box; width: 100%; max-width: 480px; min-height: 100vh; margin: 0 auto; padding: 30px 22px calc(32px + env(safe-area-inset-bottom)); color: var(--ny-ink); }
.title { display: block; margin-bottom: 24px; font-size: 24px; font-weight: 700; line-height: 1.3; }
.demo-hint { display: block; margin: -12rpx 0 32rpx; color: var(--ny-ink-secondary); font-size: 14px; line-height: 1.6; }
.demo-hint .switch { display: block; min-height: 42px; margin: 0; text-align: left; }
.field { margin-bottom: 17px; }
.field label { display: block; margin-bottom: 12rpx; font-size: 14px; font-weight: 600; }
.help, .error { display: block; margin-top: 16rpx; color: var(--ny-ink-secondary); font-size: 25rpx; line-height: 1.6; }
.intro { margin: -16rpx 0 34rpx; }
.error { color: var(--ny-danger); }
.submit { width: 100%; margin-top: 36rpx; }
.wechat-login { width: 100%; margin-top: 16rpx; }
.form-links { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; justify-content: space-between; }
.switch { padding: 0; margin: 6px 0 0; background: transparent; }
.switch::after { border: 0; }
.recovery-action { width: 100%; margin: 0 0 16rpx; }
.recovery-steps { border-top: 1rpx solid var(--ny-line); }
.recovery-step { padding: 22rpx 0; border-bottom: 1rpx solid var(--ny-line); }
.recovery-heading { display: block; font-size: 27rpx; font-weight: 600; }
.recovery-step .help { margin-top: 8rpx; }
.account-details { border-top: 1rpx solid var(--ny-line); }
.row { display: flex; align-items: center; justify-content: space-between; padding: 24rpx 0; border-bottom: 1rpx solid var(--ny-line); }
.row text:last-child { min-width: 0; overflow-wrap: anywhere; text-align: right; color: var(--ny-ink-secondary); }
</style>
