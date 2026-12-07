/** 统计页：按潮区统计密度与生物量、物种组成排行，生成并导出 HTML 调查报告。 */
import type { PageContext, PageModule } from '../page-context';
import { el, esc, toast, openModal, downloadText } from '../dom';
import { barChartSVG, hBarChartSVG } from '../charts';
import {
  filterRecords,
  computeZoneStats,
  computeSpeciesStats,
  computeTotals,
  recordsToCSV,
} from '../../core/stats';
import { buildReportHTML } from '../../core/report';
import { ZONE_META } from '../../core/terrain';

const ZONE_COLORS: Record<string, string> = { high: '#e8833a', mid: '#2f9e6e', low: '#2f7fd1' };

export const statsPage: PageModule = {
  mount(root: HTMLElement, ctx: PageContext): () => void {
    const store = ctx.store;
    const filter = { sectionId: 'all', dateFrom: '', dateTo: '' };
    let destroyed = false;

    root.innerHTML = `
      <div class="page-head">
        <div>
          <h2>📊 统计分析与调查报告</h2>
          <div class="sub">按高/中/低潮区汇总密度（ind/m²）与生物量（g/m²），并按物种统计组成。密度分母为有记录样方的实际采样面积（同一 样方的多条物种记录不重复计面积）。</div>
        </div>
        <div class="head-actions">
          <button class="btn" id="btn-stats-csv">⬇ 导出统计 CSV</button>
          <button class="btn" id="btn-report-preview">👁 预览报告</button>
          <button class="btn btn-primary" id="btn-report">📄 导出调查报告 (HTML)</button>
        </div>
      </div>

      <div class="card">
        <div class="toolbar">
          <select id="st-section" style="min-width:220px"></select>
          <label class="small muted">日期从 <input type="date" id="st-from" style="padding:6px 8px;border:1px solid var(--line-strong);border-radius:8px"/></label>
          <label class="small muted">到 <input type="date" id="st-to" style="padding:6px 8px;border:1px solid var(--line-strong);border-radius:8px"/></label>
          <span class="spacer"></span>
          <span class="pill-info" id="st-scope"></span>
        </div>
        <div class="kpi-grid" id="kpis"></div>
      </div>

      <div class="card">
        <div class="card-title">按潮区统计：密度与生物量</div>
        <div class="chart-grid">
          <div>
            <div class="small muted" style="text-align:center;font-weight:700;margin-bottom:4px">密度（个/m²）</div>
            <div id="zone-density-chart"></div>
          </div>
          <div>
            <div class="small muted" style="text-align:center;font-weight:700;margin-bottom:4px">生物量（g/m²）</div>
            <div id="zone-biomass-chart"></div>
          </div>
        </div>
        <div class="table-wrap mt-16">
          <table class="data-table">
            <thead><tr><th>潮区</th><th class="num">样方数</th><th class="num">记录数</th><th class="num">总个体</th><th class="num">总湿重(g)</th><th class="num">采样面积(m²)</th><th class="num">密度(ind/m²)</th><th class="num">生物量(g/m²)</th></tr></thead>
            <tbody id="zone-body"></tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-title">物种组成排行</div>
        <div class="chart-grid">
          <div><div class="small muted" style="text-align:center;font-weight:700;margin-bottom:4px">个体数（个）</div><div id="sp-ind-chart"></div></div>
          <div><div class="small muted" style="text-align:center;font-weight:700;margin-bottom:4px">湿重（g）</div><div id="sp-bio-chart"></div></div>
        </div>
        <div class="table-wrap mt-16">
          <table class="data-table">
            <thead><tr><th>物种</th><th class="num">记录数</th><th class="num">个体数</th><th class="num">湿重(g)</th><th class="num">密度(ind/m²)</th><th class="num">生物量(g/m²)</th></tr></thead>
            <tbody id="species-body"></tbody>
          </table>
        </div>
      </div>

      <div class="card" style="background:linear-gradient(135deg,#f2f9fd,#eef7f4)">
        <div class="card-title">调查报告</div>
        <p class="small muted" style="margin-top:0">报告为自包含 HTML 文件，包含：岸段概况与底质组成、调和常数与潮汐特征、各样带样方露滩时间、潮区/物种统计图表与明细表、自动结论建议。可用浏览器打开后直接打印或另存为 PDF 归档。</p>
        <div class="flex flex-wrap">
          <button class="btn btn-primary" id="btn-report-2">📄 生成并下载报告</button>
          <button class="btn" id="btn-report-preview-2">👁 页面内预览</button>
        </div>
      </div>`;

    const sectionSel = root.querySelector('#st-section') as HTMLSelectElement;
    const fromInput = root.querySelector('#st-from') as HTMLInputElement;
    const toInput = root.querySelector('#st-to') as HTMLInputElement;
    const scopeEl = root.querySelector('#st-scope') as HTMLElement;
    const kpisEl = root.querySelector('#kpis') as HTMLElement;
    const zoneBody = root.querySelector('#zone-body') as HTMLElement;
    const speciesBody = root.querySelector('#species-body') as HTMLElement;

    sectionSel.innerHTML =
      `<option value="all">全部岸段（${store.state.sections.length}）</option>` +
      store.state.sections.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');

    function currentRecords() {
      return filterRecords(store.state.records, {
        sectionId: filter.sectionId,
        dateFrom: filter.dateFrom || undefined,
        dateTo: filter.dateTo || undefined,
      });
    }

    function scopeSections() {
      return filter.sectionId === 'all'
        ? store.state.sections
        : store.state.sections.filter((s) => s.id === filter.sectionId);
    }

    function scopeLabel(): string {
      const secLabel = filter.sectionId === 'all' ? '全部岸段' : store.sectionName(filter.sectionId);
      const dates = [filter.dateFrom, filter.dateTo].filter(Boolean);
      return dates.length ? `${secLabel} · ${dates[0] || '起始'} ~ ${dates[1] || '至今'}` : `${secLabel} · 全部日期`;
    }

    function render(): void {
      const records = currentRecords();
      const totals = computeTotals(records);
      const zoneStats = computeZoneStats(records);
      const speciesStats = computeSpeciesStats(records);

      scopeEl.textContent = scopeLabel();
      kpisEl.innerHTML = `
        <div class="kpi"><div class="k-label">📋 记录条数</div><div class="k-value">${totals.records}</div></div>
        <div class="kpi kpi-teal"><div class="k-label">🧺 采样样方</div><div class="k-value">${totals.quadrats}<span class="k-unit">个</span></div></div>
        <div class="kpi kpi-blue"><div class="k-label">🐚 总个体数</div><div class="k-value">${totals.individuals}<span class="k-unit">个</span></div></div>
        <div class="kpi kpi-warn"><div class="k-label">⚖️ 总湿重</div><div class="k-value">${(totals.wetWeightG / 1000).toFixed(2)}<span class="k-unit">kg</span></div></div>
        <div class="kpi"><div class="k-label">🦪 物种数</div><div class="k-value">${totals.speciesCount}<span class="k-unit">种</span></div></div>`;

      (root.querySelector('#zone-density-chart') as HTMLElement).innerHTML = barChartSVG(
        zoneStats.map((z) => ({ label: z.label, value: Math.round(z.density * 10) / 10, color: ZONE_COLORS[z.zone], display: z.density.toFixed(1) })),
        { unit: 'ind/m²' },
      );
      (root.querySelector('#zone-biomass-chart') as HTMLElement).innerHTML = barChartSVG(
        zoneStats.map((z) => ({ label: z.label, value: Math.round(z.biomass), color: ZONE_COLORS[z.zone], display: z.biomass.toFixed(0) })),
        { unit: 'g/m²' },
      );

      zoneBody.innerHTML = zoneStats
        .map(
          (z) => `<tr>
            <td><span class="badge" style="background:${ZONE_COLORS[z.zone]}1f;color:${ZONE_COLORS[z.zone]}">${z.label}</span></td>
            <td class="num">${z.quadrats}</td><td class="num">${z.records}</td>
            <td class="num">${z.individuals}</td><td class="num">${z.wetWeightG.toFixed(0)}</td>
            <td class="num">${z.areaM2.toFixed(2)}</td>
            <td class="num"><b>${z.density.toFixed(1)}</b></td><td class="num"><b>${z.biomass.toFixed(0)}</b></td>
          </tr>`,
        )
        .join('');

      (root.querySelector('#sp-ind-chart') as HTMLElement).innerHTML = hBarChartSVG(
        speciesStats.slice(0, 8).map((s) => ({ label: s.species, value: s.individuals, display: String(s.individuals), color: '#1479a8' })),
        { unit: '个' },
      );
      (root.querySelector('#sp-bio-chart') as HTMLElement).innerHTML = hBarChartSVG(
        speciesStats.slice(0, 8).map((s) => ({ label: s.species, value: Math.round(s.wetWeightG), display: `${s.wetWeightG.toFixed(0)}g`, color: '#0e9488' })),
        { unit: 'g' },
      );

      speciesBody.innerHTML = speciesStats.length
        ? speciesStats
            .map(
              (s) => `<tr><td><b>${esc(s.species)}</b></td><td class="num">${s.records}</td><td class="num">${s.individuals}</td>
              <td class="num">${s.wetWeightG.toFixed(1)}</td><td class="num">${s.density.toFixed(1)}</td><td class="num">${s.biomass.toFixed(0)}</td></tr>`,
            )
            .join('')
        : `<tr><td colspan="6"><div class="empty-state"><div class="empty-ico">📊</div><h4>当前筛选范围内没有数据</h4><p>请调整岸段/日期筛选，或先录入采样记录。</p></div></td></tr>`;
    }

    function buildReport(): string {
      const records = currentRecords();
      const sections = scopeSections();
      const sectionIds = new Set(sections.map((s) => s.id));
      const transects = store.state.transects.filter((t) => sectionIds.has(t.sectionId));
      return buildReportHTML({
        scopeLabel: scopeLabel(),
        sections,
        transects,
        records,
        generatedAt: Date.now(),
        stationName: '海洋站 · 潮间带贝类资源调查',
      });
    }

    function downloadReport(): void {
      const html = buildReport();
      const stamp = new Date().toISOString().slice(0, 10);
      downloadText(`潮间带贝类资源调查报告_${stamp}.html`, html, 'text/html');
      toast('调查报告 HTML 已导出，可用浏览器打开并打印为 PDF', 'success');
    }

    function previewReport(): void {
      const html = buildReport();
      const body = el('<div style="height:72vh"><iframe title="报告预览" style="width:100%;height:100%;border:1px solid var(--line);border-radius:10px;background:#fff"></iframe></div>');
      const modal = openModal('调查报告预览（可在报告页打印/另存 PDF）', body, { wide: true });
      const iframe = body.querySelector('iframe') as HTMLIFrameElement;
      iframe.srcdoc = html;
      const foot = el(`<div class="modal-foot">
        <button class="btn" data-act="close">关闭</button>
        <button class="btn btn-primary" data-act="dl">⬇ 下载 HTML</button>
      </div>`);
      modal.body.appendChild(foot);
      foot.querySelector('[data-act="close"]')!.addEventListener('click', () => modal.close());
      foot.querySelector('[data-act="dl"]')!.addEventListener('click', () => downloadReport());
    }

    sectionSel.addEventListener('change', () => { filter.sectionId = sectionSel.value; render(); });
    fromInput.addEventListener('change', () => { filter.dateFrom = fromInput.value; render(); });
    toInput.addEventListener('change', () => { filter.dateTo = toInput.value; render(); });
    root.querySelector('#btn-report')!.addEventListener('click', downloadReport);
    root.querySelector('#btn-report-2')!.addEventListener('click', downloadReport);
    root.querySelector('#btn-report-preview')!.addEventListener('click', previewReport);
    root.querySelector('#btn-report-preview-2')!.addEventListener('click', previewReport);
    root.querySelector('#btn-stats-csv')!.addEventListener('click', () => {
      const records = currentRecords();
      if (records.length === 0) { toast('当前筛选无数据', 'error'); return; }
      const csv = '﻿' + recordsToCSV(records, (id) => store.sectionName(id));
      downloadText(`潮间带统计明细_${new Date().toISOString().slice(0, 10)}.csv`, csv, 'text/csv');
      toast('统计明细 CSV 已导出', 'success');
    });

    const unsub = store.onChange(() => {
      if (destroyed) return;
      sectionSel.innerHTML =
        `<option value="all">全部岸段（${store.state.sections.length}）</option>` +
        store.state.sections.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
      sectionSel.value = filter.sectionId;
      render();
    });

    render();

    // 供 ctx 引用避免未使用告警
    void ctx;
    return () => {
      destroyed = true;
      unsub();
    };
  },
};
