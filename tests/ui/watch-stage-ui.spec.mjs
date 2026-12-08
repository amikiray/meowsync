// 播放舞台/底栏域收口用例谱（与 watch-view.spec.mjs 同桩骨架）：
//   - 顶栏 .watch-av 音画分段：出组/双档/radiogroup+aria-checked/即点即切
//   - 视频缓冲衬底 img（alt=""）+ --wait 透明底 + 「缓冲中」读数章，
//     loadeddata 置位后同步退场
//   - 队列行来源徽标 .queue-src 全源覆盖（bv_/yt_/qq_ 对象+裸 id 兜底、
//     file_ 上传、网易云数字 id 也出「网易云」——songSourceTag 展示档），
//     缩略图 @error 记黑换 fallback（403/坏源不再每次重渲染白打请求）
//   - 校准键面方向词：延后 .5s / 提前 .5s（title/aria 口径不变）
//   - BottomPlayer watchOpen 双向键面 + 方向 cue 翻转 + 唯一 open-watch 入口
//   - jsdom 算不出的 CSS 锚（命中带几何/功能字地板线）走源文本钉板
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 组件图依赖桩——挂载不打真服务端（与 watch-view.spec.mjs 同组口径）
vi.mock('../../src/api/music.js', () => ({
  musicApi: {
    searchSongs: vi.fn(async () => []),
    bilibiliStreamUrl: vi.fn(() => 'https://x/bili'),
    youtubeStreamUrl: vi.fn(() => 'https://x/yt'),
  },
  parseLyrics: vi.fn(() => []),
  mergeTranslations: vi.fn((l) => l),
}))
vi.mock('../../src/api/downloads.js', () => ({
  downloadsApi: {
    getSongDownloadStatus: vi.fn(async () => null),
    songFileUrl: vi.fn(() => 'http://api/dl'),
  },
}))
vi.mock('../../src/lib/feedback.js', () => ({ toast: vi.fn() }))

import WatchView from '../../src/components/WatchView.vue'
import BottomPlayer from '../../src/components/BottomPlayer.vue'
import { prefVideoOn } from '../../src/lib/prefs.js'

// jsdom 缺口补丁（同 watch-view.spec.mjs 口径）
if (typeof window !== 'undefined' && !window.matchMedia) {
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
}
if (typeof Element !== 'undefined') {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {}
}

const SONG = { id: 1, name: '歌1', ar: [{ name: '艺人' }], al: { picUrl: '/cover.jpg' }, dt: 200000 }
// YouTube 导入曲：youtube 对象即来源凭据；al.picUrl 用同源相对形——
// proxiedCoverUrl 对非白名单域 fail-closed 回 ''（衬底/缩略图要真 URL）
const YT_SONG = {
  id: 'yt_abcdefghijk', name: 'yt歌', ar: [{ name: 'a' }], al: { picUrl: '/yt.jpg' }, dt: 0,
  youtube: { videoId: 'abcdefghijk', hasVideo: true },
}

const mounted = []
const mountWatch = (props = {}) => {
  const w = mount(WatchView, { attachTo: document.body, props: { currentSong: SONG, tab: 'lyrics', ...props } })
  mounted.push(w)
  return w
}
const mountBottom = (props = {}) => {
  const w = mount(BottomPlayer, { attachTo: document.body, props: { currentSong: SONG, ...props } })
  mounted.push(w)
  return w
}
afterEach(() => {
  while (mounted.length) mounted.pop().unmount()
  document.body.innerHTML = ''
})
beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  prefVideoOn.value = true
})

describe('WatchView：顶栏音画分段', () => {
  it('showAvGroup 真 → 双档分段渲染（radiogroup/radio 互斥语义），aria-checked 报当前态', async () => {
    const w = mountWatch({ currentSong: YT_SONG, tab: 'queue' })
    const seg = w.find('.watch-head .watch-av')
    expect(seg.exists()).toBe(true)
    expect(seg.attributes('role')).toBe('radiogroup')
    const btns = w.findAll('.watch-av-btn')
    expect(btns).toHaveLength(2)
    expect(btns[0].text()).toBe('音频')
    expect(btns[1].text()).toBe('视频')
    expect(btns[0].attributes('role')).toBe('radio')
    expect(btns[1].attributes('role')).toBe('radio')
    expect(btns[0].attributes('aria-checked')).toBe('false')
    expect(btns[1].attributes('aria-checked')).toBe('true')
    // 互斥单选非独立开关——aria-pressed 不再落键面
    expect(btns[0].attributes('aria-pressed')).toBeUndefined()
    expect(btns[1].attributes('aria-pressed')).toBeUndefined()
  })

  it('无视频位曲不出分段；即点即切翻转共享偏好', async () => {
    const w = mountWatch({ tab: 'queue' })
    expect(w.find('.watch-av').exists()).toBe(false)
    const w2 = mountWatch({ currentSong: YT_SONG, tab: 'queue' })
    await w2.findAll('.watch-av-btn')[0].trigger('click')
    expect(prefVideoOn.value).toBe(false)
    await nextTick()
    expect(w2.findAll('.watch-av-btn')[0].attributes('aria-checked')).toBe('true')
  })
})

