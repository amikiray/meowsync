<template>
  <!-- 全局反馈宿主：toast 栈（右下）+ 确认模态（居中）。print-grid，替代原生 alert/confirm -->
  <Teleport to="body">
    <div class="fb-toasts" role="status" aria-live="polite">
      <TransitionGroup name="fb-toast">
        <div
          v-for="t in state.toasts"
          :key="t.id"
          class="fb-toast"
          :class="`fb-toast--${t.type}`"
          @pointerenter="toastHold(t.id, 'pointer:' + $event.pointerId)"
          @pointerleave="toastRelease(t.id, 'pointer:' + $event.pointerId)"
          @focusin="toastHold(t.id, 'focus')"
          @focusout="toastRelease(t.id, 'focus')"
        >
          <span class="fb-toast-tag">{{ tagText(t) }}:</span>
          <span class="fb-toast-text">{{ t.text }}</span>
          <button
            v-if="t.action?.label && t.action?.onAction"
            type="button"
            class="fb-toast-action"
            @click="runToastAction(t)"
          >{{ t.action.label }}</button>
        </div>
      </TransitionGroup>
    </div>

    <div
      v-if="state.confirm"
      class="fb-overlay"
      @click.self="answer(false)"
      @mousedown.self.prevent
      @keydown.esc="answer(false)"
      @keydown="cycleFocus"
    >
      <div
        class="fb-dialog pg-panel pg-corners"
        :class="{ 'fb-dialog--danger': state.confirm.danger }"
        role="alertdialog"
        aria-modal="true"
        :aria-label="state.confirm.message"
      >
        <!-- 内滚挂 body 层：pg-corners 四角标画在 dialog border-box 外 7px，
             overflow 若直接挂 dialog 会常时裁掉它们（不止滚动时） -->
        <div class="fb-dialog-body">
          <p class="fb-message">{{ state.confirm.message }}</p>
          <div class="fb-actions">
            <button
              ref="cancelBtn"
              class="fb-btn ink-btn ink-btn--ghost ink-btn--sm"
              @click="answer(false)"
            >取消</button>
            <button
              class="fb-btn ink-btn ink-btn--sm"
              :class="{ 'fb-btn--danger': state.confirm.danger }"
              @click="answer(true)"
            >{{ state.confirm.confirmText }}</button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script>
import { watch, nextTick, ref } from 'vue'
import { useFeedbackState, resolveConfirm, toastDismiss, toastHold, toastRelease } from '../lib/feedback'
import { trapTabKeydown } from '../lib/focus-trap'

export default {
  name: 'FeedbackHost',
  setup() {
    const state = useFeedbackState()
    const cancelBtn = ref(null)

    // 英文枚举戳本地化——渲染文案与 fb-toast--{type} 样式类解耦，
    // 未知类型原样透出（未来新 type 不静默消失）
    const TOAST_TAG = { info: '提示', success: '完成', error: '错误' }
    const tagText = (t) => TOAST_TAG[t.type] || t.type

    const answer = (ok) => resolveConfirm(ok)

    // 动作键：执行回调后无论成败都回收 toast——动作语义是"响应即跳转"，
    // 失败路径（导航被拦等）由目标侧自行交代，挂着的 toast 没有价值。
    // onAction 按同步语义设计——返回 Promise 的 rejection 只兜 noise 不交代
    const runToastAction = (t) => {
      // 淡出窗 180ms 内 pointer-events 只挡得住指针——焦点还在动作键上时
      // Enter/Space 会再发 click，已结算的 toast 不得二次派发 onAction
      if (!state.toasts.includes(t)) return
      try {
        Promise.resolve(t.action?.onAction?.()).catch(() => {})
      } finally { toastDismiss(t.id) }
    }

    // 模态内焦点循环——两个按钮间往复，不让 Tab 逃出去点背景页。
    // 首尾互跳共享实现（lib/focus-trap.js）：两枚 .fb-btn 即窗内全部
    // 可聚焦集，边沿回绕与自然 Tab 序叠加后与原 modulo 循环等价
    const cycleFocus = (e) => trapTabKeydown(e)

    // 打开确认框时焦点落在「取消」——破坏性操作默认安全项；关闭时归还焦点
    let lastFocused = null
    watch(() => state.confirm, async (c) => {
      if (c) {
        if (!lastFocused) lastFocused = document.activeElement
        await nextTick()
        cancelBtn.value?.focus()
      } else {
        const target = lastFocused
        lastFocused = null
        if (target?.isConnected) target.focus()
      }
    })

    return { state, cancelBtn, answer, cycleFocus, runToastAction, toastHold, toastRelease, tagText }
  }
}
</script>

