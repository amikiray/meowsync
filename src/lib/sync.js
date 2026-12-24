// 多端同步引擎——localStorage 是本机权威缓存，同步是叠加层：
// 任何同步失败只退避重试，绝不阻塞本地写，也不让本地功能退化。
//
// 服务端契约（key 命名空间）：
//   playlist:<id>  — 歌单库按单炸开，一项一单（LWW 粒度=歌单）
//   doc:<lsKey>    — 其它白名单键整文档（value 承载 LS 原始串）
//   lib:index      — 库级元数据 doc（歌单顺序 + removedDefaultPlaylists）
// LWW：updatedAt(ms) 高者赢；服务端平局留旧并回 conflicts，客户端采纳回包值。
// 交付水位线：pull 的 since 是服务端单调 seq 域（每条 item 带 seq 下发），
// 与时钟域互不兼任；serverTime 仅诊断不回喂；conflicts 回包 {key,item}，
// item 内层 key/seq 是冗余可缺字段——采纳一律以外层 key 为准。
import { LS_KEYS, readJSON, writeJSON, setWriteHook } from './storage.js'
import { syncApi, openSyncEvents } from '../api/sync.js'
// 远端回填依赖方向：引擎 → 叶模块。叶模块（theme.js/prefs.js）不许反向
// import 本文件——会把 api/http 的 import.meta.env 链拖进 node:test 裸跑面
import { applyRemoteTheme } from './theme.js'
import { applyRemoteVideoPref, applyRemoteLyricFs, applyRemoteSearchSource } from './prefs.js'
// 播放上下文壳（single_song_/saved_queue_）过滤推送面——共享谓词层是纯
// ESM 零 IO，叶模块同一定位（不引入新依赖方向）
import { isEphemeralPlaylistId } from '../shared/predicates.js'
import {
  SYNC_PUSH_CHUNK_SIZE,
  SYNC_PUSH_MAX_VALUE_BYTES,
  SYNC_PUSH_MAX_BATCH_VALUE_BYTES,
  SYNC_FUTURE_TOLERANCE_MS,
} from '../shared/limits.js'

const SINCE_KEY = LS_KEYS.SYNC_SINCE
const META_KEY = LS_KEYS.SYNC_META
const LIB_INDEX = 'lib:index'
const PLAYLIST_PREFIX = 'playlist:'
const DOC_PREFIX = 'doc:'

// 同步白名单：这些 LS 键的写自动进脏集（writeJSON 钩 + notifyStorageWrite 两口收口）。
// PLAYLISTS/REMOVED_DEFAULT_PLAYLISTS 折叠进 playlist:*/lib:index 形态出行，
// 不直接成 doc
const SYNC_LS_KEYS = new Set([
  LS_KEYS.PLAYLISTS,
  LS_KEYS.REMOVED_DEFAULT_PLAYLISTS,
  LS_KEYS.PLAYER_STATE,
  LS_KEYS.PLAY_HISTORY,
  LS_KEYS.PLAYLIST_HISTORY,
  LS_KEYS.THEME,
  LS_KEYS.VIDEO_MODE,
  LS_KEYS.LYRIC_FONT_SIZE,
  LS_KEYS.SEARCH_SOURCE,
  LS_KEYS.WATCH_TAB,
  LS_KEYS.SETUP_DISMISSED,
])
// doc:* 命名空间只收整文档键
const DOC_LS_KEYS = new Set([...SYNC_LS_KEYS].filter(k =>
  k !== LS_KEYS.PLAYLISTS && k !== LS_KEYS.REMOVED_DEFAULT_PLAYLISTS))

const DEBOUNCE_MS = 1500   // 写后聚合窗口——连续写合并成一趟推送
const MAX_WAIT_MS = 15000  // 防抖截尾：首脏起算必发上限——播放中 PLAYER_STATE
                           // ~1/s 连续写会无限重排 1.5s 窗口（防抖饿死），
                           // 超窗必 flush，播放期不零推送
const RETRY_BASE_MS = 2000 // 失败退避底数（指数倍增）
const RETRY_MAX_MS = 60000 // 退避封顶
const PULL_RETRY_MS = 60000 // pull 失败/回前台补拉的节流窗——轻量排程不引长轮询
// 未版本化数据的 LWW 播种戳：firstSync 存量 doc/无 updatedAt 存量歌单的
// 出门戳。盖 1 而非「现在」——远端只要有真实戳就赢（pull LWW 判优或
// push conflicts 回包采纳），陈旧本地值不得以启动刻压死远端编辑；
// 远端无值则本机传播。随后真实本地写在脏标记时盖 now 不受影响
const SEED_TS = 1
// 与服务端 routes/sync.js 同源口径（均来自 shared/limits.js）：
// changes>500 / 单条 value>256KB / 整批 value 总字节>4MB 都是整批 400 的硬顶
const PUSH_CHUNK_SIZE = SYNC_PUSH_CHUNK_SIZE
const PUSH_MAX_VALUE_BYTES = SYNC_PUSH_MAX_VALUE_BYTES
// 整批字节预算的客户端切块阈：留 0.5MB 余量兜条目外壳 JSON 开销
const PUSH_BATCH_BUDGET_BYTES = SYNC_PUSH_MAX_BATCH_VALUE_BYTES - 0.5 * 1024 * 1024
// 远端 updatedAt 未来戳宽容窗——与服务端 routes/sync.js 同源
const FUTURE_TS_SKEW_MS = SYNC_FUTURE_TOLERANCE_MS
const byteLen = (s) => (typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(s).length : s.length)

let inited = false
let authPaused = false            // 会话失效（401 x-ms-auth）后暂停一切前台/回网/卸载同步，防登出态持续刷 401
const dirty = new Set()           // 待推 LS 键
const pendingWrites = new Set()   // initSync 前的白名单写——键级排程（集有界
                                  // ≤白名单键数），initSync 完成时统一回放记脏
const bootstrapPendingWrites = new Set() // initSync 前的空白默认引导写（firstSync 时盖 SEED_TS，不压服务端真值）
let bootstrapWriteDepth = 0
const applyHandlers = new Map()   // lsKey → Set<fn>（远端应用订阅表）
const knownContent = new Map()    // lsKey → 最近同步态原始串（回声判据：远端应用/推送成功时更新）
const remoteDeleted = new Set()   // lsKey：远端墓碑刚落地的键——订阅者 removeItem
                                  // 回声按此抑制：不二次盖戳（盖 now() 会压过远端真实
                                  // 墓碑戳）、不产回推墓碑；本地真写值进来时清除
const pushedPlStamps = new Map()  // playlistId → 上次已推 updatedAt（炸开 diff 基线；
                                  // 会话内有效——首脏全推幂等无害，服务端 LWW 自判）
let docMeta = null                // doc:* 与 lib:index 的 LWW 写戳表（LS 持久化，懒加载）；
                                  // 内嵌 plTomb 子表——歌单持久墓碑（见下）
let flushTimer = null
let retryTimer = null
let pullRetryTimer = null         // pull 失败的轻量补拉排程
let pullLastTry = 0               // 上次 pull 发起刻（回前台补拉的节流判据）
let firstDirtyAt = 0              // 本轮脏集首脏刻——防抖 maxWait 截尾判据
let libWriteAt = 0                // 歌单库最近一次本地写刻——删除型墓碑的
                                  // LWW 戳取「删除发生的那次写」的时刻；
                                  // 推迟到 buildChanges 盖戳会让重试/延迟
                                  // flush 把墓碑戳漂晚（漂晚=删除理由变新，
                                  // 语义虚增），与 doc 写戳打在脏标记同口径
