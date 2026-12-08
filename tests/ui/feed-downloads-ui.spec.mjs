// 发现流/下载域/系统令牌 修复轮回归：
//   HomeFeed 最近播放单曲卡（封面/歌手·来源副行/行尾添加键/@error URL 指纹簿记）+
//     网格展示 hero 之后的全部剩余条（无展示帽——与主角区去重；emit 队列种子仍全量）+
//     recentAlbums 伪专辑准入（al.id 真值或 QQ albummid 合成键 ∧ 名≠歌名）+
//     「接着听」主角区（继续播放/打开播放页/暂停态续播三态单源 + 封面整面可点 +
//     随机漫游节头归位 +
//     hero 封面走舞台位 HD 链——useStageCover 占位→实探顶替、stale 闸、h:id 簿记隔离）/
//     歌单货架宽视口门控与活副本富化（已删除歌单不上架）/空态按可见内容判/专辑同键聚合/
//     播放态 --playing+aria-current（在播专辑键歌单库兜底）/「更多」展开态 scroll-mem
//     会话记忆/反嵌套零违规/货架翻页键/去框降噪源码钉
//   Downloads：DQL meta 去内部 id/progressbar 具名、DTL 文案去「左侧」、
//     DTR 去 #id/.dtr-done、err-tag 本地化、封面 @error；
//     DownloadsPanel <xl 选中滚任务列
//   SettingsPanel：pg-panel 化、未配置三连去重、src--none 提对比
//   AuthGate：ink-btn 收编、去 Courier New 飞地（源码断言）
//   RemoteController：.remote-controller font-family 落地（源码断言）、
//     rc-exit 逃生链 href=origin+pathname、rc-cover @error
//   FeedbackHost：toast 英文枚举戳本地化
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// ── 组件图依赖桩：挂载不打真服务端 ──
vi.mock('../../src/api/downloads.js', () => ({
  downloadsApi: {
    listQueues: vi.fn(async () => ({ data: [] })),
    getQueue: vi.fn(async () => ({ data: { queue: null, tasks: [] } })),
    listTasks: vi.fn(async () => ({ data: [] })),
    startQueue: vi.fn(), pauseQueue: vi.fn(), resumeQueue: vi.fn(),
    cancelQueue: vi.fn(), retryQueue: vi.fn(), deleteQueue: vi.fn(),
    retryTask: vi.fn(), deleteTask: vi.fn(),
  },
}))
vi.mock('../../src/api/settings.js', () => ({
  settingsApi: {
    get: vi.fn(async () => ({ fields: {}, ai: { enabled: false, model: null } })),
    save: vi.fn(async () => ({ fields: {} })),
    testAi: vi.fn(async () => ({})),
  },
}))
vi.mock('../../src/api/ai.js', () => ({ aiApi: { invalidateStatus: vi.fn() } }))
vi.mock('../../src/lib/caps.js', () => ({ refreshServerCaps: vi.fn() }))

import { settingsApi } from '../../src/api/settings.js'
import HomeFeed from '../../src/components/HomeFeed.vue'
import DownloadQueueList from '../../src/components/DownloadQueueList.vue'
import DownloadTaskList from '../../src/components/DownloadTaskList.vue'
import DownloadTaskRow from '../../src/components/DownloadTaskRow.vue'
import DownloadsPanel from '../../src/components/DownloadsPanel.vue'
import SettingsPanel from '../../src/components/SettingsPanel.vue'
import AuthGate from '../../src/components/AuthGate.vue'
import RemoteController from '../../src/components/RemoteController.vue'
import FeedbackHost from '../../src/components/FeedbackHost.vue'
import { toast } from '../../src/lib/feedback.js'
import { writeScrollMem } from '../../src/lib/scroll-mem.js'

// jsdom 缺口补丁：matchMedia（DownloadsPanel <xl 判定）在生产浏览器有，
// 这里只保证存在——需要断言的分支自行 vi.stubGlobal 覆写
if (typeof window !== 'undefined' && !window.matchMedia) {
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
}
if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {}
}

// RemoteController 建连桩（与 remote-controller.spec.mjs 同形）
const { sockets } = vi.hoisted(() => ({ sockets: [] }))
class FakeWs {
  static OPEN = 1
  constructor(url, protocols) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this) }
  get OPEN() { return 1 }
  send(d) { this.sent.push(d) }
  close() { this.readyState = 3; this.onclose?.({ code: 1000 }) }
  open() { this.readyState = 1; this.onopen?.() }
  recv(msg) { this.onmessage?.({ data: JSON.stringify(msg) }) }
}
vi.stubGlobal('WebSocket', FakeWs)

const vueSrc = (name) =>
  readFileSync(join(process.cwd(), 'src/components', name), 'utf8')

const mounted = []
const track = (w) => { mounted.push(w); return w }
afterEach(() => {
  while (mounted.length) mounted.pop().unmount()
  vi.restoreAllMocks()
  // scroll-mem 是模块级 Map 跨测试存活：上面 unmount 时各 HomeFeed 已把
  // recentsOpen/scrollTop 落笔——复位 'home' 防展开态漏入下一用例
  writeScrollMem('home', { top: 0, recentsOpen: false })
})

