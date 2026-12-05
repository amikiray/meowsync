// src/api/* 客户端契约：axios 实例全 mock（拦截器仍走真实现——剥壳/踢门
// 逻辑是被测面），断言 unwrapBody 抛错、data 提取、分页/URL 拼接形状。
import { describe, it, expect, vi, beforeEach } from 'vitest'

// axios mock：保留拦截器注册面（http.js 的 req/res 拦截器要真跑），
// 动词函数按调用逐个 stub
const httpCalls = []
const { interceptors, mockInstance } = vi.hoisted(() => {
  const interceptors = { req: [], res: [] }
  const mockInstance = {
    interceptors: {
      request: { use: (f, e) => interceptors.req.push([f, e]) },
      response: { use: (f, e) => interceptors.res.push([f, e]) },
    },
    get: null, post: null, put: null, delete: null,
  }
  return { interceptors, mockInstance }
})
vi.mock('axios', () => ({ default: { create: () => mockInstance } }))

import axios from 'axios'
const http = axios.create()
// vi.fn() 不可在 hoisted 阶段创建——模块体运行期再替换占位
for (const m of ['get', 'post', 'put', 'delete']) http[m] = vi.fn()
import { API_BASE_URL } from '../../src/api/http.js'
import { musicApi } from '../../src/api/music.js'
import { downloadsApi } from '../../src/api/downloads.js'
import { settingsApi } from '../../src/api/settings.js'
import { authState } from '../../src/lib/auth-state.js'

beforeEach(() => {
  vi.clearAllMocks()
  httpCalls.length = 0
  for (const m of ['get', 'post', 'put', 'delete']) {
    http[m].mockImplementation(async (url, cfg) => {
      httpCalls.push({ method: m, url, cfg })
      return mockResponses[m]?.[url] ?? { code: 200 }
    })
  }
})
let mockResponses = {}
const setResponses = (r) => { mockResponses = r }

// 响应拦截器剥 r.data——mock 返回的就是服务端 body {code,...}

describe('musicApi：歌单详情两段请求 + 字段形状', () => {
  it('getPlaylistDetail：trackIds 全长做 limit，合并 tracks 返回', async () => {
    setResponses({
      get: {
        '/playlist_detail': { code: 200, playlist: { id: 42, name: '歌单', trackIds: [1, 2, 3], trackCount: 3 } },
        '/playlist_track_all': { code: 200, songs: [{ id: 1 }, { id: 2 }, { id: 3 }] },
      },
    })
    const pl = await musicApi.getPlaylistDetail(42)
    expect(pl.name).toBe('歌单')
    expect(pl.tracks).toHaveLength(3)
    const trackReq = httpCalls.find(c => c.url === '/playlist_track_all')
    expect(trackReq.cfg.params).toMatchObject({ id: 42, limit: 3 }) // limit=trackIds.length 而非 trackCount
  })

  it('getPlaylistDetail：track_all 上游业务码非 200 抛错（不吞成空歌单）', async () => {
    setResponses({
      get: {
        '/playlist_detail': { code: 200, playlist: { id: 42, trackIds: [1] } },
        '/playlist_track_all': { code: 400 },
      },
    })
    await expect(musicApi.getPlaylistDetail(42)).rejects.toThrow('歌单曲目接口返回 code=400')
  })

  it('getSongUrl：data[0] 提取 + 实际码率回落', async () => {
    setResponses({
      get: { '/song_url': { code: 200, data: [{ url: 'https://cdn/x.mp3', br: 256000 }] } },
    })
    const s = await musicApi.getSongUrl(99)
    expect(s.url).toBe('https://cdn/x.mp3')
    expect(s.bitrate).toBe(256000) // 记录实际 br 而非请求值
  })

  it('getSongUrl：freeTrialInfo 试听档判不可用', async () => {
    setResponses({
      get: { '/song_url': { code: 200, data: [{ url: 'https://cdn/trial.mp3', freeTrialInfo: { start: 0, end: 30 } }] } },
    })
    await expect(musicApi.getSongUrl(99)).rejects.toThrow(/版权限制/)
  })

  it('unwrapBody：反代误返 HTML 串判形态错误', async () => {
    setResponses({ get: { '/cloudsearch': '<!DOCTYPE html><html></html>' } })
    await expect(musicApi.searchSongs('x')).rejects.toThrow('接口返回异常')
  })

  it('searchSongsPage：返回 {songs,total} 分页形状', async () => {
    setResponses({
      get: { '/cloudsearch': { code: 200, result: { songs: [{ id: 7 }], songCount: 61 } } },
    })
    const r = await musicApi.searchSongsPage('q', { limit: 20, offset: 40 })
    expect(r).toEqual({ songs: [{ id: 7 }], total: 61 })
    expect(httpCalls.at(-1).cfg.params).toMatchObject({ keywords: 'q', type: 1, limit: 20, offset: 40 })
  })
})

