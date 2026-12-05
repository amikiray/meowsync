// 「手动匹配歌词」钉板（vitest+jsdom）：
//   LyricPicker — 开屏并行拉「外部词源候选 + 现有绑定」（检索喂料与
//                 usePlayer.lyricSearchFeed 同口径）、词源徽标/时长/滚动性/
//                 预览行渲染、选定→POST 绑定→applied+关窗、词源失效 404
//                 「该词源已失效」内联留窗、恢复自动匹配解绑、Esc/遮罩三点
//                 关窗（busy 期失效）、焦点漏窗 Tab 经 window 补网钳回端点、
//                 卸载/重载断在飞请求；.lp-list ARIA 结构——态条/重试行/
//                 候选行恒为 listitem；列表本体不进 live 区，态条内嵌
//                 role=status/alert 粒度播报（busy 期态条独立插入照播）；
//                 失败态 ↑↓ 循环可达 .lp-retry 重试钮；无 id 空态专属文案；
//                 检索条改词重检——title=用户词/artist='' 入池（预填词回车
//                 走自动口径）、幂等闸（比 title+artist 双槽）、在飞重入
//                 掐断前发（候选/读口两腿同闸、旧代迟到不落不盖新代）、
//                 loading 不锁输入、失败态重试复打手动词、
//                 恢复默认回填+重检、分口径空态文案；
//                 手动录入模式——模式链往返草稿保活、{id,lrc} 保存→applied+
//                 关窗、空白键闸/busy 全闸、绑定词底稿预填、400 内联留窗、
//                 entry 态 ↑↓ 不被行导航抢、IME 合成中 Enter/Esc 归输入法、
//                 maxlength 字帽/头行随模式文案/无 id 双闸
//   musicApi 契约 — 真 wrapper 走假 http 层：getManualLyric HTTP 404→null、
//                 pick/set/clear 调用形状与业务码闸（与 api-contract 谱同型，
//                 收本文件避开其文件域）
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'

const { musicApi, toast } = vi.hoisted(() => ({
  musicApi: {
    getLyricCandidates: vi.fn(async () => []),
    getManualLyric: vi.fn(async () => null),
    pickManualLyric: vi.fn(async () => ({})),
    setManualLyric: vi.fn(async () => ({})),
    clearManualLyric: vi.fn(async () => ({})),
  },
  toast: vi.fn(() => 1),
}))
vi.mock('../../src/api/music.js', () => ({ musicApi }))
vi.mock('../../src/lib/feedback.js', () => ({ toast }))
// http 层替身：组件报错文案走 apiErrorMessage；契约用例借 importActual
// 拿到真 musicApi，其 api.* 调用落在这个假 axios 面上
vi.mock('../../src/api/http.js', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  API_BASE_URL: 'http://api.test',
  apiErrorMessage: (e) => e?.response?.data?.message || e?.message || '接口异常',
  downloadTokenHeaders: () => ({}),
}))

import http from '../../src/api/http.js'
import LyricPicker from '../../src/components/LyricPicker.vue'

const flush = () => new Promise(r => setTimeout(r, 0))

// youtube 块在场时检索喂料以 provider 块为准（lyricSearchFeed 同口径）
const SONG = {
  id: 'yt_abc',
  name: '手改曲名',
  ar: [{ name: '甲' }, { name: '乙' }],
  dt: 205000,
  youtube: { title: 'YT Title', author: 'YT Artist' }
}

const CANDIDATES = [
  {
    extId: 'lrclib_1', source: 'lrclib', title: 'Song', artist: 'Artist',
    durationSec: 200, synced: true, preview: 'first line of lrc'
  },
  {
    extId: 'kugou_2', source: 'kugou', title: 'Song', artist: 'Artist',
    durationSec: 203, synced: false, preview: '', token: 'tk-1'
  },
  {
    extId: 'ytm_3', source: 'ytm', title: 'Song Alt', artist: '',
    durationSec: 0, synced: true, preview: 'ytm preview'
  }
]

