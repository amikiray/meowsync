<template>
  <nav class="topnav">
    <div class="topnav-inner">
      <!-- inert：展开层罩住行内控件时被遮键仍在 Tab 序——inert 把它们整簇
           移出焦点环（不能 inert inner：展开层是它的子节点） -->
      <div class="topnav-left" :inert="searchOpen">
        <!-- 移动端：汉堡键呼出歌单库抽屉（lg:hidden 死声明——pg-icobtn 的
             display 在 utilities 层后同特异度胜出，隐藏须走 scoped media） -->
        <button
          class="pg-icobtn pg-icobtn--bare topnav-hamburger"
          @click="$emit('toggle-sidebar')"
          :aria-expanded="sidebarOpen"
          aria-label="歌单库"
          title="打开歌单库"
        ><PixelIcon name="playlist" :size="18" /></button>

        <h1 class="topnav-title">
          <button class="topnav-home" @click="$emit('nav-home')" title="回到首页" aria-label="回到首页">
            <GlitchText text="MeowSync" />
          </button>
        </h1>
      </div>

      <!-- 居中搜索：歌单名 / 歌单ID / 分享URL 三合一 + 输入建议。
           ≤768 脱离 grid 收成 --open 整行展开层（盖标题栏，YTM 同型） -->
      <div class="topnav-search" id="topnav-search" role="search" :class="{ 'topnav-search--open': searchOpen }">
        <!-- 展开层返回键：仅展开态渲染（searchOpen 只在 ≤768 能为真，
             双保险见 scoped CSS 默认 display:none） -->
        <button
          v-if="searchOpen"
          class="pg-icobtn pg-icobtn--bare topnav-search-back"
          aria-label="收起搜索"
          title="收起搜索"
          @click="closeSearch(true)"
        ><PixelIcon name="chev-l" :size="18" /></button>
        <div class="pg-field topnav-search-field">
          <PixelIcon name="search" :size="16" class="topnav-search-icon" />
          <input
            ref="searchInput"
            :value="searchQuery"
            @input="onInput"
            @keydown="onKeydown"
            @focus="onSearchFocus"
            @blur="onSearchBlur"
            type="text"
            placeholder="搜索歌曲、歌单，或粘贴ID/链接"
            class="topnav-search-input"
            autocomplete="off"
            spellcheck="false"
            role="combobox"
            aria-autocomplete="list"
            :aria-expanded="suggestOpen && suggestions.length > 0"
            :aria-activedescendant="activeIndex >= 0 ? `suggest-item-${activeIndex}` : undefined"
            aria-controls="topnav-suggest-list"
          />
          <button
            v-if="searchQuery"
            class="topnav-search-clear"
            title="清除"
            aria-label="清除搜索"
            @mousedown.prevent="clearQuery"
          ><PixelIcon name="close" :size="14" /></button>
          <!-- YTM：提交收进框内右缘（歌单名/ID/链接三合一由 handler 分流） -->
          <button
            class="topnav-search-go"
            :disabled="!searchQuery.trim()"
            title="搜索 / 按ID打开歌单"
            aria-label="搜索"
            @click="handleSearch"
          ><PixelIcon name="chev-r" :size="16" /></button>
          <!-- typeahead 下拉：搜索建议（文本+实体名），↑↓ 可选 -->
          <div v-if="suggestOpen && suggestions.length" class="topnav-suggest" id="topnav-suggest-list" role="listbox">
            <div
              v-for="(item, i) in suggestions"
              :key="`${i}-${item.label}`"
              :id="`suggest-item-${i}`"
              class="topnav-suggest-item"
              :class="{ 'topnav-suggest-item--active': i === activeIndex }"
              role="option"
              :aria-selected="i === activeIndex"
              @mousedown.prevent="pickSuggestion(item)"
              @mousemove="activeIndex = i"
            >
              <span class="topnav-suggest-text">{{ item.label }}</span>
              <span v-if="item.kindText" class="topnav-suggest-kind">{{ item.kindText }}</span>
            </div>
          </div>
        </div>
        <!-- 搜索源切换钮：字段右缘 ↕ 字形——prefSearchSource 是模块级 ref，
             改它裸搜索分派/建议拉取/设置页 chips 全局同切；菜单走 pg-menu
             同构（⋯ 菜单范式：pointerdown 外关、Esc 归还、fixed 翻上兜底） -->
        <button
          ref="srcBtn"
          class="pg-icobtn pg-icobtn--bare topnav-src-btn"
          :title="`搜索源：${srcName}`"
          :aria-label="`搜索源：${srcName}`"
          aria-haspopup="menu"
          :aria-expanded="srcMenuOpen"
          aria-controls="topnav-src-menu"
          @click="toggleSrcMenu"
        ><PixelIcon name="broadcast" :size="18" /><span
          class="topnav-src-tag" aria-hidden="true"
        >{{ srcTag }}</span></button>
        <Teleport to="body">
          <div
            v-if="srcMenuOpen"
            id="topnav-src-menu"
            class="pg-menu topnav-src-menu"
            role="menu"
            aria-label="搜索源"
            :style="srcMenuPos"
            @keydown="cycleMenuItems"
          >
            <div class="pg-menu-head" role="presentation">搜索源</div>
            <button
              v-for="s in SEARCH_SOURCES" :key="s.id"
              class="pg-menu-item"
              role="menuitemradio"
              :aria-checked="s.id === prefSearchSource"
              @click="pickSource(s.id)"
            ><span class="topnav-theme-check" aria-hidden="true"><PixelIcon
              v-if="s.id === prefSearchSource" name="check" :size="12"
            /></span>{{ s.name }}</button>
            <div class="pg-menu-head" role="presentation">qq:/yt:/bili:/netease: 前缀仍可直接搜</div>
          </div>
        </Teleport>
      </div>

      <div class="topnav-actions" :inert="searchOpen">
        <!-- 右簇全量收进单个 ⋯ 菜单：控制器/主题/退出——顶栏只留
             一个触发键；菜单走 pg-menu 族（PlaylistPanel 同口径：
             pointerdown 外关、Esc 焦点归还、fixed 翻上兜底）。
             顺带解开 640px 以下主题胶囊被隐藏后无处可切的死角 -->
        <!-- 窄屏搜索触发键：≤768 搜索行出流，点此整行展开盖标题栏；
             仅 ≤768 可见——scoped media 显隐同汉堡注释坑 -->
        <button
          ref="searchBtn"
          class="pg-icobtn pg-icobtn--bare topnav-search-btn"
          aria-label="搜索"
          title="搜索"
          :disabled="sidebarOpen"
          :aria-expanded="searchOpen"
          aria-controls="topnav-search"
          @click="openSearch"
        ><PixelIcon name="search" :size="18" /></button>

        <button
          ref="menuBtn"
          class="pg-icobtn pg-icobtn--bare topnav-menu-btn"
          title="菜单"
          aria-label="打开菜单"
          aria-haspopup="menu"
          :aria-expanded="menuOpen"
          aria-controls="topnav-menu"
          @click="toggleMenu"
        ><PixelIcon name="kebab" :size="18" /></button>

        <Teleport to="body">
          <div
            v-if="menuOpen"
            id="topnav-menu"
            class="pg-menu topnav-menu"
            role="menu"
            aria-label="导航菜单"
            :style="menuPos"
            @keydown="cycleMenuItems"
          >
            <a
              v-if="remoteMode === 'host'"
              class="pg-menu-item" role="menuitem"
              :href="controllerUrl" target="_blank" rel="noopener"
              title="在新标签页打开手机控制器"
              @click="closeMenu()"
              @auxclick="closeMenu()"
            >控制器</a>
            <!-- remote 未启用指路改双行中文：「状态 + 启用法」一格说完——
                 原 remote: off 英文裸值对中文界面用户是死文案（只报状态
                 不说怎么办）；第二行压 10px 注脚档不入菜单正文层级 -->
            <div
              v-else-if="remoteMode === 'off'"
              class="pg-menu-head topnav-menu-remote"
              role="presentation"
              title="添加 ?mode=host 启用远程控制"
            ><span class="topnav-menu-remote-line">远程控制 · 未启用</span>
            <span class="topnav-menu-remote-note">地址栏加 ?mode=host 启用</span></div>

            <div role="group" aria-label="主题">
              <div class="pg-menu-head" role="presentation">主题</div>
              <button
                v-for="t in THEMES" :key="t.id"
                class="pg-menu-item"
                role="menuitemradio"
                :aria-checked="t.id === currentTheme"
                @click="pickTheme(t.id)"
              ><span class="topnav-theme-check" aria-hidden="true"><PixelIcon
                v-if="t.id === currentTheme" name="check" :size="12"
              /></span>{{ t.name }}</button>
            </div>

            <button
              v-if="authState.enabled && authState.authenticated"
              class="pg-menu-item" role="menuitem"
              @click="pickLogout"
            >退出登录</button>
          </div>
        </Teleport>
      </div>
    </div>
  </nav>