describe('musicApi：QQ 源端点契约', () => {
  it('searchQQSongs：{songs,total} 形 + p/limit 页码参数进 params', async () => {
    setResponses({
      get: { '/qq/search': { code: 200, list: [{ mid: 'm1' }], total: 600, page: 2 } },
    })
    const r = await musicApi.searchQQSongs('x', { limit: 5, page: 2 })
    expect(r).toEqual({ songs: [{ mid: 'm1' }], total: 600 })
    expect(httpCalls.at(-1).cfg.params).toMatchObject({ q: 'x', p: 2, limit: 5 })
    expect(httpCalls.at(-1).cfg.timeout).toBe(30000) // 三跳最坏 ~45s 内的客户端上限
  })

  it('searchQQSongs：total 缺席 → null（深挖灭灯语义）', async () => {
    setResponses({ get: { '/qq/search': { code: 200, list: [] } } })
    const r = await musicApi.searchQQSongs('x')
    expect(r).toEqual({ songs: [], total: null })
  })

  it('searchQQSuggest/getQQHot/searchQQPlaylists/getQQSimilar 形状与 params', async () => {
    setResponses({
      get: {
        '/qq/suggest': { code: 200, result: { allMatch: [{ keyword: 'k' }], songs: [{ name: 's' }] } },
        '/qq/hot': { code: 200, result: { hots: [{ first: 'h' }] } },
        '/qq/search-playlists': { code: 200, playlists: [{ disstid: '1', provider: 'qq' }], total: 9 },
        '/qq/similar': { code: 200, list: [{ mid: 'm2' }], degraded: true },
      },
    })
    expect(await musicApi.searchQQSuggest('k')).toMatchObject({ allMatch: [{ keyword: 'k' }] })
    expect(httpCalls.at(-1).cfg.params).toMatchObject({ key: 'k' })
    expect(await musicApi.getQQHot()).toEqual([{ first: 'h' }])
    const pl = await musicApi.searchQQPlaylists('q', { page: 3, limit: 10 })
    expect(pl).toEqual({ playlists: [{ disstid: '1', provider: 'qq' }], total: 9 })
    expect(httpCalls.at(-1).cfg.params).toMatchObject({ q: 'q', p: 3, limit: 10 })
    expect(httpCalls.at(-1).cfg.timeout).toBe(20000)
    const sim = await musicApi.getQQSimilar('001mid00000xx')
    expect(sim).toEqual({ songs: [{ mid: 'm2' }], degraded: true })
    expect(httpCalls.at(-1).cfg.params).toMatchObject({ songmid: '001mid00000xx' })
  })

  it('getQQPlaylist：id 进 params + 90s 串行拉页超时', async () => {
    setResponses({ get: { '/qq/playlist': { code: 200, name: 'P', tracks: [] } } })
    const r = await musicApi.getQQPlaylist('777')
    expect(r.name).toBe('P')
    expect(httpCalls.at(-1).cfg.params).toEqual({ id: '777' })
    expect(httpCalls.at(-1).cfg.timeout).toBe(90000) // 串行分页上界 ~75s 上留余
  })

  it('QQ 端点 code!==200 抛错透服务端 message', async () => {
    setResponses({
      get: {
        '/qq/search': { code: 502, message: 'QQ 音乐搜索失败: x' },
        '/qq/suggest': { code: 500, message: 'QQ 搜索建议失败: y' },
        '/qq/hot': { code: 500, message: 'QQ 热搜获取失败: z' },
        '/qq/search-playlists': { code: 502, message: 'QQ 歌单搜索失败: w' },
        '/qq/similar': { code: 502, message: 'QQ 相似歌曲获取失败: v' },
      },
    })
    await expect(musicApi.searchQQSongs('x')).rejects.toThrow('QQ 音乐搜索失败')
    await expect(musicApi.searchQQSuggest('x')).rejects.toThrow('QQ 搜索建议失败')
    await expect(musicApi.getQQHot()).rejects.toThrow('QQ 热搜获取失败')
    await expect(musicApi.searchQQPlaylists('x')).rejects.toThrow('QQ 歌单搜索失败')
    await expect(musicApi.getQQSimilar('m')).rejects.toThrow('QQ 相似歌曲获取失败')
  })
})