/* ═══ HomeFeed ═══ */
const RECENTS = [
  // 网易云真专辑：al.id 真值 + 名≠歌名 → 上货架
  { id: 1, name: '真曲', ar: [{ name: '艺人A' }], al: { id: 42, name: '真专辑', picUrl: 'https://p1.music.126.net/cover.jpg' } },
  // YouTube 曲：al.name==歌名 → 伪专辑滤除；来源徽标 YouTube
  { id: 'yt_abcdefghijk', name: '视频歌', youtube: { videoId: 'abcdefghijk' }, ar: [{ name: 'UP主' }], al: { name: '视频歌', picUrl: 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg' } },
  // 无 al.id 的 provider 伪专辑 → 滤除；来源徽标 B站
  { id: 'bv_BV1xx411c7mD', name: 'B曲', bilibili: { bvid: 'BV1xx411c7mD' }, ar: [{ name: 'UP乙' }], al: { name: '另名专辑' } },
  // QQ 曲 al.id=null（netease 未匹配）但 qq.albummid 是 provider 权威专辑 id →
  // 合成键 'qq:abc123' 上货架（钉 should-fix：!al?.id 闸误杀 QQ 真专辑的边缘形态）
  { id: 'qq_002abc3defg', name: '曲', ar: [{ name: '艺' }], al: { id: null, name: 'QQ真专辑' }, qq: { albummid: 'abc123' } },
  // QQ 曲专辑名==歌名（同名「单曲专辑」）→ 名闸对 albummid 退路同律，仍滤
  { id: 'qq_004hij5klmn', name: '同名曲', ar: [{ name: '艺丙' }], al: { id: null, name: '同名曲' }, qq: { albummid: 'def456' } },
]

describe('HomeFeed：最近播放单曲卡 + 伪专辑过滤', () => {
  it('recentAlbums 只放行真专辑（al.id 真值或 QQ albummid 兜底 ∧ 名≠歌名）', () => {
    const w = track(mount(HomeFeed, { props: { recents: RECENTS, recentPlaylists: [] } }))
    const names = w.findAll('.grid-card .grid-card-name').map(n => n.text())
    expect(names).toEqual(['真专辑', 'QQ真专辑'])
    const albums = w.vm.recentAlbums
    expect(albums).toHaveLength(2)
    // 钉合成键形态：netease id 归一成 String（数值 42 与串 '42' 同桶）/
    // QQ albummid 带 'qq:' 域前缀；同名 QQ 行被名闸滤掉不入列
    expect(albums.map(a => a.key)).toEqual(['42', 'qq:abc123'])
  })

  it('songrow 渲封面/歌名/歌手·来源副行（行尾 chip 摘除），点击发 play-song', async () => {
    const w = track(mount(HomeFeed, { props: { recents: RECENTS, recentPlaylists: [] } }))
    const rows = w.findAll('.home-songrow')
    // recents[0] 已在「接着听」主角区——网格从 recents[1] 起，不重复 hero
    expect(rows).toHaveLength(4)
    // 来源徽标黑框摘除——来源并进副行文本：yt→YouTube，bv→B站，qq→QQ音乐
    // （数字 id 网易曲出「网易云」由主角区副行钉）
    for (const r of rows) expect(r.find('.home-src-tag').exists()).toBe(false)
    const artists = rows.map(r => r.find('.home-songrow-artist').text())
    expect(artists).toEqual(['UP主 · YouTube', 'UP乙 · B站', '艺 · QQ音乐', '艺丙 · QQ音乐'])
    expect(rows[0].find('.home-songrow-name').text()).toBe('视频歌')
    expect(rows[0].find('img.home-songrow-cover').exists()).toBe(true)
    await rows[0].trigger('click')
    expect(w.emitted('play-song')[0][0].id).toBe(RECENTS[1].id)
    // 队列种子仍是全量 recents（含 hero）
    expect(w.emitted('play-song')[0][1]).toEqual(RECENTS)
  })

  it('recents 仅 1 条（只够 hero）时「最近单曲」节整段不渲染（不留空节头）', () => {
    const w = track(mount(HomeFeed, { props: { recents: [RECENTS[0]], recentPlaylists: [] } }))
    expect(w.find('.home-hero').exists()).toBe(true)
    expect(w.findAll('.home-songrow')).toHaveLength(0)
    expect(w.text()).not.toContain('最近单曲')
    // roam 键随节消失——单条历史洗牌本就无意义
    expect(w.find('.home-roam-btn').exists()).toBe(false)
  })

  it('网格渲 hero 之后的全部剩余条（slice(1) 无展示帽），play-song 队列种子仍给全量 recents', async () => {
    // 15 条全进 DOM——双栏档默认 12 首显隐归 CSS nth-child(n+13)，数据不截；
    // al.name==歌名 → 不上专辑架，断言面隔离在 songrow
    const MANY = Array.from({ length: 15 }, (_, i) => ({
      id: 1000 + i, name: `队列歌${i}`, ar: [{ name: '艺人' }],
      al: { name: `队列歌${i}` },
    }))
    const w = track(mount(HomeFeed, { props: { recents: MANY, recentPlaylists: [] } }))
    const rows = w.findAll('.home-songrow')
    expect(rows).toHaveLength(14)
    // 首行跳过 hero（index 0）；保原序不截尾：末位可见是 index 14
    expect(rows[0].find('.home-songrow-name').text()).toBe('队列歌1')
    expect(rows.at(-1).find('.home-songrow-name').text()).toBe('队列歌14')
    await rows[0].trigger('click')
    expect(w.emitted('play-song')[0][0].id).toBe(1001)
    // 网格去重 hero 不碰 emit 实参——队列种子仍是全量 15 条
    expect(w.emitted('play-song')[0][1]).toEqual(MANY)
    expect(w.emitted('play-song')[0][1]).toHaveLength(15)
  })

  it('封面 @error 落图标兜底（songrow 与货架卡同簿记）', async () => {
    const w = track(mount(HomeFeed, { props: { recents: RECENTS, recentPlaylists: [] } }))
    const rows = w.findAll('.home-songrow')
    await rows[0].find('img.home-songrow-cover').trigger('error')
    expect(rows[0].find('.home-songrow-fb').exists()).toBe(true)
    // 货架专辑卡同口径：裂图换 fallback 格（取有封面的首张——qq_ 曲无 picUrl 本就走占位）
    const albumCard = w.findAll('.grid-card').at(0)
    await albumCard.find('img').trigger('error')
    expect(albumCard.find('.grid-card-cover-fallback').exists()).toBe(true)
  })

  it('封面 @error 簿记带 URL 指纹可自愈：同键换新 URL 图片回显', async () => {
    const w = track(mount(HomeFeed, { props: { recents: RECENTS, recentPlaylists: [] } }))
    const firstRow = () => w.findAll('.home-songrow')[0]
    await firstRow().find('img.home-songrow-cover').trigger('error')
    expect(firstRow().find('.home-songrow-fb').exists()).toBe(true)
    // 源站换图/修复：同 id 曲封面 URL 变脸——簿记按出错时 URL 记，
    // 新 URL ≠ 簿记值即放行（旧实现 Set 记键不记值，同键永挡）
    const healed = RECENTS.map(s => s === RECENTS[1]
      ? { ...s, al: { ...s.al, picUrl: 'https://i.ytimg.com/vi/zzzzzzzzzzz/hqdefault.jpg' } }
      : s)
    await w.setProps({ recents: healed })
    expect(firstRow().find('img.home-songrow-cover').exists()).toBe(true)
    expect(firstRow().find('.home-songrow-fb').exists()).toBe(false)
  })

  it('过滤后无真专辑时专辑 section 整段不渲染', () => {
    const w = track(mount(HomeFeed, {
      props: { recents: [RECENTS[1], RECENTS[2]], recentPlaylists: [] },
    }))
    expect(w.text()).not.toContain('涉猎专辑')
  })
})

// 宽/窄视口桩：HomeFeed 只问 (min-width: 768px)
const withViewport = (wide, fn) => {
  const origMM = window.matchMedia
  window.matchMedia = (q) => ({
    matches: wide && String(q) === '(min-width: 768px)',
    addEventListener() {}, removeEventListener() {},
  })
  try { return fn() } finally { window.matchMedia = origMM }
}

describe('HomeFeed：接着听/货架/播放态/快捷操作', () => {
  it('「音乐概览」空标题撤下、无 pg-label；随机漫游（最近单曲节头键）发 play-song(pool[0], 乱序全量) 且不改原数组', async () => {
    // 空历史：主角区整段不渲 → 随机漫游键随之不存在（不再是挂在页头的禁用键）
    const empty = track(mount(HomeFeed, { props: { recents: [], recentPlaylists: [] } }))
    expect(empty.find('.home-roam-btn').exists()).toBe(false)
    empty.unmount()

    const w = track(mount(HomeFeed, { props: { recents: RECENTS, recentPlaylists: [] } }))
    // overview 双语微标签已摘除；「音乐概览」空标题由「接着听」主角区替换
    expect(w.find('.home-title').exists()).toBe(false)
    expect(w.text()).not.toContain('音乐概览')
    expect(w.findAll('.home-hero .pg-label')).toHaveLength(0)
    expect(w.findAll('.home-section .pg-label')).toHaveLength(0)
    // 随机漫游收「最近单曲」节头右侧操作组（全端归位，作用域不变）——
    // 反钉：不再挂在主角区内
    expect(w.find('.home-hero .home-roam-btn').exists()).toBe(false)
    expect(w.find('.home-section-actions .home-roam-btn').exists()).toBe(true)
    const orderBefore = RECENTS.map(s => s.id)
    await w.find('.home-roam-btn').trigger('click')
    const emitted = w.emitted('play-song')
    expect(emitted).toHaveLength(1)
    const [song, queue] = emitted[0]
    expect(queue).toHaveLength(RECENTS.length)
    expect(queue).toContain(song) // 首曲即乱序池首元
    // 队列是全量成员的乱序副本——非原数组引用，原历史序不被洗牌污染
    expect(queue).not.toBe(RECENTS)
    expect(queue.map(s => s.id).slice().sort()).toEqual(orderBefore.slice().sort())
    expect(RECENTS.map(s => s.id)).toEqual(orderBefore)
  })

  it('歌单货架：空历史回退 userPlaylists 前 8 项（滤 single_song_ 壳）', () => {
    const libs = [
      { id: 'single_song_1', name: '分享壳', trackCount: 1 },
      ...Array.from({ length: 10 }, (_, i) => ({ id: `pl_${i}`, name: `歌单${i}`, trackCount: i + 1 })),
    ]
    const w = track(mount(HomeFeed, { props: { recents: [], recentPlaylists: [], userPlaylists: libs } }))
    expect(w.text()).toContain('常听歌单')
    expect(w.findAll('.grid-card')).toHaveLength(8)
    expect(w.text()).not.toContain('分享壳')
  })

  it('歌单货架：recentPlaylists 快照经 userPlaylists 活副本富化（改名/曲数实时同步）', () => {
    const w = track(mount(HomeFeed, {
      props: {
        recents: [],
        recentPlaylists: [{ id: 'pl_1', name: '旧名', trackCount: 3, coverImgUrl: '' }],
        userPlaylists: [{ id: 'pl_1', name: '新名', trackCount: 9, coverImgUrl: '' }],
      },
    }))
    expect(w.find('.grid-card-name').text()).toBe('新名')
    expect(w.find('.grid-card-meta').text()).toBe('9 首')
  })

  it('歌单货架门控：≥768 收起（dock/rail 侧栏在场，信息完全重复），窄视口保留', () => {
    const pls = [{ id: 'pl_1', name: '歌单一', trackCount: 5 }]
    const props = { recents: [], recentPlaylists: pls, userPlaylists: pls }
    withViewport(true, () => {
      const w = track(mount(HomeFeed, { props }))
      expect(w.text()).not.toContain('常听歌单')
      expect(w.findAll('.grid-card')).toHaveLength(0)
      w.unmount()
    })
    withViewport(false, () => {
      const w2 = track(mount(HomeFeed, { props }))
      expect(w2.text()).toContain('常听歌单')
      expect(w2.findAll('.grid-card')).toHaveLength(1)
      // 窄视口货架可见 → 页面非空，不亮空态
      expect(w2.find('.home-state').exists()).toBe(false)
    })
  })

  it('空态以实际可见内容为准：宽视口 + 空 recents + 库有歌单（货架收起）仍渲 .home-state', () => {
    const props = { recents: [], recentPlaylists: [], userPlaylists: [{ id: 'pl_1', name: '歌单一', trackCount: 5 }] }
    withViewport(true, () => {
      const w = track(mount(HomeFeed, { props }))
      // 货架被宽视口门控收起 → 主区实际空白，空态文案须出现（否则整页只剩页脚）
      expect(w.find('.home-state').exists()).toBe(true)
      expect(w.find('.home-state').text()).toContain('还没有播放记录')
      w.unmount()
    })
  })

  it('歌单货架：历史里查不到活副本（已删除）的歌单不上架', () => {
    const w = track(mount(HomeFeed, {
      props: {
        recents: [],
        recentPlaylists: [
          { id: 'pl_gone', name: '已删歌单', trackCount: 3 },
          { id: 'pl_live', name: '旧快照名', trackCount: 1 },
        ],
        userPlaylists: [{ id: 'pl_live', name: '活歌单', trackCount: 2 }],
      },
    }))
    expect(w.findAll('.grid-card-name').map(n => n.text())).toEqual(['活歌单'])
    expect(w.text()).not.toContain('已删歌单')
  })

  it('歌单货架：历史全失效时回退库前 8 项（货架不因历史失效而消失）', () => {
    const libs = [
      { id: 'single_song_1', name: '分享壳', trackCount: 1 },
      ...Array.from({ length: 10 }, (_, i) => ({ id: `pl_${i}`, name: `歌单${i}`, trackCount: i + 1 })),
    ]
    const w = track(mount(HomeFeed, {
      props: {
        recents: [],
        recentPlaylists: [{ id: 'pl_gone', name: '已删歌单', trackCount: 3 }],
        userPlaylists: libs,
      },
    }))
    const names = w.findAll('.grid-card-name').map(n => n.text())
    expect(names).toEqual(Array.from({ length: 8 }, (_, i) => `歌单${i}`))
    expect(w.text()).not.toContain('已删歌单')
    expect(w.text()).not.toContain('分享壳')
  })

  it('专辑卡 meta 诚实（歌手 · 含《来源曲》），货架封面 alt 全空', () => {
    const w = track(mount(HomeFeed, { props: { recents: RECENTS, recentPlaylists: [] } }))
    const metas = w.findAll('.grid-card .grid-card-meta').map(n => n.text())
    expect(metas).toEqual(['艺人A · 含《真曲》', '艺 · 含《曲》'])
    const imgs = w.findAll('.grid-card-cover img')
    expect(imgs.length).toBeGreaterThan(0)
    for (const img of imgs) expect(img.attributes('alt')).toBe('')
  })

  it('专辑卡点击时懒聚合同键曲目（recents+userPlaylists，recents 先库曲后）：≥2 首给专辑队列，仅 1 首回退 recents', async () => {
    // 聚合不在渲染期——recentAlbums 只扫 recents 产 {key,name,picUrl,artist,song}，
    // 同键曲目池点击时现算（playAlbum 懒聚合，渲染路径零歌单库扫描）
    const sameAlbum = { id: 77, name: '同专二曲', ar: [{ name: '艺人A' }], al: { id: 42, name: '真专辑' } }
    const w = track(mount(HomeFeed, {
      props: {
        recents: [RECENTS[0]],
        recentPlaylists: [],
        userPlaylists: [{ id: 'pl_1', name: '库单', trackCount: 1, tracks: [sameAlbum] }],
      },
    }))
    const card = w.findAll('.grid-card').find(c => c.find('.grid-card-name').text() === '真专辑')
    await card.trigger('click')
    expect(w.emitted('play-song')[0][0].id).toBe(1)
    expect(w.emitted('play-song')[0][1].map(s => s.id)).toEqual([1, 77]) // recents 先扫，库曲后补

    // 库里只有同 id 重复曲：String(id) 去重后仍单曲 → 队列回退全量 recents 保连播
    const w2 = track(mount(HomeFeed, {
      props: {
        recents: [RECENTS[0]],
        recentPlaylists: [],
        userPlaylists: [{ id: 'pl_2', name: '库单', trackCount: 1, tracks: [RECENTS[0]] }],
      },
    }))
    const card2 = w2.findAll('.grid-card').find(c => c.find('.grid-card-name').text() === '真专辑')
    await card2.trigger('click')
    expect(w2.emitted('play-song')[0][1]).toEqual([RECENTS[0]])
  })

  it('专辑卡补 .grid-card-play 悬停键（与歌单卡对称）：aria-label 具名、@click.stop 只发一次 play-song', async () => {
    const w = track(mount(HomeFeed, { props: { recents: RECENTS, recentPlaylists: [] } }))
    const card = w.findAll('.grid-card').find(c => c.find('.grid-card-name').text() === '真专辑')
    const btn = card.find('.grid-card-play')
    expect(btn.exists()).toBe(true)
    expect(btn.attributes('type')).toBe('button')
    expect(btn.attributes('aria-label')).toBe('播放专辑 真专辑')
    await btn.trigger('click')
    // .stop 隔离冒泡——卡壳 @click 也是 playAlbum，不双发
    expect(w.emitted('play-song')).toHaveLength(1)
    expect(w.emitted('play-song')[0][0].id).toBe(RECENTS[0].id)
    // 懒聚合仅命中 1 首 → 队列回退全量 recents 保连播
    expect(w.emitted('play-song')[0][1]).toEqual(RECENTS)
  })

  it('播放态高亮：命中行/卡挂 --playing + aria-current + .grid-card-badge', () => {
    // hero 不入网格：把在播曲（id 1，真专辑成员）排到 recents[1]，使其落在网格首行
    const recents = [RECENTS[1], RECENTS[0], ...RECENTS.slice(2)]
    const w = track(mount(HomeFeed, {
      props: {
        recents,
        // 历史条目须有库中活副本才上架（已删除的不上架）
        recentPlaylists: [{ id: 'pl_9', name: '在播单', trackCount: 4 }],
        userPlaylists: [{ id: 'pl_9', name: '在播单', trackCount: 4 }],
        currentSongId: 1,
        playingPlaylistId: 'pl_9',
      },
    }))
    const rows = w.findAll('.home-songrow')
    expect(rows[0].find('.home-songrow-name').text()).toBe('真曲')
    expect(rows[0].classes()).toContain('home-songrow--playing')
    expect(rows[0].find('.home-songrow-main').attributes('aria-current')).toBe('true')
    expect(rows[1].classes()).not.toContain('home-songrow--playing')
    expect(rows[1].find('.home-songrow-main').attributes('aria-current')).toBeUndefined()
    const plCard = w.findAll('.grid-card').find(c => c.find('.grid-card-name').text() === '在播单')
    expect(plCard.classes()).toContain('grid-card--playing')
    expect(plCard.attributes('aria-current')).toBe('true')
    expect(plCard.find('.grid-card-main').attributes('aria-current')).toBe('true')
    // aria-current 双挂：行壳 + 新激活点（卡名真按钮）同亮
    expect(plCard.find('.grid-card-name-btn').attributes('aria-current')).toBe('true')
    expect(plCard.find('.grid-card-badge').exists()).toBe(true)
    // 专辑卡同律：在播曲专辑键命中（playingAlbumKey 反查在播曲所属专辑）
    const alCard = w.findAll('.grid-card').find(c => c.find('.grid-card-name').text() === '真专辑')
    expect(alCard.classes()).toContain('grid-card--playing')
    expect(alCard.find('.grid-card-badge').exists()).toBe(true)
    const other = w.findAll('.grid-card').find(c => c.find('.grid-card-name').text() === 'QQ真专辑')
    expect(other.classes()).not.toContain('grid-card--playing')
  })

  it('播放态高亮库兜底：在播曲只在歌单库 tracks 里（recents 无此 id），同键专辑卡仍亮', () => {
    // 真场景：歌单内直接点播——在播曲不进 recents。专辑卡靠 recents 里
    // 另一条同键曲（RECENTS[0] al.id=42）先上货架，playingAlbumKey
    // recents 命中不到 → 扫 userPlaylists tracks 反查专辑键
    const libraryOnly = { id: 77, name: '库独曲', ar: [{ name: '艺人A' }], al: { id: 42, name: '真专辑' } }
    const w = track(mount(HomeFeed, {
      props: {
        recents: [RECENTS[0]],
        recentPlaylists: [],
        userPlaylists: [{ id: 'pl_1', name: '库单', tracks: [libraryOnly] }],
        currentSongId: 77,
      },
    }))
    const alCard = w.findAll('.grid-card').find(c => c.find('.grid-card-name').text() === '真专辑')
    expect(alCard.classes()).toContain('grid-card--playing')
    expect(alCard.attributes('aria-current')).toBe('true')
    expect(alCard.find('.grid-card-badge').exists()).toBe(true)
  })

  it('播放态高亮库兜底：在播曲 recents/歌单库双不在 → 无任何专辑卡 --playing', () => {
    const w = track(mount(HomeFeed, {
      props: {
        recents: RECENTS,
        recentPlaylists: [],
        userPlaylists: [{ id: 'pl_1', name: '库单', tracks: [RECENTS[0]] }],
        currentSongId: 'gone_999',
      },
    }))
    // 货架上专辑卡齐在（真专辑/QQ真专辑）+ 库单回退卡——无一亮
    expect(w.findAll('.grid-card').length).toBeGreaterThan(0)
    expect(w.findAll('.grid-card--playing')).toHaveLength(0)
    expect(w.find('.grid-card-badge').exists()).toBe(false)
  })

  it('快捷操作与反嵌套零违规：行尾添加键发 add-to-playlist、卡面 ▶ 发 play-playlist', async () => {
    const w = track(mount(HomeFeed, {
      props: {
        recents: RECENTS,
        recentPlaylists: [{ id: 'pl_1', name: '货架单', trackCount: 2 }],
        userPlaylists: [{ id: 'pl_1', name: '货架单', trackCount: 2 }],
      },
    }))
    expect(w.find('button button').exists()).toBe(false)
    expect(w.find('[role="button"] button').exists()).toBe(false)
    // 主激活区原生 button 点击冒泡到行壳——只发一次 play-song 不死区
    await w.find('.home-songrow-main').trigger('click')
    expect(w.emitted('play-song')).toHaveLength(1)
    // 行尾添加键 @click.stop：只发 add-to-playlist（带触发锚元素），不冒泡成 play-song
    await w.find('.row-add-btn').trigger('click')
    expect(w.emitted('add-to-playlist')).toHaveLength(1)
    expect(w.emitted('add-to-playlist')[0][0].id).toBe(RECENTS[1].id) // 网格首行 = hero 之后一条
    expect(w.emitted('add-to-playlist')[0][1]).toBe(w.find('.row-add-btn').element)
    expect(w.emitted('play-song')).toHaveLength(1)
    // 卡面 ▶ @click.stop：只发 play-playlist，不冒泡成 open
    const card = w.findAll('.grid-card').find(c => c.find('.grid-card-name').text() === '货架单')
    await card.find('.grid-card-play').trigger('click')
    expect(w.emitted('play-playlist')).toHaveLength(1)
    expect(w.emitted('play-playlist')[0][0].id).toBe('pl_1')
    expect(w.emitted('open')).toBeUndefined()
    // .grid-card-main 摘 role/tabindex：键盘激活点收进卡名真按钮
    // .grid-card-name-btn（h3 内嵌 button，原生 Enter/Space→click），
    // .stop 阻冒泡——点名键不再触发外壳 click 双发 open
    const gmain = card.find('.grid-card-main')
    expect(gmain.attributes('role')).toBeUndefined()
    expect(gmain.attributes('tabindex')).toBeUndefined()
    const nameBtn = card.find('.grid-card-name .grid-card-name-btn')
    expect(nameBtn.element.tagName).toBe('BUTTON')
    expect(nameBtn.attributes('type')).toBe('button')
    expect(nameBtn.text()).toBe('货架单')
    await nameBtn.trigger('click')
    expect(w.emitted('open')).toHaveLength(1)
    expect(w.emitted('open')[0][0].id).toBe('pl_1')
  })

  it('货架翻页键 [‹][›]：可滚才显、边界禁态、点击调 scrollBy', async () => {
    const pls = Array.from({ length: 5 }, (_, i) => ({ id: `pl_${i}`, name: `单${i}`, trackCount: i }))
    const w = track(mount(HomeFeed, { props: { recents: [], recentPlaylists: pls, userPlaylists: pls } }))
    // jsdom 默认 0 宽不可滚 → 翻页组不渲
    expect(w.find('.home-shelf-nav').exists()).toBe(false)
    const shelf = w.find('.home-shelf').element
    Object.defineProperty(shelf, 'clientWidth', { value: 360, configurable: true })
    Object.defineProperty(shelf, 'scrollWidth', { value: 900, configurable: true })
    Object.defineProperty(shelf, 'scrollLeft', { value: 0, writable: true, configurable: true })
    shelf.scrollBy = vi.fn()
    window.dispatchEvent(new window.Event('resize'))
    await nextTick()
    expect(w.find('.home-shelf-nav').exists()).toBe(true)
    const [prev, next] = w.findAll('.home-shelf-btn')
    expect(prev.attributes('disabled')).toBeDefined()   // scrollLeft=0 已在左界
    expect(next.attributes('disabled')).toBeUndefined()
    await next.trigger('click')
    expect(shelf.scrollBy).toHaveBeenCalledWith({ left: 360, behavior: 'smooth' })
    // 滚到底（max=900-360=540）：上一页可用、下一页禁
    shelf.scrollLeft = 540
    await w.find('.home-shelf').trigger('scroll')
    expect(prev.attributes('disabled')).toBeUndefined()
    expect(next.attributes('disabled')).toBeDefined()
  })

  it('主页/结果页无英文双语微标签（源钉板：label 摘除 + 中文节题统一升格 16/600）', () => {
    // 中英双语微标签全摘、只留中文名——jsdom 不算样式，结构/字号全走源码钉
    const home = vueSrc('HomeFeed.vue')
    for (const tag of ['>overview<', '>recent<', '>playlists<', '>albums<']) {
      expect(home).not.toContain(tag)
    }
    const grid = vueSrc('PlaylistGrid.vue')
    for (const tag of ['>search results<', '>songs<', '>playlists<']) {
      expect(grid).not.toContain(tag)
    }
    const homeSub = home.match(/\.home-section-sub\s*\{[^}]*\}/)?.[0] ?? ''
    // 首页与结果页节题统一走 --fs-section(16px/600)
    expect(homeSub).toContain('font-size: var(--fs-section, 16px)')
    expect(homeSub).toContain('font-weight: 600')
    const gridSub = grid.match(/\.result-section-sub\s*\{[^}]*\}/)?.[0] ?? ''
    expect(gridSub).toContain('font-size: var(--fs-section, 16px)')
    expect(gridSub).toContain('font-weight: 600')
  })

  it('HomeFeed.vue .home-songrow-cover 去 image-rendering: pixelated（源码断言）', () => {
    const src = vueSrc('HomeFeed.vue')
    const block = src.match(/^\.home-songrow-cover\s*\{[^}]*\}/m)?.[0] ?? ''
    expect(block).not.toContain('pixelated')
    expect(block).not.toContain('image-rendering')
  })

  it('首页去框降噪（源码断言）：区块/单曲行/页脚无发丝线，货架卡去外框，触屏隐翻页键，封面浅墨占位', () => {
    const src = vueSrc('HomeFeed.vue')
    const style = src.slice(src.indexOf('<style'))
    const block = (sel) => style.match(new RegExp(`^${sel.replace(/[.]/g, '\\.')}\\s*\\{[^}]*\\}`, 'm'))?.[0] ?? ''
    for (const sel of ['.home-section', '.home-songrow', '.home-songrow:hover', '.home-foot', '.home-state']) {
      const b = block(sel)
      expect(b, sel).not.toBe('')
      expect(b, sel).not.toMatch(/border(-top)?\s*:/)
    }
    const card = block('.home-feed .home-shelf .grid-card')
    expect(card).toContain('border: 0')
    expect(card).toContain('padding: 0')
    expect(card).toContain('background: transparent')
    expect(style).toMatch(/@media \(hover: none\), \(pointer: coarse\)\s*\{\s*\.home-shelf-nav\s*\{\s*display: none;/)
    for (const sel of ['.home-songrow-cover', '.home-hero-cover', '.home-feed .home-shelf .grid-card-cover']) {
      expect(block(sel), sel).toContain('background: var(--ink-06)')
    }
    // 空标题与 GlitchText 依赖一并撤下
    expect(src).not.toContain('GlitchText')
  })
})

describe('HomeFeed：「接着听」主角区', () => {
  it('recents 空时主角区不渲染', () => {
    const w = track(mount(HomeFeed, { props: { recents: [], recentPlaylists: [] } }))
    expect(w.find('.home-hero').exists()).toBe(false)
    expect(w.text()).not.toContain('接着听')
  })

  it('渲染 recents[0]：h2「接着听」顶层命名 section、封面整面 button 可点、歌名/歌手·来源副行、封面 alt 空', () => {
    const w = track(mount(HomeFeed, { props: { recents: RECENTS, recentPlaylists: [] } }))
    const hero = w.find('section.home-hero')
    expect(hero.exists()).toBe(true)
    const h2 = hero.find('h2')
    expect(h2.text()).toBe('接着听')
    // 节题提到 hero 顶层首元素（从 .home-hero-info 内搬出），aria-labelledby 链不变
    expect(hero.element.firstElementChild).toBe(h2.element)
    expect(hero.attributes('aria-labelledby')).toBe(h2.attributes('id'))
    // 封面整面可点：原生 button 承载主键同动作——aria-label 具名
    // （内部全是 alt 空/ aria-hidden 附层，不给按钮文本名）
    const wrap = hero.find('.home-hero-cover-wrap')
    expect(wrap.element.tagName).toBe('BUTTON')
    expect(wrap.attributes('type')).toBe('button')
    expect(wrap.attributes('aria-label')).toBe('继续播放')
    // 徽标/悬停 cue 是 aria-hidden 附层（cue 复用 .grid-card-play 显隐链）
    const cue = wrap.find('.grid-card-play.home-hero-cover-cue')
    expect(cue.exists()).toBe(true)
    expect(cue.attributes('aria-hidden')).toBe('true')
    expect(hero.find('.home-hero-name').text()).toBe('真曲')
    expect(hero.find('.home-hero-sub').text()).toBe('艺人A · 网易云')
    const img = wrap.find('img.home-hero-cover')
    expect(img.exists()).toBe(true)
    expect(img.attributes('alt')).toBe('')
    // baseCover 吃 songCoverUrl 原档而非 songThumbUrl 降档链：src 经
    // /img-proxy?url= 编码包装时 126 域名片段在编码串内仍明文可见；
    // songThumbUrl 会给 126 加 ?param= 缩放键——代理形下编码成
    // param%3D，两种形态双侧钉死（RECENTS[0] 是 126 域曲）
    expect(img.attributes('src')).toContain('p1.music.126.net')
    expect(img.attributes('src')).not.toContain('param=')
    expect(img.attributes('src')).not.toContain('param%3D')
    // 主角区不吃 .grid-card / .home-songrow 类——不污染货架与行网格计数
    expect(hero.find('.grid-card').exists()).toBe(false)
    expect(hero.find('.home-songrow').exists()).toBe(false)
  })

  it('封面 @error 落图标兜底（h: 前缀键）', async () => {
    const w = track(mount(HomeFeed, { props: { recents: RECENTS, recentPlaylists: [] } }))
    await w.find('img.home-hero-cover').trigger('error')
    expect(w.find('.home-hero-fb').exists()).toBe(true)
    // hero 不入行网格；行网格封面不受牵连（簿记键分域）
    const rows = w.findAll('.home-songrow')
    expect(rows.map(r => r.find('.home-songrow-name').text())).not.toContain(RECENTS[0].name)
    expect(rows[0].find('img.home-songrow-cover').exists()).toBe(true)
  })

  it('非当前曲：主键「继续播放」emit play-song(hero, recents)；封面键同动作（单源 onHeroPrimary）', async () => {
    const w = track(mount(HomeFeed, { props: { recents: RECENTS, recentPlaylists: [], currentSongId: 'other', isPlaying: true } }))
    const btn = w.find('.home-hero-primary')
    expect(btn.text()).toContain('继续播放')
    // 封面键 aria-label 钉实值——与主键同文案单源（heroPrimaryText）
    const wrap = w.find('.home-hero-cover-wrap')
    expect(wrap.attributes('aria-label')).toBe('继续播放')
    await btn.trigger('click')
    expect(w.emitted('play-song')).toHaveLength(1)
    expect(w.emitted('play-song')[0][0]).toEqual(RECENTS[0]) // props 经响应式代理，比值不比引用
    expect(w.emitted('play-song')[0][1]).toEqual(RECENTS)
    expect(w.emitted('open-watch')).toBeUndefined()
    expect(w.emitted('resume-watch')).toBeUndefined()
    // 封面键与主键走同一 onHeroPrimary 单源——再点封面补发同语义 play-song
    await wrap.trigger('click')
    expect(w.emitted('play-song')).toHaveLength(2)
    expect(w.emitted('play-song')[1][0]).toEqual(RECENTS[0])
    expect(w.emitted('play-song')[1][1]).toEqual(RECENTS)
  })

  it('hero 正是当前曲且在播：主键切「打开播放页」只 emit open-watch（不重播、不续播）', async () => {
    // 数值 id 与串 currentSongId 同判（isSongPlaying 归一 String）
    const w = track(mount(HomeFeed, { props: { recents: RECENTS, recentPlaylists: [], currentSongId: '1', isPlaying: true } }))
    const btn = w.find('.home-hero-primary')
    expect(btn.text()).toContain('打开播放页')
    expect(btn.text()).not.toContain('继续播放')
    await btn.trigger('click')
    expect(w.emitted('open-watch')).toHaveLength(1)
    expect(w.emitted('play-song')).toBeUndefined()
    expect(w.emitted('resume-watch')).toBeUndefined()
    // 「播放中」徽标在场但对 SR 隐身——不抢封面键语义
    const badge = w.find('.home-hero .grid-card-badge')
    expect(badge.exists()).toBe(true)
    expect(badge.attributes('aria-hidden')).toBe('true')
    // 封面键 = 主键同动作第二分支：在播态点封面同发 open-watch（不重播）
    await w.find('.home-hero-cover-wrap').trigger('click')
    expect(w.emitted('open-watch')).toHaveLength(2)
    expect(w.emitted('play-song')).toBeUndefined()
    expect(w.emitted('resume-watch')).toBeUndefined()
  })

  it('hero 是当前曲但暂停：主键「继续播放」只 emit resume-watch（不重播、不重置队列）', async () => {
    const w = track(mount(HomeFeed, { props: { recents: RECENTS, recentPlaylists: [], currentSongId: 1, isPlaying: false } }))
    const btn = w.find('.home-hero-primary')
    expect(btn.text()).toContain('继续播放')
    expect(btn.text()).not.toContain('打开播放页')
    await btn.trigger('click')
    expect(w.emitted('resume-watch')).toHaveLength(1)
    expect(w.emitted('play-song')).toBeUndefined()
    expect(w.emitted('open-watch')).toBeUndefined()
    // 在播态翻转：同一实例主键随 isPlaying 切回「打开播放页」
    await w.setProps({ isPlaying: true })
    expect(w.find('.home-hero-primary').text()).toContain('打开播放页')
  })

  it('源钉：≤640.98 移动档 .home-hero-cover-wrap 显式覆写 120（主角区体量不随屏缩倒挂）', () => {
    const src = vueSrc('HomeFeed.vue')
    // 同文件有两个 640.98 媒体块（hero 档与 .home-songs 横滑档）——逐个
    // 取块内规则锁定含覆写的那块；尺寸档已全挪 wrap（img/fb 恒 100% 填格），
    // 覆写值与基规则同为 120、裸搜 120px 无区分度——钉的是「该媒体块内存在
    // 此覆写规则且宽高 120」的结构断言
    const tiers = [...src.matchAll(/@media \(max-width: 640\.98px\)\s*\{((?:[^{}]|\{[^}]*\})*)\}/g)].map(m => m[1])
    const heroTier = tiers.find(t => t.includes('.home-hero-cover-wrap')) ?? ''
    const wrap = heroTier.match(/\.home-hero-cover-wrap\s*\{[^}]*\}/)?.[0] ?? ''
    expect(wrap).not.toBe('')
    expect(wrap).toContain('width: 120px')
    expect(wrap).toContain('height: 120px')
  })
})

