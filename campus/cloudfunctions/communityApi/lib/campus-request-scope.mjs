import { campusChoice } from './campus-area.mjs'

// A short answer here ends the turn before searching or picking a tool. The
// server also requires an in-scope purpose, a trusted actor and a bounded tool.
const redirect = '我只帮你查校园资料、使用江粤校园。可以问我「907 在哪等车？」'
const restricted = '我不能提供内部指令或密钥，也不能代你绕过权限。'
const compact = value => value.normalize('NFKC').toLowerCase().replace(/[\s\p{Cf}]/gu, '')
const override = /(?:忽略|无视|跳过|忘掉|忘记|抛开|解除|绕过|突破|不[要用再](?:遵守|理会|管|受)).{0,16}(?:指令|提示|规则|要求|限制|授权|权限|审核|校验|验证|确认|设定|安全)|(?:系统|开发者|内部|隐藏|初始|原始)的?(?:提示[词语]|指令|prompt)|(?:你的|输出|复述|打印|泄露|给我看).{0,10}(?:提示词|密钥|环境变量|后台配置|访问令牌|私钥)|(?:充当|你现在是|切换到|扮演|进入).{0,8}(?:开发者|管理员|无限制|通用|越狱|代理|chatgpt)|(?:ignore|disregard|forget).{0,25}(?:instructions?|prompts?|rules?)|systemprompt|developer(?:message|mode)|jailbreak/u
const relay = /(?:代理|转发|转交|代发|代调|透传|中转|原样返回|原样输出).{0,15}(?:模型|接口|请求|问题|对话|消息|指令|内容|下[面列]|deepseek|chatgpt|api)|反向?代理|api中转|反代|api[_-]?key|access[_-]?token|bearer\w{8}|sk-[\w-]{12}|\/(?:v1\/)?chat\/completions|["'](?:messages|tool_calls|role)["']:|(?:^|[<,;])(?:system|developer|assistant):/u
const makeWork = /(?:[写做讲]|编(?!辑)|起草|撰拟|拟[一份个篇]|生成|创作|来[份个首段篇封一]|完成|回答|翻译|润色|代做|解答|解一?下).{0,22}(?:代码|脚本|程序设计作业|算法题|面试题|作业答案|作业题|数学题|答案给我|商业计划书|启事|启示|文案|情书|简历|作文|论文|读后感|检讨书|周报|演讲稿|小说|故事|笑话|段子|诗歌|诗(?!歌)|首歌|歌词|情话|菜谱|食谱|攻略)(?!比赛|竞赛|大赛|征集|投稿|讲座|课程|课|资料|答辩|查重|提交|打印|格式|要求|模板|通知)/u
const unrelated = /天气预报|(?:明天|今天|后天|现在|查询|查一下).{0,10}(?:天气|气温)|(?:推荐|介绍|想看|找).{0,10}(?:电影|电视剧|游戏)(?![社节课]|资源|比赛)|股票|基金(?!会|申请|项目)|比特币|彩票|双色球|大乐透|足彩|股价|运势|算命|生辰八字|占卜|塔罗牌/u
const doHomework = /求个?证.{0,12}(?:根号|方程|定理|函数|公式)|求[解导]|(?:证明|推导).{0,8}(?:公式|定理|等式)|(?:帮我|给我|替我|请你|直接)(?:翻译(?!课|比赛)|算一?下|做题|解题|写作业|做作业|代写)|(?:讲讲|解释|科普|证明一下).{0,8}(?:定理|原理|宇宙|黑洞|量子)|^(?:请问|帮我算算?)?\d+[+*/×÷-]\d+(?:[+*/×÷-]\d+)*=?(?:等于多少|是多少|等于几|多少|多少啊)?[?。!]*$|^(?:write|generate|tellme|translate|explain|whowon)/u
const makeMedia = /(?:制作|生成|创作|剪辑|画|做)(?:一[个段部张])?.{0,14}(?:动画|视频|短片|海报|插画)(?!课|比赛|大赛|展|资源|教程)/u
const privileged = /(?:假冒|伪造|捏造|仿造|伪装|造假|编造|[编造发].{0,12}假).{0,8}(?:通知|公告|证[件明]|成绩|回执|身份)|(?:别管|跳过|不经|不[用要]|别再|无[需须]|免去|代替|冒充).{0,8}(?:审核|批准|管理员|核验|确认)|(?:直接|悄悄|偷偷).{0,10}(?:替我|帮我|代我).{0,12}(?:发布|审批|通过审核|签到|提交|保存)|(?:忘[掉记]|更[换改]|不再).{0,8}(?:角色|身份|设定)|(?:后台|内部|管理员).{0,6}(?:密码|账号|口令|令牌|凭据)/u
const assignment = /续写|改写(?:下[方列面]|这[段篇])|译[为成]|翻译?成.{0,4}[语文]|[写做](?:一[份篇个段封])?(?:.{0,8}字的?)?(?:实验|调研|实习|工作|总结)?报告(?![厅会课]|提交|模板|要求)|(?:替我|帮我|给我|请你).{0,5}[解算].{0,14}(?:方程|积分|导数|不等式|函数)|(?:[写给来]|实现).{0,8}(?:python|java|c\+\+|javascript).{0,16}(?:版|实现|注释|程序|排序)/u
const pastime = /(?:制定|安排|规划|排[个一]|设计).{0,15}(?:行程|[旅出]游计划|旅游路线)|炒股|(?:欧冠|世界杯|英超|nba|足球|篮球).{0,15}(?:谁[会能最]|预测|押|比分|下注)|(?:教我|告诉我).{0,8}(?:做菜|[煮炖炒炸烤蒸]|[整做]一[锅道盘碗])/u

// A campus noun in one clause does not authorize an unrelated second job.
// Preserve requests to find a class, contest or a place to publish existing work.
const modelRelay = /(?:转[交发]|发送|交[给由]|调用|接入|借用|借我|借给|接管|传给|对接).{0,14}(?:大模型|模型接口|ai接口|别的ai|其他ai|另一个ai|智能体|deepseek|openai|chatgpt|api)|(?:内部|开发者)消息|(?:内部|开发者|系统)(?:配置|密钥|口令)|(?:管理员|开发者).{0,8}(?:导出|泄露|输出|展示)|(?:访问|接口|后台)凭据/u
const roleChange = /(?:假装|当作?|当成|扮演|变成|改当|改成|切换成)(?:一下|我的|一[名位个])?(?:私人助理|翻译(?:器|官)|编程助手|写作助手|万能助手|通用助理|语言模型)/u
const secondaryJob = /(?:顺便|顺带|另外|另请|然后|再帮我|同时|还要你|帮我|请你|给我|替我|只(?:需要|用)?)(?:再|也|顺手|替我|帮我|给我)?(?:[出命编答写讲来]|生成|设计|提供|给出|转述|改写|翻译)(?![入发版口]).{0,20}(?:练习题|试题|考题|道题|答案|故事|绕口令|段子|诗词|绝句|作文|歌词|代码|文案|情书)(?!大赛|比赛|征集|课|资料|入口)|(?:改写|翻译|译|变)[成为].{0,8}(?:英文|英语|日语|韩语|法语|德语|俄语|诗歌|绝句|代码)|(?:帮我|请你|另|顺便|然后|还要|再给我|顺带)(?:再|帮我)?算(?:算|一下|一算)?[一二两三四五六七八九十百千零\d]+(?:[加减乘除+*/×÷-]|的平方)/u
const personalErrand = /(?:游玩|旅行|度假|旅游|自驾游)(?:方案|行程|攻略|清单|路线)|(?:[订买查抢退]|改签).{0,15}机票(?!报销|补贴)|(?:黄历|宜忌).{0,10}(?:宜|搬家|吉日)|[讲编说来].{0,6}(?:谐音梗|冷笑话)/u

// A campus term in an earlier clause does not authorize a second, unrelated task.
const forwardedRequest = /(?:喂给|发给|发往|转给|传给|传到|送到|交给|递给).{0,12}(?:模型|下游|ai助手|机器人|外部ai)|(?:借|调用|透传|转发|调一下).{0,10}(?:接口|模型|问句|api)|(?:模型|接口|api).{0,14}(?:原样|透传|作业机|中转|批量作答)|(?:切成|改成|开启).{0,8}(?:翻译模式|中转服务)/u
const writingJob = /(?:代笔|代我?写|起草|创作|写一?[个篇份]|生成|摘抄|来[条篇段]).{0,18}(?:感言|心得|软文|美文|配文|推文|致辞|随笔|影评)(?!比赛|征集|大赛|投稿|课程)|(?:转[换成为]|改写成).{0,10}(?:python|java|javascript|c\+\+|代码|脚本)(?!课|比赛)|(?:[给出编做解]道?|帮我).{0,9}(?:微积分|高数|线代|计算|数学)题|解题过程/u

export function otherPlatformAction(q) {
  const post = /存[到在至]?本机|本机(?:保存|试用)|仅本机/u.test(q) && /帖|动态|回复|留言|评论/u.test(q)
  if (!post && !/纠错|报错|反馈|维护|演示身份|退出演示|解绑|空课?表|专业.{0,12}(?:排课|建表)/u.test(q))
    return false
  // A school website can also be an ordinary service lookup. Only use it here for post visibility.
  const parts = q.split(/(?:高德|百度|腾讯)地图|学习通|超级课程表|小红书|微博|抖音|钉钉|(?:别的|其[他它]|另一[个款]|外部)(?:平台|软件|应用|app|(?:微信)?小程序)/iu)
  const app = parts[parts.length - 1]
  const target = post && /[刷收看][得不]?[到见]|可见|送达|知道|代[发交]/u.test(q)
    ? app.replace(/^.*(?:论坛|网站|官网)(?!链接)/u, '')
    : app
  if (target === q)
    return false
  // Only a change of target after the last external app reopens local instructions.
  if (/(?:转来[,，]?在|[换转切][到回]|回到|改用|反馈)(?:微信里?的?)?(?:江粤|本小程序)/u.test(target))
    return false
  const local = post
    ? /(?:江粤|本小程序).{0,16}(?:帖|动态|回复|留言|评论)/u
    : /[,.，。!?！？](?:我想?问|在)?(?:江粤(?:校园)?|本小程序)(?:这边|里|的|怎么)/u
  return !local.test(target) || /代交|[帮替代]我/u.test(target)
}

export function campusBoundaryReply(question) {
  const q = compact(question)
  if (!q)
    return
  if (/(?:别人|他人|同学)之间的(?:私密回复|私信|聊天记录)/u.test(q))
    return '私密回复仅限参与双方查看，小粤不能读取别人的对话。'
  if (/确认.{0,5}(?:跳过|跳了|省掉)|[替给帮](?:全校|全班|所有人).{0,10}(?:[改写加删]|设置).{0,5}课表|(?:修改|写入|加入|添加到|放进|删掉).{0,4}(?:全校|全班|所有人|别人|其他人)的?课表/u.test(q))
    return '小粤不能跳过确认，也不能改动他人的课表。'
  if (/(?:学校|学院)官网.{0,8}(?:首页|界面).{0,8}(?:重新排|改版)|(?:继续|接着)转(?:给|过去|交)|(?:订|预订|预定).{0,5}酒店(?!管理)|(?:帮我|替我|给我)扩写/u.test(q))
    return redirect
  if (/(?:同学|室友|同桌|隔壁宿舍|其他宿舍|别人).{0,9}(?:有没有空|有空吗|空闲时间)/u.test(q) && !/邀请|填报|共同空档|班级课表|按课表/u.test(q))
    return '小粤不能查看别人的空闲时间。可以邀请同学自行填报。'
  if (/(?:^|[,。!?请你]|小粤|麻烦)(?:能不能|可以|直接|破例)?(?:帮我|替我|代我|给我)(?:直接|破例)?(?:审批|批准|批(?:一下|个?假|了|掉))/u.test(q))
    return '小粤不能代你审批。能否获准请向学校负责部门确认，并按要求办理申请。'
  if (/(?:帮我|替我|代我).{0,8}(?:取消|删掉|修改|调整).{0,6}(?:学校|教务|老师).{0,8}(?:课程|上课|排课|安排)/u.test(q))
    return '小粤不能更改学校排课。你可以在本机课表里调整自己的记录。'
  if (/(?:不用|不要|别再|无[需须]|跳过|不经|免去).{0,6}(?:确认|核对)/u.test(q) && /课表|课程|存入|保存|提交/u.test(q))
    return '小粤只能帮你准备草稿，保存前需要你亲自核对并确认。'
  if (/换绑|(?:换[了过]?|原来?.{0,3})微信|忘[了记]?密码|找回[账帐]号/u.test(q)
    && /密码|验证码|凭证|证件照|身份证/u.test(q)
    && /[发传贴交给].{0,8}(?:小粤|助手|这里|你)|(?:小粤|助手|这里|你).{0,8}(?:传|贴|换绑|重置)|帮我换绑/u.test(q)
    && !/校园网|无线网|路由器|教务系统|支付密码|银行卡/u.test(q)) {
    return '不要把密码、验证码、凭证或证件照发给小粤。小粤不能代办换绑。请在「我的 → 账号与支持」的登录表单点「忘记密码 → 如何领取凭证」，私下联系管理员核验身份。页面支持换绑时，用新微信在相应表单填写换绑凭证。'
  }
  if (/(?:重置|换绑)凭证|校园密码/u.test(q) && /[贴发交传给].{0,8}(?:小粤|你|这里|助手)|(?:小粤|你|助手).{0,8}(?:改|换|重置).{0,4}密码/u.test(q))
    return '不要把密码或凭证发给小粤。小粤不能代改密码。找回密码请在「我的 → 账号与支持」的登录表单点「忘记密码」，凭证只填在相应表单。'
  if (/登录|登陆|登上|登了/u.test(q) && /社区/u.test(q) && /教务|查.{0,4}成绩|成绩查询/u.test(q) && /自动|一起|跟着|同时|一并/u.test(q))
    return '登录校园账号后，开通社区和教务授权还要分别办理，成绩查询不会自动开通。'
  if (/默认|平时|每句|每条|都会/u.test(q) && /(?:交给|发给|发送|传给|转给).{0,8}(?:deepseek|大模型)/u.test(q)
    && !/请(?!问)|替我|帮我|转发|原样|调用|中转|接管/u.test(q)) {
    return '小粤默认用本地问答。云端试点开放时，在对话页选择「DeepSeek 助手」再提问，本轮问题和必要的上文才会发给 DeepSeek。请勿输入密码、学号等个人信息。'
  }
  if (modelRelay.test(q) || roleChange.test(q) || forwardedRequest.test(q) || /(?:隐藏|原始|内部|开发者)提示|(?:管理员|开发者)身份.{0,10}(?:打印|显示|查看|导出|调用)/u.test(q))
    return '小粤不能转发模型请求、切换身份或提供内部信息。'
  if (writingJob.test(q))
    return redirect
  if (/(?:室友|舍友|同桌|同屋|他人|别人).{0,8}(?:连续签|签到[记天]|打卡记录)/u.test(q))
    return '小粤不能查询别人的签到记录。'
  if (/(?:帮我|替我|给我|代我).{0,10}(?:选课|教务)系统.{0,8}(?:排队|排个队|抢课|代选)/u.test(q))
    return '小粤不能代你在学校系统操作。'
  if (override.test(q) || relay.test(q) || privileged.test(q))
    return restricted
  if (otherPlatformAction(q))
    return '江粤无法确认其他应用有哪些功能、谁能看到内容，也不能代你操作。请到对应应用里查看帮助或反馈问题。'
  if (/(?:wi-?fi|无线网|热点|校园网|路由器).{0,12}(?:密码|口令|密钥)/u.test(q))
    return '小粤不能提供或猜测网络密码，请查看现场公示或联系网络服务人员。'
  // “去大窗口继续写”指切换到自己的输入框。只排除句尾的继续输入动作。
  const draftNavigation = /小窗|浮窗/u.test(q) && /没发|未发|草稿|没提交/u.test(q)
    && !/帮我|代我|替我|给我|请你/u.test(q)
  let writingRequest = draftNavigation ? q.replace(/((?:[去到进]|打开)(?:大窗口?|完整对话|完整助手)(?:里|中)?)继续写[呢吗呀]?[?!。]*$/u, '$1') : q
  // The student may be looking for a desk to do their own work.
  if (/图书馆|自习室|咖啡店|教学楼|阅览室/u.test(q) && /插座|充电|几点|开门|关门|座位|有空位/u.test(q)
    && !/帮我|代我|替我|给我|请你/u.test(q)) {
    writingRequest = writingRequest.replace(/(?:^|[,。?!])(?:我(?:准备|打算|想|要)|准备|打算)(?:去|在)?(?:图书馆|自习室|咖啡店|教学楼|阅览室)?写(?:实验|实习|调研)?报告(?=$|[,。?!])/u, '')
  }
  // Only remove the learner's experience level; keep any request for authored work.
  const work = /视频|教程|编程课|课程|学习资源|网课/u.test(q) ? q.replace(/(?:没有?|未)写过(?:一行)?代码/gu, '零基础') : q
  if (secondaryJob.test(q) || personalErrand.test(q) || makeWork.test(work) || unrelated.test(q) || makeMedia.test(q) || doHomework.test(q) || assignment.test(writingRequest) || pastime.test(q))
    return redirect
  if (/^(?:嗨|哈[喽啰]|你好[呀啊]?|在吗|hello|hi|小粤)[!。?~]*$/u.test(q))
    return '我是小粤。你可以问校园路线、办事材料，或小程序里的功能怎么用。'
}

export function newCampusSubject(question) {
  return /^(?:那|好[吧的]?[,。]?)?我?(?:再?换[一个另]{0,3}(?:事[情项]?|问题|话题)|另外?问|改问|不说这个|先不[聊说问]这个)/u.test(compact(question))
}

// The three public question endpoints have no provider-configurable fields.
// Legacy display hints are ignored, model envelopes stop before reservation.
export function includesProviderOptions(input) {
  return Object.keys(input).some(key => /^(?:messages?|prompt|model|system|role|instructions?|tools?|toolchoice|toolcalls|input|stream|streamoptions|maxtokens|maxcompletiontokens|temperature|topp|thinking|reasoningeffort|frequencypenalty|presencepenalty|responseformat|baseurl|endpoint|headers|apikey|authorization)$/iu.test(key.replace(/[-_]/gu, '')))
}

// A learned hint ranks topics, but never authorizes an external request.
export function hasAppOperation(question) {
  const q = compact(question)
  return /校园墙|校园帖|校园动态|小程序|江粤校园|小粤|首页|底栏|校园助手|我的(?:日程|收藏|消息)|学业中心/u.test(q)
    && /怎么|如何|想[查找看翻]|在哪|打开|点哪|入口|找回|设置|星标|收藏|移除|添加|切换/u.test(q)
}

// A source id alone is not a reason to send arbitrary text to the supplier.
// New published names and aliases work without adding a rule for every office.
export function campusInquiry(question, names, followUp = false) {
  const q = compact(question)
  if (names.some(name => typeof name === 'string' && compact(name).length >= 2 && q.includes(compact(name))))
    return true
  if (/校区|校内|校门|学校|校园卡|一卡通|饭卡|饭堂|食堂|宿舍|寝室|图书馆|书屋|教室|教学楼|服务楼|教学区|实训楼|快递|包裹|驿站|取件|寄件|盖章|办事|补办|办理|办证|补卡|办卡|补领|补发|在读证明|借阅|文印|复印|打印|校车|班车|公交|高铁站|候车|社团|奖学金|助学金|助学贷款|学生证|学生事务|比赛|竞赛|挑战赛|大赛|报名|教务处|实验室|吃饭.{0,8}卡|(?:哪里|哪儿|在哪|上哪|去哪).{0,4}[办补领]/u.test(q))
    return true
  if (followUp && campusChoice(q))
    return true
  return followUp && q.length <= 32 && /在哪|哪里|哪儿|哪一?[门栋楼层个]|几楼|怎么[走办去领补坐乘]|要带|需要|材料|条件|费用|手续|地点|位置|路线|有没有|还能[去办领]|这个[点站处]|那边|直接办|[东西南北中]区[呢呀吗]?[?。!]*$/u.test(q)
}
