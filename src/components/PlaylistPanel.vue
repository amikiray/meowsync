<template>
  <!-- 歌单库侧栏：「我的歌单」节题 + 发丝线行排（中英双语微标签已摘，只留中文名） -->
  <div class="playlist-panel flex flex-col h-full min-h-0">
    <!-- 主导航组：页面级路由（「下载」「设置」自顶栏 ⋯ 迁入，「首页」补位）。
         当前页高亮 = App.vue centerView——与歌单行高亮同源；下载项的
         remoteMode 闸与旧 ⋯ 菜单同口径（host 藏入口、downloads 视图留逃生） -->
    <nav class="side-nav" aria-label="主导航">
      <!-- title/aria-label：rail 档 label 藏字后 icon-only 行的 accName 与 tooltip 来源；
           激活行 title 换「已在 X 页」提示当前页（aria-label 恒为纯名保导航语义） -->
      <button
        type="button"
        class="side-nav-row"
        :class="{ 'side-nav-row--active': centerView === 'home' }"
        :aria-current="centerView === 'home' ? 'page' : undefined"
        :title="centerView === 'home' ? '已在首页' : '首页'"
        aria-label="首页"
        @click="$emit('nav-view', 'home')"
      ><PixelIcon name="home" :size="15" /><span class="side-nav-label">首页</span></button>
      <button
        v-if="remoteMode !== 'host' || centerView === 'downloads'"
        type="button"
        class="side-nav-row"
        :class="{ 'side-nav-row--active': centerView === 'downloads' }"
        :aria-current="centerView === 'downloads' ? 'page' : undefined"
        :title="centerView === 'downloads' ? '已在下载页' : '下载'"
        aria-label="下载"
        @click="$emit('nav-view', 'downloads')"
      ><PixelIcon name="download" :size="15" /><span class="side-nav-label">下载</span></button>
      <button
        type="button"
        class="side-nav-row"
        :class="{ 'side-nav-row--active': centerView === 'settings' }"
        :aria-current="centerView === 'settings' ? 'page' : undefined"
        :title="centerView === 'settings' ? '已在设置页' : '设置'"
        aria-label="设置"
        @click="$emit('nav-view', 'settings')"
      ><PixelIcon name="settings" :size="15" /><span class="side-nav-label">设置</span></button>
    </nav>
    <div class="side-nav-sep" aria-hidden="true"></div>

    <div class="panel-head">
      <!-- h2 补层级链：topnav h1 → 侧栏 h2 → 歌单名 .pl-name h3（裸 p 断链） -->
      <h2 class="panel-label"><GlitchText text="我的歌单" /><span class="panel-count">{{ userPlaylists.length }}</span></h2>
      <button
        type="button"
        class="pg-icobtn pg-icobtn--bare panel-create-btn"
        title="新建歌单"
        aria-label="新建歌单"
        aria-haspopup="dialog"
        @click="$emit('open-create-playlist')"
      ><PixelIcon name="more" :size="15" /></button>
    </div>

    <div v-if="loading" class="panel-state">
      <div class="pixel-loading" aria-hidden="true"></div>
      <p class="panel-state-text">加载中喵...</p>
    </div>

    <div v-else-if="userPlaylists.length === 0" class="panel-state">
      <p class="panel-state-text">还没有添加歌单喵~</p>
      <p class="panel-state-sub">点上方「新建歌单」钮新建一个，或用顶部搜索框找歌单吧！</p>
    </div>

    <div v-else class="playlist-scroll flex-1 min-h-0 overflow-y-auto">
      <div
        v-for="playlist in userPlaylists"
        :key="playlist.id"
        class="pl-row"
        :class="{ 'pl-row--active': isRowActive(playlist), 'pl-row--menu-open': openMenuId === playlist.id }"
      >
        <!-- 行不再扮 role=button：内含原生键（封面 ▶、行尾分享/⋯）属嵌套
             交互违规，且 children presentational 会把 .pl-name 的 h3 标题
             语义对 AT 抹平（h1→h2→h3 链断）。整行 @click 保留——非交互
             div 上的 click 监听合法，鼠标整行可选不变；键盘「打开」激活
             点收进歌单名真按钮 .pl-name-btn（h3 内嵌 button，原生
             Enter/Space→click 无需 keydown 绑），.stop 防冒泡双 emit。
             aria-current 双挂（行壳+激活点）与 HomeFeed .grid-card 同例 -->
        <div
          @click="$emit('select-playlist', playlist)"
          class="pl-row-main"
          :aria-current="isRowActive(playlist) ? 'true' : undefined"
        >
          <div class="pl-cover-wrap">
            <!-- alt 置空：封面与紧邻歌单名同源——名键 .pl-name-btn 已把名报给 SR -->
            <img
              v-if="coverSizeUrl(playlistDisplayCover(playlist), 96)"
              :src="httpsCover(coverSizeUrl(playlistDisplayCover(playlist), 96))"
              alt=""
              class="pl-cover"
              loading="lazy"
              decoding="async"
            />
            <div v-else class="pl-cover pl-cover--fallback"><PixelIcon name="note" :size="16" /></div>
            <!-- 悬停 ▶ 直接播放整个歌单 -->
            <button
              type="button"
              class="playlist-play-overlay"
              title="播放歌单"
              aria-label="播放歌单"
              @click.stop="$emit('play-playlist', playlist); closeMenu()"
            ><PixelIcon name="play" :size="22" /></button>
          </div>
          <div class="pl-info" :title="`${playlist.name} · ${playlist.creator?.nickname || '神秘创建者'}`">
            <!-- 名即「打开歌单」激活点：h3 保标题语义、原生 button 键盘可达；
                 aria-current 随激活点落键上（旧 role=button 行壳同款语义） -->
            <h3 class="pl-name"><button
              type="button"
              class="pl-name-btn"
              :aria-current="isRowActive(playlist) ? 'true' : undefined"
              @click.stop="$emit('select-playlist', playlist)"
            >{{ playlist.name }}</button></h3>
            <p class="pl-meta">{{ playlist.trackCount ?? 0 }} 首</p>
          </div>
        </div>
        <!-- 菜单与分享按钮 -->
        <div class="pl-actions">
          <!-- single_song_ 壳是单曲分享容器非歌单，藏分享/下载；local_pl_ 走 ?mix= 内容链 -->
          <button
            v-if="!isShareShell(playlist)"
            type="button"
            @click.stop="sharePlaylist(playlist)"
            class="pl-action pg-icobtn pg-icobtn--bare pg-icobtn--sm"
            title="分享歌单"
            aria-label="分享歌单"
          >
            <PixelIcon name="share" :size="15" />
          </button>

          <!-- 更多菜单按钮 -->
          <button
            type="button"
            @click.stop="toggleMenu(playlist.id, $event)"
            class="pl-action pg-icobtn pg-icobtn--bare pg-icobtn--sm"
            title="更多操作"
            aria-label="更多操作"
            aria-haspopup="menu"
            :aria-expanded="openMenuId === playlist.id"
          >
            <PixelIcon name="kebab" :size="15" />
          </button>
        </div>
      </div>
    </div>

    <!-- 单例下拉菜单 - 提到 v-for 外避免每个歌单创建一个 Teleport 锚点 -->
    <Teleport to="body">
      <div
        v-if="openPlaylist"
        class="pg-menu playlist-menu"
        role="menu"
        :style="getMenuPosition(openPlaylist.id)"
        @keydown="cycleMenuItems"
      >
        <button
          type="button"
          @click.stop="$emit('play-playlist', openPlaylist); closeMenu()"
          class="pg-menu-item"
          role="menuitem"
        ><PixelIcon name="play" :size="13" /> 播放歌单</button>
        <button
          v-if="isEditableLocalPlaylistId(openPlaylist.id)"
          type="button"
          class="pg-menu-item"
          role="menuitem"
          @click.stop="onEditPlaylist(openPlaylist)"
        >编辑歌单</button>
        <button
          v-if="!isShareShell(openPlaylist)"
          type="button"
          @click.stop="downloadPlaylist(openPlaylist)"
          class="pg-menu-item"
          role="menuitem"
        >
          下载歌单
        </button>
        <button
          v-if="!isShareShell(openPlaylist)"
          type="button"
          @click.stop="downloadPlaylist(openPlaylist, { video: true })"
          class="pg-menu-item"
          role="menuitem"
        >
          下载歌单（含视频）
        </button>
        <button
          v-if="!isShareShell(openPlaylist)"
          type="button"
          @click.stop="viewDownloadProgress(openPlaylist)"
          :disabled="downloadingIds.has(String(openPlaylist.id))"
          :title="downloadingIds.has(String(openPlaylist.id)) ? '队列创建中，稍候' : ''"
          class="pg-menu-item"
          role="menuitem"
        >
          下载进度
        </button>
        <button
          v-if="isNeteasePlaylist(openPlaylist)"
          type="button"
          @click.stop="openInNetease(openPlaylist)"
          class="pg-menu-item"
          role="menuitem"
        >
          打开网易云
        </button>
        <button
          v-if="!isShareShell(openPlaylist)"
          type="button"
          :disabled="deletingDownloadIds.has(String(openPlaylist.id))"
          @click.stop="deletePlaylistDownloads(openPlaylist)"
          class="pg-menu-item"
          role="menuitem"
        >
          删除已下载歌曲
        </button>
        <button
          type="button"
          @click.stop="removePlaylist(openPlaylist.id)"
          class="pg-menu-item pg-menu-item--danger"
          role="menuitem"
        >
          删除歌单
        </button>
      </div>
    </Teleport>
  </div>
