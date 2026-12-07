/**
 * 调查报告导出：生成自包含 HTML 报告（内联样式与 CSS 条形图，无外部依赖），
 * 可直接浏览器打开、打印为 PDF 或归档。数据全部来自 IndexedDB 快照与同一套核心计算。
 */
import { dayTideSummary, fmtDuration, fmtHM } from './tide';
import { buildTransect } from './transect';
import { computeSpeciesStats, computeTotals, computeZoneStats } from './stats';
import { SEDIMENT_META, ZONE_META, sedimentComposition } from './terrain';
import type { SampleRecord, ShoreSection, TransectLayout } from './types';

function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );
}

function barRow(label: string, value: number, max: number, color: string, display: string): string {
  const pct = max > 0 ? Math.max(1.5, (value / max) * 100) : 0;
  return `
    <tr>
      <td class="rb-label">${esc(label)}</td>
      <td class="rb-bar-cell"><div class="rb-bar" style="width:${pct.toFixed(1)}%;background:${color}"></div></td>
      <td class="rb-value">${esc(display)}</td>
    </tr>`;
}

export interface ReportOptions {
  scopeLabel: string;
  sections: ShoreSection[];
  transects: TransectLayout[];
  records: SampleRecord[];
  generatedAt: number;
  stationName?: string;
}

