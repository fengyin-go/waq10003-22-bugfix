import { SEED_ROWS } from './seed'
import type { EntryRow } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
const STORAGE_KEY = 'survey-station:entries'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function readStorage(): Record<string, EntryRow[]> {
  const fallback = clone(SEED_ROWS)
  if (typeof window === 'undefined' || !window.localStorage) {
    return fallback
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, EntryRow[]>
    return { ...fallback, ...parsed }
  } catch {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
}

let cache: Record<string, EntryRow[]> | null = null
// 每个模块的 JSON 文本缓存。台账可能有上万条（例如 16000 条水准路线），
// 改动只发生在某一个模块时，没必要把其它模块重新序列化一遍。
const serialized = new Map<string, string>()
let dirty = false
let flushTimer: ReturnType<typeof setTimeout> | null = null
let frameHandle: number | null = null

function primeSerialized(): void {
  serialized.clear()
  if (cache === null) return
  for (const [key, rows] of Object.entries(cache)) {
    serialized.set(key, JSON.stringify(rows))
  }
}

function buildPayload(): string {
  if (cache === null) return '{}'
  const parts: string[] = []
  for (const [key, rows] of Object.entries(cache)) {
    let text = serialized.get(key)
    if (text === undefined) {
      text = JSON.stringify(rows)
      serialized.set(key, text)
    }
    parts.push(`${JSON.stringify(key)}:${text}`)
  }
  return `{${parts.join(',')}}`
}

// 先更新内存，等这一帧绘制完成后再写 localStorage；关页/刷新前同步补写，
// 不能让整份台账的序列化卡住点击到首帧的绘制。
function persistNow(): void {
  if (frameHandle !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(frameHandle)
  }
  frameHandle = null
  if (flushTimer !== null) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  if (!dirty || cache === null) return
  dirty = false
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, buildPayload())
  }
}

export function flushStorage(): void {
  persistNow()
}

function schedulePersist(): void {
  dirty = true
  const write = () => {
    frameHandle = null
    flushTimer = null
    persistNow()
  }
  if (typeof window === 'undefined') return
  if (typeof requestAnimationFrame === 'function') {
    frameHandle = requestAnimationFrame(() => {
      frameHandle = null
      flushTimer = setTimeout(write, 0)
    })
    return
  }
  flushTimer = setTimeout(write, 0)
}

function installFlushHooks(): void {
  if (typeof window === 'undefined' || !window.addEventListener) return
  const flush = () => persistNow()
  window.addEventListener('pagehide', flush)
  window.addEventListener('visibilitychange', flush)
  window.addEventListener('beforeunload', flush)
}

export function allRows(): Record<string, EntryRow[]> {
  if (cache === null) {
    cache = readStorage()
    primeSerialized()
    installFlushHooks()
  }
  return cache
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

export function saveRows(key: string, rows: EntryRow[]): void {
  cache = { ...allRows(), [key]: rows }
  serialized.delete(key)
  schedulePersist()
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  return rows
}

export function storageKey(): string {
  return STORAGE_KEY
}

export function replaceAllRows(next: Record<string, EntryRow[]>): void {
  cache = { ...clone(SEED_ROWS), ...next }
  serialized.clear()
  schedulePersist()
}
