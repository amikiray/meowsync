// PlaylistPanel 评审修复回归：
//   M2 死链不进剪贴板——「复制分享链接」菜单项已随行内分享键去重下线，
//      语义改钉在 sharePlaylist 路径：playlistShareUrl 返回 null（非数字远端
//      id 等死链拦截）时 shareOrCopy 用 text 兜底复制文案，而非把字面量
//      'null' 写进剪贴板还报假成功
//   ⋯ 菜单换面：首项「播放歌单」（触屏封面 hover 劫持的替代入口），
//      无重复的「复制分享链接」
//   主页重构 U2 + 去双语微标签：侧栏首行同轴（panel-head flex-start /
//      label 顶距 0 / create-btn 负顶距 -6px@20px 行高 + 窄轨复位）、
//      panel-label 去 pg-label 升 14/600 节题、library 双语签摘除、
//      页脚计数退役并入节题（.panel-count），与 style.css 卡件退役项——
//      jsdom 不计算样式，几何锚全走源文本钉板
//   U3：侧栏主导航组（首页/下载/设置，centerView 高亮 + remoteMode 闸）+
//      歌单行降噪（pl-actions 浮出式、pl-meta 只留 N 首）
//   深评 F-b：歌单行摘 role=button/tabindex/行级 keydown（内含原生键=嵌套
//      交互违规，children presentational 还吃 h3 标题语义）——激活点收进
//      .pl-name h3 内嵌真按钮 .pl-name-btn，行 @click 保留鼠标整行可选
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('../../src/api/downloads.js', () => ({
  downloadsApi: {
    mirrorLocalPlaylist: vi.fn(async () => ({})),
    quickDownloadPlaylist: vi.fn(async () => ({})),
    deletePlaylistDownloads: vi.fn(async () => ({})),
  },
}))
vi.mock('../../src/lib/feedback.js', () => ({
  toast: vi.fn(),
  pixelConfirm: vi.fn(async () => true),
}))

import { toast } from '../../src/lib/feedback.js'
import { downloadsApi } from '../../src/api/downloads.js'
import { trapTabKeydown } from '../../src/lib/focus-trap.js'
import PlaylistPanel from '../../src/components/PlaylistPanel.vue'

const writeText = vi.fn(async () => {})
Object.defineProperty(navigator, 'clipboard', {
  value: { writeText },
  configurable: true,
})

// id 非数字非 local/壳——share.js playlistShareUrl 的死链拦截返回 null
const oddPlaylist = { id: 'x_odd', name: '异形单', trackCount: 2, tracks: [{ id: 1 }] }
const numericPlaylist = { id: 777, name: '正常单', trackCount: 2, tracks: [{ id: 1 }] }

let wrapper = null
const mountPanel = (playlist, extraProps = {}) => mount(PlaylistPanel, {
  attachTo: document.body, // ⋯菜单 Teleport 到 body——挂上才能查
  props: { userPlaylists: [playlist], ...extraProps },
  global: { stubs: { GlitchText: true, PixelIcon: true } },
})

// 行内分享键点按（分享键 = 去重后的唯一分享入口）
async function clickShareButton() {
  await wrapper.find('button[aria-label="分享歌单"]').trigger('click')
  await nextTick()
}

beforeEach(() => { vi.clearAllMocks() })
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('PlaylistPanel：分享死链拦截（M2 改道行内分享键）', () => {
  it('url=null 兜底复制文案——不写字面量 null，报成功 toast', async () => {
    wrapper = mountPanel(oddPlaylist)
    await nextTick()
    await clickShareButton()
    await vi.waitFor(() => expect(writeText).toHaveBeenCalled())
    const copied = writeText.mock.calls[0][0]
    expect(copied).not.toBe('null')
    expect(copied).toContain('异形单') // url=null → shareOrCopy 复制 text 兜底
    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.stringContaining('已复制'), 'success'))
  })

  it('正常单照走分享闭环——writeText 收真链 + 成功 toast', async () => {
    wrapper = mountPanel(numericPlaylist)
    await nextTick()
    await clickShareButton()
    // copyText 内 await writeText——成功 toast 挂在剪贴板 resolve 之后的微任务上
    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith('分享链接已复制到剪贴板', 'success'))
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('?playlist=777'))
  })
})

