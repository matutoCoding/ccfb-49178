/**
 * 核心逻辑校验脚本：
 *  1. 三段测试岸段的潮汐特征（高/低潮时刻、潮差、推荐两小时窗口）
 *  2. 样带布设：高/低潮线交点存在、样方高程落在潮位范围内
 *  3. 【重点】露滩时间三种算法一致性：
 *     - 区间求交 + 穿越点二分（系统实际使用）
 *     - 10 秒步长数值积分
 *     - 1 秒步长数值积分
 *  4. 穿越点处潮位与高程误差
 *  5. 等值线提取与统计汇总 sanity check
 * 运行：npm run verify
 */
import { buildSeedData } from '../src/core/seed';
import {
  dayTideSummary,
  tideLevelAt,
  integrateExposureMs,
  findCrossings,
  fmtHM,
  fmtDuration,
} from '../src/core/tide';
import { contourSegments, exposedAreaM2 } from '../src/core/terrain';
import { computeZoneStats, computeSpeciesStats, computeTotals } from '../src/core/stats';

let failures = 0;
let checks = 0;
function check(cond: boolean, msg: string): void {
  checks++;
  if (!cond) {
    failures++;
    console.error(`  ✗ FAIL: ${msg}`);
  }
}

const data = buildSeedData();
console.log('═'.repeat(78));
console.log('潮间带调查系统 · 核心一致性校验');
console.log('═'.repeat(78));

for (const sec of data.sections) {
  const tl = data.transects.find((t) => t.sectionId === sec.id)!;
  const sum = dayTideSummary(sec.station, sec.recommendedDate);
  console.log(`\n■ ${sec.name} [${sec.id}]  调查日 ${sec.recommendedDate}`);
  console.log(
    `  潮汐类型: ${sec.station.regime}\n` +
      `  当日最高潮 ${fmtHM(sum.highest.t)}  ${sum.highest.level.toFixed(2)} m | ` +
      `最低潮 ${fmtHM(sum.lowest.t)}  ${sum.lowest.level.toFixed(2)} m | 潮差 ${sum.range.toFixed(2)} m`,
  );
  console.log(
    `  推荐作业窗口 ${fmtHM(sum.windowStart)}–${fmtHM(sum.windowEnd)}（低潮 ${fmtHM(sum.lowTideTime)} ±1h）`,
  );
  console.log(
    `  样带 x=${tl.alongPos}m: 高潮线 z=${tl.highCross.toFixed(1)}m (${tl.highLevel.toFixed(2)}m) → ` +
      `低潮线 z=${tl.lowCross.toFixed(1)}m (${tl.lowLevel.toFixed(2)}m)，${tl.quadrats.length} 个样方`,
  );
  for (const w of tl.warnings) console.log(`  ⚠ ${w}`);

  // 地形覆盖检查
  const maxH = Math.max(...sec.grid.heights);
  const minH = Math.min(...sec.grid.heights);
  check(maxH > tl.highLevel, `${sec.id} 地形最高点 ${maxH.toFixed(2)} 应高于高潮位 ${tl.highLevel.toFixed(2)}`);
  check(minH < tl.lowLevel, `${sec.id} 地形最低点 ${minH.toFixed(2)} 应低于低潮位 ${tl.lowLevel.toFixed(2)}`);
  check(tl.highCross < tl.lowCross, `${sec.id} 高/低潮线顺序正确`);

  // 等值线
  const cHigh = contourSegments(sec.grid, tl.highLevel);
  const cLow = contourSegments(sec.grid, tl.lowLevel);
  console.log(`  等值线线段数: 高潮线 ${cHigh.length} 段 / 低潮线 ${cLow.length} 段`);
  check(cHigh.length > 0, `${sec.id} 高潮位等值线应能提取`);
  check(cLow.length > 0, `${sec.id} 低潮位等值线应能提取`);
  console.log(
    `  低潮时刻露滩面积估算: ${(exposedAreaM2(sec.grid, sum.lowest.level) / 10000).toFixed(2)} ha`,
  );

  let maxErr1s = 0;
  let maxRootErr = 0;
  for (const q of tl.quadrats) {
    // 穿越点精度
    const roots = findCrossings(sec.station, q.elevation, sum.dayStart, sum.dayEnd);
    for (const r of roots) {
      maxRootErr = Math.max(maxRootErr, Math.abs(tideLevelAt(sec.station, r) - q.elevation));
    }
    // 三种算法对比
    const integ10 = integrateExposureMs(sec.station, q.elevation, sum.dayStart, sum.dayEnd, 10);
    const integ1 = integrateExposureMs(sec.station, q.elevation, sum.dayStart, sum.dayEnd, 1);
    const intervalMs = q.exposureTotalMs;
    const errVs1s = Math.abs(intervalMs - integ1) / 1000; // 秒
    const errVs10s = Math.abs(intervalMs - integ10) / 1000;
    maxErr1s = Math.max(maxErr1s, errVs1s);
    check(errVs1s < 8, `${sec.id} ${q.id} 露滩时长 区间法=${fmtDuration(intervalMs)} 与1s积分偏差 ${errVs1s.toFixed(1)}s`);
    check(errVs10s < 60, `${sec.id} ${q.id} 与10s积分偏差 ${errVs10s.toFixed(1)}s`);
    // 窗口露滩不超过窗口长度
    check(q.exposureWindowMs <= tl.windowEnd - tl.windowStart + 1, `${sec.id} ${q.id} 窗口露滩时长不越界`);
    // 区间内状态自检：取区间中点，必须确实 h > eta
    for (const iv of q.exposureIntervals) {
      const mid = (iv.start + iv.end) / 2;
      check(q.elevation > tideLevelAt(sec.station, mid) + 1e-9, `${sec.id} ${q.id} 露滩区间中点状态正确`);
    }
    console.log(
      `    ${q.id} z=${q.crossPos.toFixed(6).padStart(6)} h=${q.elevation.toFixed(2)}m ${q.zoneLabel} ` +
        `${q.sediment.padEnd(7)} 全天露滩 ${fmtDuration(q.exposureTotalMs).padStart(8)} ` +
        `窗口内 ${fmtDuration(q.exposureWindowMs).padStart(8)} ` +
        `${q.accessibleWholeWindow ? '全程可作业' : '需择时'}`,
    );
  }
  console.log(`  → 穿越点最大高程误差 ${maxRootErr.toExponential(2)} m；区间法 vs 1s积分最大偏差 ${maxErr1s.toFixed(2)} s`);
  check(maxRootErr < 1e-4, `${sec.id} 穿越点二分精度 < 0.1mm`);
}

