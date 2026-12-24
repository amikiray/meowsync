import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, defineComponent } from 'vue'
import { mount } from '@vue/test-utils'
import { LS_KEYS, writeJSON, readJSON } from '../../src/lib/storage.js'
import { createReqGate } from '../../src/lib/req-gate.js'

const pushMock = vi.fn()
const pullMock = vi.fn()
vi.mock('../../src/api/sync.js', () => ({
  syncApi: {
    push: (...args) => pushMock(...args),
    pull: (...args) => pullMock(...args),
  },
  openSyncEvents: () => null,
}))

const getPlaylistDetailMock = vi.fn()
vi.mock('../../src/api/music.js', () => ({
  musicApi: {
    getPlaylistDetail: (...args) => getPlaylistDetailMock(...args),
    search: vi.fn(),
    searchSongs: vi.fn(),
  },
  qqLoggedIn: ref(false),
}))

import {
  initSync,
  pullFromServer,
  attachWriteHook,
  runBootstrapWrite,
  resetSyncState,
} from '../../src/lib/sync.js'
import { useSearchNav } from '../../src/composables/useSearchNav.js'
import { useRemoteControl } from '../../src/composables/useRemoteControl.js'

describe('PR3: frontend sync durability, bootstrap safety, tombstone atomicity & UI races', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    resetSyncState()
    pushMock.mockReset().mockResolvedValue({ code: 200, applied: [], conflicts: [], rejected: [] })
    pullMock.mockReset().mockResolvedValue({ code: 200, items: [] })
    getPlaylistDetailMock.mockReset()
  })

  afterEach(() => {
    resetSyncState()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('C2: QuotaExceededError in mergeRemoteLibrary does not advance pushedPlStamps or tombstone remote playlists', async () => {
    const localPl = { id: 'local_pl_keep', name: 'Keep', tracks: [], updatedAt: 1000 }
    writeJSON(LS_KEYS.PLAYLISTS, [localPl])
    initSync()

    // 模拟拉取远端新歌单时 localStorage 写 PLAYLISTS 遭遇 QuotaExceededError
    const origSetItem = localStorage.setItem.bind(localStorage)
    const setItemSpy = vi.spyOn(localStorage, 'setItem').mockImplementation((k, v) => {
      if (k === LS_KEYS.PLAYLISTS && String(v).includes('local_pl_remote_a')) {
        const err = new Error('QuotaExceededError')
        err.name = 'QuotaExceededError'
        throw err
      }
      return origSetItem(k, v)
    })

    pullMock.mockResolvedValueOnce({
      code: 200,
      items: [
        {
          key: 'playlist:local_pl_remote_a',
          value: { id: 'local_pl_remote_a', name: 'Remote A', tracks: [] },
          updatedAt: 5000,
          deleted: false,
          seq: 10,
        },
      ],
    })
    await pullFromServer()
    setItemSpy.mockRestore()

    // 之后本地发生一次正常写并触发推送：绝对不能为未落盘的 local_pl_remote_a 发 deleted:true 墓碑
    writeJSON(LS_KEYS.PLAYLISTS, [{ ...localPl, name: 'Keep Renamed', updatedAt: 6000 }])
    await vi.advanceTimersByTimeAsync(2000)

    const allChanges = pushMock.mock.calls.flatMap(call => call[0] || [])
    const badTombstone = allChanges.find(
      c => c.key === 'playlist:local_pl_remote_a' && c.deleted === true
    )
    expect(badTombstone).toBeUndefined()
  })

  it('H1: fresh-device bootstrap write (runBootstrapWrite) does not overwrite server PLAYER_STATE', async () => {
    attachWriteHook()
    // 模拟 App.vue 新设备空 localStorage 下的默认空白态落盘
    runBootstrapWrite(() => {
      writeJSON(LS_KEYS.PLAYER_STATE, { currentSongId: null, currentTime: 0, volume: 80 })
    })
    initSync()

    const serverState = { currentSongId: 12345, currentTime: 98.5, volume: 65 }
    pullMock.mockResolvedValueOnce({
      code: 200,
      items: [
        {
          key: `doc:${LS_KEYS.PLAYER_STATE}`,
          value: JSON.stringify(serverState),
          updatedAt: Date.now() - 60_000, // 早于本机 Date.now()，但远大于 SEED_TS=1
          deleted: false,
          seq: 5,
        },
      ],
    })
    await pullFromServer()
    expect(readJSON(LS_KEYS.PLAYER_STATE)).toEqual(serverState)
  })

  it('H2: playlist deletion stamps plTomb synchronously so concurrent pull during 1.5s debounce cannot resurrect it', async () => {
    const plA = { id: 'local_pl_delme', name: 'Delete Me', tracks: [], updatedAt: 1000 }
    writeJSON(LS_KEYS.PLAYLISTS, [plA])
    initSync()
    // 先把 plA 推上服务端，使其进入 pushedPlStamps
    await vi.advanceTimersByTimeAsync(2000)
    expect(pushMock).toHaveBeenCalled()

    // 用户本地删除 plA（此时处于 1.5s 防抖窗内，尚未 flushPush）
    writeJSON(LS_KEYS.PLAYLISTS, [])

    // 防抖窗内并发 pull 收到旧版 plA（updatedAt < 删除时刻）
    pullMock.mockResolvedValueOnce({
      code: 200,
      items: [
        {
          key: 'playlist:local_pl_delme',
          value: plA,
          updatedAt: 2000,
          deleted: false,
          seq: 11,
        },
      ],
    })
    await pullFromServer()

    // plA 绝不能被复活
    expect(readJSON(LS_KEYS.PLAYLISTS, [])).toEqual([])

    // 防抖到期后必须向服务端发出 deleted:true 墓碑
    pushMock.mockClear()
    await vi.advanceTimersByTimeAsync(2000)
    const pushed = pushMock.mock.calls.flatMap(call => call[0] || [])
    expect(pushed.some(c => c.key === 'playlist:local_pl_delme' && c.deleted === true)).toBe(true)
  })

  it('M9b: invalidating gates.preview immediately clears loadingSongs without wedging', async () => {
    const gates = {
      select: createReqGate(),
      preview: createReqGate(),
      search: createReqGate(),
      mediaImport: createReqGate(),
      picker: createReqGate(),
    }
    const loadingSongs = ref(false)
    let resolveDetail
    getPlaylistDetailMock.mockImplementation(() => new Promise(r => { resolveDetail = r }))

    let nav
    const Host = defineComponent({
      setup() {
        nav = useSearchNav({
          gates,
          searchQuery: ref(''),
          currentSong: ref(null),
          watchTab: ref('queue'),
          isFullscreenPlayerOpen: ref(false),
          userPlaylists: ref([]),
          selectedPlaylist: ref({ id: 'pl_a', name: 'A' }),
          loadingSongs,
          selectPlaylist: vi.fn().mockResolvedValue(true),
          savePlaylistsToStorage: vi.fn(),
          playSong: vi.fn(),
        })
        return () => null
      },
    })
    const wrapper = mount(Host)

    const p = nav.previewPlaylistById('999888', '999888')
    expect(loadingSongs.value).toBe(true)

    // 模拟 playSong 或新搜索在预览在途时作废 gates.preview
    gates.preview.invalidate()
    expect(loadingSongs.value).toBe(false)

    resolveDetail({ id: 999888, name: 'Late', tracks: [] })
    await p
    expect(loadingSongs.value).toBe(false)

    // 回归：重新预览已选中的非库歌单（selectPlaylist 早退）也不得把 loadingSongs 卡死在 true
    const alreadySelected = ref({ id: 777666, name: 'Same' })
    const nav2 = useSearchNav({
      gates,
      searchQuery: ref(''),
      currentSong: ref(null),
      watchTab: ref('queue'),
      isFullscreenPlayerOpen: ref(false),
      userPlaylists: ref([]),
      selectedPlaylist: alreadySelected,
      loadingSongs,
      selectPlaylist: vi.fn().mockResolvedValue(true),
      savePlaylistsToStorage: vi.fn(),
      playSong: vi.fn(),
    })
    getPlaylistDetailMock.mockResolvedValueOnce({ id: 777666, name: 'Same', tracks: [] })
    await nav2.previewPlaylistById('777666', '777666')
    expect(loadingSongs.value).toBe(false)

    wrapper.unmount()
  })

  it('H5: disconnectRemoteHost blocks subsequent window online event from reconnecting behind AuthGate', () => {
    window.history.replaceState(null, '', '/?mode=host')
    const wsInstances = []
    class FakeWS {
      constructor(url) {
        this.url = url
        this.readyState = 1
        wsInstances.push(this)
      }
      close() { this.readyState = 3 }
      send() {}
    }
    FakeWS.OPEN = 1
    vi.stubGlobal('WebSocket', FakeWS)

    let rc
    const Host = defineComponent({
      setup() {
        rc = useRemoteControl({
          currentSong: ref(null),
          isPlaying: ref(false),
          currentTime: ref(0),
          duration: ref(0),
          volume: ref(80),
          playingSongs: ref([]),
          songSwitching: ref(false),
          filteredSongs: ref([]),
          playbackList: () => [],
          togglePlay: vi.fn(),
          previousSong: vi.fn(),
          nextSong: vi.fn(),
          updateVolume: vi.fn(),
          playSong: vi.fn(),
          getHowl: () => null,
        })
        return () => null
      },
    })
    const wrapper = mount(Host)

    rc.connectRemoteHost('host')
    expect(wsInstances.length).toBe(1)

    rc.disconnectRemoteHost()
    window.dispatchEvent(new Event('online'))
    // 弹门断开后 online 事件不得私自重连
    expect(wsInstances.length).toBe(1)

    wrapper.unmount()
    window.history.replaceState(null, '', '/')
  })
})
