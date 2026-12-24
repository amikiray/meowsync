// 歌单编辑策略与展示规则。产品政策留在本文件，不进 src/shared/predicates.js。
import { songCoverUrl } from './song.js'
import { isImgProxyHost } from '../shared/img-proxy-hosts.js'
import {
  QQ_SONG_ID_RE, BV_TRACK_ID_RE, YT_TRACK_ID_RE,
  NETEASE_ID_BOUNDED_RE, parseProviderShellId,
} from '../shared/predicates.js'

// 用户自建空白本地单（createLocalPlaylist 的 id 形状）：无上游封面，默认跟随第一首。
const BLANK_LOCAL_PLAYLIST_ID_RE = /^local_pl_\d+$/
// 分享链导入的 mix 歌单（importMixPlaylist 的 fnv-1a32 壳 id）。
const MIX_PLAYLIST_ID_RE = /^local_pl_mix_[0-9a-z]+$/
// 本站 file_ 封面工件。pathname 可以是 /downloads/songs/file_…/file，
// 也可以在前面加一段或多段非空部署前缀（生产 BASE_URL=/music/ 或 /app/music/）。
// 相对路径与带开发端口的绝对地址都认；kind 必须是 cover。主机不收紧。
const FILE_COVER_PATH_RE = /^(?:\/[^/]+)*\/downloads\/songs\/(file_[0-9a-z]{8,40})\/file$/

const COVER_UPLOAD_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp'])
export const COVER_UPLOAD_MAX_BYTES = 32 * 1024 * 1024

export function isBlankLocalPlaylistId(id) {
  return BLANK_LOCAL_PLAYLIST_ID_RE.test(String(id ?? ''))
}

// 允许编辑名称与封面的歌单：自建空白单 / QQ·B站·YouTube 导入单 / mix 分享导入单 / 网易云数值单。
// 临时播放上下文（single_song_* / saved_queue_*）与服务端上传锚点（local_uploads）拒编辑。
export function isEditablePlaylistId(id) {
  const s = String(id ?? '')
  return BLANK_LOCAL_PLAYLIST_ID_RE.test(s)
    || parseProviderShellId(s) !== null
    || MIX_PLAYLIST_ID_RE.test(s)
    || (NETEASE_ID_BOUNDED_RE.test(s) && !/^0+$/.test(s))
}

export function validateCoverUploadFile(file) {
  if (!file || typeof file !== 'object') return { ok: false, reason: 'empty' }
  const name = String(file.name || '')
  const ext = (name.match(/\.([0-9A-Za-z]{1,8})$/)?.[1] || '').toLowerCase()
  if (!COVER_UPLOAD_EXTS.has(ext)) return { ok: false, reason: 'bad-ext' }
  if (Number(file.size) <= 0) return { ok: false, reason: 'empty' }
  if (Number(file.size) > COVER_UPLOAD_MAX_BYTES) return { ok: false, reason: 'too-large' }
  return { ok: true, ext }
}

// 与 createLocalPlaylist 同一表达式：trim 后按码点截到 40
export function normalizePlaylistName(raw) {
  const name = [...String(raw || '').trim()].slice(0, 40).join('')
  if (!name) return { ok: false, reason: 'empty' }
  return { ok: true, name }
}

// 精确相等，不折叠大小写，不把其它条目再 trim。自身当前名字不算冲突。
export function playlistNameTaken(name, playlists, selfId) {
  return (playlists || []).some(p => p?.name === name && String(p.id) !== String(selfId))
}

function parseCoverInput(url) {
  if (url.startsWith('/')) {
    try {
      return { relative: true, parsed: new URL(url, 'http://cover-parse.invalid') }
    } catch {
      return null
    }
  }
  try {
    return { relative: false, parsed: new URL(url) }
  } catch {
    return null
  }
}

function isLocalFileCover(parsed) {
  return FILE_COVER_PATH_RE.test(parsed.pathname)
    && parsed.searchParams.get('kind') === 'cover'
    && parsed.searchParams.get('playlistId') === 'local_uploads'
}

