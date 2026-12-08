// 从歌单移除歌曲时同步清理服务端已下载音视频文件的回归测试
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick } from 'vue'

vi.mock('../../src/api/auth.js', () => ({
  authApi: {
    status: vi.fn(async () => ({ data: {} })),
    logout: vi.fn(async () => ({})),
    me: vi.fn(async () => ({ data: null })),
  },
}))
vi.mock('../../src/api/music.js', () => ({
  musicApi: {
    resolveYouTube: vi.fn(),
    resolveBilibili: vi.fn(),
    resolveQQ: vi.fn(),
    getSongDetail: vi.fn(),
    getSongsDetail: vi.fn(async () => []),
    getPlaylistDetail: vi.fn(async () => null),
    getQqStatus: vi.fn(async () => null),
    retryMatch: vi.fn(async () => null),
    searchSongs: vi.fn(async () => []),
    searchSongsPage: vi.fn(async () => ({ songs: [], total: 0 })),
    searchPlaylists: vi.fn(async () => ({ playlists: [] })),
    searchQQSongs: vi.fn(async () => ({ songs: [], total: 0 })),
    searchQQPlaylists: vi.fn(async () => ({ playlists: [], total: 0 })),
    searchYouTubeSongs: vi.fn(async () => ({ songs: [] })),
  },
  qqLoggedIn: vi.fn(async () => null),
}))
const { downloadsApi } = vi.hoisted(() => ({
  downloadsApi: {
    removeLocalMirror: vi.fn(async () => ({})),
    mirrorLocalPlaylist: vi.fn(async () => ({})),
    quickDownloadPlaylist: vi.fn(async () => ({})),
    deletePlaylistDownloads: vi.fn(async () => ({})),
    deletePlaylistCascade: vi.fn(async () => ({ data: { deleted: true } })),
    deleteSongDownload: vi.fn(async () => ({ data: { success: true, deletedFiles: 2 } })),
    listTasks: vi.fn(async () => ({ data: [] })),
    getSongDownloadStatus: vi.fn(async () => null),
  },
}))
vi.mock('../../src/api/downloads.js', () => ({ downloadsApi }))
vi.mock('../../src/api/http.js', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  API_BASE_URL: 'http://api.test',
  apiErrorMessage: (e, fb) => e?.response?.data?.message || e?.message || fb || '接口异常',
}))
vi.mock('../../src/api/sync.js', () => ({
  syncApi: { pull: vi.fn(), push: vi.fn() },
  openSyncEvents: vi.fn(() => null),
}))
vi.mock('../../src/api/ai.js', () => ({
  aiApi: {
    status: vi.fn(async () => ({ enabled: false })),
    translateLyric: vi.fn(async () => null),
    verifyLyric: vi.fn(async () => ({ ok: true })),
  },
}))
const { deleteUploadedSong } = vi.hoisted(() => ({
  deleteUploadedSong: vi.fn(async () => ({})),
}))
vi.mock('../../src/api/uploads.js', () => ({
  uploadFile: vi.fn(),
  deleteUploadedSong,
}))
vi.mock('howler', () => ({
  Howl: class {},
  Howler: { html5PoolSize: 0, volume: vi.fn(), mute: vi.fn() },
}))
const { toast, pixelConfirm } = vi.hoisted(() => ({
  toast: vi.fn(),
  pixelConfirm: vi.fn(async () => true),
}))
vi.mock('../../src/lib/feedback.js', () => ({
  toast, toastDismiss: vi.fn(), toastHold: vi.fn(), toastRelease: vi.fn(),
  pixelConfirm, isConfirmOpen: vi.fn(() => false),
  resolveConfirm: vi.fn(),
  useFeedbackState: vi.fn(() => ({ toasts: [], confirm: null })),
}))