describe('HomeFeed：「接着听｜最近单曲」双栏容器查询 + 「更多」展开', () => {
  it('源钉板：容器阈值 960 / 左竖卡右双列 2×5 / n+11 隐藏 / 列宽变量 240·260 / 病根规则不复活 / 货架卡 200', () => {
    const src = vueSrc('HomeFeed.vue')
    // 阈值走容器轴（.app-main container-type:inline-size 在 style.css 登记）
    expect(src).toContain('@container (min-width: 960px)')
    // 结构性提取：@container 块 → 规则表（完整选择器串 → 声明体）。容器块内
    // 规则均无再嵌套，一层 {…} 展开即得——比裸搜字符串准（-wrap/-btn 这类
    // 前缀兄弟选择器、:not() 限定规则都靠整键区分，不会误中）。先剥 /* */
    // 注释——行内注释紧邻选择器会被并进键串
    const container = src.match(/@container \(min-width: 960px\)\s*\{((?:[^{}]|\{[^}]*\})*)\}/)?.[1] ?? ''
    expect(container).not.toBe('')
    const body = container.replace(/\/\*[\s\S]*?\*\//g, '')
    const rules = new Map()
    for (const m of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      rules.set(m[1].trim(), (rules.get(m[1].trim()) ?? '') + m[2])
    }
    // 左栏定宽 + 右栏余宽（列宽/栏距走变量，≥1600 视口升档），不再 5fr:7fr
    const topgrid = rules.get('.home-topgrid') ?? ''
    expect(topgrid).toContain('grid-template-columns: var(--hero-col-w, 240px) minmax(0, 1fr)')
    expect(topgrid).toContain('column-gap: var(--hero-col-gap, 44px)')
    // 竖卡黑胶台（仅非孤 hero）：flex 列、封面 1:1 吃满栏宽、双行歌名 20px、
    // 主键满宽；孤 hero 保持横排画报占满行（封面 200 / info 560 / hero 档字号）
    const heroCol = rules.get('.home-topgrid .home-hero:not(:only-child)') ?? ''
    expect(heroCol).toContain('display: flex')
    expect(heroCol).toContain('flex-direction: column')
    const heroWrap = rules.get('.home-topgrid .home-hero:not(:only-child) .home-hero-cover-wrap') ?? ''
    expect(heroWrap).toContain('aspect-ratio: 1')
    const heroName = rules.get('.home-topgrid .home-hero:not(:only-child) .home-hero-name') ?? ''
    expect(heroName).toContain('font-size: 18px')
    expect(heroName).toContain('white-space: nowrap')
    expect(heroName).toContain('text-overflow: ellipsis')
    const heroPrimary = rules.get('.home-topgrid .home-hero:not(:only-child) .home-hero-primary') ?? ''
    expect(heroPrimary).toContain('width: 100%')
    expect(rules.get('.home-topgrid > .home-hero:only-child')).toContain('grid-column: 1 / -1')
    expect(rules.get('.home-topgrid > .home-hero:only-child .home-hero-cover-wrap')).toContain('width: 200px')
    expect(rules.get('.home-topgrid > .home-hero:only-child .home-hero-info')).toContain('max-width: 560px')
    expect(rules.get('.home-topgrid > .home-hero:only-child .home-hero-name')).toContain('font-size: var(--fs-hero, 28px)')
    // 右栏 2 列舒展网格默认 10 首（2×5）——n+11 隐藏钉在 :not(--open) 限定规则内
    const homeSongs = rules.get('.home-topgrid .home-songs') ?? ''
    expect(homeSongs).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))')
    expect(homeSongs).toContain('align-content: start')
    expect(rules.get('.home-topgrid:not(.home-topgrid--open) .home-songrow:nth-child(n+11)')).toContain('display: none')
    expect(src).not.toContain('nth-child(n+7)')
    // 「更多」键：基档恒藏（.home-section-actions 限定抬权压全局
    // .ink-btn{display:inline-flex} 的同特异度拼序）、双栏档翻 inline-flex；
    // .home-more-wrap 包裹层整块拆除
    const moreBase = src.match(/\.home-section-actions \.home-more-btn\s*\{[^}]*\}/)?.[0] ?? ''
    expect(moreBase).toContain('display: none')
    expect(rules.get('.home-topgrid .home-more-btn')).toContain('display: inline-flex')
    expect(src).not.toContain('home-more-wrap')
    // 病根反向钉：旧双栏对齐链（hero 撑高+封面顶吸+info 撑满+按钮
    // margin-top:auto 钉底 / 右栏 flex 列 space-between 摊行隙）不复活——
    // 裸规则整键缺席（新实现只在 :not(:only-child)/:only-child 限定下出现）
    for (const sel of ['.home-topgrid .home-hero-info', '.home-topgrid .home-hero-actions', '.home-hero-name', '.home-hero-cover', '.home-more-wrap']) {
      expect(rules.has(sel), sel).toBe(false)
    }
    const heroBare = rules.get('.home-topgrid .home-hero') ?? ''
    expect(heroBare).not.toContain('align-self')
    expect(heroBare).not.toContain('align-items')
    const secBare = rules.get('.home-topgrid .home-section') ?? ''
    expect(secBare).not.toContain('display: flex')
    expect(secBare).not.toContain('align-self')
    expect(homeSongs).not.toContain('display: flex')
    expect(homeSongs).not.toContain('justify-content')
    expect(body).not.toContain('margin-top: auto')
    expect(body).not.toContain('space-between')
    expect(body).not.toContain('flex: 1')
    // ≥1600 视口升档走列宽变量（封面不再直写 280）——视口轴非容器轴
    expect(src).toContain('@media (min-width: 1600px)')
    const wide = src.match(/@media \(min-width: 1600px\)\s*\{((?:[^{}]|\{[^}]*\})*)\}/)?.[1] ?? ''
    expect(wide).toContain('--hero-col-w: 260px')
    expect(wide).toContain('font-size: 20px')
    expect(src).not.toContain('width: 280px')
    // 货架卡 ≥641 档 160→200
    expect(src).toContain('grid-auto-columns: 200px')
  })

  it('DOM 断言：网格全量挂载无展示帽（CSS 隐藏不改 DOM），「更多」翻 home-topgrid--open', async () => {
    // hero + 15 = 16 条 → visibleRecents = slice(1) 全量 15 行，无帽不截
    // （历史池上限 20 由上游 useHomeFeed 管）
    const MANY = Array.from({ length: 16 }, (_, i) => ({
      id: 2000 + i, name: `展开歌${i}`, ar: [{ name: '艺人' }],
      al: { name: `展开歌${i}` }, // al.name==歌名 → 不入专辑架，断言面隔离在双栏件
    }))
    const w = track(mount(HomeFeed, { props: { recents: MANY, recentPlaylists: [] } }))
    const grid = w.find('.home-topgrid')
    expect(grid.exists()).toBe(true)
    expect(grid.classes()).not.toContain('home-topgrid--open')
    // 行数显隐归 CSS 容器阈值——DOM 恒渲全部剩余行不截
    expect(w.findAll('.home-songrow')).toHaveLength(15)
    const btn = w.find('.home-more-btn')
    expect(btn.exists()).toBe(true)
    expect(btn.text()).toBe('更多')
    await btn.trigger('click')
    expect(w.find('.home-topgrid').classes()).toContain('home-topgrid--open')
    expect(w.find('.home-more-btn').text()).toBe('收起')
    await w.find('.home-more-btn').trigger('click')
    expect(w.find('.home-topgrid').classes()).not.toContain('home-topgrid--open')
    expect(w.find('.home-more-btn').text()).toBe('更多')
  })

  it('「更多」展开态随 scroll-mem 落会话：离场重挂初始即 open（setup 期读回，不闪收起）', async () => {
    // onBeforeUnmount 写 {top, recentsOpen}、setup 首渲前读回——重挂的
    // 初始 class 就带 open，不是挂载后再翻。14 条 → 网格 13 行越 >12 门，
    // 「更多」键在场可点
    const MANY = Array.from({ length: 14 }, (_, i) => ({
      id: 4000 + i, name: `记忆歌${i}`, ar: [{ name: '艺人' }],
      al: { name: `记忆歌${i}` }, // al.name==歌名 → 不入专辑架，断言面隔离在双栏件
    }))
    const props = { recents: MANY, recentPlaylists: [] }
    const w1 = track(mount(HomeFeed, { props }))
    await w1.find('.home-more-btn').trigger('click')
    expect(w1.find('.home-topgrid').classes()).toContain('home-topgrid--open')
    w1.unmount()
    const w2 = track(mount(HomeFeed, { props }))
    expect(w2.find('.home-topgrid').classes()).toContain('home-topgrid--open')
    expect(w2.find('.home-more-btn').text()).toBe('收起')
  })

  it('可见 ≤10 条时无「更多」键，第 11 行越门出键（v-if=visibleRecents.length>10 边界）', () => {
    const mk = (n) => Array.from({ length: n }, (_, i) => ({
      id: 3000 + i, name: `歌${i}`, ar: [{ name: '艺人' }],
      al: { name: `歌${i}` },
    }))
    // hero 占 1 → 11 条 recents 网格恰 10 行：不越 >10 门无键
    const w = track(mount(HomeFeed, { props: { recents: mk(11), recentPlaylists: [] } }))
    expect(w.findAll('.home-songrow')).toHaveLength(10)
    expect(w.find('.home-more-btn').exists()).toBe(false)
    // 包裹层仍在（hero 存在即渲）但无 open 类
    expect(w.find('.home-topgrid').exists()).toBe(true)
    expect(w.find('.home-topgrid').classes()).not.toContain('home-topgrid--open')
    w.unmount()
    // 12 条 → 11 行：第 11 行越门出键
    const w2 = track(mount(HomeFeed, { props: { recents: mk(12), recentPlaylists: [] } }))
    expect(w2.findAll('.home-songrow')).toHaveLength(11)
    expect(w2.find('.home-more-btn').exists()).toBe(true)
    expect(w2.find('.home-more-btn').text()).toBe('更多')
  })

  it('钉板：孤 hero 信息列 560 帽（F5）/ 节题 h2 语义（F6）/ hero 封面走 HD 链（F8）', () => {
    const src = vueSrc('HomeFeed.vue')
    // F5：仅 1 条历史（hero 有、网格空）时 hero 占满整行，信息列松绑 480→560
    expect(src).toContain('home-hero:only-child .home-hero-info')
    expect(src).toContain('max-width: 560px')
    expect(src).not.toContain('max-width: 720px')
    // F8：主角位封面接舞台位 HD 链——useStageCover 接线 + 模板吃 heroCoverSrc
    // （songThumbUrl(hero, 560) 的 mq 降档是 38px 行位口径，240~260px 展示位必虚）
    expect(src).toContain('useStageCover(() => props.recents[0]')
    expect(src).toContain('httpsCover(heroCoverSrc)')
    expect(src).toContain('coverOk(`h:${hero.id}`, heroCoverSrc)')
    expect(src).not.toContain('songThumbUrl(hero, 560)')
    // 行网格 96 档缩略仍走 songThumbUrl(song, 96)——防 hero 改造误伤缩略路径
    expect(src).toContain('songThumbUrl(song, 96)')
    // F6：节题是 h2 语义标签（span 升格）——任一节题采样即可
    const w = track(mount(HomeFeed, { props: { recents: RECENTS, recentPlaylists: [] } }))
    expect(w.find('.home-section-sub').element.tagName).toBe('H2')
  })
})

