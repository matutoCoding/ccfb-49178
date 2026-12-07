/** 统计计算：按潮区统计密度/生物量，按物种汇总。全部基于采样记录快照。 */
import type { SampleRecord, SpeciesStat, ZoneId, ZoneStat } from './types';
import { ZONE_META } from './terrain';

export interface RecordFilter {
  sectionId?: string;
  dateFrom?: string;
  dateTo?: string;
  zone?: ZoneId | '';
  species?: string;
  keyword?: string;
}

export function filterRecords(records: SampleRecord[], f: RecordFilter = {}): SampleRecord[] {
  const kw = f.keyword?.trim().toLowerCase();
  return records.filter((r) => {
    if (f.sectionId && f.sectionId !== 'all' && r.sectionId !== f.sectionId) return false;
    if (f.dateFrom && r.date < f.dateFrom) return false;
    if (f.dateTo && r.date > f.dateTo) return false;
    if (f.zone && r.zone !== f.zone) return false;
    if (f.species && r.species !== f.species) return false;
    if (kw) {
      const hay = `${r.species}${r.observer}${r.note ?? ''}${r.quadratId}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });
}

const ZONE_ORDER: ZoneId[] = ['high', 'mid', 'low'];

/**
 * 按潮区统计。密度 = 总个体数 / 实际采样总面积；
 * 生物量 = 总湿重 / 实际采样总面积。同一多方物种记录的样方面积只计一次。
 */
export function computeZoneStats(records: SampleRecord[]): ZoneStat[] {
  const map = new Map<ZoneId, ZoneStat>();
  const quadratArea = new Map<string, { zone: ZoneId; area: number }>();
  for (const z of ZONE_ORDER) {
    map.set(z, {
      zone: z,
      label: ZONE_META[z].label,
      quadrats: 0,
      records: 0,
      individuals: 0,
      wetWeightG: 0,
      areaM2: 0,
      density: 0,
      biomass: 0,
    });
  }
  for (const r of records) {
    const stat = map.get(r.zone);
    if (!stat) continue;
    stat.records += 1;
    stat.individuals += r.count;
    stat.wetWeightG += r.wetWeightG;
    if (!quadratArea.has(r.quadratKey)) {
      quadratArea.set(r.quadratKey, { zone: r.zone, area: r.areaM2 });
      stat.quadrats += 1;
      stat.areaM2 += r.areaM2;
    }
  }
  for (const stat of map.values()) {
    stat.density = stat.areaM2 > 0 ? stat.individuals / stat.areaM2 : 0;
    stat.biomass = stat.areaM2 > 0 ? stat.wetWeightG / stat.areaM2 : 0;
  }
  return ZONE_ORDER.map((z) => map.get(z)!);
}

/** 按物种统计；密度/生物量分母为全部记录涉及的去重样方总面积 */
export function computeSpeciesStats(records: SampleRecord[]): SpeciesStat[] {
  const areaByQuadrat = new Map<string, number>();
  const map = new Map<string, SpeciesStat>();
  for (const r of records) {
    if (!areaByQuadrat.has(r.quadratKey)) areaByQuadrat.set(r.quadratKey, r.areaM2);
    let s = map.get(r.species);
    if (!s) {
      s = { species: r.species, records: 0, individuals: 0, wetWeightG: 0, density: 0, biomass: 0 };
      map.set(r.species, s);
    }
    s.records += 1;
    s.individuals += r.count;
    s.wetWeightG += r.wetWeightG;
  }
  const totalArea = Array.from(areaByQuadrat.values()).reduce((a, b) => a + b, 0);
  for (const s of map.values()) {
    s.density = totalArea > 0 ? s.individuals / totalArea : 0;
    s.biomass = totalArea > 0 ? s.wetWeightG / totalArea : 0;
  }
  return Array.from(map.values()).sort((a, b) => b.individuals - a.individuals);
}

export interface Totals {
  records: number;
  individuals: number;
  wetWeightG: number;
  quadrats: number;
  areaM2: number;
  speciesCount: number;
}

export function computeTotals(records: SampleRecord[]): Totals {
  const quadrats = new Set<string>();
  const species = new Set<string>();
  let individuals = 0;
  let wetWeightG = 0;
  let areaM2 = 0;
  const areaSeen = new Set<string>();
  for (const r of records) {
    individuals += r.count;
    wetWeightG += r.wetWeightG;
    quadrats.add(r.quadratKey);
    species.add(r.species);
    if (!areaSeen.has(r.quadratKey)) {
      areaSeen.add(r.quadratKey);
      areaM2 += r.areaM2;
    }
  }
  return { records: records.length, individuals, wetWeightG, quadrats: quadrats.size, areaM2, speciesCount: species.size };
}

/** 导出 CSV（采样记录） */
export function recordsToCSV(records: SampleRecord[], sectionName: (id: string) => string): string {
  const header = [
    '记录ID', '岸段', '日期', '时间', '样带', '样方', '潮区', '底质',
    '高程(m)', '样方面积(m2)', '物种', '个数(ind)', '湿重(g)', '调查员', '备注',
  ];
  const rows = records.map((r) => [
    r.id,
    sectionName(r.sectionId),
    r.date,
    r.time,
    r.transectId,
    r.quadratId,
    ZONE_META[r.zone]?.label ?? r.zone,
    r.sediment,
    r.elevation.toFixed(2),
    String(r.areaM2),
    r.species,
    String(r.count),
    r.wetWeightG.toFixed(1),
    r.observer,
    r.note ?? '',
  ]);
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [header, ...rows].map((row) => row.map(esc).join(',')).join('\r\n');
}
