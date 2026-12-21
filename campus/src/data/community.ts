import type { CommunityComment, CommunityPost, CommunitySnapshot, CommunityUser, PostType } from '../types/community'

export const COMMUNITY_USERS: CommunityUser[] = [
  { id: 'me', nickname: '江粤小同学', profileSource: 'self_reported', major: '人工智能' },
  { id: 'u1', nickname: '奶龙不想上早八', profileSource: 'self_reported', major: '人工智能' },
  { id: 'u2', nickname: '今天也不想画制图', profileSource: 'self_reported', major: '数字媒体' },
  { id: 'u3', nickname: 'A5夜猫子', profileSource: 'self_reported' },
  { id: 'u4', nickname: '江粤干饭人', profileSource: 'self_reported', major: '软件工程' },
  { id: 'u5', nickname: '羽毛球缺一', profileSource: 'self_reported' },
]

export const POST_TYPES: { value: PostType, label: string }[] = [
  { value: 'dynamic', label: '动态' },
  { value: 'help', label: '求助' },
  { value: 'lost-found', label: '失物' },
  { value: 'task', label: '任务' },
  { value: 'activity', label: '活动' },
]

const seedPosts: CommunityPost[] = [
  { id: 'seed-1', authorId: 'u2', type: 'help', content: '工程制图 3-4 有没有人会啊，看半天还是没看懂投影关系。', createdAt: '2026-09-19T08:40:00+08:00', status: 'pending', likedBy: ['u1'], favoritedBy: [] },
  { id: 'seed-2', authorId: 'u3', type: 'lost-found', content: 'A5 栋楼下捡到一串钥匙，上面有一个蓝色挂件。失主可以在评论区说一下特征。', createdAt: '2026-09-19T08:12:00+08:00', status: 'processing', lostFoundMode: 'found', location: 'A5 栋楼下', eventTime: '今天早上', likedBy: [], favoritedBy: ['u2'] },
  { id: 'seed-3', authorId: 'u4', type: 'dynamic', content: '今天食堂二楼那个新品意外还可以，排队也没有想象中那么久。', createdAt: '2026-09-18T19:26:00+08:00', likedBy: ['u1', 'u3'], favoritedBy: [] },
  { id: 'seed-4', authorId: 'u1', type: 'task', content: '今晚有人顺路去驿站吗？帮我拿个快递，回来请喝奶茶。', createdAt: '2026-09-18T18:50:00+08:00', status: 'open', reward: '10元', deadline: '今晚 20:00 前', likedBy: [], favoritedBy: [] },
  { id: 'seed-5', authorId: 'u5', type: 'activity', content: '今晚八点篮球场缺两个人，水平不限，一起打会儿球。', createdAt: '2026-09-18T17:30:00+08:00', status: 'upcoming', eventTime: '今晚 20:00', location: '篮球场', likedBy: ['u1'], favoritedBy: ['u3'] },
  { id: 'seed-6', authorId: 'u3', type: 'dynamic', content: '图书馆晚上到底几点关门？昨天走得太早，感觉还能再坐一会儿。', createdAt: '2026-09-18T16:18:00+08:00', likedBy: [], favoritedBy: [] },
  { id: 'seed-7', authorId: 'u1', type: 'help', content: '有没有同学知道校历在哪里看？想提前安排国庆回家的车票。', createdAt: '2026-09-17T21:06:00+08:00', status: 'resolved', likedBy: ['u4'], favoritedBy: [] },
  { id: 'seed-8', authorId: 'u5', type: 'activity', content: '周六下午想约几个人打羽毛球，双打也可以。', createdAt: '2026-09-17T15:12:00+08:00', status: 'upcoming', eventTime: '周六 15:00', location: '体育馆', likedBy: ['u2'], favoritedBy: [] },
  { id: 'seed-9', authorId: 'u2', type: 'lost-found', content: '昨天在教学楼附近丢了一个黑色水杯，杯底贴着姓名贴。如果有人看到麻烦告诉我。', createdAt: '2026-09-16T20:30:00+08:00', status: 'processing', lostFoundMode: 'lost', location: '教学楼附近', eventTime: '昨天', likedBy: [], favoritedBy: [] },
  { id: 'seed-10', authorId: 'u4', type: 'dynamic', content: '雨停后的操场真的很适合散步，顺便把今天的步数补上了。', createdAt: '2026-09-16T18:04:00+08:00', likedBy: ['u3', 'u5'], favoritedBy: [] },
  { id: 'seed-11', authorId: 'u3', type: 'task', content: '明天上午想借一把小螺丝刀修台灯，用完马上归还。', createdAt: '2026-09-15T22:10:00+08:00', status: 'completed', deadline: '明天上午', likedBy: [], favoritedBy: [] },
  { id: 'seed-12', authorId: 'u5', type: 'dynamic', content: '早八路上那家早餐摊的豆浆很不错，热的刚刚好。', createdAt: '2026-09-15T08:06:00+08:00', likedBy: ['u1'], favoritedBy: [] },
  { id: 'seed-13', authorId: 'me', type: 'dynamic', content: '今天在图书馆窗边坐了一下午，写作业的效率终于回来了。', createdAt: '2026-09-18T14:10:00+08:00', likedBy: ['u5', 'u3'], favoritedBy: [] },
  { id: 'seed-14', authorId: 'me', type: 'help', content: '周末想去图书馆自习，早上几点开门呀？', createdAt: '2026-09-17T19:20:00+08:00', status: 'pending', likedBy: ['u1'], favoritedBy: [] },
]

