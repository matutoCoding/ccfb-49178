/** 常见潮间带贝类物种目录（采样录入的 datalist 与演示数据共用） */
import type { SedimentType } from './types';

export interface SpeciesInfo {
  name: string;
  latin: string;
  /** 适生底质 */
  habitats: SedimentType[];
  /** 单只湿重范围（克） */
  weightRange: [number, number];
  /** 典型密度范围（个/平方米，中潮区） */
  densityRange: [number, number];
}

export const SPECIES_CATALOG: SpeciesInfo[] = [
  { name: '菲律宾蛤仔', latin: 'Ruditapes philippinarum', habitats: ['mud', 'sand', 'gravel'], weightRange: [4, 13], densityRange: [25, 150] },
  { name: '缢蛏', latin: 'Sinonovacula constricta', habitats: ['mud', 'sand'], weightRange: [6, 20], densityRange: [15, 90] },
  { name: '泥蚶', latin: 'Tegillarca granosa', habitats: ['mud', 'sand'], weightRange: [8, 26], densityRange: [10, 70] },
  { name: '文蛤', latin: 'Meretrix meretrix', habitats: ['sand', 'gravel'], weightRange: [18, 60], densityRange: [6, 40] },
  { name: '四角蛤蜊', latin: 'Mactra veneriformis', habitats: ['mud', 'sand'], weightRange: [3, 9], densityRange: [30, 160] },
  { name: '中国绿螂', latin: 'Glauconome chinensis', habitats: ['mud'], weightRange: [2, 7], densityRange: [20, 120] },
  { name: '长牡蛎', latin: 'Crassostrea gigas', habitats: ['rock', 'gravel'], weightRange: [35, 130], densityRange: [8, 60] },
  { name: '紫贻贝', latin: 'Mytilus edulis', habitats: ['rock', 'gravel'], weightRange: [6, 22], densityRange: [20, 120] },
  { name: '栉孔扇贝', latin: 'Chlamys farreri', habitats: ['rock', 'gravel'], weightRange: [25, 70], densityRange: [2, 15] },
  { name: '托氏昌螺', latin: 'Umbonium thomasi', habitats: ['sand', 'mud'], weightRange: [0.8, 2.5], densityRange: [40, 220] },
];

export const SPECIES_NAMES = SPECIES_CATALOG.map((s) => s.name);

export function speciesInfo(name: string): SpeciesInfo | undefined {
  return SPECIES_CATALOG.find((s) => s.name === name);
}

export const OBSERVERS = ['马晓潮', '林晚晴', '陈岸', '赵海生'];