describe('HomeFeed：hero 封面舞台位 HD 链（useStageCover 实探升档）', () => {
  // FakeImage 桩复用 cover-url.spec.mjs 形制：set src 按 URL 内档名明文
  // （encodeURIComponent 不编字母数字）includes 结算 onload/onerror。恢复
  // 手动做而不调 vi.unstubAllGlobals——那会连带摘掉文件头给
  // RemoteController 挂载面用的 WebSocket 桩
  const realImage = globalThis.Image
  const installFakeImage = (deadGrades = []) => {
    vi.stubGlobal('Image', class {
      set src(v) {
        queueMicrotask(() => {
          if (deadGrades.some(g => v.includes(g))) this.onerror?.()
          else this.onload?.()
        })
      }
    })
  }
  afterEach(() => { globalThis.Image = realImage })

  // yt 曲夹具：al.name==歌名 → 伪专辑不上架，断言面隔离在 hero
  const ytHero = (vid, grade = 'hq') => ({
    id: `yt_${vid}`, name: `yt曲${vid}`, ar: [{ name: 'UP' }],
    youtube: { videoId: vid },
    al: { name: `yt曲${vid}`, picUrl: `https://i.ytimg.com/vi/${vid}/${grade}default.jpg` },
  })

  it('yt hero：首帧铺 proxied 原档占位，实探落地顶替 maxres——同一 <img> 不换 DOM、fb 不闪', async () => {
    installFakeImage([])
    const w = track(mount(HomeFeed, { props: { recents: [ytHero('hrmax00001')], recentPlaylists: [] } }))
    const img = () => w.find('img.home-hero-cover')
    // T0 占位即 songCoverUrl 原档（hqdefault）——不再是 mqdefault 行位降档
    expect(img().attributes('src')).toContain('img-proxy?url=')
    expect(img().attributes('src')).toContain('hqdefault')
    const el = img().element
    await flushPromises()
    // T1 实探落地：maxres 档顶替——同元素仅 patch src，无 fallback 闪帧
    expect(img().element).toBe(el)
    expect(img().attributes('src')).toContain('maxresdefault')
    expect(w.find('.home-hero-fb').exists()).toBe(false)
  })

  it('yt hero：maxres/sd 实探全灭 → 回落恒在档 hqdefault（不落 fallback）', async () => {
    installFakeImage(['maxresdefault', 'sddefault'])
    const w = track(mount(HomeFeed, { props: { recents: [ytHero('hrhq000002')], recentPlaylists: [] } }))
    await flushPromises()
    const src = w.find('img.home-hero-cover').attributes('src')
    expect(src).toContain('hqdefault')
    expect(src).not.toContain('maxresdefault')
    expect(w.find('.home-hero-fb').exists()).toBe(false)
  })

  it('yt hero：@error 落 fb（簿记 h:id 指纹）；同 id 换封面 URL 指纹自愈回渲、同 URL 不回渲', async () => {
    installFakeImage([])
    const song = ytHero('hrheal0003')
    const w = track(mount(HomeFeed, { props: { recents: [song], recentPlaylists: [] } }))
    await flushPromises()   // 待 maxres 顶替后裂——簿记的是 HD 档实值 src
    await w.find('img.home-hero-cover').trigger('error')
    expect(w.find('.home-hero-fb').exists()).toBe(true)
    // 同 URL 重喂不回渲（指纹命中，不重发必死请求）
    await w.setProps({ recents: [{ ...song }] })
    expect(w.find('.home-hero-fb').exists()).toBe(true)
    // 同 id 换封面源（trackOverrides/封面自愈场景）：新 URL≠簿记指纹即放行
    const healed = { ...song, al: { ...song.al, picUrl: 'https://p1.music.126.net/healed.jpg' } }
    await w.setProps({ recents: [healed] })
    await flushPromises()
    const img = w.find('img.home-hero-cover')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toContain('healed.jpg')
  })

  it('yt hero 换曲：先铺新曲 base；旧曲迟到探测被 stale 闸丢弃；簿记键 h:id 隔离', async () => {
    // 手动裁定桩：Image 不自结算，探测结果交测试按序放行——构造「A 探测
    // 在途时切 B」的竞态面
    const pending = []
    vi.stubGlobal('Image', class {
      constructor() { pending.push(this) }
      set src(v) { this._src = v }
    })
    const a = ytHero('hrstalea04')
    const b = ytHero('hrstaleb05')
    const w = track(mount(HomeFeed, { props: { recents: [a], recentPlaylists: [] } }))
    await nextTick()
    expect(pending).toHaveLength(1)               // A 的 maxres 探测在途
    // A 曲簿记：裂图键 h:yt_hrstalea04 落账 → fb
    await w.find('img.home-hero-cover').trigger('error')
    expect(w.find('.home-hero-fb').exists()).toBe(true)
    // 换 hero → B 是全新簿记键，A 的裂图不连坐；先铺 B base（hq 档）
    await w.setProps({ recents: [b] })
    await flushPromises()
    const img = () => w.find('img.home-hero-cover')
    expect(img().exists()).toBe(true)
    expect(w.find('.home-hero-fb').exists()).toBe(false)
    expect(img().attributes('src')).toContain('hrstaleb05')
    expect(img().attributes('src')).toContain('hqdefault')
    expect(pending).toHaveLength(2)               // B 的探测已开探
    // A 探测迟到落地——stale 闸丢弃不写：src 仍是 B 的 base
    pending[0].onload?.()
    await flushPromises()
    expect(img().attributes('src')).not.toContain('hrstalea04')
    expect(img().attributes('src')).toContain('hqdefault')
    // B 探测落地 → maxres 顶替
    pending[1].onload?.()
    await flushPromises()
    expect(img().attributes('src')).toContain('hrstaleb05')
    expect(img().attributes('src')).toContain('maxresdefault')
  })
})

