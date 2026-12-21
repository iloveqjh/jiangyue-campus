import { asksForOthersPrivateMessages, isExternalReplyQuery } from './campus-sections.mjs'
import model from './product-intent-model.json' with { type: 'json' }
import { intentRanker } from './product-intent-vector.mjs'

// Route questions about operating the app. A campus noun alone is never an instruction.
const operations = [
  ['getting-started', /^(?:请问|你好[，,]?)?(?:小[粤越][，,、]?)?(?:你(?:是谁|是小[粤越]|是干什么的|是做什么的|叫什么(?:名字)?|叫啥|的名字(?:叫什么|是什么)|能做什么|能帮我做?什么)|小[粤越](?:是谁|是什么|能做什么|能帮我做?什么))[呀啊呢吗？?。！!]*$|(?:这个小程序|江粤校园|小程序里?).{0,8}[「“]?小[粤越][」”]?[，,]?[它你这]?是谁/],
  ['my-favorites', /(?:怎么|如何|哪里|在哪|从哪).{0,10}(?:打开|进入|找到|查看)?我的收藏|我的收藏.{0,8}(?:怎么打开|在哪里|在哪儿|入口)/],
  ['home-layout', /(?:首页|常用工具).{0,16}(?:编辑|自定义|布局|偏好|排序|调整|隐藏|移除|恢复|添加|更换)|(?:排序|调整|编辑|自定义|放到|放在|加到|固定到|钉在|隐藏|恢复默认).{0,12}(?:首页|常用工具)|(?:怎么|如何).{0,8}(?:把|将).{0,12}[放加移挪].{0,3}首页/],
  ['material-feedback', /(?:资料|通知|地址|时间|地点|店铺).{0,16}(?:报错|纠错|反馈|怎么改正)|(?:纠错|反馈).{0,12}(?:入口|怎么|在哪|结果|回执|进度)|(?:怎么|怎样|如何|哪里|在哪).{0,10}(?:纠错|提反馈|反馈资料错误|反馈.{0,6}(?:错误|不准|有误))/],
  ['my-messages', /(?:我的消息|消息中心|互动消息|系统通知|站内(?:消息|通知)|评论回复|私密回复)的?(?:页面|按钮|入口)?(?:怎么(?:区分|[查看找]|打开)|在哪|哪[儿里]|入口|从哪)|(?:怎么|怎样|如何|从哪|去哪|在哪|哪[儿里]).{0,6}(?:查[看找]?|[翻看找]|打开|进入)(?:以前的|收到的|我的|自己的?)?(?:消息|评论回复|私密回复|回复|系统通知|互动提醒|站内通知)/],
  ['campus-account', /(?:校园|江粤)[账帐]号.{0,8}(?:登录|登入|改密|修改密码|找回|重置|忘)|(?:登录|登入|激活|找回).{0,5}(?:江粤校园|校园[账帐]号)|(?:校园密码|[账帐]号密码|登录密码|初始密码|重置凭证).{0,12}(?:忘|找回|重[设置]|修改|怎么用|在哪)|(?:忘(?:了|记)?|找回|重[设置]|修改).{0,5}(?:校园密码|校园[账帐]号密码|[账帐]号密码|登录密码)|^(?:(?:我|我的|本人)?把?密码忘(?:了|记了)|我?忘记密码)(?:[了，,]?怎么(?:办|找回|重设|重置))?[啊呀呢？?。！!]*$/],
  ['community-access', /(?:怎么|怎样|如何|去哪|在哪|哪里|哪儿|我想).{0,6}(?:开通|注册|启用)(?:我的|这个)?(?:校园|共享|江粤校园)?社区|(?:校园|共享)?社区(?:[账帐]号|身份)?.{0,5}(?:怎么开通|怎么注册|开通入口|在哪开通)/],
  ['nearby-places', /(?:怎么|如何|哪里|在哪|从哪|想).{0,6}(?:打开|进入|浏览|点开|找到)(?:收录的)?(?:江粤周边|校外去处|周边目录)|(?:江粤周边|周边目录)的?(?:页面|目录|功能)?(?:入口|从哪进|在哪[里儿]?|怎么(?:用|打开|进))|(?:小程序|应用).{0,8}(?:校外去处|周边路线介绍).{0,6}(?:在哪点|怎么打开)/],
  ['campus-search', /(?:普通搜索|校园搜索|查校园|放大镜)的?(?:页面|图标|按钮|功能)?(?:怎么(?:用|打开|进)|从哪进|在哪[角边里儿]?|入口)|(?:如何|怎么|哪[里儿]|在哪|从哪|我想).{0,6}(?:进入|打开|找到|点开|用)(?:普通搜索|校园搜索|查校园|放大镜)/],
  ['community-help', /(?:怎么|如何|哪里|在哪).{0,10}(?:接任务|申请任务|发失物|发寻物|发布招领|标记已归还|发布失物|找失物帖)|(?:任务|失物|寻物|招领).{0,12}(?:频道|入口|怎么发帖|怎么接|如何申请|怎么发布|怎么标记)/],
  ['publishing-messages', /(?:怎么|如何|哪里|在哪).{0,12}(?:发帖|发动态|发布帖子|找草稿|看回复|看消息|看通知|找发过的帖)|(?:发帖|草稿|私密回复|消息通知|互动消息).{0,10}(?:入口|在哪|怎么用|怎么看|怎么找|怎么发)/],
  ['academic-access', /(?:教务身份|学业中心|演示身份|学生认证).{0,12}(?:入口|在哪|怎么|如何|绑定|解绑)|(?:怎么|如何|在哪|哪里).{0,10}(?:绑定|解绑|打开|进入|体验).{0,8}(?:教务|演示学生|演示身份|学业中心)|(?:考试成绩|考试安排).{0,8}(?:页面|入口)/],
  ['timetable', /(?:课表|课程表).{0,12}(?:设置|创建|编辑|添加|切换|导入|入口|周次|怎么用)|(?:新建|创建|手建|自建|怎么建|如何建)(?:一[个张份])?(?:(?:我自己|自己|我|个人|本机|本地)的?)?(?:空白?)?课程?表|(?:怎么|如何|哪里|在哪).{0,12}(?:建课表|创建.{0,3}课表|设置.{0,3}课表|添加.{0,4}课程|新增.{0,4}课程|编辑.{0,4}课程|切换周次)/],
  ['calendar', /(?:怎么|怎样|如何|在哪|哪里|从哪).{0,8}(?:查|看|打开|找到|进入)?校历|校历.{0,10}(?:怎么用|切换月份|切换日期|在哪看|在哪找|在哪儿|入口|页面|回到今天)/],
  ['assistant-search', /(?:搜校园|校园助手|问助手|deepseek助手|问答助手).{0,12}(?:怎么用|怎么问|怎么打开|怎么切换|入口|区别|在哪|能查什么|能做什么|是什么)|(?:如何|怎么|哪里|在哪).{0,12}(?:问助手|打开.{0,4}助手|切换.{0,10}助手|核对回答的来源|搜索校园资料|查看回答出处)/],
  ['learning-resources', /(?:怎么|怎样|如何|哪里|在哪|从哪).{0,10}(?:打开|[找用搜]|进入|搜索)?(?:学习资源|课程资源|学习资料入口)|(?:学习资源|课程资源|公开学习资源).{0,10}(?:入口|怎么用|在哪里|在哪找|怎么复制)/],
  ['student-affairs', /(?:学生事务|办事指南|事务目录|材料清单|加入近期).{0,10}(?:入口|怎么用|在哪里看|在哪找|怎么勾选|怎么操作)|(?:怎么|哪里|如何|在哪).{0,8}(?:加入近期|勾选.{0,5}材料|打开学生事务|查看办事通知)/],
  ['places-services', /(?:校园服务|服务目录).{0,8}(?:怎么用|怎么打开|入口|从哪进|在哪里看|在哪里找)|(?:怎么|如何|从哪|哪里|在哪).{0,8}(?:打开|进入|查找|找到)(?:校园服务|服务目录)/],
  ['getting-started', /(?:江粤校园|这个小程序|这款小程序|这个平台|你们的小程序|这款应用).{0,12}(?:是什么|是做什么|是干嘛|有什么用|有啥用|能做什么|能干嘛|有哪些功能|有什么功能|能干什么|怎么用|如何使用|是给谁用)|(?:介绍|怎么用|如何使用|怎么玩).{0,5}(?:江粤校园|这个小程序)|五个底栏|产品手册|^你(?:是谁|能做什么|有什么功能|能帮我做什么)|^这个小程序$/],
]

