<script setup lang="ts">
import type { SparkCohort } from './spark-days'
import { onHide, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, ref, watch } from 'vue'
import CampusState from '../../components/CampusState.vue'
import YouTiaoMark from '../../components/YouTiaoMark.vue'
import { reducedMotion } from '../../utils/motion'
import { useAcademicSession } from './session'
import { getWornTitleForPreview, nextShanghaiMidnight, readSparkDays, recordSparkDay, saveWornSpark, shanghaiDay, SparkReadError, sparkStats, sparkStorage, sparkTitle, sparkTitleState, sparkWeek } from './spark-days'

const session = useAcademicSession()
const cohort = computed<SparkCohort>(() => session.preview && session.bound ? 'first' : 'unknown')
const days = ref<number[]>([])
const today = ref(shanghaiDay(Date.now()))
const readError = ref(false)
const writeError = ref(false)
const worn = ref(false)
const wearReadError = ref(false)
const wearError = ref('')
const justEarned = ref(false)
const renewing = ref(false)
const week = computed(() => sparkWeek(today.value, days.value))
const stats = computed(() => sparkStats(days.value, today.value))
const titleState = computed(() => sparkTitleState(cohort.value, stats.value.firstThirtyDay))
const earnedDate = computed(() => {
  const day = stats.value.firstThirtyDay
  return day === undefined ? '' : new Date(day * 86400000).toISOString().slice(0, 10)
})
const status = computed(() => {
  switch (titleState.value) {
    case 'unverified': return '待核实届别'
    case 'ineligible': return '限首届学生'
    case 'in-progress': return '签到中'
  }
  return worn.value ? '佩戴中' : '已获得'
})
let timer: ReturnType<typeof setTimeout> | undefined
let renewalTimer: ReturnType<typeof setTimeout> | undefined

function stopRenewal() {
  clearTimeout(renewalTimer)
  renewalTimer = undefined
  renewing.value = false
}

function stopTimer() {
  clearTimeout(timer)
  timer = undefined
}
function leavePage() {
  stopTimer()
  stopRenewal()
}
function syncDay() {
  stopTimer()
  const now = Date.now()
  const currentDay = shanghaiDay(now)
  if (today.value !== currentDay) {
    justEarned.value = false
    stopRenewal()
  }
  today.value = currentDay
  timer = setTimeout(() => {
    syncDay()
    reloadRecord()
  }, nextShanghaiMidnight(now) - now + 30)
}
function reloadWear() {
  worn.value = false
  wearReadError.value = false
  wearError.value = ''
  if (!session.preview || titleState.value !== 'earned')
    return
  try {
    worn.value = getWornTitleForPreview(sparkStorage, today.value, cohort.value, session.demoActor)
  }
  catch {
    wearReadError.value = true
    wearError.value = '无法读取佩戴状态，请重试。'
  }
}
function reloadRecord() {
  if (!session.preview)
    return
  try {
    days.value = readSparkDays(sparkStorage, session.demoActor)
    readError.value = false
    writeError.value = false
    reloadWear()
  }
  catch {
    days.value = []
    readError.value = true
    worn.value = false
  }
}
function toggleWear() {
  if (!session.preview || readError.value || wearReadError.value || titleState.value !== 'earned')
    return
  try {
    worn.value = saveWornSpark(sparkStorage, !worn.value, shanghaiDay(Date.now()), cohort.value, session.demoActor)
    wearError.value = ''
  }
  catch (error) {
    if (error instanceof SparkReadError) {
      worn.value = false
      wearReadError.value = true
      wearError.value = '无法读取本机记录，请重试。'
    }
    else {
      wearError.value = '佩戴状态未保存，请重试。'
    }
  }
}
function openIdentity() {
  uni.navigateTo({ url: '/pages/academic/identity?from=return' })
}
function checkIn() {
  if (!session.preview || readError.value)
    return
  syncDay()
  try {
    const result = recordSparkDay(sparkStorage, today.value, session.demoActor)
    days.value = result.days
    writeError.value = false
    if (!result.added) {
      reloadWear()
      return
    }
    renewing.value = true
    renewalTimer = setTimeout(stopRenewal, 840)
    if (titleState.value === 'earned' && stats.value.firstThirtyDay === today.value) {
      justEarned.value = true
      reloadWear()
    }
  }
  catch (error) {
    if (error instanceof SparkReadError)
      readError.value = true
    else
      writeError.value = true
  }
}
watch(() => session.student, () => {
  justEarned.value = false
  stopRenewal()
  reloadRecord()
})
onShow(() => {
  if (session.preview) {
    justEarned.value = false
    syncDay()
    reloadRecord()
  }
})
onHide(leavePage)
onUnload(leavePage)
</script>