</template>

<script>
import { computed, ref, reactive, onMounted, onUnmounted, watch, nextTick } from 'vue'
import { downloadsApi } from '../api/downloads'
import { apiErrorMessage } from '../api/http'
import { shareOrCopy, playlistShareUrl, mixShareIds, isEmptyMixShareUrl } from '../lib/share'
import { httpsCover as sharedHttpsCover } from '../lib/url'
import { isLocalPlaylistId, isSingleSongShellId, coverSizeUrl } from '../lib/song'
import { isEditableLocalPlaylistId, playlistDisplayCover } from '../lib/playlist-edit.js'
import { isNeteasePlaylist } from '../shared/predicates.js'
import { toast, pixelConfirm } from '../lib/feedback'
import { cycleMenuItems } from '../lib/focus-trap'
import PixelIcon from './PixelIcon.vue'
import GlitchText from './GlitchText.vue'

export default {
  name: 'PlaylistPanel',
  components: { PixelIcon, GlitchText },
  props: {
    userPlaylists: {
      type: Array,
      default: () => []
    },
    selectedPlaylist: {
      type: Object,
      default: null
    },
    loading: {
      type: Boolean,
      default: false
    },
    // 主区视图名（songs/search/home/downloads/…）——行高亮只在歌单视图成立；
    // 其它视图里残留高亮会把「上次选过」误读成「当前所在」
    centerView: {
      type: String,
      default: ''
    },
    // host 模式藏「下载」入口（与旧 ⋯ 菜单同口径）；controller 不渲本壳
    remoteMode: {
      type: String,
      default: 'off'
    }
  },
  emits: ['select-playlist', 'play-playlist', 'remove-playlist', 'playlist-downloads-deleted', 'open-create-playlist', 'edit-playlist', 'view-download-progress', 'nav-view'],
  setup(props, { emit }) {
    const openMenuId = ref(null)
    const openPlaylist = computed(() => openMenuId.value == null ? null : (props.userPlaylists.find(p => p.id === openMenuId.value) || null))
    const menuPositions = ref({})
    // 最近开菜单的 ⋯键本体——Esc 解散菜单时焦点归还它，不落 body
    let menuTriggerEl = null

    // HTTPS 部署下 http: 封面会被浏览器混拦——网易图床均支持 TLS，显式升级
    // （共享 helper 见 lib/url.js，歌曲封面/歌单封面/任务封面同一来源）
    const httpsCover = sharedHttpsCover

    // Esc 解散菜单；焦点归还仅在焦点还在菜单/触发键内时进行——
    // 用户已 Tab 挪出菜单时不得强拽回 ⋯键（TopNav onMenuKeydown 同闸）
    const closeOnEscape = (e) => {
      // App onGlobalKeydown（window、注册更早先跑）已消费的 Esc 打
      // defaultPrevented 戳——同一发按键只收一层，不连带关菜单
      if (e.key !== 'Escape' || e.defaultPrevented || openMenuId.value == null) return
      const ae = document.activeElement
      closeMenu(null, ae === menuTriggerEl || !!ae?.closest?.('.playlist-menu'))
    }
    // 滚动监听必须包箭头：直传 closeMenu 会把 Event 对象塞进 playlistId 形参，
    // 定点判定 String(event) 与任何歌单 id 不等 → 滚动关菜单静默失效
    const closeOnScroll = () => closeMenu()

    // 列表重排（同步回写/增删）会让 fixed 菜单悬空指错行——
    // 成员或次序真的变了才关（与 DownloadQueueList 同口径）
    watch(() => props.userPlaylists.map(p => p.id).join(','), () => closeMenu())

    onMounted(() => {
      document.addEventListener('pointerdown', handleClickOutside)
      // 菜单是 fixed 定位，面板滚动后位置脱节——滚动时直接关闭；
      // resize 同理（位置点击时按 innerWidth/Height 算死，视口变即过期）
      window.addEventListener('scroll', closeOnScroll, true)
      window.addEventListener('resize', closeOnScroll)
      window.addEventListener('keydown', closeOnEscape)
    })

    onUnmounted(() => {
      document.removeEventListener('pointerdown', handleClickOutside)
      window.removeEventListener('scroll', closeOnScroll, true)
      window.removeEventListener('resize', closeOnScroll)
      window.removeEventListener('keydown', closeOnEscape)
    })

    // 菜单相关方法
    const toggleMenu = (playlistId, event) => {
      if (openMenuId.value === playlistId) {
        closeMenu()
      } else {
        // 切到另一个歌单：旧菜单位置缓存即弃，否则 map 只增不减
        if (openMenuId.value != null) delete menuPositions.value[openMenuId.value]
        // 计算菜单位置（event.target 可能是内部 svg/path，须定位到按钮本身）；
        // 下方空间不足翻到上方、左侧越界收回视口内——面板可滚动而菜单 fixed，
        // 开出视口后 scroll-close 又挡住滚动，菜单就永远不可达
        const button = event.target.closest('button') || event.target
        menuTriggerEl = button
        const rect = button.getBoundingClientRect()
        const menuWidth = 160 // 本菜单全是短项，实际宽恒等于 pg-menu 的 min-width
        // 菜单高度按可见项数算：单曲分享壳只剩"播放歌单/删除歌单"两项，
        // 按全量 7 项翻转会把菜单顶到按钮上方悬空。
        // find miss（点击瞬间列表刷新）兜底按 1 项算——比按 7 项悬空更安全
        const currentPlaylist = props.userPlaylists.find(p => p.id === playlistId)
        // 分享壳 2；数字网易单 7；可编辑本地单多「编辑歌单」也是 7；其余不可编辑单 6
        const itemCount = !currentPlaylist ? 1
          : isShareShell(currentPlaylist) ? 2
          : isNeteasePlaylist(currentPlaylist) ? 7
          : isEditableLocalPlaylistId(currentPlaylist.id) ? 7 : 6
        const menuHeight = itemCount * 39 + 4 // 实测项高 ≈39（含发丝分隔）
        const vw = window.innerWidth
        const vh = window.innerHeight
        const belowFits = rect.bottom + 4 + menuHeight <= vh
        menuPositions.value[playlistId] = {
          top: (belowFits ? rect.bottom + 4 : Math.max(8, rect.top - menuHeight - 4)) + 'px',
          left: Math.max(8, Math.min(rect.right - menuWidth, vw - menuWidth - 8)) + 'px'
        }
        openMenuId.value = playlistId
        // 菜单 teleport 到 body——不主动移焦时 Tab 要穿过整个面板才到菜单项；
        // 开菜单即聚焦首个可用项（TopNavigation ⋯ 菜单同口径），Esc 归还触发键
        nextTick(() => document.querySelector('.playlist-menu .pg-menu-item:not([disabled])')?.focus())
      }
    }

    const getMenuPosition = (playlistId) => {
      return menuPositions.value[playlistId] || { top: '0px', left: '0px' }
    }

    // 归还锚必须是 ⋯ 按钮：菜单项会随菜单卸载
    const onEditPlaylist = (playlist) => {
      const trigger = menuTriggerEl
      closeMenu()
      emit('edit-playlist', playlist.id, trigger)
    }

    const closeMenu = (playlistId = null, restoreFocus = false) => {
      // 带 id 定点关：长 await（下载/删除）后的 finally 落地时用户可能已点开
      // 另一歌单的菜单——无条件全清会把新菜单误杀
      if (playlistId != null && String(openMenuId.value) !== String(playlistId)) return
      const wasOpen = openMenuId.value != null
      if (wasOpen) delete menuPositions.value[openMenuId.value]
      openMenuId.value = null
      // Esc 解散时焦点归还 ⋯触发键——菜单散了焦点不落 body（菜单项激活路径
      // 不传 restoreFocus，下一跳自己管焦点）
      if (restoreFocus && wasOpen && menuTriggerEl?.isConnected) {
        menuTriggerEl.focus({ preventScroll: true })
      }
    }

    const openInNetease = (playlist) => {
      const url = `https://music.163.com/#/playlist?id=${playlist.id}`
      window.open(url, '_blank', 'noopener,noreferrer')
      closeMenu()
    }

    // 分享链带 view=songs&pl=ID：冷启动后主区直接落在该歌单歌曲页，不停在首页。
    // URL 构造（远端单 ?playlist= / 导入壳按引用 / 本地单 ?mix= 内容链）
    // 与字节预算截断都收敛在 lib/share.js——参数名与接收端 readShareParams 对表
    const overBudget = (playlist) => isLocalPlaylistId(playlist.id)
      && mixShareIds(playlist).length < (playlist.tracks?.length || 0)

    // 分享歌单（与歌曲分享一致的逻辑：Web Share API + 复制降级）
    const sharePlaylist = async (playlist) => {
      // .stop 阻断了 document click 外关——本行按钮点按也要关已开着的别行菜单
      closeMenu()
      const shareUrl = playlistShareUrl(playlist)
      if (isEmptyMixShareUrl(shareUrl)) {
        toast('歌单里没有可分享的歌曲', 'info')
        return
      }
      const result = await shareOrCopy({
        title: `🎵 歌单：${playlist.name}`,
        text: `来看看这个歌单：${playlist.name}`,
        url: shareUrl
      })
      if (result === 'copied') toast(`分享链接已复制到剪贴板${overBudget(playlist) ? '（部分曲目因链接过长未包含）' : ''}`, 'success')
      else if (result === 'failed') toast('分享失败，请手动复制链接', 'error')
    }

    const removePlaylist = async (playlistId) => {
      // 本地单与远端单移除时均统一清理该歌单已下载资源；single_song_ 临时壳无下载产物
      const pl = props.userPlaylists.find(p => String(p.id) === String(playlistId))
      const confirmText = isSingleSongShellId(pl?.id)
        ? '确定要从库中移除该歌单吗？'
        : isLocalPlaylistId(pl?.id)
          ? '确定要删除该歌单吗？其已下载的音视频文件将一并清理'
          : '确定要从库中移除该歌单吗？其已下载的音视频文件将一并清理'
      if (!await pixelConfirm(confirmText, { confirmText: '移除', danger: true })) {
        closeMenu(playlistId)
        return
      }
      emit('remove-playlist', playlistId)
      closeMenu(playlistId)
    }

    // 行高亮闸：仅在歌单视图（centerView==='songs'）下选中行才亮——
    // home/search/downloads 等视图里侧栏残留高亮会误导「当前位置」语义
    const isRowActive = (playlist) =>
      props.centerView === 'songs'
      && String(props.selectedPlaylist?.id) === String(playlist.id)

    // 本地内存态歌单（单曲分享/队列存盘）服务端无对应持久行——不提供分享/下载入口
    // 歌单级入口门槛：single_song_ 壳不显示分享/下载（单曲级分享已覆盖）；
    // local_pl_/saved_queue_ 经 ?mix= 内容链与服务端镜像拿到远端单同款能力；
    // 打开网易云仅远端数字 id 单有意义
    const isShareShell = (playlist) => isSingleSongShellId(playlist?.id)
    // isNeteasePlaylist 实现收敛进 shared/predicates（纯数字 id）

    // 下载歌单——同一歌单在途请求合并：双击/连点不发第二个 POST，
    // 服务端对活跃队列本就 409，这里省掉那条注定失败的往返与错误 toast
    // reactive 壳——菜单项 :disabled 绑定要跟踪 has()，裸 Set 不触发重渲
    const downloadingIds = reactive(new Set())
    const downloadPlaylist = async (playlist, { video = false } = {}) => {
      const pid = String(playlist.id)
      if (downloadingIds.has(pid)) {
        toast('该歌单下载已在进行中', 'info')
        closeMenu(pid)
        return
      }
      // 空本地单的 tracks 是权威空集——镜像建空壳+建 0 任务队列是纯空炮
      if (isLocalPlaylistId(playlist.id) && !(playlist.tracks?.length)) {
        toast('歌单还没有歌曲，先添加几首吧', 'info')
        closeMenu(pid)
        return
      }
      downloadingIds.add(pid)
      try {
        let mirrorNote = ''
        if (isLocalPlaylistId(playlist.id)) {
          try {
            const mirror = await downloadsApi.mirrorLocalPlaylist(playlist)
            const d = mirror?.data || {}
            if (d.skipped) mirrorNote += `（跳过 ${d.skipped} 首不支持下载的曲目）`
            if (d.truncated) mirrorNote += `（超出 ${2000} 首上限的部分未包含）`
          } catch (mirrorErr) {
            // 墓碑 409：本地单删除后 130s 内重导同 mix 链再点下载会撞
            // 「该歌单正在删除中」——对刚加回的单观感相反，改写可重试语义。
            // 注意只改镜像这一路——quick 的 409（已有队列/收尾中）要透原文
            if (mirrorErr.response?.status === 409) {
              toast('歌单清理中，请稍候重试', 'info')
              return
            }
            throw mirrorErr
          }
        }
        const res = await downloadsApi.quickDownloadPlaylist(playlist.id, {
          bitrate: 320000,
          downloadAudio: true,
          downloadLyrics: true,
          downloadCover: true,
          downloadVideo: video === true,
          concurrentLimit: 3,
          // 远端单（纯数字 id）的本地增删只活在 localStorage——随建队下发，
          // 服务端拿 addedTracks 当权威全集对账 playlist_tracks 标记行、拿
          // removedIds 做枚举期过滤。两键无条件发（含空数组）：「清空到零」
          // 也是权威信号，不发则已落库的追加行成永久幽灵重复下载。
          // local_pl_ 走上方整单镜像已含全部曲目，不重复发
          ...(!isLocalPlaylistId(playlist.id)
            ? { localDelta: {
                addedTracks: playlist.addedTracks || [],
                removedIds: playlist.removedTrackIds || []
              } }
            : {})
        })

        // 服务端对终态队列原地复活而非另立行——按复用标记与完成度分文案：
        // 复活且任务全数完好 = 没有东西要下，"继续下载"的文案会误导。
        // 「查看进度」动作键补发现性闭环：toast 是后台下载的确认位，
        // 进度在哪的问题正产生于此——action toast 驻留自动翻倍
        const queue = res?.data
        const videoNote = video ? '（含视频）' : ''
        toast(!queue?.reused
          ? `下载队列已创建，正在后台下载${videoNote}${mirrorNote}`
          : queue.totalTasks > 0 && queue.completedTasks === queue.totalTasks
            ? `该歌单已全部下载${videoNote}${mirrorNote}`
            : `继续下载该歌单的已有队列${videoNote}${mirrorNote}`,
          'success', null, {
            label: '查看进度',
            onAction: () => emit('view-download-progress', playlist.id)
          })
      } catch (error) {
        console.error('创建下载队列失败:', error)
        const message = apiErrorMessage(error)
        // 409 过载：删除墓碑窗（管理页级联删/镜像删后 ~130s 重下会撞）改写为
        // 可重试语义；"已有进行中的队列"等冲突原文透传
        toast(
          error.response?.status === 409 && /正在删除中/.test(message)
            ? '歌单清理中，请稍候重试'
            : '下载失败: ' + message, 'error')
      } finally {
        downloadingIds.delete(pid)
        closeMenu(pid) // 失败也要关菜单——否则菜单挂着看似还能点（定点关：别误杀新菜单）
      }
    }

    // 「下载进度」深链：交给 App 切下载页并预选本单队列（emit 只带 id——
    // 侧栏身份即深链身份，local_pl_*/数字 id 都直接可寻址）
    const viewDownloadProgress = (playlist) => {
      emit('view-download-progress', playlist.id)
      closeMenu(playlist.id)
    }

    const deletingDownloadIds = reactive(new Set())
    const deletePlaylistDownloads = async (playlist) => {
      const pid = String(playlist.id)
      if (deletingDownloadIds.has(pid)) {
        closeMenu(playlist.id)
        return
      }
      // confirm 取消分支与 removePlaylist 行为一致：也关菜单
      if (!await pixelConfirm(`确定要删除歌单 "${playlist.name}" 的已下载歌曲吗？`, { confirmText: '删除', danger: true })) {
        closeMenu(playlist.id)
        return
      }
      closeMenu(playlist.id)
      deletingDownloadIds.add(pid)
      try {
        // 本地单先尝试镜像再删：镜像只是让行存在的手段——删除按歌单行清任务+文件，
        // 与曲目集无关。镜像任何失败（400 全 bv_/网络抖动）都继续删——旧镜像行
        // 还在就照样清得掉；只有 404（从未镜像）才是真的没有可删
        if (isLocalPlaylistId(playlist.id)) {
          await downloadsApi.mirrorLocalPlaylist(playlist).catch(() => {})
        }
        let response
        try {
          response = await downloadsApi.deletePlaylistDownloads(playlist.id)
        } catch (delErr) {
          if (delErr.response?.status === 404) {
            toast('这个歌单没有可删除的已下载歌曲', 'info')
            return
          }
          throw delErr
        }
        // 畸形响应（反代返回 HTML 200 等）不该吞成"0 首"假提示
        const deletedSongs = response?.data?.deletedSongs
        if (typeof deletedSongs !== 'number') {
          throw new Error('接口返回异常')
        }
        toast(deletedSongs > 0 ? `已删除 ${deletedSongs} 首已下载歌曲` : '这个歌单没有可删除的已下载歌曲', deletedSongs > 0 ? 'success' : 'info')
        // 0 首时不必触发父组件刷新——只会多发一轮无效任务轮询
        if (deletedSongs > 0) emit('playlist-downloads-deleted', playlist.id)
      } catch (error) {
        console.error('批量删除已下载歌曲失败:', error)
        const message = apiErrorMessage(error)
        toast('删除失败: ' + message, 'error')
      } finally {
        deletingDownloadIds.delete(pid)
        closeMenu(playlist.id)
      }
    }

    // 点击外部关闭菜单
     // pointerdown 先于 click 且不受 @click.stop 影响——用 click 会在别处
     // .stop 控件的点击下漏关（queue 菜单项点击后 playlist 菜单残留）。
     // 豁免菜单本体与触发键 .pl-action：同一行的 ⋯ 先 pointerdown 关再
     // click 重开会变"关不掉"；分享键自身 closeMenu 兜底不影响
     const handleClickOutside = (event) => {
       if (!(event.target instanceof Element) || !event.target.closest('.playlist-menu, .pl-action')) {
         closeMenu()
       }
     }

    return {
       openMenuId,
       openPlaylist,
       deletingDownloadIds,
       toggleMenu,
       closeMenu,
       downloadingIds,
       isRowActive,
       openInNetease,
       removePlaylist,
       sharePlaylist,
       downloadPlaylist,
       viewDownloadProgress,
       deletePlaylistDownloads,
       isShareShell,
       isNeteasePlaylist,
       isEditableLocalPlaylistId,
       onEditPlaylist,
       getMenuPosition,
       cycleMenuItems,
       httpsCover,
       coverSizeUrl,
       playlistDisplayCover,
     }
  }
}
</script>