describe('PlaylistPanel：⋯ 菜单换面', () => {
  it('首项「播放歌单」，无「复制分享链接」', async () => {
    wrapper = mountPanel(numericPlaylist)
    await nextTick()
    await wrapper.find('button[aria-label="更多操作"]').trigger('click')
    await nextTick()
    // ⋯ 开态行挂 menu-open 态类——动作键持显的 DOM 事实源
    //（菜单 teleport 到 body 后指针移入菜单时行已失 hover，靠态类兜底）
    expect(wrapper.find('.pl-row').classes()).toContain('pl-row--menu-open')
    const items = [...document.body.querySelectorAll('.playlist-menu .pg-menu-item')]
    const texts = items.map(el => el.textContent)
    expect(texts[0]).toContain('播放歌单')
    expect(texts.some(t => t.includes('复制分享链接'))).toBe(false)
  })
})

// 远端单的本地增删（addedTracks/removedTrackIds 只活 localStorage）必须随
// quick 建队下发——否则服务端枚举 playlist_tracks 时追加曲缺席、墓碑曲照下；
// 且两键无条件发：addedTracks 是服务端对账的权威全集，缺省=无信号、空集=清空
const clickDownload = async () => {
  await wrapper.find('button[aria-label="更多操作"]').trigger('click')
  await nextTick()
  // 菜单 Teleport 到 body——querySelector 拿到的是裸 DOM 不是 wrapper，用原生 click
  const item = [...document.body.querySelectorAll('.playlist-menu .pg-menu-item')]
    .find(el => el.textContent.includes('下载歌单') && !el.textContent.includes('含视频'))
  item.click()
  await vi.waitFor(() => expect(downloadsApi.quickDownloadPlaylist).toHaveBeenCalled())
}

describe('PlaylistPanel：localDelta 出键条件', () => {
  it('纯数字 id 单且有增删 → options.localDelta 携带原对象（投影在 api 层做）', async () => {
    const remotePl = {
      id: 555, name: '远端单', trackCount: 3,
      addedTracks: [{ id: 'yt_abc', name: '追加曲' }],
      removedTrackIds: ['999000'],
    }
    wrapper = mountPanel(remotePl)
    await nextTick()
    await clickDownload()
    const [pid, opts] = downloadsApi.quickDownloadPlaylist.mock.calls.at(-1)
    expect(String(pid)).toBe('555')
    expect(opts.localDelta).toEqual({
      addedTracks: [{ id: 'yt_abc', name: '追加曲' }],
      removedIds: ['999000'],
    })
    expect(downloadsApi.mirrorLocalPlaylist).not.toHaveBeenCalled()
  })

  it('无增删的远端单 → 也发空 localDelta（「清空到零」权威信号须到服务端）', async () => {
    // 两键空数组也是权威信号：服务端拿 addedTracks 对账剪标记行——
    // 条件发送会让「删掉全部本地追加曲」永远到不了服务端，落库行成幽灵
    wrapper = mountPanel(numericPlaylist)
    await nextTick()
    await clickDownload()
    const [, opts] = downloadsApi.quickDownloadPlaylist.mock.calls.at(-1)
    expect(opts.localDelta).toEqual({ addedTracks: [], removedIds: [] })
  })

  it('local_pl_ 本地单走整单镜像——有增删字段也不发 localDelta', async () => {
    const localPl = {
      id: 'local_pl_delta', name: '本地单', trackCount: 1,
      tracks: [{ id: 1, name: 'a' }],
      addedTracks: [{ id: 'yt_x', name: '脏字段' }], // 镜像整体承载，不该再出 delta 键
      removedTrackIds: ['1'],
    }
    wrapper = mountPanel(localPl)
    await nextTick()
    await clickDownload()
    expect(downloadsApi.mirrorLocalPlaylist).toHaveBeenCalledWith(localPl)
    const [, opts] = downloadsApi.quickDownloadPlaylist.mock.calls.at(-1)
    expect('localDelta' in opts).toBe(false)
  })
})

/* ── CSS 源钉板：侧栏首行同轴 + 全局卡件新规（jsdom 不计算样式，只能源读）──
   vitest 侧按 cwd（仓根）相对读，与 watch-stage-ui.spec.mjs 同口径 */
const readSrc = (rel) => readFileSync(join(process.cwd(), rel), 'utf8')