describe('WatchView：视频缓冲衬底与读数章', () => {
  // mediaVideoActive 需要：videoOn + videoId + dl 探测落地（桩回 null→
  // 在线流位）——等 mediaVideoUrl 落地再断言 DOM
  const mountVideo = async () => {
    const w = mountWatch({ currentSong: YT_SONG, tab: 'queue' })
    await vi.waitFor(() => expect(w.vm.mediaVideoUrl).toBe('https://x/yt'))
    await nextTick()
    return w
  }

  it('衬底 img：alt="" + aria-hidden，视频 --wait 底透明期叠在画面下', async () => {
    const w = await mountVideo()
    const under = w.find('.watch-cover--under')
    expect(under.exists()).toBe(true)
    expect(under.attributes('alt')).toBe('')
    expect(under.attributes('aria-hidden')).toBe('true')
    expect(under.attributes('src')).toBe('/yt.jpg')
    const video = w.find('video.watch-cover--video')
    expect(video.exists()).toBe(true)
    expect(video.classes()).toContain('watch-cover--video--wait') // 首帧未达=缓冲期
    expect(w.find('.watch-buffering').exists()).toBe(true)
    // role=status 是读屏播报锚——缓冲读数是状态语义不是装饰文案
    expect(w.find('.watch-buffering').attributes('role')).toBe('status')
    expect(w.find('.watch-buffering').text()).toContain('视频缓冲中')
  })

  it('loadeddata 置位：--wait 档与读数章同步退场', async () => {
    const w = await mountVideo()
    const video = w.find('video.watch-cover--video')
    await video.trigger('loadeddata')
    await nextTick()
    expect(w.vm.videoReady).toBe(true)
    expect(w.find('video.watch-cover--video').classes()).not.toContain('watch-cover--video--wait')
    expect(w.find('.watch-buffering').exists()).toBe(false)
  })

  it('playing 事件同样置位（流恢复链兜底）；衬底仍在画面下', async () => {
    const w = await mountVideo()
    await w.find('video.watch-cover--video').trigger('playing')
    await nextTick()
    expect(w.vm.videoReady).toBe(true)
    expect(w.find('.watch-cover--under').exists()).toBe(true)
  })

  it('音频态（videoOn=false）不挂视频也不挂衬底', async () => {
    prefVideoOn.value = false
    const w = mountWatch({ currentSong: YT_SONG, tab: 'queue' })
    await nextTick()
    expect(w.find('video').exists()).toBe(false)
    expect(w.find('.watch-cover--under').exists()).toBe(false)
  })
})

describe('WatchView：队列来源徽标与缩略图记黑', () => {
  it('来源徽标全源覆盖：yt 行出「YouTube」，网易云数字行也出「网易云」', async () => {
    const w = mountWatch({ queue: [SONG, YT_SONG], currentSong: SONG, tab: 'queue' })
    await nextTick()
    const badges = w.findAll('.queue-src')
    expect(badges).toHaveLength(2)
    expect(badges.map(b => b.text())).toEqual(['网易云', 'YouTube'])
    // title 只报出处不缀「导入」——网易云原生曲没有导入语义，外源行同口径免双文案
    expect(badges[0].attributes('title')).toBe('来源：网易云')
    expect(badges[1].attributes('title')).toBe('来源：YouTube')
    // 徽标内联在标题行——不抬虚拟行高（行高仍由 .queue-row 56px 样式承担）
    const title = w.findAll('.queue-row-title')[1]
    expect(title.find('.queue-row-title-text').text()).toBe('yt歌')
    expect(title.find('.queue-src').exists()).toBe(true)
  })

  it('bv_/yt_/qq_ 裸 id 历史行（缺 provider 对象）同出徽标——songSourceTag id 兜底', async () => {
    // 与 SongList .song-tag 同一条 songSourceTag 收口：旧持久化行只剩前缀 id
    // 也出徽标（lib 层全矩阵断言见 tests/song.test.mjs）；纯数字行出「网易云」
    const rows = [
      { id: 'bv_BV1xx411c7mD', name: '裸bv', ar: [], al: {}, dt: 0 },
      { id: 'yt_abcdefghijk', name: '裸yt', ar: [], al: {}, dt: 0 },
      { id: 'qq_004abc123def', name: '裸qq', ar: [], al: {}, dt: 0 },
      SONG, // 纯数字网易云 id——展示档归名「网易云」
    ]
    const w = mountWatch({ queue: rows, currentSong: SONG, tab: 'queue' })
    await nextTick()
    expect(w.findAll('.queue-src').map(b => b.text())).toEqual(['B站', 'YouTube', 'QQ音乐', '网易云'])
  })

  it('缩略图 @error 记黑换 fallback 音符壳，alt="" 读屏去重', async () => {
    const w = mountWatch({ queue: [SONG, YT_SONG], currentSong: SONG, tab: 'queue' })
    await nextTick()
    const rows = w.findAll('.queue-row')
    const thumb = rows[0].find('img.watch-queue-thumb')
    expect(thumb.exists()).toBe(true)
    expect(thumb.attributes('alt')).toBe('')
    await thumb.trigger('error')
    await nextTick()
    // 出错行记黑换 fallback 壳；第二行未出错——各行独立记账
    expect(rows[0].find('img.watch-queue-thumb').exists()).toBe(false)
    expect(rows[0].find('.watch-queue-thumb--fallback').exists()).toBe(true)
    expect(rows[1].find('img.watch-queue-thumb').exists()).toBe(true)
  })
})

