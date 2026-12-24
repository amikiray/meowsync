// 分模块深度审查前端回归测试（覆盖 M2-7、M4、M5 同步、封面、滑块、菜单、弹窗与边界修复）
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { mount } from '@vue/test-utils'

vi.mock('../../src/api/sync.js', () => ({
  syncApi: {
    pull: vi.fn(async () => ({ code: 200, items: [], serverTime: Date.now() })),
    push: vi.fn(async () => ({ code: 200, applied: [], conflicts: [], rejected: [] })),
  },
  openSyncEvents: vi.fn(() => null),
}))
vi.mock('../../src/api/downloads.js', () => ({
  downloadsApi: {
    getSongDownloadStatus: vi.fn(),
    downloadSongToServer: vi.fn(),
    deleteSongDownload: vi.fn(),
    listTasks: vi.fn(async () => ({ data: [] })),
    mirrorLocalPlaylist: vi.fn(async () => ({})),
    removeLocalMirror: vi.fn(async () => ({})),
    quickDownloadPlaylist: vi.fn(async () => ({})),
    deletePlaylistDownloads: vi.fn(async () => ({})),
  },
}))
vi.mock('../../src/lib/feedback.js', () => ({
  toast: vi.fn(),
  pixelConfirm: vi.fn(async () => true),
  isConfirmOpen: vi.fn(() => false),
  resolveConfirm: vi.fn(),
  useFeedbackState: vi.fn(() => ({ toasts: [], confirm: null })),
}))

import { syncApi } from '../../src/api/sync.js'
import { downloadsApi } from '../../src/api/downloads.js'
import { toast } from '../../src/lib/feedback.js'
import { LS_KEYS, writeJSON, readJSON } from '../../src/lib/storage.js'
import { initSync, resetSyncState, pullFromServer } from '../../src/lib/sync.js'
import { extractFileCoverSongId } from '../../src/lib/playlist-edit.js'
import { coverSizeUrl, proxiedCoverUrl } from '../../src/lib/song.js'
import { songShareUrl } from '../../src/lib/share.js'
import { createLocalTextAliveVideo } from '../../src/lib/textalive-local/local-textalive-adapter.js'
import { useServerDownloads } from '../../src/composables/useServerDownloads.js'
import BottomPlayer from '../../src/components/BottomPlayer.vue'
import SongFormDialog from '../../src/components/SongFormDialog.vue'
import PlaylistPanel from '../../src/components/PlaylistPanel.vue'

beforeEach(() => {
  localStorage.clear()
  resetSyncState()
  vi.clearAllMocks()
})

afterEach(() => {
  vi.useRealTimers()
  resetSyncState()
})

