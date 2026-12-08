<template>
  <div class="settings-panel">
    <div class="settings-col">
      <header class="settings-head">
        <h2 class="settings-title"><GlitchText text="设置" /></h2>
        <p class="settings-sub">留空的项读取服务端环境变量配置；密钥类值只显示是否已配置，不回显内容</p>
      </header>

      <div v-if="loadError" class="settings-error" role="alert">{{ loadError }}
        <button class="ink-btn ink-btn--sm" @click="load">重试</button>
      </div>
      <p v-else-if="loading" class="settings-loading">载入服务端配置…</p>

      <template v-else>
        <!-- ═══ AI 配置 ═══ -->
        <section class="settings-card pg-panel" aria-labelledby="st-ai">
          <div class="settings-card-head">
            <h3 id="st-ai" class="settings-card-title"><GlitchText text="AI 配置" /></h3>
            <span class="pg-chip pg-chip--static" :class="ai.enabled ? 'pg-chip--ok' : 'pg-chip--dim'">
              {{ ai.enabled ? `已启用 · ${ai.model || ''}` : '未启用' }}
            </span>
          </div>
          <p class="settings-hint">OpenAI 兼容接口（chat/completions），用于歌词翻译与归属核验。三项全填才启用。</p>

          <label class="settings-row">
            <span class="settings-label">Base URL
              <em class="settings-src" :class="`settings-src--${fields.ai_base_url?.source || 'none'}`">{{ srcText(fields.ai_base_url) }}</em>
            </span>
            <span class="pg-field"><input v-model="aiBase" :placeholder="fields.ai_base_url?.value || 'http://127.0.0.1:8317/v1'" autocomplete="off" spellcheck="false" /></span>
          </label>
          <label class="settings-row">
            <span class="settings-label">API Key
              <em class="settings-src" :class="`settings-src--${fields.ai_api_key?.source || 'none'}`">{{ srcText(fields.ai_api_key) }}</em>
            </span>
            <span class="pg-field"><input v-model="aiKey" type="password" :placeholder="secretPlaceholder(fields.ai_api_key)" autocomplete="off" spellcheck="false" /></span>
          </label>
          <label class="settings-row">
            <span class="settings-label">模型
              <em class="settings-src" :class="`settings-src--${fields.ai_model?.source || 'none'}`">{{ srcText(fields.ai_model) }}</em>
            </span>
            <span class="pg-field"><input v-model="aiModelName" :placeholder="fields.ai_model?.value || '如 deepseek-v4.1-flash'" autocomplete="off" spellcheck="false" /></span>
          </label>
          <label class="settings-row">
            <span class="settings-label">超时 (ms)
              <em class="settings-src" :class="`settings-src--${fields.ai_timeout_ms?.source || 'none'}`">{{ srcText(fields.ai_timeout_ms) }}</em>
            </span>
            <span class="pg-field"><input v-model="aiTimeout" inputmode="numeric" :placeholder="fields.ai_timeout_ms?.value || '30000'" autocomplete="off" /></span>
          </label>

          <div class="settings-actions">
            <button
              v-if="fields.ai_api_key?.source === 'override'"
              class="ink-btn ink-btn--sm ink-btn--ghost"
              :disabled="saving"
              @click="clearOverride('ai_api_key')"
            >清除已存 Key</button>
            <button class="ink-btn ink-btn--sm ink-btn--ghost" :disabled="testing || saving" @click="testAi">
              {{ testing ? '测试中…' : '测试连接' }}
            </button>
            <button class="ink-btn ink-btn--sm" :disabled="saving" @click="saveAi">保存</button>
          </div>
          <p v-if="testResult" class="settings-test" :class="testResult.ok ? 'settings-test--ok' : 'settings-test--fail'" role="status">
            {{ testResultText }}
          </p>
        </section>

        <!-- ═══ 音乐源凭据 ═══ -->
        <section class="settings-card pg-panel" aria-labelledby="st-cookies">
          <div class="settings-card-head">
            <h3 id="st-cookies" class="settings-card-title"><GlitchText text="音乐源凭据" /></h3>
          </div>
          <p class="settings-hint">登录态 Cookie 解锁 VIP/高码率档；YouTube 侧绕匿名反机器人墙。出站代理与 Cookie 正交可叠加——Cookie 给登录态、代理换出口 IP（绕 IP 级风控）。Cookie 只发往对应源站域；QQ 凭据到期前服务端自动续期。</p>

          <div v-for="ck in cookieDefs" :key="ck.key" class="settings-cookie">
            <div class="settings-cookie-head">
              <!-- .settings-src 是唯一状态戳——原 cookie-state 右列与 placeholder
                   三处复读「未配置」已去重，hint（掩码尾号）并入 placeholder -->
              <span class="settings-label">{{ ck.label }}
                <em class="settings-src" :class="`settings-src--${fields[ck.key]?.source || 'none'}`">{{ srcText(fields[ck.key]) }}</em>
              </span>
            </div>
            <textarea
              v-model="cookieDrafts[ck.key]"
              class="settings-textarea"
              rows="3"
              :placeholder="cookiePlaceholder(ck.key)"
              :aria-label="ck.label"
              spellcheck="false"
              autocomplete="off"
            ></textarea>
            <p v-if="ck.tip" class="settings-hint">{{ ck.tip }}</p>
            <div class="settings-actions">
              <button
                v-if="fields[ck.key]?.source === 'override'"
                class="ink-btn ink-btn--sm ink-btn--ghost"
                :disabled="saving"
                @click="clearOverride(ck.key)"
              >清除自定义值</button>
              <button class="ink-btn ink-btn--sm" :disabled="saving || !cookieDrafts[ck.key].trim()" @click="saveCookie(ck.key)">保存</button>
            </div>
          </div>
        </section>

        <!-- ═══ 界面偏好 ═══ -->
        <section class="settings-card pg-panel" aria-labelledby="st-local">
          <div class="settings-card-head">
            <h3 id="st-local" class="settings-card-title"><GlitchText text="界面偏好" /></h3>
          </div>
          <p class="settings-hint">主题/搜索源/视频模式/歌词字号随账号跨端同步；故障动效豁免只在本机生效，均与服务端配置无关。</p>

          <div class="settings-row settings-row--flat" role="group" aria-label="主题">
            <span class="settings-label">主题</span>
            <span class="settings-themes">
              <button
                v-for="t in THEMES" :key="t.id"
                class="pg-chip"
                :class="{ 'pg-chip--on': t.id === currentTheme }"
                :aria-pressed="t.id === currentTheme"
                @click="setTheme(t.id)"
              >{{ t.name }}</button>
            </span>
          </div>
          <div class="settings-row settings-row--flat" role="group" aria-label="搜索源">
            <span class="settings-label">搜索源</span>
            <span class="settings-themes">
              <button
                v-for="s in SEARCH_SOURCES" :key="s.id"
                class="pg-chip"
                :class="{ 'pg-chip--on': s.id === prefSearchSource }"
                :aria-pressed="s.id === prefSearchSource"
                @click="prefSearchSource = s.id"
              >{{ s.name }}</button>
            </span>
          </div>
          <p class="settings-hint">裸关键词搜索与输入建议走此源；netease: / qq: / yt: / bili: 前缀仍可显式指定搜索源。</p>
          <div class="settings-row settings-row--flat" role="group" aria-label="视频模式">
            <span class="settings-label">视频模式</span>
            <button
              class="pg-chip"
              :class="{ 'pg-chip--on': prefVideoOn }"
              :aria-pressed="prefVideoOn"
              aria-label="视频模式"
              @click="prefVideoOn = !prefVideoOn"
            >{{ prefVideoOn ? '开' : '关' }}</button>
          </div>
          <div class="settings-row settings-row--flat" role="group" aria-label="故障动效">
            <span class="settings-label">故障动效</span>
            <span class="settings-themes">
              <button class="pg-chip" :class="{ 'pg-chip--on': !prefGlitchMotion }" :aria-pressed="!prefGlitchMotion" @click="prefGlitchMotion = false">跟随系统</button>
              <button class="pg-chip" :class="{ 'pg-chip--on': prefGlitchMotion }" :aria-pressed="prefGlitchMotion" @click="prefGlitchMotion = true">强制开启</button>
            </span>
          </div>
          <div class="settings-row settings-row--flat" role="group" aria-label="歌词字号">
            <span class="settings-label">歌词字号</span>
            <span class="settings-stepper">
              <button class="pg-chip" :disabled="prefLyricFontSize <= LYRIC_FS_MIN" @click="prefLyricFontSize--" aria-label="减小字号">A−</button>
              <span class="settings-stepper-val" aria-live="polite" aria-label="当前字号">{{ prefLyricFontSize }}px</span>
              <button class="pg-chip" :disabled="prefLyricFontSize >= LYRIC_FS_MAX" @click="prefLyricFontSize++" aria-label="增大字号">A+</button>
            </span>
          </div>
        </section>
      </template>
    </div>
  </div>