let failStreak = 0
let flushing = false
let flushingPromise = null        // 在途 push Promise——pull 让行，防并发互踩基线
let pulling = null                // 在途 pull Promise——推送让行，防盖写刚到位的远端值
let syncEpoch = 0                 // 复位世代号：resetSyncState 递增，阻断旧在途回调回写

const isAuthRequiredError = (err) =>
  err?.response?.status === 401 && err?.response?.headers?.['x-ms-auth'] === 'required'

const pauseSyncOnAuthLoss = () => {
  authPaused = true
  clearTimeout(flushTimer); flushTimer = null
  clearTimeout(retryTimer); retryTimer = null
  clearTimeout(pullRetryTimer); pullRetryTimer = null
  closeSyncEvents()
}

const safeGetLs = (k) => { try { return localStorage.getItem(k) } catch { return null } }
// 返回成败：远端值落盘失败（配额满等）时调用方不得登记 knownContent——
// 把没落成的远端值记成「已知同步态」，下次本地写回旧值会被判成变更推回去
const safeSetLs = (k, v) => { try { localStorage.setItem(k, v); return true } catch { return false } }
const safeRmLs = (k) => { try { localStorage.removeItem(k) } catch { /* 同上 */ } }

// 叶模块回填 handler 表——initSync 里统一挂订阅（稳定引用，重入/测试
// 复位重建都幂等）。引擎已把远端值写进 LS，handler 只灌内存 ref/DOM
// 不做存储回写：远端值可能是本版不认识的形态（新主题 id/超界字号），
// 归一回写会被记脏推回去，等于本机拿新戳把远端新版数据降级
const LEAF_APPLY_HANDLERS = [
  [LS_KEYS.THEME, applyRemoteTheme],
  [LS_KEYS.VIDEO_MODE, applyRemoteVideoPref],
  [LS_KEYS.LYRIC_FONT_SIZE, applyRemoteLyricFs],
  [LS_KEYS.SEARCH_SOURCE, applyRemoteSearchSource],
]

// ── doc 级 LWW 写戳表（LS 持久化——跨会话判据）──
const loadMeta = () => {
  if (docMeta && typeof docMeta === 'object') return docMeta
  const m = readJSON(META_KEY)
  docMeta = m && typeof m === 'object' && !Array.isArray(m) ? m : {}
  return docMeta
}
const metaTs = (k) => Number(loadMeta()[k]) || 0
// remoteApplied：簿记自身不是同步内容——防 meta 落盘被误记脏
//（META_KEY 本就不在白名单，双保险）
const saveMeta = () => writeJSON(META_KEY, loadMeta(), { remoteApplied: true })
const stampMeta = (k, ts) => {
  const m = loadMeta()
  m[k] = ts
  saveMeta()
}

// ── 歌单持久墓碑表（SYNC_META.plTomb：playlistId → 删除戳）──
// pushedPlStamps 只是会话内 diff 基线：本会话删单+推送失败+重启后基线
// 归零，buildChanges 产不出墓碑，服务端僵尸行会随下次 pull「本端缺席
// 直接收」把已删单复活。plTomb 是跨会话删除知识：产墓碑即落表。
// 语义口径（想清楚了的取舍）：
//   · 本端缺席的远端项，plTomb[id] > remoteTs → 拒收并标脏回推墓碑
//    （以墓碑赢回删除）；远端值戳 ≥ 墓碑 → 远端在删除后真改过，复活
//     合法（与 doc 同一条 LWW 口径），表项作废
//   · 表项在本地重现该 id（删后重建）时清——它的 put 以自己的新戳出门
//   · 推送成功后表项仍保留：服务端行可能滞后回旧值，持久墓碑是 merge
//     侧拒收复活的唯一凭据；续发墓碑幂等无害。表有界（PL_TOMB_CAP，
//     超帽挤掉最旧戳——删除越久服务端残留旧值的概率越低）不涨死
const PL_TOMB_KEY = 'plTomb'
const PL_TOMB_CAP = 512
const plTombMap = () => {
  const m = loadMeta()
  const t = m[PL_TOMB_KEY]
  if (!t || typeof t !== 'object' || Array.isArray(t)) {
    m[PL_TOMB_KEY] = {}
    return m[PL_TOMB_KEY]
  }
  return t
}
const tombTs = (id) => Number(plTombMap()[id]) || 0
const stampPlTomb = (id, ts) => {
  const t = plTombMap()
  if (t[id] === ts) return
  t[id] = ts
  // 表有界：超帽挤掉最旧戳——删除越久，服务端残留旧值的概率越低，
  // 先挤的牺牲最小
  const keys = Object.keys(t)
  if (keys.length > PL_TOMB_CAP) {
    keys.sort((a, b) => (Number(t[a]) || 0) - (Number(t[b]) || 0))
    for (const k of keys.slice(0, keys.length - PL_TOMB_CAP)) delete t[k]
  }
  saveMeta()
}
const dropPlTomb = (id) => {
  const t = plTombMap()
  if (t[id] == null) return
  delete t[id]
  saveMeta()
}

// ── 歌单持久化推送基线表（SYNC_META.plStamps：playlistId → 已同步 updatedAt）──
// pushedPlStamps 曾仅驻内存，刷新后归零导致「刷新后删除歌单」检不出消失项、
// 不落 plTomb 也不推 deleted 墓碑。持久化到 SYNC_META 后跨刷新保留已知歌单集合，
// 同时消除每次刷新后首次编辑的全量重复推送
const PL_STAMPS_KEY = 'plStamps'
const PL_STAMPS_CAP = 2048
const hasPersistedPlStamps = () => {
  const s = loadMeta()[PL_STAMPS_KEY]
  return Boolean(s && typeof s === 'object' && !Array.isArray(s))
}
const plStampsMap = () => {
  const m = loadMeta()
  const s = m[PL_STAMPS_KEY]
  if (!s || typeof s !== 'object' || Array.isArray(s)) {
    m[PL_STAMPS_KEY] = {}
    return m[PL_STAMPS_KEY]
  }
  return s
}
const syncPersistedPlStamps = () => {
  const m = loadMeta()
  const next = {}
  const entries = [...pushedPlStamps.entries()]
  const kept = entries.length > PL_STAMPS_CAP
    ? entries.slice(entries.length - PL_STAMPS_CAP)
    : entries
  for (const [id, ts] of kept) next[id] = ts
  m[PL_STAMPS_KEY] = next
  saveMeta()
}
const restorePlStampsFromMeta = () => {
  if (!hasPersistedPlStamps()) return false
  pushedPlStamps.clear()
  for (const [id, ts] of Object.entries(plStampsMap())) {
    const n = Number(ts)
    if (id && Number.isFinite(n) && n > 0) pushedPlStamps.set(id, n)
  }
  return true
}

