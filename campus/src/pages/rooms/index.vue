<script setup lang="ts">
import type { RoomQuery } from './room-data'
import { onHide, onLoad, onShow, onUnload } from '@dcloudio/uni-app'
import { computed, ref, watch } from 'vue'
import CampusState from '../../components/CampusState.vue'
import { saveActivityChoice, validDraft } from '../../utils/activity-choice'
import { approvedSnapshot, officialRoomRows } from '../../utils/availability-public'
import { reducedMotion } from '../../utils/motion'
import { buildings, defaultRoomQuery, roomQueryIssue, roomQueryStep, sampleCheckedAt, sampleDate, sampleRoomResults } from './room-data'

const sample = ref(false)
const schoolData = approvedSnapshot()
const checkedAt = ref(Date.now())
const initial = defaultRoomQuery(checkedAt.value)
const date = ref(initial.date)
const start = ref(initial.start)
const end = ref(initial.end)
const buildingList = computed(() => sample.value ? buildings : ['全部楼栋', ...new Set(schoolData?.rooms.map(r => r.building) || [])])
const building = ref(buildings[0])
const draft = ref('')
const fromAvailability = ref(false)
const hasQuery = ref(false)
const locked = ref(false)
const query = computed(() => ({ date: date.value, start: start.value, end: end.value }))
const issue = computed(() => roomQueryIssue(query.value))
const states = { busy: 'occupied', unknown: 'unknown', clear: 'available', closed: 'closed' } as const
const validityBoundaries = schoolData ? [Date.parse(schoolData.verifiedAt), Date.parse(schoolData.validUntil)] : []
let visible = false
let clockTimer: ReturnType<typeof setTimeout> | undefined
let schoolQueryBeforeSample: { query: RoomQuery, building: string, explicit: boolean } | undefined

function officialRows() {
  if (!schoolData || issue.value)
    return []
  return officialRoomRows(schoolData, date.value, start.value, end.value, checkedAt.value)
    .filter(r => building.value === buildings[0] || building.value === r.building)
    .map(r => ({ id: r.id, name: r.name, status: states[r.state], selfStudy: r.selfStudy, detail: `${r.building} · ${r.selfStudy ? '整段未见占用' : r.reason}` }))
}
const rows = computed(() => sample.value ? sampleRoomResults(query.value, building.value) : officialRows())
const showResultChange = ref(false)
watch([date, start, end, building], () => {
  showResultChange.value = !reducedMotion.value && !issue.value
})
const labels = { available: '整段未见占用', occupied: '已占用', unknown: '资料不足', closed: '未开放' }

function setQuery(value: RoomQuery) {
  date.value = value.date
  start.value = value.start
  end.value = value.end
}

function stopClock() {
  clearTimeout(clockTimer)
  clockTimer = undefined
}

function refreshClock() {
  stopClock()
  const now = Date.now()
  checkedAt.value = now
  if (!visible || sample.value)
    return
  if (!hasQuery.value)
    setQuery(defaultRoomQuery(now))
  if (!schoolData)
    return
  const nextQuery = hasQuery.value ? Infinity : (Math.floor(now / roomQueryStep) + 1) * roomQueryStep
  const nextValidity = Math.min(...validityBoundaries.filter(boundary => boundary > now))
  const deadline = Math.min(nextQuery, nextValidity)
  if (Number.isFinite(deadline))
    clockTimer = setTimeout(refreshClock, Math.min(deadline - now, 2_147_483_647))
}

function changeQuery(field: keyof RoomQuery, value: string) {
  if (locked.value)
    return
  hasQuery.value = true
  setQuery({ ...query.value, [field]: value })
  refreshClock()
}

onLoad((params) => {
  hasQuery.value = ['date', 'start', 'end'].some(key => typeof params?.[key] === 'string')
  if (typeof params?.date === 'string')
    date.value = params.date
  if (typeof params?.start === 'string')
    start.value = params.start
  if (typeof params?.end === 'string')
    end.value = params.end
  if (validDraft(params?.draft))
    draft.value = params.draft
  fromAvailability.value = params?.from === 'availability'
  locked.value = hasQuery.value && (!!draft.value || fromAvailability.value)
  if (params?.sample === '1')
    showSample()
})
onShow(() => {
  visible = true
  refreshClock()
})
function leavePage() {
  visible = false
  stopClock()
}
onHide(leavePage)
onUnload(leavePage)

function showSample() {
  if (sample.value)
    return
  schoolQueryBeforeSample = { query: query.value, building: building.value, explicit: hasQuery.value }
  sample.value = true
  if (!hasQuery.value)
    setQuery({ date: sampleDate, start: '14:00', end: '15:00' })
  building.value = buildings[0]
  refreshClock()
}

function exitSample() {
  sample.value = false
  if (schoolQueryBeforeSample) {
    setQuery(schoolQueryBeforeSample.query)
    hasQuery.value = schoolQueryBeforeSample.explicit
    building.value = schoolQueryBeforeSample.building
    schoolQueryBeforeSample = undefined
  }
  refreshClock()
}
function backToTime() {
  uni.navigateBack()
}

function chooseRoom(id: string) {
  checkedAt.value = Date.now()
  const room = rows.value.find(row => row.id === id && row.status === 'available')
  if (!room || !draft.value)
    return
  const official = !sample.value && schoolData?.rooms.find(r => r.id === id)
  const name = official ? [schoolData?.campus, official.building, official.name].join(' · ') : room.name
  try {
    saveActivityChoice(draft.value, { ...query.value, room: { id: room.id, name }, sample: sample.value })
  }
  catch {
    uni.showToast({ title: '未能保存地点，请重试', icon: 'none' })
    return
  }
  uni.navigateBack({ delta: fromAvailability.value ? 2 : 1 })
}

