// 编辑自建本地单：名称 / 封面 / 镜像。构造方式与「本地歌单命名」相同。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mount } from '@vue/test-utils'

vi.mock('../../src/api/music.js', () => ({
  musicApi: {
    resolveYouTube: vi.fn(),
    resolveBilibili: vi.fn(),
    resolveQQ: vi.fn(),
    getSongDetail: vi.fn(),
    getSongsDetail: vi.fn(async () => []),
    getPlaylistDetail: vi.fn(async () => null),
    getQQPlaylist: vi.fn(async () => ({ tracks: [] })),
    retryMatch: vi.fn(async () => null),
  },
  qqLoggedIn: vi.fn(async () => null),
}))
vi.mock('../../src/api/downloads.js', () => ({
  downloadsApi: {
    removeLocalMirror: vi.fn(async () => ({})),
    mirrorLocalPlaylist: vi.fn(async () => ({})),
    quickDownloadPlaylist: vi.fn(async () => ({})),
    deletePlaylistDownloads: vi.fn(async () => ({})),
    listTasks: vi.fn(async () => ({ data: [] })),
    getSongDownloadStatus: vi.fn(async () => null),
  },
}))
vi.mock('../../src/api/http.js', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  API_BASE_URL: 'http://api.test',
  apiErrorMessage: (e, fb) => e?.message || fb || '接口异常',
}))
vi.mock('../../src/api/sync.js', () => ({
  syncApi: { pull: vi.fn(), push: vi.fn() },
  openSyncEvents: vi.fn(() => null),
}))
vi.mock('../../src/lib/feedback.js', () => ({
  toast: vi.fn(() => 1),
  toastDismiss: vi.fn(),
  toastHold: vi.fn(),
  toastRelease: vi.fn(),
  pixelConfirm: vi.fn(async () => true),
  isConfirmOpen: vi.fn(() => false),
  resolveConfirm: vi.fn(),
  useFeedbackState: vi.fn(() => ({ toasts: [], confirm: null })),
}))

import { toast } from '../../src/lib/feedback.js'
import { musicApi } from '../../src/api/music.js'
import { downloadsApi } from '../../src/api/downloads.js'
import { usePlaylistLibrary } from '../../src/composables/usePlaylistLibrary.js'
import { useExternalImport } from '../../src/composables/useExternalImport.js'
import { upsertProviderShell } from '../../src/lib/external-songs.js'
import { playlistDisplayCover } from '../../src/lib/playlist-edit.js'
import HomeFeed from '../../src/components/HomeFeed.vue'
import SongList from '../../src/components/SongList.vue'

const makeGate = () => {
  let n = 0
  return { claim: () => ++n, current: () => n, isCurrent: (x) => x === n, invalidate: () => { n++ } }
}
const makeLib = () => usePlaylistLibrary({
  gates: { select: makeGate(), mediaImport: makeGate(), preview: makeGate() },
  playingPlaylistId: ref(null),
  loading: ref(false),
})

const storedList = () => JSON.parse(localStorage.getItem('userPlaylists') || 'null')

function put(lib, partial) {
  const id = partial.id
  const pl = {
    coverImgUrl: '',
    tracks: [],
    creator: { nickname: '我' },
    trackCount: partial.tracks?.length ?? 0,
    isLocal: /^(local_|saved_|single_)/.test(String(id)),
    ...partial,
  }
  lib.userPlaylists.value.push(pl)
  lib.savePlaylistsToStorage()
  return lib.userPlaylists.value.find(p => String(p.id) === String(id))
}

function submit(lib, id, input) {
  lib.editPlaylistOpen.value = true
  lib.editPlaylistId.value = id
  lib.editPlaylistName.value = input.name
  lib.editCoverMode.value = input.coverMode
  lib.editCoverUrl.value = input.coverUrl ?? ''
  return lib.submitEditPlaylist()
}

beforeEach(() => {
  localStorage.clear()
  toast.mockClear()
  downloadsApi.mirrorLocalPlaylist.mockReset()
  downloadsApi.mirrorLocalPlaylist.mockResolvedValue({})
})