<style scoped>
.playlist-panel {
  padding: 20px 0 0; /* 与主区首行同轴：全站 masthead→内容 = 20 */
}

/* 主导航：与歌单行同律的留白节奏 + 居中指示条（pl-row--active 同族） */
.side-nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0 12px;
}
.side-nav-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 10px;
  font-size: 13px;
  font-weight: 500;
  color: var(--ink);
  background: none;
  border: 0;
  text-align: left;
  cursor: pointer;
  transition: background .15s ease, box-shadow .15s ease;
}
.side-nav-row:hover { background: var(--ink-06); }
.side-nav-row--active,
.side-nav-row--active:hover {
  background: var(--ink-10);
  font-weight: 600;
}
.side-nav-row--active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 50%;
  transform: translateY(-50%);
  width: 2.5px;
  height: 14px;
  background: var(--ink);
}
/* 导航区与歌单区之间唯一发丝线——层级靠分组不靠框 */
.side-nav-sep { border-bottom: var(--hairline-soft); margin: 4px 0 8px; }
/* 「我的歌单」标题并入计数：ink-86 直取升档值（彩布白名单口径——
   新 ink-64 类才需登记 style.css 白名单，ink-86 本就达标不用） */
.panel-count { color: var(--ink-86); font-weight: 500; margin-left: 6px; }

