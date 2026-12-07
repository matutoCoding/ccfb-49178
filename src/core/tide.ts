/**
 * 潮汐推算引擎 —— 全系统唯一的潮位计算入口。
 *
 * 所有模块（潮位曲线 SVG、Three.js 水面高度、样方露滩时段、
 * 统计与报告中的潮位数据、一致性校验）都必须调用 {@link tideLevelAt}，
 * 因此“露滩时间”与“潮位曲线”在数学上天然一致。
 *
 * 调和展开（对每一个分潮）：
 *   η(t) = Z0 + Σ Aᵢ · cos( ωᵢ · h(t) + φᵢ )
 * 其中 h(t) 为距参考时刻 2026-01-01 00:00（地方时）的小时数，
 * ω 为角速率（度/小时），φ 为相位（度）。
 */
import type { Constituent, Interval, TideStation } from './types';

/** 潮汐相位参考历元：2026-01-01 00:00 本地墙钟时间 */
export const TIDE_EPOCH_MS = new Date(2026, 0, 1, 0, 0, 0).getTime();
export const HOUR_MS = 3600_000;
export const DAY_MS = 86_400_000;

/** 时间戳 → 距参考历元的小时数 */
export function hoursSinceEpoch(tMs: number): number {
  return (tMs - TIDE_EPOCH_MS) / HOUR_MS;
}

/**
 * 逐时刻潮位（米，MSL 基准）。系统内唯一的潮位函数。
 * @param station 潮汐站调和常数
 * @param tMs     任意时刻（毫秒时间戳，按本地墙钟解释）
 */
export function tideLevelAt(station: TideStation, tMs: number): number {
  const h = hoursSinceEpoch(tMs);
  let eta = station.meanLevel ?? 0;
  for (const c of station.constituents) {
    const ang = ((c.speed * h + c.phase) * Math.PI) / 180;
    eta += c.amp * Math.cos(ang);
  }
  return eta;
}

/** 解析 YYYY-MM-DD 为当日 00:00 本地时间戳 */
export function parseDateStr(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map((v) => parseInt(v, 10));
  return new Date(y, (m ?? 1) - 1, d ?? 1, 0, 0, 0).getTime();
}

