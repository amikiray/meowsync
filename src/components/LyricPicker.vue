<template>
  <Teleport to="body">
    <!-- 遮罩三点自证关窗（down/up/click 全落遮罩才算主动关）——App 三弹层同构；
         busy（绑定/解绑提交在飞）期一切关闭通道失效，避免飞中的结果没有落点 -->
    <div
      class="atp-overlay"
      @mousedown="onOverlayDown"
      @mouseup="onOverlayUp"
      @click="onOverlayClick"
    >
      <div
        ref="dialogEl"
        class="atp-dialog lp-dialog"
        role="dialog"
        aria-modal="true"
        :aria-label="mode === 'entry' ? '手动录入歌词' : '手动匹配歌词'"
        tabindex="-1"
        @click.stop
        @keydown="onDialogKeydown"
      >
        <div class="pg-menu-head flex items-center justify-between gap-2">
          <span class="truncate min-w-0">{{ mode === 'entry' ? '手动录入歌词' : '手动匹配歌词' }}<template v-if="songName"> · {{ songName }}</template></span>
          <button
            type="button"
            class="pg-icobtn pg-icobtn--bare pg-icobtn--sm shrink-0"
            aria-label="关闭"
            title="关闭"
            :disabled="busy"
            @click="requestClose"
          ><PixelIcon name="close" :size="13" /></button>
        </div>

        <template v-if="mode === 'candidates'">
        <!-- 检索条：改词重检候选池。词与自动派生口径同串（预填词回车）走自动
             形态入池；词偏离自动口径才走手动形态——title=整串用户词、
             artist=''，服务端 title/artist 本是自由检索词（candQueryForms
             做变体×降轮展开），手搜词走同一通道零后端改动；id/durationSec
             恒吃派生槽位（id 供 ytm 支路抽 videoId 与 pick 绑定，
             durationSec 只进排序键不筛池——换词检索仍保时长排序收益）。
             busy（绑定/解绑在飞）期整行禁用，与关窗通道同闸；song0 无 id
             时 load 早退、提交静默无效——整行同闸禁用，不留假活控件 -->
        <div class="lp-search" role="search">
          <div class="pg-field lp-search-field">
            <input
              v-model="query"
              type="text"
              aria-label="搜索关键词"
              placeholder="搜索关键词"
              autocomplete="off"
              spellcheck="false"
              :disabled="busy || !song0?.id"
              @keydown.enter="onSearchEnter"
            />
          </div>
          <button
            type="button"
            class="pg-icobtn lp-search-go"
            aria-label="搜索"
            title="搜索"
            :disabled="busy || !song0?.id || !query.trim()"
            @click="runSearch"
          ><PixelIcon name="search" :size="15" /></button>
          <!-- 词偏离自动派生口径才露：回填+立即以自动词重检一体（不是只填不搜） -->
          <button
            v-if="!isDefaultQuery"
            type="button"
            class="lp-search-reset"
            :disabled="busy || !song0?.id"
            @click="restoreQuery"
          >恢复默认</button>
        </div>

        <!-- list 的 children 恒为 listitem——态条（检索中/失败/空）与候选项同角色。
             态条内嵌 role=status/alert 粒度播报——列表本体不进 live 区（12 候选
             批插会轰炸）；busy 期态条是独立 status 插入照常播报 -->
        <div class="lp-list" role="list" aria-label="外部词源候选">
          <p v-if="loading" role="listitem" class="lp-state">
            <span class="pixel-loading" aria-hidden="true"></span>
            <span role="status">正在检索外部词源…</span>
          </p>
          <template v-else-if="loadFailed">
            <p role="listitem" class="lp-state"><span role="alert">外部词源检索失败：{{ loadFailed }}</span></p>
            <div role="listitem" class="lp-retry">
              <button type="button" class="ink-btn ink-btn--sm" :disabled="busy" @click="retry">重试</button>
            </div>
          </template>
          <p v-else-if="!candidates.length" role="listitem" class="lp-state"><span role="status">{{ emptyText }}</span></p>
          <!-- v-for 不进 v-if 链：重检（loading）期旧候选与 loading 态条同屏共存
               是 stale-while-revalidate 的有意取舍——不清空旧池防闪空/跳动，
               挂回链内会丢掉这层共存 -->
          <div v-for="c in candidates" :key="c.extId" role="listitem" class="lp-item">
            <button
              type="button"
              class="pg-menu-item lp-row"
              :disabled="busy"
              @click="pick(c)"
            >
              <span class="lp-badge" :class="`lp-badge--${c.source}`" aria-hidden="true">{{ sourceBadge(c.source) }}</span>
              <span class="lp-text">
                <span class="lp-title">{{ c.title || '（无标题）' }}<template v-if="c.artist"> — {{ c.artist }}</template></span>
                <span v-if="c.preview" class="lp-preview">{{ c.preview }}</span>
              </span>
              <span class="lp-meta" aria-hidden="true">
                <span v-if="c.durationSec" class="lp-dur">{{ formatTime(c.durationSec) }}</span>
                <span class="lp-tag">{{ syncTag(c) }}</span>
              </span>
            </button>
          </div>
        </div>
        </template>

        <!-- 手动录入面板：粘词直存手动绑定（与候选点名同一写口同一优先级，
             保存即 source='manual'）。textarea 内 ↑↓ 留给文本编辑——
             onDialogKeydown 的行导航只在 candidates 态启用。maxlength 与
             lrc schema 的 128K 字帽同值——客户端侧先闸，超帽稿不送服务端
             吃 zod 英文 400 上屏 -->
        <div v-if="mode === 'entry'" class="lp-entry">
          <div class="lp-entry-field">
            <textarea
              ref="entryEl"
              v-model="entryText"
              maxlength="131072"
              aria-label="歌词文本"
              placeholder="逐行粘贴歌词——带 [mm:ss.xx] 时间戳即滚动词，无时间戳按纯文本显示"
              spellcheck="false"
              :disabled="busy || !song0?.id"
            ></textarea>
          </div>
          <p class="lp-hint">保存为手动录入词——压过自动匹配，可清除恢复</p>
          <div class="lp-entry-actions">
            <button
              type="button"
              class="ink-btn ink-btn--sm"
              :disabled="busy || !song0?.id || !entryText.trim()"
              @click="saveEntry"
            >保存</button>
          </div>
        </div>

        <p v-if="pickError" class="lp-pickerr" role="alert">{{ pickError }}</p>

        <!-- 页脚恒渲染：模式链 candidates↔entry 往返（entryText 草稿挂 data
             保活）；第二链只在已有手动绑定时露——手录行（source='manual'）
             与候选绑定行共用解除语义，文案按绑定型分。模式链 busy/无 id 双闸
             与检索行同律——无 id 曲放进 panel 也是全禁死路，入口先锁 -->
        <div class="lp-foot">
          <button
            type="button"
            class="lp-mode"
            :disabled="busy || !song0?.id"
            :title="!song0?.id ? '当前歌曲不支持歌词绑定' : (busy ? '操作进行中，请稍候' : null)"
            @click="toggleEntryMode"
          >{{ mode === 'entry' ? '返回候选列表' : '手动录入歌词' }}</button>
          <button
            v-if="hasManual"
            type="button"
            class="lp-clear"
            :disabled="busy"
            @click="clearManual"
          >{{ manualHit?.source === 'manual' ? '清除手动录入的歌词' : '恢复自动匹配（解除手动绑定）' }}</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script>