</template>

<script>
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { musicApi } from '../api/music.js'
import { isBilibiliInput, isYouTubeInput, isQQInput, extractQQPlaylistId, extractBiliFavlistId, extractYouTubePlaylistId, extractYouTubeId, isSongmidLike, extractNeteaseSongId, YT_ID_RE } from '../lib/url.js'
import { THEMES, currentTheme, setTheme } from '../lib/theme.js'
import { prefSearchSource, SEARCH_SOURCES } from '../lib/prefs.js'
import { authState } from '../lib/auth-state.js'
import { authApi } from '../api/auth.js'
import { cycleMenuItems } from '../lib/focus-trap.js'
import PixelIcon from './PixelIcon.vue'
import GlitchText from './GlitchText.vue'

export default {
  name: 'TopNavigation',
  components: { PixelIcon, GlitchText },
  props: {
    searchQuery: {
      type: String,
      default: ''
    },
    // 侧栏抽屉态：喂汉堡键 aria-expanded + ≤768 搜索键禁用闸——
    // sidebar-scrim/抽屉层序压在顶栏（z-topnav）之上，遮罩下的
    // 搜索展开层开了也看不见，宁可禁点不留视觉死开关
    sidebarOpen: {
      type: Boolean,
      default: false
    },
    remoteMode: {
      type: String,
      default: 'off'
    },
    // 「当前屏是结果页」戳：切源要不要原地重搜只认它——页外切源只调
    // 偏好不打扰当前视图（watch/歌单均无「重搜」语义可消费）
    isSearchView: {
      type: Boolean,
      default: false
    }
  },
  emits: ['toggle-sidebar', 'nav-home', 'search', 'search-by-id', 'search-song', 'search-netease', 'search-bili', 'search-bili-songs', 'search-yt', 'search-yt-songs', 'search-qq', 'search-qq-pl', 'search-qq-songs', 'update:searchQuery'],
  setup(props, { emit }) {
    const controllerUrl = window.location.origin + window.location.pathname + '?mode=controller'

    // 从URL或文本中提取歌单ID：网易云 ?id= / 本站歌单分享链 ?playlist(s)= / 纯数字。
    // 不收 song=——那是本站单曲分享参数（SongList/WatchView 生成 ?song=<id>&view=watch），
    // 收进来会把单曲链错当歌单去预览
    const extractPlaylistId = (input) => {
      const urlMatch = input.match(/[?&](?:id|playlist|playlists)=(\d+)/)
      if (urlMatch) return urlMatch[1]
      if (/^\d+$/.test(input.trim())) return input.trim()
      return null
    }

    // B 站输入识别先收口到 lib/url（点歌框与顶栏同一条判定，防两处漂移）
    // 搜索或直接按ID/URL加载歌单。
    // queryOverride：pickSource 的剥壳重搜把裸词塞进来——props.searchQuery 是
    // 父级 v-model，emit('update:searchQuery') 后本轮读不到新值；而模板
    // @click 直绑会把 MouseEvent 塞进形参——非串一律回落 prop
    const handleSearch = (queryOverride) => {
      const query = (typeof queryOverride === 'string' ? queryOverride : props.searchQuery).trim()
      if (!query) return
      // 提交即废弃建议——否则在途 fetch 回包会把已关的下拉重新顶开遮挡结果
      cancelSuggest()
      suggestions.value = []
      suggestOpen.value = false
      // 移动端提交即收展开层：结果页接管全屏，悬空的输入框挡结果还偷焦点。
      // 提在分派前统一收——URL/歌单/关键词各 emit 分支全覆盖；
      // restoreFocus 归还触发钮（与 Esc 同律），桌面 searchOpen 恒 false 是空操作
      closeSearch(true)
      // ── 源前缀簇：bili:/netease:/qq:/yt:（163:/wy: 是 netease: 同义别名）──
      // 前缀=显式源声明，先于一切整串判别剥壳——整串域名谓词不认前缀：
      // 'netease:b23.tv/x' 会被 b23.tv 命中连壳送进 resolve（服务端锚定
      // 正则 ^b23\.tv/ 被前缀挡 → 必死 400），netease:/yt: 前缀内的
      // y.qq.com 歌单链会被 extractQQPlaylistId 抢去 search-qq-pl。
      // 声明了源就本域消化：前缀内本域可解形态走各自既有 resolve/导入链
      // （bili:→resolve、qq:→resolve/歌单、yt:→resolve/歌单），异源形态
      // 一律按本域关键词搜；netease: 载荷恒为去前缀关键词。后序整串判别
      // 只见无前缀输入，不再抢道
      if (/^bili[:：]\s*$/i.test(query)) return
      const biliPref = query.match(/^bili[:：](.+)$/i)
      if (biliPref) {
        const kw = biliPref[1].trim()
        if (!kw) return
        if (extractBiliFavlistId(kw) || isBilibiliInput(kw)) {
          emit('search-bili', kw)
          return
        }
        emit('search-bili-songs', kw)
        return
      }
      // netease: 前缀=显式网易云语法——「搜索源」偏好切走后强制回网易云
      // 双腿的逃生口：裸 'search' 事件走 handleSearch 按偏好分派，本事件
      // 直达网易云 handler 绕过它；前缀内链接/id 不二次分派（要直达就
      // 别加前缀），异源链同样只当关键词
      if (/^(?:netease|163|wy)[:：]\s*$/i.test(query)) return
      const nePref = query.match(/^(?:netease|163|wy)[:：](.+)$/i)
      if (nePref) {
        const kw = nePref[1].trim()
        if (!kw) return
        emit('search-netease', kw)
        return
      }
      // qq: 前缀=QQ 语法（与点歌台同记号）：前缀内歌单链/mid 形态/单曲
      // 链接走各自 resolve 直解（歌单语境先于单曲，与整串判别同序），
      // 其余关键词走 QQ 曲库搜索（结果落顶部搜索的 songs 结果区）
      if (/^qq[:：]\s*$/i.test(query)) return
      const qqPref = query.match(/^qq[:：](.+)$/i)
      if (qqPref) {
        const kw = qqPref[1].trim()
        if (!kw) return
        const qqPlInPref = extractQQPlaylistId(kw)
        if (qqPlInPref) {
          emit('search-qq-pl', qqPlInPref)
          return
        }
        if (isQQInput(kw) || isSongmidLike(kw)) {
          emit('search-qq', isQQInput(kw) ? kw : `qq:${kw}`)
          return
        }
        emit('search-qq-songs', kw)
        return
      }
      // yt: 前缀=YouTube 语法（与 qq: 同记号）：前缀内歌单链/URL/裸
      // videoId 走既有 resolve/歌单导入链（search-yt 事件），其余关键词
      // 走 YouTube 曲库搜索（search-yt-songs——结果落顶部搜索的 songs
      // 结果区）
      if (/^yt[:：]\s*$/i.test(query)) return
      const ytPref = query.match(/^yt[:：](.+)$/i)
      if (ytPref) {
        const kw = ytPref[1].trim()
        if (!kw) return
        if (extractYouTubePlaylistId(kw) || extractYouTubeId(kw)) {
          emit('search-yt', kw)
          return
        }
        // 纯数字 11 位 videoId：extractYouTubeId 裸分支拒收（防与网易云 id
        // 撞型）——yt: 前缀已是显式源声明，改写 ?yt= 分享链形态送达，服务端
        // extractYouTubeId 的 YT_URL_RES 同表可解（extractYouTubeId 本体不动）
        if (YT_ID_RE.test(kw)) {
          emit('search-yt', `?yt=${kw}`)
          return
        }
        emit('search-yt-songs', kw)
        return
      }
      // ── 整串判别（无前缀输入）──
      // B 站收藏夹链接先于视频判定——favlist/medialist URL 也含 bilibili.com，
      // 顺序错了会被单曲导入抢走再被服务端弹回
      if (extractBiliFavlistId(query)) {
        emit('search-bili', query) // 载荷原样透传——App 层 importBilibiliOrFav 再分单曲/收藏夹
        return
      }
      if (isBilibiliInput(query)) {
        emit('search-bili', query)
        return
      }
      // YouTube 歌单链先于单曲判定——watch?v=&list= 复合链的歌单语境
      // 更具体（载荷原样透传，App 层 importYouTubeOrPlaylist 再分单曲/歌单）
      if (extractYouTubePlaylistId(query)) {
        emit('search-yt', query)
        return
      }
      if (isYouTubeInput(query)) {
        emit('search-yt', query)
        return
      }
      // QQ 歌单链接先于单曲/网易云判定——taoge.html?id=N 的 ?id= 会被
      // extractPlaylistId 当网易云歌单 id 抢走
      const qqPlaylistId = extractQQPlaylistId(query)
      if (qqPlaylistId) {
        emit('search-qq-pl', qqPlaylistId)
        return
      }
      if (isQQInput(query)) {
        emit('search-qq', query)
        return
      }
      // 单曲链接先于歌单 id 提取——music.163.com/song?id=N 的 ?id= 会撞
      // extractPlaylistId 的歌单兜底；裸数字仍按歌单惯例走（限含 song 的输入）
      if (/song/i.test(query)) {
        const songId = extractNeteaseSongId(query)
        if (songId) {
          emit('search-song', songId)
          return
        }
      }
      const playlistId = extractPlaylistId(query)
      emit(playlistId ? 'search-by-id' : 'search', playlistId || query, query)
    }

    // ── 搜索建议（YTM typeahead） ──
    const searchInput = ref(null)
    const suggestions = ref([])
    const suggestOpen = ref(false)
    const activeIndex = ref(-1)
    let suggestTimer = null
    let suggestAbort = null
    let suggestSeq = 0

    // 各实体组的标签（纯文本——印刷稿里图标让位给字排）
    const SUGGEST_KINDS = [
      ['songs', '歌曲', 'name'],
      ['artists', '艺人', 'name'],
      ['albums', '专辑', 'name'],
      ['playlists', '歌单', 'name']
    ]

    const mapSuggestions = (result) => {
      const items = []
      if (Array.isArray(result?.allMatch)) {
        for (const m of result.allMatch.slice(0, 6)) {
          if (m?.keyword) items.push({ label: m.keyword, kindText: '' })
        }
      }
      for (const [key, kindText, field] of SUGGEST_KINDS) {
        if (!Array.isArray(result?.[key])) continue
        for (const e of result[key].slice(0, 3)) {
          const label = e?.[field]
          if (label && !items.some(it => it.label === label)) {
            items.push({ label, kindText })
          }
        }
      }
      return items.slice(0, 8)
    }

    // 建议取消闸：清定时器 + 断在途请求 + 序号+1——
    // clear/submit/ID输入后，在途响应不得再把下拉弹回来
    const cancelSuggest = () => {
      clearTimeout(suggestTimer)
      suggestAbort?.abort()
      suggestAbort = null
      suggestSeq++
      activeIndex.value = -1
    }

    // 建议源跟随「搜索源」偏好：四源建议端点产出同一归一形
    // {allMatch:[{keyword}],…}（mapSuggestions 对缺组容错），分派在
    // 拉取口一处收口——onInput 的直达抑制表不随源变（前缀/link 本就直达）
    const SUGGEST_BY_SOURCE = {
      netease: (q, sig) => musicApi.searchSuggest(q, sig),
      qq: (q, sig) => musicApi.searchQQSuggest(q, sig),
      yt: (q, sig) => musicApi.getYouTubeSuggest(q, sig),
      bili: (q, sig) => musicApi.getBiliSuggest(q, sig),
    }
    const fetchSuggestions = async (query) => {
      suggestAbort?.abort()
      const seq = ++suggestSeq
      const ctrl = new AbortController()
      suggestAbort = ctrl
      try {
        const fetcher = SUGGEST_BY_SOURCE[prefSearchSource.value] || SUGGEST_BY_SOURCE.netease
        const result = await fetcher(query, ctrl.signal)
        if (seq !== suggestSeq) return
        suggestions.value = mapSuggestions(result)
        activeIndex.value = -1
        suggestOpen.value = suggestions.value.length > 0
      } catch {
        if (seq === suggestSeq) suggestions.value = []
      }
    }

    // 切源即回收建议面：残留列表是上一源的产物，挂在新源语境下展示是脏态；
    // 在途旧源回包也不得落地——cancelSuggest 的 seq 闸同一条链
    watch(prefSearchSource, () => {
      cancelSuggest()
      suggestions.value = []
      suggestOpen.value = false
    })

    const onInput = (e) => {
      emit('update:searchQuery', e.target.value)
      closeSrcMenu() // 输入意图优先：源菜单让位——打字照常弹建议，俩浮层不叠
      const q = e.target.value.trim()
      cancelSuggest()
      // 纯数字/歌单链接/B站（视频与收藏夹）/YouTube（视频与歌单）/QQ 输入走直达路径，不弹建议；
      // qq:/yt:/bili:/netease: 前缀语法同样直达——输入即分流意图，建议词对前缀语法没有消费面
      if (!q || extractPlaylistId(q) || isBilibiliInput(q) || isYouTubeInput(q)
        || isQQInput(q) || extractQQPlaylistId(q) || extractBiliFavlistId(q)
        || extractYouTubePlaylistId(q) || /^qq[:：]/i.test(q) || /^yt[:：]/i.test(q) || /^bili[:：]/i.test(q)
        || /^(?:netease|163|wy)[:：]/i.test(q)) {
        suggestions.value = []
        suggestOpen.value = false
        return
      }
      suggestTimer = setTimeout(() => fetchSuggestions(q), 250)
    }

    const onSearchFocus = () => {
      closeMenu() // 「/」快捷键开着菜单聚焦搜索：建议下拉会与菜单同窗叠盖
      closeSrcMenu() // 源切换菜单同律——聚焦即输入语境，浮层只留建议
      if (suggestions.value.length) suggestOpen.value = true
    }

    // blur 延迟由 @mousedown.prevent 承担——mousedown 先于 blur 且不转移焦点
    const onSearchBlur = () => {
      suggestOpen.value = false
      cancelSuggest() // 在途请求回包不得重开下拉
    }

    const pickSuggestion = (item) => {
      cancelSuggest()
      suggestions.value = []
      suggestOpen.value = false
      emit('update:searchQuery', item.label)
      emit('search', item.label)
      // 选完联想同样收层（与提交同律——pick 即一次提交）；焦点归还触发钮
      closeSearch(true)
    }

    const clearQuery = () => {
      cancelSuggest()
      emit('update:searchQuery', '')
      suggestions.value = []
      suggestOpen.value = false
      searchInput.value?.focus()
    }

    // ── 窄屏搜索展开层（≤768）：触发键 → --open 整行绝对定位层盖顶栏 ──
    const searchOpen = ref(false)
    const searchBtn = ref(null)

    const openSearch = () => {
      // 抽屉开着时遮罩盖住整条顶栏——展开层开了也看不见还偷焦点；
      // 钮上 :disabled 挡点击，本闸挡 focusSearch 的键盘/程序路径（双保险）
      if (props.sidebarOpen) return
      searchOpen.value = true
      // 层在 v-if/class 翻转后才挂载可见——nextTick 接焦
      nextTick(() => searchInput.value?.focus())
    }

    // Esc/返回键收层归还触发键焦点——等 nextTick：inert 随 searchOpen=false
    // 的 DOM 更新才摘除，同步 focus 会砸在仍 inert 的 searchBtn 上被静默丢弃
    const closeSearch = (restoreFocus = false) => {
      const was = searchOpen.value
      searchOpen.value = false
      if (restoreFocus && was) nextTick(() => searchBtn.value?.focus({ preventScroll: true }))
    }

    const focusSearch = () => {
      // ≤768 输入框收在展开层里（display:none 直 focus 静默失能）——先展开再接焦
      if (matchMedia('(max-width: 768px)').matches) openSearch()
      else searchInput.value?.focus()
    }

    // IME 合成中（拼音选词）按 Enter 不应触发搜索
    const onSearchEnter = (e) => {
      if (e.isComposing || e.keyCode === 229) return
      cancelSuggest()
      suggestOpen.value = false
      handleSearch()
    }

    // combobox 键盘交互：↓↑ 在建议间移动，Enter 选中或搜索，Esc 关下拉
    const onKeydown = (e) => {
      if (e.isComposing || e.keyCode === 229) return
      if (suggestOpen.value && suggestions.value.length) {
        // aria-activedescendant 语义要求激活项可见——下拉限高内滚后须跟随滚动
        const scrollActiveIntoView = () => {
          nextTick(() => {
            document.getElementById(`suggest-item-${activeIndex.value}`)?.scrollIntoView({ block: 'nearest' })
          })
        }
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          activeIndex.value = (activeIndex.value + 1) % suggestions.value.length
          scrollActiveIntoView()
          return
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault()
          activeIndex.value = (activeIndex.value - 1 + suggestions.value.length) % suggestions.value.length
          scrollActiveIntoView()
          return
        }
        if (e.key === 'Enter' && activeIndex.value >= 0 && suggestions.value[activeIndex.value]) {
          e.preventDefault()
          pickSuggestion(suggestions.value[activeIndex.value])
          return
        }
      }
      if (e.key === 'Enter') onSearchEnter(e)
      else if (e.key === 'Escape') {
        if (suggestOpen.value) {
          // 建议开着时 Esc 原位消化只关下拉并打 defaultPrevented 戳，
          // 防止冒泡到 window onMenuKeydown 一键把移动端搜索层也顺手关掉
          e.preventDefault()
          suggestOpen.value = false
          activeIndex.value = -1
        } else if (searchOpen.value) {
          // 建议已关时再按 Esc = 收整层展开态（焦点归还触发键）
          e.preventDefault()
          closeSearch(true)
        } else {
          activeIndex.value = -1
        }
      }
    }

    // ── 右簇 ⋯ 菜单 ──
    const menuBtn = ref(null)
    const menuOpen = ref(false)
    const menuPos = ref({})

    const toggleMenu = () => {
      if (menuOpen.value) { closeMenu(); return }
      const rect = menuBtn.value?.getBoundingClientRect?.()
      if (!rect) return
      // 菜单高按可见行数估（item≈39/head≈36）：下方放不下翻到上方
      const rows = (props.remoteMode === 'host' || props.remoteMode === 'off' ? 1 : 0)
        + 1 + THEMES.length
        + (authState.enabled && authState.authenticated ? 1 : 0)
      // remote 指路格是双行块（状态+注脚）——比单行 head 多占 ~14px
      const h = rows * 39 + 8 + (props.remoteMode === 'off' ? 14 : 0)
      menuPos.value = {
        top: (rect.bottom + 4 + h <= window.innerHeight
          ? rect.bottom + 4 : Math.max(8, rect.top - h - 4)) + 'px',
        // 右缘对齐触发键右缘——菜单从顶栏右簇向左展开
        right: Math.max(8, window.innerWidth - rect.right) + 'px'
      }
      closeSrcMenu() // 与源切换菜单互斥——顶栏浮层同窗只存一（对侧同律关本菜单）
      menuOpen.value = true
      // 菜单 teleport 到 body 末尾——不主动移焦，键盘 Tab 会穿进菜单底下
      // 的页面内容；开菜单即聚焦第一项（.pg-menu-item 均真实 button/a，
      // 编程聚焦在鼠标点击后不出 :focus-visible 环，鼠标用户无感）
      nextTick(() => document.querySelector('#topnav-menu .pg-menu-item')?.focus())
    }

    const closeMenu = (restoreFocus = false) => {
      const was = menuOpen.value
      menuOpen.value = false
      if (restoreFocus && was) menuBtn.value?.focus({ preventScroll: true })
    }

    // 主题切换没有「下一跳」接管焦点——与 Esc 同为解散语义，归还触发键
    const pickTheme = (id) => { setTheme(id); closeMenu(true) }
    const pickLogout = () => { closeMenu(); logout() }

    // ── 搜索源切换菜单（搜索框右缘钮）──
    // prefSearchSource 是模块级 ref——改它即全局生效（裸搜索分派/建议拉取/
    // 设置页 chips 同步变脸）；菜单本体与 ⋯ 菜单同一套 pg-menu 行为范式
    const srcBtn = ref(null)
    const srcMenuOpen = ref(false)
    const srcMenuPos = ref({})
    // LS/远端可能推来白名单外值——normSearchSource 已在 prefs 读取侧归一，
    // 这里再兜底 '网易云' 是同口径双保险（查表 miss 不裸显 id）
    const srcName = computed(() =>
      SEARCH_SOURCES.find(s => s.id === prefSearchSource.value)?.name || '网易云')
    // 钮上徽牌显英文全称：用户指定 NetEase/QQ/YouTube/BiliBili——
    // 短记号案（163/YT/B站）已被推翻，全名免记映射；钮宽随内容走
    // （width:auto 档，见 .topnav-src-btn）。读屏走 aria-label 的全名不受影响
    const SRC_TAG = { netease: 'NetEase', qq: 'QQ', yt: 'YouTube', bili: 'BiliBili' }
    const srcTag = computed(() => SRC_TAG[prefSearchSource.value] || '')

    const toggleSrcMenu = () => {
      if (srcMenuOpen.value) { closeSrcMenu(); return }
      const rect = srcBtn.value?.getBoundingClientRect?.()
      if (!rect) return
      // 开菜单=输入面被接管——在途建议与已开下拉都是旧语境（与提交同律）
      cancelSuggest()
      suggestions.value = []
      suggestOpen.value = false
      closeMenu() // 与 ⋯ 菜单互斥（对侧 toggleMenu 同律关本菜单）
      // 菜单高按可见行数估（item≈39/head≈36）：源项 + 头行 + 尾注行——
      // 下方放不下翻到上方
      const h = SEARCH_SOURCES.length * 39 + 2 * 36 + 8
      srcMenuPos.value = {
        top: (rect.bottom + 4 + h <= window.innerHeight
          ? rect.bottom + 4 : Math.max(8, rect.top - h - 4)) + 'px',
        // 右缘对齐触发键右缘——与 ⋯ 菜单同口径
        right: Math.max(8, window.innerWidth - rect.right) + 'px'
      }
      srcMenuOpen.value = true
      // 菜单 teleport 到 body 末尾——开即聚焦第一项（⋯ 菜单同律，编程聚焦
      // 在鼠标点击后不出 :focus-visible 环，鼠标用户无感）
      nextTick(() => document.querySelector('#topnav-src-menu .pg-menu-item')?.focus())
    }

    const closeSrcMenu = (restoreFocus = false) => {
      const was = srcMenuOpen.value
      srcMenuOpen.value = false
      if (restoreFocus && was) srcBtn.value?.focus({ preventScroll: true })
    }

    // 切源没有「下一跳」接管焦点——与 pickTheme 同为解散语义，归还触发键
    const pickSource = (id) => {
      // 同源点选=无变化：偏好没变就没有「重搜」语义，重发只会拿同词同源
      // 再烧一遍上游——先记差再落定
      const changed = id !== prefSearchSource.value
      prefSearchSource.value = id // 先落定偏好——handleSearch 分派读到的是新源
      closeSrcMenu(true)
      // 结果页上切源=按新源原地重搜（「换源不换屏」的直觉兑现）；
      // 页外切源只调偏好不打扰当前屏，空词无「重搜」语义同样不触发。
      // handleSearch 自带 cancelSuggest+closeSearch 清空链，不用重复收
      if (!changed || !props.isSearchView) return
      const raw = props.searchQuery.trim()
      if (!raw) return
      // 前缀词剥壳重搜：'qq:晴天' 直走 handleSearch 会命中前缀分支仍搜旧源
      // =空转——先把框词同步剥壳，再对裸词重跑整条分派（无前缀裸词落底部
      // 整串判别→'search' emit 按新偏好分派；裸词自带的链接形态照旧直达）。
      // 前缀表与 handleSearch 各分支/useAddToPlaylist 同口径（含 163/wy
      // 同义别名与全角冒号），无共享常量故内联
      if (/^(?:bili|netease|163|wy|qq|yt)[:：]/i.test(raw)) {
        const bare = raw.replace(/^(?:bili|netease|163|wy|qq|yt)[:：]/i, '').trim()
        emit('update:searchQuery', bare)
        // 空壳前缀（'qq:'）剥完无词可搜——与 handleSearch 空载早退同口径
        if (bare) handleSearch(bare)
        return
      }
      handleSearch()
    }

    // pointerdown 先于 click 且不受 @click.stop 影响——豁免菜单本体与触发键
    const onDocPointerDown = (e) => {
      if (!(e.target instanceof Element)) return
      if (e.target.closest('.topnav-menu, .topnav-menu-btn, .topnav-src-menu, .topnav-src-btn')) return
      closeMenu()
      closeSrcMenu()
    }
    // Esc 解散菜单；焦点归还仅在焦点还在菜单/触发键内时进行——
    // 用户已把焦点挪去搜索框等别处时不得强拽（/ 快捷键开着菜单聚焦
    // 搜索的场景，Esc 关菜单不应夺走输入焦点）
    const onMenuKeydown = (e) => {
      // App onGlobalKeydown（window、setup 同步注册——先于本监听）已消费的
      // Esc 带 defaultPrevented 戳：confirm/弹窗结算的那发按键不再收第二层。
      // IME 合成期（取消候选词）同样放行不误关浮层。
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229) return
      const ae = document.activeElement
      // 两菜单互斥不并存——一发 Esc 只收开着的那层，收完即出
      if (srcMenuOpen.value) {
        closeSrcMenu(ae === srcBtn.value || !!ae?.closest?.('#topnav-src-menu'))
        return
      }
      if (menuOpen.value) {
        closeMenu(ae === menuBtn.value || !!ae?.closest?.('#topnav-menu'))
        return
      }
      // 移动端（≤768px）搜索展开层：焦点移出输入框（如 Tab 到返回/来源键或选完源
      // 焦点回到 srcBtn）后按 Esc 也能正常关闭搜索浮层
      if (searchOpen.value && !suggestOpen.value) {
        e.preventDefault()
        closeSearch(true)
      }
    }

    // 直传 closeMenu 会把 Event 对象塞进 restoreFocus 形参（真事件源→真值
    // →resize 时强拽焦点）——必须包箭头，同 PlaylistPanel closeOnScroll 注释坑
    const onResizeClose = () => { closeMenu(); closeSrcMenu() }

    // 离开 ≤768 强收展开层——宽档搜索行回归常驻 grid，残留的 --open
    // 绝对定位样式只在 ≤768 media 块内生效本无害，但 searchOpen 悬真
    // 会让返回键挂在常驻行里、触发键 aria-expanded 失真
    let searchMq
    const onSearchMq = (e) => { if (!e.matches) closeSearch() }

    onMounted(() => {
      document.addEventListener('pointerdown', onDocPointerDown)
      window.addEventListener('keydown', onMenuKeydown)
      // 触发键贴右窗缘随视口漂移；resize 菜单位置即过期
      window.addEventListener('resize', onResizeClose)
      searchMq = matchMedia('(max-width: 768px)')
      searchMq.addEventListener('change', onSearchMq)
    })
    onBeforeUnmount(() => {
      clearTimeout(suggestTimer)
      suggestAbort?.abort()
      document.removeEventListener('pointerdown', onDocPointerDown)
      window.removeEventListener('keydown', onMenuKeydown)
      window.removeEventListener('resize', onResizeClose)
      searchMq?.removeEventListener('change', onSearchMq)
    })

    // 登出：作废服务端 session 后整页重载（与登录成功同一收束路径）。
    // 网络失败时 HttpOnly cookie 前端删不掉——重载后 status 若仍认证会
    // 直接回应用（登出未生效），而非误以为已登出，这比重载进死门好
    const logout = async () => {
      try { await authApi.logout() } catch { /* 服务端登出可能未生效 */ }
      authState.authenticated = false
      window.location.reload()
    }

    return {
      controllerUrl,
      authState,
      THEMES,
      currentTheme,
      menuBtn,
      menuOpen,
      menuPos,
      toggleMenu,
      closeMenu,
      pickTheme,
      pickLogout,
      cycleMenuItems,
      extractPlaylistId,
      handleSearch,
      onKeydown,
      activeIndex,
      searchInput,
      suggestions,
      suggestOpen,
      onInput,
      onSearchFocus,
      onSearchBlur,
      pickSuggestion,
      clearQuery,
      focusSearch,
      searchOpen,
      searchBtn,
      openSearch,
      closeSearch,
      SEARCH_SOURCES,
      prefSearchSource,
      srcName,
      srcTag,
      srcBtn,
      srcMenuOpen,
      srcMenuPos,
      toggleSrcMenu,
      closeSrcMenu,
      pickSource
    }
  }
}
</script>