describe('musicApi：上游业务码 code!==200 不吞成空态', () => {
  it('搜索系（歌单/建议/单曲/深挖/推荐/热搜）code!==200 抛错', async () => {
    setResponses({
      get: {
        '/search': { code: 301 },
        '/search_suggest': { code: 460 },
        '/cloudsearch': { code: 301 },
        '/personalized': { code: 400 },
        '/search_hot': { code: 500 },
      },
    })
    await expect(musicApi.searchPlaylists('x')).rejects.toThrow(/code 301/)
    await expect(musicApi.searchSuggest('x')).rejects.toThrow(/code 460/)
    await expect(musicApi.searchSongs('x')).rejects.toThrow(/code 301/)
    await expect(musicApi.searchSongsPage('x')).rejects.toThrow(/code 301/)
    await expect(musicApi.getPersonalized()).rejects.toThrow(/code 400/)
    await expect(musicApi.getSearchHot()).rejects.toThrow(/code 500/)
  })

  it('getLyrics：code!==200 抛错而非归一「没词」', async () => {
    setResponses({ get: { '/lyric': { code: 460 } } })
    await expect(musicApi.getLyrics(1)).rejects.toThrow(/code 460/)
  })

  it('getSongUrl：双码率都 code!==200——透出业务码而非塌缩成版权限制', async () => {
    setResponses({ get: { '/song_url': { code: 301 } } })
    await expect(musicApi.getSongUrl(1)).rejects.toThrow(/code 301/)
  })

  it('getSongDetail：code!==200 先于「歌曲不存在」抛错', async () => {
    setResponses({ get: { '/song_detail': { code: 400 } } })
    await expect(musicApi.getSongDetail(1)).rejects.toThrow(/code 400/)
  })

  it('getMatchState：code!==200 抛错（match:null 才归 null）', async () => {
    setResponses({ get: { '/match/state': { code: 400 } } })
    await expect(musicApi.getMatchState('yt_x')).rejects.toThrow(/code 400/)
    setResponses({ get: { '/match/state': { code: 200, match: null } } })
    expect(await musicApi.getMatchState('yt_x')).toBeNull()
  })

  it('getExternalLyric：body code:404 归 null；其它业务码抛错', async () => {
    setResponses({ get: { '/lyric/external': { code: 404, message: '无匹配' } } })
    expect(await musicApi.getExternalLyric({ id: 'yt_x', title: 't', artist: 'a', durationSec: 10 })).toBeNull()
    setResponses({ get: { '/lyric/external': { code: 502, message: '上游挂' } } })
    await expect(musicApi.getExternalLyric({ id: 'yt_x', title: 't', artist: 'a', durationSec: 10 }))
      .rejects.toThrow(/code 502/)
  })

  it('getDownloadUrl：code!==200 透出业务码（err.bizCode）而非塌缩成「无法获取」', async () => {
    setResponses({ get: { '/song_url': { code: 404 } } })
    await expect(musicApi.getDownloadUrl(1)).rejects.toThrow(/code 404/)
    setResponses({ get: { '/song_url': { code: 301 } } })
    await expect(musicApi.getDownloadUrl(1)).rejects.toMatchObject({ bizCode: 301 })
  })

  it('getDownloadUrl：正常回包提取 url/br/size/type', async () => {
    setResponses({ get: { '/song_url': { code: 200, data: [{ url: 'https://cdn/a.mp3', br: 320000, size: 1024 }] } } })
    const r = await musicApi.getDownloadUrl(9)
    expect(r).toMatchObject({ url: 'https://cdn/a.mp3', bitrate: 320000, size: 1024, type: 'mp3' })
    // purpose=download 是服务端路由分流键——丢了会按 playback 语义走解锁链
    expect(httpCalls.at(-1).cfg.params.purpose).toBe('download')
  })
})