// Teleport 到 body——DOM 断言/派发一律走 document，wrapper 只收 emitted
const mounted = []
const mountPicker = (props = {}) => {
  const w = mount(LyricPicker, { attachTo: document.body, props: { song: SONG, ...props } })
  mounted.push(w)
  return w
}
const dialogEl = () => document.querySelector('.lp-dialog')
const overlayEl = () => document.querySelector('.atp-overlay')
const rowEls = () => [...document.querySelectorAll('.lp-row')]
const keydown = (el, key) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
const searchInput = () => document.querySelector('.lp-search input')
const searchGo = () => document.querySelector('.lp-search-go')
const resetBtn = () => document.querySelector('.lp-search-reset')
// v-model 直喂：设值+input 事件（组件内部 trim，原始串留在框里作读数）
const typeQuery = (q) => {
  const el = searchInput()
  el.value = q
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
const submitSearch = () => keydown(searchInput(), 'Enter')
const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
// 手动录入模式控件面：模式链是页脚第一链（.lp-mode——.lp-clear 是清除链
// 专属类名，勿混选择器）；textarea 直喂同 v-model 约定
const modeLink = () => document.querySelector('.lp-mode')
const entryArea = () => document.querySelector('.lp-entry textarea')
const entrySave = () => document.querySelector('.lp-entry-actions .ink-btn')
const typeEntry = (t) => {
  const el = entryArea()
  el.value = t
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
// 要断言 preventDefault 是否被吃必须自造 cancelable 事件——keydown 帮手
// 的默认形态 cancelable:false，defaultPrevented 恒 false 不可证
const keydownCancelable = (el, key) => {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  el.dispatchEvent(ev)
  return ev
}

// jsdom 不产布局——getClientRects 恒空集会把可聚焦集滤光，Tab 钳制变死
// 代码（review-fixes F2/fullscreen-player 同款桩）；本组件无隐藏 file
// input，一律回非空矩形即可
const realGetClientRects = Element.prototype.getClientRects

beforeEach(() => {
  vi.clearAllMocks()
  Element.prototype.getClientRects = function () { return [{ width: 1 }] }
  musicApi.getLyricCandidates.mockResolvedValue([...CANDIDATES])
  musicApi.getManualLyric.mockResolvedValue(null)
  musicApi.pickManualLyric.mockResolvedValue({ code: 200 })
  musicApi.setManualLyric.mockResolvedValue({ code: 200 })
  musicApi.clearManualLyric.mockResolvedValue({ code: 200 })
})
afterEach(() => {
  while (mounted.length) mounted.pop().unmount()
  document.body.innerHTML = ''
  Element.prototype.getClientRects = realGetClientRects
})

describe('LyricPicker：候选列表', () => {
  it('开屏并行拉候选+现有绑定；行渲染徽标/标题/时长/滚动性/预览', async () => {
    mountPicker()
    await flush()
    // 喂料：provider 块标题作者优先，dt(ms)→durationSec 换算
    expect(musicApi.getLyricCandidates).toHaveBeenCalledWith(
      { id: 'yt_abc', title: 'YT Title', artist: 'YT Artist', durationSec: 205 },
      expect.any(AbortSignal)
    )
    expect(musicApi.getManualLyric).toHaveBeenCalledWith('yt_abc', expect.any(AbortSignal))

    const rows = rowEls()
    expect(rows).toHaveLength(3)
    const badges = [...document.querySelectorAll('.lp-badge')].map(b => b.textContent)
    expect(badges).toEqual(['LRC', 'KGM', 'YTM'])
    expect(rows[0].textContent).toContain('Song — Artist')
    expect(rows[0].textContent).toContain('3:20')   // 200s → m:ss
    expect(rows[0].textContent).toContain('滚动')
    expect(rows[0].querySelector('.lp-preview')?.textContent).toBe('first line of lrc')
    // kugou 的 synced:false 是「接口不回报滚动性」的未知，不是纯文本——不谎标
    expect(rows[1].querySelector('.lp-tag').textContent).toBe('未知')
    expect(rows[1].querySelector('.lp-preview')).toBeNull() // 空预览不出第二行
    expect(rows[2].querySelector('.lp-dur')).toBeNull()     // durationSec 缺席不出时长
    // 无手动绑定 → 页脚「恢复自动匹配」不出
    expect(document.querySelector('.lp-clear')).toBeNull()
  })

  it('无 youtube/bilibili 块时喂料回落曲面字段（name + ar 艺人拼 /）', async () => {
    mountPicker({ song: { id: 7, name: '曲', artists: [{ name: 'A' }, { name: 'B' }], duration: 60000 } })
    await flush()
    expect(musicApi.getLyricCandidates).toHaveBeenCalledWith(
      { id: 7, title: '曲', artist: 'A/B', durationSec: 60 },
      expect.any(AbortSignal)
    )
  })

  it('song.custom 手改曲：检索标题以手改名 song.name 优先（manualFetchLyrics 同口径）', async () => {
    mountPicker({ song: { ...SONG, custom: true } })
    await flush()
    // custom=true 是「SongFormDialog 手改过名」信号——手改曲名优先于 provider 原标题
    expect(musicApi.getLyricCandidates).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'yt_abc', title: '手改曲名', artist: 'YT Artist' }),
      expect.any(AbortSignal)
    )
  })

  it('滚动性标签分源：集外源 synced:false 是「未知」，白名单源 synced 真语义', async () => {
    musicApi.getLyricCandidates.mockResolvedValue([
      { extId: 'kugou_1', source: 'kugou', title: 'A', synced: false },
      { extId: 'lrclib_2', source: 'lrclib', title: 'B', synced: false },
      { extId: 'ytm_3', source: 'ytm', title: 'C', synced: true },
      // 未登记新源：synced 字段不可信——即便 true 也不标「滚动」，默认「未知」
      { extId: 'newsrc_4', source: 'newsrc', title: 'D', synced: true },
    ])
    mountPicker()
    await flush()
    const tags = [...document.querySelectorAll('.lp-tag')].map(t => t.textContent)
    expect(tags).toEqual(['未知', '纯文本', '滚动', '未知'])
  })

  it('netease/qq 候选：163/QQ 徽标 + synced 三态钉（探中真值滚动/纯文本、漏网 null 未知）', async () => {
    // 服务端出池 lyric 探针后 netease/qq 的 synced 是三态真值：探中条按
    // 词型真值滚动/纯文本；探针故障漏网条 synced:null 如实「未知」——
    // 故障≠纯文本断言，不谎报词型
    musicApi.getLyricCandidates.mockResolvedValue([
      { extId: 'netease_1', source: 'netease', title: 'N', synced: true },
      { extId: 'netease_2', source: 'netease', title: 'N2', synced: false },
      { extId: 'netease_5', source: 'netease', title: 'N3', synced: null },
      { extId: 'qq_3', source: 'qq', title: 'Q', synced: true },
      { extId: 'qq_4', source: 'qq', title: 'Q2', synced: null },
    ])
    mountPicker()
    await flush()
    // 徽标类名由 c.source 派生——类+文双钉（着色在 scoped CSS，jsdom 不验色值）
    expect(document.querySelector('.lp-badge--netease')?.textContent).toBe('163')
    expect(document.querySelector('.lp-badge--qq')?.textContent).toBe('QQ')
    const tags = [...document.querySelectorAll('.lp-tag')].map(t => t.textContent)
    expect(tags).toEqual(['滚动', '纯文本', '未知', '滚动', '未知'])
  })

  it('候选检索失败 → 错误态文案 + 「重试」键再发一轮', async () => {
    musicApi.getLyricCandidates.mockRejectedValueOnce(new Error('boom'))
    mountPicker()
    await flush()
    expect(document.querySelector('.lp-state')?.textContent).toContain('检索失败')
    expect(document.querySelector('.lp-state')?.textContent).toContain('boom')
    expect(rowEls()).toHaveLength(0)
    document.querySelector('.lp-retry button')
      .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(musicApi.getLyricCandidates).toHaveBeenCalledTimes(2)
    // 第二轮回默认实现的候选列表——错误态退场
    expect(rowEls()).toHaveLength(3)
    expect(document.querySelector('.lp-state')).toBeNull()
  })

  it('失败态「重试」随全窗 busy 同闸（解绑在飞期禁用）', async () => {
    musicApi.getLyricCandidates.mockRejectedValueOnce(new Error('boom'))
    // 有手动绑定才有 .lp-clear——借解绑在飞造 busy 现场
    musicApi.getManualLyric.mockResolvedValue({ lrc: '[00:01]x', source: 'ytm' })
    let resolveClear
    musicApi.clearManualLyric.mockReturnValue(new Promise(r => { resolveClear = r }))
    mountPicker()
    await flush()
    const retryBtn = document.querySelector('.lp-retry button')
    expect(retryBtn.disabled).toBe(false)
    click(document.querySelector('.lp-clear')) // 解绑在飞 → busy=true
    await flush()
    expect(retryBtn.disabled).toBe(true)
    resolveClear({ code: 200 })
    await flush()
  })

  it('加载中与空候选两态文案', async () => {
    musicApi.getLyricCandidates.mockReturnValue(new Promise(() => {})) // 挂起停在加载态
    mountPicker()
    await flush()
    expect(document.querySelector('.lp-state')?.textContent).toContain('正在检索外部词源')
    mounted.pop().unmount()
    document.body.innerHTML = ''

    musicApi.getLyricCandidates.mockResolvedValue([])
    mountPicker()
    await flush()
    expect(document.querySelector('.lp-state')?.textContent).toContain('没有这首歌的候选歌词')
    expect(rowEls()).toHaveLength(0)
  })
})