/* 头行：label 左 + 新建键右。左 22px 与上方 .side-nav-row 图标轴（12+10）同齐；
   右 14px 配 32px 钮内 15px 图标（+8.5px 内余隙 → 视觉右缘 ~22.5px）成视觉对称，
   按钮盒体亦舒展落在 12px 侧栏轨内 */
.panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 0 14px 0 22px;
  flex-shrink: 0;
}

/* 侧栏节题：去 pg-label 双语微标签后升格为唯一标题——14px/600 与主区
   .home-section-sub 节题（15px/600）同族、低半档（侧栏让位主区），字族随主题 --font-body。
   行高钉 20px：给下方添加键同心算式一个确定行盒（CJK 标题 1 倍行高太挤） */
.panel-label {
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  color: var(--ink);
  padding: 0 0 12px;
  flex-shrink: 0;
}

/* 32px 按钮上收 6px 进入 .playlist-panel 的 20px 顶留白带：
   按钮中心 (-6 + 16 = 10px) 与 20px 行高 .panel-label 文本行中心 (10px) 同心，
   且不撑高首行；pointer:coarse 下键盒放大到 40px 时同心点漂 +4px（原档同容差） */
.panel-create-btn { margin: -6px 0 4px; }

.panel-state {
  /* 与列表态 .playlist-scroll 同律：标题下方纯留白，无分隔线 */
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 32px 16px;
}

