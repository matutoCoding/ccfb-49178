/**
 * 潮间带调查系统 —— 核心领域类型
 *
 * 高程与潮位统一采用同一高程基准：平均海平面 (MSL)，单位米。
 * 地形 h > 0 表示高出平均海平面（陆侧），h < 0 表示低于平均海平面（海侧）。
 * 所有露滩判断都归结为同一个不等式： 地形高程 h > 当时潮位 eta(t)。
 */

/** 底质类型 */
export type SedimentType = 'mud' | 'sand' | 'gravel' | 'rock';

/** 潮区（按调查日潮差三等分：高/中/低潮区） */
export type ZoneId = 'high' | 'mid' | 'low';

/** 潮汐调和分潮 */
export interface Constituent {
  /** 分潮符号，如 M2 / S2 / K1 / O1 / M4 */
  name: string;
  /** 中文名称 */
  cn: string;
  /** 角速率（度/小时） */
  speed: number;
  /** 振幅（米，MSL 基准） */
  amp: number;
  /** 相位（度，相对参考时刻 2026-01-01 00:00 地方时） */
  phase: number;
}

/** 潮汐站（岸段附带的调和常数） */
export interface TideStation {
  id: string;
  name: string;
  location: string;
  /** 平均海面改正（米），本系统基准统一为 0，保留字段以便导入 */
  meanLevel: number;
  /** 调和常数表 */
  constituents: Constituent[];
  /** 潮汐性质描述，如“正规半日潮” */
  regime: string;
}

/**
 * 规则网格地形（DEM）。
 * nx / nz 为顶点数；x 轴沿岸线走向（alongshore，0..length），
 * z 轴垂直岸线由陆向海（crossshore，0..width）。
 * heights / sediment 长度均为 nx*nz，索引 j*nx + i。
 */
export interface TerrainGrid {
  nx: number;
  nz: number;
  /** 沿岸总长度（米） */
  length: number;
  /** 垂直岸线总宽度（米） */
  width: number;
  /** x 方向点距 = length/(nx-1) */
  dx: number;
  /** z 方向点距 = width/(nz-1) */
  dz: number;
  heights: number[];
  sediment: SedimentType[];
}

/** 岸段 */
export interface ShoreSection {
  id: string;
  name: string;
  region: string;
  summary: string;
  grid: TerrainGrid;
  station: TideStation;
  /** 推荐调查日期 YYYY-MM-DD（该日有白天合适的低潮窗口） */
  recommendedDate: string;
  /** 默认样带布设参数 */
  defaultPlan: {
    /** 样带沿岸位置 x（米） */
    alongPos: number;
    /** 样方数量 */
    quadratCount: number;
    /** 样方面积（平方米，边长默认 1m） */
    areaM2: number;
    placement: 'distance' | 'elevation';
  };
  createdAt: number;
  /** 内置测试岸段 */
  builtin?: boolean;
}

/** 时间区间（毫秒时间戳） */
export interface Interval {
  start: number;
  end: number;
}

/** 样方（样带上的采样点） */
export interface Quadrat {
  id: string;
  index: number;
  /** 沿岸位置 x（米） */
  alongPos: number;
  /** 垂直岸线位置 z（米，陆→海） */
  crossPos: number;
  /** 地形高程（米，MSL） */
  elevation: number;
  /** 底质 */
  sediment: SedimentType;
  zone: ZoneId;
  zoneLabel: string;
  /** 距高潮线的沿线距离（米） */
  distanceFromHighM: number;
  /** 调查日全天露滩时长（毫秒，由潮汐函数积分/求交得到） */
  exposureTotalMs: number;
  /** 计划作业窗口（最低潮前后各 1 小时，共 2 小时）内露滩时长（毫秒） */
  exposureWindowMs: number;
  /** 全天露滩时段（已用穿越点二分精确化） */
  exposureIntervals: Interval[];
  /** 作业窗口内的露滩时段 */
  windowIntervals: Interval[];
  /** 作业窗口内是否几乎全程露滩（>=95%），即“可全程下脚作业” */
  accessibleWholeWindow: boolean;
}

/** 样带布设方案（可保存到 IndexedDB） */
export interface TransectLayout {
  id: string;
  sectionId: string;
  dateStr: string;
  alongPos: number;
  quadratCount: number;
  placement: 'distance' | 'elevation';
  quadratAreaM2: number;
  /** 当日最高潮位 / 最低潮位（米），即高/低潮线高程 */
  highLevel: number;
  lowLevel: number;
  /** 高潮线 / 低潮线在样带上的 z 坐标（米） */
  highCross: number;
  lowCross: number;
  /** 推荐作业窗口（围绕当日最低潮的 2 小时） */
  windowStart: number;
  windowEnd: number;
  lowTideTime: number;
  quadrats: Quadrat[];
  warnings: string[];
  createdAt: number;
}

/** 采样记录 */
export interface SampleRecord {
  id: string;
  sectionId: string;
  /** 所属样带方案 id */
  transectId: string;
  /** 样方全局键 transectId:quadratId */
  quadratKey: string;
  quadratId: string;
  zone: ZoneId;
  /** 记录时快照的样方信息（统计不依赖样带是否仍存在） */
  elevation: number;
  areaM2: number;
  alongPos: number;
  crossPos: number;
  sediment: SedimentType;
  date: string;
  /** HH:MM 地方时 */
  time: string;
  species: string;
  /** 个体数 */
  count: number;
  /** 湿重（克） */
  wetWeightG: number;
  observer: string;
  note?: string;
  createdAt: number;
}

/** 潮区统计行 */
export interface ZoneStat {
  zone: ZoneId;
  label: string;
  /** 有采样记录的样方数（去重） */
  quadrats: number;
  /** 采样记录条数 */
  records: number;
  individuals: number;
  wetWeightG: number;
  /** 实际采样总面积（去重样方 × 样方面积） */
  areaM2: number;
  /** 密度 个/平方米 */
  density: number;
  /** 生物量 克/平方米 */
  biomass: number;
}

/** 物种统计行 */
export interface SpeciesStat {
  species: string;
  records: number;
  individuals: number;
  wetWeightG: number;
  density: number;
  biomass: number;
}
