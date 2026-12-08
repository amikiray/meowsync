import { ref } from 'vue'
import { musicApi, qqStatusReset } from '../api/music.js'

// 服务端能力投影（MA provider status 同思路）：持凭据的一侧算好布尔事实，
// 前端只消费不猜测。缺省=无凭据（保守方向——误判不可播好过展示死链）
export const serverCaps = ref({ qq: { loggedIn: false } })

let loaded = false
// 世代戳：初载与 refresh 并发时旧响应后着陆会把新凭据态盖回陈值
let capsSeq = 0
export async function loadServerCaps() {
  if (loaded) return
  loaded = true
  const seq = capsSeq
  try {
    const qq = await musicApi.getQqStatus()
    // getQqStatus 内部吞错并返回 { loggedIn: null }：null 表示探测失败，
    // 必须释放 loaded 锁避免首探瞬断导致 QQ VIP 曲目整会话被误隐藏
    if (qq?.loggedIn === null) {
      if (seq === capsSeq) loaded = false
      return
    }
    if (seq === capsSeq) serverCaps.value = { qq }
  } catch {
    if (seq === capsSeq) loaded = false
  }
}

// 设置页改完 cookie 类凭据后重取——loaded 闩防的是重复拉，不是终身一次。
// qqStatusReset 同挂：qqLoggedIn（music.js 的 /qq/status 会话级 memo——
// 死腿文案/QQ 歌单导入引导 toast 的登录态判据）是独立于 serverCaps
// 的第二份缓存，只刷 caps 不复位会让新凭据态在消费侧继续吃陈旧 false
// 到整页刷新
export function refreshServerCaps() {
  loaded = false
  capsSeq++
  qqStatusReset()
  return loadServerCaps()
}
