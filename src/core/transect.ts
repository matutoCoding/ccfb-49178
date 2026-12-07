/**
 * 样带布设：在指定岸段、调查日，沿固定沿岸位置 x 从高潮线到低潮线
 * 自动布设样方，并调用潮汐引擎逐样方计算露滩时长。
 */
import {
  clipIntervals,
  dayTideSummary,
  exposureForElevation,
  type DayTideSummary,
} from './tide';
import {
  findProfileCrossings,
  heightAt,
  profileAlongX,
  sedimentAtNearest,
  ZONE_META,
} from './terrain';
import type {
  Quadrat,
  ShoreSection,
  TransectLayout,
  ZoneId,
} from './types';

export interface BuildTransectOptions {
  alongPos?: number;
  quadratCount?: number;
  placement?: 'distance' | 'elevation';
  areaM2?: number;
  /** 方案 id（默认按 岸段+日期 确定性生成） */
  id?: string;
  createdAt?: number;
}

/** 剖面累计弧长（米）：给定 z 处从 z=0 起的沿线长度 */
function arcLengthAt(profile: Array<{ z: number; h: number }>, z: number): number {
  if (z <= profile[0].z) return 0;
  let acc = 0;
  for (let k = 1; k < profile.length; k++) {
    const p0 = profile[k - 1];
    const p1 = profile[k];
    const segLen = Math.hypot(p1.z - p0.z, p1.h - p0.h);
    if (z >= p1.z) {
      acc += segLen;
    } else {
      // z 落在本段内：按 z 比例插值本段内的弧长
      const t = (z - p0.z) / (p1.z - p0.z);
      acc += Math.hypot(z - p0.z, (p1.h - p0.h) * t);
      return acc;
    }
  }
  return acc;
}

/** 由高程反推剖面 z（在 [zLo,zHi] 内取第一次下行穿越） */
function zForElevation(
  grid: ShoreSection['grid'],
  x: number,
  targetH: number,
  zLo: number,
  zHi: number,
): number {
  const crossings = findProfileCrossings(grid, x, targetH, 0.25).filter(
    (z) => z >= zLo - 1 && z <= zHi + 1,
  );
  if (crossings.length > 0) return crossings[0];
  // 兜底：扫描找最接近目标高程的位置
  let bestZ = (zLo + zHi) / 2;
  let bestErr = Infinity;
  for (let z = zLo; z <= zHi; z += 0.5) {
    const err = Math.abs(heightAt(grid, x, z) - targetH);
    if (err < bestErr) {
      bestErr = err;
      bestZ = z;
    }
  }
  return bestZ;
}

function classifyZone(elev: number, highLevel: number, lowLevel: number): ZoneId {
  const r = highLevel - lowLevel;
  if (elev >= lowLevel + (2 * r) / 3) return 'high';
  if (elev >= lowLevel + r / 3) return 'mid';
  return 'low';
}