/* ═══ Downloads 域 ═══ */
const QUEUE = {
  id: 7, name: '我的歌单队', playlistId: 99, status: 'running',
  completedTasks: 2, totalTasks: 5, failedTasks: 0,
}

describe('Downloads：队列/任务行去内部 id + 文案本地化', () => {
  it('DQL meta 无 #id/歌单 pid；progressbar aria-label 具名', () => {
    const w = track(mount(DownloadQueueList, { props: { queues: [QUEUE], selectedQueueId: 7 } }))
    const meta = w.find('.dql-meta').text()
    expect(meta).toContain('2/5 首 · 40%')
    expect(meta).not.toContain('#')
    expect(meta).not.toContain('歌单')
    expect(w.find('[role="progressbar"]').attributes('aria-label')).toBe('「我的歌单队」下载进度')
    expect(w.find('.dql-sub').text()).toBe('选择一个队列查看任务详情喵~')
  })

  it('DTL：无「队列 #id」chip；文案去「左侧」', () => {
    const w = track(mount(DownloadTaskList, {
      props: { selectedQueue: QUEUE, tasks: [], standaloneTasks: [] },
    }))
    expect(w.find('.dtl-count').exists()).toBe(false)
    expect(w.find('.dtl-sub').text()).toContain('我的歌单队')
    expect(w.text()).not.toContain('左侧')
    w.unmount()
    const w2 = track(mount(DownloadTaskList, {
      props: { selectedQueue: null, tasks: [], standaloneTasks: [] },
    }))
    expect(w2.find('.dtl-sub').text()).toBe('选择一个队列查看任务详情喵~')
    expect(w2.find('.dtl-empty-title').text()).toBe('先挑一个下载队列喵')
  })

  it('DTR：无 .dtr-id/.dtr-done；err-tag「失败原因」；名=h3；封面 @error 兜底', async () => {
    const mkTask = (over) => ({
      id: 5, songName: '歌甲', artist: '艺人', coverUrl: 'https://p1.music.126.net/c.jpg',
      status: 'completed', downloadAudio: true, downloadVideo: false,
      downloadLyrics: false, downloadCover: true, progress: 100, retryCount: 0, ...over,
    })
    const w = track(mount(DownloadTaskRow, { props: { task: mkTask() } }))
    expect(w.find('.dtr-id').exists()).toBe(false)
    expect(w.find('.dtr-done').exists()).toBe(false)
    expect(w.find('h3.dtr-name').exists()).toBe(true)
    // 封面裂图 → 占位格
    await w.find('img.dtr-cover-img').trigger('error')
    expect(w.find('.dtr-cover-fb').exists()).toBe(true)

    const wErr = track(mount(DownloadTaskRow, {
      props: { task: mkTask({ id: 6, status: 'failed', errorMessage: '网络超时', progress: 30 }) },
    }))
    expect(wErr.find('.dtr-err-tag').text()).toBe('失败原因')
    expect(wErr.find('.dtr-err-line').text()).toContain('网络超时')
  })

  it('DownloadsPanel <xl 选中队列后任务列滚入视野', async () => {
    const siv = vi.fn()
    const origMM = window.matchMedia
    const realSiv = Element.prototype.scrollIntoView
    window.matchMedia = (q) => ({
      matches: String(q).includes('1279.98'),
      addEventListener() {}, removeEventListener() {},
    })
    Element.prototype.scrollIntoView = siv
    try {
      const w = track(mount(DownloadsPanel, { props: {} }))
      await nextTick(); await nextTick()
      w.findComponent(DownloadQueueList).vm.$emit('select', QUEUE)
      await nextTick(); await nextTick()
      expect(siv).toHaveBeenCalled()
      // 滚动调用必须落在任务列 div 上（ref=taskColEl）
      const taskCol = w.findAll('.min-h-0.flex.flex-col').at(-1)
      expect(siv.mock.instances.at(-1)).toBe(taskCol.element)
    } finally {
      Element.prototype.scrollIntoView = realSiv
      window.matchMedia = origMM
    }
  })
})