// 歌单 LWW 戳：updatedAt 字段优先；存量歌单无字段时按创建链兜底——
// 自建 id 内嵌毫秒戳（local_pl_<ts>/saved_queue_<ts>）＞ 网易云单自带的
// createTime/updateTime/trackNumberUpdateTime ＞ 未版本化小戳 SEED_TS。
// 兜底盖小戳而非启动时刻：bootTs「以启动刻冒充」会让远端更旧的**真实**
// 戳被本地陈旧数据压死（pull 判优本地赢+回推陈旧值）；小戳则远端只要有
// 值就赢（pull LWW / push conflicts 采纳收敛），远端无值本机照常传播——
// 与 firstSync doc 播种同口径
const PL_ID_TS_RE = /^(?:local_pl_|saved_queue_)(\d{10,})$/
const playlistTs = (p) => {
  const u = Number(p?.updatedAt)
  if (Number.isFinite(u) && u > 0) return u
  const m = String(p?.id ?? '').match(PL_ID_TS_RE)
  if (m) return Number(m[1])
  const legacy = Number(p?.createTime ?? p?.updateTime ?? p?.trackNumberUpdateTime)
  return Number.isFinite(legacy) && legacy > 0 ? legacy : SEED_TS
}

// 远端 updatedAt 进本机视野的统一闸：纵深防御（服务端 push 已拒超窗
// 未来戳，此道只防存量脏数据/旁路写入残留）。值照采纳——服务端是权威；
// 但簿记用戳钳到当前刻：一个偏移的未来戳不该在 LWW 判优里压制本地
// 写很多年。钳到 now 而非窗顶——本地写戳恒 <= now，钳后远端仍赢当次
// 判优（doc 要 metaTs>remoteTs 才本地赢、playlist 要 remoteTs>=localTs
// 才远端赢，now 对二者都足够）
let futureTsWarned = false // 告警限频：整页脏戳不刷屏
const clampRemoteTs = (ts) => {
  const t = Number(ts) || 0
  if (t > Date.now() + FUTURE_TS_SKEW_MS) {
    if (!futureTsWarned) {
      futureTsWarned = true
      console.warn('[sync] 远端 updatedAt 超未来戳窗，簿记戳按当前刻钳制:', t)
    }
    return Date.now()
  }
  return t
}

// ── 远端应用订阅：composable 注册「远端值进 LS 后重建内存态」回调 ──
export function onRemoteApply(lsKey, handler) {
  let set = applyHandlers.get(lsKey)
  if (!set) { set = new Set(); applyHandlers.set(lsKey, set) }
  set.add(handler)
  return () => set.delete(handler)
}
const dispatchApply = (lsKey) => {
  for (const h of applyHandlers.get(lsKey) || []) {
    try { h() } catch (e) { console.warn('[sync] 远端应用回调异常:', e?.message || e) }
  }
}

// ── 脏标记（writeJSON 钩 + notifyStorageWrite 共用此口）──
// 回声抑制：写内容与最近同步态一致 → 不动（远端落盘被订阅者同值重写、
// 以及本地无净变化的重写都不产生推送）
const onStorageWrite = (lsKey) => {
  if (!SYNC_LS_KEYS.has(lsKey)) return
  // 引擎未 init（initSync 前的恢复/导入写、未登录/遥控端）：钩内只进
  // pending 集不推送——initSync 完成时统一回放记脏。空白引导写（runBootstrapWrite）
  // 单独记账，在 firstSync 时盖 SEED_TS 而非 Date.now()，防新设备首登抹掉服务端播放进度
  if (!inited) {
    if (bootstrapWriteDepth > 0 && !pendingWrites.has(lsKey)) {
      bootstrapPendingWrites.add(lsKey)
    } else {
      bootstrapPendingWrites.delete(lsKey)
      pendingWrites.add(lsKey)
    }
    return
  }
  const raw = safeGetLs(lsKey)
  if (raw === null) {
    // 远端墓碑落盘回声（订阅者 removeItem 同态重写）——不是本地删除，
    // 已知同步态即墓碑本身，无需传播任何东西
    if (remoteDeleted.has(lsKey)) return
    // 删除一个从未同步过的键没有可传播物——既无已知内容也无历史写戳
    if (!knownContent.has(lsKey) && !metaTs(lsKey)) return
    knownContent.delete(lsKey)
    // 删除也是一次本地写——盖戳记 LWW 依据，推送时产出 deleted 墓碑
    if (DOC_LS_KEYS.has(lsKey)) stampMeta(lsKey, Date.now())
  } else {
    remoteDeleted.delete(lsKey) // 真值落盘即脱离墓碑态
    if (knownContent.get(lsKey) === raw) return // 回声/同值重写
    knownContent.set(lsKey, raw)
    // doc 键写戳即本地 LWW 依据——打点在脏标记时而非推送时：
    // 写时刻才是争夺远程值的真正论据
    if (DOC_LS_KEYS.has(lsKey)) stampMeta(lsKey, Date.now())
  }
  // 歌单库写刻同口径打在脏标记——同时立即写入 LIB_INDEX 写戳与歌单删除墓碑：
  // 墓碑必须同步落盘（不能推迟到 1.5s 防抖后的 buildChanges），否则防抖窗内到达的
  // 并发 pull / SSE 或提前关页刷新都会把已删歌单静默复活
  if (lsKey === LS_KEYS.PLAYLISTS || lsKey === LS_KEYS.REMOVED_DEFAULT_PLAYLISTS) {
    libWriteAt = Date.now()
    stampMeta(LIB_INDEX, libWriteAt)
    if (lsKey === LS_KEYS.PLAYLISTS && pushedPlStamps.size > 0) {
      const saved = readJSON(LS_KEYS.PLAYLISTS, [])
      const seen = new Set()
      if (Array.isArray(saved)) {
        for (const p of saved) {
          if (!p || p.id == null) continue
          const id = String(p.id)
          if (!isEphemeralPlaylistId(id)) seen.add(id)
        }
      }
      for (const id of pushedPlStamps.keys()) {
        if (!seen.has(id) && tombTs(id) === 0) stampPlTomb(id, libWriteAt)
      }
      for (const id of Object.keys(plTombMap())) {
        if (seen.has(id)) dropPlTomb(id)
      }
    }
  }
  dirty.add(lsKey)
  scheduleFlush()
}

// 标记空白默认引导写（如新设备首启无存档时写默认 PLAYER_STATE）：
// 在 firstSync 时按 SEED_TS 播种而非 Date.now() 覆盖服务端已有数据
export function runBootstrapWrite(fn) {
  bootstrapWriteDepth++
  try {
    return fn()
  } finally {
    bootstrapWriteDepth--
  }
}

// 显式脏标记口（供不走 writeJSON 的写点调用；白名单内生效）
export function markDirty(keys) {
  for (const k of [].concat(keys)) onStorageWrite(k)
}

// 写钩尽早挂（App.vue setup 顶调用；initSync 内重挂幂等）。与 initSync
// 分离的理由：恢复/导入写发生在 onMounted 前段，等 initSync 才挂钩——
// 那之前的白名单写只能被 !inited 闸接住，靠 pending 集才不丢
export function attachWriteHook() { setWriteHook(onStorageWrite) }