describe('LyricPicker：.lp-list ARIA 结构', () => {
  // 结构钉：role=list 的 children 恒全为 listitem——态条/重试行/候选行同角色，
  // 防日后新增态或改行结构忘补 role（上轮深评 nit 的本轮收口钉）
  const expectAllListitems = () => {
    const list = document.querySelector('.lp-list')
    expect(list).toBeTruthy()
    expect(list.children.length).toBeGreaterThan(0)
    for (const child of list.children) {
      expect(child.getAttribute('role')).toBe('listitem')
    }
  }

  it('列表本体不进 live 区：role=list/aria-label 恒在，aria-live/aria-busy 缺席', async () => {
    let resolveCand
    musicApi.getLyricCandidates.mockReturnValue(new Promise(r => { resolveCand = r }))
    mountPicker()
    await flush()
    const list = document.querySelector('.lp-list')
    expect(list.getAttribute('role')).toBe('list')
    expect(list.getAttribute('aria-label')).toBe('外部词源候选')
    // 整列表挂 live 会让 12 候选批插轰炸读屏；aria-busy 与 live 变更同
    // patch 翻转让 busy 期态条插入被抑制——播报粒度下沉态条内嵌 status/
    // alert（独立 status 插入照常播），列表全程无 live/busy 属性
    expect(list.getAttribute('aria-live')).toBeNull()
    expect(list.getAttribute('aria-busy')).toBeNull()
    resolveCand([...CANDIDATES])
    await flush()
    expect(list.getAttribute('aria-live')).toBeNull()
    expect(list.getAttribute('aria-busy')).toBeNull()
  })

  it('loading 态条是 listitem + 内嵌 role=status（children 结构钉同过）', async () => {
    musicApi.getLyricCandidates.mockReturnValue(new Promise(() => {})) // 挂起停在检索态
    mountPicker()
    await flush()
    const state = document.querySelector('.lp-state')
    expect(state?.textContent).toContain('正在检索外部词源')
    expect(state?.getAttribute('role')).toBe('listitem')
    // 态条内嵌 status 粒度播报——sp-resolving/watch-buffering 同款专属小元素
    expect(state?.querySelector('[role="status"]')?.textContent).toContain('正在检索外部词源')
    expectAllListitems()
  })

  it('失败态：错误 p（内嵌 role=alert）与 .lp-retry 各为独立 listitem 行', async () => {
    musicApi.getLyricCandidates.mockRejectedValueOnce(new Error('boom'))
    mountPicker()
    await flush()
    const state = document.querySelector('.lp-state')
    expect(state?.getAttribute('role')).toBe('listitem')
    // 失败文案 assertive 播报（与 .lp-pickerr 同律）
    expect(state?.querySelector('[role="alert"]')?.textContent).toContain('检索失败')
    const retry = document.querySelector('.lp-retry')
    expect(retry?.getAttribute('role')).toBe('listitem')
    // 重试行纯 listitem——自身不挂播报语义
    expect(retry?.querySelector('[role="status"], [role="alert"]')).toBeNull()
    expectAllListitems()
  })

  it('空态 p 是 listitem + 内嵌 role=status', async () => {
    musicApi.getLyricCandidates.mockResolvedValue([])
    mountPicker()
    await flush()
    const state = document.querySelector('.lp-state')
    expect(state?.textContent).toContain('候选歌词')
    expect(state?.getAttribute('role')).toBe('listitem')
    expect(state?.querySelector('[role="status"]')?.textContent).toContain('候选歌词')
    expectAllListitems()
  })

  it('失败态 ↑↓ 循环移焦可达 .lp-retry 重试钮（候选缺席时焦点不落空）', async () => {
    musicApi.getLyricCandidates.mockRejectedValueOnce(new Error('boom'))
    mountPicker()
    await flush()
    const retryBtn = document.querySelector('.lp-retry button')
    expect(retryBtn).toBeTruthy()
    // ae 不在项集（焦点在窗体）↓ 落首项=重试钮；单项集 ↑ 回绕仍归它
    const evDown = keydownCancelable(dialogEl(), 'ArrowDown')
    expect(evDown.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(retryBtn)
    const evUp = keydownCancelable(dialogEl(), 'ArrowUp')
    expect(evUp.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(retryBtn)
  })

  it('候选项行态：.lp-item 全为 listitem（既有角色的结构钉对照）', async () => {
    mountPicker()
    await flush()
    expect(document.querySelectorAll('.lp-item')).toHaveLength(3)
    expectAllListitems()
  })
})

describe('LyricPicker：检索条', () => {
  it('开窗预填自动派生词（title+artist 拼一行），词未偏离不露恢复默认', async () => {
    mountPicker()
    await flush()
    // 非 custom：provider 块标题作者（与首载 feed 同一份 deriveFeed 口径）
    expect(searchInput().value).toBe('YT Title YT Artist')
    expect(searchInput().getAttribute('aria-label')).toBe('搜索关键词')
    expect(resetBtn()).toBeNull()
  })

  it('改词 Enter 提交：{id, title:整串用户词, artist:"", durationSec} 重检并替换候选', async () => {
    mountPicker()
    await flush()
    musicApi.getLyricCandidates.mockResolvedValueOnce([
      { extId: 'manual_1', source: 'netease', title: '手动命中', artist: '', synced: true }
    ])
    typeQuery(' 新词 ')
    submitSearch()
    await flush()
    expect(musicApi.getLyricCandidates).toHaveBeenCalledTimes(2)
    // id/durationSec 恒吃派生槽位；手动词整个进 title、artist 置空入池
    expect(musicApi.getLyricCandidates).toHaveBeenLastCalledWith(
      { id: 'yt_abc', title: '新词', artist: '', durationSec: 205 },
      expect.any(AbortSignal)
    )
    // 输入框保留原始串作「当前检索词」读数；候选列表被手动结果整体替换
    expect(searchInput().value).toBe(' 新词 ')
    const rows = rowEls()
    expect(rows).toHaveLength(1)
    expect(rows[0].textContent).toContain('手动命中')
    expect(document.querySelector('.lp-badge--netease')?.textContent).toBe('163')
    // 词偏离自动口径 → 「恢复默认」露面
    expect(resetBtn()).toBeTruthy()
  })

  it('点搜索钮提交；手动空池念「{kw}」没有候选歌词（自动空态文案不变）', async () => {
    musicApi.getLyricCandidates.mockResolvedValueOnce([]) // 自动首载空
    mountPicker()
    await flush()
    expect(document.querySelector('.lp-state')?.textContent)
      .toBe('外部词源没有这首歌的候选歌词')
    musicApi.getLyricCandidates.mockResolvedValueOnce([]) // 手动检索也空
    typeQuery('无果词')
    click(searchGo())
    await flush()
    expect(musicApi.getLyricCandidates).toHaveBeenCalledTimes(2)
    expect(document.querySelector('.lp-state')?.textContent).toBe('「无果词」没有候选歌词')
  })

  it('幂等闸：同词重复提交不再扇出；空串钮禁用+Enter 忽略', async () => {
    mountPicker()
    await flush()
    typeQuery('新词')
    submitSearch()
    await flush()
    expect(musicApi.getLyricCandidates).toHaveBeenCalledTimes(2)
    // 同词 Enter / 点钮都静默跳过——与上次实际提交同口径且非失败态
    submitSearch()
    click(searchGo())
    await flush()
    expect(musicApi.getLyricCandidates).toHaveBeenCalledTimes(2)
    // 空串无意义：提交钮 disabled + Enter 忽略（jsdom 不挡 disabled 点击，
    // runSearch 内部的 !kw 闸是真防线）
    typeQuery('   ')
    await flush()
    expect(searchGo().disabled).toBe(true)
    submitSearch()
    await flush()
    expect(musicApi.getLyricCandidates).toHaveBeenCalledTimes(2)
  })

  it('手动词失败：失败态放行同词再提交；「重试」复打手动词不回落自动词', async () => {
    mountPicker()
    await flush()
    musicApi.getLyricCandidates.mockRejectedValueOnce(new Error('boom'))
    typeQuery('手动词')
    submitSearch()
    await flush()
    expect(document.querySelector('.lp-state')?.textContent).toContain('检索失败')
    expect(musicApi.getLyricCandidates).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: '手动词', artist: '' }), expect.anything())
    // 失败态幂等闸放行：同词 Enter 是真发一发（不是静默跳过）
    musicApi.getLyricCandidates.mockRejectedValueOnce(new Error('boom2'))
    submitSearch()
    await flush()
    expect(musicApi.getLyricCandidates).toHaveBeenCalledTimes(3)
    // 重试键复打「最后一次实际提交的口径」——手动词不回落自动词
    click(document.querySelector('.lp-retry button'))
    await flush()
    expect(musicApi.getLyricCandidates).toHaveBeenCalledTimes(4)
    expect(musicApi.getLyricCandidates).toHaveBeenLastCalledWith(
      { id: 'yt_abc', title: '手动词', artist: '', durationSec: 205 },
      expect.any(AbortSignal)
    )
    expect(rowEls()).toHaveLength(3) // 落默认候选 → 错误态退场
  })

  it('恢复默认：回填自动词并立即以自动口径重检', async () => {
    mountPicker()
    await flush()
    typeQuery('新词')
    submitSearch()
    await flush()
    expect(searchInput().value).toBe('新词')
    click(resetBtn())
    await flush()
    // 回填自动词 + 立即以自动 feed（title/artist 分槽）重检——不是只填不搜
    expect(searchInput().value).toBe('YT Title YT Artist')
    expect(musicApi.getLyricCandidates).toHaveBeenCalledTimes(3)
    expect(musicApi.getLyricCandidates).toHaveBeenLastCalledWith(
      { id: 'yt_abc', title: 'YT Title', artist: 'YT Artist', durationSec: 205 },
      expect.any(AbortSignal)
    )
    expect(resetBtn()).toBeNull() // 回到默认词 → 钮收起
  })

  it('busy（绑定在飞）期检索条整体禁用（与关窗通道同闸）', async () => {
    let resolvePick
    musicApi.pickManualLyric.mockReturnValue(new Promise(r => { resolvePick = r }))
    mountPicker()
    await flush()
    typeQuery('新词') // 让恢复默认露出
    await flush()
    rowEls()[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(searchInput().disabled).toBe(true)
    expect(searchGo().disabled).toBe(true)
    expect(resetBtn().disabled).toBe(true)
    resolvePick({ code: 200 })
    await flush()
  })

  it('幂等闸边界：输入串撞自动 title 但口径不同仍真发（闸比 title+artist 双槽）', async () => {
    mountPicker()
    await flush()
    // 自动首载 lastFeed={title:'YT Title',artist:'YT Artist',manual:false}——
    // 用户词与自动 title 同串但口径不同（手动形 artist=''）：闸若只比
    // title 会误判同口径吃掉这发，双槽比对才放行
    typeQuery('YT Title')
    submitSearch()
    await flush()
    expect(musicApi.getLyricCandidates).toHaveBeenCalledTimes(2)
    expect(musicApi.getLyricCandidates).toHaveBeenLastCalledWith(
      { id: 'yt_abc', title: 'YT Title', artist: '', durationSec: 205 },
      expect.any(AbortSignal)
    )
  })

  it('检索在飞期再提交：前一发的 AbortSignal 被掐断（load 重铸 _aborter）', async () => {
    musicApi.getLyricCandidates.mockReturnValue(new Promise(() => {})) // 首载挂起
    mountPicker()
    await flush()
    const firstSignal = musicApi.getLyricCandidates.mock.calls[0][1]
    expect(firstSignal.aborted).toBe(false)
    typeQuery('重入词')
    submitSearch()
    await flush()
    expect(musicApi.getLyricCandidates).toHaveBeenCalledTimes(2)
    // 第一发被掐——新旧两发不串话（结果回落只认新 signal）
    expect(firstSignal.aborted).toBe(true)
  })

  it('manualP 读口同闸：重入掐旧代后，旧代迟到的归一 null 不盖新代已写真值', async () => {
    // 上一条候选腿钉的 manualP 腿对照：load() 重入重铸 _aborter，旧 signal
    // 被掐——manualP 的 .catch(()=>null) 把读口失败/未绑过都归一成「正常
    // 落地 null」，无 !signal.aborted 闸则旧代迟到的 null 会盖掉新代已写
    // 的真值（manualHit 洗没 → 页脚清除链/文案变体被撤、entry 底稿灌不上）
    let resolveOld
    musicApi.getManualLyric
      .mockReturnValueOnce(new Promise(r => { resolveOld = r })) // 首代读口挂起
      .mockResolvedValue({ lrc: '[00:01.00]新代手录词', source: 'manual', extId: null, synced: true })
    mountPicker()
    await flush()
    const oldSignal = musicApi.getManualLyric.mock.calls[0][1]
    expect(oldSignal.aborted).toBe(false)
    // 改词重检触发 load() 重入（loading 不锁检索条）——旧 _aborter 被掐
    typeQuery('重入词')
    submitSearch()
    await flush()
    expect(musicApi.getManualLyric).toHaveBeenCalledTimes(2)
    expect(oldSignal.aborted).toBe(true)
    // 新代读口已落真值：清除链按 source='manual' 出文案变体
    expect(document.querySelector('.lp-clear')?.textContent).toBe('清除手动录入的歌词')
    // 旧代迟到落地（resolve null——读口失败经 .catch(()=>null) 同归此路）：
    // signal 已 aborted，写位被闸跳过，新代真值不被盖
    resolveOld(null)
    await flush()
    expect(document.querySelector('.lp-clear')?.textContent).toBe('清除手动录入的歌词')
    // 进 entry 底稿仍是新代词——manualHit 整体未被旧代洗掉
    click(modeLink())
    await flush()
    expect(entryArea().value).toBe('[00:01.00]新代手录词')
  })

  it('IME 合成中 Enter 归输入法：不 preventDefault 不触发半成品检索；定稿后恢复', async () => {
    mountPicker()
    await flush()
    typeQuery('新词')
    // 拼音候选窗里 Enter 是选词定稿——isComposing 形不消费不检索（否则
    // 用户还没选定候选词就先发了一发半截词检索）
    const e1 = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(e1, 'isComposing', { value: true }) // init 字典不收此键，实例覆写
    searchInput().dispatchEvent(e1)
    await flush()
    expect(e1.defaultPrevented).toBe(false)
    expect(musicApi.getLyricCandidates).toHaveBeenCalledTimes(1) // 仍只有首载
    // keyCode=229 旧形（部分 IME 只打 229 不上 isComposing）同闸
    const e2 = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(e2, 'keyCode', { value: 229 })
    searchInput().dispatchEvent(e2)
    await flush()
    expect(e2.defaultPrevented).toBe(false)
    expect(musicApi.getLyricCandidates).toHaveBeenCalledTimes(1)
    // compositionend 后正常 Enter 恢复提交——真发一手动词检索
    submitSearch()
    await flush()
    expect(musicApi.getLyricCandidates).toHaveBeenCalledTimes(2)
    expect(musicApi.getLyricCandidates).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: '新词', artist: '' }), expect.anything())
  })

  it('候选检索 loading 不锁检索条（busy 闸只盖 pick/clearManual）', async () => {
    musicApi.getLyricCandidates.mockReturnValue(new Promise(() => {})) // 挂起停在检索态
    mountPicker()
    await flush()
    expect(document.querySelector('.lp-state')?.textContent).toContain('正在检索外部词源')
    // loading 不是 busy——输入框/搜索钮照旧可用（在飞换词重提走上一条重入掐断）
    expect(searchInput().disabled).toBe(false)
    expect(searchGo().disabled).toBe(false)
  })
})

