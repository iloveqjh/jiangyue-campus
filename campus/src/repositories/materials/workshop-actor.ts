import { ref } from 'vue'

export type WorkshopActor = 'student-a' | 'student-b' | 'maintainer'

const currentActor = ref<WorkshopActor>('student-a')

export function getWorkshopActor(): WorkshopActor {
  return currentActor.value
}

export function setWorkshopActor(actor: WorkshopActor) {
  currentActor.value = actor
}
