// 长度口径：只认「数字 + m / km」的正数，统一换算成米；其余一律算无效值。
// 0.76 km 与 760 m 是同一米数，520 m 仍是 520 m。

export type LengthParse =
  | { valid: true; meters: number; unit: 'm' | 'km' }
  | { valid: false; reason: string }

const LENGTH_PATTERN = /^\s*([0-9]+(?:\.[0-9]+)?)\s*(m|km)?\s*$/i

function trimToSix(value: number): number {
  return Math.round(value * 1e6) / 1e6
}

export function parseLength(raw: unknown): LengthParse {
  const text = String(raw ?? '').trim()
  if (!text) {
    return { valid: false, reason: '测段长度为必填项' }
  }
  // 只允许一个数字和一个单位，数字之间、单位之外混入其它内容都算混写。
  const match = LENGTH_PATTERN.exec(text)
  if (!match) {
    const hasDistance = /[0-9]/.test(text) && /(km|m)/i.test(text)
    return {
      valid: false,
      reason: hasDistance ? `测段长度「${text}」单位不明或混写` : `测段长度「${text}」单位不明`,
    }
  }
  const unit = (match[2] ?? '').toLowerCase()
  if (unit !== 'm' && unit !== 'km') {
    return { valid: false, reason: `测段长度「${text}」单位不明或混写` }
  }
  const value = Number(match[1])
  if (!Number.isFinite(value) || value <= 0) {
    return { valid: false, reason: `测段长度「${text}」不是正数` }
  }
  const meters = trimToSix(unit === 'km' ? value * 1000 : value)
  if (meters <= 0) {
    return { valid: false, reason: `测段长度「${text}」不是正数` }
  }
  return { valid: true, meters, unit: unit as 'm' | 'km' }
}

export function isValidLength(raw: unknown): boolean {
  return parseLength(raw).valid
}

// 把米数写成导出清单里的口径：整数就是 760，带小数保留到 6 位。
export function formatMeters(meters: number): string {
  return String(trimToSix(meters))
}