.panel-state-text {
  font-size: 12px;
  color: var(--ink-86);
}

.panel-state-sub {
  font-size: var(--fs-meta, 11px);
  color: var(--ink-64);
}

.playlist-scroll {
  scrollbar-gutter: stable;
}

/* 窄轨（768-1023 未展开）只剩 64px 封面列——10px 死车道会把居中封面掰偏，此处回收；
   行块内收也回收（64px 轨里 12px×2 放不下 44px 封面） */
@media (min-width: 768px) and (max-width: 1023.98px) {
  .app-sidebar:not(.app-sidebar--open) .playlist-scroll { scrollbar-gutter: auto; }
  .app-sidebar:not(.app-sidebar--open) .pl-row { margin: 0 4px; }
  /* 窄轨行块 ~55px：操作簇在该态已 display:none（style.css ~:738），
     64px 保留位无物可让——回收为对称 6px 让封面居中 */
  .app-sidebar:not(.app-sidebar--open) .pl-row-main { padding: 9px 6px; }
  /* 窄轨 label/行内件全藏后头行只剩添加键——复位左右内距与居中封面列对位 */
  .app-sidebar:not(.app-sidebar--open) .panel-head { justify-content: center; padding: 0; }
  /* 未展开态 label 隐藏，负顶距失去同轴对象——复位回常态档避免添加键上漂出轨 */
  .app-sidebar:not(.app-sidebar--open) .panel-create-btn { margin: 0 0 6px; }
  /* 窄轨导航列：藏文字留图标（下载项 remoteMode 闸可能只剩 2 枚），
     与封面列同律居中；展开态（--open 280）文字回归 */
  .app-sidebar:not(.app-sidebar--open) .side-nav-label { display: none; }
  .app-sidebar:not(.app-sidebar--open) .side-nav-row { justify-content: center; padding: 7px 4px; }
  .app-sidebar:not(.app-sidebar--open) .side-nav { margin: 0 4px; }
}

