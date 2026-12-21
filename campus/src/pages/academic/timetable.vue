<script setup lang="ts">
import { onLoad } from '@dcloudio/uni-app'

// Older links may still carry a date, view and a session-scoped lesson.
onLoad((query) => {
  const params = ['source=personal']
  if (typeof query?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.date))
    params.push(`date=${query.date}`)
  if (query?.view === 'week' || query?.view === 'day')
    params.push(`view=${query.view}`)
  if (typeof query?.lesson === 'string' && query.lesson)
    params.push(`lesson=${encodeURIComponent(query.lesson)}`)
  uni.redirectTo({ url: `/pages/timetable/index?${params.join('&')}` })
})
</script>

<template>
  <view />
</template>
