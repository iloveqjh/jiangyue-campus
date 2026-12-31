<script setup lang="ts">
import { onHide, onReady, onShow, onUnload } from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import WdPopup from '@wot-ui/ui/components/wd-popup/wd-popup.vue'
import { computed, ref, watch } from 'vue'
import CampusBrand from '../components/CampusBrand.vue'
import CampusState from '../components/CampusState.vue'
import CommunityStorageRecovery from '../components/CommunityStorageRecovery.vue'
import YouTiaoMark from '../components/YouTiaoMark.vue'
import { materialProposalPage, materialProposalsEnabled, materialProposalTrial } from '../repositories/materials/proposal-entry'
import { shopFeatureAvailable } from '../repositories/shops'
import { createStudentAccountAdmin, studentAccountAdminEnabled } from '../services/student-reset-admin'
import { useAcademicSession } from '../stores/academic-preview-session'
import { useCampusAccount } from '../stores/campus-account'
import { useCommunityStore } from '../stores/community'
import { useMessagesStore } from '../stores/messages'
import { useProposalReviewBadge } from '../stores/proposal-review-badge'
import { reducedMotion, systemQuiet, toggleMotion } from '../utils/motion'
import { getWornTitleForPreview, shanghaiDay, sparkStorage } from '../utils/spark-days'

const store = useCommunityStore()
const messages = useMessagesStore()
const reviewBadge = useProposalReviewBadge()
const academic = useAcademicSession()
const campusAccount = useCampusAccount()
const wearingTitle = ref(false)
onReady(() => messages.syncBadge())
const aboutOpen = ref(false)
const moreOpen = ref(false)
const profileIssue = computed(() => store.ownDataError || store.storageIssue)
const needsProfile = computed(() => store.currentUser.profileSetupRequired || !store.currentUser.avatar || store.currentUser.usesDefaultNickname)
const avatar = computed(() => store.currentUser.avatar || '')
const initial = computed(() => Array.from(store.currentUser.nickname.trim() || '同')[0])
const failedAvatar = ref('')
const showMaterialsWorkshop = import.meta.env?.VITE_MATERIALS_WORKSHOP === '1' && store.backendMode === 'local'
const materialsEntryTitle = showMaterialsWorkshop ? '资料演示台' : '维护校园资料'
const canManageMaterials = computed(() => store.backendMode === 'cloud' && store.accountState === 'active'
  && !store.ownDataBusy && !profileIssue.value && store.currentUser.role === 'admin')
const showCollections = computed(() => !profileIssue.value && !['absent', 'deleting'].includes(store.accountState))
const unread = computed(() => store.accountState === 'active' && !store.ownDataBusy ? messages.totalUnreadCount : 0)

let visit = 0
const studentAdmin = createStudentAccountAdmin()
const canManageStudents = ref(false)

async function checkStudentAdmin(current: number) {
  if (!studentAccountAdminEnabled)
    return
  try {
    const allowed = await studentAdmin.canManage()
    if (current === visit)
      canManageStudents.value = allowed
  }
  catch { /* leave the management entry hidden until server permission is confirmed */ }
}

async function refreshProfile() {
  const current = ++visit
  canManageStudents.value = false
  void checkStudentAdmin(current)
  try {
    const status = await store.refreshOwnDataStatus()
    if (current === visit && status?.status === 'active')
      await messages.refreshOnForeground()
  }
  catch { /* profile renders isolated error */ }
}
function readWearingTitle() {
  wearingTitle.value = false
  if (store.backendMode === 'local' && academic.preview && academic.bound) {
    try {
      wearingTitle.value = getWornTitleForPreview(sparkStorage, shanghaiDay(Date.now()), 'first', academic.demoActor)
    }
    catch {
      // A damaged demo record is handled on the title page.
    }
  }
}
watch(() => academic.student, readWearingTitle)
function leaveProfile() {
  visit++
  aboutOpen.value = false
  canManageStudents.value = false
}
onHide(leaveProfile)
onUnload(leaveProfile)
onShow(() => {
  messages.syncBadge()
  void reviewBadge.refresh()
  if (!materialProposalTrial)
    void campusAccount.refresh()
  readWearingTitle()
  return refreshProfile()
})

