<script setup lang="ts">
import type { HomeLayout } from '../stores/home-preferences'
import type { CommunityPost } from '../types/community'
import { onHide, onReady, onShareAppMessage, onShareTimeline, onShow, onUnload } from '@dcloudio/uni-app'
import WdIcon from '@wot-ui/ui/components/wd-icon/wd-icon.vue'
import { computed, reactive, ref, watch, watchEffect } from 'vue'
import CampusBrand from '../components/CampusBrand.vue'
import CampusState from '../components/CampusState.vue'
import FloatingAssistant from '../components/FloatingAssistant.vue'
import HomeLayoutEditor from '../components/HomeLayoutEditor.vue'
import HomeQuickTools from '../components/HomeQuickTools.vue'
import RecentAffairs from '../components/RecentAffairs.vue'
import { appVersionStamp } from '../data/app-version'
import { SECTION_TIMES } from '../data/timetable'
import { historicalPost } from '../repositories/community/local-feed'
import { confirmedAgendaStorageKey, readUpcomingPersonal } from '../services/agenda/local-book'
import { useAcademicSession } from '../stores/academic-preview-session'
import { useCampusAccount } from '../stores/campus-account'
import { useCommunityStore } from '../stores/community'
import { campusQueryPage, homeToolOrder, isCampusAssistantEnabled, useHomePreferences } from '../stores/home-preferences'
import { useMessagesStore } from '../stores/messages'
import { useTimetableStore } from '../stores/timetable'
import { academicSettings, schoolClock } from '../utils/academic-timetable'
import { dateKey } from '../utils/calendar'
import { formatCommunityTime, sortPosts, typeLabel } from '../utils/community'
import { useCommunityFeedPage } from '../utils/community-feed-page'
import { LatestRequest } from '../utils/latest-request'
import { reducedMotion } from '../utils/motion'
import { CAMPUS_SHARE_COVER } from '../utils/share'
import { readSparkDays, recordSparkDay, shanghaiDay, sparkStats, sparkStorage } from '../utils/spark-days'
import { dateStamp, homeCourseView, scheduleForDate, scheduleNotice, teachingWeek } from '../utils/timetable'

const prefs = useHomePreferences()
const homeVisits = ref(0)
const enabledAssistant = isCampusAssistantEnabled()
const editMode = ref<'home' | 'edit' | 'preview'>('home')
const draft = ref<HomeLayout>()
let originalToolOrder: string | undefined
const layout = computed(() => editMode.value === 'preview' && draft.value ? draft.value : prefs.preferences)
const showFloating = computed(() => enabledAssistant && (layout.value.floating ?? prefs.preferences.floating))
const visibleSections = computed(() => layout.value.sections.filter(section => !layout.value.hidden.includes(section)))
function editHome() {
  if (editMode.value !== 'preview') {
    draft.value = prefs.preferences
    originalToolOrder = homeToolOrder(prefs.preferences.tools)
  }
  editMode.value = 'edit'
  uni.pageScrollTo({ scrollTop: 0, duration: 0 })
}
function showPreview(value: HomeLayout) {
  draft.value = value
  editMode.value = 'preview'
  refreshVisiblePosts()
  uni.pageScrollTo({ scrollTop: 0, duration: 0 })
}
function saveLayout(value: HomeLayout) {
  const result = prefs.saveEditedLayout(value, originalToolOrder)
  if (result === 'saved') {
    closeEditor()
    uni.pageScrollTo({ scrollTop: 0, duration: 0 })
    uni.showToast({ title: '首页已保存', icon: 'success' })
  }
  else if (result === 'conflict') {
    draft.value = { ...value, tools: [...prefs.preferences.tools] }
    originalToolOrder = homeToolOrder(prefs.preferences.tools)
    editMode.value = 'edit'
    uni.pageScrollTo({ scrollTop: 0, duration: 0 })
    uni.showModal({ title: '请确认首页工具', content: prefs.error, showCancel: false })
  }
  else if (editMode.value === 'preview') {
    uni.showToast({ title: prefs.error, icon: 'none' })
  }
}
function closeEditor() {
  draft.value = undefined
  originalToolOrder = undefined
  editMode.value = 'home'
  refreshVisiblePosts()
}
const community = useCommunityStore()
const messages = useMessagesStore()
const homeReady = ref(false)
onReady(() => {
  messages.syncBadge()
  homeReady.value = true
})
const timetable = useTimetableStore()
const now = ref(new Date())
const academic = useAcademicSession()
const sparkToday = computed(() => shanghaiDay(now.value.getTime()))
const sparkRefresh = ref(0)
const sparkError = ref(false)
const sparkEffect = ref(false)
const sparkMotion = ['spark-hop', 'spark-sway', 'spark-double', 'spark-stretch', 'spark-turn'] as const
const sparkSummary = computed(() => {
  if (!academic.preview || !homeVisits.value)
    return
  // Re-read on return from the existing check-in page, actor changes and successful writes.
  void sparkRefresh.value
  try {
    return sparkStats(readSparkDays(sparkStorage, academic.demoActor), sparkToday.value)
  }
  catch {
    return undefined
  }
})
function lightHomeSpark() {
  if (!academic.preview || !sparkSummary.value || sparkSummary.value.litToday)
    return
  try {
    const result = recordSparkDay(sparkStorage, shanghaiDay(Date.now()), academic.demoActor)
    sparkRefresh.value++
    sparkError.value = false
    sparkEffect.value = result.added
  }
  catch {
    sparkError.value = true
  }
}
watch([() => academic.demoActor, sparkToday], () => {
  sparkEffect.value = false
  sparkError.value = false
})
const account = useCampusAccount()
const offerTimetableLogin = account.timetableLoginAvailable
const loginGuideKey = 'jiangyue:home-login-guide:version:v1'
const loginGuideVersion = account.studentWechatLifecycle ? `${appVersionStamp}:student-wechat-v1` : appVersionStamp
const homeActive = ref(false)
const accountChecked = ref(false)
const loginGuideVisible = ref(false)
let checkedGuideVersion = false