describe('PlaylistPanel 源钉板：首行同轴（B 方案）', () => {
  it('.panel-head flex-start + .panel-label 顶距 0 + .panel-create-btn 负顶距', () => {
    const css = readSrc('src/components/PlaylistPanel.vue')
    // align-items:flex-start + 32px 键负顶距上收
    const head = css.match(/\.panel-head\s*\{[\s\S]*?\}/)?.[0] || ''
    expect(head).toContain('align-items: flex-start')
    // 左 22px 对齐 .side-nav-row 图标轴（12+10），右 14px 与 32px 钮内 15px 图标视觉对称
    expect(head).toContain('padding: 0 14px 0 22px')
    const label = css.match(/\.panel-label\s*\{[\s\S]*?\}/)?.[0] || ''
    expect(label).toContain('padding: 0 0 12px')
    // 去 pg-label 微标签后升格为 14/600 侧栏节题；行高钉 20px 供同心算式取定值
    expect(label).toContain('font-size: 14px')
    expect(label).toContain('font-weight: 600')
    expect(label).toContain('line-height: 20px')
    const btn = css.match(/\.panel-create-btn\s*\{[^}]*\}/)?.[0] || ''
    // 32px 键中心对齐 20px 行高文本行中心：-(32/2 - 20/2) = -6
    expect(btn).toContain('margin: -6px 0 4px')
  })

  it('侧栏标题只留中文「我的歌单」（去 library/pg-label 类），计数并入节题', () => {
    const css = readSrc('src/components/PlaylistPanel.vue')
    expect(css).toContain('<span class="panel-count">{{ userPlaylists.length }}</span>')
    expect(css).not.toContain('library')
    expect(css).not.toContain('pg-label panel-label')
    expect(css).not.toContain('pl-foot')
    expect(css).toContain('panel-count')
    expect(css).not.toContain('} playlists')
  })

  it('窄轨未展开态头行居中：.panel-head 复位右内距 + .panel-create-btn 复位 margin', () => {
    const css = readSrc('src/components/PlaylistPanel.vue')
    const narrow = css.match(/@media \(min-width: 768px\) and \(max-width: 1023\.98px\)[\s\S]*?\n\}/)?.[0] || ''
    // base 左右内距残留会让 center 布局的钮心偏离中心——覆盖必须复位为 0
    const head = narrow.match(/\.panel-head\s*\{[^}]*\}/)?.[0] || ''
    expect(head).toContain('justify-content: center')
    expect(head).toContain('padding: 0')
    expect(narrow).toContain('.app-sidebar:not(.app-sidebar--open) .panel-create-btn')
    expect(narrow).toContain('margin: 0 0 6px')
  })
})