describe('编辑歌单：保存', () => {
  const OLD_COVER = 'https://p1.music.126.net/old.jpg'

  it('可编辑单改名 keep：落盘、读回、成功 toast、镜像带新名', () => {
    const lib = makeLib()
    const pl = put(lib, {
      id: 'local_pl_9', name: '旧', coverImgUrl: OLD_COVER,
      tracks: [{ id: 1, name: 'a' }],
    })
    const res = submit(lib, pl.id, { name: '  新名  ', coverMode: 'keep' })
    expect(res.ok).toBe(true)
    expect(res.changed).toBe(true)
    expect(pl.name).toBe('新名')
    expect(pl.coverImgUrl).toBe(OLD_COVER)
    const row = storedList().find(p => p.id === pl.id)
    expect(row.name).toBe('新名')
    expect(row.coverImgUrl).toBe(OLD_COVER)
    const lib2 = makeLib()
    lib2.loadPlaylistsFromStorage()
    expect(lib2.userPlaylists.value.find(p => p.id === pl.id).name).toBe('新名')
    expect(toast).toHaveBeenCalledWith('已更新歌单《新名》', 'success')
    expect(downloadsApi.mirrorLocalPlaylist).toHaveBeenCalledTimes(1)
    const arg = downloadsApi.mirrorLocalPlaylist.mock.calls[0][0]
    expect(arg.name).toBe('新名')
    // 没有 coverCustom：镜像带保存后的展示值（第一首没封面就是空串），库里的旧封面不动
    expect(arg.coverImgUrl).toBe('')
    expect(pl.coverImgUrl).toBe(OLD_COVER)
    expect(lib.editPlaylistOpen.value).toBe(false)
  })

  it('重名拒绝，两张名字都不变，不镜像', () => {
    const lib = makeLib()
    put(lib, { id: 'local_pl_2', name: '夜' })
    const cur = put(lib, { id: 'local_pl_1', name: '日', tracks: [{ id: 1 }] })
    const before = localStorage.getItem('userPlaylists')
    const res = lib.updateLocalPlaylist(cur.id, { name: '夜', coverMode: 'keep', coverUrl: '' })
    expect(res).toEqual({ ok: false, reason: 'duplicate' })
    expect(toast).toHaveBeenCalledWith('已有同名歌单', 'error')
    expect(lib.userPlaylists.value.map(p => p.name).sort()).toEqual(['夜', '日'].sort())
    expect(localStorage.getItem('userPlaylists')).toBe(before)
    expect(downloadsApi.mirrorLocalPlaylist).not.toHaveBeenCalled()
  })

  it('空名拒绝，原名还在，不镜像', () => {
    const lib = makeLib()
    const pl = put(lib, { id: 'local_pl_1', name: '原名', tracks: [{ id: 1 }] })
    const before = localStorage.getItem('userPlaylists')
    lib.editPlaylistOpen.value = true
    const res = submit(lib, pl.id, { name: '   ', coverMode: 'keep' })
    expect(res).toEqual({ ok: false, reason: 'empty-name' })
    expect(toast).toHaveBeenCalledWith('请填写歌单名称', 'error')
    expect(pl.name).toBe('原名')
    expect(localStorage.getItem('userPlaylists')).toBe(before)
    expect(downloadsApi.mirrorLocalPlaylist).not.toHaveBeenCalled()
    expect(lib.editPlaylistOpen.value).toBe(true)
  })

  it('清空封面且本无 picUrl：落盘对象没有 picUrl 键', () => {
    const lib = makeLib()
    const pl = put(lib, {
      id: 'local_pl_1', name: '旧', coverImgUrl: OLD_COVER, tracks: [],
    })
    expect(Object.hasOwn(pl, 'picUrl')).toBe(false)
    const res = lib.updateLocalPlaylist(pl.id, { name: '旧', coverMode: 'clear', coverUrl: '' })
    expect(res.ok).toBe(true)
    expect(pl.coverImgUrl).toBe('')
    expect(Object.hasOwn(pl, 'picUrl')).toBe(false)
    const row = storedList().find(p => p.id === pl.id)
    expect(row.coverImgUrl).toBe('')
    expect(Object.hasOwn(row, 'picUrl')).toBe(false)
    expect(downloadsApi.mirrorLocalPlaylist).not.toHaveBeenCalled()
  })

  it('清空封面且已有 picUrl：两字段都变成空串', () => {
    const lib = makeLib()
    const pl = put(lib, {
      id: 'local_pl_1', name: '旧', coverImgUrl: OLD_COVER, picUrl: 'old', tracks: [],
    })
    const res = lib.updateLocalPlaylist(pl.id, { name: '旧', coverMode: 'clear', coverUrl: '' })
    expect(res.ok).toBe(true)
    expect(pl.coverImgUrl).toBe('')
    expect(pl.picUrl).toBe('')
    const row = storedList().find(p => p.id === pl.id)
    expect(row.coverImgUrl).toBe('')
    expect(row.picUrl).toBe('')
    expect(downloadsApi.mirrorLocalPlaylist).not.toHaveBeenCalled()
  })

  it('非白名单封面地址拒绝，封面不变，不镜像', () => {
    const lib = makeLib()
    const pl = put(lib, {
      id: 'local_pl_1', name: '旧', coverImgUrl: OLD_COVER, tracks: [{ id: 1 }],
    })
    const before = localStorage.getItem('userPlaylists')
    const res = lib.updateLocalPlaylist(pl.id, {
      name: '旧', coverMode: 'url', coverUrl: 'https://example.com/a.png',
    })
    expect(res).toEqual({ ok: false, reason: 'bad-cover' })
    expect(toast).toHaveBeenCalledWith('封面地址无效', 'error')
    expect(pl.coverImgUrl).toBe(OLD_COVER)
    expect(localStorage.getItem('userPlaylists')).toBe(before)
    expect(downloadsApi.mirrorLocalPlaylist).not.toHaveBeenCalled()
  })

  it('保存图片地址后 coverCustom 为真；再跟随第一首则删键，展示回到第一首', async () => {
    const lib = makeLib()
    const firstCover = 'https://p1.music.126.net/first.jpg'
    const custom = 'https://p1.music.126.net/custom.jpg'
    const pl = put(lib, {
      id: 'local_pl_1', name: '旧', coverImgUrl: '',
      tracks: [
        { id: 1, name: '甲', al: { picUrl: firstCover } },
        { id: 2, name: '乙', al: { picUrl: 'https://p1.music.126.net/later.jpg' } },
      ],
    })
    const saved = lib.updateLocalPlaylist(pl.id, { name: '旧', coverMode: 'url', coverUrl: custom })
    expect(saved.ok).toBe(true)
    expect(pl.coverCustom).toBe(true)
    expect(pl.coverImgUrl).toBe(custom)
    expect(storedList().find(p => p.id === pl.id).coverCustom).toBe(true)
    expect(downloadsApi.mirrorLocalPlaylist.mock.calls[0][0].coverImgUrl).toBe(custom)
    const followed = lib.updateLocalPlaylist(pl.id, { name: '旧', coverMode: 'clear', coverUrl: '' })
    expect(followed.ok).toBe(true)
    expect(Object.hasOwn(pl, 'coverCustom')).toBe(false)
    expect(pl.coverImgUrl).toBe('')
    expect(Object.hasOwn(pl, 'picUrl')).toBe(false)
    const row = storedList().find(p => p.id === pl.id)
    expect(Object.hasOwn(row, 'coverCustom')).toBe(false)
    expect(row.coverImgUrl).toBe('')
    expect(Object.hasOwn(row, 'picUrl')).toBe(false)
    expect(playlistDisplayCover(pl)).toBe(firstCover)
    await vi.waitFor(() => {
      expect(downloadsApi.mirrorLocalPlaylist.mock.calls[1][0].coverImgUrl).toBe(firstCover)
    })
    expect(pl.coverImgUrl).toBe('')
  })

  it('白名单图片地址写入 coverImgUrl 并落盘', () => {
    const lib = makeLib()
    const pl = put(lib, { id: 'local_pl_1', name: '旧', coverImgUrl: '', tracks: [{ id: 1 }] })
    const url = 'https://p1.music.126.net/a.jpg'
    const res = lib.updateLocalPlaylist(pl.id, { name: '旧', coverMode: 'url', coverUrl: url })
    expect(res.ok).toBe(true)
    expect(pl.coverImgUrl).toBe(url)
    expect(storedList().find(p => p.id === pl.id).coverImgUrl).toBe(url)
    expect(downloadsApi.mirrorLocalPlaylist).toHaveBeenCalledTimes(1)
    expect(downloadsApi.mirrorLocalPlaylist.mock.calls[0][0].coverImgUrl).toBe(url)
  })

  it('file_ 封面相对路径原样写入', () => {
    const lib = makeLib()
    const rel = '/downloads/songs/file_abc12345/file?playlistId=local_uploads&kind=cover'
    const pl = put(lib, {
      id: 'local_pl_1', name: '旧', coverImgUrl: '',
      tracks: [{ id: 'file_abc12345', name: '本地', file: { hasCover: true } }],
    })
    const res = lib.updateLocalPlaylist(pl.id, { name: '旧', coverMode: 'url', coverUrl: rel })
    expect(res.ok).toBe(true)
    expect(pl.coverImgUrl).toBe(rel)
    expect(storedList().find(p => p.id === pl.id).coverImgUrl).toBe(rel)
    expect(downloadsApi.mirrorLocalPlaylist).not.toHaveBeenCalled()
  })

  it('名称归一后与当前相同且 keep：不写盘、不镜像、无成功 toast', () => {
    const lib = makeLib()
    const pl = put(lib, {
      id: 'local_pl_1', name: '夜', coverImgUrl: OLD_COVER, tracks: [{ id: 1 }],
    })
    const before = localStorage.getItem('userPlaylists')
    const res = submit(lib, pl.id, { name: '  夜  ', coverMode: 'keep' })
    expect(res.changed).toBe(false)
    expect(localStorage.getItem('userPlaylists')).toBe(before)
    expect(downloadsApi.mirrorLocalPlaylist).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalledWith(expect.stringContaining('已更新歌单'), 'success')
    expect(lib.editPlaylistOpen.value).toBe(false)
  })

  it('不可编辑 id 拒绝，库不变，不镜像', () => {
    const lib = makeLib()
    const rows = [
      { id: 'saved_queue_1', name: 'q' },
      { id: 'single_song_9', name: 's' },
      { id: 'local_uploads', name: 'u' },
      { id: 'local_pl_bad', name: 'bad' },
    ]
    for (const row of rows) put(lib, row)
    const before = localStorage.getItem('userPlaylists')
    const names = lib.userPlaylists.value.map(p => p.name)
    for (const row of rows) {
      expect(lib.updateLocalPlaylist(row.id, { name: '改', coverMode: 'keep', coverUrl: '' }))
        .toEqual({ ok: false, reason: 'not-editable' })
    }
    expect(lib.userPlaylists.value.map(p => p.name)).toEqual(names)
    expect(localStorage.getItem('userPlaylists')).toBe(before)
    expect(downloadsApi.mirrorLocalPlaylist).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
  })

  it('selectedPlaylist 是浅拷贝时同步名称和封面，songs 数组不被替换', () => {
    const lib = makeLib()
    const pl = put(lib, {
      id: 'local_pl_1', name: '旧', coverImgUrl: OLD_COVER,
      tracks: [{ id: 1, name: 'a' }],
    })
    const copy = { ...pl }
    lib.selectedPlaylist.value = copy
    const sel = lib.selectedPlaylist.value
    lib.songs.value = [{ id: 9, name: '行' }]
    const songs = lib.songs.value
    const url = 'https://p1.music.126.net/a.jpg'
    const res = lib.updateLocalPlaylist(pl.id, { name: '新名', coverMode: 'url', coverUrl: url })
    expect(res.ok).toBe(true)
    expect(lib.selectedPlaylist.value).toBe(sel)
    expect(sel).not.toBe(pl)
    expect(sel.name).toBe('新名')
    expect(sel.coverImgUrl).toBe(url)
    expect(pl.name).toBe('新名')
    expect(pl.coverImgUrl).toBe(url)
    expect(lib.songs.value).toBe(songs)
    expect(downloadsApi.mirrorLocalPlaylist).toHaveBeenCalledTimes(1)
    const row = storedList().find(p => p.id === pl.id)
    expect(row.name).toBe('新名')
    expect(row.coverImgUrl).toBe(url)
  })

  it('自建单浅拷贝重排后 hero 封面跟新的第一首，不写库封面、不镜像', () => {
    const lib = makeLib()
    const firstCover = 'https://p1.music.126.net/first.jpg'
    const secondCover = 'https://p1.music.126.net/second.jpg'
    const pl = put(lib, {
      id: 'local_pl_1', name: '自建', coverImgUrl: '',
      tracks: [
        { id: 1, name: '甲', al: { picUrl: firstCover } },
        { id: 2, name: '乙', al: { picUrl: secondCover } },
      ],
    })
    expect(Object.hasOwn(pl, 'coverCustom')).toBe(false)
    lib.selectedPlaylist.value = { ...pl }
    const ordered = [pl.tracks[1], pl.tracks[0]]
    expect(lib.applySongsOrder(ordered)).toBe(true)
    expect(playlistDisplayCover(lib.selectedPlaylist.value)).toBe(secondCover)
    expect(pl.coverImgUrl).toBe('')
    expect(pl.tracks[0].al.picUrl).toBe(secondCover)
    expect(downloadsApi.mirrorLocalPlaylist).not.toHaveBeenCalled()
  })

  it('有数字曲且镜像 409：本机已落盘，另 toast 清理中', async () => {
    downloadsApi.mirrorLocalPlaylist.mockRejectedValueOnce(
      Object.assign(new Error('cleanup'), { response: { status: 409 } })
    )
    const lib = makeLib()
    const pl = put(lib, { id: 'local_pl_1', name: '旧', tracks: [{ id: 1 }] })
    const res = lib.updateLocalPlaylist(pl.id, { name: '新名', coverMode: 'keep', coverUrl: '' })
    expect(res.ok).toBe(true)
    expect(pl.name).toBe('新名')
    expect(storedList().find(p => p.id === pl.id).name).toBe('新名')
    await vi.waitFor(() => {
      expect(toast).toHaveBeenCalledWith('歌单清理中，下载页的名称和封面稍后再更新', 'info')
    })
    expect(pl.name).toBe('新名')
    expect(storedList().find(p => p.id === pl.id).name).toBe('新名')
  })

  it('有数字曲且镜像网络失败：本机不回滚', async () => {
    downloadsApi.mirrorLocalPlaylist.mockRejectedValueOnce(new Error('offline'))
    const lib = makeLib()
    const pl = put(lib, { id: 'local_pl_1', name: '旧', coverImgUrl: OLD_COVER, tracks: [{ id: 1 }] })
    const res = lib.updateLocalPlaylist(pl.id, { name: '新名', coverMode: 'keep', coverUrl: '' })
    expect(res.ok).toBe(true)
    await vi.waitFor(() => {
      expect(toast).toHaveBeenCalledWith('歌单已保存在本机，服务器上的名称和封面未同步', 'error')
    })
    expect(pl.name).toBe('新名')
    expect(pl.coverImgUrl).toBe(OLD_COVER)
    expect(storedList().find(p => p.id === pl.id).name).toBe('新名')
  })

  it('曲目只有 file_：名称可以改并落盘，不镜像', () => {
    const lib = makeLib()
    const pl = put(lib, {
      id: 'local_pl_1', name: '旧',
      tracks: [{ id: 'file_abc12345', name: '上载' }],
    })
    const res = lib.updateLocalPlaylist(pl.id, { name: '新名', coverMode: 'keep', coverUrl: '' })
    expect(res.ok).toBe(true)
    expect(pl.name).toBe('新名')
    expect(storedList().find(p => p.id === pl.id).name).toBe('新名')
    expect(downloadsApi.mirrorLocalPlaylist).not.toHaveBeenCalled()
  })

  it('加载不注入缺失的 picUrl；清空已空封面不落盘、不抬 updatedAt', () => {
    localStorage.setItem('userPlaylists', JSON.stringify([
      {
        id: 'local_pl_1', name: '旧', coverImgUrl: '', tracks: [], updatedAt: 111,
        creator: { nickname: '我' }, trackCount: 0, isLocal: true,
      },
      {
        id: 'local_pl_2', name: '有图', coverImgUrl: '', picUrl: '//p1.music.126.net/a.jpg',
        tracks: [], updatedAt: 222, creator: { nickname: '我' }, trackCount: 0, isLocal: true,
      },
    ]))
    const lib = makeLib()
    lib.loadPlaylistsFromStorage()
    const pl = lib.userPlaylists.value.find(p => p.id === 'local_pl_1')
    const healed = lib.userPlaylists.value.find(p => p.id === 'local_pl_2')
    expect(Object.hasOwn(pl, 'picUrl')).toBe(false)
    expect(healed.picUrl).toBe('https://p1.music.126.net/a.jpg')
    expect(healed.updatedAt).toBe(222)
    const before = localStorage.getItem('userPlaylists')
    const res = lib.updateLocalPlaylist(pl.id, { name: '旧', coverMode: 'clear', coverUrl: '' })
    expect(res.changed).toBe(false)
    expect(localStorage.getItem('userPlaylists')).toBe(before)
    expect(pl.updatedAt).toBe(111)
    expect(Object.hasOwn(pl, 'picUrl')).toBe(false)
    const row = storedList().find(p => p.id === pl.id)
    expect(Object.hasOwn(row, 'picUrl')).toBe(false)
    expect(row.updatedAt).toBe(111)
    expect(downloadsApi.mirrorLocalPlaylist).not.toHaveBeenCalled()
  })

  it('连续保存立刻带上当时的名字和封面，失败不回滚，关窗不等待', async () => {
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const seen = []
    downloadsApi.mirrorLocalPlaylist.mockImplementation((pl) => {
      seen.push({ id: String(pl.id), name: pl.name, coverImgUrl: pl.coverImgUrl || '' })
      if (seen.length === 1) return gate.then(() => Promise.reject(new Error('offline')))
      return Promise.resolve({})
    })
    const lib = makeLib()
    const pl = put(lib, {
      id: 'local_pl_1', name: '旧', coverImgUrl: OLD_COVER, tracks: [{ id: 1 }],
    })
    const other = put(lib, {
      id: 'local_pl_2', name: '乙', coverImgUrl: '', tracks: [{ id: 2 }],
    })
    const first = submit(lib, pl.id, { name: '第一次', coverMode: 'keep' })
    expect(first.ok).toBe(true)
    expect(lib.editPlaylistOpen.value).toBe(false)
    expect(seen).toEqual([{ id: 'local_pl_1', name: '第一次', coverImgUrl: '' }])
    const second = lib.updateLocalPlaylist(pl.id, {
      name: '第二次', coverMode: 'url', coverUrl: 'https://p1.music.126.net/new.jpg',
    })
    expect(second.ok).toBe(true)
    expect(second.changed).toBe(true)
    lib.updateLocalPlaylist(other.id, { name: '乙改', coverMode: 'keep', coverUrl: '' })
    expect(seen.map(s => `${s.id}:${s.name}`)).toEqual([
      'local_pl_1:第一次', 'local_pl_1:第二次', 'local_pl_2:乙改',
    ])
    expect(seen[1].coverImgUrl).toBe('https://p1.music.126.net/new.jpg')
    expect(pl.name).toBe('第二次')
    release()
    await vi.waitFor(() => {
      expect(toast).toHaveBeenCalledWith('歌单已保存在本机，服务器上的名称和封面未同步', 'error')
    })
    expect(pl.name).toBe('第二次')
    expect(pl.coverImgUrl).toBe('https://p1.music.126.net/new.jpg')
    const row = storedList().find(p => p.id === pl.id)
    expect(row.name).toBe('第二次')
    expect(row.coverImgUrl).toBe('https://p1.music.126.net/new.jpg')
  })

  it('远端合并去掉库对象上已不存在的 coverCustom，展示回到第一首', () => {
    const lib = makeLib()
    const firstCover = 'https://p1.music.126.net/first.jpg'
    const pl = put(lib, {
      id: 'local_pl_1', name: '自建', coverImgUrl: '',
      tracks: [
        { id: 1, name: '甲', al: { picUrl: firstCover } },
        { id: 2, name: '乙', al: { picUrl: 'https://p1.music.126.net/second.jpg' } },
      ],
    })
    expect(Object.hasOwn(pl, 'coverCustom')).toBe(false)
    expect(pl.coverImgUrl).toBe('')
    lib.selectedPlaylist.value = { ...pl, coverCustom: true }
    expect(lib.selectedPlaylist.value).not.toBe(pl)
    lib.applyRemoteLibrary()
    expect(Object.hasOwn(lib.selectedPlaylist.value, 'coverCustom')).toBe(false)
    expect(playlistDisplayCover(lib.selectedPlaylist.value)).toBe(firstCover)
  })

  it('保存跟随第一首后镜像封面是当时第一首，之后调序不改已抓到的参数', () => {
    const lib = makeLib()
    const firstCover = 'https://p1.music.126.net/first.jpg'
    const secondCover = 'https://p1.music.126.net/second.jpg'
    const pl = put(lib, {
      id: 'local_pl_1', name: '自建',
      coverImgUrl: 'https://p1.music.126.net/custom.jpg', coverCustom: true,
      tracks: [
        { id: 1, name: '甲', al: { picUrl: firstCover } },
        { id: 2, name: '乙', al: { picUrl: secondCover } },
      ],
    })
    const res = lib.updateLocalPlaylist(pl.id, { name: '自建', coverMode: 'clear', coverUrl: '' })
    expect(res.ok).toBe(true)
    expect(res.changed).toBe(true)
    expect(downloadsApi.mirrorLocalPlaylist).toHaveBeenCalledTimes(1)
    const arg = downloadsApi.mirrorLocalPlaylist.mock.calls[0][0]
    expect(arg.coverImgUrl).toBe(firstCover)
    expect(arg.name).toBe('自建')
    expect(arg.tracks.map(t => t.id)).toEqual([1, 2])
    expect(arg.tracks).not.toBe(pl.tracks)
    pl.tracks.reverse()
    pl.name = '后来改的'
    expect(arg.coverImgUrl).toBe(firstCover)
    expect(arg.name).toBe('自建')
    expect(arg.tracks.map(t => t.id)).toEqual([1, 2])
    expect(pl.coverImgUrl).toBe('')
    expect(storedList().find(p => p.id === pl.id).coverImgUrl).toBe('')
  })

  it('名字按码点截到 40，且以 emoji 结尾', () => {
    const lib = makeLib()
    const pl = put(lib, { id: 'local_pl_1', name: '旧', tracks: [] })
    const raw = 'x'.repeat(39) + '😀' + 'zzz'
    const res = lib.updateLocalPlaylist(pl.id, { name: raw, coverMode: 'keep', coverUrl: '' })
    expect(res.ok).toBe(true)
    const name = storedList().find(p => p.id === pl.id).name
    expect([...name].length).toBe(40)
    expect([...name].at(-1)).toBe('😀')
    expect(downloadsApi.mirrorLocalPlaylist).not.toHaveBeenCalled()
  })
})