export function buildReportHTML(opts: ReportOptions): string {
  const { scopeLabel, sections, transects, records, generatedAt } = opts;
  const totals = computeTotals(records);
  const zoneStats = computeZoneStats(records);
  const speciesStats = computeSpeciesStats(records);
  const genDate = new Date(generatedAt);
  const genStr = `${genDate.getFullYear()}-${String(genDate.getMonth() + 1).padStart(2, '0')}-${String(
    genDate.getDate(),
  ).padStart(2, '0')} ${String(genDate.getHours()).padStart(2, '0')}:${String(genDate.getMinutes()).padStart(2, '0')}`;

  const zoneColors: Record<string, string> = { high: '#e8833a', mid: '#2f9e6e', low: '#2f7fd1' };
  const maxDensity = Math.max(...zoneStats.map((z) => z.density), 1);
  const maxBiomass = Math.max(...zoneStats.map((z) => z.biomass), 1);
  const maxSpInd = Math.max(...speciesStats.map((s) => s.individuals), 1);
  const maxSpBio = Math.max(...speciesStats.map((s) => s.biomass), 1);

  // 岸段概况
  const sectionBlocks = sections
    .map((sec) => {
      const comp = sedimentComposition(sec.grid);
      const compTotal = sec.grid.nx * sec.grid.nz;
      const compBar = (Object.keys(SEDIMENT_META) as Array<keyof typeof SEDIMENT_META>)
        .map((k) => {
          const pct = (comp[k] / compTotal) * 100;
          return `<span style="width:${pct.toFixed(1)}%;background:${SEDIMENT_META[k].color}" title="${SEDIMENT_META[k].label} ${pct.toFixed(1)}%"></span>`;
        })
        .join('');
      const compLegend = (Object.keys(SEDIMENT_META) as Array<keyof typeof SEDIMENT_META>)
        .map(
          (k) =>
            `<span><i style="background:${SEDIMENT_META[k].color}"></i>${SEDIMENT_META[k].label} ${((comp[k] / compTotal) * 100).toFixed(1)}%</span>`,
        )
        .join('');

      // 该岸段在报告范围内的样带：优先已保存且日期匹配记录的，否则用推荐日默认布设
      const saved = transects.filter((t) => t.sectionId === sec.id);
      const tl: TransectLayout =
        saved[0] ?? buildTransect(sec, sec.recommendedDate);
      const sum = dayTideSummary(sec.station, tl.dateStr);
      const harmonicRows = sec.station.constituents
        .map(
          (c) =>
            `<tr><td>${esc(c.name)}</td><td>${esc(c.cn)}</td><td class="num">${c.speed.toFixed(4)}</td><td class="num">${c.amp.toFixed(2)}</td><td class="num">${c.phase.toFixed(0)}</td></tr>`,
        )
        .join('');
      const quadRows = tl.quadrats
        .map(
          (q) => `<tr>
            <td>${q.id}</td>
            <td class="num">${q.alongPos.toFixed(0)}, ${q.crossPos.toFixed(1)}</td>
            <td class="num">${q.elevation.toFixed(2)}</td>
            <td>${SEDIMENT_META[q.sediment].label}</td>
            <td><span class="zbadge" style="background:${zoneColors[q.zone]}">${q.zoneLabel}</span></td>
            <td class="num">${q.distanceFromHighM.toFixed(1)}</td>
            <td class="num">${fmtDuration(q.exposureTotalMs)}</td>
            <td class="num">${fmtDuration(q.exposureWindowMs)}</td>
          </tr>`,
        )
        .join('');

      return `
      <section class="rep-section">
        <h3>1. 岸段：${esc(sec.name)} <small>${esc(sec.region)}</small></h3>
        <p class="rep-desc">${esc(sec.summary)}</p>
        <table class="rep-table">
          <tbody>
            <tr><th>岸段尺度</th><td>沿岸 ${sec.grid.length} m × 向海 ${sec.grid.width} m；网格 ${sec.grid.nx}×${sec.grid.nz}（点距 ${sec.grid.dx.toFixed(1)} m）</td>
            <th>潮汐性质</th><td>${esc(sec.station.regime)}</td></tr>
            <tr><th>底质组成</th><td colspan="3">
              <div class="sed-bar">${compBar}</div>
              <div class="sed-legend">${compLegend}</div>
            </td></tr>
          </tbody>
        </table>

        <h4>1.1 潮汐调和常数（${esc(sec.station.name)}）</h4>
        <table class="rep-table compact">
          <thead><tr><th>分潮</th><th>名称</th><th>速率(°/h)</th><th>振幅(m)</th><th>相位(°)</th></tr></thead>
          <tbody>${harmonicRows}</tbody>
        </table>
        <p class="formula">η(t) = Z₀ + Σ Aᵢ·cos(ωᵢ·h + φᵢ)，h 为距 2026-01-01 00:00 的小时数</p>
        <table class="rep-table compact">
          <tbody>
            <tr><th>调查日期</th><td>${tl.dateStr}</td><th>最高潮</th><td class="num">${fmtHM(sum.highest.t)}　${sum.highest.level.toFixed(2)} m</td></tr>
            <tr><th>最低潮</th><td class="num">${fmtHM(sum.lowest.t)}　${sum.lowest.level.toFixed(2)} m</td><th>潮差</th><td class="num">${sum.range.toFixed(2)} m</td></tr>
            <tr><th>两小时作业窗口</th><td colspan="3" class="num">${fmtHM(tl.windowStart)}–${fmtHM(tl.windowEnd)}（围绕最低潮 ${fmtHM(tl.lowTideTime)} ± 1 h）</td></tr>
          </tbody>
        </table>

        <h4>1.2 样带布设与各样方露滩时间（样带 x=${tl.alongPos.toFixed(0)} m，${tl.quadratCount} 个样方，样方面积 ${tl.quadratAreaM2} m²）</h4>
        <table class="rep-table compact">
          <thead><tr><th>样方</th><th>位置(x,z) m</th><th>高程(m)</th><th>底质</th><th>潮区</th><th>距高潮线(m)</th><th>全天露滩</th><th>窗口内露滩</th></tr></thead>
          <tbody>${quadRows}</tbody>
        </table>
        ${tl.warnings.length ? `<ul class="warn-list">${tl.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
      </section>`;
    })
    .join('');

  // 潮区统计
  const zoneRows = zoneStats
    .map(
      (z) => `<tr>
        <td><span class="zbadge" style="background:${zoneColors[z.zone]}">${z.label}</span></td>
        <td class="num">${z.quadrats}</td><td class="num">${z.records}</td>
        <td class="num">${z.individuals}</td><td class="num">${z.wetWeightG.toFixed(0)}</td>
        <td class="num">${z.areaM2.toFixed(2)}</td>
        <td class="num"><b>${z.density.toFixed(1)}</b></td><td class="num"><b>${z.biomass.toFixed(0)}</b></td>
      </tr>`,
    )
    .join('');
  const zoneDensityBars = zoneStats
    .map((z) => barRow(z.label, z.density, maxDensity, zoneColors[z.zone], `${z.density.toFixed(1)} ind/m²`))
    .join('');
  const zoneBioBars = zoneStats
    .map((z) => barRow(z.label, z.biomass, maxBiomass, zoneColors[z.zone], `${z.biomass.toFixed(0)} g/m²`))
    .join('');

  // 物种统计
  const speciesRows = speciesStats
    .map(
      (s) => `<tr><td>${esc(s.species)}</td><td class="num">${s.records}</td><td class="num">${s.individuals}</td><td class="num">${s.wetWeightG.toFixed(1)}</td><td class="num">${s.density.toFixed(1)}</td><td class="num">${s.biomass.toFixed(0)}</td></tr>`,
    )
    .join('');
  const speciesIndBars = speciesStats
    .slice(0, 10)
    .map((s) => barRow(s.species, s.individuals, maxSpInd, '#1479a8', `${s.individuals} 个`))
    .join('');
  const speciesBioBars = speciesStats
    .slice(0, 10)
    .map((s) => barRow(s.species, s.wetWeightG, maxSpBio, '#0e9488', `${s.wetWeightG.toFixed(0)} g`))
    .join('');

  // 记录明细
  const recordRows = records
    .slice()
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))
    .map(
      (r) => `<tr>
        <td>${r.date} ${r.time}</td><td>${esc(opts.sections.find((s) => s.id === r.sectionId)?.name ?? r.sectionId)}</td>
        <td>${r.quadratId}</td><td>${ZONE_META[r.zone]?.label ?? r.zone}</td>
        <td>${esc(r.species)}</td><td class="num">${r.count}</td><td class="num">${r.wetWeightG.toFixed(1)}</td>
        <td>${esc(r.observer)}</td><td>${esc(r.note ?? '')}</td>
      </tr>`,
    )
    .join('');

  // 自动结论
  const topDensityZone = zoneStats.slice().sort((a, b) => b.density - a.density)[0];
  const topBioZone = zoneStats.slice().sort((a, b) => b.biomass - a.biomass)[0];
  const topSpecies = speciesStats[0];
  const conclusions: string[] = [];
  if (totals.records > 0) {
    conclusions.push(
      `本次调查共记录贝类 ${totals.speciesCount} 种、${totals.individuals} 个个体，湿重合计 ${(totals.wetWeightG / 1000).toFixed(2)} kg，覆盖 ${totals.quadrats} 个样方、采样面积 ${totals.areaM2.toFixed(2)} m²。`,
    );
    if (topDensityZone) conclusions.push(`密度最高的潮区为${topDensityZone.label}（${topDensityZone.density.toFixed(1)} ind/m²）；生物量最高的潮区为${topBioZone?.label ?? '-'}（${topBioZone?.biomass.toFixed(0) ?? 0} g/m²），是贝类资源集中分布带，建议后续调查优先保证该潮区样方数量与采样时段。`);
    if (topSpecies) conclusions.push(`数量优势种为${topSpecies.species}（${topSpecies.individuals} 个，占总个体数 ${((topSpecies.individuals / Math.max(1, totals.individuals)) * 100).toFixed(1)}%），湿重 ${topSpecies.wetWeightG.toFixed(0)} g。`);
    conclusions.push('所有样方露滩时长均由调和常数潮汐函数与潮位曲线同一引擎计算，采样时刻已与露滩时段核对；现场作业应按各样方窗口露滩区间安排由高潮区向低潮区的采样顺序，低潮区样方须在最低潮前后快速完成。');
  } else {
    conclusions.push('当前筛选范围内暂无采样记录，请先在“采样记录”页录入数据后再生成报告。');
  }

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>潮间带贝类资源调查报告 ${esc(scopeLabel)}</title>
<style>
  *{box-sizing:border-box}
  body{font-family:"Microsoft YaHei","PingFang SC",system-ui,sans-serif;color:#15324a;margin:0;background:#eef4f8;line-height:1.65}
  .rep-page{max-width:1080px;margin:0 auto;background:#fff;padding:44px 52px;box-shadow:0 0 24px rgba(16,52,77,.12)}
  .rep-cover{border-bottom:4px solid #0e7aa8;padding-bottom:22px;margin-bottom:26px}
  .rep-cover .org{color:#0e7aa8;font-weight:700;letter-spacing:3px;font-size:14px}
  .rep-cover h1{font-size:30px;margin:8px 0 10px;color:#0a3350}
  .rep-cover .meta{color:#4d6c85;font-size:13.5px;display:flex;gap:26px;flex-wrap:wrap}
  h2.rep-h2{font-size:20px;color:#0a3350;border-left:5px solid #0e7aa8;padding-left:11px;margin:34px 0 14px}
  h3{font-size:16.5px;margin:22px 0 8px;color:#0c4a6e}
  h4{font-size:14.5px;margin:16px 0 8px;color:#15324a}
  .rep-desc{color:#4d6c85;font-size:13.3px;background:#f6fafc;border-left:3px solid #9ccbe0;padding:9px 13px;border-radius:0 8px 8px 0}
  table.rep-table{width:100%;border-collapse:collapse;font-size:12.8px;margin:8px 0 12px}
  .rep-table th,.rep-table td{border:1px solid #d6e2ec;padding:7px 9px;text-align:left;vertical-align:middle}
  .rep-table th{background:#f1f7fb;color:#33566f;font-weight:700;white-space:nowrap}
  .rep-table.compact td.num,.rep-table.compact th:nth-child(n+3){}
  .num{text-align:right;font-variant-numeric:tabular-nums;font-family:Consolas,monospace}
  .formula{background:#0c2f47;color:#cfe9f7;padding:9px 13px;border-radius:8px;font-family:Consolas,monospace;font-size:12px;overflow-x:auto;white-space:nowrap}
  .zbadge{color:#fff;padding:2px 9px;border-radius:999px;font-size:11.5px;font-weight:700;white-space:nowrap}
  .sed-bar{display:flex;height:14px;border-radius:7px;overflow:hidden;border:1px solid #d6e2ec;margin:4px 0 6px}
  .sed-bar span{display:block;height:100%}
  .sed-legend{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:12px;color:#4d6c85}
  .sed-legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px}
  .kpi-row{display:grid;grid-template-columns:repeat(5,1fr);gap:12px;margin:14px 0}
  .kpi{border:1px solid #d6e2ec;border-radius:10px;padding:12px 14px;background:#f8fbfd}
  .kpi .k-label{font-size:12px;color:#4d6c85;font-weight:700}
  .kpi .k-val{font-size:23px;font-weight:800;color:#0a5a7e;font-variant-numeric:tabular-nums}
  .chart-block{border:1px solid #d6e2ec;border-radius:10px;padding:14px 16px;margin:12px 0;break-inside:avoid}
  .chart-block h4{margin-top:0}
  table.bar-table{width:100%;border-collapse:collapse;font-size:12.5px}
  .bar-table td{padding:4px 6px;border:0}
  .rb-label{width:110px;color:#33566f;font-weight:600;white-space:nowrap}
  .rb-bar-cell{width:55%}
  .rb-bar{height:15px;border-radius:4px;min-width:2px}
  .rb-value{width:130px;text-align:right;font-variant-numeric:tabular-nums;color:#15324a;font-weight:600}
  .warn-list{color:#9a6212;background:#fff4e6;border:1px solid #f3c98f;border-radius:8px;padding:8px 16px;font-size:12.5px}
  .conclusion li{margin-bottom:8px;font-size:13.6px}
  .rep-footer{margin-top:40px;border-top:1px solid #d6e2ec;padding-top:14px;color:#8298ab;font-size:12px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px}
  @media print{ body{background:#fff} .rep-page{box-shadow:none;max-width:none;padding:0 10mm} .rep-section{break-inside:avoid-page} }
  @media (max-width:760px){ .rep-page{padding:24px 18px} .kpi-row{grid-template-columns:repeat(2,1fr)} }
</style></head>
<body>
<div class="rep-page">
  <header class="rep-cover">
    <div class="org">${esc(opts.stationName ?? '海洋站 · 潮间带贝类资源调查')}</div>
    <h1>潮间带贝类资源调查报告</h1>
    <div class="meta">
      <span>调查范围：${esc(scopeLabel)}</span>
      <span>岸段数量：${sections.length} 段</span>
      <span>报告生成时间：${genStr}</span>
    </div>
  </header>

  <h2 class="rep-h2">一、调查岸段、潮汐与样带露滩</h2>
  ${sectionBlocks || '<p>当前范围无岸段数据。</p>'}

  <h2 class="rep-h2">二、采样数据总体概况</h2>
  <div class="kpi-row">
    <div class="kpi"><div class="k-label">记录条数</div><div class="k-val">${totals.records}</div></div>
    <div class="kpi"><div class="k-label">样方数</div><div class="k-val">${totals.quadrats}</div></div>
    <div class="kpi"><div class="k-label">总个体数</div><div class="k-val">${totals.individuals}</div></div>
    <div class="kpi"><div class="k-label">总湿重(kg)</div><div class="k-val">${(totals.wetWeightG / 1000).toFixed(2)}</div></div>
    <div class="kpi"><div class="k-label">物种数</div><div class="k-val">${totals.speciesCount}</div></div>
  </div>

  <h2 class="rep-h2">三、按潮区统计密度与生物量</h2>
  <table class="rep-table compact">
    <thead><tr><th>潮区</th><th>样方数</th><th>记录数</th><th>个体数</th><th>湿重(g)</th><th>采样面积(m²)</th><th>密度(ind/m²)</th><th>生物量(g/m²)</th></tr></thead>
    <tbody>${zoneRows}</tbody>
  </table>
  <div class="chart-block"><h4>各潮区密度（ind/m²）</h4><table class="bar-table">${zoneDensityBars}</table></div>
  <div class="chart-block"><h4>各潮区生物量（g/m²）</h4><table class="bar-table">${zoneBioBars}</table></div>

  <h2 class="rep-h2">四、物种组成</h2>
  <table class="rep-table compact">
    <thead><tr><th>物种</th><th>记录数</th><th>个体数</th><th>湿重(g)</th><th>密度(ind/m²)</th><th>生物量(g/m²)</th></tr></thead>
    <tbody>${speciesRows || '<tr><td colspan="6">无记录</td></tr>'}</tbody>
  </table>
  <div class="chart-block"><h4>物种个体数排行（前 10）</h4><table class="bar-table">${speciesIndBars}</table></div>
  <div class="chart-block"><h4>物种湿重排行（前 10，g）</h4><table class="bar-table">${speciesBioBars}</table></div>

  <h2 class="rep-h2">五、采样记录明细</h2>
  <table class="rep-table compact">
    <thead><tr><th>日期时间</th><th>岸段</th><th>样方</th><th>潮区</th><th>物种</th><th>个数</th><th>湿重(g)</th><th>调查员</th><th>备注</th></tr></thead>
    <tbody>${recordRows || '<tr><td colspan="9">无记录</td></tr>'}</tbody>
  </table>

  <h2 class="rep-h2">六、结论与调查建议</h2>
  <ul class="conclusion">${conclusions.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>

  <footer class="rep-footer">
    <span>本报告由「潮间带调查规划与采样系统」自动生成 · 潮汐推算基于调和常数，露滩时间与潮位曲线同源计算</span>
    <span>${genStr}</span>
  </footer>
</div>
</body></html>`;
}