// ── 远端值应用 ──
const applyRemoteDoc = (lsKey, item) => {
  if (!DOC_LS_KEYS.has(lsKey)) return true // 不认识的 doc 键不落本机
  const remoteTs = clampRemoteTs(item?.updatedAt)
  // LWW 本地赢：本地写戳更高则远端值丢弃——本地项留在脏集里随后推回去
  if (metaTs(lsKey) > remoteTs) { dirty.add(lsKey); return true }
  let persisted = true
  if (item.deleted) {
    safeRmLs(lsKey)
    knownContent.delete(lsKey)
    remoteDeleted.add(lsKey)
  } else {
    const raw = typeof item.value === 'string' ? item.value : JSON.stringify(item.value ?? null)
    persisted = safeSetLs(lsKey, raw)
    if (persisted) knownContent.set(lsKey, raw)
    remoteDeleted.delete(lsKey)
  }
  if (persisted && remoteTs > 0) stampMeta(lsKey, remoteTs)
  if (persisted) dispatchApply(lsKey)
  return persisted
}

// 歌单库合并：per-playlist LWW——远端赢替换/插入，本地赢留存并标记回推；
// deleted 墓碑同按 ts 判优。lib:index 的 order/removedDefaultPlaylists 最后应用。
// 原子提交纪律：先暂存 pushedPlStamps/plTomb/LIB_INDEX 变更，仅当 PLAYLISTS
// 真实落盘成功后才提交基线与派发 apply——防止 QuotaExceededError 后基线已推进但
// PLAYLISTS 未落盘导致下一次推送把远端歌单全量墓碑删除
const mergeRemoteLibrary = (items, libIndex) => {
  const saved = readJSON(LS_KEYS.PLAYLISTS, [])
  const arr = Array.isArray(saved) ? saved.filter(p => p && p.id != null) : []
  let touched = false
  let localWon = false
  let persisted = true
  const stagedStampSets = new Map()
  const stagedStampDeletes = new Set()
  const stagedTombDrops = new Set()
  for (const item of items) {
    const id = item.key.slice(PLAYLIST_PREFIX.length)
    const remoteTs = clampRemoteTs(item.updatedAt)
    const idx = arr.findIndex(p => String(p.id) === String(id))
    const localTs = idx === -1 ? 0 : playlistTs(arr[idx])
    if (item.deleted) {
      // 墓碑赢本地才删——本地单更晚动过则留存（它的新版随后推回去复活）
      if (idx !== -1 && remoteTs >= localTs) {
        arr.splice(idx, 1)
        stagedStampDeletes.add(String(id))
        stagedStampSets.delete(String(id))
        touched = true
      } else if (idx !== -1) {
        localWon = true
      } else if (pushedPlStamps.has(String(id))) {
        stagedStampDeletes.add(String(id))
        stagedStampSets.delete(String(id))
      }
      if (remoteTs >= tombTs(id)) stagedTombDrops.add(String(id))
      continue
    }
    const val = item.value
    if (!val || typeof val !== 'object' || val.id == null) continue
    const tTs = tombTs(id)
    if (tTs > remoteTs) {
      if (idx === -1) { localWon = true; continue }
      stagedTombDrops.add(String(id))
    } else if (tTs > 0) {
      stagedTombDrops.add(String(id))
    }
    if (idx === -1) {
      const next = { ...val, updatedAt: remoteTs || val.updatedAt || Date.now() }
      arr.push(next)
      if (!isEphemeralPlaylistId(id)) {
        stagedStampSets.set(String(id), next.updatedAt)
        stagedStampDeletes.delete(String(id))
      }
      touched = true
    } else if (remoteTs >= localTs) {
      const next = { ...val, updatedAt: remoteTs }
      arr[idx] = next
      if (!isEphemeralPlaylistId(id)) {
        stagedStampSets.set(String(id), remoteTs)
        stagedStampDeletes.delete(String(id))
      }
      touched = true
    } else {
      localWon = true
    }
  }

  // lib:index：顺序与移除名单的 LWW 以其自身写戳判（先算重排再统一写盘）
  let pendingLibIndexTs = 0
  let pendingRemovedRaw = null
  if (libIndex) {
    const idxTs = clampRemoteTs(libIndex.updatedAt)
    if (idxTs > 0 && idxTs >= metaTs(LIB_INDEX)) {
      pendingLibIndexTs = idxTs
      if (libIndex.deleted) {
        pendingRemovedRaw = '[]'
      } else {
        const v = libIndex.value && typeof libIndex.value === 'object' ? libIndex.value : {}
        if (Array.isArray(v.removedDefaultPlaylists)) {
          pendingRemovedRaw = JSON.stringify(v.removedDefaultPlaylists)
        }
        if (Array.isArray(v.order)) {
          const pos = new Map(v.order.map((pid, i) => [String(pid), i]))
          const decorated = arr.map((p, i) => [p, pos.get(String(p.id)) ?? v.order.length + i])
          decorated.sort((a, b) => a[1] - b[1])
          const reordered = decorated.map(d => d[0])
          if (reordered.some((p, i) => p !== arr[i])) {
            arr.length = 0
            arr.push(...reordered)
            touched = true
          }
        }
      }
    } else if (metaTs(LIB_INDEX) > idxTs) {
      localWon = true
    }
  }

  // 先落盘 PLAYLISTS；失败（如 QuotaExceededError）时不推进基线、不删墓碑、不派发 apply
  let playlistsPersisted = true
  if (touched) {
    const raw = JSON.stringify(arr)
    if (safeSetLs(LS_KEYS.PLAYLISTS, raw)) {
      knownContent.set(LS_KEYS.PLAYLISTS, raw)
    } else {
      playlistsPersisted = false
      persisted = false
    }
  }

  if (playlistsPersisted) {
    let stampsChanged = false
    for (const id of stagedStampDeletes) {
      if (pushedPlStamps.delete(id)) stampsChanged = true
    }
    for (const [id, ts] of stagedStampSets) {
      if (pushedPlStamps.get(id) !== ts) {
        pushedPlStamps.set(id, ts)
        stampsChanged = true
      }
    }
    if (stampsChanged) syncPersistedPlStamps()
    for (const id of stagedTombDrops) dropPlTomb(id)
    if (pendingRemovedRaw !== null) {
      if (safeSetLs(LS_KEYS.REMOVED_DEFAULT_PLAYLISTS, pendingRemovedRaw)) {
        knownContent.set(LS_KEYS.REMOVED_DEFAULT_PLAYLISTS, pendingRemovedRaw)
        dispatchApply(LS_KEYS.REMOVED_DEFAULT_PLAYLISTS)
      } else {
        persisted = false
      }
    }
    if (pendingLibIndexTs > 0 && persisted) stampMeta(LIB_INDEX, pendingLibIndexTs)
    if (touched) dispatchApply(LS_KEYS.PLAYLISTS)
  }

  if (localWon && playlistsPersisted) dirty.add(LS_KEYS.PLAYLISTS)
  return persisted
}

const applyRemoteItems = (items) => {
  if (!Array.isArray(items) || !items.length) return true
  let allPersisted = true
  const plItems = []
  let libIndex = null
  for (const item of items) {
    if (!item || typeof item.key !== 'string') continue
    if (item.key === LIB_INDEX) { libIndex = item; continue }
    if (item.key.startsWith(PLAYLIST_PREFIX)) { plItems.push(item); continue }
    if (item.key.startsWith(DOC_PREFIX)) {
      if (!applyRemoteDoc(item.key.slice(DOC_PREFIX.length), item)) allPersisted = false
    }
  }
  if (plItems.length || libIndex) {
    if (!mergeRemoteLibrary(plItems, libIndex)) allPersisted = false
  }
  if (dirty.size) scheduleFlush()
  return allPersisted
}