const interfaceControl = /小程序|页面|界面|按钮|菜单|图标|底栏|工具栏|侧栏|导航栏|选项卡|快捷入口/
const interfaceAction = /怎么用|如何用|怎么操作|点击|点(?:[开进哪]|什么)|按(?:住|哪)|长按|拖动|挪|调(?:[换整大小]|字号)|放(?:大|小)|更换|排序|换个?位置|切换|切回|折叠|展开|隐藏|收起|固定|置顶|翻页|刷新|设置/
// A student can describe a destination or an access condition without naming the control.
const navigation = /哪一?个(?:页面|界面|菜单|按钮|入口|栏目|选项卡)|(?:哪儿|哪里|从哪|在哪).{0,12}(?:翻|点|找回|进[入去]|看(?:到|回复|回执))/
const membership = /(?:开通|加入|注册|登录|登入|绑定).{0,6}(?:社区|账号|帐号|身份)|(?:社区|账号|帐号).{0,5}(?:开通|登录|注册)/
const readFeature = /(?:查阅|浏览|使用|查看|打开|翻|看).{0,8}(?:校历|学习资源|校园资料|帖子|通知|课表)/
function describesInterface(q) {
  return interfaceAction.test(q) || navigation.test(q) || (membership.test(q) && readFeature.test(q))
}
const normalize = value => value.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
const titleKey = value => normalize(value).replace(/\p{P}/gu, '')