describe('qqLoggedIn：惰性单飞缓存（会话级 memo）', () => {
  // memo 是模块级状态——各用例经 resetModules+动态 import 拿全新模块图隔离；
  // axios 桩工厂对新图重跑，mockInstance 壳跨图共享（httpCalls 断言照旧）。
  // server-caps.spec 同款隔离手法
  const freshMusic = async () => {
    vi.resetModules()
    return import('../../src/api/music.js')
  }

  it('多次调用只发一跳 /qq/status，loggedIn 透传', async () => {
    setResponses({ get: { '/qq/status': { code: 200, loggedIn: true } } })
    const { qqLoggedIn } = await freshMusic()
    const [a, b] = await Promise.all([qqLoggedIn(), qqLoggedIn()])
    expect(a).toBe(true)
    expect(b).toBe(true)
    expect(httpCalls.filter(c => c.url === '/qq/status')).toHaveLength(1)
    // 串行复用同一份 promise——不重发
    expect(await qqLoggedIn()).toBe(true)
    expect(httpCalls.filter(c => c.url === '/qq/status')).toHaveLength(1)
  })

  it('loggedIn:false → false（明确未配凭据）', async () => {
    setResponses({ get: { '/qq/status': { code: 200, loggedIn: false } } })
    const { qqLoggedIn } = await freshMusic()
    expect(await qqLoggedIn()).toBe(false)
  })

  it('探测失败/缺字段归 null=「态未知」——与「明确未登录」不塌缩同值', async () => {
    // api.get 拒绝被 getQqStatus 内部 .catch 收成 null body → {loggedIn:null}
    // ——「探测没跑通」是态未知非「明确未登录」，消费面按可能有登录态不绕 qq 支
    http.get.mockImplementationOnce(async () => { throw new Error('down') })
    const g1 = await freshMusic()
    expect(await g1.qqLoggedIn()).toBeNull()

    // 200 但缺 loggedIn 布尔字段（契约漂移）→ 同归 null 而非塌缩 false；
    // 非布尔值（'yes' 之类脏字段）同样不采信
    const g2 = await freshMusic()
    setResponses({ get: { '/qq/status': { code: 200 } } })
    expect(await g2.qqLoggedIn()).toBeNull()
    const g2b = await freshMusic()
    setResponses({ get: { '/qq/status': { code: 200, loggedIn: 'yes' } } })
    expect(await g2b.qqLoggedIn()).toBeNull()

    // api.get 同步炸（连 .catch 都挂不上的层级）→ getQqStatus 整体 reject →
    // qqLoggedIn 尾部 .catch 兜底归 null——三路出口同一「态未知」归位
    const g3 = await freshMusic()
    http.get.mockImplementationOnce(() => { throw new Error('sync boom') })
    expect(await g3.qqLoggedIn()).toBeNull()
  })

  it('qqStatusReset 复位 memo：下跳 qqLoggedIn 重探而非吃会话缓存', async () => {
    setResponses({ get: { '/qq/status': { code: 200, loggedIn: false } } })
    const { qqLoggedIn, qqStatusReset } = await freshMusic()
    expect(await qqLoggedIn()).toBe(false)
    expect(httpCalls.filter(c => c.url === '/qq/status')).toHaveLength(1)
    // 凭据落库（设置页存 Cookie → caps.refreshServerCaps 挂接本函数）后复位：
    // 下跳重探拿新态——播放选腿/死腿文案/引导 toast 不再吃陈旧 false
    qqStatusReset()
    setResponses({ get: { '/qq/status': { code: 200, loggedIn: true } } })
    expect(await qqLoggedIn()).toBe(true)
    expect(httpCalls.filter(c => c.url === '/qq/status')).toHaveLength(2)
  })
})

