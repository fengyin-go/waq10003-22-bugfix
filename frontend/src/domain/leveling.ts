import type { EntryRow } from '@/data/types'
import { formatMeters, parseLength } from './measure'

export const MODULE = 'leveling'
export const ENTITY = '水准路线'
export const NAME = '水准路线'
export const OPERATION_TERM = "确认记录"
export const FIELDS = ["起点点名", "终点点名", "测段长度", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["起点点名", "终点点名", "测段长度"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"确认记录": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

// 长度不合格时原单保留实填的长度和单位，只置为待补核，不得签认。
export const LENGTH_REVIEW_STATUS = '待补核'
export const LENGTH_FIELD = '长度核验'

export function measureLength(row: EntryRow): { valid: boolean; meters: number | null; message: string } {
  const parsed = parseLength(row['测段长度'])
  if (!parsed.valid) {
    return { valid: false, meters: null, message: parsed.reason }
  }
  return {
    valid: true,
    meters: parsed.meters,
    message: `长度核过：${formatMeters(parsed.meters)} m`,
  }
}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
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