function openContent(kind: 'posts' | 'favorites') {
  openTool(`/pages/profile/content?kind=${kind}`)
}

function editProfile() {
  const query = store.currentUser.profileSetupRequired ? '?required=1' : needsProfile.value ? '?setup=1' : ''
  uni.navigateTo({ url: `/pages/profile/edit${query}` })
}

function goModeration() {
  uni.navigateTo({ url: '/pages/community/moderation' })
}
function openTool(url: string) {
  uni.navigateTo({ url })
}
</script>

<template>
  <view class="profile">
    <view class="profile-section profile-intro">
      <view v-if="store.loaded && !profileIssue" class="identity">
        <view class="identity-avatar" aria-hidden="true">
          <image v-if="avatar && failedAvatar !== avatar" class="identity-photo" :src="avatar" mode="aspectFill" @error="failedAvatar = avatar" />
          <WdIcon v-else-if="store.currentUser.usesDefaultNickname" name="user" size="32px" />
          <text v-else>{{ initial }}</text>
        </view>
        <view class="identity-main">
          <text class="nickname">{{ store.currentUser.usesDefaultNickname ? '未设置昵称' : store.currentUser.nickname }}</text>
        </view>
        <button class="edit-profile" hover-class="ny-pressed" :aria-label="needsProfile ? '完善头像和昵称' : '编辑资料'" @click="editProfile">
          {{ needsProfile ? '完善资料' : '编辑资料' }}
        </button>
      </view>
      <CampusState v-if="!store.loaded && !profileIssue && !['absent', 'deleting'].includes(store.accountState)" title="正在读取校园资料" tone="loading" />
      <CampusState v-if="!profileIssue && (store.accountState === 'absent' || store.accountState === 'deleting')" :title="store.accountState === 'deleting' ? '社区数据正在删除' : '社区尚未开通'" :description="store.accountState === 'deleting' ? '打开数据页面继续分批删除。' : '查看课表、校历和校园资料无需开通。使用发布、评论和私密纠错前，由你明确同意开通。'">
        <button class="ny-button-secondary" @click="openTool('/pages/profile/data')">
          {{ store.accountState === 'deleting' ? '继续处理我的数据' : '查看并开通社区' }}
        </button>
      </CampusState>
      <button class="inbox-entry profile-row" hover-class="ny-pressed" :aria-label="unread ? `我的消息，${unread} 条未读` : '我的消息'" @click="openTool('/pages/messages')">
        <view class="row-icon inbox-icon">
          <WdIcon name="notification" size="24px" />
        </view>
        <view class="row-copy">
          <text class="row-title">我的消息</text>
        </view>
        <view v-if="unread" class="inbox-dot" aria-hidden="true">
          {{ unread > 99 ? '99+' : unread }}
        </view>
        <WdIcon name="arrow-right" size="24rpx" />
      </button>
    </view>

    <view class="profile-section">
      <view class="personal-tools" aria-label="个人工具">
        <button class="tool" hover-class="ny-pressed" @click="openTool('/pages/timetable/index')">
          <WdIcon name="calendar-line" size="24px" /><text>我的课表</text>
        </button>
        <button class="tool" hover-class="ny-pressed" @click="openTool('/pages/agenda/index')">
          <WdIcon name="time-line" size="24px" /><text>我的日程</text>
        </button>
        <button class="tool" hover-class="ny-pressed" @click="openTool('/pages/academic/index')">
          <WdIcon name="book" size="24px" /><text>学业中心</text>
        </button>
      </view>
    </view>
    <view v-if="showCollections || materialProposalsEnabled" class="profile-section">
      <text class="section-heading">我的内容</text>
      <view class="profile-group">
        <template v-if="showCollections">
          <button class="profile-row" aria-label="我的发布" hover-class="ny-pressed" @click="openContent('posts')">
            <view class="row-icon">
              <WdIcon name="edit" size="22px" />
            </view>
            <view class="row-copy">
              <text class="row-title">我的发布</text>
            </view>
            <WdIcon name="arrow-right" size="24rpx" />
          </button>
          <button class="profile-row" aria-label="我的收藏" hover-class="ny-pressed" @click="openContent('favorites')">
            <view class="row-icon">
              <WdIcon name="star" size="22px" />
            </view>
            <view class="row-copy">
              <text class="row-title">我的收藏</text>
            </view>
            <WdIcon name="arrow-right" size="24rpx" />
          </button>
        </template>
        <button v-if="materialProposalsEnabled" class="profile-row" hover-class="ny-pressed" @click="openTool(`${materialProposalPage}?tab=mine`)">
          <view class="row-icon">
            <WdIcon name="file" size="22px" />
          </view>
          <view class="row-copy">
            <text class="row-title">我的投稿</text>
          </view>
          <WdIcon name="arrow-right" size="24rpx" />
        </button>
      </view>
    </view>
    <view v-if="canManageMaterials || showMaterialsWorkshop" class="profile-section">
      <button class="profile-group profile-row" hover-class="ny-pressed" :aria-label="reviewBadge.hasPending ? `${materialsEntryTitle}，有待审核推荐` : materialsEntryTitle" @click="openTool('/pages/materials/manage')">
        <view class="row-icon">
          <WdIcon name="edit" size="22px" />
        </view>
        <view class="row-copy">
          <text class="row-title">{{ materialsEntryTitle }}</text>
        </view>
        <view v-if="reviewBadge.hasPending" class="proposal-review-dot" aria-hidden="true" />
        <WdIcon name="arrow-right" size="24rpx" />
      </button>
    </view>
    <view class="profile-section">
      <text class="section-heading">账号与支持</text>
      <view class="profile-group">
        <button v-if="materialProposalTrial" class="account-link" hover-class="ny-pressed" @click="openTool(materialProposalPage)">
          <text>资料投稿试用</text><WdIcon name="arrow-right" size="24rpx" />
        </button>
        <button v-else class="account-link" hover-class="ny-pressed" @click="openTool('/pages/account/index')">
          <text>{{ campusAccount.identity ? '我的校园账号' : campusAccount.statusIssue ? '查看登录状态' : campusAccount.demoAccountsEnabled ? '演示账号登录' : '登录江粤校园' }}</text>
          <WdIcon name="arrow-right" size="24rpx" />
        </button>
        <button class="account-link" hover-class="ny-pressed" @click="openTool('/pages/academic/identity')">
          <text>{{ academic.preview ? '演示课表与身份' : '学生认证' }}</text><WdIcon name="arrow-right" size="24rpx" />
        </button>
        <button class="account-link" hover-class="ny-pressed" @click="openTool('/pages/profile/data')">
          <text>数据与隐私</text><WdIcon name="arrow-right" size="24rpx" />
        </button>
        <button class="account-link" role="switch" :aria-checked="reducedMotion" :disabled="systemQuiet" hover-class="ny-pressed" @click="toggleMotion">
          <text>减少动态效果</text>
          <text v-if="systemQuiet">跟随系统</text>
          <view v-else class="motion-switch" :class="{ checked: reducedMotion }" aria-hidden="true" />
        </button>
        <button class="account-link" hover-class="ny-pressed" @click="openTool('/pages/feedback/index')">
          <text>意见反馈</text><WdIcon name="arrow-right" size="24rpx" />
        </button>
        <button class="account-link" :aria-expanded="moreOpen" hover-class="ny-pressed" @click="moreOpen = !moreOpen">
          <text>{{ moreOpen ? '收起更多入口' : '更多入口' }}</text>
          <view class="more-arrow" :class="{ expanded: moreOpen }" :style="{ transitionDuration: reducedMotion ? '0ms' : '165ms' }">
            <WdIcon name="arrow-down" size="24rpx" />
          </view>
        </button>
        <template v-if="moreOpen">
          <button v-if="store.backendMode === 'local'" class="account-link" hover-class="ny-pressed" @click="openTool('/pages/academic/spark')">
            <text>签到与称号</text>
            <YouTiaoMark v-if="wearingTitle && academic.bound" decorative size="38rpx" />
            <WdIcon name="arrow-right" size="24rpx" />
          </button>
          <button class="account-link" hover-class="ny-pressed" @click="openTool('/pages/community/my-tasks')">
            <text>我的任务与协助</text><WdIcon name="arrow-right" size="24rpx" />
          </button>
          <button v-if="store.postTrashEnabled && store.accountState === 'active' && !profileIssue" class="account-link" hover-class="ny-pressed" @click="openTool('/pages/community/recycle')">
            <text>我的回收站</text><WdIcon name="arrow-right" size="24rpx" />
          </button>
          <button class="account-link" hover-class="ny-pressed" @click="openTool('/pages/materials/feedback')">
            <text>我的资料纠错</text><WdIcon name="arrow-right" size="24rpx" />
          </button>
          <button class="account-link" hover-class="ny-pressed" @click="openTool('/pages/course-resources/index')">
            <text>学习资源</text><WdIcon name="arrow-right" size="24rpx" />
          </button>
          <button v-if="shopFeatureAvailable()" class="account-link" hover-class="ny-pressed" @click="openTool('/pages/shops/mine')">
            <text>我的评价</text><WdIcon name="arrow-right" size="24rpx" />
          </button>
          <button v-if="!profileIssue && store.currentUser.role === 'admin'" class="account-link" hover-class="ny-pressed" @click="goModeration">
            <text>举报处理</text><WdIcon name="arrow-right" size="24rpx" />
          </button>
          <button v-if="canManageStudents" class="account-link" hover-class="ny-pressed" @click="openTool('/pages/account/manage')">
            <text>学生账号管理</text><WdIcon name="arrow-right" size="24rpx" />
          </button>
          <button class="account-link" hover-class="ny-pressed" @click="aboutOpen = true">
            <text>关于江粤校园</text><WdIcon name="arrow-right" size="24rpx" />
          </button>
        </template>
      </view>
    </view>
    <CommunityStorageRecovery />
    <CampusState v-if="profileIssue" title="个人内容暂不可用" :description="profileIssue" tone="error">
      <button class="ny-button-secondary" :disabled="store.ownDataBusy" @click="refreshProfile">
        重试读取
      </button>
    </CampusState>
    <WdPopup v-model="aboutOpen" position="bottom" :z-index="999" :duration="reducedMotion ? 0 : 220" safe-area-inset-bottom custom-style="bottom: var(--window-bottom, 0px)">
      <view class="about-sheet">
        <view class="sheet-handle" />
        <CampusBrand />
        <text class="about-line">学生自建的校园生活入口，非学校官方应用。</text>
        <text v-if="store.backendMode === 'local'" class="about-note">校园社区当前使用本地演示数据，资料、收藏和课表保存在本机，不代表真实校园社区。</text>
        <text v-else class="about-note">校园社区内容保存在云端；资料由用户自行填写，未经学校认证。收藏和课表仍保存在本机。</text>
        <button class="ny-button-secondary" @click="aboutOpen = false">
          知道了
        </button>
      </view>
    </WdPopup>
  </view>