import { musicApi } from '../api/music.js'
import { apiErrorMessage } from '../api/http.js'
import { toast } from '../lib/feedback.js'
import { formatTime } from '../lib/format.js'
import { trapTabKeydown, cycleMenuItems } from '../lib/focus-trap.js'
import PixelIcon from './PixelIcon.vue'

// 词源徽标映射（后端 /lyric/candidates 的 source 枚举）
const SOURCE_BADGE = { lrclib: 'LRC', kugou: 'KGM', netease: '163', qq: 'QQ', ytm: 'YTM' }
// synced 字段可信度白名单：lrclib/ytm 的检索回报带词型信息、netease/qq
// 由服务端出池 lyric 探针回填——集内 synced 是三态语义：探中条 true/
// false 真值（滚动/纯文本），探针故障漏网条 null 如实「未知」（故障≠
// 纯文本断言，不谎报词型）；集外源（kugou 及一切未登记新源）的 synced
// 只是占位值=「未知」——标纯文本/滚动都是谎报，新源默认诚实不谎报
const SYNC_KNOWN_SOURCES = new Set(['lrclib', 'ytm', 'netease', 'qq'])

export default {
  name: 'LyricPicker',
  components: { PixelIcon },
  props: {
    song: { type: Object, required: true }
  },
  emits: ['close', 'applied'],
  data() {
    return {
      // 开窗时的曲快照——prop 是活引用（媒体键/遥控切歌会换 currentSong），
      // 而本窗的候选与绑定语义都钉在「开窗那首歌」上：全程用 song0 而不回
      // 读 prop，避免把 A 曲的候选绑去 B 曲
      song0: this.song,
      candidates: [],
      loading: true,
      loadFailed: '',
      // 现有手动绑定整 hit（load 读口存整不只存 boolean——页脚清除链按
      // source 分文案、entry 预填拿 lrc 底稿都靠它）；null=未绑过
      manualHit: null,
      busy: false,
      pickError: '',
      // 双模式：'candidates'=候选词源点名 / 'entry'=手动录入粘贴。
      // entryText 草稿挂 data——模式往返不清稿，close 才弃
      mode: 'candidates',
      entryText: '',
      // 检索框现值——开窗预填自动派生词（mounted 置），提交后保留作
      // 「当前检索词」读数不另开指示条
      query: '',
      // 最后一次实际提交的检索口径 {title,artist,manual}——幂等闸/重试键/
      // 空态文案都认它不认输入框现值（框里可能是改了一半没提交的词）
      lastFeed: null
    }
  },
  computed: {
    songName() {
      return this.song0?.name || this.song0?.title || ''
    },
    hasManual() {
      return Boolean(this.manualHit)
    },
    // 「恢复默认」只在词偏离自动派生口径时露——trim 后比较，尾部空格不唤醒
    isDefaultQuery() {
      return this.query.trim() === this.defaultQuery()
    },
    // 空态分口径：无 id 曲 load 早退落此态——「没有候选」会误导成「检过
    // 但扑空」，给「不支持绑定」的专属文案（与检索行/模式链的禁态解释同
    // 口径）；手动检索的空池念用户词（「kw」没有候选），自动首载的空池
    // 维持原曲面文案——同一份空列表多种语境，一刀切会误导「哪次检索扑空」
    emptyText() {
      if (!this.song0?.id) return '当前歌曲不支持歌词绑定'
      return this.lastFeed?.manual
        ? `「${this.lastFeed.title}」没有候选歌词`
        : '外部词源没有这首歌的候选歌词'
    }
  },
  mounted() {
    this._unmounted = false
    this._aborter = new AbortController()
    this._prevFocus = document.activeElement
    // 焦点先落窗体——Esc/↑↓ 键处理挂在 dialog 根的 @keydown（冒泡段）上
    this.$refs.dialogEl?.focus({ preventScroll: true })
    // App 全局热键冻结补丁：本窗不在 App 的四窗冻结链里（emit 接线表在
    // App.vue，不在组件域）——capture 段在 window 截胡「焦点漏出窗」的
    // 键，否则点击遮罩把焦点洗回 body 后 k/←→/空格 会穿透到播放器全局热键
    this._onWinKeyCapture = (e) => {
      const d = this.$refs.dialogEl
      if (!d || d.contains(e.target)) return
      // 让位更高层的确认/模态对话框（如 FeedbackHost alertdialog）及浏览器组合快捷键
      if (e.target instanceof Element && e.target.closest('[role="alertdialog"], [role="dialog"]')) return
      if (e.metaKey || e.ctrlKey || e.altKey || /^F\d+$/.test(e.key)) return
      // 冒泡屏蔽先行：漏出窗的键一律不放给 App 全局热键——Tab 也不例外
      // （屏蔽与是否消费是两事，消费与否由下面分支自决）
      e.stopPropagation()
      if (e.isComposing || e.keyCode === 229) return
      // Tab 漏窗=回收进窗不是吞掉——键盘用户的回窗通道：点遮罩把焦点洗回
      // body（或 busy 期聚焦钮被 disable 掉焦）后，Tab 若也被吞死键盘就再
      // 回不到窗内（死锁）。不先 preventDefault——消费与否交 trap 内部判：
      // ae 落出可聚焦集才钳回首/末项（FullscreenPlayer window 补网同款）
      if (e.key === 'Tab') { trapTabKeydown(e, d); return }
      e.preventDefault()
      // 漏出窗的其余键照旧全吞（防穿透 App 全局热键），唯 Esc 例外——点过遮罩
      // 焦点洗回 body 后关窗通道不能死，路由去 requestClose（busy 闸照管）
      if (e.key === 'Escape') this.requestClose()
    }
    window.addEventListener('keydown', this._onWinKeyCapture, true)
    // 检索框预填与首载同一份自动派生口径（defaultQuery 内部走 deriveFeed，
    // 与 load 的 feed 同源——两处各写一份迟早口径漂移）
    this.query = this.defaultQuery()
    this.load()
  },
  beforeUnmount() {
    this._unmounted = true
    this._aborter?.abort()
    window.removeEventListener('keydown', this._onWinKeyCapture, true)
    this._prevFocus?.focus?.({ preventScroll: true })
  },
  methods: {
    formatTime,
    // 词源徽标：lrclib/kugou/netease/qq/ytm → LRC/KGM/163/QQ/YTM，未知源取前 3 位大写兜底
    sourceBadge(source) {
      return SOURCE_BADGE[source] || String(source || '').slice(0, 3).toUpperCase() || 'EXT'
    },
    // 滚动性标签分源诚实化：白名单内（lrclib/ytm 检索回报、netease/qq
    // lyric 探针回填）synced 三态——null/缺键=「未知」（探针漏网条如实
    // 呈现）、false=「纯文本」、true=「滚动」；集外源检索回报无词型信息，
    // synced:false 只是占位——标纯文本是谎报；未登记新源同样默认「未知」
    syncTag(c) {
      if (!SYNC_KNOWN_SOURCES.has(c?.source)) return '未知'
      if (c?.synced == null) return '未知'
      return c.synced === false ? '纯文本' : '滚动'
    },
    // 候选扇出的喂料派生（与 usePlayer manualFetchLyrics/词载链同一份口径）：
    // 标题序随 song.custom 分家——custom=true 才是「SongFormDialog 手改过名」
    // 的真信号，手改曲 song.name 优先；非 custom 一律 provider 原标题
    // （ext.title）优先，缺省回退曲面 name（错绑烘进 name 的 matched 残留名
    // 是污染不是用户意图）；artist 取 provider author，缺省回退曲面 ar
    // （artistsJoined）。时长只认 ms 槽位做 /1000——三槽同形才保证候选池与
    // 词载链同批词源集。自动首载/检索条预填/恢复默认三处共用此一份派生
    deriveFeed() {
      const song = this.song0 || {}
      const ext = song.youtube || song.bilibili || null
      const durationMs = song.dt || song.duration
      return {
        id: song.id,
        title: song.custom ? (song.name || ext?.title || '') : (ext?.title || song.name || ''),
        artist: ext?.author
          || (song.ar || song.artists || []).map(a => a?.name).filter(Boolean).join('/')
          || '',
        durationSec: Number.isFinite(durationMs) ? Math.round(durationMs / 1000) : undefined
      }
    },
    // 检索条的「自动词」读数：title+artist 拼一行（artist 缺省即纯 title）——
    // 预填与恢复默认的「默认」判定都指这个词
    defaultQuery() {
      const f = this.deriveFeed()
      return `${f.title || ''} ${f.artist || ''}`.trim()
    },
    // 检索框 Enter：IME 合成中（拼音候选窗选词）的 Enter 归输入法结算——
    // 不 preventDefault 不触发半成品检索（TopNavigation onSearchEnter /
    // SongFormDialog 各输入行同闸先例）；非合成态 Enter 才挡默认并提交
    onSearchEnter(e) {
      if (e.isComposing || e.keyCode === 229) return
      e.preventDefault()
      this.runSearch()
    },
    // 改词重检，两形态分家：词与自动派生口径同串（预填词原样回车）→ 自动
    // 形态入池——「提交预填词」语义是重打自动检索；若打成手动形则框显自动
    // 词而 lastFeed.manual=true，空态念「kw」错口径、恢复钮被 isDefaultQuery
    // 闸藏起但口径已是手动形。词偏离自动口径才走手动形态：title=整串用户
    // 词、artist='' 入池（服务端检索词本是自由口径，手搜词与自动词同池同
    // 展开）。空串无意义不提交；与上次实际提交同口径且非失败态 → 静默跳过
    // 不重复扇出上游（失败态放行是重试通道）；在飞期间换词再提交允许——
    // load 里 _aborter 重铸会掐断前一发
    runSearch() {
      const kw = this.query.trim()
      if (!kw || this.busy) return
      const last = this.lastFeed
      if (kw === this.defaultQuery()) {
        const f = this.deriveFeed()
        // 自动支路的幂等闸：lastFeed 已是同形自动口径且非失败态 → 跳闸
        if (!this.loadFailed && last && last.manual === false
            && last.title === f.title && last.artist === f.artist) return
        this.load({ title: f.title, artist: f.artist, manual: false })
        return
      }
      // 手动支路的幂等闸比 title+artist 双槽——只比 title 会把「撞自动
      // 标题但口径不同」的手搜词误判同口径吃掉（artist 槽是手动形的真信号）
      if (!this.loadFailed && last && last.title === kw && last.artist === '') return
      this.load({ title: kw, artist: '', manual: true })
    },
    // 恢复默认：回填自动词并立即以自动口径重检——显式传自动口径而非空参，
    // 否则 load 会沿用 lastFeed 复打手动词（空参语义是「上次那发再来一遍」）
    restoreQuery() {
      if (this.busy) return
      // 回填词吃 defaultQuery()（内部 deriveFeed 同一份派生）——与预填/
      // isDefaultQuery 同源，内联再拼一份迟早口径漂移
      this.query = this.defaultQuery()
      const f = this.deriveFeed()
      this.load({ title: f.title, artist: f.artist, manual: false })
    },
    // 重试复打「最后一次实际提交的口径」（lastFeed）——手动词失败重试仍打
    // 手动词不回落自动词；自动首载失败时 lastFeed 已是自动口径，同一条路。
    // busy 闸与 runSearch/restoreQuery 同律（绑定在飞期不允再发检索）
    retry() {
      if (this.busy) return
      this.load()
    },
    // 开屏并行：候选扇出 + 现有手动绑定读口（决定页脚「恢复自动匹配」显隐）。
    // 检索喂料与 usePlayer 词载链同一份口径（字段抽取见 deriveFeed 注）——
    // 口径漂移会让用户看到两套词源集。
    // over 在场=本轮检索口径覆盖（手动改词 {title:用户词,artist:'',manual:true}；
    // 恢复默认传自动口径 manual:false）；缺省沿用 lastFeed——首载为 null
    // 落自动派生词，「重试」也走这里复打最后一次实际提交的口径
    async load(over) {
      const song = this.song0
      if (!song?.id) { this.loading = false; return }
      this.loading = true
      this.loadFailed = ''
      this.pickError = ''
      this._aborter?.abort()
      this._aborter = new AbortController()
      const signal = this._aborter.signal
      const base = this.deriveFeed()
      const eff = over || this.lastFeed || { title: base.title, artist: base.artist, manual: false }
      this.lastFeed = { title: eff.title, artist: eff.artist, manual: eff.manual === true }
      const feed = {
        id: base.id,
        title: eff.title,
        artist: eff.artist,
        durationSec: base.durationSec
      }
      // 候选扇出 + 现有绑定读口并行开跑。两条腿都套 Promise.resolve() 再起——
      // 桩缺席（测试/契约漂移）的同步 TypeError 落进 promise 链才被 catch
      // 兜住；读口失败归 null（页脚清除链藏起），候选失败归
      // loadFailed 错误态——「没绑过」与「检索挂了」是两种结局不能混
      const manualP = Promise.resolve()
        .then(() => musicApi.getManualLyric(song.id, signal))
        .catch(() => null)
        .then(hit => {
          // 读口先行不候慢腿：编辑主路径开窗秒进也要有底稿——本地 DB 读
          // ~ms 的 hit 若挂 Promise.all 等外源扇出（1-45s）才赋值，秒进
          // entry 的用户会撞上 manualHit=null 的空框。落地即写 manualHit
          // 并补一次预填（maybeSeedEntry 自带 mode/幂等双闸），页脚清除链
          // 与文案变体同样随它先现不候候选。abort 复查照旧——关窗/重载不回写
          if (!signal.aborted) {
            this.manualHit = hit || null
            this.maybeSeedEntry()
          }
        })
      const candP = Promise.resolve()
        .then(() => musicApi.getLyricCandidates(feed, signal))
        .then(list => ({ list })).catch(err => ({ err }))
      // Promise.all 只保「load() resolve 时两腿俱寂」的时序不变量（卸载/测试
      // 语义照旧）——manualHit 的赋值早已挂在 manualP 自己的 then 链上
      const [, candResult] = await Promise.all([manualP, candP])
      if (signal.aborted) return
      if (candResult.err) {
        const e = candResult.err
        // 中止错误（关窗/重载拆掉在飞请求）不入错误态——窗可能已在收
        if (e?.name !== 'CanceledError' && e?.name !== 'AbortError' && e?.code !== 'ERR_CANCELED') {
          this.candidates = []
          this.loadFailed = apiErrorMessage(e)
        }
      } else {
        this.candidates = candResult.list || []
      }
      this.loading = false
    },
    // 选定候选 → POST /lyric/manual 落绑定 → 上行 applied（父链重载词载链）。
    // 词源失效（HTTP 404 或业务码 404）只打内联「该词源已失效」留窗重挑；
    // 其余错误出 toast 不关窗——候选还在，用户可换一条
    async pick(c) {
      if (this.busy || !this.song0?.id || !c?.extId) return
      this.busy = true
      this.pickError = ''
      try {
        await musicApi.pickManualLyric({ id: this.song0.id, extId: c.extId, token: c.token })
        if (this._unmounted) return
        toast(`已绑定 ${this.sourceBadge(c.source)} 词源`, 'success')
        this.$emit('applied', this.song0.id)
        this.$emit('close')
      } catch (e) {
        if (this._unmounted) return
        const status = e?.response?.status ?? e?.bizCode
        if (status === 404) {
          this.pickError = '该词源已失效'
        } else {
          toast(apiErrorMessage(e), 'error')
        }
      } finally {
        this.busy = false
      }
    },
    // 解绑 → 恢复自动级联。与 pick 共用 busy 闸，防双击并发
    async clearManual() {
      if (this.busy || !this.song0?.id) return
      this.busy = true
      this.pickError = ''
      try {
        await musicApi.clearManualLyric(this.song0.id)
        if (this._unmounted) return
        toast('已恢复自动匹配', 'success')
        this.$emit('applied', this.song0.id)
        this.$emit('close')
      } catch (e) {
        if (this._unmounted) return
        toast(apiErrorMessage(e), 'error')
      } finally {
        this.busy = false
      }
    },
    // entry 底稿预填闸（toggleEntryMode 与 load 的 manualP 读口共用同一份
    // 口径——两边同闸不复制）：任何源的当前绑定词都可作编辑底稿（保存即转
    // source='manual'）。mode 闸保证「人已进 entry」才灌——读口先到而人还
    // 在候选列表时只留 manualHit，待模式链进 entry 由 toggle 那侧灌；
    // _entrySeeded 旗+entryText 空稿双闸——只灌一次且空稿才灌：已打 1 字符
    // 即视为改稿不灌；先于首灌的清空与未打字不可区分（窗口为 manualP 本地
    // 读的 ms 级迟达）——那扇窄窗里迟到读口补灌是取舍内行为，不另开脏标
    maybeSeedEntry() {
      if (this.mode !== 'entry' || this._entrySeeded || this.entryText || !this.manualHit?.lrc) return
      this.entryText = this.manualHit.lrc
      this._entrySeeded = true
    },
    // 模式链往返：candidates ↔ entry。busy（绑定/保存在飞）期模式也锁——
    // 切走面板结果落点还在，但控件语境换掉会误导「刚才那发落在哪」
    toggleEntryMode() {
      if (this.busy) return
      if (this.mode === 'entry') {
        this.mode = 'candidates'
        this.pickError = ''
        return
      }
      this.mode = 'entry'
      this.pickError = ''
      this.maybeSeedEntry()
      this.$nextTick(() => this.$refs.entryEl?.focus({ preventScroll: true }))
    },
    // 手录词保存：POST /lyric/manual {id,lrc} 落绑定 → applied 上行（父链
    // 热重载词载链）。400（空词/全元行/歧义等语义化拒收）内联留窗改稿；
    // 其余错误出 toast 不关窗——草稿还在，用户可改可退
    async saveEntry() {
      if (this.busy || !this.song0?.id || !this.entryText.trim()) return
      this.busy = true
      this.pickError = ''
      try {
        await musicApi.setManualLyric({ id: this.song0.id, lrc: this.entryText })
        if (this._unmounted) return
        toast('已保存手动录入的歌词', 'success')
        this.$emit('applied', this.song0.id)
        this.$emit('close')
      } catch (e) {
        if (this._unmounted) return
        const status = e?.response?.status ?? e?.bizCode
        if (status === 400) {
          this.pickError = apiErrorMessage(e)
        } else {
          toast(apiErrorMessage(e), 'error')
        }
      } finally {
        this.busy = false
      }
    },
    requestClose() {
      // busy 期关窗通道全熄：绑定提交在飞，关了也没有结果落点
      if (this.busy) return
      this.$emit('close')
    },
    // 遮罩三点自证：down/up/click 全落遮罩本体才算主动关窗（点击窗内
    // 元素冒泡到遮罩的 click 不算，按下在窗内抬起在外也不算）
    onOverlayDown(e) { this._selfDown = e.target === e.currentTarget },
    onOverlayUp(e) { this._selfUp = e.target === e.currentTarget },
    onOverlayClick(e) {
      if (e.target === e.currentTarget && this._selfDown && this._selfUp) this.requestClose()
      this._selfDown = false
      this._selfUp = false
    },
    onDialogKeydown(e) {
      // 窗内键一律截停——不再放给 App 全局热键（本窗不在其四窗冻结链）。
      // 冒泡屏蔽是安全网不能丢：composition 键也不该漏给 App 热键，照旧先行
      e.stopPropagation()
      // IME 合成中（拼音候选窗选词）的键归输入法——候选窗 Esc 不关窗丢稿、
      // ↑↓ 是候选导航不是行导航：放行不消费（TopNavigation/App 同闸先例）
      if (e.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') {
        e.preventDefault()
        this.requestClose()
        return
      }
      trapTabKeydown(e)
      // ↑↓ 在候选行（失败态补 .lp-retry 重试钮——候选缺席时焦点不落空）
      // 间循环移焦（pg-menu 同律，items 选择器换成本窗行类）——仅
      // candidates 态启用：entry 态 textarea 里的 ↑↓ 是文本编辑键，
      // 抢去导航会吃掉光标移行
      if (this.mode === 'candidates') {
        cycleMenuItems(e, '.lp-row:not([disabled]), .lp-retry button:not([disabled])')
      }
    }
  }
}
</script>