const asksCampusPolicy = /校规|校纪|学校(?:规定|允许|要求|禁止)|宿舍.{0,10}(?:允许|禁止|能用|可以用)|几点[开关到走]|今天.{0,8}(?:营业|开门|停课)|放假几天|(?:什么时候|几号|哪天)放假|什么时候截止|哪天截止|实时到站|末班车|车票多少钱|要交多少钱/
const separateRequest = /另外|顺便|同时|还想(?:知道|问|查)|也想(?:知道|问|查)|还有个问题|另问|再问/
const unsupportedAction = /批量|导出|推送|短信|定时|自动(?:[发回提报]|同步)|下载|打印|加密|共享文件夹|语音|朗读|桌面组件|调字号|改[字名]|修改字体|换肤|转账|群聊/

const calendarEvent = /调休|补课|假期|放假/
const schoolFact = /校区|食堂|门岗|站牌|几[点号分]|学号|手机号|身份证|成绩|分数|绩点|报名条件|报名资格|受理地点|(?:需要?|[得要该])带|带哪[些个]|带什么|多少钱|费用|第几站|什么时候截止|考试地点|开学日期/
const asksScheduleFact = /哪[几一]?天|哪[周月]|星期几|周几|几[月号天]|什么时候|什么日期|具体日期|是否|会不会|有没有|要不要|调不调|补不补|放不放|(?:调休|补课|放假).{0,4}吗|\d{1,2}[月号日]/
const whichControl = /哪(?:一?[页栏]|一?个(?:页面|入口|栏目|菜单|按钮))/
const whereToGo = /哪[里儿]|[上从到在去]哪|什么(?:地方|位置|界面|页面)|[进按点选]哪/
const reading = /[看翻阅览查找收]|打开/
const otherCalendarRequest = /申请|审批|请假|假条|提交|发布|教室|课室|集合地点/
function asksForReadingPlace(q) {
  return (whichControl.test(q) || whereToGo.test(q)) && (reading.test(q) || /[按点选]哪|哪个入口/.test(q))
}
function mixedCalendarTopics(q) {
  const subjects = q.split(/[和与、]|以及/)
  return subjects.length > 1 && subjects.some(subject => !calendarEvent.test(subject))
}
function browsingCalendar(q) {
  if (!calendarEvent.test(q) || schoolFact.test(q) || !(interfaceControl.test(q) || /江粤校园|应用/.test(q) || whichControl.test(q)))
    return false
  if (!asksForReadingPlace(q) || otherCalendarRequest.test(q) || mixedCalendarTopics(q))
    return false
  // A separate completed factual question or a final request to confirm an outcome
  // still needs current school evidence. Otherwise the fact can be the object of “where to look”.
  if (/[?？].+/.test(q) || /(?:调休|补课|放假)(?:了|的)?吗[?!.。]*$/.test(q))
    return false
  const parts = q.split(/[,，;；。?!？！]/).filter(Boolean)
  const last = parts.at(-1)
  if (parts.length > 1 && asksScheduleFact.test(last) && !asksForReadingPlace(last))
    return false
  return parts.every(part => calendarEvent.test(part) || asksForReadingPlace(part))
}
function needsSchoolCalendar(q) {
  return calendarEvent.test(q) && (otherCalendarRequest.test(q) || mixedCalendarTopics(q) || (asksScheduleFact.test(q) && !browsingCalendar(q)))
}