<style scoped>
/* 纸面 masthead：一行高度 + 墨色发丝下缘 */
.topnav {
  flex-shrink: 0;
  /* ≤768 搜索展开层 absolute inset:0 锚此（锚 inner 会被 max-width 帽
     缩出两侧露底） */
  position: relative;
  /* 显式层序 --z-topnav（style.css :root 令牌，fallback 20 保底令牌缺席期）：
     watch 舞台的 backdrop-filter 让顶栏自成堆叠上下文，z-index:auto 时顶栏
     与后渲染的 .app-body 各归一层——watch 主区溢出元素会把建议下拉压在底下。
     给 20 顶栏恒在主区之上；侧栏抽屉组（scrim 950/抽屉 1000）仍压在它之上，
     配套闸是搜索键的 sidebarOpen 禁用（菜单级层序归 teleport 出去的
     --z-menu 管线，不受此值限幅） */
  z-index: var(--z-topnav, 20);
  /* 横屏刘海侧让位：viewport-fit=cover 下左缘 ~47px 死区 */
  padding: 0 max(16px, env(safe-area-inset-right, 0px)) 0 max(16px, env(safe-area-inset-left, 0px));
  border-bottom: var(--hairline);
  background: var(--paper);
}

/* 三栏 grid：左右各占 1fr，中栏 auto——搜索组锚定真中线，
   不再随右簇宽度漂移（旧 flex:1 居中的是"剩余空间"不是整栏）。
   侧列不设 min-width:0：列宽下限=内容 min-content，空间不足时
   中列先收缩（字段 max-width:100%），侧簇永不溢出侵入中列 */