describe('LyricPicker：选定/解绑', () => {
  it('点候选 → POST {id,extId,token} → applied+close+成功 toast', async () => {
    const w = mountPicker()
    await flush()
    rowEls()[1].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(musicApi.pickManualLyric).toHaveBeenCalledWith({ id: 'yt_abc', extId: 'kugou_2', token: 'tk-1' })
    expect(w.emitted('applied')).toEqual([['yt_abc']])
    expect(w.emitted('close')).toHaveLength(1)
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('KGM'), 'success')
  })

  it('绑定 404 → 内联「该词源已失效」留窗，不 applied 不关窗', async () => {
    const err = new Error('gone')
    err.response = { status: 404 }
    musicApi.pickManualLyric.mockRejectedValue(err)
    const w = mountPicker()
    await flush()
    rowEls()[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(document.querySelector('.lp-pickerr')?.textContent).toBe('该词源已失效')
    expect(w.emitted('applied')).toBeUndefined()
    expect(w.emitted('close')).toBeUndefined()
    expect(dialogEl()).toBeTruthy() // 窗还在
  })

  it('绑定其它错误 → error toast 留窗重挑', async () => {
    musicApi.pickManualLyric.mockRejectedValue(new Error('boom'))
    const w = mountPicker()
    await flush()
    rowEls()[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(toast).toHaveBeenCalledWith('boom', 'error')
    expect(w.emitted('applied')).toBeUndefined()
    expect(dialogEl()).toBeTruthy()
  })

  it('开窗后 prop 换歌不串绑：pick 仍提交开窗曲 id（song0 快照钉死）', async () => {
    // 媒体键/遥控切歌会换 currentSong——prop 是活引用，本窗语义钉在 song0
    const w = mountPicker() // SONG.id = 'yt_abc'
    await flush()
    await w.setProps({ song: { id: 'yt_other', name: '切走的新歌', ar: [] } })
    rowEls()[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(musicApi.pickManualLyric).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'yt_abc', extId: 'lrclib_1' }))
    expect(w.emitted('applied')).toEqual([['yt_abc']])
  })

  it('已有手动绑定 → 页脚「恢复自动匹配」→ DELETE → applied+close', async () => {
    musicApi.getManualLyric.mockResolvedValue({ lrc: '[00:01]x', source: 'ytm' })
    const w = mountPicker()
    await flush()
    const clearBtn = document.querySelector('.lp-clear')
    expect(clearBtn?.textContent).toContain('恢复自动匹配')
    clearBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(musicApi.clearManualLyric).toHaveBeenCalledWith('yt_abc')
    expect(w.emitted('applied')).toEqual([['yt_abc']])
    expect(w.emitted('close')).toHaveLength(1)
  })
})