describe('WatchView：侧栏面板体 --fit 挂载', () => {
  // audit#13：queue/related 面板体贴合短内容（flex-basis:auto 按内容撑高）；
  // lyrics 不挂——35cqh 大垫与跟随滚数学仍要 size 容器满高
  it('三 .watch-side-body 仅 queue/related 带 --fit，lyrics 不带', () => {
    const w = mountWatch({ tab: 'queue' })
    expect(w.findAll('.watch-side-body')).toHaveLength(3) // v-show 三面板常驻
    expect(w.find('#watch-panel-queue').classes()).toContain('watch-side-body--fit')
    expect(w.find('#watch-panel-related').classes()).toContain('watch-side-body--fit')
    expect(w.find('#watch-panel-lyrics').classes()).not.toContain('watch-side-body--fit')
  })
})

describe('WatchView：歌词校准键面方向词', () => {
  it('延后/提前键面带方向词，title/aria 口径不变', () => {
    const w = mountWatch({ lyrics: [{ time: 1, text: '一' }], tab: 'lyrics' })
    const group = w.find('.lyric-tools-group[aria-label="歌词时间校准"]')
    const btns = group.findAll('button')
    expect(btns[0].text()).toBe('延后 .5s')
    expect(btns[0].attributes('title')).toBe('歌词延后 0.5 秒')
    expect(btns[0].attributes('aria-label')).toBe('歌词延后 0.5 秒')
    expect(btns[2].text()).toBe('提前 .5s')
    expect(btns[2].attributes('title')).toBe('歌词提前 0.5 秒')
    expect(btns[2].attributes('aria-label')).toBe('歌词提前 0.5 秒')
  })
})

describe('BottomPlayer：watchOpen 双向键面', () => {
  it('watchOpen=false → 打开播放页 + 向上 cue；true → 收起播放页 + 向下 cue', async () => {
    const w = mountBottom({ watchOpen: false })
    const meta = w.find('.track-meta')
    expect(meta.attributes('title')).toBe('打开播放页')
    expect(meta.attributes('aria-label')).toBe('打开播放页')
    const cue = w.find('.track-open-cue')
    expect(cue.exists()).toBe(true)
    expect(cue.classes()).not.toContain('track-open-cue--open')
    await w.setProps({ watchOpen: true })
    expect(meta.attributes('title')).toBe('收起播放页')
    expect(meta.attributes('aria-label')).toBe('收起播放页')
    expect(w.find('.track-open-cue').classes()).toContain('track-open-cue--open')
  })

  it('track-meta 仍是唯一 open-watch 入口，emit 载荷=queue', async () => {
    const w = mountBottom({ watchOpen: true })
    await w.find('.track-meta').trigger('click')
    expect(w.emitted('open-watch')).toEqual([['queue']])
  })
})

// ── CSS 源文本钉板：jsdom 不计算媒体查询/伪元素，几何与字号锚只能源读 ──
// vitest 侧 import.meta.url 不是 file 形——源钉板按 cwd（仓根）相对读
const readSrc = (name) => readFileSync(resolve(process.cwd(), 'src/components', name), 'utf8')