/* 歌单行：留白节奏（无分隔线），整行可点；
   行块左右内收 12px + 行内左 10px → 封面左缘严落 22px，与上方导航图标、「我的歌单」同轴 */
.pl-row {
  position: relative;
  margin: 2px 12px;
}

.pl-row-main {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  /* 右槽常态 14——.pl-actions 为浮出式不常驻占宽（触屏 hover:none 常显态见下条媒体块回填 64） */
  padding: 8px 14px 8px 10px;
  cursor: pointer;
  transition: background .15s ease, box-shadow .15s ease;
}

.pl-row-main:hover { background: var(--ink-06); }

/* 激活行：克制墨底 + 左侧居中短标尺（替代全高硬色竖条，在彩布与白纸上均不刺眼） */
.pl-row--active .pl-row-main,
.pl-row--active .pl-row-main:hover {
  background: var(--ink-10);
}
.pl-row--active .pl-row-main::before {
  content: '';
  position: absolute;
  left: 0;
  top: 50%;
  transform: translateY(-50%);
  width: 2.5px;
  height: 20px;
  background: var(--ink);
}
.pl-row--active .pl-name { color: var(--ink); font-weight: 600; }

/* glitch-restoration 主题：圆角柔影浮卡 + 居中胶囊指示条 */
:root[data-theme="glitch-restoration"] .side-nav-row,
:root[data-theme="glitch-restoration"] .pl-row-main {
  border-radius: 8px;
}
:root[data-theme="glitch-restoration"] .side-nav-row--active,
:root[data-theme="glitch-restoration"] .pl-row--active .pl-row-main {
  background: rgba(255, 255, 255, .78);
  box-shadow: 0 1px 3px rgba(78, 86, 98, .08), inset 0 0 0 1px rgba(78, 86, 98, .12);
}
:root[data-theme="glitch-restoration"] .side-nav-row--active:hover,
:root[data-theme="glitch-restoration"] .pl-row--active .pl-row-main:hover {
  background: rgba(255, 255, 255, .92);
}
:root[data-theme="glitch-restoration"] .side-nav-row--active::before,
:root[data-theme="glitch-restoration"] .pl-row--active .pl-row-main::before {
  left: 3px;
  width: 3px;
  border-radius: 999px;
  background: var(--accent-magenta-ink);
}

