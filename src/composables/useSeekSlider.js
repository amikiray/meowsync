import { ref, computed } from 'vue'

// 底部播放栏与全屏沉浸层共用的进度条拖拽状态机：
// 指针捕获期间 UI 进度跟随拖拽位置，不与实时播放时钟抢写；
// 正常播放态对百分比做 [0, 100] 钳位且要求 duration > 0，防 seek 漂移溢出
export function useSeekSlider({ activeCurrentTime, duration, canSeek = () => true, onSeek }) {
  const dragActive = ref(false)
  const dragProgress = ref(0)
  // 多指隔离：第二指 pointerdown 不得覆写进行中的拖拽
  const dragPointerId = ref(null)

  const seekProgress = computed(() => {
    if (dragActive.value) return dragProgress.value * 100
    const d = duration.value
    return d > 0 ? Math.max(0, Math.min(100, (activeCurrentTime.value / d) * 100)) : 0
  })

  const positionFromEvent = (e, bar) => {
    const rect = bar.getBoundingClientRect()
    if (!rect.width) return dragProgress.value
    const x = e.clientX - rect.left
    return Math.min(1, Math.max(0, x / rect.width))
  }

  const seekToPosition = (pos) => {
    if (!canSeek()) return
    onSeek(pos)
  }

  const nudgeSeek = (sec) => {
    if (!canSeek()) return
    const d = duration.value
    const target = Math.max(0, Math.min(d || 0, activeCurrentTime.value + sec))
    onSeek(d > 0 ? target / d : 0)
  }

  const onProgressPointerDown = (e) => {
    if (e.button !== 0 || !canSeek() || dragActive.value) return
    const bar = e.currentTarget
    bar.setPointerCapture?.(e.pointerId)
    dragActive.value = true
    dragPointerId.value = e.pointerId
    dragProgress.value = positionFromEvent(e, bar)
  }

  const onProgressPointerMove = (e) => {
    if (!dragActive.value || e.pointerId !== dragPointerId.value) return
    dragProgress.value = positionFromEvent(e, e.currentTarget)
  }

  const onProgressPointerUp = (e) => {
    if (!dragActive.value || e.pointerId !== dragPointerId.value) return
    dragActive.value = false
    dragPointerId.value = null
    // 发 up 点实况而非末次 move 值——coalesced events 下甩动松手不滞后
    onSeek(positionFromEvent(e, e.currentTarget))
  }

  // 失捕获（如切窗/手势中断）时事件 clientX 可能为 0：提交已知 dragProgress 而非跳回 00:00
  const onProgressLostCapture = (e) => {
    if (!dragActive.value || e.pointerId !== dragPointerId.value) return
    dragActive.value = false
    dragPointerId.value = null
    onSeek(dragProgress.value)
  }

  // 浏览器接管手势（pan-y 竖滑起步）时只收拖拽态不 emit——用户本意是滚动而非 seek
  const onProgressPointerCancel = (e) => {
    if (e.pointerId !== dragPointerId.value) return
    dragActive.value = false
    dragPointerId.value = null
  }

  return {
    seekProgress,
    seekToPosition,
    nudgeSeek,
    onProgressPointerDown,
    onProgressPointerMove,
    onProgressPointerUp,
    onProgressLostCapture,
    onProgressPointerCancel,
  }
}
