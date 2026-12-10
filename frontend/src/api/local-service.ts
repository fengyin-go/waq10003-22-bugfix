import { DERIVED_FIELDS, MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, resetRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'
import { domainFor } from '@/domain'
import { formatMeters, parseLength } from '@/domain/measure'
import * as datapackDomain from '@/domain/datapack'
import * as levelingDomain from '@/domain/leveling'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  const problem = domainFor(key).validate(values)
  if (problem.length) {
    return { ok: false, message: `缺少必填字段：${problem.join('、')}` }
  }
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  // 派生字段只由流转写入；登记时留空，长度原样保留实填值。
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(
      meta.fields.map((field) => [field, DERIVED_FIELDS.has(field) ? '' : values[field]?.trim() ?? '']),
    ),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  // 水准路线登记时就把长度核验记在原单上；不合格的落为待补核，长度和单位原样保留。
  if (key === levelingDomain.MODULE) {
    const review = levelingDomain.measureLength(entry)
    entry[levelingDomain.LENGTH_FIELD] = review.message
    if (!review.valid) {
      entry.status = levelingDomain.LENGTH_REVIEW_STATUS
      entry.abnormal = true
      saveRows(key, [...rows, entry])
      return { ok: false, message: `${meta.entity}测段长度无效：${review.message}。原单已按待补核登记，补齐长度和单位后再办` }
    }
  }
  saveRows(key, [...rows, entry])
  return { ok: true, message: `${meta.entity}已登记` }
}

export function runAction(key: string, id: number, action: string): ActionResult {
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field]
    if (!link || listRows(hold.source).some(row => row[hold.match_field] === link && row.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }
  const lastStatus = meta.statuses[meta.statuses.length - 1]

  // 水准路线：长度核验和签认结果分开落盘。长度不合格只置待补核，原单原样保留。
  if (key === levelingDomain.MODULE && (action === '确认记录' || action === '提交确认')) {
    const review = levelingDomain.measureLength(rows[index])
    const updated: EntryRow = {
      ...rows[index],
      [levelingDomain.LENGTH_FIELD]: review.message,
    }
    if (!review.valid) {
      updated.status = levelingDomain.LENGTH_REVIEW_STATUS
      updated.pending = true
      updated.abnormal = true
      saveRows(key, replaceRow(rows, index, updated))
      return { ok: false, message: `${meta.entity}测段长度无效：${review.message}。原单已保留实填长度，待补核` }
    }
    updated.status = target
    updated.pending = target !== lastStatus && target !== '已确认'
    updated.abnormal = NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb))
    saveRows(key, replaceRow(rows, index, updated))
    return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」，${review.message}` }
  }

  if (key === datapackDomain.MODULE && action === '确认记录') {
    const plan = datapackDomain.planDelivery(rows[index], datapackDomain.resolveRoutes(rows[index]['交付内容'], listRows('leveling')))
    const acceptedText = plan.accepted.map((route) => `${datapackDomain.formatRoute(route)} ${formatMeters(route.meters ?? 0)} m`).join('；')
    const deferredText = plan.deferred.map(datapackDomain.describeUnshipped).join('；')
    const total = Math.round(plan.accepted.reduce((sum, route) => sum + (route.meters ?? 0), 0) * 1e6) / 1e6
    if (plan.accepted.length === 0 && datapackDomain.parseRouteRefs(rows[index]['交付内容']).length > 0) {
      return { ok: false, message: `交付清单里没有可计入的路线：${deferredText || '交付内容里没有可识别的路线引用'}` }
    }
    const updated: EntryRow = {
      ...rows[index],
      status: target,
      pending: target !== lastStatus && target !== '已确认',
      abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
      [datapackDomain.ACCEPTED_FIELD]: acceptedText,
      [datapackDomain.METERS_FIELD]: plan.accepted.length ? formatMeters(total) : '',
      [datapackDomain.DEFERRED_FIELD]: deferredText,
      [datapackDomain.SCOPE_FIELD]: String(rows[index][datapackDomain.SCOPE_FIELD] || rows[index]['交付内容'] || ''),
    }
    saveRows(key, replaceRow(rows, index, updated))
    return {
      ok: true,
      message: `${meta.entity}已${action}，当前状态「${target}」。实交 ${formatMeters(total)} m${deferredText ? `；未交：${deferredText}` : ''}`,
    }
  }

  const updated: EntryRow = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

function replaceRow(rows: EntryRow[], index: number, row: EntryRow): EntryRow[] {
  const next = [...rows]
  next[index] = row
  return next
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `\uFEFF${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}


export function getOverview() {
  const all = allRows()
  const cpoints = all['cpoint'] || []
  const levelings = all['leveling'] || []
  const adjustments = all['adjustment'] || []
  const datapacks = all['datapack'] || []
  return {
    totalControlPoints: cpoints.length,
    confirmedControlPoints: cpoints.filter(c => c.status === '已确认').length,
    pendingLevelings: levelings.filter(l => l.pending).length,
    completedAdjustments: adjustments.filter(a => a.status === '已确认').length,
    pendingDeliveries: datapacks.filter(d => d.pending).length,
  }
}