</template>

<script>
import { ref, reactive, computed, watch, onMounted } from 'vue'
import { settingsApi } from '../api/settings.js'
import { aiApi } from '../api/ai.js'
import { apiErrorMessage } from '../api/http.js'
import { toast } from '../lib/feedback.js'
import { refreshServerCaps } from '../lib/caps.js'
import { THEMES, currentTheme, setTheme } from '../lib/theme.js'
import { prefVideoOn, prefLyricFontSize, prefGlitchMotion, prefSearchSource, SEARCH_SOURCES, LYRIC_FS_MIN, LYRIC_FS_MAX } from '../lib/prefs.js'
import GlitchText from './GlitchText.vue'

export default {
  name: 'SettingsPanel',
  components: { GlitchText },
  setup() {
    const loading = ref(true)
    const loadError = ref('')
    const fields = ref({})
    const ai = ref({ enabled: false, model: null })

    // 非密字段：输入值=覆盖值（空=回落 env）；密字段：输入恒空起手，
    // 填了才算改（服务端掩码回显不可编辑——空送 '' 会误清覆盖）
    const aiBase = ref('')
    const aiKey = ref('')
    const aiModelName = ref('')
    const aiTimeout = ref('')
    const cookieDrafts = reactive({ bili_cookie: '', qq_cookie: '', yt_cookie: '', yt_proxy: '' })

    // secret 型字段渲染表（textarea + 掩码态 + 逐键保存）：yt_proxy 是网络
    // 出口配置不是 cookie，但与服务端 secret 型同构——复用本路径，
    // tip 是该键特有的格式说明（渲染在 textarea 下）
    const cookieDefs = [
      { key: 'bili_cookie', label: 'B 站 Cookie' },
      { key: 'qq_cookie', label: 'QQ 音乐 Cookie' },
      { key: 'yt_cookie', label: 'YouTube Cookie' },
      { key: 'yt_proxy', label: 'YouTube 出站代理', tip: 'http(s) 代理地址，形如 http://127.0.0.1:12091，可内嵌 user:pass@ 凭据' },
    ]

    const saving = ref(false)
    const testing = ref(false)
    const testResult = ref(null)

    // keys=本次写入的键——只复位被写的输入，兄弟区未存草稿不被清
    // （B 站长 cookie 粘一半点存 QQ，draft 不应陪葬）；load 全量复位
    const applyFields = (f, keys = null) => {
      fields.value = f || {}
      const touched = (k) => !keys || keys.includes(k)
      // 非密字段直接回显生效/覆盖值——override 态进输入框可改，env 态作占位符
      if (touched('ai_base_url')) aiBase.value = fields.value.ai_base_url?.source === 'override' ? (fields.value.ai_base_url.value || '') : ''
      if (touched('ai_model')) aiModelName.value = fields.value.ai_model?.source === 'override' ? (fields.value.ai_model.value || '') : ''
      if (touched('ai_timeout_ms')) aiTimeout.value = fields.value.ai_timeout_ms?.source === 'override' ? (fields.value.ai_timeout_ms.value || '') : ''
      if (touched('ai_api_key')) aiKey.value = ''
      if (touched('bili_cookie')) cookieDrafts.bili_cookie = ''
      if (touched('qq_cookie')) cookieDrafts.qq_cookie = ''
      if (touched('yt_cookie')) cookieDrafts.yt_cookie = ''
      if (touched('yt_proxy')) cookieDrafts.yt_proxy = ''
    }

    const load = async () => {
      loading.value = true
      loadError.value = ''
      try {
        const r = await settingsApi.get()
        applyFields(r?.fields)
        ai.value = r?.ai || { enabled: false, model: null }
      } catch (e) {
        loadError.value = `读取服务端配置失败：${apiErrorMessage(e)}`
      } finally {
        loading.value = false
      }
    }
    onMounted(load)

    const srcText = (f) => {
      if (f?.source === 'override') return '自定义'
      if (f?.source === 'env') return '服务端配置'
      return '未配置'
    }
    // 状态戳唯一化：「未配置」只由 .settings-src 徽标承担，placeholder
    // 不复读——已配置带掩码 hint，未配置直接给动作提示
    const secretPlaceholder = (f) =>
      f?.set ? `已配置${f.hint ? ` · ${f.hint}` : ''}，输入以替换` : '输入以设置'
    const cookiePlaceholder = (key) => secretPlaceholder(fields.value[key])

    const afterSave = (r, keys) => {
      applyFields(r?.fields, keys)
      ai.value = r?.ai || ai.value
      testGen++
      testing.value = false
      testResult.value = null // 配置已变，旧测试结果不再对应
      // AI 启用态/caps 凭据是会话缓存——不落缓存失效，新配置要等刷新才生效
      aiApi.invalidateStatus()
      refreshServerCaps()
      toast('已保存', 'success')
    }

    const saveAi = async () => {
      if (saving.value) return
      saving.value = true
      try {
        const patch = {
          ai_base_url: aiBase.value.trim(),
          ai_model: aiModelName.value.trim(),
          ai_timeout_ms: aiTimeout.value.trim(),
        }
        if (aiKey.value.trim()) patch.ai_api_key = aiKey.value.trim()
        const r = await settingsApi.save(patch)
        afterSave(r, Object.keys(patch))
      } catch (e) {
        toast(`保存失败：${apiErrorMessage(e)}`, 'error')
      } finally {
        saving.value = false
      }
    }

    const saveCookie = async (key) => {
      const v = cookieDrafts[key].trim()
      if (!v || saving.value) return
      saving.value = true
      try {
        const r = await settingsApi.save({ [key]: v })
        afterSave(r, [key])
      } catch (e) {
        toast(`保存失败：${apiErrorMessage(e)}`, 'error')
      } finally {
        saving.value = false
      }
    }

    const clearOverride = async (key) => {
      if (saving.value) return
      saving.value = true
      try {
        const r = await settingsApi.save({ [key]: '' })
        afterSave(r, [key])
      } catch (e) {
        toast(`清除失败：${apiErrorMessage(e)}`, 'error')
      } finally {
        saving.value = false
      }
    }

    // 世代戳：在飞期间输入被编辑 → 着陆的旧结果按作废处理
    let testGen = 0
    const testAi = async () => {
      const gen = ++testGen
      testing.value = true
      testResult.value = null
      try {
        // 草稿值直送——「填了还没存先测」是设置页的自然动作；
        // 空段由服务端回落生效配置
        const r = await settingsApi.testAi({
          baseUrl: aiBase.value.trim(),
          apiKey: aiKey.value.trim(),
          model: aiModelName.value.trim(),
        })
        if (gen === testGen) testResult.value = r
      } catch (e) {
        if (gen === testGen) testResult.value = { ok: false, message: apiErrorMessage(e) }
      } finally {
        if (gen === testGen) testing.value = false
      }
    }
    // 输入一改旧结果即失效——避免「连接成功」挂在已改的配置下误导，同时解锁 testing 供立即重测
    watch([aiBase, aiKey, aiModelName], () => { testGen++; testing.value = false; testResult.value = null })
    const testResultText = computed(() => {
      const r = testResult.value
      if (!r) return ''
      if (!r.ok) return r.message || '连接失败'
      const m = r.modelCount != null ? ` · 模型 ${r.modelCount} 个` : ''
      const found = r.modelFound === true ? ` · ${r.model} 在列` : r.modelFound === false ? ` · ${r.model} 不在名单` : ''
      return `连接成功${m}${found}`
    })

    return {
      loading, loadError, load,
      fields, ai, aiBase, aiKey, aiModelName, aiTimeout,
      cookieDefs, cookieDrafts,
      saving, testing, testResult, testResultText,
      srcText, secretPlaceholder, cookiePlaceholder,
      saveAi, saveCookie, clearOverride, testAi,
      THEMES, currentTheme, setTheme,
      prefVideoOn, prefLyricFontSize, prefGlitchMotion, prefSearchSource, SEARCH_SOURCES, LYRIC_FS_MIN, LYRIC_FS_MAX,
    }
  }
}
</script>

