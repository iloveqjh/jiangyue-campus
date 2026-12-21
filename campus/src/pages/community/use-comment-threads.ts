import type { ComputedRef } from 'vue'
import type { CommunityComment } from '../../types/community'
import type { QueryPageState } from '../../utils/pagination'
import { computed, ref } from 'vue'
import { compareCommentsNewest } from '../../utils/community'

// A private reply never contributes a public branch or elevates its activity.
export function useCommentThreads(commentState: ComputedRef<QueryPageState<CommunityComment>>) {
  const expandedThreads = ref(new Set<string>())
  const comments = computed(() => [...commentState.value.items].sort(compareCommentsNewest))
  const privateComments = computed(() => comments.value.filter(item => item.audience === 'private')
    .sort((a, b) => Number(!!a.unavailable) - Number(!!b.unavailable) || compareCommentsNewest(a, b)))
  const publicChildren = computed(() => {
    const result = new Map<string, CommunityComment[]>()
    for (const comment of comments.value) {
      if (!comment.parentCommentId || comment.audience === 'private')
        continue
      const siblings = result.get(comment.parentCommentId)
      if (siblings)
        siblings.push(comment)
      else
        result.set(comment.parentCommentId, [comment])
    }
    return result
  })
  const roots = computed(() => {
    const publicComments = comments.value.filter(item => item.audience !== 'private')
    const rootIds = new Set(publicComments.filter(item => !item.parentCommentId).map(item => item.id))
    const latest = (root: CommunityComment) => {
      // Keep deletion placeholders in the thread and out of its activity rank.
      const child = publicChildren.value.get(root.id)?.find(item => !item.unavailable)
      if (root.unavailable)
        return child
      return child && compareCommentsNewest(child, root) < 0 ? child : root
    }
    const checkingParents = commentState.value.loading
    return publicComments.filter(item => !item.parentCommentId || (!checkingParents && !rootIds.has(item.parentCommentId)))
      .map(root => ({ root, activity: latest(root) }))
      .sort((a, b) => {
        if (a.activity && b.activity)
          return compareCommentsNewest(a.activity, b.activity)
        if (a.activity || b.activity)
          return a.activity ? -1 : 1
        return compareCommentsNewest(a.root, b.root)
      })
      .map(({ root }) => root)
  })
  function toggleThread(id: string) {
    if (expandedThreads.value.has(id))
      expandedThreads.value.delete(id)
    else
      expandedThreads.value.add(id)
  }
  return { comments, privateComments, publicChildren, roots, expandedThreads, toggleThread }
}