<template>
  <view class="spark-page">
    <view class="title-card">
      <view class="title-heading">
        <view class="title-copy">
          <text class="source">{{ session.preview ? (session.bound ? '本机演示 · 首届学生' : '本机签到演示') : '校园纪念称号' }}</text>
          <text class="title-name">{{ sparkTitle.name }}</text>
        </view>
        <YouTiaoMark size="110rpx" decorative />
      </view>
      <text class="title-rule">{{ sparkTitle.rule }}</text>
      <template v-if="session.preview && !readError">
        <view class="title-footer">
          <view class="status-copy">
            <text class="status">{{ status }}</text>
            <text v-if="titleState === 'earned'" class="detail">{{ earnedDate }} 首次连续满 30 天</text>
          </view>
          <button v-if="titleState === 'unverified'" class="card-action" @click="openIdentity">
            体验身份绑定
          </button>
          <button v-if="titleState === 'earned' && !wearReadError" class="card-action" @click="toggleWear">
            {{ worn ? '摘下称号' : '佩戴称号' }}
          </button>
          <button v-if="wearReadError && titleState === 'earned'" class="card-action" @click="reloadRecord">
            重新读取
          </button>
        </view>
        <text v-if="wearError && titleState === 'earned'" class="card-feedback" role="alert">{{ wearError }}</text>
      </template>
    </view>
    <CampusState v-if="!session.preview" title="校园签到暂未开放" description="学校届别核实和正式签到开放后，可在这里获得称号。" />
    <CampusState v-else-if="readError" tone="error" title="无法读取本机签到记录" description="原记录已保留，请重新读取后再签到。">
      <button class="ny-button-secondary" @click="reloadRecord">
        重新读取
      </button>
    </CampusState>
    <template v-else>
      <view class="section">
        <view class="section-heading">
          <text class="section-title">连续签到</text>
          <text class="section-meta">累计 {{ stats.total }} 天</text>
        </view>
        <view class="streak-line">
          <view class="run">
            <text class="numeral">{{ stats.current }}</text><text class="unit">天</text>
          </view>
          <view class="hearth" :class="{ lit: stats.litToday, renewing: renewing && !reducedMotion }" aria-hidden="true">
            <view class="glow" />
            <view class="fire">
              <view class="flame" />
              <view class="core" />
            </view>
            <view class="cinders">
              <view class="cinder cinder-left" />
              <view class="cinder cinder-middle" />
              <view class="cinder cinder-right" />
            </view>
          </view>
        </view>
        <view v-if="titleState === 'in-progress'" class="progress-track" :aria-label="`连续签到进度，${stats.current} 天，共 30 天`">
          <view class="progress-fill" :style="{ width: `${stats.current / sparkTitle.days * 100}%` }" />
        </view>
        <text v-if="titleState === 'in-progress'" class="distance">再连续签到 {{ sparkTitle.days - stats.current }} 天可获得称号</text>
        <button class="ny-button check-in" :disabled="stats.litToday" @click="checkIn">
          {{ stats.litToday ? '今日已签到' : writeError ? '重新签到' : '今日签到' }}
        </button>
        <text v-if="writeError" class="save-error" role="alert">本机保存失败，请重试。</text>
        <text v-if="justEarned && titleState === 'earned'" class="earned-feedback" role="status">已获得「{{ sparkTitle.name }}」，可以佩戴了。</text>
      </view>
      <view class="section">
        <view class="section-heading">
          <text class="section-title">本周签到</text>
          <text class="section-meta">{{ week[0].month }}/{{ week[0].date }} — {{ week[6].month }}/{{ week[6].date }}</text>
        </view>
        <view class="week-strip">
          <view v-for="slot in week" :key="slot.day" class="day" :class="{ current: slot.day === today, marked: slot.marked }" :aria-label="`周${slot.label}，${slot.date}日，${slot.day > today ? '尚未到来' : slot.marked ? '已签到' : '未签到'}`">
            <text class="day-label">{{ slot.day === today ? '今天' : slot.label }}</text>
            <view class="date-dot">
              <text>{{ slot.date }}</text>
            </view>
            <view class="day-mark" />
          </view>
        </view>
      </view>
    </template>
  </view>
