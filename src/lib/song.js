// 歌单 id 谓词唯一真相源在 src/shared/predicates.js——
// re-export 保持既有调用面（App/SongList/PlaylistPanel/WatchView 均从此导入）
import { BV_TRACK_ID_RE, YT_TRACK_ID_RE, QQ_SONG_ID_RE, NETEASE_ID_RE, YT_ID_RE, FILE_TRACK_ID_RE,
  isLocalPlaylistId, isEphemeralPlaylistId, isSingleSongShellId, isFileTrackId } from '../shared/predicates.js'
import { resolveApiBaseUrl } from './api-base.js'
import { isImgProxyHost } from '../shared/img-proxy-hosts.js'
// 注意必须用 import + export 两段式：export {x} from 'y' 不绑本地作用域，
// 本文件函数体（songSource 等）直接用谓词时裸 re-export 会 ReferenceError
export { isLocalPlaylistId, isEphemeralPlaylistId, isSingleSongShellId, isFileTrackId }

// 上传资产的归属伪歌单——与服务端 routes/uploads.js 的 UPLOADS_PLAYLIST_ID 同源契约：
// file_ 曲的一切工件（audio/video/cover/lyrics）都经 file 端点按此 playlistId 取
export const UPLOADS_PLAYLIST_ID = 'local_uploads'

// file_ 曲工件 URL：与 downloadsApi.songFileUrl 同形但留在 lib 层——song.js
// 是纯函数库，不引 axios 链（api/uploads.js 经 http.js 拖实例副作用）。
// v 参数：换源后 URL 恒定，靠它戳破 <img>/<audio> 的 URL 键缓存
//（服务端 ETag 管 revalidate，img src 不变浏览器压根不 revalidate）
export function fileArtifactUrl(songId, kind, v) {
  const params = new URLSearchParams({ playlistId: UPLOADS_PLAYLIST_ID })
  if (kind) params.set('kind', kind)
  if (v != null) params.set('v', String(v))
  return `${resolveApiBaseUrl()}/downloads/songs/${encodeURIComponent(songId)}/file?${params}`
}

/** 歌曲是否 VIP 付费（App 与 SongList 共用同一谓词，避免两处过滤逻辑漂移） */
export function isVipSong(song) {
  return song?.fee === 1 || song?.privilege?.fee === 1
    || song?.qq?.payPlay || song?.qq?.vipOnly
}

/**
 * 凭据感知的"VIP 且不可播"判定（隐藏 VIP 过滤用）：qq payPlay 曲在服务端
 * 配了 QQ_COOKIE（含 VIP）时可播，不应被隐藏。caps 缺省/未拉取按无凭据
 * 保守处理（维持隐藏）。网易云 fee=1 无用户凭据通道，恒不可播。
 */
export function isVipUnplayable(song, caps) {
  if (!isVipSong(song)) return false
  if (song?.qq && caps?.qq?.loggedIn) return false
  return true
}

/** 艺人名兜底：ar||artists 数组 → "a, b"，空则 未知艺术家 */
export function songArtists(song) {
  const raw = Array.isArray(song?.ar) && song.ar.length
    ? song.ar
    : (Array.isArray(song?.artists) ? song.artists : [])
  return raw.map(a => (typeof a === 'string' ? a : a?.name)).filter(Boolean).join(', ') || '未知艺术家'
}

// 封面统一兜底：provider 曲封面在 al.picUrl；网易云曲另有顶层 picUrl /
// album.picUrl 形态——展示侧收口一条，比逐处 || 链少漂移。
// file_ 曲的封面是本地工件：扩展名由服务端登记行持有，客户端不推 URL——
// hasCover 位存在即走 file 端点（按行查 coverPath，任意图片扩展名都命中）
export function songCoverUrl(song) {
  // coverV 版本戳随换封面刷新——URL 不变 <img> 不会重取，视图会滞留旧图
  if (song?.file?.hasCover) return fileArtifactUrl(song.id, 'cover', song.file.coverV)
  return song?.picUrl || song?.al?.picUrl || song?.album?.picUrl || ''
}

// 占位基址解析兜底：让相对形也走 URL 语义判定；返回 null 的串连相对引用
// 都不成立（'http://[::1' 类畸形）——proxiedCoverUrl 靠它分流 fail-closed
// 空串与裸相对串透传两条路。基址 host 同时充当「入参本为相对形」的判据：
// s 自带宿主时会顶掉它，没被顶掉说明 s 是按本页基址解析的相对引用
const IMG_REF_BASE = new URL('http://img-proxy.invalid/')
function parseImgRef(s) {
  try { return new URL(s, IMG_REF_BASE) } catch { return null }
}