const seedComments: CommunityComment[] = [
  { id: 'c1', postId: 'seed-1', authorId: 'u1', content: '我也是卡在第三题，晚上一起看看？', createdAt: '2026-09-19T08:45:00+08:00' },
  { id: 'c2', postId: 'seed-1', authorId: 'u2', content: '好呀，晚自习见。', createdAt: '2026-09-19T08:47:00+08:00', parentCommentId: 'c1', replyToUserId: 'u1' },
  { id: 'c3', postId: 'seed-1', authorId: 'u4', content: '图书馆有一本例题集，讲得还挺清楚。', createdAt: '2026-09-19T09:01:00+08:00' },
  { id: 'c4', postId: 'seed-2', authorId: 'u2', content: '我转给班群问问。', createdAt: '2026-09-19T08:20:00+08:00' },
  { id: 'c5', postId: 'seed-2', authorId: 'u3', content: '谢谢！', createdAt: '2026-09-19T08:22:00+08:00', parentCommentId: 'c4', replyToUserId: 'u2' },
  { id: 'c6', postId: 'seed-3', authorId: 'u5', content: '是那个番茄饭吗？', createdAt: '2026-09-18T19:40:00+08:00' },
  { id: 'c7', postId: 'seed-3', authorId: 'u4', content: '对，就是新窗口那个。', createdAt: '2026-09-18T19:44:00+08:00', parentCommentId: 'c6', replyToUserId: 'u5' },
  { id: 'c8', postId: 'seed-4', authorId: 'u3', content: '我八点左右过去，可以帮你。', createdAt: '2026-09-18T19:02:00+08:00' },
  { id: 'c9', postId: 'seed-5', authorId: 'u2', content: '还缺人吗？', createdAt: '2026-09-18T17:42:00+08:00' },
  { id: 'c10', postId: 'seed-6', authorId: 'u1', content: '我记得是十点，最好再看一下门口通知。', createdAt: '2026-09-18T16:30:00+08:00' },
  { id: 'c11', postId: 'seed-7', authorId: 'u4', content: '首页常用服务里有校历入口，不过现在还在完善。', createdAt: '2026-09-17T21:18:00+08:00' },
  { id: 'c12', postId: 'seed-8', authorId: 'u1', content: '算我一个，拍子自带。', createdAt: '2026-09-17T15:30:00+08:00' },
  { id: 'c13', postId: 'seed-9', authorId: 'u3', content: '明天路过我帮你留意一下。', createdAt: '2026-09-16T20:42:00+08:00' },
  { id: 'c14', postId: 'seed-10', authorId: 'u5', content: '操场那边晚霞也好看。', createdAt: '2026-09-16T18:16:00+08:00' },
  { id: 'c15', postId: 'seed-11', authorId: 'u2', content: '我有一套工具，明早带给你。', createdAt: '2026-09-15T22:20:00+08:00' },
  { id: 'c16', postId: 'seed-13', authorId: 'u2', content: '靠窗那排下午阳光刚好，我也喜欢坐那里。', createdAt: '2026-09-19T08:34:00+08:00' },
  { id: 'c17', postId: 'seed-13', authorId: 'u3', content: '下次一起去，互相监督不摸鱼。', createdAt: '2026-09-19T08:12:00+08:00' },
  { id: 'c18', postId: 'seed-14', authorId: 'u4', content: '我记得周末是八点半开门，可以看看门口公告。', createdAt: '2026-09-18T08:48:00+08:00' },
  { id: 'c19', postId: 'seed-8', authorId: 'me', content: '周六要是还有位置，我想一起打。', createdAt: '2026-09-17T16:00:00+08:00' },
  { id: 'c20', postId: 'seed-8', authorId: 'u5', content: '还有位置，下午我再发你具体场地。', createdAt: '2026-09-18T07:55:00+08:00', parentCommentId: 'c19', replyToUserId: 'me' },
]

export function seedCommunity(): CommunitySnapshot {
  // 将示例内容整体平移到当前时间之前，保证用户新发布的帖子始终位于时间流顶部。
  const shift = Date.now() - Date.parse('2026-09-19T09:01:00+08:00') - 10 * 60000
  const shifted = (value: string) => new Date(Date.parse(value) + shift).toISOString()
  return {
    version: 1,
    currentUserId: 'me',
    posts: seedPosts.map(post => ({ ...post, createdAt: shifted(post.createdAt), likedBy: [...post.likedBy], favoritedBy: [...post.favoritedBy] })),
    comments: seedComments.map(comment => ({ ...comment, createdAt: shifted(comment.createdAt) })),
  }
}
