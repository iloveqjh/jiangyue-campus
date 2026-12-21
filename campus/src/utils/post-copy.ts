import type { CommunityPost } from '../types/community'

export function postCopyText(post: CommunityPost) {
  const fields = post.type === 'task'
    ? [['酬谢', post.reward], ['截止', post.deadline], ['地点', post.location]]
    : [['地点', post.location], ['时间', post.eventTime]]
  return [
    post.content,
    ...fields.flatMap(([label, value]) => value?.trim() ? [`${label}：${value}`] : []),
  ].filter(value => value.trim()).join('\n')
}