// 已是 /img-proxy 代理形判定：pathname 结尾 /img-proxy 且带 url 参数之外，
// 宿主必须可信——只认相对形（host 恰是占位基址，按本页解析天然同源）与
// `${API_BASE_URL}/` 前缀的绝对形（跨源 base 部署下自家服务的回环链）。
// 其余同形（evil.example/img-proxy?url=x、//evil/…、带端口/凭据形）不再
// 宿主盲判直通，交回主判定按非白名单归 ''——不做裸 includes 子串判，内嵌
// 片段（?next=/img-proxy?url=x）本就不该被误当已代理。前缀绝对形必须保活：
// coverSizeUrl 早退闸靠它挡 hdslb/126 子串改写腐蚀 url= 编码内明文
function isProxiedImgParsed(p, s, base) {
  if (!p.pathname.endsWith('/img-proxy') || !p.searchParams.has('url')) return false
  if (p.host === IMG_REF_BASE.host) return true       // 相对形——宿主是占位基址
  return base !== '' && s.startsWith(`${base}/`)      // 绝对形限本服务前缀
}

function isProxiedImgUrl(s) {
  const p = parseImgRef(s)
  return p !== null && isProxiedImgParsed(p, s, resolveApiBaseUrl())
}

// 白名单图床封面改走服务端 /img-proxy 代取（客户端直连 ytimg 等环境会裂图，
// 与 /audio-proxy 同口径）。fail-closed：「页面不对外部源站发被动请求」不变
// 式下，http(s) 非标端口 / userinfo / 非白名单域一律回 ''——宁可渲染端收
// 占位图，也不放浏览器直连源站（凭据本就不进我方 query/日志面）。透传面只
// 剩必同源或不外联的形态：非 http(s)（data:/blob:）、本服务工件（file_
// 封面）、同源相对链、占位基址可解析的裸相对串；连占位基址都拒收的畸形串
// 与反斜杠链（WHATWG 把 '\h'、'/\h' 升格成 //h 外联）同归 ''。
// 幂等：已代理形原样返回。node 无 DOM 时 resolveApiBaseUrl() 回 ''，
// 产出相对形 /img-proxy?url=…（测试与同源部署均合法）
export function proxiedCoverUrl(url) {
  // 首尾空白先剥——URL 解析器本就忽略外围空白，未剥前 '//host' 类升格判
  // 会被空格前缀绕过（'  //evil.com' 浏览器照打外联）
  const s = String(url || '').trim()
  if (!s) return s
  const probe = parseImgRef(s)
  if (!probe) return ''                    // 占位基址都拒 = 非合法引用——fail-closed
  const base = resolveApiBaseUrl()
  // 幂等：已代理形逐字节原样——宿主闸后只认相对形与本服务前缀绝对形
  if (isProxiedImgParsed(probe, s, base)) return s
  if (base && s.startsWith(base + '/')) return s                     // 本服务工件（file_ 封面等）
// 相对 URL（同源 '/...' 或裸相对 'covers/x.jpg'）：用 WHATWG probe 的宿主
  // 等价判定而非手写前缀——'/\\t/evil.com' 在浏览器会被剥除 \\t 后升格成外联，
  // 含反斜杠或控制空白的串一律 fail-closed 归 ''。
  // 跨端同步的相对形本地封面工件（/downloads/songs/file_…/file?…）：在开发分端口
  // 或显式 VITE_API_BASE_URL 环境下补挂 base，使无 origin 相对路径既可跨设备同步又能直连 API
  if (probe.host === IMG_REF_BASE.host && probe.protocol === IMG_REF_BASE.protocol) {
    if (/[\t\r\n\\]/.test(s)) return ''
    if (base && s.startsWith('/downloads/songs/file_') && !s.startsWith(base + '/')) {
      return `${base}${s}`
    }
    return s
  }
  // '//host/x' 协议相对引用恒指外联宿主——不再升格白名单，与异 scheme 同拒
  if (s.startsWith('//')) return ''
  let parsed
  try {
    parsed = new URL(s)
  } catch {
    return ''
  }
  // Non-http(s)：仅放安全位图 data: 与 blob:（阻断 data:image/svg+xml、data:text/html
  // 及 javascript:/vbscript:/file: 等非封面来源）
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    if (parsed.protocol === 'blob:') return s
    if (parsed.protocol === 'data:') {
      return /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,/i.test(s) ? s : ''
    }
    return ''
  }
  // 非标端口全拒——口径刻意比服务端 net-guard 严：normalizeOutboundUrl 放行
  // 跨 scheme 标准端口（https://h:80、http://h:443 仍属 {80,443} 上界），客户端
  // 一并拒收属 fail-closed 口径差异，有意为之
  if (parsed.port !== '') return ''
  if (parsed.username || parsed.password) return '' // 凭据不外联亦不直通
  if (!isImgProxyHost(parsed.hostname)) return ''   // 白名单外=不外联（零被动请求不变式）
  return `${base}/img-proxy?url=${encodeURIComponent(parsed.href)}`
}