describe('首页货架：活副本空封面', () => {
  it('清空后的空封面胜过历史快照，查不到活副本仍不上架', () => {
    const orig = window.matchMedia
    window.matchMedia = () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    })
    const oldCover = 'https://p1.music.126.net/old.jpg'
    const livePic = 'https://p1.music.126.net/live.jpg'
    const ownCover = 'https://p1.music.126.net/cover.jpg'
    const w = mount(HomeFeed, {
      props: {
        recents: [],
        recentPlaylists: [
          { id: 'a', name: '旧清空', coverImgUrl: oldCover, trackCount: 1 },
          { id: 'b', name: '旧别名', coverImgUrl: oldCover, trackCount: 1 },
          { id: 'c', name: '旧优先', coverImgUrl: oldCover, trackCount: 1 },
          { id: 'gone', name: '已删歌单', coverImgUrl: oldCover, trackCount: 1 },
        ],
        userPlaylists: [
          { id: 'a', name: '清空', coverImgUrl: '', trackCount: 1 },
          { id: 'b', name: '别名', picUrl: livePic, trackCount: 1 },
          { id: 'c', name: '封面优先', coverImgUrl: ownCover, picUrl: livePic, trackCount: 1 },
        ],
      },
    })
    try {
      expect(w.vm.displayPlaylists.map(p => p.id)).toEqual(['a', 'b', 'c'])
      expect(w.vm.displayPlaylists.map(p => p.coverImgUrl)).toEqual(['', livePic, ownCover])
      expect(w.html()).not.toContain('old.jpg')
      expect(w.html()).toContain('live.jpg')
      expect(w.html()).toContain('cover.jpg')
      expect(w.text()).not.toContain('已删歌单')
      const cleared = w.findAll('.grid-card').find(card => card.text().includes('清空'))
      expect(cleared.find('img').exists()).toBe(false)
      expect(cleared.find('.grid-card-cover-fallback').exists()).toBe(true)
    } finally {
      w.unmount()
      window.matchMedia = orig
    }
  })
})

