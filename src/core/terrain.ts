/**
 * 地形模块：规则 DEM 网格、三段内置测试岸段的程序化生成、
 * 高程/底质采样、等值线（marching squares）提取与网格导入导出。
 *
 * 坐标约定（与 types.ts 一致）：
 *   x 沿岸线走向，0..length（米）
 *   z 垂直岸线由陆向海，0..width（米）；z=0 为陆侧高岸，z=width 为海侧
 *   高程 h 以平均海平面为 0（米），与潮汐引擎同一基准。
 */
import type { SedimentType, ShoreSection, TerrainGrid } from './types';

/* ---------------- 确定性随机与噪声 ---------------- */

/** 可复现的伪随机数发生器（mulberry32） */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(ix: number, iz: number, seed: number): number {
  let h = (Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

function smoothStep(t: number): number {
  return t * t * (3 - 2 * t);
}

/** 二维值噪声，返回 [0,1] */
export function valueNoise(x: number, z: number, seed = 1): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = smoothStep(x - ix);
  const fz = smoothStep(z - iz);
  const a = hash2(ix, iz, seed);
  const b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed);
  const d = hash2(ix + 1, iz + 1, seed);
  return (
    a * (1 - fx) * (1 - fz) +
    b * fx * (1 - fz) +
    c * (1 - fx) * fz +
    d * fx * fz
  );
}