.topnav-inner {
  height: 56px;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 16px;
}

/* ≥1024 全宽 masthead：左列 = --sidebar-w（logo 占侧栏宽），中列起点 =
   侧栏缘 + --page-pad-x（搜索起点对齐主区内容起点），右簇 1fr 贴右窗缘
   （外层 .topnav 右槽 16 全档保留）。column-gap 归零让左列缘严落侧栏缘——
   定宽轨同旧注：左簇增肥超列宽会溢出侵入中列（当前 ~186px 裕量充足）。
   顶栏左槽归零改由 .topnav-left 自带 pad 供（刘海区 env 同律）。
   watch（无侧栏）几何不变——顶栏跨视图锚不跳位 */
@media (min-width: 1024px) {
  .topnav { padding-left: 0; }
  .topnav-inner {
    /* 中列轨吃整组 max-content（480 字段 + 8 + 徽牌钮）——480px 帽会把
       源钮宽度从字段里扣（实用仅 ~390）；min 0 保持不足时可缩、左缘锚
       侧栏缘 + page-pad-x 不变 */
    grid-template-columns: var(--sidebar-w, 260px) minmax(0, max-content) 1fr;
    column-gap: 0;
  }
  .topnav-left { padding-left: max(22px, env(safe-area-inset-left, 0px)); }
  /* 与 HomeFeed .home-feed 的 --feed-bleed 同式（100vw − --sidebar-w ≡ .app-main 100cqw），
     宽屏主区居中时搜索栏左缘仍与下方「接着听」严密同轴 */
  .topnav-search {
    justify-content: flex-start;
    padding-left: max(var(--page-pad-x, 20px), calc((100vw - var(--sidebar-w, 260px) - var(--feed-max, 1280px)) / 2));
  }
}

