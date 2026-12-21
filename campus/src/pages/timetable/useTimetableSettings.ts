import type { LAW_GROUP_NAMES } from '../../data/timetable'
import type { useTimetableStore } from '../../stores/timetable'
import type { ClassProfile } from '../../types/timetable'
import { computed, ref } from 'vue'
import { CLASS_PROFILES, isLawProfile, lawGroupFromClassName } from '../../data/timetable'
import { TimetableChangedError } from '../../stores/timetable'

export function useTimetableSettings(
  store: ReturnType<typeof useTimetableStore>,
  onSemesterChange: () => void,
  message: (error: unknown) => void,
) {
  const setupOpen = ref(false)
  const pendingLawProfile = ref<ClassProfile | null>(null)

  const settingsOpen = ref(false)
  const settingsSection = ref<'settings' | 'semesters' | 'new-semester'>('settings')
  const semesterStart = ref('')
  const semesterWeeks = ref('')
  const semesterError = ref('')
  const semesterReloadRequired = ref(false)
  const currentSemesterLabel = computed(() => `${store.settings.semesterStartDate} 开课 · ${store.settings.totalWeeks} 周`)
  const settingsTitle = computed(() => settingsSection.value === 'settings' ? '课表设置' : settingsSection.value === 'semesters' ? '学期管理' : '新建学期')

  const selectedProfileTitle = computed(() => {
    const profile = store.classProfile
    if (!profile)
      return '尚未选择专业 · 个人课表'
    return [profile.major, profile.className].filter(Boolean).join(' · ')
  })
  const lawGroupRequired = computed(() => isLawProfile(store.classProfile) && !lawGroupFromClassName(store.classProfile?.className))

  function showSettings(section: typeof settingsSection.value) {
    settingsSection.value = section
    semesterError.value = ''
    semesterReloadRequired.value = false
    settingsOpen.value = true
  }

  function startSemester() {
    semesterStart.value = ''
    semesterWeeks.value = ''
    showSettings('new-semester')
  }

  function applySemesterChange(change: () => void) {
    try {
      change()
    }
    catch (error) {
      semesterReloadRequired.value = error instanceof TimetableChangedError
      semesterError.value = error instanceof Error ? error.message : '暂时无法更改学期，请重试。'
      return
    }
    onSemesterChange()
    setupOpen.value = false
    pendingLawProfile.value = lawGroupRequired.value ? store.classProfile : null
    settingsOpen.value = false
  }

  function createSemester() {
    if (!semesterStart.value || !String(semesterWeeks.value).trim()) {
      semesterError.value = !semesterStart.value ? '请选择开课日期。' : '请输入教学周数。'
      return
    }
    applySemesterChange(() => store.createSemester({ semesterStartDate: semesterStart.value, totalWeeks: Number(semesterWeeks.value) }))
  }

  function reloadSemesterStorage() {
    store.retryLoad()
    semesterError.value = store.storageIssue
    semesterReloadRequired.value = !!store.storageIssue
  }

  function chooseProfile(index: number) {
    try {
      const profile = CLASS_PROFILES[index]
      if (!profile)
        return
      if (isLawProfile(profile)) {
        pendingLawProfile.value = { ...profile }
        return
      }
      store.setProfile(profile)
      pendingLawProfile.value = null
      setupOpen.value = false
      settingsOpen.value = false
    }
    catch (error) { message(error) }
  }

  function chooseLawGroup(className: typeof LAW_GROUP_NAMES[number]) {
    const profile = pendingLawProfile.value
    if (!profile)
      return
    try {
      store.setProfile({ ...profile, className })
      pendingLawProfile.value = null
      setupOpen.value = false
      settingsOpen.value = false
    }
    catch (error) { message(error) }
  }

  function openProfileSetup() {
    pendingLawProfile.value = null
    settingsOpen.value = false
    setupOpen.value = true
  }

  function skip() {
    try {
      store.skipSetup()
      setupOpen.value = false
    }
    catch (error) { message(error) }
  }

  function rebuild() {
    uni.showModal({
      title: '重建本地课表？',
      content: '确认后会清空当前版本的本机课表、学期记录和备份，无法撤销。',
      success: (result) => {
        if (!result.confirm)
          return
        try {
          store.rebuildStorage()
        }
        catch (error) {
          message(error)
        }
      },
    })
  }

  function restore() {
    uni.showModal({
      title: '恢复专业课表？',
      content: '这会清除模板课程的个人修改及隐藏设置，个人新增课程会保留。',
      success: (result) => {
        if (!result.confirm)
          return
        try {
          store.restoreTemplates()
          settingsOpen.value = false
          uni.showToast({ title: '专业课表已恢复', icon: 'none' })
        }
        catch (error) { message(error) }
      },
    })
  }

  function backupTime(iso: string) {
    const date = new Date(iso)
    return `${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  }

  function saveBackup() {
    const previous = store.backup
    uni.showModal({
      title: previous ? '覆盖已有课表备份？' : '保存当前课表为备份？',
      content: previous ? `上次备份：${backupTime(previous.createdAt)}。确认后将覆盖旧备份。` : '以后可以恢复到现在的课表状态。',
      success: (result) => {
        if (!result.confirm)
          return
        try {
          store.saveBackup()
          uni.showToast({ title: '课表备份已保存', icon: 'none' })
        }
        catch (error) { message(error) }
      },
    })
  }

  function restoreBackup() {
    if (!store.backup)
      return
    uni.showModal({
      title: '恢复我的课表备份？',
      content: '此备份只会替换当前学期的课表、个人课程和调课记录。',
      success: (result) => {
        if (!result.confirm)
          return
        try {
          store.restoreBackup()
          settingsOpen.value = false
          uni.showToast({ title: '我的课表已恢复', icon: 'none' })
        }
        catch (error) { message(error) }
      },
    })
  }

  return {
    setupOpen,
    pendingLawProfile,
    settingsOpen,
    settingsSection,
    semesterStart,
    semesterWeeks,
    semesterError,
    semesterReloadRequired,
    currentSemesterLabel,
    settingsTitle,
    selectedProfileTitle,
    lawGroupRequired,
    showSettings,
    startSemester,
    applySemesterChange,
    createSemester,
    reloadSemesterStorage,
    chooseProfile,
    chooseLawGroup,
    openProfileSetup,
    skip,
    rebuild,
    restore,
    backupTime,
    saveBackup,
    restoreBackup,
  }
}