describe('M4-1/M4-2 sync.js：跨刷新删单墓碑与 401 登出暂停', () => {
  it('刷新后删除已同步歌单仍产出 deleted:true 墓碑并记录 plTomb', async () => {
    vi.useFakeTimers()
    initSync()
    writeJSON(LS_KEYS.PLAYLISTS, [{ id: 'local_pl_1', name: 'A', tracks: [], updatedAt: 1000 }])
    await vi.advanceTimersByTimeAsync(1600)
    expect(syncApi.push).toHaveBeenCalledTimes(1)
    expect(readJSON(LS_KEYS.SYNC_META).plStamps?.local_pl_1).toBe(1000)

    // 模拟整页刷新：内存态清空，仅保留 localStorage
    resetSyncState()
    syncApi.push.mockClear()
    initSync()
    writeJSON(LS_KEYS.PLAYLISTS, [])
    await vi.advanceTimersByTimeAsync(1600)

    expect(syncApi.push).toHaveBeenCalledTimes(1)
    const changes = syncApi.push.mock.calls[0][0]
    expect(changes).toContainEqual(expect.objectContaining({
      key: 'playlist:local_pl_1',
      deleted: true,
    }))
    expect(readJSON(LS_KEYS.SYNC_META).plTomb?.local_pl_1).toBeGreaterThan(0)
  })

  it('401 x-ms-auth 暂停后，前台/隐藏/回网事件不再继续打 401 同步请求', async () => {
    vi.useFakeTimers()
    const authErr = Object.assign(new Error('401'), {
      response: { status: 401, headers: { 'x-ms-auth': 'required' } },
    })
    syncApi.pull.mockRejectedValueOnce(authErr)
    initSync()
    await pullFromServer()
    syncApi.pull.mockClear()
    syncApi.push.mockClear()

    writeJSON(LS_KEYS.THEME, 'dark')
    window.dispatchEvent(new Event('pagehide'))
    window.dispatchEvent(new Event('online'))
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(120000)

    expect(syncApi.pull).not.toHaveBeenCalled()
    expect(syncApi.push).not.toHaveBeenCalled()
  })

  it('flushPush 遇墓碑/更新冲突不覆写 adoptConflicts 写入的 plStamps；跨 Tab 清库同时清内存基线', async () => {
    vi.useFakeTimers()
    initSync()
    writeJSON(LS_KEYS.PLAYLISTS, [{ id: 'local_pl_c1', name: 'C1', tracks: [], updatedAt: 1000 }])
    await vi.advanceTimersByTimeAsync(1600)
    expect(readJSON(LS_KEYS.SYNC_META).plStamps?.local_pl_c1).toBe(1000)

    // 模拟本端删除但远端有更新的存活版本（remoteTs > 本端删除刻且在未来宽容窗内）→ 服务端回 conflicts 复活 local_pl_c1
    const remoteTs = Date.now() + 5000
    syncApi.push.mockResolvedValueOnce({
      code: 200,
      applied: ['lib:index'],
      rejected: [],
      conflicts: [{
        key: 'playlist:local_pl_c1',
        item: {
          value: { id: 'local_pl_c1', name: 'C1-remote', tracks: [], updatedAt: remoteTs },
          updatedAt: remoteTs,
          deleted: false,
          seq: 9,
        },
      }],
    })
    writeJSON(LS_KEYS.PLAYLISTS, [])
    await vi.advanceTimersByTimeAsync(1600)
    // adoptConflicts 恢复了 remoteTs 基线，flushPush 尾步不得将其删掉
    expect(readJSON(LS_KEYS.SYNC_META).plStamps?.local_pl_c1).toBe(remoteTs)

    // 跨 Tab 清空 SYNC_META 时，内存 pushedPlStamps 同步清空，后续写不会误为旧单发墓碑
    localStorage.removeItem(LS_KEYS.SYNC_META)
    window.dispatchEvent(new StorageEvent('storage', { key: LS_KEYS.SYNC_META, newValue: null }))
    syncApi.push.mockClear()
    writeJSON(LS_KEYS.PLAYLISTS, [])
    await vi.advanceTimersByTimeAsync(1600)
    const sentKeys = syncApi.push.mock.calls.flatMap(c => c[0].map(x => x.key))
    expect(sentKeys).not.toContain('playlist:local_pl_c1')
  })
})

describe('M4-5/M4-7 封面提取、缩放、分享兜底与 grapheme 切分', () => {
  it('extractFileCoverSongId 支持相对路径、多段部署前缀与绝对地址，并拒非法形态', () => {
    expect(extractFileCoverSongId('/downloads/songs/file_abc12345/file?playlistId=local_uploads&kind=cover')).toBe('file_abc12345')
    expect(extractFileCoverSongId('/app/music/downloads/songs/file_abc12345/file?playlistId=local_uploads&kind=cover')).toBe('file_abc12345')
    expect(extractFileCoverSongId('http://127.0.0.1:3101/downloads/songs/file_abc12345/file?playlistId=local_uploads&kind=cover')).toBe('file_abc12345')
    expect(extractFileCoverSongId('/downloads/songs/file_abc12345/file?playlistId=local_uploads&kind=audio')).toBeNull()
    expect(extractFileCoverSongId('https://p1.music.126.net/a.jpg')).toBeNull()
  })

  it('coverSizeUrl 保留 #hash、去首尾空白并支持 i3.ytimg.com', () => {
    const ne = coverSizeUrl('  https://p1.music.126.net/a.jpg#frag  ', 96)
    expect(decodeURIComponent(ne)).toContain('https://p1.music.126.net/a.jpg?param=96y96#frag')
    const bili = coverSizeUrl('https://i0.hdslb.com/a.webp#h', 96)
    expect(decodeURIComponent(bili)).toContain('https://i0.hdslb.com/a.webp@96w_96h_1c.jpg#h')
    const yt = coverSizeUrl('https://i3.ytimg.com/vi/abc/hqdefault.jpg', 96)
    expect(decodeURIComponent(yt)).toContain('mqdefault.jpg')
  })

  it('songShareUrl 支持 bv_/yt_/qq_ 裸 ID 兜底并校验整数 page', () => {
    expect(songShareUrl({ id: 'bv_BV1xx411c7mD_p3' })).toContain('?bili=BV1xx411c7mD&p=3&view=watch')
    expect(songShareUrl({ id: 'bv_BV1xx411c7mD', bilibili: { bvid: 'BV1xx411c7mD', page: '2&x=1' } })).not.toContain('&p=')
    expect(songShareUrl({ id: 'yt_dQw4w9WgXcQ' })).toContain('?yt=dQw4w9WgXcQ&view=watch')
    expect(songShareUrl({ id: 'qq_004abc123def' })).toContain('?qq=004abc123def&view=watch')
  })

  it('proxiedCoverUrl 为相对 /downloads/songs/file_* 工件在分端口环境下补挂 API base', () => {
    const out = proxiedCoverUrl('/downloads/songs/file_abc12345/file?playlistId=local_uploads&kind=cover')
    expect(out).toMatch(/\/downloads\/songs\/file_abc12345\/file\?playlistId=local_uploads&kind=cover$/)
  })

  it('local-textalive-adapter 短行 emoji 按 grapheme 切分不拆碎变体选择符', () => {
    const video = createLocalTextAliveVideo([{ time: 1, text: '❤️🎉' }], 60)
    const texts = []
    let cur = video.firstChar
    while (cur) { texts.push(cur.text); cur = cur.next }
    expect(texts).toEqual(['❤️', '🎉'])
  })
})