.topnav-left {
  display: flex;
  align-items: center;
  gap: 16px;
}

.topnav-hamburger {
  flex-shrink: 0;
}
/* ≥lg 侧栏是常驻静态列，抽屉键退场——不能用 lg:hidden：
   .pg-icobtn{display:inline-flex} 在 utilities 层后同特异度后序胜出 */
@media (min-width: 1024px) {
  .topnav-hamburger { display: none; }
}

.topnav-title {
  font-family: var(--font-display);
  font-size: 20px;
  font-weight: 700;
  letter-spacing: .01em;
  color: var(--ink);
  white-space: nowrap;
  flex-shrink: 0;
  display: flex;
  align-items: baseline;
  gap: 8px;
}

/* 标题即回首页键：剥掉 button UA 皮，只吃排版继承 */
.topnav-home {
  font: inherit;
  letter-spacing: inherit;
  color: inherit;
  background: none;
  border: 0;
  padding: 0;
  cursor: pointer;
  transition: color .5s var(--ease-ink);
}
.topnav-home:hover { color: var(--accent-magenta-ink); } /* 文字键 hover = accent 字色 */

.topnav-search {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

/* 输入框 + 图标 + 清除键 + 建议下拉的定位容器 */
.topnav-search-field {
  position: relative;
  width: 480px;
  max-width: 100%; /* 大于可用中列时收缩；width:min() 的 % 与 auto 列宽循环依赖会塌成 input 固有宽 */
}

/* 源切换钮：跟在字段后吃 .topnav-search 的 8px gap——中列收紧时
   字段先收（max-width:100%）；钮不被压变形的 flex-shrink:0 由
   .pg-icobtn 基类供给，此档不重复声明。
   徽牌入钮后定宽 32 装不下「图标+徽牌文字」——放宽到内容宽（≤768
   展开层里字段 flex:1 会让位，钮不会被顶出展开行）。
   gap 6px：用户要求图标与徽牌间明显间距 */
.topnav-src-btn { width: auto; padding: 0 8px; gap: 6px; }
.topnav-src-tag {
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: .04em;
  color: var(--ink-64); /* 徽牌弱于钮内图标墨色——识别靠记号不靠抢眼 */
  white-space: nowrap;
}

/* 尾注是菜单最后一格：pg-menu-head 的默认底发丝会与菜单自身边框
   叠出双线——翻面由上一项的 border-bottom 分隔，底边削掉 */
.topnav-src-menu .pg-menu-head:last-child { border-bottom: none; }

.topnav-search-icon {
  margin-left: 10px;
  color: var(--ink-64);
  pointer-events: none;
}

.topnav-search-input {
  width: 100%;
  /* 右侧两枚内嵌键都要让位：go（在流 26+6）贴框右缘，clear 再往左挪——
     文本区须收在 clear 左缘之外（输入右缘 go−32 + clear 占位 26 + 4 余隙） */
  padding: 0 36px 0 8px;
  font-size: 13px;
}

.topnav-search-clear {
  position: absolute;
  /* 坐进 go 左侧（go 在流占右 6..32）：绝对定位的 clear 若也贴右缘
     会整枚压在 go 上——有字时 ✕ 把 › 遮得不可见不可点 */
  right: 38px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  padding: 2px 6px;
  color: var(--ink-86);
  background: transparent;
  border: none;
  cursor: pointer;
  transition: color .2s;
}

.topnav-search-clear:hover { color: var(--ink); }

/* typeahead 下拉：纸面发丝盒（pg-menu 同族，绝对定位版） */
.topnav-suggest {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  z-index: var(--z-menu);
  background: var(--paper);
  border: var(--hairline);
  /* 8 条建议 ~300px + 窄屏单行顶栏 ~57px——手机横屏会顶出视口底缘，
     限高内滚兜底 */
  max-height: calc(100vh - var(--topnav-h, 57.2px) - 8px);
  max-height: calc(100dvh - var(--topnav-h, 57.2px) - 8px);
  overflow-y: auto;
}

.topnav-suggest-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px; /* 与 pg-menu-item 同档 */
  cursor: pointer;
  font-size: 12px;
  color: var(--ink);
  border-bottom: var(--hairline-soft);
  transition: background .12s;
}
.topnav-suggest-item:last-child { border-bottom: none; }