watchEffect(() => {
  if (account.identity)
    loginGuideVisible.value = false
  if (!offerTimetableLogin || checkedGuideVersion || !homeActive.value || !homeReady.value || !accountChecked.value
    || account.checking || account.submitting || account.statusIssue || editMode.value !== 'home') {
    return
  }

  checkedGuideVersion = true
  try {
    if (uni.getStorageSync(loginGuideKey) === loginGuideVersion)
      return
    // Count the first confirmed visit in this version, including already signed-in users.
    uni.setStorageSync(loginGuideKey, loginGuideVersion)
    loginGuideVisible.value = !account.identity
  }
  catch {
    // Without a persisted marker the same invitation could repeat on each launch.
  }
})

function dismissLoginGuide() {
  loginGuideVisible.value = false
}
function openLoginGuide() {
  dismissLoginGuide()
  open('/pages/account/index')
}

const agendaToday = computed(() => dateKey(schoolClock(now.value)))
const agendaScope = computed(() => {
  if (!homeReady.value || !homeActive.value || !accountChecked.value || editMode.value === 'edit'
    || !visibleSections.value.includes('agenda')) {
    return ''
  }
  return confirmedAgendaStorageKey(community, academic, account)
})
const upcomingAgenda = ref<ReturnType<typeof readUpcomingPersonal>>()
watch([agendaScope, agendaToday, () => community.accountRevision, () => academic.bindingGeneration], ([scope, today], _, onCleanup) => {
  upcomingAgenda.value = undefined
  if (!scope)
    return
  // Defer local storage until after initial rendering and synchronous account updates.
  const timer = setTimeout(() => {
    try {
      upcomingAgenda.value = readUpcomingPersonal(scope, today)
    }
    catch {
      // The agenda page retains the original records and handles read errors.
    }
  }, 0)
  onCleanup(() => clearTimeout(timer))
}, { flush: 'sync' })
const agendaTime = computed(() => {
  const item = upcomingAgenda.value
  if (!item)
    return ''
  const [year, month, day] = item.date.split('-')
  const yearText = year === agendaToday.value.slice(0, 4) ? '' : `${year}年`
  const label = item.date === agendaToday.value ? '今天' : `${yearText}${Number(month)}月${Number(day)}日`
  return `${label} ${item.time || '全天'}`
})

const personal = computed(() => academic.timetableSource !== 'legacy')
const pageToday = computed(() => personal.value ? schoolClock(now.value) : now.value)
const personalToday = computed(() => academic.lessonsForDay(pageToday.value))
const personalNext = computed(() => personal.value ? academic.nextLesson(now.value) : undefined)
const homeLimit = 3
const latest = community.feedV2Enabled
  ? useCommunityFeedPage(community, () => ({ view: 'latest', limit: homeLimit }), { cachePosts: false })
  : undefined
const legacyRecent = reactive({ items: [] as CommunityPost[], loading: false, error: '' })
const recentRequest = new LatestRequest()
const feed = computed(() => latest?.state ?? legacyRecent)
const recentPosts = computed(() => {
  if (community.storageIssue || community.ownDataBusy)
    return []
  const posts = latest ? [...latest.state.pinned, ...latest.state.items] : feed.value.items
  return posts.filter(post => !historicalPost(post, now.value.getTime())).slice(0, homeLimit)
})
// A visit may start in the layout editor. Read once when posts become visible.
let postsDue = true
function refreshVisiblePosts() {
  if (!homeActive.value || editMode.value === 'edit' || !visibleSections.value.includes('posts')) {
    postsDue = true
    return
  }
  if (postsDue) {
    postsDue = false
    void refreshRecentPosts()
  }
}
function resetRecentRead() {
  recentRequest.begin()
  legacyRecent.loading = false
}
watch(() => community.accountRevision, () => {
  resetRecentRead()
  legacyRecent.items = []
  legacyRecent.error = ''
}, { flush: 'sync' })
async function refreshRecentPosts() {
  if (latest)
    return latest.refresh()
  if (legacyRecent.loading)
    return
  const request = recentRequest.begin()
  legacyRecent.items = []
  legacyRecent.loading = true
  legacyRecent.error = ''
  try {
    const rows = await community.fetchHomeRecentPosts(homeLimit, now.value.getTime(), () => recentRequest.isCurrent(request))
    if (recentRequest.isCurrent(request))
      legacyRecent.items = sortPosts(rows)
  }
  catch (error) {
    if (recentRequest.isCurrent(request))
      legacyRecent.error = error instanceof Error ? error.message : '校园动态暂未加载'
  }
  finally {
    if (recentRequest.isCurrent(request))
      legacyRecent.loading = false
  }
}
const week = computed(() => teachingWeek(pageToday.value, personal.value ? academicSettings.semesterStartDate : timetable.settings.semesterStartDate))
const todaySchedule = computed(() => scheduleForDate(now.value, timetable.settings))
const todayNotice = computed(() => scheduleNotice(todaySchedule.value))
const ordinaryClassesPaused = computed(() => ['exam', 'no-class'].includes(todaySchedule.value.kind))
const todayCourses = computed(() => timetable.settings.setupCompleted && !timetable.storageIssue
  ? timetable.coursesOnDate(now.value)
  : [])
