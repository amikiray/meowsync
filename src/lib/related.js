// 相关曲分派共享层：WatchView 相关面板与 usePlayer 队列耗尽接续共用同一
// 口径——判源/缺料早退/种曲剔除三处语义同源，两处各写一份必漂移。
// 叶模块定位：纯函数 + musicApi/builders，不引组件/composable/同步引擎
import { musicApi } from '../api/music.js'
import { BV_TRACK_ID_RE, YT_TRACK_ID_RE, QQ_SONG_ID_RE } from './url.js'
import { buildBilibiliSong, buildYouTubeSong, buildQQSong, QQ_ARTIST_FALLBACK } from './external-songs.js'

// 判源：曲目 id 前缀定源——provider 块在场与否不改源归属（缺 provider 块的
// 老持久化行只剩前缀 id，内嵌凭据是唯一真理，与 usePlayer bvM/ytM 解形、
// songSourceUrl 的「provider 块优先、id 解形兜底」同惯例）
export const relatedSourceOf = (song) => {
  const id = String(song?.id ?? '')
  if (BV_TRACK_ID_RE.test(id)) return 'bili'
  if (YT_TRACK_ID_RE.test(id)) return 'yt'
  if (QQ_SONG_ID_RE.test(id)) return 'qq'
  return 'netease'
}

const firstArtistOf = (song) => {
  const list = Array.isArray(song?.ar) && song.ar.length
    ? song.ar
    : (Array.isArray(song?.artists) ? song.artists : [])
  const first = list[0]
  return typeof first === 'string' ? first : first?.name
}

export const relatedFetch = async (song, abortSignal = null) => {
  if (song?.id == null) return null
  const seedId = String(song.id)
  const source = relatedSourceOf(song)
  if (source === 'bili') {
    const bvid = song.bilibili?.bvid || BV_TRACK_ID_RE.exec(seedId)?.[1]
    if (!bvid) return null
    const r = abortSignal
      ? await musicApi.getBiliRelated(bvid, abortSignal)
      : await musicApi.getBiliRelated(bvid)
    return {
      source,
      items: (r?.items || []).map(buildBilibiliSong)
        .filter(s => s?.id != null && s.bilibili?.bvid !== bvid),
    }
  }
  if (source === 'yt') {
    const videoId = song.youtube?.videoId || YT_TRACK_ID_RE.exec(seedId)?.[1]
    if (!videoId) return null
    const r = abortSignal
      ? await musicApi.getYouTubeRelated(videoId, abortSignal)
      : await musicApi.getYouTubeRelated(videoId)
    return {
      source,
      items: (r?.items || []).map(buildYouTubeSong)
        .filter(s => s?.id != null && s.youtube?.videoId !== videoId),
    }
  }
  const artist = firstArtistOf(song)
  if (!artist || (source === 'qq' && artist === QQ_ARTIST_FALLBACK)) return null
  const items = source === 'qq'
    ? ((await musicApi.searchQQSongs(artist, abortSignal ? { limit: 15, page: 1, signal: abortSignal } : { limit: 15, page: 1 }))?.songs || []).map(buildQQSong)
    : (abortSignal ? await musicApi.searchSongs(artist, 15, abortSignal) : await musicApi.searchSongs(artist, 15))
  return {
    source,
    items: (items || []).filter(s => s?.id != null && String(s.id) !== seedId),
  }
}