.topnav-suggest-item:hover,
.topnav-suggest-item--active {
  background: var(--ink-06);
}

.topnav-suggest-text {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.topnav-suggest-kind {
  flex-shrink: 0;
  font-family: var(--font-mono);
  font-weight: 300;
  font-size: 10px;
  letter-spacing: .05em;
  color: var(--ink-64);
  border: var(--hairline);
  padding: 1px 6px;
}

/* 框内提交键：与清除键同族裸字，禁用态降淡 */
.topnav-search-go {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  margin-right: 6px;
  flex-shrink: 0;
  color: var(--ink);
  background: none;
  border: 0;
  cursor: pointer;
}
.topnav-search-go:disabled { color: var(--ink-64); cursor: default; }
.topnav-search-go:hover:not(:disabled) { color: var(--accent-magenta-ink); }

.topnav-actions {
  display: flex;
  align-items: center;
  gap: 14px;
  justify-self: end; /* grid 右列贴右缘 */
}

/* 窄屏搜索触发键 + 展开层返回键：默认藏，仅 ≤768 现身——
   不能用 lg:hidden 类：.pg-icobtn{display:inline-flex} 在全局
   utilities 层后同特异度后序胜出（同汉堡注释坑） */
.topnav-search-btn,
.topnav-search-back { display: none; }

/* ⋯ 菜单：fixed 定位由 :style 给出（右缘对齐触发键）；
   remote 提示沿用 pg-menu-head 的 mono 小字档 */
.topnav-menu-remote { cursor: default; }
/* remote 指路格双行化：pg-menu-head 的 nowrap/ellipsis 是单行预设，
   状态行+注脚行各自块排；注脚 10px 压半档（同族 .topnav-src-tag 尺寸） */
.topnav-menu-remote-line,
.topnav-menu-remote-note { display: block; white-space: normal; }
.topnav-menu-remote-note {
  margin-top: 2px;
  font-size: 10px;
  color: var(--ink-64);
}

/* 主题组与后续项的分隔：组内末项命中 .pg-menu-item:last-child 无底线，
   组后还有项时由组级发丝线补上（无后续项则不画，末缘不叠双线） */
.topnav-menu [role="group"]:not(:last-child) {
  border-bottom: var(--hairline-soft);
}

/* 主题 radio 项：check 槽定宽对齐，选中态 accent 色 */
.topnav-theme-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  color: var(--accent-magenta-ink);
}