const courseState = computed(() => !personal.value && timetable.settings.setupCompleted && !timetable.storageIssue ? timetable.getNextCourse(now.value) : undefined)
const needsCourseSetup = computed(() => !personal.value && !timetable.storageIssue && timetable.isBundledSemester && !timetable.settings.setupCompleted)
const nextClass = computed(() => {
  if (personal.value) {
    const pending = academic.timetableSource === 'pending'
    return {
      title: pending ? academic.unavailableTitle : personalToday.value.schedule.kind === 'outside-term' ? '当前不在本学期' : personalToday.value.blocks.length ? '今天的课程已结束' : '今天没有排课',
      subtitle: pending ? academic.unavailableDetail : '查看本学期的个人课表',
    }
  }
  if (timetable.storageIssue)
    return { title: '课表需要处理', subtitle: '原有课程已保留，进入课表重试读取。', time: '', name: '', room: '', reminder: '处理课表' }
  if (ordinaryClassesPaused.value || todaySchedule.value.winterVacation)
    return { title: todayNotice.value.title, subtitle: todayNotice.value.description, time: '', name: '', room: '', reminder: '查看课表与校历' }
  if (!timetable.settings.setupCompleted)
    return { title: '设置我的课表', subtitle: '在首页查看下一节课的时间和教室。', time: '', name: '', room: '', reminder: '设置我的课表' }
  const state = courseState.value!
  const view = homeCourseView(state, now.value)
  if (state.status === 'empty')
    return { ...view, title: '课表暂时为空', subtitle: timetable.isBundledSemester ? '添加个人课程，或在课表设置中选择你的专业。' : '进入课表，添加当前学期的课程。' }
  if (state.status === 'finished') {
    const title = week.value < 1
      ? '学期尚未开始'
      : week.value > timetable.settings.totalWeeks
        ? '本学期课程已结束'
        : !state.occurrence ? '本学期暂无后续普通课程' : todayCourses.value.length ? '今天的课程已结束' : '今天没有课程'
    return { ...view, title }
  }
  return view
})
const courseAction = computed(() => {
  if (personal.value)
    return '查看课表'
  if (timetable.storageIssue)
    return '处理课表'
  if (needsCourseSetup.value)
    return '选择专业'
  return !timetable.settings.setupCompleted || (timetable.isBundledSemester && courseState.value?.status === 'empty') ? '设置课表' : '查看课表'
})
const featuredCourse = computed(() => {
  if (personal.value) {
    const lesson = personalNext.value
    if (!lesson)
      return undefined
    const { block, date, ongoing } = lesson
    const isToday = dateKey(date) === dateKey(pageToday.value)
    const weekday = `周${'日一二三四五六'[date.getDay()]}`
    return {
      label: ongoing ? '正在上课' : isToday ? '下一节课' : '下次上课',
      date: isToday ? `今天 · ${weekday}` : `${date.getMonth() + 1}月${date.getDate()}日`,
      previousRoom: block.previousRoom,
      detail: isToday ? block.slot : `${weekday} · ${block.slot}`,
      time: block.start,
      name: block.courseName,
      room: block.room || '地点待定',
      adjustedLocally: false,
    }
  }
  if (ordinaryClassesPaused.value || todaySchedule.value.winterVacation)
    return undefined
  const state = courseState.value
  const occurrence = state?.occurrence
  if (!occurrence)
    return undefined
  const date = occurrence.date
  const start = occurrence.start
  const time = `${String(start.getHours()).padStart(2, '0')}:${String(start.getMinutes()).padStart(2, '0')}`
  const section = SECTION_TIMES.find(item => item.start === time)?.section
  const weekday = `周${'日一二三四五六'[date.getDay()]}`
  const isToday = dateStamp(date) === dateStamp(now.value)
  return {
    label: state.status === 'ongoing' ? '正在上课' : isToday ? '下一节课' : '下次上课',
    date: isToday ? `今天 · ${weekday}` : `${date.getMonth() + 1}月${date.getDate()}日`,
    detail: [isToday ? '' : weekday, section ? `第 ${section} 节` : '本节开始'].filter(Boolean).join(' · '),
    time,
    previousRoom: undefined,
    name: occurrence.course.name,
    room: occurrence.course.room?.trim() || '地点待定',
    adjustedLocally: !!occurrence.course.localOccurrence,
  }
})
const courseSummary = computed(() => {
  if (personal.value) {
    if (academic.timetableSource === 'pending')
      return ''
    const count = personalToday.value.blocks.length
    return count ? `今日 ${count} 次课` : '今天没有课程'
  }
  if (!timetable.storageIssue && ordinaryClassesPaused.value)
    return `${todayNotice.value.label} · 正常课程停课`
  if (!timetable.storageIssue && todaySchedule.value.kind === 'makeup')
    return `补课日 · 按 ${todaySchedule.value.scheduleDate.getMonth() + 1}/${todaySchedule.value.scheduleDate.getDate()} 基础课表`
  const state = courseState.value
  if (!state || state.status === 'empty')
    return ''
  if (week.value < 1)
    return '学期尚未开始'
  if (week.value > timetable.settings.totalWeeks)
    return '学期已结束'
  if (!todayCourses.value.length)
    return '今天没有课程'
  const count = `今日 ${todayCourses.value.length} 次课`
  if (state.status === 'ongoing')
    return `${count} · ${state.minutes ?? 0} 分钟后下课`
  if (state.status === 'upcoming')
    return `${count} · ${state.minutes ?? 0} 分钟后`
  return `${count} · 已结束`
})
const dateText = computed(() => `${pageToday.value.getMonth() + 1}月${pageToday.value.getDate()}日 · 星期${'日一二三四五六'[pageToday.value.getDay()]}`)
const weekText = computed(() => {
  if (personal.value)
    return week.value >= 1 && week.value <= academicSettings.totalWeeks ? `第 ${week.value} 教学周` : '学期之外'
  if (!timetable.storageIssue && todayNotice.value.label)
    return todayNotice.value.label
  if (timetable.storageIssue || !timetable.settings.setupCompleted)
    return ''
  return week.value >= 1 && week.value <= timetable.settings.totalWeeks ? `第 ${week.value} 教学周` : '学期之外'
})
let clock: ReturnType<typeof setTimeout> | undefined
const roomChanged = ref(false)
let previousLesson: { name: string, time: string, date: string, room: string } | undefined
function tickClock() {
  now.value = new Date()
  // 让课程和签到按实际分钟切换，慢帧后也重新对时。
  clock = setTimeout(tickClock, 60000 - now.value.getTime() % 60000)
}
onShow(() => {
  void messages.refreshOnForeground()
  accountChecked.value = false
  homeActive.value = true
  const visit = ++homeVisits.value
  sparkEffect.value = false
  sparkError.value = false
  void academic.refresh().then(() => {
    if (visit === homeVisits.value)
      accountChecked.value = true
  })
  prefs.refresh()
  timetable.load()
  stopClock()
  tickClock()
  const lesson = featuredCourse.value
  roomChanged.value = !!(previousLesson && lesson && !personal.value
    && previousLesson.name === lesson.name && previousLesson.time === lesson.time
    && previousLesson.date === lesson.date && previousLesson.room !== lesson.room)
  previousLesson = undefined
  postsDue = true
  refreshVisiblePosts()
})
function stopClock() {
  clearTimeout(clock)
  clock = undefined
}
function leaveHome() {
  previousLesson = personal.value ? undefined : featuredCourse.value
  roomChanged.value = false
  homeActive.value = false
  dismissLoginGuide()
  resetRecentRead()
  stopClock()
}
onHide(leaveHome)
onUnload(() => {
  leaveHome()
  latest?.dispose()
})
// 首页是 tabBar 页面：好友分享回到首页；朋友圈只能带 query，不能指定 path。
const SHARE_TITLE = '江粤校园 · 连接你与江粤的每一天'
onShareAppMessage(() => ({ title: SHARE_TITLE, path: '/pages/index', imageUrl: CAMPUS_SHARE_COVER }))
onShareTimeline(() => ({ title: SHARE_TITLE, query: '', imageUrl: CAMPUS_SHARE_COVER }))
function open(url: string) {
  uni.navigateTo({ url })
}
function openHomeAgenda() {
  const item = upcomingAgenda.value
  if (item)
    open(`/pages/agenda/index?date=${item.date}&personalId=${encodeURIComponent(item.id)}`)
}
function openHomeCourse() {
  if (personal.value) {
    const lesson = personalNext.value
    const date = dateKey(lesson?.date ?? pageToday.value)
    const focus = lesson ? `&lesson=${encodeURIComponent(lesson.block.key)}` : ''
    open(`/pages/timetable/index?source=personal&date=${date}${focus}`)
    return
  }
  const next = featuredCourse.value && courseState.value?.occurrence
  open(next ? `/pages/timetable/index?source=legacy&date=${dateKey(next.date)}&lesson=${encodeURIComponent(next.course.id)}` : '/pages/timetable/index')
}
function openCampus() {
  uni.switchTab({ url: '/pages/campus' })
}
function openMessages() {
  uni.navigateTo({ url: '/pages/messages' })
}
</script>