/* 统计 sanity */
console.log('\n' + '═'.repeat(78));
console.log('统计汇总（演示记录）');
console.log('═'.repeat(78));
const totals = computeTotals(data.records);
console.log(
  `记录 ${totals.records} 条 | 样方 ${totals.quadrats} 个 | 总面积 ${totals.areaM2.toFixed(2)} m² | ` +
    `总个体 ${totals.individuals} | 总湿重 ${(totals.wetWeightG / 1000).toFixed(2)} kg | 物种 ${totals.speciesCount} 种`,
);
const zs = computeZoneStats(data.records);
for (const z of zs) {
  console.log(
    `  ${z.label}: 样方${z.quadrats} 记录${z.records} 个体${z.individuals} 湿重${z.wetWeightG.toFixed(0)}g ` +
      `密度 ${z.density.toFixed(1)} ind/m² 生物量 ${z.biomass.toFixed(0)} g/m²`,
  );
  check(z.areaM2 > 0, `${z.label} 统计面积应为正`);
  check(z.density >= 0 && z.biomass >= 0, `${z.label} 密度/生物量非负`);
}
const ss = computeSpeciesStats(data.records);
console.log('  物种 Top5:');
for (const s of ss.slice(0, 5)) {
  console.log(`    ${s.species.padEnd(6)} 个体 ${String(s.individuals).padStart(5)} 湿重 ${s.wetWeightG.toFixed(0).padStart(7)} g`);
}
check(data.records.length > 50, '演示记录数量充足（>50 条）');
check(data.sections.length === 3, '三段测试岸段');

/* 演示记录时刻 ↔ 样方露滩时段 交叉一致性 */
let badTime = 0;
for (const r of data.records) {
  const tl = data.transects.find((t) => t.id === r.transectId);
  const q = tl?.quadrats.find((qq) => qq.id === r.quadratId);
  if (!tl || !q) {
    badTime++;
    continue;
  }
  const tMs = new Date(`${r.date}T${r.time}:00`).getTime();
  const inside = q.windowIntervals.some(
    (iv) => tMs >= iv.start - 60_000 && tMs <= iv.end + 60_000,
  );
  if (!inside) {
    badTime++;
    console.error(
      `  ✗ 记录 ${r.id} ${r.date} ${r.time}（${r.species}）不在 ${q.id} 窗口露滩时段内：` +
        q.windowIntervals.map((iv) => `${fmtHM(iv.start)}-${fmtHM(iv.end)}`).join(','),
    );
  }
}
check(badTime === 0, `全部 ${data.records.length} 条演示记录的采样时刻均落在对应样方露滩时段内`);

console.log('\n' + '═'.repeat(78));
console.log(`校验完成：${checks} 项检查，${failures} 项失败`);
console.log('═'.repeat(78));
if (failures > 0) process.exit(1);