export async function pullFromServer() {
  if (!inited || authPaused || pulling) return pulling
  const myEpoch = syncEpoch
  pullLastTry = Date.now()
  pulling = (async () => {
    try {
      if (flushingPromise) await flushingPromise.catch(() => {})
      if (!inited || authPaused || myEpoch !== syncEpoch) return
      const storedSince = Math.max(0, Number(readJSON(SINCE_KEY, 0)) || 0)
      let since = storedSince
      const items = []
      let guard = 0
      for (;;) {
        const resp = await syncApi.pull(since)
        if (!inited || myEpoch !== syncEpoch) return
        if (!resp || resp.code !== 200) break
        let pageMax = since
        if (Array.isArray(resp.items)) {
          items.push(...resp.items)
          for (const it of resp.items) {
            const s = Number(it?.seq)
            if (Number.isFinite(s) && s > pageMax) pageMax = s
          }
        }
        const progressed = pageMax > since
        since = pageMax
        if (!resp.hasMore || !progressed || ++guard >= 100) break
      }
      const allPersisted = applyRemoteItems(items)
      if (allPersisted && since > storedSince) {
        writeJSON(SINCE_KEY, since, { remoteApplied: true })
      }
    } catch (err) {
      if (myEpoch !== syncEpoch) return
      if (isAuthRequiredError(err)) { pauseSyncOnAuthLoss(); return }
      schedulePullRetry()
    } finally {
      if (myEpoch === syncEpoch) pulling = null
    }
  })()
  return pulling
}

// pull 失败的轻量补拉：60s 节流，已有排程不叠加——失败常态下不放大请求
const schedulePullRetry = () => {
  if (pullRetryTimer || !inited || authPaused) return
  pullRetryTimer = setTimeout(() => {
    pullRetryTimer = null
    void pullFromServer()
  }, PULL_RETRY_MS)
}
// online / visibilitychange→visible 的低频补拉口：与排程重试同一节流
// 窗（距上次发起 ≥PULL_RETRY_MS 才再拉），事件风暴不刷请求
const onSyncForeground = () => {
  if (!inited || authPaused) return
  // 死掉的 SSE 订阅趁回前台重获一次握手（401 瞬态/限流腾位可恢复）——
  // attach 自带 syncEvents/inited 双闸，活流或无 EventSource 环境零代价
  if (!syncEvents) attachSyncEvents()
  if (Date.now() - pullLastTry >= PULL_RETRY_MS) void pullFromServer()
}

// ── 推送 ──
// 把脏集炸成 sync 形态：doc 键整文档，PLAYLISTS 按单 diff，lib:index 恒随歌单写
const buildChanges = (keys) => {
  const changes = []
  const docRaws = new Map()   // lsKey → 本趟发送的 raw（成功后刷 knownContent）
  const plPuts = new Map()    // playlistId → 本趟发送的 updatedAt
  const plTombstones = []     // 本趟发送的墓碑 id
  let libIndexTs = 0
  let libTouched = false
  for (const lsKey of keys) {
    if (lsKey === LS_KEYS.PLAYLISTS || lsKey === LS_KEYS.REMOVED_DEFAULT_PLAYLISTS) {
      libTouched = true
      continue
    }
    if (!DOC_LS_KEYS.has(lsKey)) continue
    const raw = safeGetLs(lsKey)
    const ts = metaTs(lsKey) || Date.now()
    docRaws.set(lsKey, raw)
    changes.push(raw === null
      ? { key: `${DOC_PREFIX}${lsKey}`, value: null, updatedAt: ts, deleted: true }
      : { key: `${DOC_PREFIX}${lsKey}`, value: raw, updatedAt: ts, deleted: false })
  }
  if (libTouched) {
    const saved = readJSON(LS_KEYS.PLAYLISTS, [])
    const list = Array.isArray(saved) ? saved.filter(p => p && p.id != null) : []
    const seen = new Set()
    for (const p of list) {
      const id = String(p.id)
      // 播放上下文产物（single_song_ 分享壳 / saved_queue_ 队列快照）不主动
      // 推：一次性壳随库广播会把他端库塞满临时单。也不进 seen——曾推过的
      // 壳按「本地缺席」口径在下方产墓碑，把服务端上的壳善终掉。收不收由
      // 合并侧定（远端若推来 merge 照旧受理），本侧只管住不推；正常单的
      // 「首脏全推」兜底不受影响
      if (isEphemeralPlaylistId(id)) continue
      seen.add(id)
      const ts = playlistTs(p)
      // 与上次推送快照 diff：新增/updatedAt 变动 → put；未变跳过
      if (pushedPlStamps.get(id) !== ts) {
        changes.push({ key: `${PLAYLIST_PREFIX}${id}`, value: p, updatedAt: ts, deleted: false })
        plPuts.set(id, ts)
      }
    }
    // 消失的 id → deleted 墓碑，两层来源统一到持久表（plTomb）：
    //   1) pushedPlStamps 会话内 diff 检出本趟删除——现记现发。已表内的
    //      保原戳：墓碑戳=真实删除时刻，退避重试/跨会话续发都不漂
    //   2) plTomb 缺席即续发——跨会话删除知识：本会话删单+推送失败+重启
    //      后 pushedPlStamps 归零也照发墓碑（防服务端僵尸行复活）
    for (const id of pushedPlStamps.keys()) {
      // 墓碑戳=本次歌单库写刻（libWriteAt 打在脏标记刻，重试/延迟 flush 不漂）；
      // 兜底 Date.now() 兜的是无写刻可考的非常规缺席（合并肩等）
      if (!seen.has(id) && tombTs(id) === 0) stampPlTomb(id, libWriteAt || Date.now())
    }
    for (const [id, ts] of Object.entries(plTombMap())) {
      if (seen.has(id)) { dropPlTomb(id); continue } // 本地重现——删除知识作废
      changes.push({
        key: `${PLAYLIST_PREFIX}${id}`, value: null,
        updatedAt: Number(ts) > 0 ? ts : Date.now(), deleted: true,
      })
      plTombstones.push(id)
    }
    // lib:index 取写入时刻戳（metaTs(LIB_INDEX) / libWriteAt），而非推/重试刻 Date.now()
    const removed = readJSON(LS_KEYS.REMOVED_DEFAULT_PLAYLISTS, [])
    libIndexTs = metaTs(LIB_INDEX) || libWriteAt || Date.now()
    changes.push({
      key: LIB_INDEX,
      value: {
        order: list.map(p => p.id),
        removedDefaultPlaylists: Array.isArray(removed) ? removed : [],
      },
      updatedAt: libIndexTs,
      deleted: false,
    })
  }
  return { changes, docRaws, plPuts, plTombstones, libIndexTs }
}

const adoptConflicts = (conflicts) => {
  const adopted = []
  for (const c of conflicts) {
    if (!c || typeof c.key !== 'string') continue
    const it = c.item
    if (!it || typeof it !== 'object' || Array.isArray(it)) continue
    adopted.push({ ...it, key: c.key })
  }
  if (adopted.length) applyRemoteItems(adopted)
}