/** 分形噪声，返回约 [0,1] */
export function fbm(x: number, z: number, seed = 1, octaves = 4): number {
  let amp = 0.5;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * valueNoise(x * freq, z * freq, seed + o * 101);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

/* ---------------- 网格构造与采样 ---------------- */

export interface GridSpec {
  nx: number;
  nz: number;
  length: number;
  width: number;
  heightAt: (x: number, z: number, i: number, j: number) => number;
  sedimentAt: (x: number, z: number, h: number, i: number, j: number) => SedimentType;
}

export function buildGrid(spec: GridSpec): TerrainGrid {
  const { nx, nz, length, width } = spec;
  const dx = length / (nx - 1);
  const dz = width / (nz - 1);
  const heights = new Array<number>(nx * nz);
  const sediment = new Array<SedimentType>(nx * nz);
  for (let j = 0; j < nz; j++) {
    const z = j * dz;
    for (let i = 0; i < nx; i++) {
      const x = i * dx;
      const idx = j * nx + i;
      const h = spec.heightAt(x, z, i, j);
      heights[idx] = h;
      sediment[idx] = spec.sedimentAt(x, z, h, i, j);
    }
  }
  return { nx, nz, length, width, dx, dz, heights, sediment };
}

/** 双线性插值取高程（越界夹紧） */
export function heightAt(grid: TerrainGrid, x: number, z: number): number {
  const cx = Math.min(Math.max(x, 0), grid.length);
  const cz = Math.min(Math.max(z, 0), grid.width);
  const fi = cx / grid.dx;
  const fj = cz / grid.dz;
  const i0 = Math.min(Math.floor(fi), grid.nx - 2);
  const j0 = Math.min(Math.floor(fj), grid.nz - 2);
  const tx = fi - i0;
  const tz = fj - j0;
  const h00 = grid.heights[j0 * grid.nx + i0];
  const h10 = grid.heights[j0 * grid.nx + i0 + 1];
  const h01 = grid.heights[(j0 + 1) * grid.nx + i0];
  const h11 = grid.heights[(j0 + 1) * grid.nx + i0 + 1];
  return (
    h00 * (1 - tx) * (1 - tz) +
    h10 * tx * (1 - tz) +
    h01 * (1 - tx) * tz +
    h11 * tx * tz
  );
}

/** 最近网格节点的底质类型 */
export function sedimentAtNearest(grid: TerrainGrid, x: number, z: number): SedimentType {
  const i = Math.round(Math.min(Math.max(x / grid.dx, 0), grid.nx - 1));
  const j = Math.round(Math.min(Math.max(z / grid.dz, 0), grid.nz - 1));
  return grid.sediment[j * grid.nx + i];
}

/** 沿固定 x 的地形剖面采样（用于样带剖面与交点求解） */
export function profileAlongX(grid: TerrainGrid, x: number, zStep = 1): Array<{ z: number; h: number }> {
  const out: Array<{ z: number; h: number }> = [];
  for (let z = 0; z <= grid.width + 1e-9; z += zStep) {
    out.push({ z, h: heightAt(grid, x, z) });
  }
  return out;
}

/**
 * 在沿样带剖面（z 从陆到海）上求 h(z)=level 的所有交点 z。
 * 粗扫 + 二分。返回按 z 升序的交点。
 */
export function findProfileCrossings(
  grid: TerrainGrid,
  x: number,
  level: number,
  zStep = 0.5,
): number[] {
  const roots: number[] = [];
  let prevZ = 0;
  let prevF = heightAt(grid, x, prevZ) - level;
  for (let z = zStep; z <= grid.width + 1e-9; z += zStep) {
    const f = heightAt(grid, x, z) - level;
    if ((prevF < 0 && f > 0) || (prevF > 0 && f < 0)) {
      let lo = prevZ;
      let hi = z;
      for (let k = 0; k < 40; k++) {
        const mid = (lo + hi) / 2;
        const fm = heightAt(grid, x, mid) - level;
        if ((prevF < 0 && fm > 0) || (prevF > 0 && fm < 0)) hi = mid;
        else lo = mid;
      }
      roots.push((lo + hi) / 2);
    }
    prevZ = z;
    prevF = f;
  }
  return roots;
}

/** 露滩面积估算：统计高程高于 level 的网格节点数 × 节点代表面积 */
export function exposedAreaM2(grid: TerrainGrid, level: number): number {
  let count = 0;
  for (let k = 0; k < grid.heights.length; k++) {
    if (grid.heights[k] > level) count++;
  }
  return count * grid.dx * grid.dz;
}

/** 底质组成统计（节点数占比） */
export function sedimentComposition(grid: TerrainGrid): Record<SedimentType, number> {
  const comp: Record<SedimentType, number> = { mud: 0, sand: 0, gravel: 0, rock: 0 };
  for (const s of grid.sediment) comp[s]++;
  return comp;
}

/* ---------------- 等值线（marching squares） ---------------- */

export interface ContourSegment {
  x1: number;
  z1: number;
  x2: number;
  z2: number;
}

/**
 * 提取 grid 上高程等于 level 的等值线段（米坐标，x 沿岸 / z 向海）。
 * 用于三维水面与地形交线（精确岸线）和平面图标注高/低潮线。
 */
export function contourSegments(grid: TerrainGrid, level: number): ContourSegment[] {
  const { nx, nz, dx, dz, heights } = grid;
  const segs: ContourSegment[] = [];

  const pointOnEdge = (
    i: number,
    j: number,
    edge: number,
    h00: number,
    h10: number,
    h11: number,
    h01: number,
  ): { x: number; z: number } => {
    switch (edge) {
      case 0: {
        // 上边 v0(i,j) -> v1(i+1,j)
        const t = (level - h00) / (h10 - h00);
        return { x: (i + t) * dx, z: j * dz };
      }
      case 1: {
        // 右边 v1(i+1,j) -> v2(i+1,j+1)
        const t = (level - h10) / (h11 - h10);
        return { x: (i + 1) * dx, z: (j + t) * dz };
      }
      case 2: {
        // 下边 v3(i,j+1) -> v2(i+1,j+1)
        const t = (level - h01) / (h11 - h01);
        return { x: (i + t) * dx, z: (j + 1) * dz };
      }
      default: {
        // 左边 v0(i,j) -> v3(i,j+1)
        const t = (level - h00) / (h01 - h00);
        return { x: i * dx, z: (j + t) * dz };
      }
    }
  };

  // 每个 case 要连接的边对（角点序 TL,TR,BR,BL；边序 0上 1右 2下 3左）
  const TABLE: Record<number, Array<[number, number]>> = {
    1: [[0, 3]],
    2: [[0, 1]],
    3: [[1, 3]],
    4: [[1, 2]],
    5: [
      [0, 3],
      [1, 2],
    ],
    6: [[0, 2]],
    7: [[2, 3]],
    8: [[2, 3]],
    9: [[0, 2]],
    10: [
      [0, 1],
      [2, 3],
    ],
    11: [[1, 2]],
    12: [[1, 3]],
    13: [[0, 1]],
    14: [[0, 3]],
  };

  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const h00 = heights[j * nx + i];
      const h10 = heights[j * nx + i + 1];
      const h11 = heights[(j + 1) * nx + i + 1];
      const h01 = heights[(j + 1) * nx + i];
      const caseIdx =
        (h00 > level ? 1 : 0) |
        (h10 > level ? 2 : 0) |
        (h11 > level ? 4 : 0) |
        (h01 > level ? 8 : 0);
      const pairs = TABLE[caseIdx];
      if (!pairs) continue;
      for (const [eA, eB] of pairs) {
        const pA = pointOnEdge(i, j, eA, h00, h10, h11, h01);
        const pB = pointOnEdge(i, j, eB, h00, h10, h11, h01);
        segs.push({ x1: pA.x, z1: pA.z, x2: pB.x, z2: pB.z });
      }
    }
  }
  return segs;
}