describe('LyricPicker：手动录入', () => {
  it('模式链往返：entry 面板替换检索条+候选列表、草稿保活、aria-label 随模式切', async () => {
    mountPicker()
    await flush()
    // 页脚恒渲染：无手动绑定时模式链也在（.lp-mode——.lp-clear 仍缺席）
    expect(modeLink()?.textContent).toBe('手动录入歌词')
    expect(document.querySelector('.lp-clear')).toBeNull()
    // 头行文案与 :aria-label 同口径随模式切（视/读一致）
    expect(document.querySelector('.pg-menu-head > span.truncate').textContent).toContain('手动匹配歌词')
    click(modeLink())
    await flush()
    // entry 面板接管主区：textarea 在场且聚焦，检索条/候选列表退场
    expect(entryArea()).toBeTruthy()
    expect(entryArea().getAttribute('aria-label')).toBe('歌词文本')
    // maxlength 与 lrc schema 128K 字帽同值——客户端侧先闸不吃 zod 英文 400
    expect(entryArea().getAttribute('maxlength')).toBe('131072')
    expect(document.activeElement).toBe(entryArea())
    expect(searchInput()).toBeNull()
    expect(document.querySelector('.lp-list')).toBeNull()
    expect(dialogEl().getAttribute('aria-label')).toBe('手动录入歌词')
    expect(document.querySelector('.pg-menu-head > span.truncate').textContent).toContain('手动录入歌词')
    expect(modeLink().textContent).toBe('返回候选列表')
    typeEntry('[00:01.00]一行\n[00:04.00]二行')
    await flush()
    // 往返候选列表草稿不清——entryText 挂 data 不随模式收
    click(modeLink())
    await flush()
    expect(rowEls()).toHaveLength(3)
    expect(dialogEl().getAttribute('aria-label')).toBe('手动匹配歌词')
    expect(document.querySelector('.pg-menu-head > span.truncate').textContent).toContain('手动匹配歌词')
    click(modeLink())
    await flush()
    expect(entryArea().value).toBe('[00:01.00]一行\n[00:04.00]二行')
  })

  it('song0 无 id：检索行/模式链同闸禁用+空态专属文案——无 id 曲不进全禁死路面板', async () => {
    mountPicker({ song: { name: '无id曲', ar: [] } })
    await flush()
    expect(searchInput().disabled).toBe(true)
    expect(searchGo().disabled).toBe(true)
    // 模式链与检索行同闸律：无 id 进 entry 也是全禁死路，入口先锁；
    // 禁态原因可解释——title 与空态文案同口径，不是「检过但扑空」的误导
    expect(modeLink().disabled).toBe(true)
    expect(modeLink().getAttribute('title')).toBe('当前歌曲不支持歌词绑定')
    const state = document.querySelector('.lp-state')
    expect(state?.textContent).toBe('当前歌曲不支持歌词绑定')
    expect(state?.getAttribute('role')).toBe('listitem')
    expect(state?.querySelector('[role="status"]')?.textContent).toBe('当前歌曲不支持歌词绑定')
  })

  it('保存 → setManualLyric {id,lrc} → applied+close+成功 toast', async () => {
    const w = mountPicker()
    await flush()
    click(modeLink())
    await flush()
    typeEntry('词文一行\n词文二行')
    await flush()
    click(entrySave())
    await flush()
    expect(musicApi.setManualLyric).toHaveBeenCalledWith({ id: 'yt_abc', lrc: '词文一行\n词文二行' })
    expect(w.emitted('applied')).toEqual([['yt_abc']])
    expect(w.emitted('close')).toHaveLength(1)
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('已保存'), 'success')
  })

  it('空白/纯空白 entryText 保存键禁用；saveEntry 内闸同防', async () => {
    mountPicker()
    await flush()
    click(modeLink())
    await flush()
    expect(entrySave().disabled).toBe(true)
    typeEntry('   ')
    await flush()
    expect(entrySave().disabled).toBe(true)
    // jsdom 不挡 disabled 点击——方法内的 !entryText.trim() 闸是真防线
    click(entrySave())
    await flush()
    expect(musicApi.setManualLyric).not.toHaveBeenCalled()
    typeEntry('有词')
    await flush()
    expect(entrySave().disabled).toBe(false)
  })

  it('busy（保存在飞）期模式链/清除链/保存键/textarea 全闸，Esc 关窗失效', async () => {
    musicApi.getManualLyric.mockResolvedValue({
      lrc: '[00:01]x', source: 'kugou', extId: 'k_1', synced: true,
    })
    let resolveSave
    musicApi.setManualLyric.mockReturnValue(new Promise(r => { resolveSave = r }))
    const w = mountPicker()
    await flush()
    click(modeLink())
    await flush()
    typeEntry('词')
    await flush()
    click(entrySave())
    await flush()
    expect(entrySave().disabled).toBe(true)
    expect(entryArea().disabled).toBe(true)
    expect(modeLink().disabled).toBe(true)
    expect(document.querySelector('.lp-clear').disabled).toBe(true) // 清除链同闸
    keydown(dialogEl(), 'Escape')
    expect(w.emitted('close')).toBeUndefined()
    resolveSave({ code: 200 })
    await flush()
    expect(w.emitted('applied')).toEqual([['yt_abc']])
    expect(w.emitted('close')).toHaveLength(1)
  })

  it('已绑手录词（source:manual）：清除链文案变体 + 进 entry 预填绑定词作底稿', async () => {
    musicApi.getManualLyric.mockResolvedValue({
      lrc: '[00:01.00]旧手录词', source: 'manual', extId: null, synced: true,
    })
    mountPicker()
    await flush()
    expect(document.querySelector('.lp-clear')?.textContent).toBe('清除手动录入的歌词')
    click(modeLink())
    await flush()
    expect(entryArea().value).toBe('[00:01.00]旧手录词')
    // 底稿只预填一次（_entrySeeded）：改成自己的稿往返不被灌回
    typeEntry('改过的词')
    await flush()
    click(modeLink()) // 回候选
    await flush()
    click(modeLink()) // 再进 entry
    await flush()
    expect(entryArea().value).toBe('改过的词')
  })

  it('候选源绑定的清除链仍是「恢复自动匹配」文案；外源词同样可作 entry 底稿', async () => {
    musicApi.getManualLyric.mockResolvedValue({
      lrc: '[00:01]x', source: 'kugou', extId: 'k_9', synced: true,
    })
    mountPicker()
    await flush()
    expect(document.querySelector('.lp-clear')?.textContent).toBe('恢复自动匹配（解除手动绑定）')
    click(modeLink())
    await flush()
    // 预填不限 'manual' 源——任何源的当前绑定词都可作编辑底稿
    expect(entryArea().value).toBe('[00:01]x')
  })

  it('读口先行不候慢腿：候选扇出挂起期进 entry，迟到的手录 hit 照样补灌底稿', async () => {
    // candidates 慢腿恒挂起（外源扇出 1-45s 的最坏面）——manualHit 是本地
    // DB 读 ~ms，赋值挂 Promise.all 会被慢腿门控到 settle：修前用户在此时
    // 窗内秒点「手动录入歌词」撞 manualHit=null 空框（底稿静默落空），页脚
    // 清除链/文案变体同样被拖延迟
    musicApi.getLyricCandidates.mockReturnValue(new Promise(() => {}))
    let resolveManual
    musicApi.getManualLyric.mockReturnValue(new Promise(r => { resolveManual = r }))
    mountPicker()
    await flush()
    // 读口未回 + 候选挂起期秒进 entry——模式链只闸 busy 不闸 loading
    click(modeLink())
    await flush()
    expect(entryArea().value).toBe('') // 此刻尚无底稿可灌
    expect(document.querySelector('.lp-clear')).toBeNull() // hit 未落，清除链未现
    // 读口落地：manualHit 写位 + maybeSeedEntry 补灌——全程不等候选慢腿
    resolveManual({ lrc: '[00:01.00]手录底稿', source: 'manual', extId: null, synced: true })
    await flush()
    expect(entryArea().value).toBe('[00:01.00]手录底稿')
    expect(document.querySelector('.lp-clear')?.textContent).toBe('清除手动录入的歌词')
  })

  it('保存撞 400 → pickError 内联留窗改稿；其它错误 → error toast', async () => {
    const err = new Error('歌词内容为空')
    err.response = { status: 400, data: { message: '歌词内容为空' } }
    musicApi.setManualLyric.mockRejectedValueOnce(err)
    const w = mountPicker()
    await flush()
    click(modeLink())
    await flush()
    typeEntry('词')
    await flush()
    click(entrySave())
    await flush()
    expect(document.querySelector('.lp-pickerr')?.textContent).toBe('歌词内容为空')
    expect(w.emitted('applied')).toBeUndefined()
    expect(w.emitted('close')).toBeUndefined()
    expect(entryArea()).toBeTruthy() // 窗留在 entry 态可改稿
    // 200 体内的业务码 400（bizCode 打标）同样走内联
    const biz = new Error('绑定歌词失败')
    biz.bizCode = 400
    musicApi.setManualLyric.mockRejectedValueOnce(biz)
    click(entrySave())
    await flush()
    expect(document.querySelector('.lp-pickerr')?.textContent).toBe('绑定歌词失败')
    expect(w.emitted('applied')).toBeUndefined()
    // 非 400 → error toast，仍留窗
    musicApi.setManualLyric.mockRejectedValueOnce(new Error('boom'))
    click(entrySave())
    await flush()
    expect(toast).toHaveBeenCalledWith('boom', 'error')
    expect(w.emitted('applied')).toBeUndefined()
    expect(w.emitted('close')).toBeUndefined()
  })

  it('entry 态 ↑↓ 不被行导航抢（preventDefault 未吃、焦点留 textarea）；candidates 态 ↓ 照常移焦行', async () => {
    mountPicker()
    await flush()
    // 对照组：candidates 态 ↓ 被行导航消费——preventDefault + 焦点落首行
    const ev0 = keydownCancelable(dialogEl(), 'ArrowDown')
    expect(ev0.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(rowEls()[0])
    click(modeLink())
    await flush()
    expect(document.activeElement).toBe(entryArea())
    // entry 态 textarea 内的 ↑↓ 是文本编辑键——行导航不吃
    const ev1 = keydownCancelable(entryArea(), 'ArrowDown')
    expect(ev1.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(entryArea())
    const ev2 = keydownCancelable(entryArea(), 'ArrowUp')
    expect(ev2.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(entryArea())
  })
})

describe('LyricPicker：关闭与中止', () => {
  it('Esc 关窗（idle）；绑定在飞期 Esc/遮罩全熄', async () => {
    let resolvePick
    musicApi.pickManualLyric.mockReturnValue(new Promise(r => { resolvePick = r }))
    const w = mountPicker()
    await flush()
    // busy：提交在飞——Esc 与遮罩关窗都忽略
    rowEls()[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    keydown(dialogEl(), 'Escape')
    for (const type of ['mousedown', 'mouseup', 'click']) {
      overlayEl().dispatchEvent(new MouseEvent(type, { bubbles: true }))
    }
    expect(w.emitted('close')).toBeUndefined()
    // 落地后 applied+close 正常出
    resolvePick({ code: 200 })
    await flush()
    expect(w.emitted('applied')).toEqual([['yt_abc']])
    expect(w.emitted('close')).toHaveLength(1)
  })

  it('焦点漏出窗（落在 body）时 Esc 仍关窗；其余键照旧被吞不放行', async () => {
    const w = mountPicker()
    await flush()
    // 点过遮罩焦点洗回 body——window capture 段在吞「漏出窗的键」防穿透到
    // App 全局热键，但 Esc 是唯一例外：要路由去 requestClose 而非吞掉
    keydown(document.body, 'k')
    expect(w.emitted('close')).toBeUndefined()
    keydown(document.body, 'Escape')
    expect(w.emitted('close')).toHaveLength(1)
  })

  it('焦点落 body 时 Tab/Shift+Tab 经 window 补网钳回窗内端点——回窗通道不吞死', async () => {
    mountPicker()
    await flush()
    // 点遮罩/busy 期聚焦钮被 disable 掉焦 → ae 洗回 body——此形态下 Tab
    // 若被吞死键盘再回不到窗内（死锁）；capture 段路由 trap 钳回端点
    dialogEl().blur()
    expect(document.activeElement).toBe(document.body)
    // 可聚焦集 DOM 序端点：首=头部 ✕、末=模式链（manualHit=null 时 .lp-clear 缺席）
    const first = dialogEl().querySelector('.pg-menu-head button[aria-label="关闭"]')
    const last = dialogEl().querySelector('.lp-mode')
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    document.body.dispatchEvent(tab)
    expect(tab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(first)
    // Shift+Tab 同口钳回末项（ae 洗回 body 重演漏窗形态）
    document.activeElement.blur()
    expect(document.activeElement).toBe(document.body)
    const stab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
    document.body.dispatchEvent(stab)
    expect(stab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(last)
  })

  it('IME 合成中 Esc 不关窗丢稿（候选窗 Esc 归输入法）；定稿后恢复', async () => {
    const w = mountPicker()
    await flush()
    // window 冒泡位探针：截停安全网对 composition 键同样生效——早退放行
    // 是「不消费」不是「放给 App 热键」
    const winSpy = vi.fn()
    window.addEventListener('keydown', winSpy)
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    Object.defineProperty(ev, 'isComposing', { value: true })
    dialogEl().dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(false)
    expect(winSpy).not.toHaveBeenCalled() // 冒泡屏蔽先行——安全网不丢
    expect(w.emitted('close')).toBeUndefined()
    window.removeEventListener('keydown', winSpy)
    // compositionend 后正常 Esc 恢复关窗
    keydown(dialogEl(), 'Escape')
    expect(w.emitted('close')).toHaveLength(1)
  })

  it('idle 态 Esc 与遮罩三点关窗各出一枚 close', async () => {
    const w = mountPicker()
    await flush()
    keydown(dialogEl(), 'Escape')
    expect(w.emitted('close')).toHaveLength(1)
    mounted.pop().unmount()
    document.body.innerHTML = ''

    const w2 = mountPicker()
    await flush()
    for (const type of ['mousedown', 'mouseup', 'click']) {
      overlayEl().dispatchEvent(new MouseEvent(type, { bubbles: true }))
    }
    expect(w2.emitted('close')).toHaveLength(1)
  })

  it('卸载断开在飞请求（abort 信号送达两个读口）', async () => {
    const w = mountPicker()
    await flush()
    const candSignal = musicApi.getLyricCandidates.mock.calls[0][1]
    const manualSignal = musicApi.getManualLyric.mock.calls[0][1]
    w.unmount()
    expect(candSignal.aborted).toBe(true)
    expect(manualSignal.aborted).toBe(true)
  })
})

// ── musicApi 真 wrapper 契约（importActual 绕上层桩，http 动词桩在本文件）──
describe('musicApi：手动词绑定契约', () => {
  it('getManualLyric：HTTP 404 归 null；命中归一 {lrc,plain,source,extId,synced}', async () => {
    const real = (await vi.importActual('../../src/api/music.js')).musicApi
    const nf = new Error('not found')
    nf.response = { status: 404 }
    http.get.mockRejectedValueOnce(nf)
    expect(await real.getManualLyric('s1')).toBeNull()

    http.get.mockResolvedValueOnce({
      code: 200,
      hit: { lrc: '[00:01]一行', plain: '', source: 'lrclib', extId: 'lrclib_1', synced: true }
    })
    const hit = await real.getManualLyric('s1')
    expect(hit).toMatchObject({ extId: 'lrclib_1', source: 'lrclib', synced: true })
    expect(http.get).toHaveBeenLastCalledWith('/lyric/manual',
      expect.objectContaining({ params: { id: 's1' } }))
  })

  it('getManualLyric：body code:404 与双空槽均归 null（契约漂移防御）', async () => {
    const real = (await vi.importActual('../../src/api/music.js')).musicApi
    http.get.mockResolvedValueOnce({ code: 404 })
    expect(await real.getManualLyric('s2')).toBeNull()
    http.get.mockResolvedValueOnce({ code: 200, hit: { lrc: '', plain: '  ' } })
    expect(await real.getManualLyric('s2')).toBeNull()
  })

  it('pickManualLyric：POST 体 {id,extId,token}；code!==200 抛错带 bizCode', async () => {
    const real = (await vi.importActual('../../src/api/music.js')).musicApi
    http.post.mockResolvedValueOnce({
      code: 200,
      hit: { lrc: null, plain: '纯文本词', source: 'kugou', extId: 'k_1', synced: false }
    })
    const hit = await real.pickManualLyric({ id: 's1', extId: 'k_1', token: 'tk' })
    expect(http.post).toHaveBeenLastCalledWith('/lyric/manual',
      { id: 's1', extId: 'k_1', token: 'tk' }, expect.anything())
    expect(hit).toMatchObject({ extId: 'k_1', plain: '纯文本词', synced: false })

    http.post.mockResolvedValueOnce({ code: 400 })
    await expect(real.pickManualLyric({ id: 's1', extId: 'x' }))
      .rejects.toMatchObject({ bizCode: 400 })
  })

  it('setManualLyric：POST 体 {id,lrc}；hit 归一与 bizCode 闸同 pickManualLyric', async () => {
    const real = (await vi.importActual('../../src/api/music.js')).musicApi
    http.post.mockResolvedValueOnce({
      code: 200,
      // 手录回包：source='manual'、extId 读口归一 null（库内 'manual' 占位不外透）
      hit: { lrc: '手录词', plain: '手录词', source: 'manual', extId: null, synced: false }
    })
    const hit = await real.setManualLyric({ id: 's1', lrc: '手录词' })
    expect(http.post).toHaveBeenLastCalledWith('/lyric/manual',
      { id: 's1', lrc: '手录词' }, expect.anything())
    expect(hit).toMatchObject({ source: 'manual', extId: null, synced: false })

    http.post.mockResolvedValueOnce({ code: 400 })
    await expect(real.setManualLyric({ id: 's1', lrc: '  ' }))
      .rejects.toMatchObject({ bizCode: 400 })
  })

  it('clearManualLyric：DELETE ?id= 形状；getLyricCandidates：duration 参数名', async () => {
    const real = (await vi.importActual('../../src/api/music.js')).musicApi
    http.delete.mockResolvedValueOnce({ code: 200 })
    await real.clearManualLyric('s9')
    expect(http.delete).toHaveBeenCalledWith('/lyric/manual',
      expect.objectContaining({ params: { id: 's9' } }))

    http.get.mockResolvedValueOnce({ code: 200, candidates: [{ extId: 'c1' }] })
    const list = await real.getLyricCandidates({ id: 's9', title: 't', artist: 'a', durationSec: 61 })
    expect(list).toEqual([{ extId: 'c1' }])
    expect(http.get).toHaveBeenLastCalledWith('/lyric/candidates',
      expect.objectContaining({ params: { id: 's9', title: 't', artist: 'a', duration: 61 } }))
  })
})