// QQ 专辑封面 T002R{w}x{h} 尺寸段只认离散桶——上游实测（2026-04 实机
// 逐档探测 y.gtimg.cn/music/photo_new/）仅 68/90/150/180/300/500/800
// 返 200，96/200/240/320/1000 等任意值一律 404：列表行传 px=96 曾产出
// T002R96x96 致 QQ 歌单全曲目封面裂图。吸附语义取向上取整——最小 ≥px
// 的桶（retina 安全、宁大勿小：宁可多解码一点不可裂图），超最大桶钳 800
const QQ_COVER_SIZE_BUCKETS = [68, 90, 150, 180, 300, 500, 800]
const qqCoverBucket = (px) => QQ_COVER_SIZE_BUCKETS.find(b => b >= px)
  ?? QQ_COVER_SIZE_BUCKETS[QQ_COVER_SIZE_BUCKETS.length - 1]

// 封面按展示档位走 CDN 缩放：列表 30~48px 小位不该拉原始分辨率——
// 网易原图动辄 600~3000px，每张解码位图 1~8MB，长歌单是 tab 内存头号
// 驱动。按各站图片服务的缩放语法改写 URL；file_ 本地工件与未知域原样
// 放行（服务端 file 端点无缩放通道，量也小）。改写产物再经 proxiedCoverUrl
// 包装——先改写后包装是契约：内嵌进 /img-proxy?url= 的必须是缩放形 URL
export function coverSizeUrl(url, px = 96) {
  const s = String(url || '').trim()
  if (!s) return ''
  // 防腐化闸前置：已代理形原样返回——否则 hdslb @WxH 会拼到代理 path 上、
  // 126 param 改写会啃 url= 编码内的明文域名片段，双包装同理拦截
  if (isProxiedImgUrl(s)) return s
  // 剥离 #hash 后再按各站语法改写，避免 ?param= 或 @WxH 被拼进 fragment 内部破坏 URL
  const hashIdx = s.indexOf('#')
  const basePart = hashIdx === -1 ? s : s.slice(0, hashIdx)
  const hashPart = hashIdx === -1 ? '' : s.slice(hashIdx)
  let sized = basePart
  // 网易云 p*.music.126.net：?param={w}y{h} 服务端裁剪缩放；
  // 上游偶发已带 param 的 URL——重复键是 first-wins 未定义，改写其值而非追加
  if (/music\.126\.net/i.test(basePart)) {
    sized = /[?&]param=\d+y\d+/i.test(basePart)
      ? basePart.replace(/([?&]param=)\d+y\d+/i, `$1${px}y${px}`)
      : `${basePart}${basePart.includes('?') ? '&' : '?'}param=${px}y${px}`
  }
  // B站 i*.hdslb.com：@ 后缀挂在 path 尾（在 query 之前），_1c 居中裁方；
  // .jpg 服务端转码兜底——裸 .webp 在老内核（pre-Big-Sur Safari）直接白图
  else if (/hdslb\.com/i.test(basePart)) {
    if (!/@\d+w_/.test(basePart)) {
      const qi = basePart.indexOf('?')
      const p = qi === -1 ? basePart : basePart.slice(0, qi)
      sized = `${p}@${px}w_${px}h_1c.jpg${qi === -1 ? '' : basePart.slice(qi)}`
    }
  }
  // YouTube i.ytimg.com / i1..i9.ytimg.com：default/mq/hq/maxres 是固定档位名，降档到 mq
  else if (/i\d?\.ytimg\.com/i.test(basePart)) {
    sized = basePart.replace(/(?:maxres|sd|hq)default/i, 'mqdefault')
  }
  // QQ y.gtimg.cn：T002R{w}x{h} 尺寸嵌在路径段（p.qpic.cn 无公开缩放通道，
  // 不改写但仍在图床白名单——下游 proxiedCoverUrl 照样给它包代理）。
  // 尺寸值不可任意直写——上游只认 QQ_COVER_SIZE_BUCKETS 离散桶，其余值
  // 404，故 px 先吸附成桶值再落令牌（负值同归最小桶 68；NaN 经 find
  // 全不中、?? 兜底钳到最大桶 800——任意垃圾入参都产合法桶值）
  else if (/y\.gtimg\.cn/i.test(basePart)) {
    if (/T002R\d+x\d+/i.test(basePart)) {
      const bucket = qqCoverBucket(px)
      sized = basePart.replace(/T002R\d+x\d+/i, `T002R${bucket}x${bucket}`)
    }
  }
  return proxiedCoverUrl(`${sized}${hashPart}`)
}