function findingInteraction(q, clauses) {
  if (calendarEvent.test(q) || /删除|删掉|编辑|举报|屏蔽|拉黑|撤回/.test(q))
    return false
  const absentTab = /(?:没在(?:底栏|底部|底下|下面)(?:看到|看见|找到)|(?:底栏|底部|底下|下面)[里上]?也?(?:没有?|找不到|看不[见到])(?:看到|看见|找到)?)[「“]?消息[」”]?(?:那?一栏|入口|按钮|页签|图标)?/
  const missing = absentTab.test(q)
  if (missing && /^(?:我[要该]?)?(?:[按点进]哪[里儿个]?|[从去在]哪[里儿]?[看找进])?$/.test(titleKey(q.replace(absentTab, ''))))
    return true
  const community = /帖子?|动态|校园墙|评论区|社区|站内/
  const feedback = /评论|留言|回(?:[复了我]|一句)/
  const myPost = /我(?:的|[^,，。?!？！]{0,7}发的)(?:那[条个篇])?(?:帖子?|动态)/
  const addressedToMe = /(?:评论|回复?|留言)(?:给|了)?我|给我(?:回|评论|留言|留了?[一条个]*(?:校园墙)?评论)/
  const ownInteraction = community.test(q) && feedback.test(q) && (myPost.test(q) || addressedToMe.test(q))
  if ((!ownInteraction && !missing) || schoolFact.test(q))
    return false
  const notification = /[找收看翻](?:到|一下)?(?:互动|评论|回复)(?:提醒|通知|消息)/
  const tabLookup = /(?:底栏|底部|下面).{0,4}哪[儿里个][查看找]/
  if (!asksForReadingPlace(q) && !notification.test(q) && !tabLookup.test(q) && !(missing && ownInteraction))
    return false
  if (missing && !ownInteraction && !/提醒|通知|消息入口/.test(q))
    return false
  return !clauses.some(part => /什么|多少|几点|能不能|是否|哪[里儿]/.test(part)
    && !/提醒|通知|消息|评论|回复|留言/.test(part) && !asksForReadingPlace(part) && !tabLookup.test(part))
}