<template>
  <view class="dashboard" :class="{ 'setup-home': needsCourseSetup && showFloating }">
    <HomeLayoutEditor v-if="editMode === 'edit'" :layout="draft || prefs.preferences" :error="prefs.error" @save="saveLayout" @preview="showPreview" @cancel="closeEditor" />
    <template v-else>
      <view v-if="editMode === 'preview' && draft" class="preview-bar" aria-label="未保存的首页预览">
        <text>首页预览</text><button class="text-button" @click="editHome">
          继续编辑
        </button><button class="primary-small" @click="saveLayout(draft)">
          保存
        </button>
      </view>
      <view class="masthead">
        <CampusBrand />
        <button class="search-button" aria-label="查校园资料" @click="open(campusQueryPage)">
          <WdIcon name="search-line" size="19px" /><text>查校园资料</text>
        </button>
      </view>
      <view class="today-heading">
        <text class="today-date">{{ dateText }}</text>
        <text v-if="weekText" class="week-label">{{ weekText }}</text>
      </view>
      <view v-if="loginGuideVisible && editMode === 'home' && !account.identity && !account.checking && !account.submitting && !account.statusIssue" class="home-login-guide">
        <text class="login-guide-copy">登录查看个人课表</text>
        <button class="text-button login-guide-later" hover-class="ny-pressed" @click="dismissLoginGuide">
          稍后
        </button>
        <button class="primary-small login-guide-action" hover-class="ny-pressed" @click="openLoginGuide">
          立即登录
        </button>
      </view>
      <view v-if="messages.storageIssue || messages.unreadCount" class="reply-discovery" role="button" @click="openMessages">
        <WdIcon name="notification" size="30rpx" />
        <text>{{ messages.storageIssue ? '回应暂未同步 · 前往消息重试' : `你有 ${messages.unreadCount} 条新回应` }}</text>
        <WdIcon name="arrow-right" size="24rpx" />
      </view>

      <template v-for="section in visibleSections" :key="section">
        <view v-if="section === 'course'">
          <button
            class="daily-card"
            :class="{ 'is-setup': needsCourseSetup, 'is-ongoing': personal ? personalNext?.ongoing : courseState?.status === 'ongoing', 'needs-attention': !personal && !!timetable.storageIssue }"
            hover-class="course-pressed"
            :hover-start-time="28" :hover-stay-time="70"
            role="button"
            tabindex="0"
            @click="openHomeCourse"
            @keyup.enter.prevent="openHomeCourse"
            @keydown.space.prevent
            @keyup.space.prevent="openHomeCourse"
          >
            <view class="course-orbit" aria-hidden="true" />
            <view v-if="!needsCourseSetup || courseSummary" class="course-top">
              <view class="course-label">
                <view class="course-label-dot" aria-hidden="true" />
                <text>{{ featuredCourse?.label || '今日课程' }}</text>
              </view>
              <text v-if="courseSummary" class="course-count">{{ courseSummary }}</text>
            </view>
            <view v-if="featuredCourse" class="course-main">
              <view class="course-time-row">
                <text class="course-time">{{ featuredCourse.time }}</text>
                <view class="course-date-block">
                  <text class="course-date">{{ featuredCourse.date }}</text>
                  <text class="course-section">{{ featuredCourse.detail }}</text>
                </view>
              </view>
              <text class="course-name">{{ featuredCourse.name }}</text>
              <text v-if="featuredCourse.adjustedLocally" class="course-adjustment">本机已调课</text>
            </view>
            <view v-else class="course-fallback">
              <text class="course-fallback-title">{{ nextClass.title }}</text>
              <text class="course-fallback-copy">{{ nextClass.subtitle }}</text>
            </view>
            <view class="course-bottom">
              <view v-if="featuredCourse" class="course-location">
                <WdIcon name="location" size="27rpx" /><text class="course-room" :class="{ 'room-changed': roomChanged && !reducedMotion }">{{ featuredCourse.previousRoom ? `场地变更 · ${featuredCourse.previousRoom} → ${featuredCourse.room}` : featuredCourse.room }}</text>
              </view>
              <text v-if="needsCourseSetup" class="setup-local">无需登录</text>
              <view class="course-open">
                <text>{{ courseAction }}</text><WdIcon name="arrow-right" size="25rpx" />
              </view>
            </view>
          </button>
        </view>
        <button
          v-else-if="section === 'agenda' && upcomingAgenda"
          class="agenda-entry"
          :aria-label="`最近要做，${upcomingAgenda.title}，${agendaTime}`"
          hover-class="ny-pressed"
          role="button"
          tabindex="0"
          @click="openHomeAgenda"
          @keyup.enter.prevent="openHomeAgenda"
          @keydown.space.prevent
          @keyup.space.prevent="openHomeAgenda"
        >
          <WdIcon class="agenda-icon" name="time-line" size="34rpx" aria-hidden="true" />
          <view class="agenda-copy">
            <text class="agenda-title">{{ upcomingAgenda.title }}</text>
            <text class="agenda-meta">最近要做 · {{ agendaTime }}</text>
          </view>
          <WdIcon class="agenda-icon" name="arrow-right" size="25rpx" aria-hidden="true" />
        </button>
        <template v-else-if="section === 'tools'">
          <HomeQuickTools :tools="layout.tools" @edit="editHome" />
          <view v-if="academic.preview" class="spark-card">
            <button class="spark-link" aria-label="每日签到，查看记录" @click="open('/pages/academic/spark')">
              <view class="spark-tile" :class="{ lit: sparkSummary?.litToday }" aria-hidden="true">
                <view class="spark-character" :class="sparkEffect && !reducedMotion ? sparkMotion[sparkToday % sparkMotion.length] : undefined">
                  <image class="spark-flame" :src="sparkSummary?.litToday ? '/static/spark-lit.png' : '/static/spark-dim.png'" mode="aspectFit" alt="" />
                  <view class="spark-face" />
                </view>
              </view>
              <view class="spark-copy">
                <text class="spark-title">每日签到</text>
                <text class="spark-meta" :role="sparkError ? 'alert' : undefined">{{ sparkError ? '点亮失败，可重试' : sparkSummary?.current ? `连续 ${sparkSummary.current} 天` : sparkSummary ? '今天还没签到' : '查看签到记录' }}</text>
              </view>
            </button>
            <text v-if="sparkSummary?.litToday" class="spark-status" role="status">已签到</text>
            <button v-else-if="sparkSummary" class="spark-action" aria-label="点亮签到" @click="lightHomeSpark">
              点亮
            </button>
          </view>
        </template>
        <RecentAffairs v-else-if="section === 'affairs'" :refresh-tick="homeVisits" :now-ms="now.getTime()" />
        <view v-else-if="section === 'posts' && (recentPosts.length || feed.loading || community.storageIssue || feed.error)" class="community-section">
          <view class="section-heading">
            <text class="section-title">校园正在发生</text>
            <button class="section-link" @click="openCampus">
              去校园墙 <WdIcon name="arrow-right" size="24rpx" />
            </button>
          </view>
          <text v-if="community.backendMode === 'local'" class="demo-note">本地试用 · 内容仅保存在本机</text>
          <CampusState v-if="feed.loading && !recentPosts.length" title="正在加载校园动态" tone="loading" />
          <CampusState v-else-if="community.storageIssue || feed.error" title="校园动态暂未加载" description="课表和其他校园工具仍可正常使用。" tone="error">
            <button class="ny-button-secondary" @click="refreshRecentPosts">
              重新加载
            </button>
          </CampusState>
          <view v-else-if="recentPosts.length" class="updates">
            <button v-for="post in recentPosts" :key="post.id" class="update-row" hover-class="ny-pressed" @click="open(`/pages/community/post-detail?id=${encodeURIComponent(post.id)}`)">
              <view class="update-meta">
                <text class="update-type">{{ post.pinned ? '置顶 · ' : '' }}{{ typeLabel(post.type) }}</text>
                <text class="update-author">{{ post.author?.nickname || community.getUser(post.authorId).nickname }}</text>
                <text class="update-time">{{ formatCommunityTime(post.createdAt) }}</text>
              </view>
              <view class="update-body">
                <text class="update-content">{{ post.content }}</text>
                <text v-if="post.media?.length || post.images?.length" class="update-photos">
                  <WdIcon name="image" size="15px" />{{ post.media?.length || post.images?.length }} 张
                </text>
              </view>
            </button>
          </view>
        </view>
      </template>
      <FloatingAssistant v-if="showFloating" :key="editMode" :preview="editMode === 'preview'" :active="homeActive" />
    </template>
  </view>