/** 曲封面缩略图：songCoverUrl + coverSizeUrl 的合成，列表行/小卡统一走它 */
export function songThumbUrl(song, px = 96) {
  return coverSizeUrl(songCoverUrl(song), px)
}

// ── 舞台位（播放页/沉浸层大封面槽，~560px）HD 升档 ──
// coverSizeUrl 管列表缩略降档；本函数反向升级——拿源站已知更大的档。
// 输入输出都是裸 provider URL：代理包装/https 升级仍是调用方链路职责
//（songCoverUrl→proxiedCoverUrl→httpsCover 管线口径不变）。各源事实：
//   i.ytimg.com     /vi/{id}/{grade}default.jpg 档名换 maxresdefault——
//                   hq(480p) 升 720p 档；maxres 在无高清帧的老视频上 404，
//                   本函数只改档名不判存在——能否采用由 resolveStageCover
//                   的实探裁定（404 会回落，改写本身零代价）
//   *.music.126.net  al.picUrl 本即原图——剥上游偶发的 ?param={w}y{h} 缩放
//                    query 键（带着它就是降档图）
//   *.hdslb.com     view.pic 原图偶发带 @{w}w_{h}h_1c.{ext} 变换尾缀——剥掉
//   gtimg/qpic 系   T002R{w}x{h} 尺寸令牌嵌路径段——升 QQ 公开 800 档
// 已代理形（防腐化同 coverSizeUrl 前置闸）/非 http(s)/不上表/解析失败一律
// 原样透传——只做「不会更糟」的加法改写，fail-closed 归下游 proxiedCoverUrl
export function coverHdUrl(url) {
  const s = String(url || '')
  if (!s) return ''
  if (isProxiedImgUrl(s)) return s
  let parsed
  try { parsed = new URL(s) } catch { return s }   // 裸相对串/畸形——改写无从谈起
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return s
  const h = parsed.hostname.toLowerCase()
  // 改写只准落在 path 段：先切 query/hash，各支动 head 后逐字节拼回 tail——
  // query 里撞同名片段（内嵌 url 明文等）不被误伤
  const qi = s.search(/[?#]/)
  const head = qi === -1 ? s : s.slice(0, qi)
  const tail = qi === -1 ? '' : s.slice(qi)
  if (h === 'i.ytimg.com' || /^i\d\.ytimg\.com$/.test(h)) {
    // 档名锚在 path 末段——/vi/{id}/ 前缀与 id 原样保留；非档位末段
    // （编号档 0.jpg、vi_webp 等）不匹配即透传
    return head.replace(/(\/vi\/[^/]+\/)(?:maxres|sd|hq|mq)?default\.jpg$/i, '$1maxresdefault.jpg') + tail
  }
  if (h === 'music.126.net' || h.endsWith('.music.126.net')) {
    if (!tail.startsWith('?')) return s            // 无 query 即原图形态
    const hashAt = tail.indexOf('#')
    const parts = tail.slice(1, hashAt === -1 ? tail.length : hashAt).split('&').filter(Boolean)
    const kept = parts.filter(kv => !/^param=/i.test(kv))  // param 恒为缩放键
    if (kept.length === parts.length) return s
    const hash = hashAt === -1 ? '' : tail.slice(hashAt)
    return head + (kept.length ? `?${kept.join('&')}` : '') + hash
  }
  if (h === 'hdslb.com' || h.endsWith('.hdslb.com')) {
    // @ 变换尾缀恒挂 path 末段文件名上；authority 段的 userinfo@host 不算——
    // 末段 '/' 必须落在 '://' 之后才算 path 段
    const segStart = head.lastIndexOf('/')
    if (segStart <= head.indexOf('//') + 1) return s
    const at = head.indexOf('@', segStart)
    // '@' 后必须紧跟变换语法才剥——剥除闸 /^@\d+w/ 刻意比 coverSizeUrl 的
    // 检测闸 /@\d+w_/ 略宽：hdslb 实有 @100w 类无下划线的单宽变换形，
    // 同属该剥的缩放尾缀；'x@2x.jpg' 类文件名内 '@' 不是变换尾缀，剥了
    // 连扩展名都丢（必 404）——不满足即原样透传
    return at !== -1 && /^@\d+w/.test(head.slice(at)) ? head.slice(0, at) + tail : s
  }
  if (h === 'gtimg.cn' || h === 'qpic.cn' || h.endsWith('.gtimg.cn') || h.endsWith('.qpic.cn')) {
    // T002R{w}x{h} 令牌只认 path 内（photo_new/T002R300x300M000{albummid}）；
    // 无令牌说明不是这套缩放语法，透传。宿主面放宽到 gtimg/qpic 全子域——
    // 令牌存在性本身已是改写闸
    return /T002R\d+x\d+/i.test(head)
      ? head.replace(/T002R\d+x\d+/i, 'T002R800x800') + tail
      : s
  }
  return s
}

// yt 档位实探结果 memo（videoId → 在途/已落地 Promise<string>）：并发同曲
// 复用同一次探测、反复切歌不重探；容量走逐最旧 FIFO（dlCacheSet 同律的
// delete+set+超 cap 删 keys().next().value——探测天然低频，淘汰代价可忽略）。
// memo 存 Promise 的不变量：probeStageImg 只 resolve 不 reject、链路异常由
// try/catch 吸收成跳档——本链按构造不产生 rejected Promise；若未来探测
// 可拒，须 catch 后 delete，防拒绝结果按 videoId 毒钉
const stageCoverMemo = new Map()
const STAGE_COVER_MEMO_CAP = 300
const STAGE_IMG_PROBE_MS = 6000
const stageCoverMemoSet = (k, v) => {
  stageCoverMemo.delete(k)
  stageCoverMemo.set(k, v)
  if (stageCoverMemo.size > STAGE_COVER_MEMO_CAP) {
    stageCoverMemo.delete(stageCoverMemo.keys().next().value)
  }
}

// base 判 yt 档位形并取 videoId 作 memo 键：只有 /vi/{id}/{grade}default.jpg
// 形态才进探测链（编号档/vi_webp 等不该被拽进 maxres 假定）。走 new URL
// 归一——与 coverHdUrl 改写闸同构，宿主面同口径（i 与 i1~i9，真实源只此；
// \d? 收裸 i 与单位数字）：裸串正则吃不下 i.ytimg.com:443 类显式默认端口/
// 大写宿主的合法形态，探改两闸不对称会放未实探的 maxres 上屏
function ytStageVideoId(s) {
  let parsed
  try { parsed = new URL(s) } catch { return null }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (!/^i\d?\.ytimg\.com$/i.test(parsed.hostname)) return null
  const m = /\/vi\/([^/]+)\/(?:maxres|sd|hq|mq)?default\.jpg$/i.exec(parsed.pathname)
  return m ? m[1] : null
}

// 单档实探：onload=档位真存在。探测必须过 proxiedCoverUrl 代理形——零被动
// 外联不变式对探测链一视同仁（img-proxy 把上游 ≥400 原样透传成 onerror）。
// 6s 超时按失败进下一档——CDN 黑洞（握手挂死）不能把整条链钉死
function probeStageImg(proxiedUrl) {
  return new Promise((resolve) => {
    const img = new Image()
    let settled = false
    const done = (ok) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      img.onload = img.onerror = null   // 迟到的对立事件不重复结算
      resolve(ok)
    }
    const timer = setTimeout(() => done(false), STAGE_IMG_PROBE_MS)
    img.onload = () => done(true)
    img.onerror = () => done(false)
    img.src = proxiedUrl
  })
}

// yt 档位链：maxres(720p 档) → sd(480p) → hq(恒在档) → base。首个实探成活
// 者胜出；hq 是链上的可证活兜底——base 已是 sd/maxres 形时裸回落 base
// 给的是已探死 URL，恒在档不能省。四档全灭（等同断网/img-proxy 全挂）
// 才回落 base 交调用方铺位；base=mq 形顺路免费升档是预期收益
async function probeYtStageGrades(base) {
  const gradeRe = /(?:maxres|sd|hq|mq)?default\.jpg(?=[?#]|$)/i
  const sd = base.replace(gradeRe, 'sddefault.jpg')
  const hq = base.replace(gradeRe, 'hqdefault.jpg')
  // Set 去重保序：base 已是 maxres/sd/hq 形时链不重复打同一 URL
  for (const candidate of new Set([coverHdUrl(base), sd, hq, base])) {
    try {
      // 代理包装归 ''（非标端口/凭据/白名单外）直接跳档不建 Image——
      // img.src='' 会把当前文档当图片白拉一遍才 error
      const proxied = proxiedCoverUrl(candidate)
      if (!proxied) continue
      if (await probeStageImg(proxied)) return candidate
    } catch { /* 探测异常同档失败——进下一档 */ }
  }
  return base
}

// 舞台位 HD 封面解析：songCoverUrl → 应喂给 proxiedCoverUrl→httpsCover 链
// 的裸 URL。ytimg 档位只有源站知道存在性（maxres/sd 都可能 404）必须实探；
// 其余源 coverHdUrl 纯改写零探测。竞态归调用方（watcher onCleanup/序号闸
// 丢弃迟到结果）——本函数只管解析口径，切歌后写不写视图不归它管。
// Image 实探是本文件纯函数口径的唯一 DOM 副作用豁免：只读不发改、产物
// 仍是纯数据 URL，副作用面收敛在 probeStageImg 一处
export async function resolveStageCover(song) {
  const base = songCoverUrl(song)
  if (!base) return ''
  const videoId = ytStageVideoId(base)
  if (!videoId) return coverHdUrl(base)
  const hit = stageCoverMemo.get(videoId)
  if (hit) return hit
  // Image 缺席（SSR/node 直调）无从实探——给同步升档结果且不记 memo：
  // 记了会让后续有 Image 的环境把未验证的 maxres 当成已裁定真值
  if (typeof Image === 'undefined') return coverHdUrl(base)
  const p = probeYtStageGrades(base)
  stageCoverMemoSet(videoId, p)   // 存在途 Promise：并发同 videoId 复用探测
  return p
}

// 「VIP 隐藏开关」过滤谓词（App.vue filteredSongs 与 SongList 共用——
// 此前两份手写副本）：showVip 时全量；否则滤掉 VIP 且当前凭据不可播的曲
export function visibleSongs(list, showVip, caps) {
  if (showVip) return list
  return (list || []).filter(song => !isVipUnplayable(song, caps))
}

/**
 * UGC 外链曲谓词（B 站/YouTube 投稿视频轨道）：provider 对象或裸前缀 id
 * 任一命中——provider 对象缺失的老持久化行只剩 bv_/yt_ 形态 id，id 即
 * 真理来源。qq_ 不在此列（QQ 曲有自家权威源，ar/词源链路都不同口径）。
 * 词务形闸（外源兜底/自动首配/水合/判否换绑）唯一消费点——此前 5+ 处
 * 各写一份「对象或形态任一」判断，口径漂移重灾区，收敛单点。
 */
export function isUgcExternalTrack(song) {
  return !!(song?.bilibili || song?.youtube)
    || BV_TRACK_ID_RE.test(String(song?.id)) || YT_TRACK_ID_RE.test(String(song?.id))
}

/**
 * 导入来源标签：provider 对象优先、本站轨道 id 前缀兜底——
 * 与 songSourceName 同口径（镜像投影/旧持久化行可能缺 provider 对象但 id
 * 仍在；file_ 已由 isFileTrackId 兜）。网易云数字 id 不归名——主流曲无
 * 导入来源语义。本函数是「导入来源」判定给逻辑侧用；行徽标展示走
 * songSourceTag（网易云原生曲也如实标出处）
 */
export function songSource(song) {
  const id = String(song?.id ?? '')
  if (song?.bilibili || BV_TRACK_ID_RE.test(id)) return 'B站'
  if (song?.youtube || YT_TRACK_ID_RE.test(id)) return 'YouTube'
  if (song?.qq || QQ_SONG_ID_RE.test(id)) return 'QQ音乐'
  if (song?.file || isFileTrackId(song?.id)) return '本地上传'
  return null
}

/**
 * 行级来源徽标档（展示层专用）：songSource 命中先返——外部导入源如实标；
 * 否则纯数字 id 归名 '网易云'（本站默认源，混源列表里每行都标出处）。
 * 两层语义分离：songSource 是「导入来源」判定——网易云是默认源、无导入
 * 语义，其 null 留给逻辑侧消费；songSourceTag 只服务行徽标——全源覆盖。
 * 归不了名的 id 形态（netease_ 词源命名空间 id、缺 id、垃圾串）仍返
 * null——徽标只标可证出处
 */
export function songSourceTag(song) {
  return songSource(song) || (NETEASE_ID_RE.test(String(song?.id ?? '')) ? '网易云' : null)
}

/**
 * 回源标签：provider 对象优先、本站轨道 id 前缀兜底——镜像投影/旧持久化
 * 形态可能缺 provider 对象但 id 仍在；网易云数字 id 也归有名（回源菜单文案）
 */
export function songSourceName(song) {
  const id = String(song?.id ?? '')
  if (song?.bilibili || BV_TRACK_ID_RE.test(id)) return 'B站'
  if (song?.youtube || YT_TRACK_ID_RE.test(id)) return 'YouTube'
  if (song?.qq || QQ_SONG_ID_RE.test(id)) return 'QQ音乐'
  if (song?.file || FILE_TRACK_ID_RE.test(id)) return '本地上传'
  if (NETEASE_ID_RE.test(id)) return '网易云'
  return null
}

/**
 * 回源 URL：曲目在源站的原页面——B站视频页（含分P）、YouTube watch、
 * QQ 单曲详情、网易云 song 页。与 songSourceName 同口径的对象优先/id 兜底
 */
export function songSourceUrl(song) {
  if (!song) return null
  const id = String(song.id ?? '')
  const bvM = BV_TRACK_ID_RE.exec(id)
  const bvid = song.bilibili?.bvid || bvM?.[1]
  if (bvid) {
    const rawPage = Number(song.bilibili?.page || bvM?.[2] || 0)
    const page = Number.isInteger(rawPage) && rawPage > 1 ? rawPage : 0
    return `https://www.bilibili.com/video/${encodeURIComponent(bvid)}${page > 1 ? `?p=${page}` : ''}`
  }
  const vid = song.youtube?.videoId || YT_TRACK_ID_RE.exec(id)?.[1]
  if (vid) return `https://www.youtube.com/watch?v=${encodeURIComponent(vid)}`
  const mid = song.qq?.mid || QQ_SONG_ID_RE.exec(id)?.[1]
  if (mid) return `https://y.qq.com/n/ryqq/songDetail/${encodeURIComponent(mid)}`
  if (NETEASE_ID_RE.test(id)) return `https://music.163.com/song?id=${id}`
  return null
}

/**
 * 外部导入曲的演唱者口径：归真实上传者——YouTube=频道名、B站=UP主名，
 * 不用匹配到的网易云艺人（导入的是「这个视频的演唱」，matched 只供词源与封面兜底）。
 * 服务端 resolve 已给 authorClean（剥 ' - Topic'/'VEVO' 后缀）；旧持久化曲
 * 只有原始 author——本地同口径再剥一次，存量数据加载时自愈
 */
export function externalArtistName(song) {
  if (song?.youtube) {
    const clean = song.youtube.authorClean
      || String(song.youtube.author || '')
        .replace(/\s*-\s*Topic$/i, '')
        .replace(/VEVO$/i, '')
        .trim()
    return clean || 'YouTube'
  }
  if (song?.bilibili) return song.bilibili.author || 'Bilibili'
  return null // qq 曲的 ar 本身就是真实元数据，不走此口径
}

// 视频导入曲的「视频封面」口径：yt_ 可由 videoId 纯推导（hqdefault 恒存在，
// maxresdefault 在无高清缩略图的视频上 404 不能用）；bv_ 无推导路径，吃
// 导入时落库的 bilibili.cover（旧数据没有则返回 null 走不动）；qq_ 的
// picUrl 本就是自家封面，不走此口径
export function externalCoverUrl(song) {
  const id = String(song?.youtube?.videoId || '')
  if (YT_ID_RE.test(id)) return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
  const cover = String(song?.bilibili?.cover || '')
  return /^https?:\/\//i.test(cover) ? cover : null
}

// 持久化瘦身投影：localStorage 曲对象只留「渲染+播放+自愈」读的字段。
// 网易云接口原对象单曲 ~2-4KB（alia/mv/privilege.chargeInfoList 等死字段
// 占大头），白名单后 ~400-700B——千曲本地单持久化从 ~8MB 压到 ~1MB。
// 读者面（逐字段对过）：songArtists= ar/artists[].name；songCoverUrl=
// file.hasCover/coverV + picUrl + al/album.picUrl；isVipSong= fee +
// privilege.fee + qq.payPlay/vipOnly；externalArtistName= youtube.author*/
// bilibili.author；externalCoverUrl= youtube.videoId 推导 + bilibili.cover；
// provider 对象（bilibili/youtube/qq/file）是播放凭据与下载镜像键——结构本
// 就紧凑（构建器收口），整体保留。dt/duration 双留：读者全走 dt||duration
// 且 file_ 曲两字段语义不同（duration 是媒体秒数）
export function slimTrack(t) {
  if (!t || t.id == null) return t
  const alObj = t.al && typeof t.al === 'object' ? t.al : null
  const albumObj = t.album && typeof t.album === 'object' ? t.album : null
  const alSrc = alObj || albumObj
  const arSrc = Array.isArray(t.ar) ? t.ar : (Array.isArray(t.artists) ? t.artists : null)
  return {
    id: t.id, name: t.name,
    // 成员可能是裸字符串（旧数据）：对象取 name、字符串透传——
    // {name:'x'} 与 'x' 对 songArtists 的 a?.name 读取同义，不该丢
    ar: arSrc ? arSrc.map(a => ({ name: typeof a === 'object' ? a?.name : a })) : undefined,
    // al 可能是字符串形态（旧数据/上游简化对象——healExternalAr 同口径
    // 只治对象形）：对象瘦身、非对象原样透传不丢专辑名。al 与 album 混
    // 存时主形缺 picUrl 回捞另一形（封面只挂在次形的混形曲不丢图）；
    // al.id 保留——首页专辑架去重按 id 优先于 name（同名专辑不坍缩）
    al: alSrc ? {
      id: alSrc.id, name: alSrc.name,
      picUrl: alSrc.picUrl ?? (alSrc === alObj ? albumObj : alObj)?.picUrl,
      pic_str: alSrc.pic_str,
    } : (t.al ?? t.album),
    picUrl: t.picUrl, dt: t.dt, duration: t.duration,
    fee: t.fee,
    // privilege 只读 fee（isVipSong）——chargeInfoList/freeTrialPrivilege 等
    // ~500-900B/曲的套餐明细是持久化最大死重
    privilege: t.privilege ? { fee: t.privilege.fee } : undefined,
    neteaseId: t.neteaseId,
    bilibili: t.bilibili, youtube: t.youtube, qq: t.qq, file: t.file,
    custom: t.custom,
  }
}

/**
 * trackOverrides 应用器：远端单曲目不可就地改写（下次 detail 拉取会覆盖），
 * 编辑落库对象上的 trackOverrides{songId:{name?,artist?,album?,durationMs?,coverUrl?}}，
 * 渲染前 merge——local_pl_/addedTracks 成员直接改字段不走这层。
 * 覆盖优先级最高：name/artist 换显示串；album 只改 al.name 不伤 al.picUrl
 * （封面换绑走 coverUrl——al.picUrl 是 provider 封面的既有槽位不能丢）。
 * file_ 曲不经过此函数（它的编辑直接写库对象成员）。
 */
export function applyTrackOverrides(song, overrides) {
  const o = overrides?.[String(song?.id ?? '')]
  if (!o) return song
  const out = { ...song }
  // 全字段 != null 口径：''=显式清空、0=显式清零（与就地分支同律）——真值闸
  // 会把「清空名/封面」静默丢掉
  if (o.name != null) out.name = o.name
  if (o.artist != null) out.ar = [{ name: o.artist || '未知艺术家' }]
  if (o.album != null) out.al = { ...(typeof song.al === 'object' && song.al ? song.al : {}), name: o.album }
  if (o.durationMs != null) out.dt = o.durationMs // 0=用户清空回「自动」，也要覆盖
  if (o.coverUrl != null) out.picUrl = o.coverUrl
  return out
}