// 从歌单封面 URL 提取本地上传封面工件的 file_* songId（非合法本地封面工件返回 null）：
// 供删除歌单/更换封面自动回收孤儿文件，以及 fileTrackRefCount 计入封面引用防删曲误伤
export function extractFileCoverSongId(raw) {
  if (typeof raw !== 'string') return null
  const url = raw.trim()
  if (!url || /[\s\\]/.test(url) || url.startsWith('//')) return null
  const parsed = parseCoverInput(url)
  if (!parsed) return null
  const { relative, parsed: u } = parsed
  if (relative && u.host !== 'cover-parse.invalid') return null
  if (!relative && u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (u.username || u.password) return null
  if (!isLocalFileCover(u)) return null
  const m = FILE_COVER_PATH_RE.exec(u.pathname)
  return m ? m[1] : null
}

// 绝对地址存规范形。URL 解析器会把协议和主机收成小写，但原串还是 HTTP://
// 时，渲染器用 resolveApiBaseUrl() 做区分大小写的前缀比较会对不上，
// 再去碰非默认端口，封面变占位。相对路径不走这里。
function canonicalAbsoluteCover(u) {
  return `${u.protocol}//${u.host}${u.pathname}${u.search}${u.hash}`
}

export function acceptCoverUrl(raw) {
  if (typeof raw !== 'string') return { ok: false, reason: 'empty' }
  const url = raw.trim()
  if (!url) return { ok: false, reason: 'empty' }
  if (url.length > 500) return { ok: false, reason: 'too-long' }
  if (/[\s\\]/.test(url)) return { ok: false, reason: 'bad' }
  if (url.startsWith('//')) return { ok: false, reason: 'bad' }
  const parsed = parseCoverInput(url)
  if (!parsed) return { ok: false, reason: 'bad' }
  const { relative, parsed: u } = parsed
  if (relative && u.host !== 'cover-parse.invalid') return { ok: false, reason: 'bad' }
  // 工件地址：相对形，或无凭据的 http(s)（开发端口放行，凭据形与反斜杠一律拒）
  if (isLocalFileCover(u) && !u.username && !u.password
    && (relative || u.protocol === 'http:' || u.protocol === 'https:')) {
    return { ok: true, url: relative ? url : canonicalAbsoluteCover(u) }
  }
  if (!relative
    && (u.protocol === 'http:' || u.protocol === 'https:')
    && !u.username && !u.password
    && u.port === ''
    && isImgProxyHost(u.hostname)) {
    return { ok: true, url: canonicalAbsoluteCover(u) }
  }
  return { ok: false, reason: 'bad' }
}

export function trackCoverCandidates(tracks) {
  const out = []
  const seen = new Set()
  if (!Array.isArray(tracks)) return out
  for (const t of tracks) {
    const url = songCoverUrl(t)
    if (!url) continue
    if (!acceptCoverUrl(url).ok) continue
    if (seen.has(url)) continue
    seen.add(url)
    const label = t?.name ? String(t.name) : '未命名'
    out.push({ url, label })
    if (out.length >= 12) break
  }
  return out
}

// 与服务端 sanitizeMirrorTracks 收曲条件相同：纯数字 / qq_ / bv_ / yt_。file_ 不算。
export function playlistHasMirrorableTrack(tracks) {
  if (!Array.isArray(tracks)) return false
  return tracks.some(t => {
    const id = String(t?.id ?? '')
    return /^\d+$/.test(id)
      || QQ_SONG_ID_RE.test(id)
      || BV_TRACK_ID_RE.test(id)
      || YT_TRACK_ID_RE.test(id)
  })
}

function nonemptyCover(value) {
  return typeof value === 'string' && value !== '' ? value : ''
}

// 自建空白单（local_pl_ + 纯数字）且没有手动封面时，展示跟 tracks[0]。
// 不往后找有图的曲，也不读库里的 coverImgUrl——旧的自动封面不算手动封面。
// 其余歌单（外部导入/远端单等）用 coverImgUrl，空了再用 picUrl；都没有就是空串（音符占位）。
export function playlistDisplayCover(playlist) {
  if (isBlankLocalPlaylistId(playlist?.id) && playlist?.coverCustom !== true) {
    return songCoverUrl(playlist?.tracks?.[0]) || ''
  }
  return nonemptyCover(playlist?.coverImgUrl) || nonemptyCover(playlist?.picUrl)
}
