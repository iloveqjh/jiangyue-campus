// Rank published section headings using the same character pairs on the client and server.
export function rankSections(question, sections) {
  const words = question.toLowerCase().match(/[\u4E00-\u9FFF\da-z]+/g) || []
  return sections.map((section) => {
    let score = 0
    for (const word of words) {
      for (let i = 0; i + 1 < word.length; i++) {
        if (section.title.includes(word.slice(i, i + 2)))
          score++
      }
    }
    return { section, score }
  }).sort((a, b) => b.score - a.score)
}

export function asksBoardingPlace(question) {
  return /候车点|乘车点|上车点|等车点|上车位置|候车位置|(?:哪[里儿]?|什么地方|什么位置)[^，。？！?]{0,7}(?:上车|乘车|搭车|坐车|候车|等(?:车|公交|巴士)?)|(?:上车|候车|等车|乘车).{0,6}(?:在哪|哪里|哪儿|哪个站)|(?:等车|候车).{0,8}(?:站牌|路牌)|(?:站牌|路牌).{0,8}(?:等|对吗|对不对)/.test(question)
}

export function boardingDirections(question, ranked) {
  if (!asksBoardingPlace(question) && !/候车|乘车点|上车点|等车|站牌|路牌/.test(question))
    return
  const places = ranked.filter(hit => /候车点|乘车点|上车点|等车点|候车位置|乘车位置|上车位置|乘车地点|候车地点|上车地点/.test(hit.section.title)
    && !/已停用|旧址|已撤|已过期|已失效|历史/.test(hit.section.title) && hit.section.text.trim())
  if (places.length !== 1)
    return
  const boarding = places[0].section
  const directions = ranked.filter(hit => hit.score > 0 && /^(?:去|前往|开往)|方向/.test(hit.section.title))
  // A tied destination is not evidence to choose one direction. The common stop remains useful.
  const direction = directions[0]?.score > (directions[1]?.score ?? 0) ? directions[0].section : undefined
  return { boarding, direction, text: direction && direction.text !== boarding.text ? `${boarding.text}\n${direction.text}` : boarding.text }
}

// A general service description cannot establish whether a particular credential is accepted.
const credentialUses = [
  /开柜|开箱|开(?:快递|储物)?柜门|打开(?:快递|储物)?柜/,
  /代取|代领/,
  /取件(?!码)|(?:领取|[取拿领提])[走回到出]?(?:自己的|我的|这个)?(?:快递|包裹|快件)|(?:快递|包裹|快件)(?:取走|领走|拿走)/,
  /进馆|入馆|进入图书馆/,
  /借书(?!证)|借阅(?![证卡])/,
]
// Keep the type and form of the document. Only remove the redundant campus prefix
// on 一卡通; an institution may have different rules for 学生证、校园卡 and 一卡通.
const certificate = /(?:电子|临时|实体|纸质){0,2}(?:学生证|身份证|宿舍证|住宿证|借书证|借阅证|工作证|校园卡|饭卡|借阅卡|(?:校园)?一卡通|入学通知书)(?:的?(?:原件|复印件|照片|截图))?/g
function normalizeCertificate(document) {
  return document.replace('校园一卡通', '一卡通').replace(/的(?=原件|复印件|照片|截图)/g, '')
}
export function mentionsCredential(clause, document) {
  return Array.from(clause.matchAll(certificate), match => normalizeCertificate(match[0])).includes(document)
}
export function credentialQuestion(value) {
  const question = value.replace(/\s+/g, '')
  if (!/能不能|可不可以|行不行|可以|能否|是否|允许|认可|接受|代替|替代|[吗么嘛不][啊呀呢]?[？?。！!]*$/.test(question))
    return
  const documents = [...question.matchAll(certificate)].filter((match) => {
    const before = question.slice(0, match.index)
    const after = question.slice(match.index + match[0].length)
    return !/(?:没|忘了|忘记)(?:带|拿)$/.test(before) && (/(?:[凭拿用持带刷]|只有|只剩|出示)(?:着|上)?(?:本人的?|自己的?|我的|一张)?$/.test(before)
      || /^(?:可不可以|能不能|可否|能否|是否|能|可以|行吗)/.test(after))
  })
  if (!documents.length)
    return
  // Borrowing can be part of a credential name, and collecting on behalf of
  // another student is a different condition from ordinary collection.
  const actions = question.replace(certificate, '').replace(/代取(?:件|快递|包裹)|代领(?:快递|包裹)/g, '代领')
  const operations = credentialUses.flatMap((pattern) => {
    const label = pattern.exec(actions)?.[0]
    return label ? [{ label, pattern }] : []
  })
  if (operations.length)
    return { documents: [...new Set(documents.map(match => normalizeCertificate(match[0])))], operations }
}