<style scoped>
/* 主区视图（与首页/歌单/搜索/下载同走 --feed-max 左缘轴）：卡片单列限宽 760，左缘严齐顶栏搜索框 */
.settings-panel {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  padding: 20px max(var(--page-pad-x, 20px), calc((100cqw - var(--feed-max, 1280px)) / 2)) 40px;
}
.settings-col { max-width: 760px; margin: 0; display: flex; flex-direction: column; gap: 16px; }

.settings-title { font-family: var(--font-display); font-size: 24px; font-weight: 700; line-height: 1.25; color: var(--ink); margin: 0; }
.settings-sub { font-size: 12px; color: var(--ink-64); margin: 6px 0 0; }
.settings-loading, .settings-error {
  font-size: 13px; color: var(--ink-64); padding: 24px; text-align: center;
}
.settings-error { color: var(--accent-danger-ink, #c0392b); display: flex; gap: 12px; align-items: center; justify-content: center; }

/* 盒与纸面由 .pg-panel 供（glitch 下自动圆角柔影）——这里只留内槽布局 */
.settings-card {
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.settings-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.settings-card-title { font-size: 15px; font-weight: 600; color: var(--ink); margin: 0; }
.settings-hint { font-size: 12px; color: var(--ink-64); margin: 0; line-height: 1.6; }

.settings-row { display: flex; flex-direction: column; gap: 6px; }
.settings-row--flat { flex-direction: row; align-items: center; justify-content: space-between; }
.settings-label { font-size: 12px; color: var(--ink-86); display: flex; align-items: center; gap: 8px; }
.settings-src { font-style: normal; font-size: 11px; font-family: var(--font-mono); }
.settings-src--override { color: var(--accent-magenta-ink, #b03a7c); }
.settings-src--env { color: var(--ink-64); }
/* ink-30 档在纸面仅 ~1.8:1 不达微字线——「未配置」提回 ink-64 元数据档 */
.settings-src--none { color: var(--ink-64); }

.settings-actions { display: flex; gap: 8px; justify-content: flex-end; }
.settings-test { font-size: 12px; margin: 0; font-family: var(--font-mono); }
.settings-test--ok { color: var(--accent-green-ink, #1e7d4f); }
.settings-test--fail { color: var(--accent-danger-ink, #c0392b); }

.settings-cookie { display: flex; flex-direction: column; gap: 6px; padding-top: 12px; border-top: var(--hairline-soft); }
.settings-cookie:first-of-type { border-top: 0; padding-top: 0; }
.settings-cookie-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.settings-textarea {
  width: 100%;
  border: var(--hairline);
  background: var(--paper);
  color: var(--ink);
  font-family: var(--font-mono);
  font-size: 12px;
  padding: 8px 12px;
  resize: vertical;
  min-height: 60px;
  outline: none;
}
/* 与 .pg-field:focus-within 同款内陷环——自定义 textarea 不吃 .pg-field
   圆角化（它挂全局类），glitch 下按同档 4px 补（scoped 下 :root 照常命中） */
.settings-textarea:focus { outline: 2px solid currentColor; outline-offset: -1px; }
:root[data-theme="glitch-restoration"] .settings-textarea { border-radius: 4px; }
.settings-textarea::placeholder { color: var(--ink-64); }
/* iOS 聚焦防缩放要 16px——scoped 自带媒体块：全局 pointer:coarse 规则
   优先级低于 [data-v] 属性选择器，压不住本组件的 12px */
@media (pointer: coarse) {
  .settings-textarea { font-size: 16px; }
}

.settings-themes, .settings-stepper { display: flex; gap: 6px; align-items: center; }
.settings-stepper-val { font-family: var(--font-mono); font-size: 12px; min-width: 44px; text-align: center; }

@media (max-width: 640.98px) {
  .settings-panel { padding: 14px 12px 32px; }
  .settings-card { padding: 14px; gap: 12px; }
}
</style>
