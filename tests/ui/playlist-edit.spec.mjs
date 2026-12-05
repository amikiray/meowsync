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
import { downloadsApi } from '../../src/api/downloads.js'
import { usePlaylistLibrary } from '../../src/composables/usePlaylistLibrary.js'
import { playlistDisplayCover } from '../../src/lib/playlist-edit.js'
import HomeFeed from '../../src/components/HomeFeed.vue'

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
      { id: 'local_pl_yt_x', name: 'yt' },
      { id: 'local_pl_mix_x', name: 'mix' },
      { id: 'saved_queue_1', name: 'q' },
      { id: 777, name: 'n' },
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

describe('新建歌单自动编号仍在', () => {
  it('重名自动编号并 toast「已存在同名歌单」', () => {
    const lib = makeLib()
    lib.createLocalPlaylist('我的歌单')
    const p2 = lib.createLocalPlaylist('我的歌单')
    expect(p2.name).toBe('我的歌单(2)')
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('已存在同名歌单'), 'info', 3000)
  })
})