/* ═══ SettingsPanel ═══ */
describe('SettingsPanel：pg-panel 化 + 未配置去重', () => {
  it('三张 section 挂 pg-panel；cookie-state 消失；src--none 戳仍在', async () => {
    settingsApi.get.mockResolvedValue({
      fields: {
        yt_cookie: { set: true, source: 'override', hint: '…尾号42' },
        bili_cookie: { set: false },
      },
      ai: { enabled: false, model: null },
    })
    const w = track(mount(SettingsPanel))
    await flushPromises()
    const cards = w.findAll('section.settings-card')
    expect(cards).toHaveLength(3)
    for (const c of cards) expect(c.classes()).toContain('pg-panel')
    expect(w.find('.settings-cookie-state').exists()).toBe(false)
    // 「未配置」唯一戳是 src 徽标；已配置 hint 并入 placeholder
    const srcs = w.findAll('.settings-src')
    expect(srcs.some(s => s.classes().includes('settings-src--none'))).toBe(true)
    const tas = w.findAll('textarea.settings-textarea')
    const ytTa = tas.find(t => t.attributes('placeholder')?.includes('已配置'))
    expect(ytTa?.attributes('placeholder')).toContain('尾号42')
    expect(tas.some(t => t.attributes('placeholder') === '输入以设置')).toBe(true)
  })
})

