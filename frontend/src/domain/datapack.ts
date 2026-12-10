import { formatMeters, isValidLength, parseLength } from './measure'
import type { EntryRow } from '@/data/types'

export const MODULE = 'datapack'
export const ENTITY = '数据交付'
export const NAME = '数据交付'
export const OPERATION_TERM = "确认记录"
export const FIELDS = ["交付内容", "接收单位", "交付日期", "登记编号", "负责人", "生效版本", "附注", "交付范围", "实交路线", "实交米数", "未交路线"]
export const REQUIRED_FIELDS = ["交付内容", "接收单位", "交付日期"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"确认记录": "已确认", "签交": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}
export const ACCEPTED_FIELD = '实交路线'
export const METERS_FIELD = '实交米数'
export const DEFERRED_FIELD = '未交路线'
export const SCOPE_FIELD = '交付范围'

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

// 交付原单只引用「登记编号@生效版本」形式的水准路线；显示已确认不算数，要按原登记号和
// 版本回查原档，并以原档里实填的长度（换算成米）来判断能不能计入本次交付。
const REF_PATTERN = /([A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+)(?:@([A-Za-z0-9._-]+))?/g

export function parseRouteRefs(raw: unknown): { 登记编号: string; 生效版本: string }[] {
  const text = String(raw ?? '')
  const refs: { 登记编号: string; 生效版本: string }[] = []
  const seen = new Set<string>()
  let match: RegExpExecArray | null
  REF_PATTERN.lastIndex = 0
  while ((match = REF_PATTERN.exec(text)) !== null) {
    const id = match[1]
    const version = (match[2] ?? '').trim()
    const key = `${id}@${version}`
    if (!id || seen.has(key)) continue
    seen.add(key)
    refs.push({ 登记编号: id, 生效版本: version })
  }
  return refs
}

export type ResolvedRoute = {
  登记编号: string
  生效版本: string
  meters: number | null
  reason?: string
}

export function resolveRoutes(raw: unknown, routes: EntryRow[]): ResolvedRoute[] {
  const index = new Map<string, EntryRow[]>()
  for (const row of routes) {
    const id = String(row['登记编号'] ?? '').trim()
    const bucket = index.get(id)
    if (bucket) bucket.push(row)
    else index.set(id, [row])
  }
  const resolved: ResolvedRoute[] = []
  for (const ref of parseRouteRefs(raw)) {
    const id = ref.登记编号
    const candidates = index.get(id) ?? []
    if (candidates.length === 0) {
      resolved.push({ ...ref, meters: null, reason: `原登记号 ${id} 未找到` })
      continue
    }
    // 原单没写版本时，只有登记号唯一对应一条路线才继续核对；多条就宁可判为版本不明。
    const byVersion = ref.生效版本
      ? candidates.filter((row) => String(row['生效版本'] ?? '').trim() === ref.生效版本)
      : candidates
    if (byVersion.length !== 1) {
      resolved.push({
        ...ref,
        meters: null,
        reason: ref.生效版本 ? `${id}@${ref.生效版本} 版本不唯一` : `${id} 未写明生效版本且原档不唯一`,
      })
      continue
    }
    const route = byVersion[0]
    const version = ref.生效版本 || String(route['生效版本'] ?? '').trim()
    if (String(route.status) === '已撤回') {
      resolved.push({ 登记编号: id, 生效版本: version, meters: null, reason: `${id}@${version} 已撤回` })
      continue
    }
    const parsed = parseLength(route['测段长度'])
    if (!parsed.valid) {
      resolved.push({
        登记编号: id,
        生效版本: version,
        meters: null,
        reason: `${id}@${version} ${parsed.reason}，待补核`,
      })
      continue
    }
    resolved.push({ 登记编号: id, 生效版本: version, meters: parsed.meters })
  }
  return resolved
}

const CAPACITY_KEYWORDS = /(本班|容量|余量|剩余|只剩|复测|上限|可交|限额|指标|承接)/

function parseMeters(text: string): number | null {
  const match = /([0-9]+(?:\.[0-9]+)?)\s*(km|m)/i.exec(text)
  if (!match) return null
  const parsed = parseLength(`${match[1]} ${match[2]}`)
  return parsed.valid ? parsed.meters : null
}

// 本班可承接的复测里程：写在原单的附注、交付内容或单独字段里，例如
// 「本班只剩 1000 m 的复测量」。只认带容量语境的那个米数，避免把路线的 1280 m 当成容量。
export function capacityMeters(row: EntryRow): number | null {
  const candidates: { meters: number; order: number }[] = []
  let order = 0
  const inspect = (label: string, text: string) => {
    const pattern = /([0-9]+(?:\.[0-9]+)?)\s*(km|m)\b/gi
    let match: RegExpExecArray | null
    while ((match = pattern.exec(text)) !== null) {
      const meters = parseMeters(`${match[1]} ${match[2]}`)
      if (meters === null) continue
      const start = Math.max(0, match.index - 18)
      const end = Math.min(text.length, match.index + match[0].length + 18)
      const context = `${label} ${text.slice(start, end)}`
      if (CAPACITY_KEYWORDS.test(context)) {
        candidates.push({ meters, order: order++ })
      }
    }
  }
  for (const [field, value] of Object.entries(row)) {
    if (typeof value !== 'string' || value.trim() === '') continue
    inspect(field, value)
  }
  if (candidates.length) return candidates[0].meters
  const note = String(row['附注'] ?? '')
  const only = /([0-9]+(?:\.[0-9]+)?)\s*(km|m)/i.exec(note)
  return only ? parseMeters(`${only[1]} ${only[2]}`) : null
}

export type DeliveryPlan = {
  accepted: ResolvedRoute[]
  deferred: ResolvedRoute[]
}

// 一条路线要么整条交，要么整条留到下班次，不接半条。容量不够时按原单列出的先后顺序装车；
// 已核过长度的路线只是排到下班次，不能因此记成长度不合格。
export function planDelivery(row: EntryRow, resolved: ResolvedRoute[]): DeliveryPlan {
  const capacity = capacityMeters(row)
  const accepted: ResolvedRoute[] = []
  const deferred: ResolvedRoute[] = []
  let used = 0
  for (const route of resolved) {
    if (route.meters === null) {
      deferred.push(route)
      continue
    }
    if (capacity !== null && used + route.meters > capacity) {
      deferred.push({
        ...route,
        reason: `本班复测容量 ${formatMeters(capacity)} m 已安排 ${formatMeters(used)} m，本班不接半条路线，留到下班次`,
      })
      continue
    }
    accepted.push(route)
    used = Math.round((used + route.meters) * 1e6) / 1e6
  }
  return { accepted, deferred }
}

// 未交原因别把「版本不唯一 / 原登记号未找到 / 已撤回」也吞成 IdempotentLength，逐条保留。
export function describeUnshipped(route: ResolvedRoute): string {
  const metres = route.meters === null ? '长度未核过' : `${formatMeters(route.meters)} m`
  const reason = route.reason ?? '未交'
  return `${formatRoute(route)} ${metres}（${reason}）`
}

export function formatRoute(route: ResolvedRoute): string {
  return `${route.登记编号}@${route.生效版本}`
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}

export { isValidLength }