</template>

<style scoped>
.reply-discovery { display: flex; align-items: center; gap: 12rpx; min-height: 88rpx; margin-bottom: 24rpx; color: var(--ny-purple); font-size: 25rpx; }
.dashboard { min-height: calc(100vh - var(--window-top, 0px) - var(--window-bottom, 0px)); box-sizing: border-box; padding: 0 var(--ny-page-gutter) calc(42px + var(--ny-dock) + env(safe-area-inset-bottom)); background: var(--ny-paper); color: var(--ny-ink); }
.masthead { display: flex; align-items: center; justify-content: space-between; padding-top: 18rpx; }
.search-button { display: flex; align-items: center; justify-content: center; gap: 6px; height: 44px; margin: 0; padding: 0 15px; font-size: 14px; border: 1rpx solid var(--ny-line); border-radius: 22px; background: var(--ny-surface); color: var(--ny-ink); }
.today-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 17px 2px 10px; font-size: 14px; font-weight: 600; }
.week-label { color: var(--ny-purple); font-size: 13px; }
.home-login-guide { display: flex; flex-wrap: wrap; align-items: center; gap: 8rpx; margin-bottom: 20rpx; padding: 10rpx 14rpx 10rpx 20rpx; border: 1rpx solid var(--ny-line); border-radius: var(--ny-radius-md); background: var(--ny-surface); }
.login-guide-copy { flex: 1 1 auto; color: var(--ny-ink); font-size: 26rpx; line-height: 1.5; }
.home-login-guide .login-guide-action { min-height: 68rpx; padding: 8rpx 18rpx; font-size: 24rpx; }
.home-login-guide .login-guide-later { min-height: 68rpx; font-size: 24rpx; }
.daily-card { --course-surface: #57398d; --course-ring: rgba(255, 191, 226, .18); --course-ink: #fff; --course-muted: #eee4f7; --course-line: rgba(255, 255, 255, .18); --course-border: rgba(255, 255, 255, .12); --course-dot: #eea0d0; position: relative; overflow: hidden; box-sizing: border-box; width: 100%; margin: 0; padding: 28rpx 30rpx 0; border: 1rpx solid var(--course-border); border-radius: 18px; background: var(--course-surface); color: var(--course-ink); font-weight: 400; line-height: 1.5; text-align: left; }
.daily-card:not(.needs-attention) { background: linear-gradient(115deg, var(--course-surface) 35%, var(--ny-brand-purple) 130%); }
.course-orbit { position: absolute; top: -95rpx; right: -100rpx; width: 285rpx; height: 324rpx; transform: rotate(34deg); border: 30rpx solid var(--course-ring); border-radius: 50%; pointer-events: none; }
.course-top, .course-main, .course-fallback, .course-bottom { position: relative; z-index: 1; }
.course-top, .course-bottom { display: flex; align-items: center; justify-content: space-between; gap: 20rpx; }
.course-top { align-items: flex-start; }
.course-label { display: flex; flex-shrink: 0; align-items: center; gap: 6px; color: var(--course-muted); font-size: 13px; }
.course-label-dot { flex-shrink: 0; width: 9rpx; height: 9rpx; border-radius: 50%; background: var(--course-dot); }
.course-count { min-width: 0; padding-top: 2rpx; color: var(--course-muted); font-size: 12px; line-height: 1.5; text-align: right; overflow-wrap: anywhere; }
.course-main { padding: 22rpx 0 23rpx; }
.course-time-row { display: flex; align-items: center; gap: 26rpx; }
.course-time { flex-shrink: 0; color: var(--course-ink); font-size: 76rpx; font-weight: 600; font-variant-numeric: tabular-nums; letter-spacing: -2rpx; line-height: 1.1; }
.course-date-block { flex: 1; min-width: 0; padding-left: 24rpx; border-left: 1rpx solid var(--course-line); }
.course-date { display: block; color: var(--course-muted); font-size: 26rpx; line-height: 1.5; overflow-wrap: anywhere; }
.course-section { display: block; margin-top: 4rpx; color: var(--course-muted); font-size: 23rpx; line-height: 1.5; overflow-wrap: anywhere; }
.course-name { display: block; margin-top: 14rpx; color: var(--course-ink); font-size: 18px; font-weight: 650; line-height: 1.5; overflow-wrap: anywhere; }
.course-adjustment { display: block; margin-top: 4rpx; color: var(--course-muted); font-size: 24rpx; line-height: 1.5; }
.course-location { display: flex; flex: 1; min-width: 0; align-items: flex-start; gap: 10rpx; padding: 20rpx 0; color: var(--course-muted); }
.course-location :deep(.wd-icon) { flex-shrink: 0; margin-top: 4rpx; }
.course-room { flex: 1; min-width: 0; font-size: 13px; line-height: 1.5; overflow-wrap: anywhere; }
.course-fallback { padding: 30rpx 0; }
.course-fallback-title { display: block; font-size: 21px; font-weight: 650; line-height: 1.5; }
.course-fallback-copy { display: block; margin-top: 6px; color: var(--course-muted); font-size: 14px; line-height: 1.6; overflow-wrap: anywhere; }
.course-bottom { min-height: 84rpx; border-top: 1rpx solid var(--course-line); }
.course-open { display: flex; flex-shrink: 0; align-items: center; gap: 10rpx; min-height: 84rpx; margin-left: auto; color: var(--course-ink); font-size: 13px; font-weight: 550; }
.is-setup { padding: 21px 20px 20px; }
.is-setup .course-fallback { padding: 0 0 18px; }
.is-setup .course-top { margin-bottom: 8px; }
.is-setup .course-fallback-title { font-size: 24px; line-height: 1.35; }
.is-setup .course-fallback-copy { color: var(--course-ink); }
.is-setup .course-bottom { min-height: 0; border: 0; justify-content: flex-start; gap: 12px; }
.is-setup .course-open { order: -1; min-height: 42px; margin: 0; padding: 0 16px; border-radius: 12px; background: #fff; color: #513487; font-size: 15px; font-weight: 650; }
.setup-local { color: var(--course-muted); font-size: 13px; }
.is-ongoing .course-label-dot { background: var(--course-ink); }
.daily-card.needs-attention { --course-surface: var(--ny-surface); --course-ring: transparent; --course-ink: var(--ny-ink); --course-muted: var(--ny-ink-secondary); --course-line: var(--ny-line); --course-border: var(--ny-line); --course-dot: var(--ny-danger); }
.needs-attention .course-label { color: var(--ny-danger); }
.needs-attention .course-open { color: var(--ny-danger); }
.course-pressed { border-color: var(--course-muted); }
.daily-card::before { content: ""; position: absolute; inset: 0; pointer-events: none; background: #241332; opacity: 0; transition: opacity var(--ny-motion-fast); }
.daily-card.course-pressed::before { opacity: .12; }
.room-changed { animation: jy-room 580ms var(--ny-motion-ease); }
@keyframes jy-room { 0%, 35% { background: var(--course-ring); color: var(--course-ink); } to { background: transparent; color: var(--course-muted); } }
.daily-card:focus-visible { outline: 2px solid var(--ny-purple-deep); outline-offset: 2px; }
.agenda-entry { display: flex; align-items: center; gap: 16rpx; width: 100%; min-height: 60px; margin: 10px 0 0; padding: 9px 14px; border-radius: var(--ny-radius-lg); border: 1rpx solid var(--ny-line); background: var(--ny-surface); color: var(--ny-purple); line-height: 1.4; text-align: left; }
.agenda-entry:focus-visible { outline: 2px solid var(--ny-purple-deep); outline-offset: 2px; }
.spark-card { display: flex; align-items: center; gap: 12rpx; min-height: 52px; margin-top: 12px; padding: 10px 12px; border: 1rpx solid var(--ny-line); border-radius: var(--ny-radius-lg); background: var(--ny-surface); }
.spark-link { display: flex; flex: 1; min-width: 0; align-items: center; gap: 16rpx; padding: 0; margin: 0; text-align: left; line-height: 1.4; color: var(--ny-ink); background: transparent; }
.spark-link::after, .spark-action::after { border: 0; }
.spark-tile { position: relative; display: grid; place-items: center; flex: none; width: 89rpx; height: 89rpx; border-radius: 22rpx; background: var(--ny-surface-tint); }
.spark-tile.lit { background: var(--ny-magenta-tint); }
.spark-character { position: relative; width: 69rpx; height: 69rpx; transform-origin: 50% 82%; animation-duration: 720ms; animation-timing-function: cubic-bezier(.24,.62,.32,1); }
.spark-flame { position: absolute; inset: 0; width: 100%; height: 100%; }
.spark-face { position: absolute; top: 50rpx; left: 30rpx; width: 9rpx; height: 5rpx; border-top: 2rpx solid #3d304a; border-radius: 60% 60% 0 0; }
.spark-face::before, .spark-face::after { content: ''; position: absolute; top: -9rpx; width: 5rpx; height: 4rpx; border: 2rpx solid #3d304a; border-bottom: 0; border-radius: 60% 60% 0 0; }
.spark-face::before { left: -8rpx; transform: rotate(-24deg); }
.spark-face::after { right: -8rpx; transform: rotate(24deg); }
.lit .spark-face { border-top: 0; border-bottom: 2rpx solid #642745; border-radius: 0 0 65% 65%; }
.lit .spark-face::before, .lit .spark-face::after { transform: none; border: 0; background: #642745; border-radius: 50%; }
.spark-title, .spark-meta { display: block; }
.spark-title { font-size: 31rpx; font-weight: 700; }
.spark-meta { margin-top: 2px; color: var(--ny-ink-secondary); font-size: 13px; }
.spark-action, .spark-status { display: grid; flex: none; place-items: center; min-height: 44px; min-width: 62px; margin: 0; padding: 0 12px; border-radius: 22px; color: var(--ny-magenta); font-size: 14px; }
.spark-action { background: var(--ny-magenta-tint); font-weight: 680; }
.spark-hop { animation-name: spark-hop; }
.spark-sway { animation-name: spark-sway; }
.spark-double { animation-name: spark-double; }
.spark-stretch { animation-name: spark-stretch; }
.spark-turn { animation-name: spark-turn; }
@keyframes spark-hop { 23% { transform: scale(1.16,.82); } 55% { transform: translateY(-15rpx) scale(.93,1.12); } }
@keyframes spark-sway { 32% { transform: rotate(-18deg); } 68% { transform: rotate(13deg); } }
@keyframes spark-double { 23% { transform: translateY(-11rpx); } 48% { transform: scale(1.11,.88); } 68% { transform: translateY(-7rpx); } }
@keyframes spark-stretch { 43% { transform: scale(.84,1.29); } 71% { transform: scale(1.08,.9); } }
@keyframes spark-turn { 28% { transform: translate(-7rpx,-5rpx) rotate(-13deg); } 58% { transform: translate(7rpx,-10rpx) rotate(16deg); } }
@media (prefers-reduced-motion: reduce) { .spark-character { animation: none !important; } }
.agenda-icon { flex-shrink: 0; }
.agenda-copy { flex: 1; min-width: 0; }
.agenda-title { display: block; overflow: hidden; color: var(--ny-ink); font-size: 28rpx; text-overflow: ellipsis; white-space: nowrap; }
.agenda-meta { display: block; margin-top: 3rpx; color: var(--ny-ink-secondary); font-size: 24rpx; font-weight: 400; }
@media (prefers-color-scheme: dark) {
  .daily-card { --course-surface: #46315f; --course-ring: rgba(228, 173, 215, .16); --course-ink: #f7f0fb; --course-muted: #e4d8ee; --course-line: rgba(244, 231, 255, .18); --course-border: rgba(222, 193, 240, .12); --course-dot: #eaa0cb; }
}
.update-row::after { border: 0; }
.community-section { margin-top: 14px; }
.section-heading { display: flex; align-items: center; justify-content: space-between; gap: 12rpx; }
.section-title { display: block; font-size: 18px; font-weight: 700; }
.section-link { display: flex; align-items: center; gap: 8rpx; min-height: 44px; margin: 0; padding: 0; background: transparent; color: var(--ny-ink-secondary); font-size: 14px; font-weight: 500; }
.demo-note { display: block; margin-top: 10rpx; color: var(--ny-ink-tertiary); font-size: 12px; }
.updates { margin-top: 8px; padding: 0 14px; border: 1px solid var(--ny-line); border-radius: 18px; background: var(--ny-surface); }
.update-row:last-child { border: 0; }
.update-row { width: 100%; margin: 0; padding: 25rpx 0; border-bottom: 1rpx solid var(--ny-line); border-radius: 0; background: transparent; color: var(--ny-ink); font-weight: 400; line-height: 1.5; text-align: left; }
.update-meta { display: flex; align-items: center; gap: 9px; color: var(--ny-ink-tertiary); font-size: 12px; }
.update-type { color: var(--ny-magenta); font-weight: 600; }
.update-body { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 6px; }
.update-photos { display: flex; align-items: center; gap: 4px; flex: none; color: var(--ny-purple); font-size: 13px; }
.update-content { display: -webkit-box; min-width: 0; overflow: hidden; font-size: 15px; line-height: 1.65; overflow-wrap: anywhere; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.update-author { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ny-ink-secondary); font-size: 13px; }
.update-time { flex: none; }
.dashboard button::after { border: 0; }
.text-button,.primary-small { display: flex; align-items: center; justify-content: center; gap: 8rpx; min-height: 76rpx; margin: 0; padding: 8rpx 12rpx; background: transparent; color: var(--ny-purple); font-size: 26rpx; font-weight: 550; line-height: 1.4; box-sizing: border-box; }
.preview-bar { position: sticky; z-index: 6; top: 0; display: flex; align-items: center; gap: 12rpx; background: var(--ny-paper); }
.primary-small { min-height: 74rpx; padding: 12rpx 23rpx; border-radius: 12rpx; background: var(--ny-brand-purple); color: var(--ny-on-brand); }
.preview-bar { padding: 12rpx 0; border-bottom: 1rpx solid var(--ny-line); color: var(--ny-purple); }.preview-bar text { flex: 1; font-weight: 600; }
@media (max-height: 700px) {
  .setup-home .today-heading { margin: 9px 2px 7px; }
  .setup-home .is-setup { padding: 16px 18px; }
  .setup-home .course-fallback { padding-bottom: 12px; }
}
/* Keep the default floating launcher clear of the check-in button on short screens. */
@media (max-height: 660px) {
  .setup-home .spark-card { margin-right: 60px; }
}
</style>