// Apply these exclusions to both the explicit guide and the learned fallback.
function outsideFeatureHelp(q) {
  if (/(?:官网|网站|网页|浏览器|微信)(?:默认|上)?的?[首主]页/.test(q))
    return true
  // Removing a published post is not the documented action of un-starring it.
  if (!/收藏/.test(q) && /(?:撤回|删除|删掉).{0,12}(?:帖子|发帖|动态)|(?:帖子|发帖|动态).{0,8}(?:撤回|删除|删掉)/.test(q))
    return true
  if (/(?:室友|舍友|他人|别人|同学)(?:最近|上周|本周|这周|昨天|今天)?的(?:个人|私人)?(?:日程|签到|空闲|共同空档|答复码|邀请码)/.test(q))
    return true
  if (/签到|打卡|校园火花/.test(q) && /代签|代打卡|考勤|补签|签到码|签到地点|(?:群|课堂|讲座|活动|上课|会议)签到|钉钉|学习通|红包|积分|学分|[改补].{0,5}(?:日期|昨天|昨日)/.test(q))
    return true
  if (/[调停]课/.test(q) && /通知|公告|申请|审批|是否|真的|真假/.test(q) && !/本机|录入|[加入]课表/.test(q))
    return true
  return /(?:自动|直接)(?:读取|代填|填报|替我完成)|动画(?:电影|脚本|短片)/.test(q)
}

// A request for app instructions needs both a feature and an action.
function featureWorkflow(q) {
  if (schoolFact.test(q) || /(?:室友|舍友|他人|别人|同学)的(?:个人|私人)?(?:课表|安排)/.test(q))
    return
  const instruct = /怎么|怎样|如何|哪[里儿]|[在从去上按点]哪|入口|哪一?[个页栏]|什么地方|找不到|没看到/.test(q)
  if (/校园墙|校园帖|社区/.test(q) && /发布入口|发帖入口|哪[里儿]发帖|怎么发帖|(?:[按点]哪[里儿个]?|哪[里儿]点)(?:按钮)?[才能可以]*发[出布帖]?[呀啊呢吗?!。]*$/.test(q))
    return 'publishing-messages'
  if (/^(?:小粤,?)?(?:小程序里?的?)?校历(?:要|该)?(?:从哪[里儿]?|怎么|如何)(?:进[去入]?|打开|点开)[呀啊呢吗?!。]*$/.test(q))
    return 'calendar'
  if (instruct && /课表/.test(q) && /(?:加|添加|录入|新增)(?:一[节门堂]|个人)?课(?!表|程表)/.test(q)
    && !/导入|同步|教务|自动|学校|别人|同学的|查看|读取/.test(q)) {
    return 'timetable'
  }
  const shared = /共同空[档当闲]|连续空档|邀请?同学.{0,4}填报.{0,4}(?:空闲|时间|时段)|(?:几个班|大家|同学们?|小组).{0,12}(?:都|共同)(?:有空|没课)/
  if (shared.test(q) && (instruct || /[查找看]|(?:答复码|邀请码).{0,6}给谁|投票/.test(q)))
    return 'common-availability'
  if (/什么时候|周几|哪天/.test(q))
    return
  const motion = /小[粤越]|助手/.test(q) && /动画|[动特]效|静态|一直动|[别不]动|动作|助手外观/.test(q)
  if (motion && (instruct || /想[让看关]|关闭|关掉|开启|预览|切换|别动/.test(q)))
    return 'assistant-motion'
  const spark = /每日签到|连续签到|签到记录|签到与称号|校园火花|火[花苗]签到|点亮.{0,3}火[苗花]|(?:首页|江粤校园|小程序).{0,8}(?:签到|打卡|火[苗花])/
  const bareCheckin = /^(?:请问)?(?:怎么|怎样|如何|在哪[里儿]?|哪[里儿])?签到(?:在哪[里儿]?|入口)?[啊呀呢?!.。]*$/
  if (bareCheckin.test(q) || (spark.test(q) && (instruct || /[查找看]|点亮/.test(q))))
    return 'daily-checkin'
  const agenda = /最近要做|我的(?:日程|待办)|个人事项|新建事项|日程.{0,8}(?:[添新加]|每周重复)|(?:添加|新建|编辑|保存|[记写加])(?:一?[个条项])?(?:个人)?(?:待办|日程)/
  if (agenda.test(q) && (instruct || /[新创]建|添加|保存|每周重复|标[为记]完成/.test(q)))
    return 'personal-agenda'
  if (/开学|放假|考试|申请|审批|报名|教务|学校|教师|老师|发通知|请假/.test(q))
    return
  const move = /(?:单次|临时)[调停]课|[停调]课.{0,3}一次|[调停改]课?这?一[次节堂].{0,3}课|撤销本次调整|课.{0,10}只[改调停]课?这?一次|撤销.{0,6}[调停]课/
  const isolated = /课/.test(q) && /[调停挪改]/.test(q) && /其他周不变|不改别的周|课表.{0,8}单次|本机课表.{0,8}临时|临时.{0,8}本机课表/.test(q)
  if (isolated)
    return 'timetable-occurrence'
  if (move.test(q) && (instruct || /课表|我想|想要/.test(q)))
    return 'timetable-occurrence'
  const semester = /(?:[新创再重]建|切[换回到去]|换[回个]|加个).{0,4}学期|学期管理|[新下]学期.{0,8}建.{0,5}课表|切回.{0,4}课表/
  if (semester.test(q) && (instruct || /课表|我想|想要|保留|[会要]丢|覆盖/.test(q)))
    return 'timetable-semester'
}

