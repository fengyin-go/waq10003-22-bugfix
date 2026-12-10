import { describe, it, expect, beforeEach } from 'vitest'
import { createEntry, listEntries, runAction, exportEntries } from '@/api/local-service'
import { resetRows, saveRows } from '@/data/local-store'
import { MODULES } from '@/data/modules'
import { parseLength } from '@/domain/measure'
import { resolveRoutes, planDelivery, parseRouteRefs } from '@/domain/datapack'
import type { EntryRow } from '@/data/types'

// 水准路线长度单位与数据交付签交的业务链路
describe('水准路线测段长度口径', () => {
  it('m 与 km 统一换算成米', () => {
    expect(parseLength('760 m')).toEqual({ valid: true, meters: 760, unit: 'm' })
    expect(parseLength('0.76 km')).toEqual({ valid: true, meters: 760, unit: 'km' })
    expect(parseLength('520 m')).toEqual({ valid: true, meters: 520, unit: 'm' })
    expect(parseLength('0.52km')).toEqual({ valid: true, meters: 520, unit: 'km' })
  })

  it('单位不明、混写、非正数都是无效值', () => {
    for (const raw of ['760', '760m/km', '760 m 520 m', '0 m', '-5 m', 'abc', 'm', '0.76 km 520 m']) {
      expect(parseLength(raw).valid).toBe(false)
    }
  })
})

describe('交付引用按原登记号与版本核对', () => {
  const routes: EntryRow[] = [
    { id: 1, status: '已确认', pending: false, abnormal: false, '登记编号': 'LV-U22-N', '生效版本': 'V1', '测段长度': '760 m' },
    { id: 2, status: '已确认', pending: false, abnormal: false, '登记编号': 'LV-U22-S', '生效版本': 'V1', '测段长度': '520 m' },
    { id: 3, status: '已确认', pending: false, abnormal: false, '登记编号': 'LV-U22-X', '生效版本': 'V1', '测段长度': '760 m/km' },
  ]

  it('解析原单里的路线引用', () => {
    expect(parseRouteRefs('LV-U22-N@V1、LV-U22-S@V1、LV-U22-X@V1')).toEqual([
      { 登记编号: 'LV-U22-N', 生效版本: 'V1' },
      { 登记编号: 'LV-U22-S', 生效版本: 'V1' },
      { 登记编号: 'LV-U22-X', 生效版本: 'V1' },
    ])
  })

  it('带错单位的旧档不计入交付', () => {
    const resolved = resolveRoutes('LV-U22-N@V1、LV-U22-S@V1、LV-U22-X@V1', routes)
    expect(resolved.map((r) => r.meters)).toEqual([760, 520, null])
  })

  it('本班 1000 m，整条路线要么交要么留', () => {
    const deliver: EntryRow = {
      id: 9, status: '待确认', pending: true, abnormal: false,
      '交付内容': 'LV-U22-N@V1、LV-U22-S@V1、LV-U22-X@V1',
      '附注': '本班只剩 1000 m 的复测量，班里不接半条路线',
    }
    const plan = planDelivery(deliver, resolveRoutes(deliver['交付内容'], routes))
    expect(plan.accepted.map((r) => r.meters)).toEqual([760])
    expect(plan.deferred.map((r) => r.登记编号)).toEqual(['LV-U22-S', 'LV-U22-X'])
    const southFirst: EntryRow = { ...deliver, '交付内容': 'LV-U22-S@V1、LV-U22-N@V1、LV-U22-X@V1' }
    const plan2 = planDelivery(southFirst, resolveRoutes(southFirst['交付内容'], routes))
    expect(plan2.accepted.map((r) => r.meters)).toEqual([520])
  })

  it('容量数字不会被交付内容里误认成容量', () => {
    const row: EntryRow = { id: 9, status: '待确认', pending: true, abnormal: false, '交付内容': 'LV-U22-N@V1、LV-U22-S@V1', '附注': '北线能覆盖较多待复测点' }
    expect(planDelivery(row, resolveRoutes(row['交付内容'], routes)).accepted.length).toBe(2)
  })
})

describe('工作台流转', () => {
  beforeEach(() => {
    MODULES.forEach(m => resetRows(m.key))
  })

  it('长度无效的水准路线确认失败并留原单待补核', () => {
    saveRows('leveling', [
      { id: 1, status: '待确认', pending: true, abnormal: false, '起点点名': 'P1', '终点点名': 'P2', '测段长度': '760 m/km', '登记编号': 'LV-U22-X', '负责人': '周', '生效版本': 'V1', '附注': '' },
    ])
    const result = runAction('leveling', 1, '确认记录')
    expect(result.ok).toBe(false)
    const row = listEntries('leveling').items.find(r => r.id === 1)!
    expect(row.status).toBe('待补核')
    expect(row['测段长度']).toBe('760 m/km')
  })

  it('核准长度后可以继续确认', () => {
    saveRows('leveling', [
      { id: 1, status: '待确认', pending: true, abnormal: false, '起点点名': 'P1', '终点点名': 'P2', '测段长度': '0.76 km', '登记编号': 'LV-U22-N', '负责人': '周', '生效版本': 'V1', '附注': '' },
    ])
    expect(runAction('leveling', 1, '确认记录').ok).toBe(true)
    expect(listEntries('leveling').items[0].status).toBe('已确认')
  })

  it('签交写入台账，导出清单与台账一致', () => {
    saveRows('leveling', [
      { id: 1, status: '已确认', pending: false, abnormal: false, '起点点名': 'P1', '终点点名': 'P2', '测段长度': '760 m', '登记编号': 'LV-U22-N', '负责人': '周', '生效版本': 'V1', '附注': '' },
      { id: 2, status: '已确认', pending: false, abnormal: false, '起点点名': 'P3', '终点点名': 'P4', '测段长度': '520 m', '登记编号': 'LV-U22-S', '负责人': '周', '生效版本': 'V1', '附注': '' },
      { id: 3, status: '待补核', pending: true, abnormal: true, '起点点名': 'P5', '终点点名': 'P6', '测段长度': '760 m/km', '登记编号': 'LV-U22-X', '负责人': '周', '生效版本': 'V1', '附注': '' },
    ])
    saveRows('datapack', [
      { id: 11, status: '待确认', pending: true, abnormal: false, '交付内容': 'LV-U22-N@V1、LV-U22-S@V1、LV-U22-X@V1', '接收单位': '队部', '交付日期': '2026-12-10', '登记编号': 'DP-U22', '负责人': '周', '生效版本': 'V1', '附注': '本班只剩 1000 m 的复测量，班里不接半条路线' },
    ])
    const result = runAction('datapack', 11, '确认记录')
    expect(result.ok).toBe(true)
    const row = listEntries('datapack').items[0]
    expect(row.status).toBe('已确认')
    expect(row['实交路线']).toContain('LV-U22-N@V1 760 m')
    expect(row['实交路线']).not.toContain('LV-U22-S')
    expect(row['实交米数']).toBe('760')
    expect(row['未交路线']).toContain('LV-U22-S')
    expect(row['未交路线']).toContain('待补核')
    const csv = exportEntries('datapack').content
    expect(csv).toContain('DP-U22')
    expect(csv).toContain('760')
    expect(csv).toContain('LV-U22-S')
  })
})