export function requestedAppDeliveryChannel(value) {
  const question = value.replace(/\s+/g, '')
  const channel = /短信|邮件|邮箱|微信(?!小程序|号)/.exec(question)?.[0].replace('邮箱', '邮件')
  if (!channel || !/订阅|订.{0,3}提醒|自动|定时|推送|推到|每天|每周|每日|发给我|提醒我/.test(question))
    return
  const personalSubscription = /(?:我还?(?:[想要能]|可不可以|可以)|帮我|替我)(?:在.{0,12}小程序[里内上]?)?.{0,4}(?:订阅|订.{0,3}提醒|开.{0,2}提醒)/.test(question)
  if (personalSubscription || /江粤|(?:本|这个|咱们的?|让)小程序|小程序[里内上]|^小程序|校园助手|(?:让你|请你|你能)(?:帮我)?(?:自动|每天|定时|发)/.test(question))
    return channel
  // A student can ask the assistant to send an update without naming the app.
  // Keep questions about an office's own notices and submissions in the school directory.
  const addressed = /^(?:请问[，,]?)?(?:能不能|能否|能|可不可以|可以|请|麻烦|你能)?(?:帮我|替我|给我|向我|往我|[把寄发]|每天|每日|每周|定时|自动|推送|让[你它])/.test(question)
  const recipient = /[给往到至向](?:我|本人)的?(?:电子)?(?:邮箱|手机|微信)|(?:发|寄|推送?)(?:给|到)我/.test(question)
  if (addressed && recipient && /推送|推到|寄|发送|发到|发给|通知我|提醒我/.test(question))
    return channel
}

// 私信我 can be a verb and recipient, not a request for the sender's mailbox.
const receivedReply = /(?:私信|私聊|私密回复)(?:了|过)?给?我(?!的?(?:同桌|室友|舍友|同学|朋友))|(?:给我发来?|发给我|我收到)的?(?:一条)?(?:私密回复|私信)/

export function isExternalReplyQuery(value) {
  const q = value.normalize('NFKC').replace(/\s+/g, '')
  const channel = /邮件|邮箱|短信|朋友圈|微信(?:班级)?群|班级群|班群|qq群|微信(?:私聊|聊天|消息|[里上])/i
  const conversation = /回复|回信|回我|回了我|给我回|评论|留言|私信|私聊|互动提醒|聊天记录|群消息/
  return channel.test(q) && conversation.test(q)
}

export function asksAboutReceivedPrivateReply(value) {
  const question = value.normalize('NFKC').replace(/\s+/g, '')
  if (isExternalReplyQuery(question))
    return false
  const received = receivedReply.exec(question)
  if (!received)
    return false
  const after = question.slice(received.index + received[0].length)
  const before = question.slice(0, received.index)
  const item = /^(?:的?(?:那|这)?(?:一?条)?(?:消息|回复|内容|提醒|通知))?[,，]?/
  const navigation = /^(?:我[要该]?)?(?:[从在去上]?哪[里儿]?(?:(?:能|可以)?(?:查看|打开|[看找查])[到见]?)?|怎么(?:查看|打开|找到|看)|入口在哪[儿里]?)[啊呀呢吗?!.。]*$/
  return navigation.test(after.replace(item, ''))
    || /(?:怎么|在哪[儿里]?|哪里|从哪).{0,4}(?:查看|看|找)(?:一下)?(?:同学|同桌|朋友|别人|[他她])$/.test(before)
}