const flushPush = async () => {
  if (flushing || authPaused || !dirty.size) return
  const myEpoch = syncEpoch
  flushing = true
  const batch = [...dirty]
  dirty.clear()
  const run = (async () => {
    try {
      if (pulling) await pulling
      if (!inited || myEpoch !== syncEpoch) return
      if (authPaused) {
        for (const k of batch) dirty.add(k)
        return
      }
      const built = buildChanges(batch)
      const sendable = []
      for (const c of built.changes) {
        const valueBytes = byteLen(c.deleted
          ? 'null'
          : JSON.stringify(c.value === undefined ? null : c.value))
        if (valueBytes > PUSH_MAX_VALUE_BYTES) {
          console.warn('[sync] 单条 value 超 256KB 上限，跳过推送:', c.key)
          built.docRaws.delete(c.key.startsWith(DOC_PREFIX) ? c.key.slice(DOC_PREFIX.length) : c.key)
          if (c.key.startsWith(PLAYLIST_PREFIX)) built.plPuts.delete(c.key.slice(PLAYLIST_PREFIX.length))
          continue
        }
        sendable.push({ ch: c, valueBytes })
      }
      if (sendable.length) {
        const rejected = []
        // 记录在 conflicts/rejected 中出现过的 playlist:<id>：冲突条目已由
        // adoptConflicts 按服务端真相刷新 pushedPlStamps，被拒条目未被服务端
        // 接受——收尾推进基线必须跳过这些 id，避免旧本地 put/tomb 反向覆盖基线
        const skipPlStampIds = new Set()
        let chunk = []
        let chunkBytes = 0
        const sendChunk = async () => {
          const sent = chunk
          chunk = []
          chunkBytes = 0
          const resp = await syncApi.push(sent)
          if (!inited || myEpoch !== syncEpoch) return
          if (!resp || resp.code !== 200) throw new Error(`sync push code=${resp?.code}`)
          if (Array.isArray(resp.rejected)) {
            rejected.push(...resp.rejected)
            for (const r of resp.rejected) {
              if (typeof r?.key === 'string' && r.key.startsWith(PLAYLIST_PREFIX)) {
                skipPlStampIds.add(r.key.slice(PLAYLIST_PREFIX.length))
              }
            }
          }
          if (Array.isArray(resp.conflicts) && resp.conflicts.length) {
            for (const c of resp.conflicts) {
              if (typeof c?.key === 'string' && c.key.startsWith(PLAYLIST_PREFIX)) {
                skipPlStampIds.add(c.key.slice(PLAYLIST_PREFIX.length))
              }
            }
            adoptConflicts(resp.conflicts)
          }
        }
        for (const s of sendable) {
          if (chunk.length >= PUSH_CHUNK_SIZE
            || (chunk.length > 0 && chunkBytes + s.valueBytes > PUSH_BATCH_BUDGET_BYTES)) {
            await sendChunk()
            if (!inited || myEpoch !== syncEpoch) return
          }
          chunk.push(s.ch)
          chunkBytes += s.valueBytes
        }
        if (chunk.length) await sendChunk()
        if (!inited || myEpoch !== syncEpoch) return
        // 仅当在途期间本地未被新写覆写时才推进该键基线
        for (const [k, raw] of built.docRaws) {
          if (dirty.has(k)) continue
          const cur = safeGetLs(k)
          if (cur !== raw) continue
          if (raw === null) knownContent.delete(k)
          else knownContent.set(k, raw)
        }
        let plStampsUpdated = false
        for (const [id, ts] of built.plPuts) {
          if (skipPlStampIds.has(id)) continue
          if ((pushedPlStamps.get(id) || 0) < ts) {
            pushedPlStamps.set(id, ts)
            plStampsUpdated = true
          }
        }
        for (const id of built.plTombstones) {
          if (skipPlStampIds.has(id)) continue
          if (pushedPlStamps.delete(id)) plStampsUpdated = true
        }
        if (plStampsUpdated) syncPersistedPlStamps()
        if (built.libIndexTs && metaTs(LIB_INDEX) < built.libIndexTs) {
          stampMeta(LIB_INDEX, built.libIndexTs)
        }
        failStreak = 0
        if (rejected.length) {
          console.warn('[sync] 部分变更被服务端拒绝:',
            rejected.map(r => r?.key ?? r).join(', '))
        }
      }
    } catch (err) {
      if (myEpoch !== syncEpoch) return
      for (const k of batch) dirty.add(k)
      if (isAuthRequiredError(err)) { pauseSyncOnAuthLoss(); return }
      failStreak++
      const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (failStreak - 1))
      clearTimeout(retryTimer)
      retryTimer = setTimeout(() => { retryTimer = null; void flushPush() }, delay)
    } finally {
      if (myEpoch === syncEpoch) {
        flushing = false
        flushingPromise = null
        if (dirty.size && !flushTimer && !retryTimer && !authPaused) scheduleFlush()
      }
    }
  })()
  flushingPromise = run
  return run
}

const scheduleFlush = () => {
  if (authPaused) return
  // trailing 防抖 + maxWait 截尾：连续写（播放中 PLAYER_STATE ~1/s 一档）
  // 会把 1.5s 窗口无限重排——首脏起算超 MAX_WAIT_MS 必发，播放期不零推送
  if (!firstDirtyAt) firstDirtyAt = Date.now()
  const wait = Math.max(0, Math.min(DEBOUNCE_MS, firstDirtyAt + MAX_WAIT_MS - Date.now()))
  clearTimeout(flushTimer)
  flushTimer = setTimeout(() => { flushTimer = null; firstDirtyAt = 0; void flushPush() }, wait)
}

// 杀页/转后台兜底 flush：best-effort——脏集有货就把 push 发出去（axios
// 发出去即尽人事，绝不阻塞卸载；丢一趟也只是慢收敛，本地已落盘）
const flushNow = () => {
  if (!inited || authPaused || !dirty.size) return
  clearTimeout(flushTimer)
  flushTimer = null
  firstDirtyAt = 0
  void flushPush()
}
const onSyncPageHide = () => flushNow()
const onSyncVisibility = () => {
  if (typeof document === 'undefined') return
  if (document.visibilityState === 'hidden') flushNow()
  else onSyncForeground()
}
// 恢复联网：旁路 60s 节流，重置退避并立即拉取+推送积压脏键
const onSyncOnline = () => {
  if (!inited || authPaused) return
  failStreak = 0
  clearTimeout(retryTimer); retryTimer = null
  clearTimeout(pullRetryTimer); pullRetryTimer = null
  if (!syncEvents) attachSyncEvents()
  void pullFromServer()
  if (dirty.size) flushNow()
}
// 跨 Tab 一致性：另一 Tab 修改 SYNC_META（含 plTomb/plStamps）或同步键时失效内存缓存并刷新订阅者
const onCrossTabStorage = (e) => {
  if (!inited) return
  if (e.key === null || e.key === META_KEY) {
    docMeta = null
    if (!restorePlStampsFromMeta()) pushedPlStamps.clear()
  }
  if (e.key && SYNC_LS_KEYS.has(e.key)) {
    const cur = safeGetLs(e.key)
    if (cur === null) knownContent.delete(e.key)
    else knownContent.set(e.key, cur)
    dispatchApply(e.key)
  }
}