/* 窄屏单行 + 搜索收展开层：一行塞不下"导航+搜索+动作"，YTM 同型——
   默认行 = 汉堡+标题 | 搜索键+⋯；点搜索键 .topnav-search 挂 --open
   绝对定位铺满 .topnav 盖住标题栏与动作簇。收起态 display:none 出流
   不占位（grid areas 不给它留轨），展开即聚焦输入框 */
@media (max-width: 768px) {
  .topnav-inner {
    grid-template-columns: 1fr auto;
    grid-template-areas: "left actions";
  }
  .topnav-left { grid-area: left; }
  .topnav-actions { grid-area: actions; }
  .topnav-search { display: none; }
  .topnav-search--open {
    display: flex;
    position: absolute;
    inset: 0;
    /* 与菜单/抽屉同层——展开层盖住的不止行内兄弟，还有行下溢出的建议下拉 */
    z-index: var(--z-menu);
    background: var(--paper);
    /* 内槽镜像 .topnav 外槽——盖整行后输入行仍对轴原内容内缘（≤640.98 镜像 12 见下块） */
    padding: 0 max(16px, env(safe-area-inset-right, 0px)) 0 max(16px, env(safe-area-inset-left, 0px));
  }
  .topnav-search-field { flex: 1; width: auto; }
  .topnav-search-btn,
  .topnav-search-back { display: inline-flex; }
}

@media (max-width: 640.98px) {
  .topnav { padding: 0 12px; }
  .topnav-search--open { padding: 0 12px; }
}

/* Watch 舞台态：纸面 masthead 改暗玻璃——半透明近黑底 + 背景糊化，
   封面氛围场从顶栏透上来；底缘发丝线压到白 .08 软切线（全局
   --hairline 在舞台令牌下是 .22，铬面要更弱一级）。scoped [data-v]
   让本条天然压过 style.css 的 glitch .topnav 背景覆写 */
:root[data-stage="watch"] .topnav {
  background: rgba(11, 11, 11, .72);
  -webkit-backdrop-filter: blur(20px) saturate(140%);
  backdrop-filter: blur(20px) saturate(140%);
  border-bottom: 1px solid rgba(255, 255, 255, .08);
}
@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
  :root[data-stage="watch"] .topnav { background: #141414; }
}
</style>