</template>

<style scoped>
.spark-page { box-sizing: border-box; max-width: 880rpx; min-height: 100vh; margin: 0 auto; padding: 28rpx var(--ny-page-gutter) 64rpx; background: var(--ny-paper); color: var(--ny-ink); }
.spark-page button::after { border: 0; }
.title-card { padding: 30rpx; border-radius: 17rpx; background: #412e50; color: #fff8ef; }
.title-heading, .title-footer, .section-heading { display: flex; align-items: center; justify-content: space-between; gap: 20rpx; }
.title-copy, .status-copy { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; }
.source { color: #e5d6e9; font-size: 23rpx; }
.title-name { margin-top: 8rpx; font-size: 48rpx; line-height: 1.25; font-weight: 700; }
.title-rule { display: block; margin-top: 17rpx; color: #f4e7ed; font-size: 26rpx; line-height: 1.6; }
.title-footer { min-height: 64rpx; margin-top: 23rpx; padding-top: 17rpx; border-top: 1px solid #715d7d; }
.status { font-size: 26rpx; font-weight: 650; color: #ffdf9d; }
.detail, .card-feedback { display: block; margin-top: 6rpx; color: #efe4ec; font-size: 23rpx; line-height: 1.5; }
.card-action { display: inline-flex; flex: none; align-items: center; justify-content: center; margin: 0; min-height: 76rpx; padding: 8rpx 20rpx; border-radius: 10rpx; background: #fff0d4; color: #49315a; font-size: 25rpx; font-weight: 620; line-height: 1.45; }
.section { margin-top: 36rpx; }
.section-title { font-size: 31rpx; font-weight: 680; }
.section-meta, .day-label, .distance { color: var(--ny-ink-secondary); font-size: 24rpx; }
.streak-line { display: flex; align-items: center; justify-content: space-between; margin-top: 8rpx; }
.run { display: flex; align-items: baseline; gap: 10rpx; }
.hearth { position: relative; flex: none; width: 96rpx; height: 88rpx; pointer-events: none; }
.glow { position: absolute; left: 6rpx; bottom: 1rpx; width: 84rpx; height: 72rpx; border-radius: 50%; background: radial-gradient(ellipse at center, #ffb65675, #ffde9b00 70%); opacity: .18; }
.fire { position: absolute; left: 21rpx; bottom: 10rpx; width: 54rpx; height: 60rpx; transform: scale(.68, .32); transform-origin: 50% 100%; }
.flame, .core { position: absolute; bottom: 2rpx; border-radius: 68% 9% 61% 54%; transform: rotate(-39deg); }
.flame { left: 8rpx; width: 41rpx; height: 50rpx; background: #99503d; }
.core { left: 17rpx; width: 23rpx; height: 30rpx; background: #e59055; }
.lit .glow { opacity: .76; }
.lit .fire { transform: scale(1); }
.lit .flame { background: linear-gradient(155deg, #fa9b42 10%, #e96735 80%); }
.lit .core { background: linear-gradient(160deg, #fff2ae, #ffc064); }
.cinders { position: absolute; inset: 0; }
.cinder { position: absolute; bottom: 43rpx; left: 46rpx; width: 6rpx; height: 10rpx; border-radius: 70% 28%; background: #e98639; opacity: 0; }
.cinder-middle { bottom: 46rpx; width: 5rpx; height: 8rpx; background: #f4ae43; }
.renewing .fire { animation: spark-ignite 760ms cubic-bezier(.22,.68,.32,1) both; }
.renewing .glow { animation: spark-glow 800ms ease-out both; }
.renewing .cinder-left { animation: spark-left 540ms 190ms ease-out both; }
.renewing .cinder-middle { animation: spark-up 560ms 240ms ease-out both; }
.renewing .cinder-right { animation: spark-right 520ms 205ms ease-out both; }
@keyframes spark-ignite {
  0% { transform: scale(.68,.32); }
  20% { transform: scale(.82,.54); }
  53% { transform: scale(.98,1.14) rotate(3deg); }
  79% { transform: scale(1.035,.96) rotate(-2deg); }
  100% { transform: scale(1); }
}
@keyframes spark-glow {
  0% { opacity: .18; transform: scale(.68); }
  52% { opacity: 1; transform: scale(1.12); }
  100% { opacity: .76; transform: scale(1); }
}
@keyframes spark-left {
  0% { opacity: 0; transform: translate(-5rpx,0) rotate(-22deg); }
  24% { opacity: 1; }
  100% { opacity: 0; transform: translate(-26rpx,-29rpx) rotate(-45deg) scale(.52); }
}
@keyframes spark-up {
  0% { opacity: 0; transform: translate(0,0); }
  24% { opacity: 1; }
  100% { opacity: 0; transform: translate(6rpx,-36rpx) rotate(15deg) scale(.5); }
}
@keyframes spark-right {
  0% { opacity: 0; transform: translate(6rpx,0) rotate(18deg); }
  24% { opacity: 1; }
  100% { opacity: 0; transform: translate(30rpx,-23rpx) rotate(45deg) scale(.55); }
}
@media (prefers-reduced-motion: reduce) {
  .renewing .fire, .renewing .glow, .renewing .cinder { animation: none; }
}
.numeral { font-size: 75rpx; font-weight: 700; line-height: 1.15; }
.unit { font-size: 28rpx; }
.progress-track { height: 10rpx; margin: 15rpx 0 10rpx; overflow: hidden; border-radius: 10rpx; background: var(--ny-surface-tint); }
.progress-fill { height: 100%; border-radius: inherit; background: var(--ny-purple); }
.distance { display: block; }
.check-in { margin-top: 20rpx; }
.check-in[disabled] { opacity: 1; background: var(--ny-surface-tint); color: var(--ny-purple); }
.save-error, .earned-feedback { display: block; margin-top: 12rpx; color: var(--ny-danger); font-size: 24rpx; }
.earned-feedback { color: var(--ny-purple); }
.week-strip { display: flex; padding: 20rpx 0 14rpx; margin-top: 15rpx; border-block: 1px solid var(--ny-line); }
.day { display: flex; flex: 1; flex-direction: column; align-items: center; }
.date-dot { display: flex; align-items: center; justify-content: center; width: 54rpx; height: 54rpx; margin-top: 9rpx; border: 2rpx solid transparent; border-radius: 50%; font-weight: 600; }
.current .date-dot { border-color: var(--ny-purple); color: var(--ny-purple); }
.marked .date-dot { background: #f8d197; border-color: #f8d197; color: #422b23; }
.day-mark { width: 8rpx; height: 8rpx; margin-top: 6rpx; border-radius: 50%; }
.marked .day-mark { background: var(--ny-warning); }
</style>
