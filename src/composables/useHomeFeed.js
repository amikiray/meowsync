import { ref, onBeforeUnmount } from 'vue'
import { readJSON, writeJSON, LS_KEYS } from '../lib/storage.js'
import { onRemoteApply } from '../lib/sync.js'
import { isSingleSongShellId, slimTrack } from '../lib/song.js'
import { playlistDisplayCover } from '../lib/playlist-edit.js'

const PLAY_HISTORY_STORAGE_KEY = LS_KEYS.PLAY_HISTORY
const PLAYLIST_HISTORY_STORAGE_KEY = LS_KEYS.PLAYLIST_HISTORY

// 最近播放历史：localStorage 持久化（20 条去重置顶）。
// 首页货架全部由本地历史派生，无网络请求。
// deps 由宿主注入：三张 ref 服务 recordPlaylistHistory 查单
export function useHomeFeed({ userPlaylists, selectedPlaylist, playingPlaylistId }) {
  const playHistory = ref([])
  const playlistHistory = ref([])

  // 最近播放：按 id 去重置顶、截 20 首；只存渲染/重播需要的字段，
  // 接口原始对象（含 alia 等大字段）整只塞 storage 会撑爆配额
  const recordPlayHistory = (song) => {
    if (!song || song.id == null) return
    // 与歌单库同一份 slimTrack 白名单——历史条目也只吃渲染+重播字段，
    // 接口原对象（alia/嵌套 privilege）20 条就是 ~40-80KB 死重
    const entry = slimTrack(song)
    playHistory.value = [entry, ...playHistory.value.filter(s => String(s.id) !== String(song.id))].slice(0, 20)
    // 写盘失败（配额满等）= 刷新后货架静默为空——留痕不打扰（不弹 toast）
    if (!writeJSON(PLAY_HISTORY_STORAGE_KEY, playHistory.value)) {
      console.warn('[home-feed] 最近播放历史持久化失败，刷新后本次记录将丢失')
    }
  }

  // 从最近播放历史移除指定曲目（删除已上传 file_ 资产后清掉失效卡片，避免点回 404）
  const removeFromPlayHistory = (songId) => {
    if (songId == null) return
    const next = playHistory.value.filter(s => String(s.id) !== String(songId))
    if (next.length === playHistory.value.length) return
    playHistory.value = next
    if (!writeJSON(PLAY_HISTORY_STORAGE_KEY, playHistory.value)) {
      console.warn('[home-feed] 最近播放历史持久化失败')
    }
  }

  // 最近播放的歌单：记播放上下文的归属歌单（playingPlaylistId，已在快照时锁死）。
  // single_song_ 单曲分享是临时壳不算歌单；saved_queue_ 是用户歌单照记。
  // 对象优先查 userPlaylists 活副本（本地歌单的 tracks 只有那里有），查不到才落 stub
  const recordPlaylistHistory = () => {
    const pid = playingPlaylistId.value
    if (pid == null || isSingleSongShellId(pid)) return
    const pl = userPlaylists.value.find(p => String(p.id) === String(pid))
      || (String(selectedPlaylist.value?.id) === String(pid) ? selectedPlaylist.value : null)
    if (!pl) return
    const entry = {
      id: pl.id, name: pl.name,
      coverImgUrl: playlistDisplayCover(pl) || '',
      trackCount: pl.trackCount ?? pl.tracks?.length
    }
    playlistHistory.value = [entry, ...playlistHistory.value.filter(p => String(p.id) !== String(pid))].slice(0, 20)
    // 同 recordPlayHistory：写盘失败留痕不弹窗
    if (!writeJSON(PLAYLIST_HISTORY_STORAGE_KEY, playlistHistory.value)) {
      console.warn('[home-feed] 最近歌单历史持久化失败，刷新后本次记录将丢失')
    }
  }

  // init 恢复：脏条目（无 id）滤掉
  const restoreHistory = () => {
    const savedHistory = readJSON(PLAY_HISTORY_STORAGE_KEY)
    if (Array.isArray(savedHistory)) {
      playHistory.value = savedHistory.filter(s => s && s.id != null)
    }
    const savedPlHistory = readJSON(PLAYLIST_HISTORY_STORAGE_KEY)
    if (Array.isArray(savedPlHistory)) {
      playlistHistory.value = savedPlHistory.filter(p => p && p.id != null)
    }
  }

  // 多端同步远端落地：引擎已把整文档写进 LS，内存货架按各自 key 重读同一事实源。
  // 与 restoreHistory 不同——远端删除（键缺席）也要映成空表
  const rereadPlayHistory = () => {
    const savedHistory = readJSON(PLAY_HISTORY_STORAGE_KEY)
    playHistory.value = Array.isArray(savedHistory)
      ? savedHistory.filter(s => s && s.id != null) : []
  }
  const rereadPlaylistHistory = () => {
    const savedPlHistory = readJSON(PLAYLIST_HISTORY_STORAGE_KEY)
    playlistHistory.value = Array.isArray(savedPlHistory)
      ? savedPlHistory.filter(p => p && p.id != null) : []
  }
  const unsubPlayHistory = onRemoteApply(PLAY_HISTORY_STORAGE_KEY, rereadPlayHistory)
  const unsubPlaylistHistory = onRemoteApply(PLAYLIST_HISTORY_STORAGE_KEY, rereadPlaylistHistory)
  onBeforeUnmount(() => {
    unsubPlayHistory?.()
    unsubPlaylistHistory?.()
  })

  return {
    playHistory, playlistHistory,
    recordPlayHistory, removeFromPlayHistory, recordPlaylistHistory, restoreHistory
  }
}
