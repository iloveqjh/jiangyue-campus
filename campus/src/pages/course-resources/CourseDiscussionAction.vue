<script setup lang="ts">
import { computed } from 'vue'
import { useCommunityStore } from '../../stores/community'
import { useTimetableStore } from '../../stores/timetable'
import { getCourseContextsForProfile, navigateToCommunityContext } from '../../utils/campus-context'

const props = defineProps<{ courseName?: string }>()
const timetable = useTimetableStore()
timetable.load()
const courses = computed(() => getCourseContextsForProfile(timetable.classProfile))
// A resource group may cover multiple courses. Only a timetable title can select one.
const exact = computed(() => courses.value.find(course => course.title === props.courseName))
const options = computed(() => ['请选择课程', ...courses.value.map(course => course.title)])

function chooseCourse(event: { detail: { value: string | number } }) {
  const course = courses.value[Number(event.detail.value) - 1]
  if (course)
    navigateToCommunityContext(course)
}

function askOnWall() {
  useCommunityStore().openChannelPublisher('help')
}
</script>

<template>
  <button v-if="exact" class="ny-button course-discussion" hover-class="ny-pressed" @click="navigateToCommunityContext(exact)">
    进入课程讨论
  </button>
  <picker v-else-if="courses.length" class="discussion-picker" :range="options" :value="0" @change="chooseCourse">
    <button class="ny-button" hover-class="ny-pressed">
      选课看讨论
    </button>
  </picker>
  <button v-else class="ny-button wall-help" hover-class="ny-pressed" @click="askOnWall">
    去校园墙求助
  </button>
</template>