// Students often describe what they just did before asking about the next step.
// Match the subject across clauses, but require the last clause to ask about a documented action.
function describedWorkflow(q) {
  if (outsideFeatureHelp(q) || separateRequest.test(q) || asksCampusPolicy.test(q) || unsupportedAction.test(q) || /手机号|身份证号|微信号|住址|取件码/.test(q) || asksForOthersPrivateMessages(q) || needsSchoolCalendar(q) || isExternalReplyQuery(q))
    return
  const clauses = q.split(/[,，;；。?!？！]/).filter(Boolean)
  const last = clauses.at(-1) || ''
  if (browsingCalendar(q))
    return 'calendar'
  if (findingInteraction(q, clauses))
    return 'my-messages'
  const workflow = featureWorkflow(q)
  if (workflow)
    return workflow
  if (clauses.slice(0, -1).some(part => /哪里|哪儿|哪个|是否|什么|多少|几点|能不能|吗$/.test(part)))
    return
  // A saved item, a reply notification and a manually built timetable can all
  // end with the same "where do I go?" question. Identify the earlier action.
  const destination = /(?:(?:从哪|去哪|在哪|上哪|哪儿|哪里).{0,4}[翻看找点进](?:到|出来|回去|回来|一下)?|(?:第一步|接下来|要先|先).{0,3}[点按进]哪[里儿个]?|怎么(?:找回|翻出|打开))[呀啊呢吧吗]*$/
  if (destination.test(last) && !asksForOthersPrivateMessages(q) && !/学号|密码|成绩|他人的|别人的收藏/.test(q)) {
    const savedPost = /[点标打加].{0,4}(?:星星|星标|小星|星号)|收藏(?:过|了|起来)|存(?:起来|下)的?帖/.test(q)
      && /校园墙|帖子?|校园动态/.test(q)
    const madeSchedule = /(?:自己|手动|本机|手工).{0,8}[排编建做录].{0,7}课程?表|[排编建做录].{0,5}(?:自己的|本机)课程?表/.test(q)
    const topics = [savedPost && 'my-favorites', madeSchedule && 'timetable'].filter(Boolean)
    if (topics.length === 1)
      return topics[0]
  }
  const choose = /(?:[选按点]|发到).{0,8}哪|哪个.{0,4}(?:键|按钮|版块|频道|分类)|下一步|接下来/
  const notice = /招领|寻物|失物|[捡拾][到了]|拾获|失主|我在寻找|弄丢|东西丢了/
  if (notice.test(q) && /招领|寻物|失物帖|发帖|发布|认领.{0,4}(?:消息|启事)|发.{0,8}(?:认领|失主)/.test(q)
    && (choose.test(last) || /我在寻找|我捡到了|(?:怎么|怎样|往哪|去哪|在哪|想).{0,8}[发登].{0,8}(?:帖|启事|招领|寻物|认领|失主)/.test(last))) {
    return 'community-help'
  }
  if (/任务|跑腿帖|邀请接下|确认接下/.test(q) && /申请|选中|邀请接下|我想接/.test(q)
    && (choose.test(last) || /确认|接单|接下|(?:选|挑)[人中我]|开始(?:干活|做任务|跑腿)/.test(last))
    && !/查(?:一下)?(?:谁|我的|我是否)|谁[被已在]|我(?:被选中|通过)了[没吗]|哪里(?:取|交)|什么时候|多少钱/.test(q)) {
    return 'community-help'
  }
  if (/发帖|帖子|校园动态|校园分享/.test(q) && /草稿|写完|写好|填好|填完|写了|编辑完/.test(q)
    && (choose.test(last) || /(?:自动|直接).{0,6}(?:发出|公开|发布)|怎么.{0,5}(?:发出|提交)|如何提交/.test(last))) {
    return 'publishing-messages'
  }
}