describe('downloadsApi：队列/任务形状', () => {
  it('createQueue：默认选项序列化 + 60s 超时通道', async () => {
    setResponses({ post: { '/downloads/queues': { code: 200, data: { id: 5, status: 'pending' } } } })
    const r = await downloadsApi.createQueue(9)
    expect(r.data.id).toBe(5)
    // axios post(url, data, config)——data 是第二参
    const [, data, cfg] = http.post.mock.calls.at(-1)
    expect(data).toMatchObject({
      playlistId: 9, bitrate: 320000, downloadAudio: true,
      downloadLyrics: true, downloadCover: true, downloadVideo: false,
    })
    expect(cfg.timeout).toBe(60000)
  })

  it('getSongDownloadStatus：playlistId 进 params，signal 透传', async () => {
    const sig = new AbortController().signal
    setResponses({ get: { '/downloads/songs/s1/status': { code: 200, data: { downloaded: true, task: { audioPath: 'p' } } } } })
    const r = await downloadsApi.getSongDownloadStatus(3, 's1', sig)
    expect(r.data.downloaded).toBe(true)
    const [, cfg] = http.get.mock.calls.at(-1)
    expect(cfg.params).toEqual({ playlistId: 3 })
    expect(cfg.signal).toBe(sig)
  })

  it('songFileUrl：拼 API_BASE_URL + encodeURIComponent + kind', () => {
    const u = downloadsApi.songFileUrl(7, 'bv_ABC def', 'video')
    expect(u.startsWith(`${API_BASE_URL}/downloads/songs/`)).toBe(true)
    expect(u).toContain('bv_ABC%20def')
    expect(u).toContain('playlistId=7')
    expect(u).toContain('kind=video')
  })

  it('deleteQueue：级联删除用 90s 超时', async () => {
    setResponses({ delete: { '/downloads/queues/5': { code: 200, data: { success: true } } } })
    await downloadsApi.deleteQueue(5)
    const [, cfg] = http.delete.mock.calls.at(-1)
    expect(cfg.timeout).toBe(90000)
  })

  it('mirrorLocalPlaylist：非数组 artists/字符串专辑名归一不丢不炸', async () => {
    setResponses({ post: { '/downloads/local/mirror': { code: 200, data: {} } } })
    await downloadsApi.mirrorLocalPlaylist({
      id: 'local_pl_x', name: 'P',
      tracks: [
        // artists 非数组（脏数据）：旧实现 .map 直接 TypeError
        { id: 1, name: 'a', artists: 42, al: { name: '专辑A', picUrl: 'p' } },
        // 字符串专辑名：obj?.name 读不到会静默丢名
        { id: 2, name: 'b', artists: '某艺人', al: '字符串专辑' },
        null, // 空槽原样透传
      ],
    })
    const [, body] = http.post.mock.calls.at(-1)
    expect(body.tracks[0].ar).toEqual([])
    expect(body.tracks[0].al).toMatchObject({ name: '专辑A', picUrl: 'p' })
    expect(body.tracks[1].ar).toEqual([{ name: '某艺人' }])
    expect(body.tracks[1].al.name).toBe('字符串专辑')
    expect(body.tracks[2]).toBeNull()
  })

  it('quickDownloadPlaylist/createQueue：localDelta 出键且 addedTracks 走瘦身投影', async () => {
    setResponses({
      post: {
        '/downloads/playlists/777/quick': { code: 200, data: {} },
        '/downloads/queues': { code: 200, data: {} },
      },
    })
    const localDelta = {
      addedTracks: [
        // 投影外的字段（extra/alia 类死重）必须剥掉；artists 字符串/专辑
        // 字符串形归一与镜像同口径
        { id: 'yt_abc12345678', name: 'n', artists: '某艺人', al: '字符串专辑', extra: '剥', youtube: { videoId: 'abc12345678' } },
        null,
      ],
      removedIds: ['111', 222], // 持久化层可能混数字形——客户端归一成串（schema 只收 string）
    }
    await downloadsApi.quickDownloadPlaylist(777, { localDelta })
    let [, body] = http.post.mock.calls.at(-1)
    expect(body.localDelta.removedIds).toEqual(['111', '222'])
    expect(body.localDelta.addedTracks[0]).toMatchObject({
      id: 'yt_abc12345678', ar: [{ name: '某艺人' }], al: { name: '字符串专辑' },
      youtube: { videoId: 'abc12345678' },
    })
    expect('extra' in body.localDelta.addedTracks[0]).toBe(false)
    expect(body.localDelta.addedTracks[1]).toBeNull()

    await downloadsApi.createQueue(9, { localDelta: { addedTracks: [], removedIds: ['1'] } })
    ;[, body] = http.post.mock.calls.at(-1)
    expect(body.localDelta).toEqual({ addedTracks: [], removedIds: ['1'] })
  })

  it('quickDownloadPlaylist/createQueue：localDelta 缺省不出键（旧 body 逐位不变）', async () => {
    setResponses({
      post: {
        '/downloads/playlists/777/quick': { code: 200, data: {} },
        '/downloads/queues': { code: 200, data: {} },
      },
    })
    await downloadsApi.quickDownloadPlaylist(777, {})
    expect('localDelta' in http.post.mock.calls.at(-1)[1]).toBe(false)
    await downloadsApi.createQueue(9)
    expect('localDelta' in http.post.mock.calls.at(-1)[1]).toBe(false)
  })

  it('localDelta 超限静默截尾：addedTracks>500/removedIds>2000 不整单 400', async () => {
    // 与镜像 2000 截断同哲学——schema 体量是硬边界，客户端发送前先截尾，
    // 本地追加面超限时丢尾部而非整个建队请求被体量闸打回
    setResponses({ post: { '/downloads/playlists/777/quick': { code: 200, data: {} } } })
    const localDelta = {
      addedTracks: Array.from({ length: 600 }, (_, i) => ({ id: `yt_${String(i).padStart(11, '0')}`, name: `t${i}` })),
      removedIds: Array.from({ length: 2100 }, (_, i) => `rm${i}`),
    }
    await downloadsApi.quickDownloadPlaylist(777, { localDelta })
    const [, body] = http.post.mock.calls.at(-1)
    expect(body.localDelta.addedTracks).toHaveLength(500)
    expect(body.localDelta.addedTracks.at(-1).id).toBe(`yt_${String(499).padStart(11, '0')}`)
    expect(body.localDelta.removedIds).toHaveLength(2000)
    expect(body.localDelta.removedIds.at(-1)).toBe('rm1999')
  })

  it('downloadSongToServer：options.track 出瘦身投影键，缺省不出键', async () => {
    // 远端单追加曲落库靠它：track 与镜像/localDelta 同一份瘦身投影——
    // provider 定位字段保留、投影外死重剥掉；缺省不发键旧 body 逐位不变
    setResponses({
      post: {
        '/downloads/songs/yt_abc12345678': { code: 200, data: {} },
        '/downloads/songs/123': { code: 200, data: {} },
      },
    })
    await downloadsApi.downloadSongToServer(777, 'yt_abc12345678', {
      track: {
        id: 'yt_abc12345678', name: 'n', artists: '某艺人', al: '字符串专辑',
        extra: '剥', youtube: { videoId: 'abc12345678', hasVideo: true },
      },
    })
    let [, body] = http.post.mock.calls.at(-1)
    expect(body.playlistId).toBe(777)
    expect(body.track).toMatchObject({
      id: 'yt_abc12345678', ar: [{ name: '某艺人' }], al: { name: '字符串专辑' },
      youtube: { videoId: 'abc12345678' },
    })
    expect('extra' in body.track).toBe(false)
    // 展示位（hasVideo）不是源定位字段——不进 provider 投影
    expect('hasVideo' in body.track.youtube).toBe(false)

    await downloadsApi.downloadSongToServer(777, '123', {})
    ;[, body] = http.post.mock.calls.at(-1)
    expect('track' in body).toBe(false)
  })

  it('mirrorLocalPlaylist：ar 数组成员是裸字符串不丢艺人名', async () => {
    // ar:['Jay'] 若只读 a?.name 会产 {name:undefined}——slimTrack 同口径：
    // 对象取 name、字符串透传
    setResponses({ post: { '/downloads/local/mirror': { code: 200, data: {} } } })
    await downloadsApi.mirrorLocalPlaylist({
      id: 'local_pl_x', name: 'P',
      tracks: [
        { id: 1, name: 'a', ar: ['周杰伦', '方文山'] },
        { id: 2, name: 'b', artists: ['裸串也收'] },
        { id: 3, name: 'c', ar: [{ name: '对象形' }, '混排串'] },
      ],
    })
    const [, body] = http.post.mock.calls.at(-1)
    expect(body.tracks[0].ar).toEqual([{ name: '周杰伦' }, { name: '方文山' }])
    expect(body.tracks[1].ar).toEqual([{ name: '裸串也收' }])
    expect(body.tracks[2].ar).toEqual([{ name: '对象形' }, { name: '混排串' }])
  })

  it('同一 id 两次 mirror 串行；跟随第一首的 coverImgUrl 取调用当下的第一首', async () => {
    const firstCover = 'https://p1.music.126.net/first.jpg'
    const secondCover = 'https://p1.music.126.net/second.jpg'
    let release = () => {}
    const gate = new Promise((resolve) => { release = resolve })
    let mirrorPosts = 0
    http.post.mockImplementation((url, data) => {
      if (url !== '/downloads/local/mirror') return Promise.resolve({ code: 200, data: {} })
      mirrorPosts += 1
      if (mirrorPosts === 1) return gate.then(() => ({ code: 200, data: {} }))
      return Promise.resolve({ code: 200, data: {} })
    })
    const tracks = [
      { id: 1, name: '甲', al: { picUrl: firstCover } },
      { id: 2, name: '乙', al: { picUrl: secondCover } },
    ]
    const pl = { id: 'local_pl_9001', name: '跟随', coverImgUrl: '', tracks }
    const first = downloadsApi.mirrorLocalPlaylist(pl)
    pl.name = '改了'
    pl.tracks = [tracks[1], tracks[0]]
    pl.coverImgUrl = 'https://p1.music.126.net/nope.jpg'
    await vi.waitFor(() => expect(http.post).toHaveBeenCalledTimes(1))
    expect(http.post.mock.calls[0][1]).toMatchObject({
      localId: 'local_pl_9001',
      name: '跟随',
      coverImgUrl: firstCover,
    })
    expect(http.post.mock.calls[0][1].tracks.map(t => t.id)).toEqual([1, 2])

    const second = downloadsApi.mirrorLocalPlaylist({
      id: 'local_pl_9001', name: '第二次', coverImgUrl: '', tracks,
    })
    const other = downloadsApi.mirrorLocalPlaylist({
      id: 'local_pl_9002', name: '乙', coverImgUrl: '', coverCustom: true,
      tracks: [{ id: 3, name: '丙' }],
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(http.post).toHaveBeenCalledTimes(2)
    expect(http.post.mock.calls[1][1].localId).toBe('local_pl_9002')

    release()
    await first
    await other
    await second
    expect(http.post).toHaveBeenCalledTimes(3)
    expect(http.post.mock.calls[2][1]).toMatchObject({
      localId: 'local_pl_9001',
      name: '第二次',
      coverImgUrl: firstCover,
    })
    expect(http.post.mock.invocationCallOrder[2]).toBeGreaterThan(http.post.mock.invocationCallOrder[0])
  })

  it('未发出的 mirror 被 removeLocalMirror 取消，DELETE 等在途 POST 落定', async () => {
    let release = () => {}
    const gate = new Promise((resolve) => { release = resolve })
    let mirrorPosts = 0
    http.post.mockImplementation((url) => {
      if (url !== '/downloads/local/mirror') return Promise.resolve({ code: 200, data: {} })
      mirrorPosts += 1
      if (mirrorPosts === 1) return gate.then(() => ({ code: 200, data: {} }))
      return Promise.resolve({ code: 200, data: {} })
    })
    const id = 'local_pl_9003'
    const pl = {
      id, name: '在途', coverCustom: true,
      coverImgUrl: 'https://p1.music.126.net/a.jpg',
      tracks: [{ id: 1, name: '甲', al: { picUrl: 'https://p1.music.126.net/a.jpg' } }],
    }
    const inflight = downloadsApi.mirrorLocalPlaylist(pl)
    await vi.waitFor(() => expect(http.post).toHaveBeenCalledTimes(1))

    const pending = downloadsApi.mirrorLocalPlaylist({ ...pl, name: '还没发' })
    const removed = downloadsApi.removeLocalMirror(id)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(http.post).toHaveBeenCalledTimes(1)
    expect(http.delete).not.toHaveBeenCalled()

    release()
    await inflight
    await expect(pending).resolves.toEqual({})
    expect(http.post).toHaveBeenCalledTimes(1)
    await removed
    expect(http.delete).toHaveBeenCalledTimes(1)
    expect(http.delete.mock.calls[0][0]).toBe(`/downloads/local/mirror/${encodeURIComponent(id)}`)
    expect(http.delete.mock.invocationCallOrder[0]).toBeGreaterThan(http.post.mock.invocationCallOrder[0])

    const again = downloadsApi.mirrorLocalPlaylist({ ...pl, name: '重建' })
    await again
    expect(http.post).toHaveBeenCalledTimes(2)
    expect(http.post.mock.calls[1][1].name).toBe('重建')
    expect(http.post.mock.invocationCallOrder[1]).toBeGreaterThan(http.delete.mock.invocationCallOrder[0])
  })
})

describe('settingsApi：GET/PUT/ai-test 通道', () => {
  it('get/save/testAi 端点与载荷', async () => {
    setResponses({
      get: { '/settings': { code: 200, fields: { ai_model: { source: 'env' } }, ai: { enabled: true } } },
      put: { '/settings': { code: 200, fields: {} } },
      post: { '/settings/ai-test': { code: 200, ok: true, modelCount: 2 } },
    })
    const g = await settingsApi.get()
    expect(g.fields.ai_model.source).toBe('env')
    await settingsApi.save({ ai_model: 'm1' })
    const [, body, cfg] = http.put.mock.calls.at(-1)
    expect(body).toEqual({ ai_model: 'm1' })
    expect(cfg.timeout).toBe(10000)
    const t = await settingsApi.testAi({ baseUrl: 'http://x' })
    expect(t.ok).toBe(true)
    expect(http.post.mock.calls.at(-1)[0]).toBe('/settings/ai-test')
  })
})

describe('http.js 拦截器', () => {
  it('401 + x-ms-auth:required → authState 踢门标记；裸 401 不动', async () => {
    const [okFn, errFn] = interceptors.res[0]
    authState.enabled = false; authState.authenticated = true; authState.expired = false

    const kickErr = {
      response: { status: 401, headers: { 'x-ms-auth': 'required' } },
      config: { url: '/downloads/queues' },
    }
    await expect(errFn(kickErr)).rejects.toBe(kickErr)
    expect(authState.expired).toBe(true)
    expect(authState.authenticated).toBe(false)
    expect(authState.enabled).toBe(true)

    // 上游透传裸 401（无标记头）不误触登出；/auth/* 自身 401 也不踢
    authState.expired = false; authState.authenticated = true
    const bare401 = { response: { status: 401, headers: {} }, config: { url: '/song_url' } }
    await expect(errFn(bare401)).rejects.toBe(bare401)
    expect(authState.expired).toBe(false)
    const authSelf = { response: { status: 401, headers: { 'x-ms-auth': 'required' } }, config: { url: '/auth/login' } }
    await expect(errFn(authSelf)).rejects.toBe(authSelf)
    expect(authState.expired).toBe(false)
  })

  it('请求拦截器注入 _t 防缓存参数', () => {
    const [reqFn] = interceptors.req[0]
    const cfg = reqFn({ url: '/x', headers: {}, params: { a: 1 } })
    expect(cfg.params.a).toBe(1)
    expect(typeof cfg.params._t).toBe('number')
  })
})
