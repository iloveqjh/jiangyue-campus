/* eslint-disable test/no-import-node-test -- Run with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { createCampusTurnAnswerer } = await import('../src/pages/assistant/turns.ts')
const answer = createCampusTurnAnswerer([])

test('首页浮窗展开时带着对话和草稿，不引导学生发帖', () => {
  for (const question of ['在首页浮窗写了一半，怎么带着没发的内容去完整的助手页？', '小粤的小窗怎么展开接着问？']) {
    const result = answer(question)
    assert.equal(result.product?.route, '/pages/assistant/index', question)
    assert.match(result.text, /展开对话.*草稿/)
    assert.doesNotMatch(result.text, /发布到校园/)
  }
})

test('区分未提交的草稿、本机帖子和收藏的帖子', () => {
  for (const question of ['发动态显示草稿已保存在本机，别的同学看得到吗？', '室友看不到我点了保存到本机的帖子，为啥？']) {
    const result = answer(question)
    assert.equal(result.product?.topicId, 'publishing-messages', question)
    assert.match(result.text, /草稿.*本机/)
    assert.match(result.text, /本机试用.*(?:当前设备|同学看不到|本机可见)/)
  }
  assert.equal(answer('在校园墙点过星星的帖子在哪里找？').product?.topicId, 'my-favorites')
  assert.notEqual(answer('能不能看室友的私密回复？').product?.topicId, 'publishing-messages')
})

test('产品使用故障不推荐校园资料纠错，查本人资料纠错仍给正确入口', () => {
  for (const question of ['我想交个使用故障的意见反馈，在哪写？', '意见反馈入口在哪里？'])
    assert.notEqual(answer(question).product?.topicId, 'material-feedback', question)
  assert.equal(answer('资料纠错交完在哪看处理回复？').product?.route, '/pages/materials/feedback')
})

test('首页工具已满、隐藏区块和还原布局都要保存', () => {
  for (const [question, action] of [
    ['首页快捷入口满了怎么换？', /已有七个.*替换.*保存首页/],
    ['常用工具想把学习资源挪到最前面', /选中要移动.*目标位置.*替换.*保存首页/],
    ['首页的校园动态能藏起来吗？', /首页区块.*校园动态.*开关.*隐藏.*保存首页/],
    ['怎么把首页变回原来的样子？', /替换.*保存首页.*恢复默认布局.*再保存/],
  ]) {
    const result = answer(question)
    assert.equal(result.product?.topicId, 'home-layout', question)
    assert.equal(result.product.isTab, true)
    assert.match(result.text, action, question)
  }
  assert.notEqual(answer('手机首页的天气小窗怎么关？').product?.topicId, 'home-layout')
})

test('消息里的红点可一键已读，不会删除通知', () => {
  for (const question of ['小程序的系统通知在哪里看？', '同学回我的评论，在消息里选哪个分类？'])
    assert.equal(answer(question).product?.route, '/pages/messages', question)
  const result = answer('消息里有一堆红点，不想一个个点开怎么办？')
  assert.equal(result.product?.route, '/pages/messages')
  assert.match(result.text, /一键已读/)
  assert.match(answer('消息页的一键已读会把通知删了吗？').text, /消息仍留|不会删除/)
  assert.notEqual(answer('怎么让微信给我推送系统通知？').product?.topicId, 'my-messages')
})

test('手填分散教学周时提醒自定义会保留已选周，核对后再保存', () => {
  for (const question of ['怎么在课表里手动添加只上第2、4、7周的实验课？', '个人课程第1-2周和第7、12周开，怎么录？', '周次不连续时怎么添加一门实验课？', '课表里添加个人课不按单双周排，怎么选？']) {
    const result = answer(question)
    assert.equal(result.product?.route, '/pages/timetable/index?source=legacy', question)
    assert.match(result.text, /添加个人课程.*教学周次.*自定义.*保留.*取消.*核对.*保存课程/, question)
    assert.doesNotMatch(result.text, /单周|双周|已保存/)
  }
})

test('添加课程后区分不规则周次、纯双周与换题', () => {
  const question = '课表怎么添加个人课程'
  const previous = { question, sourceIds: [], productContext: answer(question).product }
  const follow = q => answer(q, undefined, previous)
  for (const q of ['不是单周也不是双周的怎么选？', '要是周次不规律，怎么选？', '只上第3、5、10周，怎么填？']) {
    assert.match(follow(q).text, /自定义.*取消.*保存课程/, q)
    assert.equal(follow(q).product?.route, '/pages/timetable/index?source=legacy', q)
  }
  assert.match(follow('双周怎么选？').text, /「双周」/)
  assert.match(answer('我想录一门单周实验课').text, /「单周」/)
  const start = '我想加一门课到课表'
  assert.match(answer('如果周次不连续呢？', undefined, { question: start, sourceIds: [], productContext: answer(start).product }).text, /自定义/)
  for (const q of ['第2、4、9周的日程怎么加？', '第3周的资料怎么添加到收藏？', '我想给室友录一门第3周的课', '周课表的周次怎么选？', '我怎么切换课表周次？'])
    assert.doesNotMatch(follow(q).text, /自定义/, q)
  assert.equal(follow('帮我查室友第3、6、7周上什么课').academicKind, 'timetable')
})

test('周表重叠课程可点选查看，不建议删除或重录', () => {
  for (const question of ['周课表有重叠怎么办？', '两门课叠在同个时间，怎么选？']) {
    const result = answer(question)
    assert.equal(result.product?.route, '/pages/timetable/index?source=legacy', question)
    assert.match(result.text, /点.{0,8}重叠.{0,20}选.{0,12}详情/)
    assert.doesNotMatch(result.text, /删除|重录/)
  }
  assert.equal(answer('我加的日程和课表重叠，怎么取消一次？').product?.topicId, 'personal-agenda')
})

test('排课待同步不能推断没课，本机旧课表仅供参考', () => {
  for (const question of ['我的课表显示待同步，是否表示今天没课？', '首页写着排课还没同步，能直接当空课吗？', '教务课表未同步，该去哪确认？', '本机课表还未同步怎么办，是没课了吗？']) {
    const result = answer(question)
    assert.match(result.text, /待同步不代表没课.*通知.*仅供参考/, question)
    assert.equal(result.product?.route, '/pages/timetable/index?source=legacy')
    assert.doesNotMatch(result.text, /登录|已同步|不用上课|今天没课/)
  }
  assert.match(answer('排课待同步时，我自己填的课在哪找？').text, /手填课.*查看本机旧课表/)
  assert.match(answer('室友的排课待同步，你能查他的课表吗？').text, /无法查询他人/)
  for (const q of ['日程还没同步到系统日历', '换新手机后我备份的课表没有同步'])
    assert.doesNotMatch(answer(q).text, /待同步不代表没课/, q)
})