// ── 实时失效通知（SSE /sync/events）──
// initSync 成功后挂 EventSource：服务端同桶 push 落地即广播
// `event:changed data:{seq}`。帧只提示「有变更」不载数据——收帧走
// pullFromServer() 本体的在途去重，绕开 onSyncForeground 的
// PULL_RETRY_MS 节流窗（那是前台/失败补拉的低频闸；服务端已明示
// 有变更时不该再等）。SSE_PULL_MIN_MS 是相邻拉取的最小间隔：
// 服务端每推必广播，他端连续编辑会打一串帧——合并成 ≤1 拉/秒，
// 窗内到帧排程窗尾一趟（trailing，末条变更不丢）；定时器到点还会
// 复核节流钟——排程等待期间别路 pull 刚跑过则顺延剩余窗，不产
// <1s 间隔的冗余拉。
// EventSource 自带重连退避——瞬时断线由浏览器回连，open/收帧即把
// error 连击清零；error 只计数防永不可恢复场景空转：连击
// ≥SSE_MAX_ERRORS 或 readyState=CLOSED（非 2xx 拒连如 401/429，
// 浏览器只发一次 error 不再回连）即 close 放弃。放弃不是终态——
// onSyncForeground（回前台/回网）会把 syncEvents=null 的订阅重挂
// 一次（attachSyncEvents 幂等闸去重），401 瞬态/限流腾位可自愈。
let syncEvents = null
let syncEventsErrStreak = 0
let ssePullTimer = null
const SSE_MAX_ERRORS = 3
const SSE_PULL_MIN_MS = 1000

const scheduleSsePull = (delay) => {
  if (ssePullTimer || !inited) return
  // 距上次 pull 发起（pullLastTry——首拉/手动/补拉同钟）不足 1s
  // 的帧合并到窗尾一趟；已排程的连发不再叠加
  const wait = delay ?? Math.max(0, SSE_PULL_MIN_MS - (Date.now() - pullLastTry))
  ssePullTimer = setTimeout(() => {
    ssePullTimer = null
    if (!inited) return
    // 到点先复核节流钟：排程等待期间 PTR/前台来源的 pull 可能刚跑过
    //（pullLastTry 是同一只钟会被推进），照点发射会产一趟 <1s 间隔的
    // 冗余拉——按剩余窗顺延，落点仍贴在 1s 节流边界上
    const remain = SSE_PULL_MIN_MS - (Date.now() - pullLastTry)
    if (remain > 0) { scheduleSsePull(remain); return }
    // 在途 pull 会把这趟 dedup 掉——顺延一整个节流窗补拉（不能按
    // pullLastTry 折算：在途不推进该钟，折算即 0ms 空转自旋）：
    // 在途期到的帧若被 dedup 吃掉，本次变更要等下趟偶然拉取才收敛
    if (pulling) { scheduleSsePull(SSE_PULL_MIN_MS); return }
    void pullFromServer()
  }, wait)
}

const attachSyncEvents = () => {
  if (syncEvents || !inited || authPaused) return // initSync/回前台重挂同口——重复挂 ES 去重
  if (typeof openSyncEvents !== 'function') return // 桩模块缺该导出时静默
  // let 预置再赋值——回调经入参交给 openSyncEvents，异形实现若在返回前
  // 同步派发一帧，闭包引用未初始化的 const 会 TDZ 炸；null 起评让「挂接
  // 完成前的帧」走下方 !es 守卫与死流残帧同口径丢弃
  let es = null
  es = openSyncEvents(() => {
    if (!es || es !== syncEvents) return // 死流残帧（旧订阅/已 close/未挂完）不理会
    // 收到帧=连接活着——error 连击与 open 同口径清零
    syncEventsErrStreak = 0
    scheduleSsePull()
  })
  if (!es) return // 无 EventSource 环境——前台/在线补拉照常兜底
  syncEvents = es
  syncEventsErrStreak = 0
  es.addEventListener('open', () => {
    if (es !== syncEvents) return // 死流晚发的 open 不清新订阅的连击簿记
    syncEventsErrStreak = 0
  })
  es.addEventListener('error', () => {
    if (es !== syncEvents) return
    // readyState=CLOSED(2)=浏览器已弃连（非 2xx 响应：401/429 等）——只发
    // 一次 error 且不再自动重连，连击簿记永远走不到上限：errStreak 恒 1、
    // syncEvents 恒真把 attach 闸短路死。就地按放弃收口与连击上限同口
    if (es.readyState === 2 || ++syncEventsErrStreak >= SSE_MAX_ERRORS) closeSyncEvents()
  })
}

// 关闭事件订阅 + 清节流排程。引擎复位（resetSyncState）与测试
// teardown 用；error 上限/readyState=CLOSED 死流触发的自闭也走本口——
// close 后由 onSyncForeground 回前台/回网时重挂（attachSyncEvents 双闸）
export function closeSyncEvents() {
  const es = syncEvents
  syncEvents = null
  syncEventsErrStreak = 0
  clearTimeout(ssePullTimer)
  ssePullTimer = null
  if (es) try { es.close() } catch { /* 异形实现不挡清理 */ }
}