function changeBuilding(event: { detail: { value: number | string } }) {
  building.value = buildingList.value[Number(event.detail.value)] ?? buildings[0]
}
</script>

<template>
  <view class="room-page" :class="{ 'motion-on': !reducedMotion }">
    <CampusState v-if="!sample && !schoolData?.rooms.length" title="学校教室占用资料尚未接入" description="开放后可按日期和时段查询教室。" icon="location">
      <button class="ny-button-secondary" @click="showSample">
        查看本机示例
      </button>
    </CampusState>
    <template v-else>
      <view v-if="sample" class="sample-bar">
        <text>本机示例</text>
        <button class="text-action" @click="exitSample">
          退出示例
        </button>
      </view>
      <text v-else-if="schoolData" class="sample-bar">{{ schoolData.campus }} · {{ schoolData.source }}</text>
      <view class="controls">
        <picker mode="date" :value="date" :disabled="locked" @change="changeQuery('date', $event.detail.value)">
          <view class="field">
            <text>日期</text><text class="value">{{ date }}</text>
          </view>
        </picker>
        <view class="times">
          <picker mode="time" :value="start" :disabled="locked" @change="changeQuery('start', $event.detail.value)">
            <view class="field">
              <text>开始</text><text class="value">{{ start }}</text>
            </view>
          </picker>
          <picker mode="time" :value="end" :disabled="locked" @change="changeQuery('end', $event.detail.value)">
            <view class="field">
              <text>结束</text><text class="value">{{ end }}</text>
            </view>
          </picker>
        </view>
        <picker :range="buildingList" :value="buildingList.indexOf(building)" @change="changeBuilding">
          <view class="field">
            <text>楼栋</text><text class="value">{{ building }}</text>
          </view>
        </picker>
      </view>
      <CampusState v-if="issue" title="请调整查询条件" :description="issue" />
      <view v-else class="results">
        <view class="section-title" :class="{ 'study-reveal': showResultChange }" @animationend="showResultChange = false">
          <text>教室占用情况</text>
        </view>
        <text v-if="sample" class="note">示例资料核对时间 {{ sampleCheckedAt }}</text>
        <text v-else-if="schoolData" class="note">核对 {{ schoolData.verifiedAt }} · 有效至 {{ schoolData.validUntil }}</text>
        <text v-if="sample && date !== sampleDate" class="note">本机示例只覆盖 {{ sampleDate }}，没有所选日期的教室资料。</text>
        <view v-for="room in rows" :key="room.id" class="room-row">
          <view class="row-heading">
            <text class="room-name">{{ room.name }}</text>
            <text class="status" :class="room.status">{{ room.selfStudy ? '开放自习' : labels[room.status] }}</text>
          </view>
          <text class="detail">{{ room.detail }}</text>
          <button v-if="draft && room.status === 'available'" class="text-action" @click="chooseRoom(room.id)">
            带回活动草稿
          </button>
        </view>
        <text class="note borrowing">{{ sample ? '示例仅供选择草稿地点。' : '借用办理方式待学校确认。' }}活动草稿不会占用教室。</text>
      </view>
    </template>
    <button v-if="locked" class="ny-button-secondary" @click="backToTime">
      返回调整时段
    </button>
  </view>
</template>

<style scoped src="../timetable/section-motion.css"></style>

<style scoped>
.room-page { min-height: 100vh; padding-bottom: calc(48rpx + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
.sample-bar, .field, .row-heading { display: flex; align-items: center; justify-content: space-between; gap: 16rpx; }
.sample-bar { padding: 0 36rpx; background: var(--ny-surface-tint); color: var(--ny-purple); font-size: 25rpx; font-weight: 600; }
.text-action { display: flex; min-height: 44px; align-items: center; justify-content: center; margin: 0; padding: 10rpx 0; border: 0; background: transparent; color: var(--ny-purple); font-size: 25rpx; line-height: 2; }
.text-action::after { border: 0; }
.controls, .results { padding: 12rpx 36rpx 24rpx; background: var(--ny-surface); }
.field { min-height: 44px; border-bottom: 1rpx solid var(--ny-line); color: var(--ny-ink-secondary); font-size: 25rpx; }
.value { color: var(--ny-ink); font-size: 15px; font-variant-numeric: tabular-nums; }
.times { display: grid; grid-template-columns: 1fr 1fr; column-gap: 36rpx; }
.room-page > .ny-button-secondary { margin: 16px; }
.results { margin-top: 20rpx; padding-top: 30rpx; min-height: 200px; }
.section-title, .room-name { color: var(--ny-ink); font-weight: 650; }
.section-title { font-size: 32rpx; }
.note, .detail { display: block; margin-top: 8rpx; color: var(--ny-ink-secondary); font-size: 24rpx; line-height: 1.6; }
.room-row { padding: 24rpx 0; border-bottom: 1rpx solid var(--ny-line); }
.room-row .text-action { margin-right: auto; }
.room-name { font-size: 29rpx; }
.status { flex-shrink: 0; color: var(--ny-ink-secondary); font-size: 23rpx; }
.available { color: var(--ny-success); }
.occupied { color: var(--ny-purple); }
.borrowing { margin: 22rpx 0 0; }
</style>