describe('CSS 源钉板：命中带/字号地板/分段锚', () => {
  it('bp-progress 命中带并入本体：桌面 5px 上探、触屏 3px，::before 退役', () => {
    const css = readSrc('BottomPlayer.vue')
    // 桌面档：盒体上探到 y=-6（轨道仍钉 y=-1）= 9px 命中带，垫层不吃轨道色
    expect(css).toContain('top: -6px')
    expect(css).toContain('padding-top: 5px')
    expect(css).toContain('background-clip: content-box')
    // 触屏档：上探 3px（带 7px）
    const touchBlock = css.match(/@media \(hover: none\)[\s\S]*?bp-progress[\s\S]*?\n\}/)?.[0] || ''
    expect(touchBlock).toContain('top: -4px')
    expect(touchBlock).toContain('padding-top: 3px')
    // 旧 ::before 隐形带退役——命中域=盒体单一事实源
    expect(css).not.toContain('.bp-progress::before')
  })

  it('功能字地板线：三改件无 <11px 字号', () => {
    for (const name of ['LyricPicker.vue', 'BottomPlayer.vue', 'WatchView.vue']) {
      const css = readSrc(name)
      // 小数档也要抓（'10.5px'/'9.8px' 曾从 (?:[0-9]|10)px 的整数码下漏过）
      expect(css.match(/font-size:\s*(?:[0-9](?:\.\d+)?|10(?:\.\d+)?)px/i),
        `${name} 仍有 <11px 功能字`).toBeNull()
    }
  })

  it('WatchView 分段/衬底/徽标锚在位，菜单 radio 组退役', () => {
    const css = readSrc('WatchView.vue')
    expect(css).toContain('.watch-av-btn--on')
    // 分段缩进次控件 28px 档：容器较 .watch-back 32 行高再收，键 24/字 11
    // （触控命中低于 36 主键档是明示的紧凑取舍；不钉玻璃底/描边值）
    const segBlock = css.match(/\.watch-av\s*\{[\s\S]*?\}/)?.[0] || ''
    expect(segBlock).toContain('height: 28px')
    const btnBlock = css.match(/\.watch-av-btn\s*\{[\s\S]*?\}/)?.[0] || ''
    expect(btnBlock).toContain('height: 24px')
    expect(btnBlock).toContain('padding: 0 8px')
    expect(btnBlock).toContain('font-size: 11px')
    expect(css).toContain('.watch-cover--under')
    expect(css).toContain('.watch-cover--video--wait')
    expect(css).toContain('.watch-buffering')
    expect(css).toContain('.queue-src')
    // 旧菜单音画组特件随上移退役
    expect(css).not.toContain('menuitemradio')
    expect(css).not.toContain('.watch-menu-check')
  })

  it('WatchView 4K 几何钉：view 升容器/头行三态宽式/封面 clamp 帽/横轴统一/--fit 规则', () => {
    const css = readSrc('WatchView.vue')
    // #11 view 升定尺寸容器——只认合并双栏块（@supports 回退块选择器同式撞名，
    // 用含 .watch-head 的那枚）；头行 cqh 由此解析到 view 净高
    const merged = [...css.matchAll(
      /@media \(min-width: 901px\), \(max-width: 900\.98px\) and \(max-height: 599\.98px\) \{[\s\S]*?\n\}/g,
    )].map(m => m[0]).find(b => b.includes('.watch-head')) || ''
    const viewBlock = merged.match(/\.watch-view\s*\{[\s\S]*?\}/)?.[0] || ''
    expect(viewBlock).toContain('container-type: size')
    const headBlock = merged.match(/\.watch-head\s*\{[^}]*\}/)?.[0] || ''
    expect(headBlock).toContain('justify-self: center')
    // #11 头行宽=媒体宽三态式：cqh 解析到 view 净高（content-box——view
    // 24 底垫不进口径），≥901 减 120（40 头行+24/56 音垫）、矮窗减 40；
    // 视频态两档同式 -40·16/9——≥901 与矮窗块各一条，计数钉 2
    expect(css).toContain('.watch-head { width: min(100%, calc(100cqh - 120px), clamp(760px, calc((100cqh - 120px) * 0.55), 1200px)); }')
    expect(css).toContain('.watch-head { width: min(100%, calc(100cqh - 40px), clamp(760px, calc((100cqh - 40px) * 0.55), 1200px)); }')
    const videoHeadWidth = '.watch-view--video .watch-head { width: min(100%, calc((100cqh - 40px) * 16 / 9)); }'
    expect(css.split(videoHeadWidth).length - 1).toBe(2)
    // 无 cqh 内核回落：四条公式各前置一行 100%——缺此行 justify-self:center
    // 下 width:auto 会塌成 ~250px 窄簇而非回满宽（回落行是实际回退路径）
    expect(css.match(/\n {2}\.watch-head \{ width: 100%; \}/g)).toHaveLength(2)
    expect(css.match(/\n {2}\.watch-view--video \.watch-head \{ width: 100%; \}/g)).toHaveLength(2)
    // #10 封面帽成地板 + @supports 回退同步（45svh 近似主列 55%）
    expect(css).toContain('width: min(100cqw, 100cqh, clamp(760px, 55cqh, 1200px))')
    expect(css).toContain('width: min(100%, 60svh, clamp(760px, 45svh, 1200px))')
    // #12 音画横轴统一 center——flex-start 全文件零命中；
    // 类名仍在（:not() 垫排除与模板绑定继续消费）
    expect(css).not.toContain('.watch-main--video { align-items: flex-start')
    expect(css).toContain('watch-main--video')
    // #13 贴合变体：flex-basis:auto 按内容撑高 + inline-size 覆盖防
    // size 包容把 flex-basis 塌成 0（lyrics 保 size 不挂此变体）
    const fitBlock = css.match(/\.watch-side-body--fit\s*\{[^}]*\}/)?.[0] || ''
    expect(fitBlock).toContain('flex: 0 1 auto')
    expect(fitBlock).toContain('container-type: inline-size')
  })

  it('App.vue 歌单页 SongList @play-song 走原地播放 playPlaylistSong，不跳转 watch 页', () => {
    const appSrc = readFileSync(resolve(process.cwd(), 'src/App.vue'), 'utf8')
    const songListTag = appSrc.match(/<SongList[\s\S]*?\/>/)?.[0] || ''
    expect(songListTag).toContain('@play-song="playPlaylistSong"')
    expect(songListTag).not.toContain('@play-song="openWatchSong"')
  })
})