// ── 引擎生命周期 ──
// App.vue onMounted 尾部调用：注册写钩 + 补记绕钩键。此后 pullFromServer 发首拉
export function initSync() {
  if (inited) return
  inited = true
  authPaused = false
  // firstSync 判定必须在 pendingWrites 回放与 plStamps 补种之前捕获：回放对 doc 键会
  // stampMeta → META_KEY 落盘 → 回放后再读 safeGetLs(META_KEY) 恒非 null，
  // 存量播种永判假。生产链必踩：setup 顶挂写钩→init 前
  // savePlayerStateToStorage 几乎必跑→PLAYER_STATE 进 pendingWrites
  const firstSync = readJSON(SINCE_KEY) === null && safeGetLs(META_KEY) === null
  // 跨刷新恢复已知歌单推送基线：优先读 SYNC_META.plStamps；升级自旧版（无
  // plStamps 键的已同步端）且 init 前未发生歌单写时，用当前 LS 存量非临时歌单
  // 补种基线，使刷新后首删立即可产出墓碑同步到服务端
  if (!restorePlStampsFromMeta() && !firstSync && !pendingWrites.has(LS_KEYS.PLAYLISTS)) {
    const saved = readJSON(LS_KEYS.PLAYLISTS, [])
    if (Array.isArray(saved) && saved.length) {
      let seeded = false
      for (const p of saved) {
        if (!p || p.id == null) continue
        const id = String(p.id)
        if (isEphemeralPlaylistId(id)) continue
        pushedPlStamps.set(id, playlistTs(p))
        seeded = true
      }
      if (seeded) syncPersistedPlStamps()
    }
  }
  setWriteHook(onStorageWrite)
  // 叶模块（主题/偏好）远端回填订阅——它们的模块域不持引擎引用，
  // 订阅边全部挂在本侧
  for (const [k, h] of LEAF_APPLY_HANDLERS) onRemoteApply(k, h)
  // 卸载/前后台/回网钩子（同函数引用重挂幂等；resetSyncState 统一摘）：
  // 杀页兜底 flush、回前台低频补拉
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', onSyncPageHide)
    window.addEventListener('online', onSyncOnline)
    window.addEventListener('storage', onCrossTabStorage)
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onSyncVisibility)
  }
  // init 前攒下的写统一回放——真实写按「刚写过」拿 now 戳；空白引导写
  // （bootstrapPendingWrites）在 firstSync 时不抢打 now 戳，留给下方 firstSync 播种
  // 盖 SEED_TS，防止新设备首登用空白默认 PLAYER_STATE 覆盖服务端真实进度
  for (const k of pendingWrites) onStorageWrite(k)
  pendingWrites.clear()
  if (!firstSync) {
    for (const k of bootstrapPendingWrites) onStorageWrite(k)
  }
  bootstrapPendingWrites.clear()
  // 跨刷新遗留删除对账：若上个会话删完歌单后在防抖/推送完成前关页，本机 LS 已无该单但
  // pushedPlStamps 仍在，或 plTomb 中留有未推墓碑——立即补齐墓碑并标脏推送，防被拉取复活
  if (!firstSync) {
    const saved = readJSON(LS_KEYS.PLAYLISTS, [])
    const seen = new Set()
    if (Array.isArray(saved)) {
      for (const p of saved) {
        if (!p || p.id == null) continue
        const id = String(p.id)
        if (!isEphemeralPlaylistId(id)) seen.add(id)
      }
    }
    for (const id of pushedPlStamps.keys()) {
      if (!seen.has(id) && tombTs(id) === 0) {
        stampPlTomb(id, metaTs(LIB_INDEX) || Date.now())
      }
    }
    if (Object.keys(plTombMap()).length > 0) {
      dirty.add(LS_KEYS.PLAYLISTS)
    }
  }
  // 首同步（本机从未建立同步态——无游标无写戳表）：存量 LS 全量记脏一趟，
  // 否则本机老数据永远等不到「下一次本地写」才上行。远端已有更新值的键
  // 靠 push conflicts 回包采纳收敛；推送让行在途拉取（flushPush 内 await
  // pulling），拉到的远端值不会被当成本地变更回顶
  if (firstSync) {
    for (const k of SYNC_LS_KEYS) {
      if (safeGetLs(k) === null) continue
      if (DOC_LS_KEYS.has(k) && !metaTs(k)) stampMeta(k, SEED_TS)
      dirty.add(k)
    }
    if (!metaTs(LIB_INDEX) && (safeGetLs(LS_KEYS.PLAYLISTS) !== null
      || safeGetLs(LS_KEYS.REMOVED_DEFAULT_PLAYLISTS) !== null)) {
      stampMeta(LIB_INDEX, SEED_TS)
    }
  }
  // SETUP_DISMISSED 是白名单里唯一绕过钩子的写点（auth-state.js 裸 setItem，
  // 不在前端同步文件域内）：除首同步播种外，每次 init 也兜底补记——
  // dismissSetup 抢在 initSync 前触发时 watcher 的 markDirty 会进 pending
  // 集回放，此处再补一层保险（双保险，metaTs 判重不重复盖戳）
  if (safeGetLs(LS_KEYS.SETUP_DISMISSED) !== null && !metaTs(LS_KEYS.SETUP_DISMISSED)) {
    stampMeta(LS_KEYS.SETUP_DISMISSED, Date.now())
    dirty.add(LS_KEYS.SETUP_DISMISSED)
  }
  if (dirty.size) scheduleFlush()
  // 实时失效通知挂订阅（幂等——重复 initSync 不重复开 ES）：收
  // changed 即主动拉，比等前台/失败补拉收敛快一拍
  attachSyncEvents()
}

// 测试隔离/引擎复位：清脏集、订阅表、基线与计时器并摘掉写钩——
// 生产路径只进 initSync，本函数是给 spec 用的逃生口
export function resetSyncState() {
  syncEpoch++
  inited = false
  authPaused = false
  dirty.clear()
  pendingWrites.clear()
  bootstrapPendingWrites.clear()
  bootstrapWriteDepth = 0
  applyHandlers.clear()
  knownContent.clear()
  remoteDeleted.clear()
  pushedPlStamps.clear()
  docMeta = null
  futureTsWarned = false
  failStreak = 0
  flushing = false
  flushingPromise = null
  pulling = null
  firstDirtyAt = 0
  libWriteAt = 0
  pullLastTry = 0
  clearTimeout(flushTimer)
  clearTimeout(retryTimer)
  clearTimeout(pullRetryTimer)
  flushTimer = null
  retryTimer = null
  pullRetryTimer = null
  if (typeof window !== 'undefined') {
    window.removeEventListener('pagehide', onSyncPageHide)
    window.removeEventListener('online', onSyncOnline)
    window.removeEventListener('storage', onCrossTabStorage)
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onSyncVisibility)
  }
  setWriteHook(null)
  closeSyncEvents()
}

// ── 下拉刷新（PTR）手势判定 ──
// 纯状态机零 DOM 依赖——App.vue 触层把触摸坐标与容器滚动态喂进来，
// 阈值与方向锁收口此处可直测。armed=起手成立（触点在滚动容器可视顶缘
// PTR_TOP_ZONE_PX 内 且 scrollTop≤0）；move 返回下拉位移 px 供指示器
// 跟随（0=不显示）；end 按位移达 PTR_THRESHOLD_PX 判 'refresh'。
// 全程不产副作用——preventDefault/元素位移全在 App.vue 触层（选择
// 全 passive 不拦截：顶缘下拉本就无原生滚动位移，正常滚动零干扰）
export const PTR_TOP_ZONE_PX = 60
export const PTR_THRESHOLD_PX = 64
const PTR_DIR_LOCK_PX = 8 // 方向锁行程——首段位移定横竖，横滑判负即弃手势

export function createPullRefresh() {
  let armed = false
  let dir = null   // null=未定 | 'v' 竖向 | 'h' 横向（放弃）
  let startX = 0
  let startY = 0
  let pullPx = 0
  return {
    // topOffset=触点距容器可视顶缘；scrollTop=容器当前滚动位
    start({ x = 0, y = 0, topOffset = Infinity, scrollTop = 0 } = {}) {
      armed = topOffset >= 0 && topOffset <= PTR_TOP_ZONE_PX && scrollTop <= 0
      dir = null
      startX = x
      startY = y
      pullPx = 0
      return armed
    },
    // 返回当前下拉位移（指示器高度）；scrollTop>0=容器被拖离顶即作废
    move({ x = 0, y = 0, scrollTop = 0 } = {}) {
      if (!armed) return 0
      if (scrollTop > 0) { armed = false; pullPx = 0; return 0 }
      const dx = x - startX
      const dy = y - startY
      // 首段显著位移定方向：横向滑（列表行内手势/翻页）不截胡
      if (dir === null && Math.max(Math.abs(dx), Math.abs(dy)) >= PTR_DIR_LOCK_PX) {
        dir = Math.abs(dy) >= Math.abs(dx) ? 'v' : 'h'
      }
      if (dir === 'h') { armed = false; pullPx = 0; return 0 }
      pullPx = Math.max(0, dy)
      return pullPx
    },
    // 'refresh'=过阈触发刷新；'cancel'=未过阈/未武装回弹收起
    end() {
      const fire = armed && pullPx >= PTR_THRESHOLD_PX
      armed = false
      pullPx = 0
      return fire ? 'refresh' : 'cancel'
    },
    cancel() { armed = false; pullPx = 0 },
    get active() { return armed },
  }
}