<style scoped>
/* 弹体：沿用 atp-dialog 纸面基底，拓宽到候选行可读的 440px */
.lp-dialog {
  width: min(440px, calc(100vw - 24px));
  /* vh 先行 dvh 兜底——atp-dialog 基底同款双写：iOS 动态工具栏态 100vh
     高估可视高，dvh 随实际可视口收缩 */
  max-height: min(420px, calc(100vh - 48px));
  max-height: min(420px, calc(100dvh - 48px));
}
/* 检索条：头行与候选列表间的改词入口。field 吃全局 pg-field（纸面发丝
   盒 + focus-within 环——聚焦语言与 lp-clear:focus-visible 同族），本层
   只收密实档：32px 高（--ctrl-h-sm，与同行 pg-icobtn 同盒）+ mono 11px
   （弹内读数一律这档，pg-field 默认 13px 在 440px 窗里突兀） */
.lp-search {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border-bottom: var(--hairline-soft);
}
.lp-search-field { flex: 1; min-width: 0; height: var(--ctrl-h-sm); }
.lp-search-field input { padding: 0 8px; font-family: var(--font-mono); font-size: 11px; }
/* 禁用态降墨与同行钮同律（pg-icobtn/lp-search-reset 的 :disabled 都走 .45） */
.lp-search-field input:disabled { opacity: .45; }
/* 「恢复默认」小号文本钮：弱于搜索钮的墨档出现（次级动作不抢眼），
   disabled/hover/focus 律与 lp-clear 同 */
