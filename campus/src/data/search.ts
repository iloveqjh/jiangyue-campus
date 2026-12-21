import type { SearchFeature, SearchResultType } from '../types/search'

export const SEARCH_TYPES: { value: SearchResultType, label: string }[] = [
  { value: 'community-post', label: '社区帖子' },
  { value: 'course-resource', label: '学习资源' },
  { value: 'student-affair', label: '学生事务' },
  { value: 'calendar-event', label: '校历' },
  { value: 'campus-service', label: '校园便民' },
  { value: 'feature', label: '功能入口' },
]

// 只收录已可用的页面；tabBar 页面必须使用 switchTab 打开。
export const SEARCH_FEATURES: SearchFeature[] = [
  { id: 'timetable', name: '课表', description: '查看课程、上课时间与教室，管理学期课表。', keywords: ['课程表', '课程', '上课', '教室'], url: '/pages/timetable/index' },
  { id: 'course-resources', name: '学习资源', description: '按课程查找公开学习资源。', keywords: ['课程资源', '网课', '教材', '学习资料'], url: '/pages/course-resources/index' },
  { id: 'calendar', name: '校历', description: '查看学期、假期、考试与校园活动安排。', keywords: ['日历', '放假', '考试', '学期'], url: '/pages/calendar/index' },
  { id: 'services', name: '校园便民', description: '查询校园服务信息及开放时间。', keywords: ['餐饮', '快递', '医疗', '自习', '生活设施', '开放时间'], url: '/pages/services/index' },
  { id: 'student-affairs', name: '学生事务', description: '查询奖助、报名与校园办事信息。', keywords: ['奖学金', '助学金', '竞赛', '考试报名', '评奖评优', '办事'], url: '/pages/student-affairs/index' },
  { id: 'campus', name: '校园广场', description: '浏览校园动态、求助、失物与活动帖子。', keywords: ['社区', '帖子', '失物招领', '求助', '活动'], url: '/pages/campus', isTab: true },
  { id: 'publish', name: '发布', description: '发布校园动态、求助、失物或活动。', keywords: ['发帖', '发动态', '发布帖子'], url: '/pages/publish', isTab: true },
  { id: 'messages', name: '消息', description: '查看互动消息与通知。', keywords: ['通知', '评论', '回复'], url: '/pages/messages' },
  { id: 'profile', name: '我的', description: '查看个人资料、我的发布与收藏。', keywords: ['个人中心', '资料', '收藏', '我的发布'], url: '/pages/profile', isTab: true },
]