describe('外部导入歌单与网易云远端单自定义', () => {
  const ORIG_COVER = 'https://qpic.y.qq.com/orig.jpg'
  const NEW_ORIG_COVER = 'https://qpic.y.qq.com/orig-v2.jpg'
  const CUSTOM_COVER = 'https://p1.music.126.net/custom.jpg'
  const CUSTOM_COVER_2 = 'https://p1.music.126.net/custom-2.jpg'

  it('外部导入壳改名+换封面：记 origin*、落盘、镜像同步；二次换图保留最初原封面', () => {
    const lib = makeLib()
    const pl = put(lib, {
      id: 'local_pl_qq_7097197259',
      name: 'QQ原名',
      coverImgUrl: ORIG_COVER,
      tracks: [{ id: 'qq_004abc123def', name: '歌', al: { picUrl: 'https://y.gtimg.cn/t.jpg' } }],
    })
    const r1 = lib.updateLocalPlaylist(pl.id, { name: '我的QQ单', coverMode: 'url', coverUrl: CUSTOM_COVER })
    expect(r1.ok).toBe(true)
    expect(r1.changed).toBe(true)
    expect(pl.name).toBe('我的QQ单')
    expect(pl.nameCustom).toBe(true)
    expect(pl.originName).toBe('QQ原名')
    expect(pl.coverImgUrl).toBe(CUSTOM_COVER)
    expect(pl.coverCustom).toBe(true)
    expect(pl.originCoverImgUrl).toBe(ORIG_COVER)
    expect(downloadsApi.mirrorLocalPlaylist).toHaveBeenCalledTimes(1)
    expect(downloadsApi.mirrorLocalPlaylist.mock.calls[0][0]).toMatchObject({
      id: pl.id, name: '我的QQ单', coverImgUrl: CUSTOM_COVER,
    })

    // 二次更换封面：originCoverImgUrl 仍锁定最初原封面
    const r2 = lib.updateLocalPlaylist(pl.id, { name: '我的QQ单', coverMode: 'url', coverUrl: CUSTOM_COVER_2 })
    expect(r2.ok).toBe(true)
    expect(pl.coverImgUrl).toBe(CUSTOM_COVER_2)
    expect(pl.originCoverImgUrl).toBe(ORIG_COVER)
  })

  it('重导外部壳不覆盖自定义名/封面，但刷新 origin*，之后点恢复还原到最新上游值', () => {
    const lib = makeLib()
    const pl = put(lib, {
      id: 'local_pl_bili_42',
      name: 'B站原名',
      coverImgUrl: ORIG_COVER,
      tracks: [{ id: 'bv_BV1xx411c7mD', name: '甲' }],
    })
    lib.updateLocalPlaylist(pl.id, { name: '自定义B站', coverMode: 'url', coverUrl: CUSTOM_COVER })

    // 模拟重复导入：上游改名且换了新封面
    upsertProviderShell(lib.userPlaylists.value, {
      shellId: pl.id,
      tracks: [{ id: 'bv_BV1xx411c7mD', name: '甲' }],
      name: 'B站新原名',
      coverImgUrl: NEW_ORIG_COVER,
      creator: 'UP主',
    })
    expect(pl.name).toBe('自定义B站')
    expect(pl.coverImgUrl).toBe(CUSTOM_COVER)
    expect(pl.originName).toBe('B站新原名')
    expect(pl.originCoverImgUrl).toBe(NEW_ORIG_COVER)

    // 恢复原封面与原名：还原为最新上游值且清除 custom/origin 键
    const r = lib.updateLocalPlaylist(pl.id, { name: 'B站新原名', coverMode: 'clear', coverUrl: '' })
    expect(r.ok).toBe(true)
    expect(r.changed).toBe(true)
    expect(pl.name).toBe('B站新原名')
    expect(pl.coverImgUrl).toBe(NEW_ORIG_COVER)
    expect(Object.hasOwn(pl, 'nameCustom')).toBe(false)
    expect(Object.hasOwn(pl, 'originName')).toBe(false)
    expect(Object.hasOwn(pl, 'coverCustom')).toBe(false)
    expect(Object.hasOwn(pl, 'originCoverImgUrl')).toBe(false)
  })

  it('只改封面不改名：不置 nameCustom，重导时歌单名仍随上游更新', () => {
    const lib = makeLib()
    const pl = put(lib, {
      id: 'local_pl_yt_PLabc1234567890',
      name: 'YT原名',
      coverImgUrl: ORIG_COVER,
      tracks: [{ id: 'yt_dQw4w9WgXcQ', name: 'a' }],
    })
    lib.updateLocalPlaylist(pl.id, { name: 'YT原名', coverMode: 'url', coverUrl: CUSTOM_COVER })
    expect(Object.hasOwn(pl, 'nameCustom')).toBe(false)
    upsertProviderShell(lib.userPlaylists.value, {
      shellId: pl.id,
      tracks: [{ id: 'yt_dQw4w9WgXcQ', name: 'a' }],
      name: 'YT改名后',
      coverImgUrl: NEW_ORIG_COVER,
      creator: 'YT',
    })
    expect(pl.name).toBe('YT改名后')
    expect(pl.coverImgUrl).toBe(CUSTOM_COVER)
    expect(pl.originCoverImgUrl).toBe(NEW_ORIG_COVER)
  })

  it('未自定义的外部单选择 clear（恢复原封面）为 no-op：不写盘、不抬 updatedAt', () => {
    localStorage.setItem('userPlaylists', JSON.stringify([{
      id: 'local_pl_mix_k3j',
      name: 'Mix原名',
      coverImgUrl: ORIG_COVER,
      tracks: [{ id: 1, name: 'a' }],
      updatedAt: 555,
      creator: { nickname: '分享导入' },
      trackCount: 1,
      isLocal: true,
    }]))
    const lib = makeLib()
    lib.loadPlaylistsFromStorage()
    const pl = lib.userPlaylists.value.find(p => p.id === 'local_pl_mix_k3j')
    const before = localStorage.getItem('userPlaylists')
    const res = lib.updateLocalPlaylist(pl.id, { name: 'Mix原名', coverMode: 'clear', coverUrl: '' })
    expect(res.ok).toBe(true)
    expect(res.changed).toBe(false)
    expect(pl.coverImgUrl).toBe(ORIG_COVER)
    expect(pl.updatedAt).toBe(555)
    expect(localStorage.getItem('userPlaylists')).toBe(before)
  })

  it('加载自愈协议相对 originCoverImgUrl 不抬 updatedAt，且不注入缺失键', () => {
    localStorage.setItem('userPlaylists', JSON.stringify([
      {
        id: 'local_pl_qq_1', name: '改过', coverImgUrl: CUSTOM_COVER, coverCustom: true,
        originCoverImgUrl: '//qpic.y.qq.com/rel.jpg', tracks: [], updatedAt: 333, isLocal: true,
      },
      {
        id: 'local_pl_qq_2', name: '未改', coverImgUrl: ORIG_COVER, tracks: [], updatedAt: 444, isLocal: true,
      },
    ]))
    const lib = makeLib()
    lib.loadPlaylistsFromStorage()
    const p1 = lib.userPlaylists.value.find(p => p.id === 'local_pl_qq_1')
    const p2 = lib.userPlaylists.value.find(p => p.id === 'local_pl_qq_2')
    expect(p1.originCoverImgUrl).toBe('https://qpic.y.qq.com/rel.jpg')
    expect(p1.updatedAt).toBe(333)
    expect(Object.hasOwn(p2, 'originCoverImgUrl')).toBe(false)
  })

  it('网易云数字单可编辑且不打本地镜像；selectPlaylist 拉取远端不覆盖自定义名/封面', async () => {
    const lib = makeLib()
    const pl = put(lib, {
      id: 777, name: '网易原名', coverImgUrl: ORIG_COVER, isLocal: false, trackCount: 1,
    })
    const res = lib.updateLocalPlaylist(777, { name: '我的网易单', coverMode: 'url', coverUrl: CUSTOM_COVER })
    expect(res.ok).toBe(true)
    expect(res.changed).toBe(true)
    expect(downloadsApi.mirrorLocalPlaylist).not.toHaveBeenCalled()
    expect(pl.name).toBe('我的网易单')
    expect(pl.nameCustom).toBe(true)
    expect(pl.originName).toBe('网易原名')
    expect(pl.coverImgUrl).toBe(CUSTOM_COVER)
    expect(pl.coverCustom).toBe(true)
    expect(pl.originCoverImgUrl).toBe(ORIG_COVER)

    musicApi.getPlaylistDetail.mockResolvedValueOnce({
      id: 777,
      name: '网易远端新名',
      coverImgUrl: NEW_ORIG_COVER,
      trackCount: 1,
      tracks: [{ id: 101, name: '远端曲', al: { picUrl: 'https://p1.music.126.net/t.jpg' } }],
      trackIds: [{ id: 101 }],
    })
    const ok = await lib.selectPlaylist(pl, { force: true })
    expect(ok).toBe(true)
    expect(lib.selectedPlaylist.value.name).toBe('我的网易单')
    expect(lib.selectedPlaylist.value.coverImgUrl).toBe(CUSTOM_COVER)
    expect(lib.selectedPlaylist.value.originName).toBe('网易远端新名')
    expect(lib.selectedPlaylist.value.originCoverImgUrl).toBe(NEW_ORIG_COVER)
    const live = lib.userPlaylists.value.find(p => p.id === 777)
    expect(live.name).toBe('我的网易单')
    expect(live.originName).toBe('网易远端新名')
    expect(live.originCoverImgUrl).toBe(NEW_ORIG_COVER)

    // 恢复原名与原封面
    const restored = lib.updateLocalPlaylist(777, { name: '网易远端新名', coverMode: 'clear', coverUrl: '' })
    expect(restored.ok).toBe(true)
    expect(live.name).toBe('网易远端新名')
    expect(live.coverImgUrl).toBe(NEW_ORIG_COVER)
    expect(Object.hasOwn(live, 'nameCustom')).toBe(false)
    expect(Object.hasOwn(live, 'coverCustom')).toBe(false)
  })

  it('未入库的网易云预览单 openEditPlaylist 拒绝打开', () => {
    const lib = makeLib()
    lib.openEditPlaylist(99999)
    expect(lib.editPlaylistOpen.value).toBe(false)
  })

  it('超过 40 字的外部单只改封面不截断原名，改名后点恢复原名还原完整原名', () => {
    const lib = makeLib()
    const longOrig = '超长外部歌单标题'.repeat(6) // 48 码点
    const pl = put(lib, {
      id: 'local_pl_yt_PLlong1234567890',
      name: longOrig,
      coverImgUrl: ORIG_COVER,
      tracks: [{ id: 'yt_dQw4w9WgXcQ', name: 'a' }],
    })
    lib.openEditPlaylist(pl.id)
    expect(lib.editPlaylistName.value).toBe(longOrig)
    // 只改封面不改名：不截断、不标 nameCustom
    lib.editCoverMode.value = 'url'
    lib.editCoverUrl.value = CUSTOM_COVER
    const coverOnly = lib.submitEditPlaylist()
    expect(coverOnly.ok).toBe(true)
    expect(pl.name).toBe(longOrig)
    expect(Object.hasOwn(pl, 'nameCustom')).toBe(false)
    expect(Object.hasOwn(pl, 'originName')).toBe(false)

    // 改名后再恢复完整 48 字原名：还原且清空 nameCustom/originName
    const renamed = lib.updateLocalPlaylist(pl.id, { name: '短名', coverMode: 'keep', coverUrl: '' })
    expect(renamed.ok).toBe(true)
    expect(pl.name).toBe('短名')
    expect(pl.nameCustom).toBe(true)
    expect(pl.originName).toBe(longOrig)

    const restored = lib.updateLocalPlaylist(pl.id, { name: longOrig, coverMode: 'keep', coverUrl: '' })
    expect(restored.ok).toBe(true)
    expect(restored.changed).toBe(true)
    expect(pl.name).toBe(longOrig)
    expect(Object.hasOwn(pl, 'nameCustom')).toBe(false)
    expect(Object.hasOwn(pl, 'originName')).toBe(false)
  })

  it('mix 分享重开不覆盖已自定义的歌单名，只刷新 originName', async () => {
    const gates = { select: makeGate(), mediaImport: makeGate(), preview: makeGate() }
    const lib = usePlaylistLibrary({ gates, playingPlaylistId: ref(null), loading: ref(false) })
    const ext = useExternalImport({
      gates,
      userPlaylists: lib.userPlaylists,
      selectedPlaylist: lib.selectedPlaylist,
      songs: lib.songs,
      loadingSongs: lib.loadingSongs,
      savePlaylistsToStorage: lib.savePlaylistsToStorage,
      searchQuery: ref(''),
      currentSong: ref(null),
      playSong: vi.fn(),
      enterWatch: vi.fn(),
      selectPlaylistAndShow: vi.fn(),
    })
    musicApi.getSongsDetail.mockResolvedValueOnce([
      { id: 101, name: '歌1', al: { picUrl: ORIG_COVER } },
    ])
    await ext.importMixPlaylist('初始分享名~101')
    const pl = lib.userPlaylists.value.find(p => String(p.id).startsWith('local_pl_mix_'))
    expect(pl?.name).toBe('初始分享名')

    lib.updateLocalPlaylist(pl.id, { name: '我的自定义Mix', coverMode: 'url', coverUrl: CUSTOM_COVER })
    await ext.importMixPlaylist('别人改过的新分享名~101')
    expect(pl.name).toBe('我的自定义Mix')
    expect(pl.nameCustom).toBe(true)
    expect(pl.originName).toBe('别人改过的新分享名')
    expect(pl.coverImgUrl).toBe(CUSTOM_COVER)
  })

  it('远端合并清除 nameCustom/originName/originCoverImgUrl 时同步清掉 selectedPlaylist 旧键', () => {
    const lib = makeLib()
    const pl = put(lib, {
      id: 'local_pl_qq_5', name: '原名', coverImgUrl: ORIG_COVER, tracks: [{ id: 1 }],
    })
    lib.selectedPlaylist.value = {
      ...pl, name: '旧自定', nameCustom: true, originName: '原名',
      coverCustom: true, originCoverImgUrl: ORIG_COVER,
    }
    lib.applyRemoteLibrary()
    expect(lib.selectedPlaylist.value.name).toBe('原名')
    expect(Object.hasOwn(lib.selectedPlaylist.value, 'nameCustom')).toBe(false)
    expect(Object.hasOwn(lib.selectedPlaylist.value, 'originName')).toBe(false)
    expect(Object.hasOwn(lib.selectedPlaylist.value, 'coverCustom')).toBe(false)
    expect(Object.hasOwn(lib.selectedPlaylist.value, 'originCoverImgUrl')).toBe(false)
  })
})