describe('WatchView：氛围背景预加载防闪与快切丢弃', () => {
  const OrigImage = globalThis.Image
  let pendingImages

  beforeEach(() => {
    pendingImages = []
    globalThis.Image = class FakeImage {
      constructor() {
        this.complete = false
        this.naturalWidth = 0
        this.onload = null
        this.onerror = null
        this._src = ''
        pendingImages.push(this)
      }
      set src(v) { this._src = v }
      get src() { return this._src }
      decode() { return Promise.resolve() }
    }
  })

  afterEach(() => {
    globalThis.Image = OrigImage
  })

  it('切歌期间保留旧氛围图直至新图解码落地，快切时丢弃过期预载', async () => {
    const SONG_A = { id: 10, name: 'A', ar: [{ name: 'a' }], al: { picUrl: '/a.jpg' }, dt: 1000 }
    const SONG_B = { id: 11, name: 'B', ar: [{ name: 'b' }], al: { picUrl: '/b.jpg' }, dt: 1000 }
    const SONG_C = { id: 12, name: 'C', ar: [{ name: 'c' }], al: { picUrl: '/c.jpg' }, dt: 1000 }
    const w = mountWatch({ currentSong: SONG_A, tab: 'queue' })

    // 首次进入：封面加载完前不渲染未解码图
    expect(w.vm.displayedAmbientUrl).toBe('')
    expect(pendingImages).toHaveLength(1)
    pendingImages[0].onload()
    await Promise.resolve()
    await nextTick()
    expect(w.vm.displayedAmbientUrl).toBe('/a.jpg')

    // 切到 B：未加载完期间仍保留 A（无黑屏闪烁）
    await w.setProps({ currentSong: SONG_B })
    expect(w.vm.displayedAmbientUrl).toBe('/a.jpg')
    expect(pendingImages).toHaveLength(2)

    // B 还没下完又快切到 C
    await w.setProps({ currentSong: SONG_C })
    expect(pendingImages).toHaveLength(3)
    // 过期预载 B 即使迟到触发也不得回写（handler 已摘除 + stale 闸）
    expect(pendingImages[1].onload).toBeNull()
    expect(w.vm.displayedAmbientUrl).toBe('/a.jpg')

    // C 加载解码完成 → 平滑切换到 C
    pendingImages[2].onload()
    await Promise.resolve()
    await nextTick()
    expect(w.vm.displayedAmbientUrl).toBe('/c.jpg')

    // 切到无封面曲 → 清空，触发纯暗背景平滑退场
    await w.setProps({ currentSong: { id: 13, name: 'D', ar: [{ name: 'd' }], al: {}, dt: 1000 } })
    expect(w.vm.displayedAmbientUrl).toBe('')
  })
})
