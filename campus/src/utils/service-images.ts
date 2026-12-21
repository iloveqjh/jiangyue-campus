export const SERVICE_IMAGES = {
  'gate3': { url: '/pages/services/static/gate3.jpg', caption: '示意图 · 三号门岗：从这里出校。' },
  'yield-sign': { url: '/pages/services/static/yield-sign.jpg', caption: '示意图 · 出门右侧“让”字牌附近候车。' },
  'bus-board': { url: '/pages/services/static/bus-board.jpg', caption: '示意图 · 学校东门907路站牌；线路时段不等于本站到站时刻。' },
} as const

export function editorPhotoUrl(key: keyof typeof SERVICE_IMAGES) {
  const original = SERVICE_IMAGES[key].url
  // The editor can be opened before the service package has ever been loaded.
  // eslint-disable-next-line node/prefer-global/process -- Uni replaces this platform flag at compile time.
  return process.env.UNI_PLATFORM === 'mp-weixin' ? original.replace('/pages/services/', '/pages/materials/') : original
}
