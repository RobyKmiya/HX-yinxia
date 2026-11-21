// 音匣 · 增益结构预算（0.4.1 抗削波）
// 高音量失真的根源：源峰值 ≤1.0 的曲目经 EQ 正增益（如流行预设 +3dB）后峰值冲到
// 1.4+，在 D/A 边界硬削波——高潮/瞬态密集段最明显，削掉的高频就是「沉闷」感。
// 修法：在 EQ 前插一级补偿衰减（headroom），量 = 需要的正增益预算（EQ 最大正增益
// 与 ReplayGain 正增益取大者）。 compensated 后过冲峰值回到 ≤1.0，响度感知由 EQ
// 的低频增益自然补回。此函数为纯函数，engine.ts 与单测共用（scripts/test-worklet.mjs）。
export function computeHeadroomDb(
  eqBands: number[],
  rgEnabled: boolean,
  rgDb: number,
  rgPreamp: number
): number {
  const eqBoost = eqBands.length ? Math.max(0, ...eqBands.map((b) => b || 0)) : 0
  const rgTotal = rgEnabled ? (rgDb || 0) + (rgPreamp || 0) : 0
  return Math.max(0, eqBoost, rgTotal > 0 ? rgTotal : 0)
}

/** dB → 线性增益 */
export function dbToGain(db: number): number {
  return Math.pow(10, db / 20)
}
