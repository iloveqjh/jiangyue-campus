import type { CommunityComment, CommunityPost } from '../../types/community'

export interface CommentSubmissionState {
  content: string
  replyToCommentId?: string
  revision: number
  audience?: 'public' | 'private'
  recipientUserId?: string
}

export function sameCommentSubmission(current: CommentSubmissionState, completed: CommentSubmissionState): boolean {
  return current.revision === completed.revision && current.content === completed.content && current.replyToCommentId === completed.replyToCommentId
    && (current.audience ?? 'public') === (completed.audience ?? 'public') && current.recipientUserId === completed.recipientUserId
}

export function tombstoneCachedComment(post: CommunityPost | undefined, comment: CommunityComment): { post?: CommunityPost, comment: CommunityComment, changed: boolean } {
  if (comment.unavailable)
    return { post, comment, changed: false }
  return {
    post: post && comment.audience !== 'private' ? { ...post, commentCount: Math.max(0, (post.commentCount ?? 1) - 1) } : post,
    comment: { ...comment, content: '该评论已删除', unavailable: true },
    changed: true,
  }
}
