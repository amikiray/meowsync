import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cycleMenuItems } from '../../src/lib/focus-trap.js'
import { proxiedCoverUrl } from '../../src/lib/song.js'
import { initSync, pullFromServer, resetSyncState } from '../../src/lib/sync.js'
import { LS_KEYS } from '../../src/lib/storage.js'

vi.mock('../../src/api/sync.js', () => ({
  syncApi: { pull: vi.fn(), push: vi.fn() },
  openSyncEvents: vi.fn(() => null),
}))
vi.mock('../../src/lib/theme.js', () => ({ applyRemoteTheme: vi.fn() }))

import { syncApi } from '../../src/api/sync.js'

describe('深审回归：前端安全、焦点管理与同步持久性', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    resetSyncState()
  })

  it('P0-3 proxiedCoverUrl：阻断相对路径走私与 SVG data URL', () => {
    expect(proxiedCoverUrl('/\t/evil.com/x.jpg')).toBe('')
    expect(proxiedCoverUrl('/\\evil.com/x.jpg')).toBe('')
    expect(proxiedCoverUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe('')
    expect(proxiedCoverUrl('/downloads/cover/1')).toBe('/downloads/cover/1')
  })

  it('P0-5 cycleMenuItems：焦点位于输入框/文本域时不劫持上下方向键', () => {
    document.body.innerHTML = `
      <div id="menu">
        <input id="inp" type="text" />
        <button class="pg-menu-item" id="b1">A</button>
        <button class="pg-menu-item" id="b2">B</button>
      </div>`
    const menu = document.getElementById('menu')
    const inp = document.getElementById('inp')
    inp.focus()
    const ev = new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true })
    Object.defineProperty(ev, 'currentTarget', { value: menu })
    expect(cycleMenuItems(ev)).toBe(false)
    expect(ev.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(inp)
  })

  it('P1 sync.js：localStorage 配额满写入失败时不推进 SINCE_KEY 水位', async () => {
    syncApi.pull.mockResolvedValue({
      serverTime: 123456,
      items: [
        { key: 'prefs', value: JSON.stringify({ videoOn: false }), updatedAt: 1000 },
      ],
    })
    initSync()
    const realSetItem = Storage.prototype.setItem
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (k, v) {
      if (k === LS_KEYS.PREFS) throw new DOMException('QuotaExceededError', 'QuotaExceededError')
      return realSetItem.call(this, k, v)
    })
    try {
      await pullFromServer()
    } finally {
      spy.mockRestore()
    }
    expect(localStorage.getItem('meowsync_sync_since')).toBeNull()
  })
})