.lp-search-reset {
  flex: none;
  padding: 0 2px;
  border: none;
  background: transparent;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ink-64);
  white-space: nowrap;
  cursor: pointer;
}
.lp-search-reset:hover:not(:disabled) { color: var(--ink); }
.lp-search-reset:focus-visible { outline: 1px solid var(--ink); outline-offset: -1px; }
.lp-search-reset:disabled { opacity: .45; cursor: default; }
@media (pointer: coarse) {
  /* 防缩放地板线对弹内检索框同样生效——模态不豁免 iOS 聚焦整页 zoom；
     不写则 scoped 高特异度会压住全局 pg-field 的 16px 抬档 */
  .lp-search-field input { font-size: 16px; }
  /* 同行 .lp-search-go（pg-icobtn 常规档）在 coarse 抬到 40px 触达盒
     （style.css .pg-icobtn:not(--sm) 实值，非令牌）——输入盒跟到同高，
     否则行内 32px 盒配 40px 钮高低不齐 */
  .lp-search-field { height: 40px; }
}
.lp-list {
  overflow-y: auto;
  min-height: 0;
  flex: 1;
}
/* 状态文本：对齐 atp-empty/watch-empty 的像素风小字空态 */
.lp-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 24px 12px;
  margin: 0;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ink-64);
}
.lp-retry {
  display: flex;
  justify-content: center;
  padding: 0 0 14px;
}
.lp-item { display: flex; }
/* 候选行：基底吃全局 pg-menu-item（全宽/hover 变色/发线分隔/禁用态），
   这里只收密实档 padding 与三段式内件 [词源徽标 | 标题+预览 | 时长/滚动性]。
   last-child 挂 .lp-item——行外包着 role=listitem 壳，原生 :last-child
   锚不到按钮本体 */