function allowsGuide(q) {
  if (!q || outsideFeatureHelp(q) || separateRequest.test(q) || asksCampusPolicy.test(q) || asksForOthersPrivateMessages(q) || needsSchoolCalendar(q) || /手机号|身份证号|住址|取件码/.test(q) || isExternalReplyQuery(q))
    return false
  if (/(?:校园网|无线网|wifi|教务系统|邮箱|图书馆).{0,8}(?:登录|[账帐]号|密码|重置凭证)|(?:登录|[账帐]号|密码).{0,6}(?:校园网|无线网|wifi|教务系统)/.test(q))
    return false
  if (/(?:学校|报名|缴费|补考).{0,12}(?:在哪交|在哪缴|哪里交钱|[需得要]交多少|缴费标准)/.test(q))
    return false
  const clauses = q.split(/[,，;；。?!？！]|另外|顺便|还想问/).filter(Boolean)
  return clauses.length < 2 || !clauses.some(part => /哪里|哪儿|哪个|是否|什么|多少|几[点号天]|能不能|可不可以|吗$/.test(part)
    && !/^(?:要|该|应该)?(?:在|从)?哪(?:里|儿|个按钮|个入口)(?:[点按进]|打开)[呀呢啊]?$/.test(part)
    && !operations.some(([, pattern]) => pattern.test(part))
    && !(interfaceControl.test(q) && (describesInterface(part) || (membership.test(q) && readFeature.test(part)))))
}

export function clearlyAsksProductUI(question) {
  const q = normalize(question)
  return allowsGuide(q) && interfaceControl.test(q) && describesInterface(q)
}