export function buildTransect(
  section: ShoreSection,
  dateStr: string,
  opts: BuildTransectOptions = {},
): TransectLayout {
  const grid = section.grid;
  const station = section.station;
  const alongPos = opts.alongPos ?? section.defaultPlan.alongPos;
  const quadratCount = Math.max(3, Math.min(21, opts.quadratCount ?? section.defaultPlan.quadratCount));
  const placement = opts.placement ?? section.defaultPlan.placement;
  const areaM2 = opts.areaM2 ?? section.defaultPlan.areaM2;

  const summary: DayTideSummary = dayTideSummary(station, dateStr);
  const highLevel = summary.highest.level;
  const lowLevel = summary.lowest.level;
  const warnings: string[] = [];

  // 高潮线：样带剖面上 h=当日最高潮位 的陆侧第一个交点
  const highCrossings = findProfileCrossings(grid, alongPos, highLevel);
  let highCross = highCrossings[0];
  if (highCross === undefined) {
    const prof = profileAlongX(grid, alongPos, 1);
    highCross = prof.reduce((best, p) => (p.h > best.h ? p : best), prof[0]).z;
    warnings.push(`x=${alongPos.toFixed(0)}m 处地形未达到当日最高潮位 ${highLevel.toFixed(2)}m，高潮线按地形最高点近似`);
  }
  // 低潮线：海侧最后一个交点
  const lowCrossings = findProfileCrossings(grid, alongPos, lowLevel);
  let lowCross = lowCrossings.length > 0 ? lowCrossings[lowCrossings.length - 1] : undefined;
  if (lowCross === undefined) {
    const prof = profileAlongX(grid, alongPos, 1);
    lowCross = prof.reduce((best, p) => (p.h < best.h ? p : best), prof[0]).z;
    warnings.push(`x=${alongPos.toFixed(0)}m 处地形未降到当日最低潮位 ${lowLevel.toFixed(2)}m，低潮线按地形最低点近似`);
  }
  if (lowCross <= highCross) {
    warnings.push('高/低潮线交点顺序异常，已按剖面 15%/85% 位置兜底');
    highCross = grid.width * 0.15;
    lowCross = grid.width * 0.85;
  }

  const profile = profileAlongX(grid, alongPos, 1);
  const arcHigh = arcLengthAt(profile, highCross);

  // 样方 z 坐标：系统等距布点采用“居中格点”，首末样方距高/低潮线半个间距，
  // 避免样方中心恰好压在潮线上导致露滩时长退化为 0。
  const zPositions: number[] = [];
  if (placement === 'elevation') {
    for (let k = 0; k < quadratCount; k++) {
      // 高程在 [lowLevel, highLevel] 内按居中格点取（两端各留半个高程间距）
      const frac = (k + 0.5) / quadratCount;
      const targetH = highLevel + (lowLevel - highLevel) * frac;
      zPositions.push(zForElevation(grid, alongPos, targetH, highCross, lowCross));
    }
  } else {
    for (let k = 0; k < quadratCount; k++) {
      const frac = (k + 0.5) / quadratCount;
      zPositions.push(highCross + (lowCross - highCross) * frac);
    }
  }

  const quadrats: Quadrat[] = zPositions.map((z, k) => {
    const elevation = heightAt(grid, alongPos, z);
    const sediment = sedimentAtNearest(grid, alongPos, z);
    const zone = classifyZone(elevation, highLevel, lowLevel);
    const dayExp = exposureForElevation(station, elevation, summary.dayStart, summary.dayEnd);
    const winIntervals = clipIntervals(dayExp.intervals, summary.windowStart, summary.windowEnd);
    const windowMs = winIntervals.reduce((s, iv) => s + (iv.end - iv.start), 0);
    const windowDuration = summary.windowEnd - summary.windowStart;
    const distanceFromHighM = Math.max(0, arcLengthAt(profile, z) - arcHigh);
    return {
      id: `Q${String(k + 1).padStart(2, '0')}`,
      index: k + 1,
      alongPos,
      crossPos: z,
      elevation,
      sediment,
      zone,
      zoneLabel: ZONE_META[zone].label,
      distanceFromHighM,
      exposureTotalMs: dayExp.totalMs,
      exposureWindowMs: windowMs,
      exposureIntervals: dayExp.intervals,
      windowIntervals: winIntervals,
      accessibleWholeWindow: windowMs >= windowDuration * 0.95,
    };
  });

  const inaccessible = quadrats.filter((q) => !q.accessibleWholeWindow).length;
  if (inaccessible > 0) {
    warnings.push(`有 ${inaccessible} 个样方在两小时作业窗口内并非全程露滩，需按露滩时段安排采样顺序`);
  }

  return {
    id: opts.id ?? `TL-${section.id}-${dateStr}`,
    sectionId: section.id,
    dateStr,
    alongPos,
    quadratCount,
    placement,
    quadratAreaM2: areaM2,
    highLevel,
    lowLevel,
    highCross,
    lowCross,
    windowStart: summary.windowStart,
    windowEnd: summary.windowEnd,
    lowTideTime: summary.lowTideTime,
    quadrats,
    warnings,
    createdAt: opts.createdAt ?? Date.now(),
  };
}

/** 样方在作业窗口内的最佳可采样时刻（取最大露滩区间中点） */
export function bestSampleTime(q: Quadrat): number | null {
  if (q.windowIntervals.length === 0) return null;
  let best = q.windowIntervals[0];
  for (const iv of q.windowIntervals) {
    if (iv.end - iv.start > best.end - best.start) best = iv;
  }
  return (best.start + best.end) / 2;
}