/* ---------------- 网格导入 / 导出 ---------------- */

/** 导出网格为 JSON 字符串（可重新导入） */
export function gridToJSON(section: ShoreSection): string {
  return JSON.stringify(
    {
      format: 'intertidal-grid-v1',
      name: section.name,
      nx: section.grid.nx,
      nz: section.grid.nz,
      length: section.grid.length,
      width: section.grid.width,
      heights: section.grid.heights,
      sediment: section.grid.sediment,
    },
    null,
    2,
  );
}

export interface ParsedGrid {
  name?: string;
  grid: TerrainGrid;
}

const SED_ALIASES: Record<string, SedimentType> = {
  mud: 'mud',
  泥: 'mud',
  淤泥: 'mud',
  泥质: 'mud',
  滩涂: 'mud',
  sand: 'sand',
  沙: 'sand',
  砂: 'sand',
  沙质: 'sand',
  细沙: 'sand',
  gravel: 'gravel',
  砾: 'gravel',
  砾石: 'gravel',
  砂砾: 'gravel',
  卵石: 'gravel',
  rock: 'rock',
  岩: 'rock',
  基岩: 'rock',
  礁石: 'rock',
  岩礁: 'rock',
};

export function normalizeSediment(raw: string): SedimentType {
  const key = raw.trim().toLowerCase();
  return SED_ALIASES[key] ?? SED_ALIASES[raw.trim()] ?? 'sand';
}

/**
 * 解析导入文件。支持：
 * 1) 本系统 JSON 网格格式（gridToJSON 产物或同构对象）
 * 2) CSV 长表：表头含 x,z,elevation,sediment（列名兼容中文），
 *    每行一个网格节点；系统按唯一坐标推断 nx/nz 与间距。
 */