describe('PlaylistPanel：侧栏主导航 + 行降噪（U3）', () => {
  it('主导航三行（首页/下载/设置）渲在歌单区上方，centerView 命中行挂 --active', async () => {
    wrapper = mountPanel(numericPlaylist, { centerView: 'home' })
    await nextTick()
    const rows = wrapper.findAll('.side-nav-row')
    expect(rows.length).toBe(3)
    expect(rows.map(r => r.text())).toEqual(['首页', '下载', '设置'])
    expect(rows[0].classes()).toContain('side-nav-row--active')
    // 当前页行标 aria-current="page"，未命中行不挂该 attr
    expect(rows[0].attributes('aria-current')).toBe('page')
    expect(rows[1].attributes('aria-current')).toBeUndefined()
    // rail 档 label 藏字后 icon-only 行的 accName/tooltip 来源（F-01）
    // 激活行 title 换「已在 X 页」情境提示（F-02）；aria-label 恒纯名不动
    expect(rows.map(r => r.attributes('aria-label'))).toEqual(['首页', '下载', '设置'])
    expect(rows.map(r => r.attributes('title'))).toEqual(['已在首页', '下载', '设置'])
    expect(wrapper.find('.side-nav-sep').exists()).toBe(true)
  })

  it('remoteMode=host 藏「下载」行；centerView=downloads 时保留逃生且高亮', async () => {
    wrapper = mountPanel(numericPlaylist, { remoteMode: 'host' })
    await nextTick()
    expect(wrapper.findAll('.side-nav-row').map(r => r.text())).toEqual(['首页', '设置'])
    wrapper.unmount()

    wrapper = mountPanel(numericPlaylist, { remoteMode: 'host', centerView: 'downloads' })
    await nextTick()
    const dl = wrapper.findAll('.side-nav-row').find(r => r.text() === '下载')
    expect(dl).toBeTruthy()
    expect(dl.classes()).toContain('side-nav-row--active')
  })

  it('remoteMode=off 下「下载」行同渲染（闸只挡 host）', async () => {
    wrapper = mountPanel(numericPlaylist, { remoteMode: 'off' })
    await nextTick()
    expect(wrapper.findAll('.side-nav-row').map(r => r.text())).toContain('下载')
  })

  it('点「设置」行发 nav-view emit 载荷 settings（同型 home/downloads 同约定）', async () => {
    wrapper = mountPanel(numericPlaylist)
    await nextTick()
    const settings = wrapper.findAll('.side-nav-row').find(r => r.text() === '设置')
    await settings.trigger('click')
    expect(wrapper.emitted('nav-view')).toEqual([['settings']])
  })

  it('.pl-row-main 摘 role=button/tabindex：激活点收进 .pl-name 内真按钮 .pl-name-btn', async () => {
    wrapper = mountPanel(numericPlaylist, { selectedPlaylist: numericPlaylist, centerView: 'songs' })
    await nextTick()
    // 非交互外壳：无 role/tabindex（role=button 的 children presentational
    // 曾吃 h3 标题语义且套原生键违规）；行级 keydown 已一并摘除
    const row = wrapper.find('.pl-row-main')
    expect(row.attributes('role')).toBeUndefined()
    expect(row.attributes('tabindex')).toBeUndefined()
    // 整行 @click 保留——鼠标点行任意处仍 emit select-playlist
    await row.trigger('click')
    expect(wrapper.emitted('select-playlist')).toEqual([[numericPlaylist]])
    // h3 内嵌真按钮是键盘可达的「打开歌单」激活点（原生 Enter/Space→click），
    // aria-current 随激活点落键上；.stop 阻冒泡——点名键不再触发行 click 双发
    const nameBtn = wrapper.find('.pl-name .pl-name-btn')
    expect(nameBtn.element.tagName).toBe('BUTTON')
    expect(nameBtn.attributes('type')).toBe('button')
    expect(nameBtn.text()).toBe('正常单')
    expect(nameBtn.attributes('aria-current')).toBe('true')
    await nameBtn.trigger('click')
    expect(wrapper.emitted('select-playlist')).toEqual([[numericPlaylist], [numericPlaylist]])
  })

  it('歌单行零嵌套交互违规 + 行内原生键 Enter 不串行级 emit（行已无任何 keydown 绑）', async () => {
    wrapper = mountPanel(numericPlaylist)
    await nextTick()
    expect(wrapper.find('button button').exists()).toBe(false)
    expect(wrapper.find('[role="button"] button').exists()).toBe(false)
    // 焦点在封面 ▶ 原生 button 上按 Enter：行级 keydown 已随 role=button
    // 摘除——冒泡路径上不再有任何行处理器，select-playlist 无从双发
    const overlay = wrapper.find('.playlist-play-overlay')
    overlay.element.focus()
    await overlay.trigger('keydown.enter')
    expect(wrapper.emitted('select-playlist')).toBeUndefined()
  })

  it('计数并入「我的歌单」节题（.panel-count），页脚 .pl-foot 已摘', async () => {
    wrapper = mountPanel(numericPlaylist)
    await nextTick()
    expect(wrapper.find('.panel-count').text()).toBe('1')
    expect(wrapper.find('.pl-foot').exists()).toBe(false)
  })

  it('行降噪源钉板：.pl-actions 浮出式（opacity:0 + hover/focus-within/菜单开态 显 + hover:none 常显），.pl-meta 只留 N 首', () => {
    const css = readSrc('src/components/PlaylistPanel.vue')
    const actions = css.match(/\.pl-actions\s*\{[^}]*\}/)?.[0] ?? ''
    expect(actions).toContain('opacity: 0')
    expect(css).toContain('.pl-row:hover .pl-actions')
    expect(css).toContain('.pl-row:focus-within .pl-actions')
    // 菜单开态持显：⋯ 菜单 teleport 到 body，指针移入菜单时行已失 hover——态类兜底
    expect(css).toContain('.pl-row--menu-open .pl-actions')
    expect(css).toContain("'pl-row--menu-open': openMenuId === playlist.id")
    const hoverNone = css.match(/@media \(hover: none\)\s*\{[\s\S]*?\n\}/)?.[0] ?? ''
    expect(hoverNone).toContain('opacity: 1')
    expect(hoverNone).toContain('padding-right: 64px')
    // 行块左右对称 10（动作键不再常驻占宽）
    expect(css).toContain('padding: 8px 10px')
    // meta 行只剩「N 首」——创建者并入 .pl-info 的 title 提示
    expect(css).toContain('<p class="pl-meta">{{ playlist.trackCount ?? 0 }} 首</p>')
    expect(css).toContain(':title="`${playlist.name} · ${playlist.creator?.nickname')
  })

  it('窄轨导航源钉板：.side-nav-label display:none 藏字留图标；home/settings PixelIcon 已注册', () => {
    const css = readSrc('src/components/PlaylistPanel.vue')
    // 窄轨未展开态藏文字留图标列——断言窄轨媒体块内的藏字规则存在
    const narrow = css.match(/@media \(min-width: 768px\) and \(max-width: 1023\.98px\)[\s\S]*?\n\}/)?.[0] || ''
    expect(narrow).toContain('.side-nav-label { display: none')
    // 导航行引用的两枚图标必须在 PixelIcon ICONS 表注册（缺注册渲空 path 静默失守）
    const icons = readSrc('src/components/PixelIcon.vue')
    expect(icons).toContain("'home':")
    expect(icons).toContain("'settings':")
  })
})