.pl-cover-wrap {
  position: relative;
  width: 44px;
  height: 44px;
  flex-shrink: 0;
}

/* 照片封面不 pixelated——与规格去锯齿方向一致（songrow/货架卡同律） */
.pl-cover {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border: var(--hairline);
  display: block;
}

.pl-cover--fallback {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--ink-64);
  background: var(--paper);
}

.pl-info {
  flex: 1;
  min-width: 0;
}

.pl-name {
  font-size: var(--fs-row, 13px);
  font-weight: 500;
  color: var(--ink);
  /* 截断三件套不在 h3 上——h3 若留 overflow:hidden 会裁掉内嵌 .pl-name-btn
     的 :focus-visible 外环（祖先 overflow 裁后代 outline）；截断由键自负 */
}

/* 歌单名=「打开歌单」激活点（h3 内嵌真按钮）。重置余量只剩块级满宽+左对齐
   +截断三件套——font/color/background/border/cursor 已由全局 button 基重置
   （style.css :549）覆盖；焦点环走全局 :focus-visible 的 +2px 外环，不入
   -4px 内环名单（内陷环会横穿 12px 文本）；hover 借行 hover 底色不自绘 */
.pl-name-btn {
  display: block;
  width: 100%;
  padding: 0;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pl-meta {
  font-size: var(--fs-meta, 11px);
  color: var(--ink-64);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-top: 2px;
}

/* 行尾操作组（分享 + ⋯）：垂直居中，与 dql 行尾键同法则。
   浮出式：常态收隐（行内只留歌单名+N 首），行 hover/focus-within 浮出；
   触屏（hover:none）常显——无悬停预览面，隐藏即永不可得。
   focus-within 兜底键盘 Tab 进键也浮出（row-add-btn/playlist-play-overlay 同纪律） */
.pl-actions {
  position: absolute;
  top: 50%;
  /* 与封面侧同档：块内右 10px（块外 margin 12 两侧对称 → 栏缘到内容左右各 22px） */
  right: 10px;
  transform: translateY(-50%);
  display: flex;
  gap: 2px;
  opacity: 0;
  pointer-events: none;
  transition: opacity .12s;
}
.pl-row:hover .pl-actions,
.pl-row:focus-within .pl-actions,
.pl-row--menu-open .pl-actions { opacity: 1; pointer-events: auto; } /* 菜单开态持显：⋯ 菜单 teleport 到 body，指针移入菜单时行已失 hover */
@media (hover: none) {
  .pl-actions { opacity: 1; pointer-events: auto; }
  /* 常显态动作键仍在原位——行块右槽回填 64 防文字压键 */
  .pl-row-main { padding-right: 64px; }
}

.pl-action {
  transition: color .2s; /* 尺寸交给 pg-icobtn--sm（24px 行内尾键档）；hover 走全局行尾键统一律 */
}

/* 侧栏歌单行悬停 ▶ 播放键（浮于封面上） */
.playlist-play-overlay {
  position: absolute;
  inset: 1.2px; /* 不压 .pl-cover 的墨框 */
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  color: var(--paper);
  background: var(--scrim-strong);
  opacity: 0;
  pointer-events: none; /* 隐形时不吃点击——封面点击应放行到行（song-menu-btn 同纪律） */
  border: none;
  cursor: pointer;
  transition: opacity .12s;
}

.pl-row:hover .playlist-play-overlay,
.pl-row:focus-within .playlist-play-overlay,
.playlist-play-overlay:focus-visible {
  opacity: 1;
  pointer-events: auto;
}
/* 触屏（hover:none）不再常显 overlay：整面可点的半透明罩=一点封面就清队列
   播放整单，与点歌单名「打开」同面双义——触屏播放入口收进 ⋯ 菜单首项
   「播放歌单」，桌面 hover/focus 直放路径不变 */
</style>
