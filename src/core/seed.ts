/**
 * 内置测试数据：三段人工构造的岸段（含高程网格、底质、调和常数），
 * 并基于同一套布设/潮汐逻辑生成默认样带与演示采样记录。
 * 首次启动时由 repository 写入 IndexedDB。
 */
import { buildGrid, fbm, mulberry32 } from './terrain';
import { makeStation, dayTideSummary, parseDateStr, fmtHM } from './tide';
import { buildTransect } from './transect';
import { SPECIES_CATALOG, OBSERVERS, speciesInfo } from './species';
import type {
  SampleRecord,
  SedimentType,
  ShoreSection,
  TransectLayout,
  ZoneId,
} from './types';

export const SEED_VERSION = 'seed-v1.0';

/** 控制点（z 米 → 高程 米）分段平滑插值 */
function keyframe(z: number, pts: Array<[number, number]>): number {
  if (z <= pts[0][0]) return pts[0][1];
  for (let k = 1; k < pts.length; k++) {
    if (z <= pts[k][0]) {
      const [z0, h0] = pts[k - 1];
      const [z1, h1] = pts[k];
      const t = (z - z0) / (z1 - z0);
      const s = t * t * (3 - 2 * t);
      return h0 + (h1 - h0) * s;
    }
  }
  return pts[pts.length - 1][1];
}

/**
 * 在调查季内为潮汐站挑选一个“当日最低潮落在上午 08:30–11:30”的日期，
 * 使两小时作业窗口落在白天。确定性扫描，不依赖随机。
 */
