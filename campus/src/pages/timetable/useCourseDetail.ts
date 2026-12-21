import type { ComputedRef } from 'vue'
import type { useCommunityStore } from '../../stores/community'
import type { useTimetableStore } from '../../stores/timetable'
import type { TimetableCourse, WeekBlock } from './useTimetableSchedule'
import { computed, ref } from 'vue'
import { WEEKDAYS } from '../../data/timetable'
import { courseResourceCatalog, liveCourseResourceLinks } from '../../repositories/course-resources'
import { consecutiveSections } from '../../utils/academic-timetable'
import { dateKey } from '../../utils/calendar'
import { createCourseContext, getCanonicalCourseContext, navigateToCommunityContext } from '../../utils/campus-context'
import { courseResourceLink, findCourseResourceGroup } from '../../utils/course-resources'
import { formatWeeks, sectionRange, weekdayOf } from '../../utils/timetable'
import { sectionSpan } from './useTimetableSchedule'

export function useCourseDetail(
  store: ReturnType<typeof useTimetableStore>,
  communityStore: ReturnType<typeof useCommunityStore>,
  usePersonal: ComputedRef<boolean>,
  coursesOn: (date: Date) => TimetableCourse[],
  message: (error: unknown) => void,
) {
  const detailOpen = ref(false)
  const detailId = ref('')
  const overlappingOpen = ref(false)
  const overlappingIds = ref<string[]>([])
  const overlappingDate = ref<Date>()
  const detailDate = ref<Date>()

  const overlappingCourses = computed(() => overlappingDate.value ? coursesOn(overlappingDate.value).filter(course => overlappingIds.value.includes(course.id)) : [])
  const detailCourse = computed(() => detailDate.value ? coursesOn(detailDate.value).find(course => course.id === detailId.value) : undefined)
  const detailLocalOccurrence = computed(() => {
    const course = detailCourse.value
    if (!course || course.source === 'school' || !detailDate.value)
      return
    return course.localOccurrence ?? { courseId: course.id, originalDate: dateKey(detailDate.value) }
  })

  const detailSchedule = computed(() => {
    const course = detailCourse.value
    if (!course || !detailDate.value)
      return
    const groups = course.source === 'school' ? consecutiveSections(course.sections) : [course]
    const weekday = WEEKDAYS[course.weekday - 1]
    const actualDay = weekdayOf(detailDate.value)
    return {
      weekday: actualDay !== course.weekday ? `${WEEKDAYS[actualDay - 1]}（按${weekday}课表）` : weekday,
      sections: groups.map(sectionSpan).join('、'),
      times: groups.map((group) => {
        const { start, end } = sectionRange(group)
        return `${start} — ${end}`
      }),
    }
  })
  const detailMetadata = computed(() => {
    const course = detailCourse.value
    if (!course)
      return []
    const isSchool = course.source === 'school'
    const moved = isSchool && course.previousRoom
    const rows: { label: string, value: string | number }[] = [
      { label: moved ? '场地变更' : '上课地点', value: moved ? `${course.previousRoom} → ${course.room}` : course.room || '地点待定' },
      isSchool ? { label: '课程号', value: course.courseCode } : { label: '授课教师', value: course.teacher || '暂未填写' },
    ]
    if (course.credits !== undefined)
      rows.push({ label: '学分', value: course.credits })
    rows.push({ label: '教学周次', value: formatWeeks(course.weeks) })
    return rows
  })
  const detailCourseContext = computed(() => {
    const course = detailCourse.value
    if (course?.source !== 'school')
      return getCanonicalCourseContext(course, store.classProfile)
    const resource = findCourseResourceGroup(course.name, courseResourceCatalog.groups)
    return resource ? createCourseContext(resource.canonicalName) : undefined
  })
  const detailDiscussionCount = computed(() => detailCourseContext.value ? communityStore.getPostsByContext(detailCourseContext.value).length : 0)
  const detailResources = computed(() => detailCourse.value ? findCourseResourceGroup(detailCourse.value.name, courseResourceCatalog.groups) : undefined)
  const detailResourceCount = computed(() => detailResources.value?.resources.length ?? 0)

  function closeCoursePopups() {
    detailOpen.value = false
    detailDate.value = undefined
    detailId.value = ''
    overlappingOpen.value = false
    overlappingDate.value = undefined
    overlappingIds.value = []
  }

  function openCourse(course: TimetableCourse, date: Date) {
    if ((course.source === 'school') !== usePersonal.value || (usePersonal.value && !coursesOn(date).some(current => current.id === course.id)))
      return
    overlappingOpen.value = false
    detailDate.value = new Date(date)
    detailId.value = course.id
    detailOpen.value = true
    void courseResourceCatalog.refresh()
  }

  function openWeekBlock(block: WeekBlock, date: Date) {
    if (block.courses.every(course => (course.source === 'school') !== usePersonal.value))
      return
    if (block.courses.length === 1) {
      openCourse(block.courses[0]!, date)
      return
    }
    if (usePersonal.value && !coursesOn(date).some(course => block.courses.some(item => item.id === course.id)))
      return
    overlappingIds.value = block.courses.map(course => course.id)
    overlappingDate.value = new Date(date)
    overlappingOpen.value = true
  }

  function openOccurrenceEditor(courseId: string, originalDate: string, mode: 'move' | 'cancel' | 'undo') {
    detailOpen.value = false
    uni.navigateTo({ url: `/pages/timetable/occurrence-edit?id=${encodeURIComponent(courseId)}&date=${originalDate}&mode=${mode}` })
  }

  function editCourse() {
    const occurrence = detailLocalOccurrence.value
    if (!occurrence)
      return
    detailOpen.value = false
    uni.navigateTo({ url: `/pages/timetable/course-edit?id=${encodeURIComponent(occurrence.courseId)}` })
  }

  function openCourseResources() {
    const course = detailCourse.value
    if (!course)
      return
    detailOpen.value = false
    const group = detailResources.value
    uni.navigateTo({ url: liveCourseResourceLinks && group ? courseResourceLink(group) : `/pages/course-resources/index?courseName=${encodeURIComponent(course.name)}` })
  }

  function openCourseDiscussions() {
    if (!detailCourseContext.value)
      return
    detailOpen.value = false
    navigateToCommunityContext(detailCourseContext.value)
  }

  function removeCourse() {
    const course = detailCourse.value
    const occurrence = detailLocalOccurrence.value
    if (!course || course.source === 'school' || !occurrence)
      return
    const template = course.source === 'class-template'
    uni.showModal({
      title: template ? '从我的课表移除？' : '删除个人课程？',
      content: template ? '只会隐藏这门模板课程，恢复专业课表可找回。' : '删除后无法恢复。',
      success: (result) => {
        if (!result.confirm)
          return
        try {
          store.removeCourse(occurrence.courseId)
          detailOpen.value = false
        }
        catch (error) { message(error) }
      },
    })
  }

  return {
    detailOpen,
    detailDate,
    detailCourse,
    detailLocalOccurrence,
    detailSchedule,
    detailMetadata,
    detailCourseContext,
    detailDiscussionCount,
    detailResourceCount,
    overlappingOpen,
    overlappingDate,
    overlappingCourses,
    closeCoursePopups,
    openCourse,
    openWeekBlock,
    openOccurrenceEditor,
    editCourse,
    openCourseResources,
    openCourseDiscussions,
    removeCourse,
  }
}