describe('SongList 页头编辑入口', () => {
  const mountSongList = (props) => mount(SongList, {
    props: { songs: [{ id: 1, name: 'a', ar: [{ name: 'x' }], al: { name: 'al' }, dt: 1000 }], ...props },
    global: { stubs: { GlitchText: true, PixelIcon: true } },
  })

  it('已入库的可编辑歌单（自建/外部导入/网易云）在页头显示「编辑」并 emit id 与按钮', async () => {
    for (const id of ['local_pl_1', 'local_pl_qq_7', 'local_pl_bili_9', 'local_pl_yt_PLx', 'local_pl_mix_a1', 777]) {
      const w = mountSongList({
        selectedPlaylist: { id, name: '测试单', coverImgUrl: '', trackCount: 1 },
        playlistInLibrary: true,
      })
      try {
        const editBtn = w.findAll('.playlist-hero-actions button').find(b => b.text().includes('编辑'))
        expect(editBtn).toBeTruthy()
        await editBtn.trigger('click')
        const emitted = w.emitted('edit-playlist')
        expect(emitted?.[0]?.[0]).toBe(id)
        expect(emitted?.[0]?.[1]).toBe(editBtn.element)
      } finally {
        w.unmount()
      }
    }
  })

  it('未入库预览单、队列快照、单曲分享壳不显示页头「编辑」按钮', () => {
    const cases = [
      { selectedPlaylist: { id: 777, name: '预览单' }, playlistInLibrary: false },
      { selectedPlaylist: { id: 'saved_queue_1', name: '队列' }, playlistInLibrary: true },
      { selectedPlaylist: { id: 'single_song_1', name: '单曲' }, playlistInLibrary: true },
    ]
    for (const props of cases) {
      const w = mountSongList(props)
      try {
        const editBtn = w.findAll('.playlist-hero-actions button').find(b => b.text().includes('编辑'))
        expect(editBtn).toBeUndefined()
      } finally {
        w.unmount()
      }
    }
  })
})

describe('新建歌单自动编号仍在', () => {
  it('重名自动编号并 toast「已存在同名歌单」', () => {
    const lib = makeLib()
    lib.createLocalPlaylist('我的歌单')
    const p2 = lib.createLocalPlaylist('我的歌单')
    expect(p2.name).toBe('我的歌单(2)')
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('已存在同名歌单'), 'info', 3000)
  })
})
