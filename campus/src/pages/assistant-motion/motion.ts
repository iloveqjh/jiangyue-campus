// Generated from the approved Xiaoyue motion artwork and timing.
export const motionBody = '/pages/assistant-motion/static/body.png'

export const eyeGlints = [
  { left: '5.41667%', top: '43.75000%' },
  { left: '5.41667%', top: '77.08333%' },
  { left: '28.83333%', top: '45.00000%' },
  { left: '53.83333%', top: '9.30556%' },
  { left: '82.00000%', top: '9.30556%' },
  { left: '32.00000%', top: '74.44444%' },
  { left: '55.41667%', top: '77.08333%' },
] as const

export const motionActions = {
  idle: { label: '待机', duration: 0 },
  greet: { label: '见面', duration: 1350 },
  tap: { label: '被点一下', duration: 900 },
  look: { label: '环顾', duration: 2050 },
  listen: { label: '倾听演示', duration: 2400 },
  think: { label: '思考', duration: 0 },
  check: { label: '查资料', duration: 0 },
  reply: { label: '开始回应', duration: 900 },
  success: { label: '完成', duration: 1450 },
  sorry: { label: '没完成', duration: 1550 },
  sleep: { label: '休息', duration: 0 },
  wake: { label: '醒来', duration: 1500 },
  celebrate: { label: '庆祝', duration: 1800 },
  bye: { label: '再见', duration: 1500 },
  still: { label: '静态', duration: 0 },
} as const

export type MotionAction = keyof typeof motionActions