/** 时间戳 → YYYY-MM-DD（本地） */
export function toDateStr(tMs: number): string {
  const d = new Date(tMs);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** 时间戳 → HH:MM（本地） */
export function fmtHM(tMs: number): string {
  const d = new Date(tMs);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 时间戳 → HH:MM:SS */
export function fmtHMS(tMs: number): string {
  const d = new Date(tMs);
  return `${fmtHM(tMs)}:${String(d.getSeconds()).padStart(2, '0')}`;
}

/** 毫秒时长 → 中文时长，如 “3小时12分” / “45分钟” / “0分钟” */
export function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0分钟';
  const totalMin = Math.round(ms / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}分钟`;
  if (m === 0) return `${h}小时`;
  return `${h}小时${m}分`;
}

/** 毫秒时长 → 小时（保留两位小数） */
export function durationHours(ms: number): number {
  return ms / HOUR_MS;
}

export interface TideSample {
  t: number;
  level: number;
}

/** 生成某日潮位曲线采样（默认 5 分钟一步，288 点） */
export function tideCurve(
  station: TideStation,
  dayStart: number,
  stepMin = 5,
): TideSample[] {
  const step = stepMin * 60000;
  const out: TideSample[] = [];
  for (let t = dayStart; t <= dayStart + DAY_MS; t += step) {
    out.push({ t, level: tideLevelAt(station, t) });
  }
  return out;
}

/** 逐时潮位（00:00 … 23:00，共 24 个整点） */
export function hourlyTide(station: TideStation, dateStr: string): TideSample[] {
  const dayStart = parseDateStr(dateStr);
  const out: TideSample[] = [];
  for (let h = 0; h < 24; h++) {
    const t = dayStart + h * HOUR_MS;
    out.push({ t, level: tideLevelAt(station, t) });
  }
  return out;
}

/** 二分求根：f 在 [a,b] 上异号，返回 f=0 的时刻（精度约 1ms） */
function bisectTime(f: (t: number) => number, a: number, b: number, iterations = 60): number {
  let fa = f(a);
  let lo = a;
  let hi = b;
  for (let i = 0; i < iterations; i++) {
    const mid = (lo + hi) / 2;
    const fm = f(mid);
    if (Math.abs(fm) < 1e-10) return mid;
    if ((fa < 0 && fm < 0) || (fa > 0 && fm > 0)) {
      lo = mid;
      fa = fm;
    } else {
      hi = mid;
    }
  }
  return (lo + hi) / 2;
}

/**
 * 求潮位等于给定高程的所有穿越时刻（升/落潮交点）。
 * 先以 stepMin 粗扫定位异号区间，再二分精确化。
 */
export function findCrossings(
  station: TideStation,
  level: number,
  t0: number,
  t1: number,
  stepMin = 2,
): number[] {
  const step = stepMin * 60000;
  const roots: number[] = [];
  let prevT = t0;
  let prevF = tideLevelAt(station, prevT) - level;
  for (let t = t0 + step; t <= t1; t += step) {
    const f = tideLevelAt(station, t) - level;
    if ((prevF < 0 && f > 0) || (prevF > 0 && f < 0)) {
      roots.push(bisectTime((tt) => tideLevelAt(station, tt) - level, prevT, t));
    } else if (f === 0) {
      roots.push(t);
    }
    prevT = t;
    prevF = f;
  }
  return roots;
}

export interface TideExtremum {
  t: number;
  level: number;
  kind: 'high' | 'low';
}

/**
 * 求区间内所有潮位极值（高潮/低潮）。
 * 用中心差分导数变号定位，再对导数二分求根。
 */
export function findExtrema(
  station: TideStation,
  t0: number,
  t1: number,
  stepMin = 5,
): TideExtremum[] {
  const step = stepMin * 60000;
  const dt = 60_000; // 1 分钟中心差分
  const deriv = (t: number) => tideLevelAt(station, t + dt) - tideLevelAt(station, t - dt);
  const out: TideExtremum[] = [];
  let prevT = t0;
  let prevD = deriv(prevT);
  for (let t = t0 + step; t <= t1; t += step) {
    const d = deriv(t);
    if ((prevD < 0 && d > 0) || (prevD > 0 && d < 0)) {
      const root = bisectTime(deriv, prevT, t);
      const level = tideLevelAt(station, root);
      // 二阶近似：根处左右潮位比较判定高/低
      const left = tideLevelAt(station, root - 5 * 60000);
      const right = tideLevelAt(station, root + 5 * 60000);
      const kind: 'high' | 'low' = level >= left && level >= right ? 'high' : 'low';
      out.push({ t: root, level, kind });
    }
    prevT = t;
    prevD = d;
  }
  return out;
}

/** 黄金分割搜索区间内潮位最大值/最小值的精确时刻 */
export function findGlobalExtreme(
  station: TideStation,
  t0: number,
  t1: number,
  mode: 'max' | 'min',
): TideExtremum {
  // 粗扫找全局最接近的采样点作为 bracket 中心
  const step = 2 * 60000;
  let bestT = t0;
  let bestV = tideLevelAt(station, t0);
  for (let t = t0 + step; t <= t1; t += step) {
    const v = tideLevelAt(station, t);
    if ((mode === 'max' && v > bestV) || (mode === 'min' && v < bestV)) {
      bestV = v;
      bestT = t;
    }
  }
  const span = 3 * 60000;
  let lo = Math.max(t0, bestT - span);
  let hi = Math.min(t1, bestT + span);
  const gr = (Math.sqrt(5) - 1) / 2;
  let c = hi - gr * (hi - lo);
  let d = lo + gr * (hi - lo);
  let fc = tideLevelAt(station, c);
  let fd = tideLevelAt(station, d);
  for (let i = 0; i < 50; i++) {
    const better = mode === 'max' ? fc > fd : fc < fd;
    if (better) {
      hi = d;
      d = c;
      fd = fc;
      c = hi - gr * (hi - lo);
      fc = tideLevelAt(station, c);
    } else {
      lo = c;
      c = d;
      fc = fd;
      d = lo + gr * (hi - lo);
      fd = tideLevelAt(station, d);
    }
  }
  const t = (lo + hi) / 2;
  return { t, level: tideLevelAt(station, t), kind: mode === 'max' ? 'high' : 'low' };
}

export interface ExposureResult {
  /** 露滩区间（h > eta 的时段，已用穿越二分精确化） */
  intervals: Interval[];
  /** 露滩总时长 ms */
  totalMs: number;
}

/**
 * 计算某高程点在 [t0,t1] 内的露滩时段与总时长。
 * 判据与三维水面、潮位曲线完全相同：elevation > tideLevelAt(...)。
 */
export function exposureForElevation(
  station: TideStation,
  elevation: number,
  t0: number,
  t1: number,
): ExposureResult {
  const crossings = findCrossings(station, elevation, t0, t1);
  const intervals: Interval[] = [];
  let exposed = elevation > tideLevelAt(station, t0);
  let segStart = t0;
  for (const c of crossings) {
    if (exposed) {
      if (c > segStart) intervals.push({ start: segStart, end: c });
    } else {
      segStart = c;
    }
    exposed = !exposed;
  }
  if (exposed && t1 > segStart) intervals.push({ start: segStart, end: t1 });
  const totalMs = intervals.reduce((s, iv) => s + (iv.end - iv.start), 0);
  return { intervals, totalMs };
}

/** 把露滩区间裁剪到指定窗口 [w0,w1] */
export function clipIntervals(intervals: Interval[], w0: number, w1: number): Interval[] {
  const out: Interval[] = [];
  for (const iv of intervals) {
    const s = Math.max(iv.start, w0);
    const e = Math.min(iv.end, w1);
    if (e > s) out.push({ start: s, end: e });
  }
  return out;
}

export interface DayTideSummary {
  dateStr: string;
  dayStart: number;
  dayEnd: number;
  /** 当日最高潮 */
  highest: TideExtremum;
  /** 当日最低潮 */
  lowest: TideExtremum;
  /** 全部极值（按时间） */
  extrema: TideExtremum[];
  /** 潮差（最高-最低，米） */
  range: number;
  /** 推荐调查窗口：围绕当日最低潮 ±60 分钟，共 2 小时 */
  windowStart: number;
  windowEnd: number;
  lowTideTime: number;
}

/** 汇总某日潮汐特征，并确定两小时退潮作业窗口 */
export function dayTideSummary(station: TideStation, dateStr: string): DayTideSummary {
  const dayStart = parseDateStr(dateStr);
  const dayEnd = dayStart + DAY_MS;
  const highest = findGlobalExtreme(station, dayStart, dayEnd, 'max');
  const lowest = findGlobalExtreme(station, dayStart, dayEnd, 'min');
  const extrema = findExtrema(station, dayStart, dayEnd);
  const WINDOW = 60 * 60000; // 低潮前后各 1 小时
  return {
    dateStr,
    dayStart,
    dayEnd,
    highest,
    lowest,
    extrema,
    range: highest.level - lowest.level,
    lowTideTime: lowest.t,
    windowStart: lowest.t - WINDOW,
    windowEnd: lowest.t + WINDOW,
  };
}

/** 调和常数公式文本（供潮汐页展示） */
export function harmonicFormula(station: TideStation): string {
  const terms = station.constituents
    .map((c) => `${c.amp.toFixed(2)}cos(${c.speed.toFixed(2)}h${c.phase >= 0 ? '+' : '−'}${Math.abs(c.phase).toFixed(0)}°)`)
    .join(' + ');
  return `η(t) = ${station.meanLevel.toFixed(2)} + ${terms}  (h 为距 2026-01-01 00:00 的小时数)`;
}

/** 供校验脚本使用：用固定步长数值积分露滩时长（独立于区间求交法） */
export function integrateExposureMs(
  station: TideStation,
  elevation: number,
  t0: number,
  t1: number,
  stepSec = 10,
): number {
  const step = stepSec * 1000;
  let exposed = 0;
  for (let t = t0; t < t1; t += step) {
    if (elevation > tideLevelAt(station, t)) exposed += step;
  }
  return exposed;
}

/** 从调和常数列表构造 TideStation 的便捷工厂 */
export function makeStation(
  id: string,
  name: string,
  location: string,
  regime: string,
  constituents: Array<[string, string, number, number, number]>,
): TideStation {
  return {
    id,
    name,
    location,
    meanLevel: 0,
    regime,
    constituents: constituents.map(([name, cn, speed, amp, phase]): Constituent => ({
      name,
      cn,
      speed,
      amp,
      phase,
    })),
  };
}