describe('style.css 源钉板：grid-card 退役项与彩布登记', () => {
  const css = readSrc('src/style.css')

  it('.grid-card-name 去 min-height 死白、封面 img 去 pixelated 锯齿', () => {
    const name = css.match(/\.grid-card-name\s*\{[\s\S]*?\}/)?.[0] || ''
    expect(name).not.toContain('min-height')
    const img = css.match(/\.grid-card-cover img\s*\{[\s\S]*?\}/)?.[0] || ''
    expect(img).not.toContain('image-rendering')
  })

  it('彩布白名单登记 .home-songrow-artist + 反白补丁带回收 label-grey', () => {
    // 不登记 (0,3,0) 白名单的 ink-64 次级文字在彩布上静默不达标
    expect(css).toContain('.app-shell .app-body .home-songrow-artist')
    expect(css).toContain('.app-shell .app-body .home-songrow--playing .home-songrow-artist')
    // 反白行尾键 hover：默认纸色 / glitch accent-on-ink 两态都要接住 playing 行
    expect(css).toContain('.app-shell .home-songrow--playing .row-add-btn:hover')
    expect(css).toContain(':root[data-theme="glitch-restoration"] .app-shell .home-songrow--playing .row-add-btn:hover')
  })

  it('.row-add-btn 显隐组接入 .home-songrow，grid-card 浮层件在位', () => {
    expect(css).toContain('.home-songrow:hover .row-add-btn')
    expect(css).toContain('.home-songrow:focus-within .row-add-btn')
    expect(css).toContain('.grid-card--playing')
    expect(css).toContain('.grid-card-badge')
    expect(css).toContain('.grid-card-play')
  })
})