// Remove the student's own recipient phrase, retaining any separate request about another person.
export function asksForOthersPrivateMessages(value) {
  const question = value.normalize('NFKC').replace(/\s+/g, '').replace(receivedReply, '本人收件').replace(/在(?:校园墙|江粤校园|小程序|社区)[里内中]?(?=收到的|发出的)/g, '')
  const privateThread = /(?:仅限?|只(?:有|限)?)(?:双方|两人|当事人)(?:可见|能看)|私密(?:评论|回复|对话)/.test(question)
  if (privateThread && /偷看|窥探|偷读|非本人|[那这]?[两俩几]人(?:之间)?的/.test(question))
    return true
  const outsider = /(?:没有?|并未|未曾?)(?:参与|参加|加入)|(?:并非|不是)(?:当事人|参与者|双方之一|其中一方)|旁观者|第三方/.test(question)
  if (privateThread && outsider && /[看查读]|浏览|访问|打开/.test(question))
    return true
  return /(?:同桌|室友|舍友|同学|朋友|别人|其他人|他人|[他她]们?)(?:那边|个人|本人|账号[里内]|帐户[里内])?(?:的|收到的?|发出的?|发给别人的)?(?:私[密人](?:回复|评论|消息)|私下的?回复|私信|私聊(?:消息|记录)?|站内的?(?:信|消息|回复)|收件箱)/.test(question)
    || /(?:私[密人]回复|私信|站内(?:信|消息)|收件箱).{0,12}(?:[看查读]|打开)(?:一下)?(?:我[们的]?)?(?:同桌|室友|舍友|别人|其他人|他人|[他她]们?)的/.test(question)
}

export function keepsAccountOrInboxLocal(value) {
  const question = value.normalize('NFKC').replace(/\s+/g, '')
  return /密码|验证码|口令|校验码|重置码|恢复码|(?:重置|重设|登录|找回)凭[证据]|[账帐]号(?:是(?!否)|为(?!什么)|[:=])|(?:password|passwd|session[_-]?token|otp)[:=]/i.test(question)
    || asksForOthersPrivateMessages(question) || receivedReply.test(question) || isExternalReplyQuery(question)
}

export function asksForOthersCourses(value) {
  const question = value.normalize('NFKC').replace(/\s+/g, '')
  return /(?:同桌|室友|舍友|同学|别人|其他人|他人|[他她]们?)(?:本人)?(?:这学期|本学期)?的(?:课程?表|选课(?:记录|结果)|课程(?:安排)?)(?!安排|资料|资源|笔记|教材|目录|介绍|公开|申请|办理|查询流程|流程)/.test(question)
}

// Match the requested facility in the original passage, not a section label.
// A ban on carrying power banks, for example, says nothing about borrowing one.
const facilities = [/坡道|斜坡/, /无障碍(?:卫生间|厕所|洗手间)/, /电梯|升降梯/, /充电宝|移动电源/, /储物柜|寄存柜/, /雨伞|借伞/, /饮水机|直饮水/]

export function facilityEvidence(question, passages) {
  if (!/吗|么|有没有|是否|能不能|能否|可不可以|有无|支持|可借|借到|可否|能借/.test(question))
    return
  const requested = facilities.filter(pattern => pattern.test(question))
  const lending = /借|租/.test(question)
  // Unknown equipment still needs evidence. Plain titles and unrelated directions
  // do not answer an explicit "能借…吗" question.
  if (!requested.length) {
    const item = /(?:能否?|可以|可不可以|能不能)(?:借用?|租借?|租用)([\p{Script=Han}a-z0-9]{2,10}?)[吗么嘛呢呀啊]?[?？。！!]*$/iu.exec(question)?.[1]
    if (!item || /^(?:图书|书籍|书本|阅|书证)/u.test(item))
      return
    requested.push(new RegExp(item, 'iu'))
  }
  const matched = new Set()
  for (const pattern of requested) {
    const matches = passages.filter(body => body.split(/[。！？；;\n]/u).some((sentence) => {
      if (!pattern.test(sentence) || /隔壁|对面|附近|另一家|旁边的|其他服务点/.test(sentence))
        return false
      if (!lending)
        return true
      const item = pattern.exec(sentence)[0]
      const index = sentence.indexOf(item)
      return /(?:借用?|租借?|租用|出租|借出|出借)(?:[一两几]?[个把台只]|共享|便携)?$/.test(sentence.slice(0, index))
        || /^[^，,。；;\n]{0,8}(?:外借|借用|出租|租用|租借|出借)/.test(sentence.slice(index + item.length))
    }))
    if (!matches.length)
      return ''
    for (const body of matches) matched.add(body)
  }
  return [...matched].join('\n')
}