describe('M2-7 useServerDownloads：跨歌单 videoReady 不污染当前歌单且幻影完成立即退出', () => {
  it('不将跨歌单 videoReady=true 记为当前歌单视频已下载；幻影 completed 快速报错', async () => {
    vi.useFakeTimers()
    const props = {
      selectedPlaylist: { id: '123', name: 'PL-B' },
      songs: [{ id: 'bv_BV1xx411c7mD', name: 'B曲' }],
      playlistDownloadsRefreshKey: 0,
    }
    const dl = useServerDownloads({
      props,
      closeDownloadMenu: vi.fn(),
      isLocalPlaylist: ref(false),
      isShareShell: ref(false),
    })

    downloadsApi.downloadSongToServer.mockResolvedValueOnce({ data: { status: 'pending' } })
    downloadsApi.getSongDownloadStatus.mockResolvedValueOnce({
      data: { downloaded: true, videoReady: true, task: { status: 'completed', videoPath: null } },
    })
    const p1 = dl.downloadServerVideo(props.songs[0])
    await vi.advanceTimersByTimeAsync(1600)
    await p1
    expect(dl.serverVideoDownloadedStates.value['bv_BV1xx411c7mD']).toBeFalsy()
    expect(toast).toHaveBeenCalledWith('音频已下载，未获取到视频文件', 'info')

    // 幻影 completed（status='completed' 但 downloaded=false）立即失败而非空转 10min
    toast.mockClear()
    const song2 = { id: 'bv_BV1yy411c7mD', name: 'B曲2' }
    downloadsApi.downloadSongToServer.mockResolvedValueOnce({ data: { status: 'pending' } })
    downloadsApi.getSongDownloadStatus.mockResolvedValueOnce({
      data: { downloaded: false, task: { status: 'completed', videoPath: null } },
    })
    const p2 = dl.toggleServerDownload(song2, false)
    await vi.advanceTimersByTimeAsync(1600)
    await p2
    expect(dl.serverDownloadingStates.value['bv_BV1yy411c7mD']).toBe(false)
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('下载文件缺失或不完整'), 'error')
  })
})

describe('M5 组件交互与边界回归', () => {
  it('BottomPlayer 将越界 currentTime 钳制在 [0, 100]', () => {
    const w = mount(BottomPlayer, {
      props: {
        currentSong: { id: 1, name: 'S', ar: [{ name: 'A' }], al: {} },
        currentTime: 250,
        duration: 100,
        isPlaying: true,
      },
    })
    expect(w.vm.seekProgress).toBe(100)
    w.unmount()
  })

  it('SongFormDialog IME 合成态按 Escape 不关窗', async () => {
    const w = mount(SongFormDialog, {
      props: { open: true, busy: false },
      attachTo: document.body,
    })
    const dlg = document.querySelector('.sfd-dialog')
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    Object.defineProperty(ev, 'isComposing', { value: true })
    dlg.dispatchEvent(ev)
    expect(w.emitted('close')).toBeFalsy()
    w.unmount()
  })

  it('PlaylistPanel 内部滚动 .pg-menu 不误关菜单，外部滚动正常关闭', async () => {
    const w = mount(PlaylistPanel, {
      props: {
        userPlaylists: [{ id: 'local_pl_1', name: 'P1', tracks: [], trackCount: 0, isLocal: true }],
        selectedPlaylist: null,
        loading: false,
      },
      global: { stubs: { GlitchText: { template: '<span><slot /></span>' } } },
      attachTo: document.body,
    })
    await w.find('button[aria-label="更多操作"]').trigger('click')
    const menu = document.querySelector('.pg-menu')
    expect(menu).toBeTruthy()

    // 菜单内部滚动：不应关闭
    menu.dispatchEvent(new Event('scroll', { bubbles: false }))
    await w.vm.$nextTick()
    expect(document.querySelector('.pg-menu')).toBeTruthy()

    // 外部容器滚动：正常关闭
    document.body.dispatchEvent(new Event('scroll', { bubbles: false }))
    await w.vm.$nextTick()
    expect(document.querySelector('.pg-menu')).toBeNull()
    w.unmount()
  })
})