export function chooseRecommendedDate(station: ShoreSection['station']): string {
  let best: { date: string; score: number } | null = null;
  const start = new Date(2026, 5, 1).getTime(); // 2026-06-01
  const end = new Date(2026, 9, 31).getTime(); // 2026-10-31
  for (let t = start; t <= end; t += 86_400_000) {
    const d = new Date(t);
    const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate(),
    ).padStart(2, '0')}`;
    const sum = dayTideSummary(station, dateStr);
    const lowDate = new Date(sum.lowTideTime);
    const lowHour = lowDate.getHours() + lowDate.getMinutes() / 60;
    // 窗口必须完整落在 06:30–18:30 的白昼区间
    if (sum.windowStart < parseDateStr(dateStr) + 6.5 * 3600_000) continue;
    if (sum.windowEnd > parseDateStr(dateStr) + 18.5 * 3600_000) continue;
    if (lowHour < 8 || lowHour > 12) continue;
    // 硬条件满足后：潮差优先（大潮日露滩范围大、调查价值高），上午时刻接近 10:30 作微调
    const score = sum.range * 2 - Math.abs(lowHour - 10.5) * 0.15;
    if (!best || score > best.score) best = { date: dateStr, score };
  }
  return best?.date ?? '2026-07-15';
}

/* ---------------- 岸段一：青港湾 · 沙砾质岸 ---------------- */

function buildQinggang(): ShoreSection {
  const length = 600;
  const width = 240;
  const nx = 121;
  const nz = 49;
  const station = makeStation(
    'st-qinggang',
    '青港湾潮位站',
    '东海 · 青港湾口北侧',
    '正规半日潮，平均潮差约 3.8 m',
    [
      ['M2', '主太阴半日分潮', 28.9841, 1.32, 118],
      ['S2', '太阳半日分潮', 30.0, 0.46, 168],
      ['N2', '太阴半日分潮', 28.4397, 0.26, 58],
      ['K1', '太阴太阳全日分潮', 15.0411, 0.2, 205],
      ['O1', '太阴全日分潮', 13.943, 0.13, 142],
      ['M4', '浅海四分潮', 57.9682, 0.07, 302],
    ],
  );
  const outcrops = [
    { x: 120, z: 192, r: 16, a: 0.95 },
    { x: 468, z: 178, r: 13, a: 0.75 },
    { x: 332, z: 216, r: 10, a: 0.5 },
  ];
  const grid = buildGrid({
    nx,
    nz,
    length,
    width,
    heightAt: (x, z) => {
      let h = keyframe(z, [
        [0, 3.75],
        [14, 3.62],
        [28, 3.15],
        [44, 2.55],
        [90, 1.25],
        [135, -0.15],
        [180, -1.65],
        [212, -2.55],
        [240, -3.45],
      ]);
      h += 0.22 * Math.sin(x / 47 + 1.3) * Math.min(1, z / 50);
      h += (fbm(x / 38, z / 38, 11, 4) - 0.5) * 0.55;
      // 滩面冲沟（runnel）
      h -= 0.32 * Math.exp(-(((z - 150) / 9) ** 2)) * (0.55 + 0.45 * Math.sin(x / 29 + 0.7));
      for (const o of outcrops) {
        h += o.a * Math.exp(-((x - o.x) ** 2 + (z - o.z) ** 2) / (2 * o.r * o.r));
      }
      return h;
    },
    sedimentAt: (x, z) => {
      for (const o of outcrops) {
        if (Math.hypot(x - o.x, z - o.z) < o.r * 0.95) return 'rock';
      }
      const n = fbm(x / 26, z / 26, 21, 3);
      if (z < 28) return 'gravel'; // 高潮滩肩：砾石堤
      if (z < 118) return n > 0.66 ? 'gravel' : 'sand'; // 中潮沙滩夹砾石斑
      if (z < 178) return n > 0.42 ? 'gravel' : 'sand'; // 中低潮过渡
      return n > 0.62 ? 'rock' : 'gravel'; // 低潮砾石滩与岩礁
    },
  });
  const section: ShoreSection = {
    id: 'sec-qinggang',
    name: '青港湾沙砾岸段',
    region: '东海 · 青港湾',
    summary:
      '典型沙砾质潮间带：陆侧为砾石滩肩，中部为开阔沙滩，低潮带发育砾石滩与零星基岩出露。坡度中等，样带代表性好，适合蛤仔、文蛤调查。',
    grid,
    station,
    recommendedDate: '2026-07-15',
    defaultPlan: { alongPos: 300, quadratCount: 9, areaM2: 1, placement: 'distance' },
    createdAt: 0,
    builtin: true,
  };
  section.recommendedDate = chooseRecommendedDate(station);
  return section;
}

/* ---------------- 岸段二：西滩 · 淤泥质潮滩 ---------------- */

function buildXitan(): ShoreSection {
  const length = 800;
  const width = 320;
  const nx = 161;
  const nz = 65;
  const station = makeStation(
    'st-xitan',
    '西滩潮位站',
    '杭州湾 · 西滩',
    '正规半日潮，浅水分潮强，潮差约 3.4 m',
    [
      ['M2', '主太阴半日分潮', 28.9841, 1.12, 82],
      ['S2', '太阳半日分潮', 30.0, 0.52, 142],
      ['N2', '太阴半日分潮', 28.4397, 0.2, 32],
      ['K1', '太阴太阳全日分潮', 15.0411, 0.2, 262],
      ['O1', '太阴全日分潮', 13.943, 0.12, 212],
      ['M4', '浅海四分潮', 57.9682, 0.21, 98],
      ['MS4', '浅海混合分潮', 58.9841, 0.09, 220],
    ],
  );
  const creekX1 = (z: number) => 185 + 34 * Math.sin(z / 42);
  const creekX2 = (z: number) => 560 + 46 * Math.sin(z / 55 + 2.1);
  const grid = buildGrid({
    nx,
    nz,
    length,
    width,
    heightAt: (x, z) => {
      let h = keyframe(z, [
        [0, 3.35],
        [40, 2.95],
        [80, 2.25],
        [140, 1.25],
        [200, 0.15],
        [260, -1.15],
        [320, -2.55],
      ]);
      h += (fbm(x / 60, z / 60, 51, 3) - 0.5) * 0.22;
      // 两条蜿蜒潮沟（沿 z 向海延伸）
      if (z > 45) {
        const mask = 0.55 + 0.45 * (z / width);
        const d1 = x - creekX1(z);
        const d2 = x - creekX2(z);
        h -= 1.15 * mask * Math.exp(-(d1 * d1) / (2 * 7.5 * 7.5));
        h -= 1.0 * mask * Math.exp(-(d2 * d2) / (2 * 8.5 * 8.5));
      }
      return h;
    },
    sedimentAt: (x, z) => {
      const n = fbm(x / 30, z / 30, 61, 3);
      if (z < 42) return n > 0.5 ? 'sand' : 'mud'; // 高潮带粉砂质
      if (n > 0.78 && z > 90 && z < 235) return 'gravel'; // 贝壳屑富集斑块
      return 'mud'; // 大面积淤泥滩
    },
  });
  const section: ShoreSection = {
    id: 'sec-xitan',
    name: '西滩淤泥潮滩',
    region: '杭州湾 · 西滩',
    summary:
      '宽广平缓的淤泥质潮滩，坡降约 1/1800，发育两条蜿蜒潮沟。退潮后露滩宽度大、下脚易陷，调查需沿固定样带与潮沟绕行。缢蛏、泥蚶、绿螂资源丰富。',
    grid,
    station,
    recommendedDate: '2026-07-20',
    defaultPlan: { alongPos: 400, quadratCount: 11, areaM2: 1, placement: 'distance' },
    createdAt: 0,
    builtin: true,
  };
  section.recommendedDate = chooseRecommendedDate(station);
  return section;
}

/* ---------------- 岸段三：东礁 · 基岩海岸 ---------------- */

function buildDongjiao(): ShoreSection {
  const length = 480;
  const width = 200;
  const nx = 97;
  const nz = 41;
  const station = makeStation(
    'st-dongjiao',
    '东礁潮位站',
    '舟山群岛 · 东礁',
    '不正规半日混合潮，日潮不等显著，潮差约 2.2 m',
    [
      ['M2', '主太阴半日分潮', 28.9841, 0.72, 302],
      ['S2', '太阳半日分潮', 30.0, 0.2, 42],
      ['N2', '太阴半日分潮', 28.4397, 0.14, 192],
      ['K1', '太阴太阳全日分潮', 15.0411, 0.52, 92],
      ['O1', '太阴全日分潮', 13.943, 0.4, 162],
      ['M4', '浅海四分潮', 57.9682, 0.05, 250],
    ],
  );
  const pools = [
    { x: 205, z: 86, r: 12, d: 0.55 },
    { x: 330, z: 150, r: 15, d: 0.5 },
    { x: 60, z: 140, r: 10, d: 0.45 },
  ];
  const grid = buildGrid({
    nx,
    nz,
    length,
    width,
    heightAt: (x, z) => {
      let h = keyframe(z, [
        [0, 3.95],
        [20, 3.45],
        [45, 2.85],
        [70, 2.05],
        [100, 1.05],
        [130, -0.15],
        [160, -1.35],
        [200, -2.75],
      ]);
      // 两条沿岸岩脊
      h += 0.85 * Math.exp(-(((z - (62 + 6 * Math.sin(x / 30))) / 7) ** 2));
      h += 0.6 * Math.exp(-(((z - (126 + 8 * Math.sin(x / 25 + 1))) / 9) ** 2));
      h += (fbm(x / 16, z / 16, 71, 4) - 0.5) * 0.85;
      for (const p of pools) {
        h -= p.d * Math.exp(-((x - p.x) ** 2 + (z - p.z) ** 2) / (2 * p.r * p.r));
      }
      return h;
    },
    sedimentAt: (x, z) => {
      // 砂质湾与砾石洼子
      if (Math.hypot(x - 95, z - 95) < 24) return 'sand';
      if (Math.hypot(x - 385, z - 112) < 20) return 'gravel';
      const n = fbm(x / 20, z / 20, 81, 3);
      if (z > 110 && n > 0.52) return 'gravel';
      return 'rock';
    },
  });
  const section: ShoreSection = {
    id: 'sec-dongjiao',
    name: '东礁基岩岸段',
    region: '舟山群岛 · 东礁',
    summary:
      '基岩岬角与岩礁平台海岸，地形起伏大、岩脊与潮池发育，间有小型砂湾和砾石洼。下脚需穿防滑鞋、注意苔滑，岩面附着牡蛎与贻贝。',
    grid,
    station,
    recommendedDate: '2026-08-05',
    defaultPlan: { alongPos: 250, quadratCount: 9, areaM2: 0.25, placement: 'distance' },
    createdAt: 0,
    builtin: true,
  };
  section.recommendedDate = chooseRecommendedDate(station);
  return section;
}

export function createSeedSections(): ShoreSection[] {
  return [buildQinggang(), buildXitan(), buildDongjiao()];
}

/* ---------------- 演示采样记录 ---------------- */

const NOTES = [
  '样方内集中分布',
  '壳质新鲜、活力好',
  '以当年生小个体为主',
  '附近有淡水径流',
  '底质扰动较明显',
  '已随机测量 30 枚壳长',
  '',
  '',
];

function speciesPoolFor(sediment: SedimentType, zone: ZoneId): string[] {
  const byHabitat = SPECIES_CATALOG.filter((s) => s.habitats.includes(sediment)).map((s) => s.name);
  if (sediment === 'rock') return ['长牡蛎', '紫贻贝', '栉孔扇贝'];
  if (sediment === 'mud') return ['缢蛏', '泥蚶', '菲律宾蛤仔', '中国绿螂', '四角蛤蜊', '托氏昌螺'];
  if (sediment === 'gravel') return ['菲律宾蛤仔', '文蛤', '泥蚶', '长牡蛎'];
  // sand
  return ['文蛤', '菲律宾蛤仔', '四角蛤蜊', '泥蚶', '托氏昌螺'];
}

export interface SeedData {
  sections: ShoreSection[];
  transects: TransectLayout[];
  records: SampleRecord[];
}

/** 生成完整种子数据（岸段 + 默认样带 + 演示记录） */
export function buildSeedData(): SeedData {
  const sections = createSeedSections();
  const transects = sections.map((s) => buildTransect(s, s.recommendedDate));
  const records: SampleRecord[] = [];

  sections.forEach((sec, si) => {
    const tl = transects[si];
    const rng = mulberry32(0x51a7 + si * 9973);
    tl.quadrats.forEach((q) => {
      const pool = [...new Set(speciesPoolFor(q.sediment, q.zone))];
      // 中潮区生物多样，常记录 2–3 个物种；其余样方 1–2 种
      const speciesCount =
        q.zone === 'mid' ? (rng() < 0.45 ? 3 : 2) : rng() < 0.6 ? 2 : 1;
      const chosen: string[] = [];
      const poolCopy = [...pool];
      for (let k = 0; k < speciesCount && poolCopy.length; k++) {
        chosen.push(poolCopy.splice(Math.floor(rng() * poolCopy.length), 1)[0]);
      }
      chosen.forEach((sp, spi) => {
        const info = speciesInfo(sp);
        if (!info) return;
        const zoneFactor = q.zone === 'mid' ? 1.15 : q.zone === 'high' ? 0.55 : 0.8;
        const dens = info.densityRange[0] + rng() * (info.densityRange[1] - info.densityRange[0]);
        const count = Math.max(1, Math.round(dens * zoneFactor * tl.quadratAreaM2 * (0.7 + rng() * 0.6)));
        const wPer = info.weightRange[0] + rng() * (info.weightRange[1] - info.weightRange[0]);
        const wetWeightG = Math.round(count * wPer * (0.85 + rng() * 0.3) * 10) / 10;
        // 采样时刻取该样方窗口内最大露滩区间中的随机点 —— 与露滩计算一致
        const iv =
          q.windowIntervals.slice().sort((a, b) => b.end - b.start - (a.end - a.start))[0] ??
          { start: tl.windowStart, end: tl.windowEnd };
        const t = iv.start + rng() * Math.max(1, iv.end - iv.start);
        records.push({
          id: `REC-${sec.id}-${q.id}-${spi + 1}`,
          sectionId: sec.id,
          transectId: tl.id,
          quadratKey: `${tl.id}:${q.id}`,
          quadratId: q.id,
          zone: q.zone,
          elevation: q.elevation,
          areaM2: tl.quadratAreaM2,
          alongPos: q.alongPos,
          crossPos: q.crossPos,
          sediment: q.sediment,
          date: tl.dateStr,
          time: fmtHM(t),
          species: sp,
          count,
          wetWeightG,
          observer: OBSERVERS[Math.floor(rng() * OBSERVERS.length)],
          note: NOTES[Math.floor(rng() * NOTES.length)] || undefined,
          createdAt: t,
        });
      });
    });
  });

  return { sections, transects, records };
}
