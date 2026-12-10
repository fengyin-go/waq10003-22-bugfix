import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { listEntries, resetModule } from '@/api/local-service'
import { allRows, flushStorage, resetRows, saveRows, storageKey } from '@/data/local-store'
import { MODULES } from '@/data/modules'

function installFakeWindow() {
  const store = new Map<string, string>()
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
  }
  ;(globalThis as unknown as { window: unknown }).window = { localStorage }
  ;(globalThis as unknown as { localStorage: unknown }).localStorage = localStorage
  return store
}

// 台账整份序列化的边界：内存先改，落盘不阻塞首帧；关页前补写。
describe('本地台账落盘', () => {
  let store: Map<string, string>

  beforeEach(() => {
    store = installFakeWindow()
    MODULES.forEach((m) => resetRows(m.key))
    flushStorage()
  })

  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window
    delete (globalThis as unknown as { localStorage?: unknown }).localStorage
  })

  it('内存改动即时可见，flushStorage 同步补写 localStorage', () => {
    const rows = [{ id: 1, status: '已确认', pending: false, abnormal: false, '登记编号': 'LV-U22-N' }]
    saveRows('leveling', rows)
    expect(listEntries('leveling').items[0]['登记编号']).toBe('LV-U22-N')
    flushStorage()
    const raw = JSON.parse(store.get(storageKey()) ?? '{}')
    expect(raw.leveling[0]['登记编号']).toBe('LV-U22-N')
  })

  it('重置模块后回落到示例数据且可再次落盘', () => {
    resetModule('datapack')
    flushStorage()
    const raw = JSON.parse(store.get(storageKey()) ?? '{}')
    expect(raw.datapack.length).toBe(3)
    expect(allRows().datapack.length).toBe(3)
  })

  it('各模块分别序列化，改动一个模块不影响另一个模块的内容', () => {
    const cpointBefore = allRows().cpoint.map((row) => ({ ...row }))
    saveRows('leveling', [{ id: 9, status: '待补核', pending: true, abnormal: true, '测段长度': '760 m/km' }])
    flushStorage()
    const raw = JSON.parse(store.get(storageKey()) ?? '{}')
    expect(raw.leveling.length).toBe(1)
    expect(raw.cpoint).toEqual(cpointBefore)
  })
})
