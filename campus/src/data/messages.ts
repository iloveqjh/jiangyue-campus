import type { CommunityNotification, MessagesSnapshot } from '../types/messages'

const seedNotifications: CommunityNotification[] = [
  { id: 'notice-1', recipientUserId: 'me', type: 'comment', actorUserId: 'u2', postId: 'seed-13', commentId: 'c16', createdAt: '2026-09-19T08:34:00+08:00' },
  { id: 'notice-2', recipientUserId: 'me', type: 'like', actorUserId: 'u3', postId: 'seed-13', createdAt: '2026-09-19T08:25:00+08:00' },
  { id: 'notice-3', recipientUserId: 'me', type: 'comment', actorUserId: 'u3', postId: 'seed-13', commentId: 'c17', createdAt: '2026-09-19T08:12:00+08:00' },
  { id: 'notice-4', recipientUserId: 'me', type: 'reply', actorUserId: 'u5', postId: 'seed-8', commentId: 'c20', createdAt: '2026-09-18T07:55:00+08:00' },
  { id: 'notice-5', recipientUserId: 'me', type: 'comment', actorUserId: 'u4', postId: 'seed-14', commentId: 'c18', createdAt: '2026-09-18T08:48:00+08:00', readAt: '2026-09-18T09:10:00+08:00' },
  { id: 'notice-6', recipientUserId: 'me', type: 'like', actorUserId: 'u1', postId: 'seed-14', createdAt: '2026-09-18T08:10:00+08:00', readAt: '2026-09-18T09:00:00+08:00' },
  { id: 'notice-7', recipientUserId: 'me', type: 'system', content: '欢迎使用江粤校园。这里会集中显示你在校园交流中的互动提醒。', createdAt: '2026-09-17T11:00:00+08:00' },
  { id: 'notice-8', recipientUserId: 'me', type: 'system', content: '当前为开发预览版本，部分数据仅保存在本机。', createdAt: '2026-09-16T10:00:00+08:00', readAt: '2026-09-16T10:30:00+08:00' },
]

export function seedMessages(): MessagesSnapshot {
  const shift = Date.now() - Date.parse('2026-09-19T09:01:00+08:00') - 10 * 60000
  const shifted = (value: string) => new Date(Date.parse(value) + shift).toISOString()
  return {
    version: 1,
    notifications: seedNotifications.map(item => ({ ...item, createdAt: shifted(item.createdAt), readAt: item.readAt ? shifted(item.readAt) : undefined })),
  }
}