/* ═══ AuthGate ═══ */
describe('AuthGate：令牌化', () => {
  it('auth-btn 带 ink-btn 类', () => {
    const w = track(mount(AuthGate, { props: {} }))
    const btn = w.find('button.auth-btn')
    expect(btn.exists()).toBe(true)
    expect(btn.classes()).toContain('ink-btn')
  })
  it('auth-card 源码无 Courier New 字族飞地', () => {
    expect(vueSrc('AuthGate.vue')).not.toContain("font-family: 'Courier New'")
    expect(vueSrc('AuthGate.vue')).toContain("font-family: var(--font-body)")
  })
})

/* ═══ RemoteController ═══ */
describe('RemoteController：字族落地 + 逃生链', () => {
  beforeEach(() => { sockets.length = 0 })

  it('.remote-controller pin 住的 --font-body 真正应用（源码断言）', () => {
    const src = vueSrc('RemoteController.vue')
    const block = src.match(/\.remote-controller\s*\{[^}]*\}/s)?.[0] ?? ''
    expect(block).toContain('font-family: var(--font-body)')
  })

  it('rc-exit 常驻：href=origin+pathname（剥 ?mode=controller），断连态也在', async () => {
    const w = track(mount(RemoteController, { props: { wsUrl: 'ws://x/remote?role=controller' } }))
    // 未连接空态下逃生口已渲染
    const exit = w.find('a.rc-exit')
    expect(exit.exists()).toBe(true)
    expect(exit.attributes('href')).toBe(`${window.location.origin}${window.location.pathname}`)
    expect(exit.attributes('aria-label')).toBe('退出遥控模式')
    // 连接后封面裂图 → 占位格
    const ws = sockets.at(-1)
    ws.open()
    ws.recv({ type: 'state_update', payload: { currentSong: { id: 9, name: '歌', al: { picUrl: 'https://i.ytimg.com/vi/x/hqdefault.jpg' }, ar: [] } } })
    await nextTick()
    const img = w.find('img.rc-cover')
    expect(img.exists()).toBe(true)
    await img.trigger('error')
    expect(w.find('.rc-cover-placeholder').exists()).toBe(true)
  })
})

/* ═══ FeedbackHost ═══ */
describe('FeedbackHost：toast 枚举戳本地化', () => {
  it("type='error' 渲「错误」、success 渲「完成」，未知类型原样透出", async () => {
    track(mount(FeedbackHost, { attachTo: document.body }))
    toast('出错了喵', 'error')
    toast('好了', 'success')
    await nextTick()
    const tags = [...document.querySelectorAll('.fb-toast-tag')].map(el => el.textContent)
    expect(tags).toContain('错误:')
    expect(tags).toContain('完成:')
    // 样式类仍走英文枚举——文案与皮肤解耦
    expect(document.querySelector('.fb-toast--error')).not.toBeNull()
  })
})
