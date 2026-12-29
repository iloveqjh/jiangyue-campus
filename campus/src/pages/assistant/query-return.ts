import type { ProductContext } from './product-guide'
import { defineStore } from 'pinia'
import { onScopeDispose, ref, watch } from 'vue'
import { useCampusAccount } from '../../stores/campus-account'
import { privateCampusQuestion } from './agent'

export function resumableQuestion(question: string) {
  const text = question.normalize('NFKC').replace(/\s+/g, '')
  return privateCampusQuestion(question) || /凭[证据]|密钥|令牌|token|passw(?:or)?d|\d{5}/i.test(text) ? '' : question
}

// switchTab unloads the query page. Keep a single guide question outside
// serialized state, never an answer, a source copy or an account identifier.
export const useQueryReturn = defineStore('campus-query-return', () => {
  const account = useCampusAccount()
  const available = ref(false)
  let pending: { question: string, context?: ProductContext, expires: number } | undefined
  let revision = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  function clear() {
    revision++
    clearTimeout(timer)
    pending = undefined
    available.value = false
  }
  function openTab(url: string, question: string, context: ProductContext | undefined, failed: () => void) {
    clear()
    const active = revision
    const expires = Date.now() + 5 * 60 * 1000
    uni.switchTab({
      url,
      success() {
        if (!question || active !== revision || Date.now() >= expires)
          return
        pending = { question, context, expires }
        available.value = true
        timer = setTimeout(clear, expires - Date.now())
      },
      fail() {
        if (active === revision) {
          clear()
          failed()
        }
      },
    })
  }
  function check() {
    // A new query page also supersedes a switch that has not yet completed.
    if (!pending || Date.now() >= pending.expires)
      clear()
  }
  function take() {
    const item = pending
    clear()
    return item && Date.now() < item.expires ? item : undefined
  }
  watch(() => account.generation, clear, { flush: 'sync' })
  onScopeDispose(clear)
  return { available, clear, openTab, check, take }
})