describe('PlaylistPanel：编辑歌单菜单', () => {
  it('local_pl_ 数字尾点「更多操作」出现「编辑歌单」，回传 id 与 ⋯ 按钮后关菜单', async () => {
    wrapper = mountPanel({ id: 'local_pl_1', name: '本地', trackCount: 0, tracks: [] })
    await nextTick()
    const trigger = wrapper.get('button[aria-label="更多操作"]')
    await trigger.trigger('click')
    await nextTick()
    const items = [...document.body.querySelectorAll('.playlist-menu .pg-menu-item')]
    const texts = items.map(el => el.textContent.replace(/\s+/g, ''))
    expect(texts.some(t => t.includes('编辑歌单'))).toBe(true)
    expect(texts.indexOf('编辑歌单')).toBe(texts.indexOf('播放歌单') + 1)
    const dl = texts.findIndex(t => t.startsWith('下载歌单') && !t.includes('视频'))
    expect(dl).toBe(texts.indexOf('编辑歌单') + 1)
    const editBtn = items.find(el => el.textContent.includes('编辑歌单'))
    editBtn.click()
    await nextTick()
    const emitted = wrapper.emitted('edit-playlist')
    expect(emitted?.[0]?.[0]).toBe('local_pl_1')
    expect(emitted?.[0]?.[1]).toBe(trigger.element)
    expect(document.body.querySelector('.playlist-menu')).toBeNull()
  })

  it('外部导入壳、mix 与数字网易单也显示「编辑歌单」', async () => {
    for (const id of [777, 'local_pl_qq_1', 'local_pl_bili_99', 'local_pl_yt_PLabc', 'local_pl_mix_ab']) {
      wrapper?.unmount()
      document.body.innerHTML = ''
      wrapper = mountPanel({ id, name: 'x', trackCount: 0, tracks: [] })
      await nextTick()
      await wrapper.get('button[aria-label="更多操作"]').trigger('click')
      await nextTick()
      const texts = [...document.body.querySelectorAll('.playlist-menu .pg-menu-item')]
        .map(el => el.textContent.replace(/\s+/g, ''))
      expect(texts.includes('编辑歌单')).toBe(true)
      expect(texts.indexOf('编辑歌单')).toBe(texts.indexOf('播放歌单') + 1)
    }
  })

  it('队列快照、单曲壳没有「编辑歌单」', async () => {
    for (const id of ['saved_queue_1', 'single_song_9']) {
      wrapper?.unmount()
      document.body.innerHTML = ''
      wrapper = mountPanel({ id, name: 'x', trackCount: 0, tracks: [] })
      await nextTick()
      await wrapper.get('button[aria-label="更多操作"]').trigger('click')
      await nextTick()
      const texts = [...document.body.querySelectorAll('.playlist-menu .pg-menu-item')]
        .map(el => el.textContent)
      expect(texts.some(t => t.includes('编辑歌单'))).toBe(false)
    }
  })

  it('源文本用 isEditablePlaylistId，菜单项数随可编辑与网易云分支叠加', () => {
    const src = readSrc('src/components/PlaylistPanel.vue')
    expect(src).toContain('isEditablePlaylistId')
    expect(src).toMatch(/6\s*\+\s*\(isEditablePlaylistId\([^)]*\)\s*\?\s*1\s*:\s*0\)\s*\+\s*\(isNeteasePlaylist\([^)]*\)\s*\?\s*1\s*:\s*0\)/)
  })
})

describe('App.vue 编辑弹窗结构钉', () => {
  it('aria-label、atp-dialog，Escape 关编辑窗', () => {
    const app = readSrc('src/App.vue')
    expect(app).toContain('aria-label="编辑歌单"')
    const at = app.indexOf('aria-label="编辑歌单"')
    const head = app.slice(Math.max(0, at - 400), at)
    expect(head).toContain('atp-dialog')
    expect(head).not.toContain('asp-dialog')
    expect(app).toMatch(/if \(editPlaylistOpen\.value\) \{\s*if \(e\.key === 'Escape'\) \{ e\.preventDefault\(\); closeEditPlaylist\(\) \}/)
  })

  it('焦点在编辑对话框外时 Tab / Shift+Tab 钳进「编辑歌单」', () => {
    const app = readSrc('src/App.vue')
    const gates = app.slice(app.indexOf('if (songFormOpen.value) {'), app.indexOf('const el = e.target'))
    const edit = gates.slice(gates.indexOf('if (editPlaylistOpen.value)'), gates.indexOf('if (createPlaylistOpen.value)'))
    expect(edit).toMatch(/e\.key === 'Tab'/)
    expect(edit).toContain('[role="dialog"][aria-label="编辑歌单"]')
    expect(edit).toMatch(/trapTabKeydown\(\s*e\s*,\s*dialog\s*\)/)
    expect(gates.split('trapTabKeydown').length - 1).toBe(5)

    const realRects = Element.prototype.getClientRects
    Element.prototype.getClientRects = function () { return [{ width: 1 }] }
    try {
      document.body.innerHTML = `
        <button id="out" type="button">外</button>
        <div role="dialog" aria-modal="true" aria-label="编辑歌单">
          <span>编辑歌单</span>
          <button id="edit-close" type="button">关闭</button>
          <input id="edit-name" aria-label="歌单名称" />
        </div>`
      const out = document.getElementById('out')
      const dialog = document.querySelector('[role="dialog"][aria-label="编辑歌单"]')
      out.focus()
      expect(document.activeElement).toBe(out)
      const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
      expect(trapTabKeydown(tab, dialog)).toBe(true)
      expect(tab.defaultPrevented).toBe(true)
      expect(document.activeElement.id).toBe('edit-close')
      out.focus()
      const shift = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
      expect(trapTabKeydown(shift, dialog)).toBe(true)
      expect(document.activeElement.id).toBe('edit-name')
    } finally {
      Element.prototype.getClientRects = realRects
      document.body.innerHTML = ''
    }
  })
})