</template>

<style scoped>
.profile { box-sizing: border-box; min-height: calc(100vh - var(--window-top, 0px) - var(--window-bottom, 0px)); padding-bottom: calc(46rpx + var(--ny-dock) + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
.motion-switch { flex: none; width: 40px; padding: 3px; background: var(--ny-ink-tertiary); border-radius: 18px; }
.motion-switch::before { content: ""; display: block; width: 20px; height: 20px; border-radius: 50%; background: var(--ny-surface); }
.motion-switch.checked { background: var(--ny-purple); }
.motion-switch.checked::before { transform: translateX(20px); }
.more-arrow { display: flex; transition: transform var(--ny-motion-slide) var(--ny-motion-ease); }
.more-arrow.expanded { transform: rotate(180deg); }
.proposal-review-dot { flex: none; width: 14rpx; height: 14rpx; border-radius: 50%; background: var(--ny-danger); }
.profile-section { display: block; padding: 20px var(--ny-page-gutter) 0; }
.profile-intro { padding-top: 18px; }
.section-heading { display: block; margin: 0 0 9px 3px; font-size: 14px; color: var(--ny-ink-secondary); font-weight: 600; }
.profile-group, .inbox-entry, .personal-tools { border: 1rpx solid var(--ny-line); border-radius: var(--ny-radius-lg); background: var(--ny-surface); }
.profile-group { overflow: hidden; }
.identity { display: flex; align-items: center; gap: 26rpx; box-sizing: border-box; min-height: 118px; padding: 18px 15px; border: 1rpx solid var(--ny-line); border-radius: 18px; background: linear-gradient(135deg, var(--ny-surface) 59%, var(--ny-surface-tint)); }
.identity-avatar { position: relative; display: flex; flex: 0 0 72px; align-items: center; justify-content: center; width: 72px; height: 72px; overflow: hidden; border-radius: 50%; background: var(--ny-surface-tint); color: var(--ny-purple); font-size: 28px; font-weight: 700; }
.identity-photo { display: block; width: 100%; height: 100%; border-radius: 50%; }
.identity-main { min-width: 0; flex: 1; }
.nickname { display: -webkit-box; overflow: hidden; font-size: 22px; font-weight: 700; line-height: 1.28; overflow-wrap: anywhere; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.edit-profile { display: flex; flex: none; align-items: center; min-height: 44px; margin: 0; padding: 0 10px; border: 1rpx solid var(--ny-line); border-radius: 22px; background: var(--ny-surface); color: var(--ny-purple); font-size: 13px; font-weight: 650; white-space: nowrap; }
.personal-tools { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); overflow: hidden; }
.tool { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12rpx; min-height: 84px; margin: 0; padding: 12rpx 4rpx; border-radius: 0; background: transparent; color: var(--ny-ink); font-size: 14px; font-weight: 600; line-height: 1.3; }
.tool :deep(.wd-icon) { color: var(--ny-purple); }
.profile-row, .account-link { display: flex; align-items: center; gap: 23rpx; box-sizing: border-box; width: 100%; min-height: 56px; margin: 0; padding: 11px 14px; background: transparent; color: var(--ny-ink); font-size: 15px; font-weight: 500; line-height: 1.4; text-align: left; }
.profile-row.profile-group, .inbox-entry { background: var(--ny-surface); }
.account-link { justify-content: space-between; }
.row-copy { flex: 1; min-width: 0; }
.row-title { display: block; font-size: 16px; font-weight: 550; }
.row-icon { display: flex; flex: none; align-items: center; justify-content: center; width: 38px; height: 38px; border-radius: 12px; background: var(--ny-surface-tint); color: var(--ny-purple); }
.inbox-icon { background: var(--ny-magenta-tint); color: var(--ny-magenta); }
.profile-group > .profile-row, .profile-group > .account-link { border-radius: 0; }
.profile-row + .profile-row, .account-link + .account-link { border-top: 1rpx solid var(--ny-line); }
.profile-row::after, .tool::after, .account-link::after, .edit-profile::after { border: 0; }
.inbox-entry { min-height: 64px; margin-top: 12px; }
.inbox-dot { flex: none; min-width: 26rpx; padding: 4rpx 9rpx; border-radius: 18rpx; background: var(--ny-magenta-tint); color: var(--ny-magenta); font-size: 22rpx; font-weight: 700; text-align: center; }
@media (max-width: 350px) {
  .identity { gap: 18rpx; padding-inline: 24rpx; }
  .identity-avatar { flex-basis: 64px; width: 64px; height: 64px; }
  .nickname { font-size: 19px; }
}
.about-sheet { padding: 20rpx 36rpx 40rpx; background: var(--ny-surface); color: var(--ny-ink); }
.sheet-handle { width: 64rpx; height: 7rpx; margin: 0 auto 38rpx; border-radius: 8rpx; background: var(--ny-line); }
.about-line { display: block; margin-top: 10rpx; color: var(--ny-ink-secondary); font-size: 26rpx; }
.about-note { display: block; margin: 24rpx 0 36rpx; color: var(--ny-ink-secondary); font-size: 25rpx; line-height: 1.8; }
</style>