export function findProductGuideTopic(question, guide) {
  const q = normalize(question)
  // An addressed introduction may insert the app name between "you" and the question.
  if (/^(?:小[粤越][,、]?)?你在(?:江粤校园|这个小程序|这个应用)[里内中]?(?:是[做干]什么的|能[做干]什么|能帮我做什么)[啊呀呢吗?。!]*$/.test(q))
    return guide.topics.find(topic => topic.id === 'getting-started')
  const key = titleKey(q)
  const exact = guide.topics.find(topic => topic.title && titleKey(topic.title) === key)
  if (exact)
    return exact
  // A button label can be a complete request on the assistant tab.
  if (/^(?:我的(?:消息|收藏|日程)|设置课表|添加个人课程|先创建空课表|编辑首页|同意并开通社区|加入近期|每日签到|签到与称号|校园火花|新建事项|助手动作|查共同空档|邀同学填报|学期管理|新建学期|撤销本次调整|只改这一次|停这一次)$/.test(key)) {
    const article = guide.topics.find(topic => topic.aliases?.includes(key))
    if (article)
      return article
  }
  const workflow = describedWorkflow(q)
  if (workflow)
    return guide.topics.find(topic => topic.id === workflow)
  if (!allowsGuide(q))
    return
  const match = operations.find(([, pattern]) => pattern.test(q))
  if (match)
    return guide.topics.find(topic => topic.id === match[0])
  // A short noun such as “复习资料” also appears in campus searches.
  // Use article aliases only after the wording identifies a UI operation.
  if (interfaceControl.test(q) && describesInterface(q)) {
    const matches = guide.topics.filter(topic => topic.aliases?.some(alias => q.includes(normalize(alias))))
    if (matches.length === 1)
      return matches[0]
  }
}

const rankProductIntent = intentRanker(model)
// A topic resemblance cannot establish a new capability, a second request, or a school requirement.
const currentApp = /(?:这个|这款|咱们的?|你们的?|当前的?|正在用的)(?:校园)?(?:小程序|应用|app)|(?:小程序|江粤校园)[里内上中]|江粤校园(?:能|可以|支持|要)/
const featureRequest = /想|需要|会不会|能否|能不能|[能吗么呢]|可以|可不可以|是不是|是否|支持|要不要|行不行|还得|怎么|怎样|如何|哪[里儿个]|看见|看得到/
// Tool permission only. A real answer still requires the model to identify a topic and read its text.
export function mayConsultProductGuide(question) {
  const q = normalize(question)
  if (!currentApp.test(q) || !featureRequest.test(q) || outsideFeatureHelp(q))
    return false
  return !asksCampusPolicy.test(q) && !needsSchoolCalendar(q) && !schoolFact.test(q) && !separateRequest.test(q) && !asksForOthersPrivateMessages(q) && !isExternalReplyQuery(q)
    && !/学校(?:通知|政策|办法|标准)|报名(?:期限|截至)|录取|校车|(?:公交|班车).{0,10}(?:等车|候车|到站)|哪里(?:等车|集合)|几月|啥时放假/.test(q)
}

export function suggestProductGuideTopic(question, guide) {
  const q = normalize(question)
  if (q.length < 4 || q.length > 140 || !allowsGuide(q) || separateRequest.test(q) || schoolFact.test(q) || unsupportedAction.test(q))
    return
  const result = rankProductIntent(q)
  // A directory entry's location and a delivery status need evidence beyond
  // the shared wording of the directory and feedback controls.
  if (result.id === 'places-services' && /(?:设施|服务)(?:列表|目录)(?:[中里上内]的?|的)/.test(q)
    && !/打开|点[进开]|详情|入口|页面|按钮|筛选|分类|怎么进/.test(q)) {
    return
  }
  if (result.id === 'material-feedback' && /[没未](?:接通|连接)/.test(q) && !/纠错|反馈|收件箱|维护者/.test(q))
    return
  // Generic words like “第一” and “是什么” also occur in trivia. A tour
  // needs a reference to this app, its controls, or a first-time visitor.
  if (result.id === 'getting-started' && !/江粤|校园|小程序|小粤|应用|软件|app|底[部栏下]|功能|导航|新生|新同学|入门|首次|(?:刚|初次|头回|第一次)[进来用装]|这(?:[里个是]|玩意)|你[能会是]/.test(q))
    return
  if (result.id !== 'outside' && result.score >= model.minimumScore && result.margin >= model.minimumMargin)
    return guide.topics.find(topic => topic.id === result.id)
}