import { shallowMount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import App from '../../src/App.vue'
import { authState } from '../../src/lib/auth-state.js'
import { resetSyncState } from '../../src/lib/sync.js'

if (typeof window !== 'undefined' && !window.matchMedia) {
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
}

const resetAuthState = () => {
  authState.booted = false
  authState.enabled = false
  authState.setupRequired = false
  authState.authenticated = false
  authState.username = null
  authState.expired = false
  authState.setupDismissed = false
}

let wrapper = null
const mountApp = async () => {
  wrapper = shallowMount(App)
  await nextTick()
  return wrapper
}

beforeEach(() => {
  localStorage.clear()
  resetSyncState()
  resetAuthState()
  vi.clearAllMocks()
  downloadsApi.deleteSongDownload.mockResolvedValue({ data: { success: true, deletedFiles: 2 } })
  downloadsApi.deletePlaylistCascade.mockResolvedValue({ data: { deleted: true } })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

describe('handleRemoveSongFromPlaylist：移除歌曲时同步删除已下载音视频', () => {
  it('移除本地歌单中已下载的音视频曲目时调用 deleteSongDownload 并提示清理', async () => {
    const w = await mountApp()
    const song = { id: 'bv_BV1xx411c7mD', name: '测试视频曲', ar: [{ name: 'UP' }], al: { name: '' }, dt: 120000 }
    const pl = { id: 'local_pl_test1', name: '我的收藏', tracks: [song], trackCount: 1 }
    w.vm.userPlaylists.splice(0, w.vm.userPlaylists.length, pl)
    w.vm.selectedPlaylist = pl
    w.vm.songs = [song]

    const beforeKey = w.vm.playlistDownloadsRefreshKey
    await w.vm.handleRemoveSongFromPlaylist(song)

    expect(w.vm.songs).toHaveLength(0)
    expect(downloadsApi.deleteSongDownload).toHaveBeenCalledTimes(1)
    expect(downloadsApi.deleteSongDownload).toHaveBeenCalledWith('local_pl_test1', 'bv_BV1xx411c7mD')
    expect(w.vm.playlistDownloadsRefreshKey).toBe(beforeKey + 1)
    expect(toast).toHaveBeenCalledWith('已同步清理「测试视频曲」的已下载音视频文件', 'info')
  })

  it('曲目从未下载（服务端返回 404）时静默跳过，不报错误 toast', async () => {
    const w = await mountApp()
    downloadsApi.deleteSongDownload.mockRejectedValueOnce({ response: { status: 404, data: { message: '任务不存在' } } })
    const song = { id: 123456, name: '未下载曲', ar: [{ name: '歌手' }], al: { name: '' }, dt: 180000 }
    const pl = { id: 99999, name: '远端单', trackCount: 1 }
    w.vm.userPlaylists.splice(0, w.vm.userPlaylists.length, pl)
    w.vm.selectedPlaylist = pl
    w.vm.songs = [song]

    await w.vm.handleRemoveSongFromPlaylist(song)

    expect(downloadsApi.deleteSongDownload).toHaveBeenCalledWith(99999, 123456)
    expect(toast).not.toHaveBeenCalledWith(expect.stringContaining('清理已下载文件失败'), 'error')
  })

  it('曲目正在下载中（409）等非 404 失败时给出明确错误提示', async () => {
    const w = await mountApp()
    downloadsApi.deleteSongDownload.mockRejectedValueOnce({
      response: { status: 409, data: { message: '任务正在下载中，请稍候再删' } },
    })
    const song = { id: 'yt_abcdefghijk', name: '下载中视频', ar: [{ name: '频道' }], al: { name: '' }, dt: 180000 }
    const pl = { id: 'local_pl_test2', name: '本地单', tracks: [song], trackCount: 1 }
    w.vm.userPlaylists.splice(0, w.vm.userPlaylists.length, pl)
    w.vm.selectedPlaylist = pl
    w.vm.songs = [song]

    await w.vm.handleRemoveSongFromPlaylist(song)

    expect(toast).toHaveBeenCalledWith(
      '已从歌单移除，但清理已下载文件失败：任务正在下载中，请稍候再删',
      'error'
    )
  })

  it('未入库预览单移除被拒时不触发服务端文件删除', async () => {
    const w = await mountApp()
    const song = { id: 123456, name: '预览曲', ar: [{ name: '歌手' }], al: { name: '' }, dt: 180000 }
    const previewPl = { id: 88888, name: '未收藏单', trackCount: 1 }
    w.vm.userPlaylists.splice(0, w.vm.userPlaylists.length)
    w.vm.selectedPlaylist = previewPl
    w.vm.songs = [song]

    await w.vm.handleRemoveSongFromPlaylist(song)

    expect(downloadsApi.deleteSongDownload).not.toHaveBeenCalled()
  })

  it('file_ 上传曲仍走 deleteUploadedSong 路径，不误调 deleteSongDownload', async () => {
    const w = await mountApp()
    const song = { id: 'file_abc12345', name: '上传曲', ar: [{ name: '作者' }], al: { name: '' }, dt: 100000 }
    const pl = { id: 'local_pl_test3', name: '本地单', tracks: [song], trackCount: 1 }
    w.vm.userPlaylists.splice(0, w.vm.userPlaylists.length, pl)
    w.vm.selectedPlaylist = pl
    w.vm.songs = [song]

    await w.vm.handleRemoveSongFromPlaylist(song)

    expect(downloadsApi.deleteSongDownload).not.toHaveBeenCalled()
    expect(deleteUploadedSong).toHaveBeenCalledWith('file_abc12345')
  })

  it('播放过的 file_ 上传曲（位于 playHistory）从唯一歌单移除时仍提示删服务器文件并清历史', async () => {
    const w = await mountApp()
    const song = { id: 'file_hist9999', name: '曾播过的上传曲', ar: [{ name: '作者' }], al: { name: '' }, dt: 100000 }
    const pl = { id: 'local_pl_test4', name: '本地单', tracks: [song], trackCount: 1 }
    w.vm.userPlaylists.splice(0, w.vm.userPlaylists.length, pl)
    w.vm.selectedPlaylist = pl
    w.vm.songs = [song]
    w.vm.playHistory = [song]

    await w.vm.handleRemoveSongFromPlaylist(song)

    expect(pixelConfirm).toHaveBeenCalledTimes(1)
    expect(deleteUploadedSong).toHaveBeenCalledWith('file_hist9999')
    expect(w.vm.playHistory).toHaveLength(0)
  })

  it('移除远端歌单时调用 deletePlaylistCascade 级联清理队列与文件，失败时提示错误', async () => {
    const w = await mountApp()
    const remotePl = { id: 77777, name: '远端网易云单', trackCount: 5 }
    w.vm.userPlaylists.splice(0, w.vm.userPlaylists.length, remotePl)

    await w.vm.handleRemovePlaylist(77777)

    expect(downloadsApi.deletePlaylistCascade).toHaveBeenCalledWith(77777)

    // 级联清理失败时给用户明确反馈
    downloadsApi.deletePlaylistCascade.mockRejectedValueOnce({
      response: { status: 409, data: { message: '该歌单正在删除中' } },
    })
    const remotePl2 = { id: 77778, name: '远端单2', trackCount: 2 }
    w.vm.userPlaylists.splice(0, w.vm.userPlaylists.length, remotePl2)
    await w.vm.handleRemovePlaylist(77778)
    await nextTick()
    await Promise.resolve()
    expect(toast).toHaveBeenCalledWith(
      '歌单已移除，但清理已下载文件失败：该歌单正在删除中',
      'error'
    )
  })

  it('歌单/搜索/首页点歌与播全单统一原地播放；跨歌单点同 id 曲切队列归属，同歌单再点才切暂停/续播', async () => {
    const appSrc = readFileSync(resolve(process.cwd(), 'src/App.vue'), 'utf8')
    const homeTag = appSrc.match(/<HomeFeed[\s\S]*?\/>/)?.[0] || ''
    const songListTag = appSrc.match(/<SongList[\s\S]*?\/>/)?.[0] || ''
    const gridTag = appSrc.match(/<PlaylistGrid[\s\S]*?\/>/)?.[0] || ''

    expect(homeTag).toContain('@play-song="playRecentSong"')
    expect(songListTag).toContain('@play-song="playPlaylistSong"')
    expect(songListTag).toContain('@play-all="playPlaylist(false)"')
    expect(songListTag).toContain('@play-shuffle="playPlaylist(true)"')
    expect(gridTag).toContain('@play-song="playSearchSong"')

    const w = await mountApp()
    const song = { id: 42, name: '当前曲', ar: [{ name: '艺人' }], al: { name: '' }, dt: 100000 }
    const plA = { id: 'local_pl_a', name: 'A', tracks: [song], trackCount: 1 }
    const plB = { id: 'local_pl_b', name: 'B', tracks: [song], trackCount: 1 }
    w.vm.userPlaylists.splice(0, w.vm.userPlaylists.length, plA, plB)
    w.vm.currentSong = song
    w.vm.playingPlaylistId = 'local_pl_a'
    w.vm.selectedPlaylist = plB
    w.vm.songs = [song]
    w.vm.centerView = 'songs'

    // 跨歌单点同 id 曲：走 playSong 切换 playingPlaylistId 到 B，不误暂停 A
    w.vm.playPlaylistSong(song)
    expect(w.vm.playingPlaylistId).toBe('local_pl_b')
    expect(w.vm.centerView).toBe('songs')

    // 切到搜索结果点同 id 曲（当前在播歌单 B）：应切换为非歌单搜索队列（playingPlaylistId 归 null）
    w.vm.searchSongResults = [song]
    w.vm.centerView = 'search'
    w.vm.playSearchSong(song)
    expect(w.vm.playingPlaylistId).toBeNull()
    expect(w.vm.centerView).toBe('search')
  })
})
