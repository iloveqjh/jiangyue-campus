import type { CampusMaterial } from '../types/materials'
import type { CampusService } from '../types/services'

// Public demo with illustrative schedules and no real phone numbers.
const collectedAt = '2026-10-09'
const source = '开源演示资料，营业时间仅用于测试。'
const applicableTo = '学校恩平校区'

function initial(initialKey: string, content: Omit<CampusService, 'id' | 'dataStatus' | 'collectedAt' | 'source'> & { source?: string }) {
  return {
    initialKey,
    input: {
      initialKey,
      kind: 'service' as const,
      applicableTo,
      content: { ...content, id: `material_initial_${initialKey}`, dataStatus: 'collected' as const, collectedAt, source: content.source || source },
    },
  }
}

export const CAMPUS_SERVICE_INPUTS = [
  initial('campus-coffee', {
    name: '校园咖啡店',
    category: 'dining',
    summary: '查询校园咖啡店营业时间',
    openingText: '营业时间 07:30–20:00',
    aliases: ['咖啡', '咖啡店'],
  }),
  initial('yihetang', {
    name: '益禾堂',
    category: 'dining',
    summary: '查询益禾堂营业时间',
    openingText: '工作日 10:30–21:30\n节假日 11:00–20:30',
    aliases: ['奶茶', '义和堂'],
  }),
  initial('campus-library', {
    name: '学校图书馆',
    category: 'study',
    summary: '查询图书馆开放时间',
    openingText: '开放时间 08:00–22:00',
    aliases: ['图书馆', '图书'],
  }),
  initial('jd-express', {
    name: '京东校园快递驿站',
    category: 'express',
    summary: '查询示例取件时段',
    openingText: '上午 09:30–13:00\n下午 15:00–19:30',
    aliases: ['快递站', '驿站', '京东校园服务站', '取快递'],
    source: '开源演示，仅为示例取件时段。',
  }),
  initial('jd-shop', {
    name: '学校京东小卖部',
    category: 'living',
    summary: '查询小卖部的大致营业安排',
    openingText: '约07:00开始营业\n晚上约22:00–22:30关门',
    aliases: ['小卖部', '京东小卖部', '购物'],
    notes: '关门时间有浮动，请以当天实际安排为准。',
  }),
  initial('campus-canteen', {
    name: '学校食堂',
    category: 'dining',
    summary: '早餐、午餐、晚餐的大致供餐时段',
    openingText: '早餐约06:30–07:00开始，主要供应至约08:00–08:30\n午餐约11:00–13:00\n晚餐约16:30–19:00',
    aliases: ['食堂', '吃饭', '早餐', '午餐', '晚餐'],
    notes: '以上为大致供餐时段。晚到可能仍有餐食，但菜品选择会减少，具体供应以现场为准。',
  }),
  initial('campus-bus-907', {
    name: '校园公交 · 907路',
    category: 'transport',
    summary: '三号门外“让”字牌附近候车 · 商场／高铁站',
    aliases: ['公交', '公交车', '907', '三号门', '学校东门', '南粤学院东门', '昌大昌', '商场', '恩平站', '高铁站', '望江府'],
    source: '开源示例，路线图为示意，班次请查当日公交公告。',
    sections: [
      { title: '先找到候车点', text: '按作者描述：从宿舍走到快递驿站，再往右走一段到三号门岗。\n从三号门面对校外走出，右手边有一个三角形“让”字牌，公交在该标志附近停靠，在这里等车。\n去商场和去高铁站两个方向都在这里候车，上车前辨认方向。\n出门往左走一段能看到学校东门的站牌。站牌位置与实际候车点不同，不要只按站牌位置等车。', images: ['gate3', 'yield-sign'] },
      { title: '去昌大昌超市（恩平店）', text: '乘907路，选择“西门车站（西门教师村）方向”。\n坐4站，在“望江府（幸福百货）站”下车，再步行到昌大昌超市（恩平店）。\n示例估算下车后约418米、6分钟，属于当时查询参考，不是实测保证。' },
      { title: '去恩平高铁站', text: '仍在三号门外“让”字牌附近乘907路，选择“恩平高铁站方向”，坐1站即可。' },
      { title: '怎样返校', text: '返校乘907路，在学校东门站下车，站牌全名为“南粤学院东门”。从恩平高铁站出发时，按站牌选择往西门车站方向的907路，上车前可向司机确认是否停南粤学院东门。' },
      { title: '票价与站牌参考', text: '示例参考票价2元，以当前实际执行为准。\n站牌所示线路时段：开往恩平高铁站，始班07:25、末班21:20；开往西门车站，始班07:25、末班22:00。\n这是线路时段，不能直接当学校东门站的首末班到站时间；本站班次、间隔和到站时刻未单独提供。\n举例中的全程36分钟、预计16:20发车及末班提醒是当时查询结果，不作为固定班次或当前提醒。', images: ['bus-board'] },
      { title: '怎样查车', text: '站牌上标有“用掌上公交 查公交”。打开掌上公交查恩平907路，选择你实际等车的站点和乘车方向。从学校出发可按站牌全名“南粤学院东门”查询，看当天有无到站预报。' },
    ],
  }),
]

const organizedAt = Date.parse('2026-10-09T00:00:00+08:00')
export const CAMPUS_SERVICE_MATERIALS: CampusMaterial[] = CAMPUS_SERVICE_INPUTS.map(({ input }) => ({
  id: input.content.id,
  kind: 'service',
  state: 'published',
  applicableTo: input.applicableTo,
  content: input.content,
  revision: input.initialKey === 'campus-bus-907' ? 2 : 1,
  createdAt: organizedAt,
  updatedAt: input.initialKey === 'campus-bus-907' ? Date.parse('2026-11-28T00:00:00+08:00') : organizedAt,
}))
