<script setup lang="ts">
import type { DemoStudent } from '../../data/academic-demo-schedule'
import { onLoad, onShow } from '@dcloudio/uni-app'
import { computed, ref } from 'vue'
import { useCampusAccount } from '../../stores/campus-account'
import { schoolClock } from '../../utils/academic-timetable'
import { dateKey } from '../../utils/calendar'
import { reducedMotion } from '../../utils/motion'
import { localDate } from '../../utils/timetable'
import { previewTerm } from './academic-data'
import { useAcademicSession } from './session'

const session = useAcademicSession()
const campusAccount = useCampusAccount()
const chosen = ref<DemoStudent>(session.demoActor)
const showScenario = ref(false)
const date = ref(dateKey(schoolClock(new Date())))
const view = ref<'day' | 'week'>('day')
const from = ref('')
const returnRoute = computed(() => from.value === 'timetable' || from.value === 'return')

onShow(() => {
  void campusAccount.refresh()
})
function openCampusAccount() {
  if (!campusAccount.timetableLoginAvailable)
    return
  uni.navigateTo({ url: '/pages/account/index' })
}

onLoad((query) => {
  if (typeof query?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.date) && dateKey(localDate(query.date)) === query.date)
    date.value = query.date
  view.value = query?.view === 'week' ? 'week' : 'day'
  from.value = typeof query?.from === 'string' ? query.from : ''
})
function selectStudent(student: DemoStudent) {
  chosen.value = student
  if (session.bound)
    session.bindDemo(student)
}
function bind() {
  if (!session.preview || session.bound)
    return
  session.bindDemo(chosen.value)
  showScenario.value = false
}
function openTable(legacy = false, selectedDate = date.value) {
  if (!legacy && returnRoute.value && getCurrentPages().length > 1) {
    uni.navigateBack()
    return
  }
  const source = legacy ? 'legacy' : 'personal'
  uni.redirectTo({ url: `/pages/timetable/index?source=${source}&date=${selectedDate}&view=${view.value}` })
}
function viewExample() {
  uni.navigateTo({ url: '/pages/timetable/index?source=personal&date=2026-11-25' })
}
async function unbind() {
  const generation = session.bindingGeneration
  const result = await uni.showModal({
    title: '解绑演示身份？',
    content: '将收起这位演示学生的教务记录。本机手动课表仍可查看和编辑。',
    confirmText: '解绑',
    cancelText: '保留',
  })
  if (result.confirm && session.unbindDemo(generation))
    showScenario.value = false
}
async function unbindStudent() {
  const bindingId = campusAccount.identity?.bindingId
  if (!bindingId)
    return
  const generation = campusAccount.generation
  const { confirm } = await uni.showModal({
    title: '解除学生账号的微信绑定？',
    content: '解除后将退出账号并收起本人课表。再次绑定需领取学校补发的凭证。本机手填课表保留。',
    confirmText: '解除绑定',
  })
  if (confirm) {
    try {
      await campusAccount.signOut({ bindingId, generation })
    }
    catch (error) {
      uni.showToast({ title: error instanceof Error ? error.message : '解绑失败，请重试。', icon: 'none' })
    }
  }
}
</script>

