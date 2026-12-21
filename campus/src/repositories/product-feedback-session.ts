import type { FeedbackActor } from '../types/product-feedback'
import { ref } from 'vue'
import { communityBackend } from './community/runtime'

export const productFeedbackDemoEnabled = communityBackend === 'local' && import.meta.env?.VITE_PRODUCT_FEEDBACK_DEMO === '1'
export type ProductFeedbackDemoActor = 'student-a' | 'student-b' | 'maintainer'
const demoActor = ref<ProductFeedbackDemoActor>('student-a')
export function getProductFeedbackDemoActor() {
  return demoActor.value
}
export function setProductFeedbackDemoActor(actor: ProductFeedbackDemoActor) {
  if (productFeedbackDemoEnabled)
    demoActor.value = actor
}
export function getProductFeedbackActor(user: { id: string, role?: string }): FeedbackActor {
  if (productFeedbackDemoEnabled)
    return { id: `feedback-demo-${demoActor.value}`, isMaintainer: demoActor.value === 'maintainer' }
  if (communityBackend === 'local' && user.id && typeof uni !== 'undefined') {
    const account = uni.getStorageSync('nanyue:community:local-account:v1')
    if (account && account.status !== 'active')
      return { id: '', isMaintainer: false }
    if (account?.generation)
      return { id: `${user.id}:generation:${account.generation}`, isMaintainer: user.role === 'admin' }
  }
  return { id: user.id, isMaintainer: !!user.id && user.role === 'admin' }
}