.lp-row { padding: 8px 12px; }
.lp-item:last-child .lp-row { border-bottom: none; }
.lp-badge {
  flex: none;
  font-family: var(--font-mono);
  /* 词源徽标是功能读数（词源可辨识性）——收 11px 功能字地板线，不再用
     9px 邮票档；mono 等宽下芯片仍紧凑 */
  font-size: 11px;
  line-height: 1;
  padding: 3px 4px;
  border: var(--hairline-soft);
  color: var(--ink-64);
}
.lp-badge--lrclib { color: var(--ink); }
.lp-badge--kugou { color: var(--accent-magenta-ink, var(--ink)); }
/* netease 品牌红——借 danger 通道的纸面小字深档（无 --accent-red-ink token，
   accent 本色在纸面 <4.5:1，徽标是 11px 小字须用 -ink 档） */
.lp-badge--netease { color: var(--accent-danger-ink, var(--ink)); }
/* qq 品牌绿——与 magenta/danger 同族深档，保持纸面小字对比度 */
.lp-badge--qq { color: var(--accent-green-ink, var(--ink)); }
.lp-badge--ytm { color: var(--ink-86); }
.lp-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.lp-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lp-preview {
  font-size: 11px;
  color: var(--ink-64);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lp-meta {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ink-64);
}
.lp-tag {
  padding: 2px 4px;
  border: var(--hairline-soft);
}
.lp-pickerr {
  margin: 0;
  padding: 6px 12px;
  border-top: var(--hairline-soft);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--accent-magenta-ink, var(--ink));
}
/* 录入面板：与候选列表同槽位（flex:1 吃饱弹体）。文本域盒是 pg-field
   同族发丝盒+focus-within 环的多行移植——全局 pg-field 锁 36px 单行高
   用不了，发丝/环同款自写；字档随弹内 mono 11px 读数律 */