<template>
  <view class="identity-page">
    <view v-if="session.school" class="status-block">
      <text class="context">学校教务</text>
      <text class="status">{{ campusAccount.identity ? '学生账号已启用' : campusAccount.statusIssue ? '学生账号状态待确认' : '正在核实学生账号' }}</text>
      <text v-if="campusAccount.identity" class="summary">学号 {{ campusAccount.identity.maskedStudentNumber }}</text>
      <text class="updated">{{ campusAccount.statusIssue || (session.publicationTime ? `课表更新于 ${session.publicationTime}` : session.unavailableTitle) }}</text>
    </view>
    <view v-else-if="!session.preview && !campusAccount.timetableLoginAvailable" class="status-block">
      <text class="context">学校教务</text>
      <text class="status">个人教务暂未开放</text>
    </view>
    <view v-else class="status-block">
      <text class="context">{{ session.bound ? previewTerm : '学校教务' }}</text>
      <text class="status">{{ session.bound ? (session.timetableSource === 'pending' ? '演示课表待同步' : '已连接演示课表') : session.preview ? '本机课表演示' : '学生身份未认证' }}</text>
      <text class="summary">
        {{ session.bound ? (session.student === 'a' ? '同学甲 · 本机演示' : '同学乙 · 本机演示') : session.preview ? '使用虚构学生查看示例排课。' : campusAccount.studentWechatLifecycle ? '首次启用请核对姓名、学号和出生日期，设置密码并绑定当前微信。' : '首次登录可使用学号和学校发放的初始密码。' }}
      </text>
      <text v-if="campusAccount.identity" class="updated">已登录江粤校园 · 学号 {{ campusAccount.identity.maskedStudentNumber }}</text>
      <text v-if="session.bound && session.publicationTime" class="updated">演示数据更新于 {{ session.publicationTime }}</text>
      <text v-else-if="session.bound" class="updated">这位学生的本学期排课尚未发布。</text>
    </view>

    <button v-if="session.school && !campusAccount.identity && campusAccount.statusIssue" class="ny-button action" @click="campusAccount.refresh()">
      重新核实账号
    </button>
    <button v-if="campusAccount.timetableLoginAvailable && !session.school && !session.bound && !campusAccount.checking" class="ny-button action" @click="openCampusAccount()">
      {{ campusAccount.statusIssue ? '查看校园账号状态' : '登录江粤校园' }}
    </button>
    <button v-if="session.bound && session.timetableSource === 'published'" class="ny-button action" @click="openTable()">
      {{ from === 'return' ? '返回刚才的页面' : '查看我的课表' }}
    </button>
    <button v-else-if="session.preview && !session.bound" class="quiet" @click="showScenario = true">
      体验演示课表
    </button>
    <button v-if="!session.bound || session.timetableSource === 'pending'" class="ny-button-secondary action" @click="openTable(true)">
      查看本机课表
    </button>
    <button v-if="session.bound && session.timetableSource === 'pending' && from === 'return'" class="quiet" @click="openTable()">
      返回刚才的页面
    </button>

    <view v-if="session.preview && (session.bound || showScenario)" class="scenarios">
      <button class="toggle" :aria-expanded="showScenario" @click="showScenario = !showScenario">
        <text>{{ session.bound ? '演示情景' : '选择演示学生' }}</text>
        <text class="toggle-state">{{ showScenario ? '收起' : '展开' }}</text>
      </button>
      <view v-if="showScenario" class="scenario-body" :class="{ 'ny-enter': !reducedMotion }">
        <text class="hint">用虚构学生比较同班分组、排课发布和单日换馆。</text>
        <view class="choices">
          <button :class="{ selected: chosen === 'a' }" :aria-pressed="chosen === 'a'" @click="selectStudent('a')">
            同学甲 · 羽毛球
          </button>
          <button :class="{ selected: chosen === 'b' }" :aria-pressed="chosen === 'b'" @click="selectStudent('b')">
            同学乙 · 篮球
          </button>
        </view>
        <button v-if="!session.bound" class="ny-button action" @click="bind">
          确认使用{{ chosen === 'a' ? '同学甲' : '同学乙' }}演示
        </button>
        <template v-else>
          <text class="field-label">排课状态</text>
          <view class="choices">
            <button :class="{ selected: session.demoScheduleState === 'pending' }" :aria-pressed="session.demoScheduleState === 'pending'" @click="session.setDemoScheduleState('pending')">
              待同步
            </button>
            <button :class="{ selected: session.demoScheduleState === 'published' }" :aria-pressed="session.demoScheduleState === 'published'" @click="session.setDemoScheduleState('published')">
              已发布
            </button>
            <button v-if="session.student === 'a'" :class="{ selected: session.demoScheduleState === 'moved' }" :aria-pressed="session.demoScheduleState === 'moved'" @click="session.setDemoScheduleState('moved')">
              11 月 25 日换馆
            </button>
          </view>
          <button class="quiet" @click="viewExample">
            查看示例当天的课表
          </button>
        </template>
      </view>
    </view>
    <button v-if="session.preview && session.bound" class="quiet unbind" @click="unbind">
      解绑演示身份
    </button>
    <button v-if="session.school && campusAccount.identity" class="quiet unbind" :disabled="campusAccount.submitting" @click="unbindStudent">
      解除微信绑定
    </button>
  </view>
</template>

<style scoped>
.identity-page { box-sizing: border-box; max-width: 880rpx; min-height: 100vh; margin: auto; padding: 42rpx var(--ny-page-gutter) 64rpx; color: var(--ny-ink); }
.identity-page button::after { border: 0; }
.status-block { display: grid; gap: 12rpx; margin-bottom: 36rpx; }
.context, .summary, .updated, .hint { color: var(--ny-ink-secondary); font-size: 26rpx; }
.context, .updated { font-size: 24rpx; }
.status { font-size: 42rpx; font-weight: 650; }
.action { width: 100%; margin: 14rpx 0; }
.scenarios { margin-top: 40rpx; border-top: 1rpx solid var(--ny-line); }
.toggle, .quiet { min-height: 88rpx; margin: 0; padding: 12rpx 0; background: transparent; font-size: 28rpx; text-align: left; }
.toggle { display: flex; width: 100%; align-items: center; justify-content: space-between; color: var(--ny-ink); font-weight: 600; }
.toggle-state, .quiet { color: var(--ny-purple); }
.toggle-state { font-size: 24rpx; }
.scenario-body { padding: 2rpx 0 20rpx; }
.field-label { display: block; margin-top: 24rpx; font-size: 26rpx; font-weight: 600; }
.choices { display: flex; flex-wrap: wrap; gap: 12rpx; margin: 15rpx 0; }
.choices button { min-height: 76rpx; margin: 0; padding: 16rpx 20rpx; border: 1rpx solid var(--ny-line); border-radius: 10rpx; background: var(--ny-surface); color: var(--ny-ink); font-size: 25rpx; line-height: 1.6; }
.scenario-body.ny-enter .choices button { transition: background-color var(--ny-motion-fast, 100ms), border-color var(--ny-motion-fast, 100ms); }
@media (prefers-reduced-motion: reduce) {
  .scenario-body.ny-enter .choices button { transition: none; }
}
.choices button.selected { border-color: var(--ny-purple); background: var(--ny-surface-tint); color: var(--ny-purple-deep); font-weight: 650; }
.unbind { margin-top: 28rpx; color: var(--ny-ink-secondary); font-size: 25rpx; }
</style>
