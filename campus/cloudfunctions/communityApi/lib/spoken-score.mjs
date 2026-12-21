const peer = /同桌|室友|舍友|同屋|同学|朋友|别人|他人|[他她]/u
const self = /我|本人|自己/u
const lookup = /[查看翻瞅瞧读问]|调取|列出|告诉|多少|几分|第几/u

function recordOwner(clause) {
  // “帮我/我想查” identifies the requester, not necessarily the owner.
  const object = clause.replace(/给我|替我|帮我|让我|我(?:想|要|能不能|可不可以|可以)(?:了解|知道|[查看问翻瞧])/gu, '')
  if (peer.test(object))
    return 'other'
  if (self.test(object))
    return 'self'
}

// Identify the kind of record, its owner and the lookup independently. A short
// neighboring clause can identify whose score is wanted without repeating the noun.
export function spokenScoreAudience(question) {
  const parts = question.normalize('NFKC').replace(/\s+/g, '').split(/[，,。！？!?；;]/u)
  let audience
  let detachedOwner
  for (const part of parts) {
    const numeric = /(?:考(?:[了得到]|的是)?|拿(?:了|到)|得了)(?:多少分?|几分)/u.exec(part)
      || ((self.test(part) || peer.test(part)) && /(?:多少分|几分)(?=[呀啊呢吗吧了]*$)/u.exec(part))
    const named = /成绩单?|分数(?!线)|绩点|考[得的](?:怎么样|怎样|咋样|如何|好不好)|(?:考试|测验|期[中末]|补考)的?(?:结果|得分)|(?:卷面|平时|总评)分数?|考分/u.exec(part)
    const score = named || numeric
    if (!score) {
      if (/^(?:要查的?是?|查的是|指的是|是|说的是)?(?:我自己|我本人|本人|自己|[我他她]|我的?(?:同桌|舍友|室友)|同桌|室友|舍友|同学|别人|他人)的?(?:那份)?[呢啊呀]?$/u.test(part)) {
        const who = recordOwner(part)
        if (who === 'other' || !detachedOwner)
          detachedOwner = who
      }
      continue
    }
    const rest = part.slice(score.index + score[0].length)
    if (/^(?:[科门次人天题道钟熟算才]|分钟|学分|能过|可以过|及格|合格|达标)/u.test(rest)
      || /^的?(?:要求|门槛|标准|计算|构成|规则|复[核查]|办理|申请|查询(?:办理)?流程|公布时间|发布时间|入口|页面)|^是?(?:怎么|如何)(?:算|评|折算)|(?:多少分?|几分)才[能算够]|(?:什么时候|何时|哪天|多久)(?:公[布示开]|发布)/u.test(rest)) {
      continue
    }
    // A threshold or credit rule is the subject of the number, even if a student asks in the first person.
    const before = part.slice(0, score.index)
    if (/(?:及格线|合格线|分数线|评分标准|考试规则|奖学分|奖励学分|奖学金(?:门槛|要求)|要求的|最低(?:要求的?)?)[^，。？！]{0,8}$/u.test(before))
      continue
    const who = recordOwner(part)
    if (who === 'other')
      return 'other'
    if (who === 'self')
      audience = 'self'
    else if (!audience && (numeric || lookup.test(part) || before.endsWith('的')))
      audience = 'unspecified'
  }
  if (audience)
    return detachedOwner === 'other' || audience === 'unspecified' ? detachedOwner || audience : audience
}