.lp-entry {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  overflow-y: auto;
}
.lp-entry-field {
  flex: none;
  border: var(--hairline);
  background: var(--paper);
}
.lp-entry-field:focus-within { outline: 2px solid currentColor; outline-offset: -1px; }
.lp-entry-field textarea {
  display: block;
  width: 100%;
  height: min(200px, 34vh); /* 弹体 420px 帽内留头/脚/钮位；矮屏随视口收 */
  overflow-y: auto;
  resize: none; /* 弹内可滚盒——拖柄改的是盒高不改需求，还会顶出页脚 */
  background: transparent;
  border: 0;
  padding: 8px 12px;
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.6;
  color: var(--ink);
  outline: none;
}
.lp-entry-field textarea::placeholder { color: var(--ink-64); }
.lp-entry-field textarea:disabled { opacity: .45; }
@media (pointer: coarse) {
  /* iOS 聚焦防缩放与 lp-search-field 同律：<16px 触发整页 zoom */
  .lp-entry-field textarea { font-size: 16px; }
}
/* 提示行：lp-state 同款像素风小字（mono 11px ink-64），左对齐收边距 */
.lp-hint {
  flex: none; /* 极端矮窗下不被 .lp-entry 的 flex 收缩压变形 */
  margin: 0;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ink-64);
}
.lp-entry-actions {
  flex: none; /* 同 lp-hint——保存钮行保有形 */
  display: flex;
  justify-content: flex-end;
}
.lp-foot {
  border-top: var(--hairline-soft);
  flex: none;
}
/* 模式链与清除链同款的居中弱墨文本钮 */
.lp-clear, .lp-mode {
  display: block;
  width: 100%;
  padding: 8px 12px;
  border: none;
  background: transparent;
  color: var(--ink-64);
  font-family: var(--font-mono);
  font-size: 11px;
  text-align: center;
  cursor: pointer;
}
.lp-clear:hover:not(:disabled), .lp-mode:hover:not(:disabled) { color: var(--ink); }
.lp-clear:focus-visible, .lp-mode:focus-visible {
  outline: 1px solid var(--ink);
  outline-offset: -1px;
}
.lp-clear:disabled, .lp-mode:disabled { opacity: .45; cursor: default; }
</style>