<style scoped>
.fb-toasts {
  position: fixed;
  right: 16px;
  bottom: calc(96px + env(safe-area-inset-bottom, 0px));
  z-index: calc(var(--z-menu, 9999) + 10);
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: min(340px, calc(100vw - 32px));
  pointer-events: none;
}

/* 纸面发丝盒 toast：左缘发丝色条（success 绿戳 / error 危险红 / info 墨色） */
.fb-toast {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 9px 12px;
  font-family: var(--font-mono);
  font-weight: 300;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ink);
  background: var(--paper);
  border: var(--hairline);
  pointer-events: auto;
}

.fb-toast-text { flex: 1; min-width: 0; }

/* toast 内动作键（"查看进度"）：发丝小钮，贴右缘不撑高 */
.fb-toast-action {
  flex-shrink: 0;
  align-self: center;
  height: 24px; /* 对齐小件档（icobtn--sm/chip 同档），不锁会漂到 ~23 脱档 */
  padding: 2px 8px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ink);
  background: transparent;
  border: var(--hairline);
  cursor: pointer;
}

.fb-toast-action:hover:not(:disabled) {
  background: var(--ink);
  color: var(--paper);
}

/* 类型区分用色块而非彩字——绿色文字在纸面 <3:1 不达标 */
.fb-toast-tag::before {
  content: '■';
  margin-right: 6px;
  font-size: 9px;
  vertical-align: 1px;
  color: var(--ink);
}
.fb-toast--success .fb-toast-tag::before { color: var(--accent-green); }
.fb-toast--error .fb-toast-tag::before { color: var(--accent-danger); }

.fb-toast-tag {
  letter-spacing: .05em;
  color: var(--ink);
}

.fb-toast-enter-active,
.fb-toast-leave-active {
  transition: opacity 0.18s, transform 0.18s;
}
/* 淡出窗内动作键仍可点会双发 onAction——摘出 DOM 前禁指 */
.fb-toast-leave-active { pointer-events: none; }
@media (prefers-reduced-motion: reduce) {
  .fb-toast-enter-active,
  .fb-toast-leave-active { transition: none; }
}

.fb-toast-enter-from {
  opacity: 0;
  transform: translateY(6px);
}

.fb-toast-leave-to {
  opacity: 0;
}

.fb-overlay {
  position: fixed;
  inset: 0;
  z-index: calc(var(--z-menu, 9999) + 20);
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--scrim);
  /* 固定遮罩默认 overflow:visible，overscroll-behavior 对非滚动容器是
     死声明——hidden 使其恒处滚动边界，contain 才真正截链 */
  overflow: hidden;
}

/* 纸面盒 + 角部裁切标记（pg-panel/pg-corners 提供盒与 tick） */
.fb-dialog {
  width: min(340px, calc(100vw - 24px));
}

.fb-dialog-body {
  padding: 20px;
  /* 长错误文案在矮屏/键盘态会被上下裁到按钮不可达——限高内滚
     （挂在内层：dialog 保持 overflow:visible 才不裁 pg-corners 角标）。
     vh 先行再 dvh——与 .pg-menu/.atp-dialog 同款双档回落 */
  max-height: calc(100vh - 48px);
  max-height: calc(100dvh - 48px);
  overflow-y: auto;
}

.fb-message {
  font-size: 13px;
  line-height: 1.6;
  color: var(--ink-86);
  word-break: break-word;
}

.fb-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 18px;
}

/* .fb-btn 类名保留——cycleFocus 靠它抓模态内按钮 */
.fb-btn--danger {
  background: transparent;
  border: 1.2px solid var(--accent-danger);
  color: var(--accent-danger-ink);
}

.fb-btn--danger:hover:not(:disabled) {
  background: var(--accent-danger-ink); /* 深档实底——accent 本色上纸字不达标 */
  color: var(--paper);
}
</style>