export function parseGridFile(fileName: string, text: string): ParsedGrid {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.json') || text.trimStart().startsWith('{')) {
    const obj = JSON.parse(text) as {
      name?: string;
      nx?: number;
      nz?: number;
      length?: number;
      width?: number;
      dx?: number;
      dz?: number;
      heights?: number[];
      sediment?: string[];
    };
    if (!Array.isArray(obj.heights) || !Array.isArray(obj.sediment)) {
      throw new Error('JSON 缺少 heights / sediment 数组');
    }
    const nx = obj.nx ?? Math.round(Math.sqrt(obj.heights.length));
    const nz = obj.nz ?? Math.ceil(obj.heights.length / nx);
    if (obj.heights.length !== nx * nz || obj.sediment.length !== nx * nz) {
      throw new Error(`网格尺寸与数组长度不符：需要 ${nx * nz} 个节点`);
    }
    const dx = obj.dx ?? obj.length !== undefined ? obj.length! / (nx - 1) : 5;
    const dz = obj.dz ?? obj.width !== undefined ? obj.width! / (nz - 1) : 5;
    const length = obj.length ?? dx * (nx - 1);
    const width = obj.width ?? dz * (nz - 1);
    return {
      name: obj.name,
      grid: {
        nx,
        nz,
        length,
        width,
        dx,
        dz,
        heights: obj.heights.map(Number),
        sediment: obj.sediment.map((s) => normalizeSediment(String(s))),
      },
    };
  }

  // CSV 长表
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 4) throw new Error('CSV 数据行太少（至少需要表头 + 若干节点）');
  const splitLine = (line: string): string[] => {
    // 支持逗号 / 制表符 / 分号分隔
    const sep = line.includes('\t') ? '\t' : line.includes(';') ? ';' : ',';
    return line.split(sep).map((c) => c.trim().replace(/^"|"$/g, ''));
  };
  const header = splitLine(lines[0]).map((h) => h.toLowerCase());
  const findCol = (...names: string[]): number => {
    for (const n of names) {
      const idx = header.findIndex((h) => h === n || h.includes(n));
      if (idx >= 0) return idx;
    }
    return -1;
  };
  const ix = findCol('x', '横坐标', '沿岸');
  const iz = findCol('z', 'y', '纵坐标', '垂直', '向海');
  const ih = findCol('elevation', 'elev', 'h', '高程', '标高');
  const is_ = findCol('sediment', '底质', '沉积物', '类型');
  if (ix < 0 || iz < 0 || ih < 0 || is_ < 0) {
    throw new Error('CSV 表头需包含 x,z,elevation,sediment 四列（或中文：横坐标/纵坐标/高程/底质）');
  }
  const rows: Array<{ x: number; z: number; h: number; s: SedimentType }> = [];
  for (let r = 1; r < lines.length; r++) {
    const c = splitLine(lines[r]);
    if (c.length <= Math.max(ix, iz, ih, is_)) continue;
    const x = parseFloat(c[ix]);
    const z = parseFloat(c[iz]);
    const h = parseFloat(c[ih]);
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(h)) continue;
    rows.push({ x, z, h, s: normalizeSediment(c[is_]) });
  }
  if (rows.length < 4) throw new Error('CSV 中没有解析到有效节点');
  const xs = Array.from(new Set(rows.map((r) => r.x))).sort((a, b) => a - b);
  const zs = Array.from(new Set(rows.map((r) => r.z))).sort((a, b) => a - b);
  if (xs.length < 2 || zs.length < 2) throw new Error('CSV 需要至少 2 个不同的 x 与 z 坐标');
  const dx = xs[1] - xs[0];
  const dz = zs[1] - zs[0];
  const nx = xs.length;
  const nz = zs.length;
  const xIndex = new Map(xs.map((v, i) => [v, i]));
  const zIndex = new Map(zs.map((v, i) => [v, i]));
  const heights = new Array<number>(nx * nz).fill(0);
  const sediment = new Array<SedimentType>(nx * nz).fill('sand');
  for (const r of rows) {
    const i = xIndex.get(r.x)!;
    const j = zIndex.get(r.z)!;
    heights[j * nx + i] = r.h;
    sediment[j * nx + i] = r.s;
  }
  return {
    grid: { nx, nz, length: xs[nx - 1] - xs[0], width: zs[nz - 1] - zs[0], dx, dz, heights, sediment },
  };
}

/** CSV 导入模板内容 */
export function csvTemplate(): string {
  return [
    'x_m,z_m,elevation_m,sediment',
    '0,0,3.20,gravel',
    '5,0,3.18,gravel',
    '0,5,2.95,sand',
    '5,5,2.90,sand',
    '10,5,2.82,sand',
    '0,10,2.60,sand',
    '5,10,2.55,mud',
    '10,10,2.48,mud',
    '...（每行一个网格节点，x 沿岸、z 由陆向海，高程以平均海平面为 0）',
  ].join('\n');
}

/** 底质展示元数据 */
export const SEDIMENT_META: Record<SedimentType, { label: string; color: string; dot: string }> = {
  mud: { label: '淤泥', color: '#7a6a55', dot: '#8a765c' },
  sand: { label: '沙质', color: '#d9c28a', dot: '#e0c98f' },
  gravel: { label: '砂砾', color: '#9c9484', dot: '#a89f8c' },
  rock: { label: '基岩', color: '#6f7680', dot: '#7d8590' },
};

/** 潮区展示元数据 */
export const ZONE_META: Record<string, { label: string; color: string }> = {
  high: { label: '高潮区', color: '#e8833a' },
  mid: { label: '中潮区', color: '#2f9e6e' },
  low: { label: '低潮区', color: '#2f7fd1' },
};
