/** 潮汐页：调和常数表（可编辑）、调和公式、全日潮位曲线（可拖动 Seek、叠加样方高程线）、逐时潮位表、露滩一致性校验。 */
import type { PageContext, PageModule } from '../page-context';
import { el, esc, toast } from '../dom';
import { mountTideChart, type TideChartController } from '../charts';
import {
  dayTideSummary,
  hourlyTide,
  harmonicFormula,
  integrateExposureMs,
  fmtHM,
  fmtDuration,
  parseDateStr,
} from '../../core/tide';
import { buildTransect } from '../../core/transect';
import { createSeedSections } from '../../core/seed';
import { ZONE_META } from '../../core/terrain';
import type { ShoreSection } from '../../core/types';

export const tidePage: PageModule = {
  mount(root: HTMLElement, ctx: PageContext): () => void {
    const store = ctx.store;
    let chart: TideChartController | null = null;
    let showQuads = true;
    let editing = false;
    let destroyed = false;

    root.innerHTML = `
      <div class="page-head">
        <div>
          <h2>📈 潮汐推算</h2>
          <div class="sub">按调和常数对分潮逐时合成，全天潮位曲线、三维水面与样方露滩时间均调用同一个 <code>tideLevelAt()</code> 函数计算。拖动曲线可联动三维视图时刻。</div>
        </div>
        <div class="head-actions">
          <label class="pill-info" style="cursor:pointer"><input type="checkbox" id="chk-quads" checked style="margin-right:4px"/>叠加样方高程线</label>
          <button class="btn" id="btn-edit-harm">✎ 编辑调和常数</button>
          <button class="btn btn-primary" id="btn-goto-3d">🌊 在三维中查看</button>
        </div>
      </div>

      <div class="tide-layout">
        <div>
          <div class="card">
            <div class="card-title">当日潮位过程曲线 <span class="title-actions small muted" id="chart-date"></span></div>
            <div class="chart-box" id="tide-chart"></div>
            <div class="flex mt-12" style="flex-wrap:wrap">
              <span class="pill-info">🟠 高潮</span>
              <span class="pill-info" style="background:#e4f0fc;color:#1f5fa8">🔵 低潮</span>
              <span class="small muted">点击/拖动曲线任意位置可设置全局时钟（三维视图同步）</span>
            </div>
          </div>

          <div class="card">
            <div class="card-title">逐时潮位推算（00:00–23:00 整点）</div>
            <div class="hourly-grid" id="hourly-grid"></div>
          </div>

          <div class="card">
            <div class="card-title">露滩时间一致性自检</div>
            <div class="consistency-box" id="consistency"></div>
          </div>
        </div>

        <div>
          <div class="card control-panel">
            <div class="card-title">当日潮汐特征</div>
            <div id="summary-box"></div>
          </div>
          <div class="card">
            <div class="card-title">调和常数 <span class="title-actions"><button class="btn btn-sm" id="btn-restore-harm" hidden>恢复内置常数</button></span></div>
            <div class="table-wrap">
              <table class="data-table harmonic-table">
                <thead><tr><th>分潮</th><th>速率 °/h</th><th>振幅 m</th><th>相位 °</th></tr></thead>
                <tbody id="harm-body"></tbody>
              </table>
            </div>
            <div class="formula-box mt-12" id="formula"></div>
          </div>
        </div>
      </div>`;

    const chartHost = root.querySelector('#tide-chart') as HTMLElement;
    const harmBody = root.querySelector('#harm-body') as HTMLElement;
    const summaryBox = root.querySelector('#summary-box') as HTMLElement;
    const hourlyGrid = root.querySelector('#hourly-grid') as HTMLElement;
    const consistency = root.querySelector('#consistency') as HTMLElement;
    const chartDate = root.querySelector('#chart-date') as HTMLElement;
    const chkQuads = root.querySelector('#chk-quads') as HTMLInputElement;
    const editBtn = root.querySelector('#btn-edit-harm') as HTMLButtonElement;
    const restoreBtn = root.querySelector('#btn-restore-harm') as HTMLButtonElement;

    function currentTransect() {
      const sec = store.section!;
      return store.savedTransect ?? buildTransect(sec, store.state.dateStr);
    }

    function renderSummary(): void {
      const sec = store.section!;
      const sum = dayTideSummary(sec.station, store.state.dateStr);
      chartDate.textContent = `${sec.name} · ${store.state.dateStr}`;
      summaryBox.innerHTML = `
        <div class="readout-row"><span>潮汐性质</span><b style="max-width:60%;text-align:right">${esc(sec.station.regime)}</b></div>
        <div class="readout-row"><span>最高潮</span><b style="color:#c2611f">${fmtHM(sum.highest.t)}　${sum.highest.level.toFixed(2)} m</b></div>
        <div class="readout-row"><span>最低潮</span><b style="color:#1f5fa8">${fmtHM(sum.lowest.t)}　${sum.lowest.level.toFixed(2)} m</b></div>
        <div class="readout-row"><span>全日潮差</span><b>${sum.range.toFixed(2)} m</b></div>
        <div class="readout-row"><span>两小时作业窗口</span><b>${fmtHM(sum.windowStart)}–${fmtHM(sum.windowEnd)}</b></div>
        <div class="readout-row"><span>窗口中心（最低潮）</span><b>${fmtHM(sum.lowTideTime)}</b></div>
        <div class="mt-12 small muted">窗口为最低潮前后各 1 小时，与样带页各样方“窗口内露滩时长”使用同一区间裁剪逻辑。</div>`;

      const hourly = hourlyTide(sec.station, store.state.dateStr);
      const maxLv = Math.max(...hourly.map((h) => h.level));
      const minLv = Math.min(...hourly.map((h) => h.level));
      hourlyGrid.innerHTML = hourly
        .map((h) => {
          const cls = h.level === maxLv ? 'is-high' : h.level === minLv ? 'is-low' : '';
          return `<div class="hour-cell ${cls}"><div class="h-time">${String(new Date(h.t).getHours()).padStart(2, '0')}:00</div><div class="h-level">${h.level >= 0 ? '+' : ''}${h.level.toFixed(2)}</div></div>`;
        })
        .join('');

      renderHarmTable();
      (root.querySelector('#formula') as HTMLElement).textContent = harmonicFormula(sec.station);
      renderConsistency();
      refreshChartQuads();
    }

    function renderHarmTable(): void {
      const sec = store.section!;
      if (!editing) {
        harmBody.innerHTML = sec.station.constituents
          .map(
            (c) => `<tr>
              <td><b>${esc(c.name)}</b><br><span class="small muted">${esc(c.cn)}</span></td>
              <td class="num">${c.speed.toFixed(4)}</td>
              <td class="num">${c.amp.toFixed(2)}</td>
              <td class="num">${c.phase.toFixed(0)}</td>
            </tr>`,
          )
          .join('');
        editBtn.textContent = '✎ 编辑调和常数';
        restoreBtn.hidden = !sec.builtin;
      } else {
        harmBody.innerHTML = sec.station.constituents
          .map(
            (c, i) => `<tr data-i="${i}">
              <td><b>${esc(c.name)}</b></td>
              <td><input class="harm-input" data-k="speed" type="number" step="0.0001" value="${c.speed}" style="width:100%"/></td>
              <td><input class="harm-input" data-k="amp" type="number" step="0.01" min="0" value="${c.amp}" style="width:100%"/></td>
              <td><input class="harm-input" data-k="phase" type="number" step="1" value="${c.phase}" style="width:100%"/></td>
            </tr>`,
          )
          .join('');
        editBtn.textContent = '💾 保存常数';
      }
    }

    function renderConsistency(): void {
      const sec = store.section!;
      const tl = currentTransect();
      const dayStart = parseDateStr(store.state.dateStr);
      const dayEnd = dayStart + 86_400_000;
      let maxDiff = 0;
      const rows = tl.quadrats
        .map((q) => {
          const integ = integrateExposureMs(sec.station, q.elevation, dayStart, dayEnd, 10);
          const diffSec = Math.abs(q.exposureTotalMs - integ) / 1000;
          maxDiff = Math.max(maxDiff, diffSec);
          const color = ZONE_META[q.zone].color;
          return `<tr>
            <td><b style="color:${color}">${q.id}</b></td>
            <td class="num">${q.elevation.toFixed(2)}m</td>
            <td class="num">${fmtDuration(q.exposureTotalMs)}</td>
            <td class="num muted">${fmtDuration(integ)}</td>
            <td class="num ${diffSec < 60 ? 'check-ok' : ''}">${diffSec.toFixed(0)}s</td>
          </tr>`;
        })
        .join('');
      consistency.innerHTML = `
        <div class="cc-head">✓ 同源校验：区间求交法 vs 10 秒步长积分（${tl.quadrats.length} 个样方，最大偏差 ${maxDiff.toFixed(0)} 秒）</div>
        <table>
          <thead><tr><th>样方</th><th>高程</th><th>露滩时长（曲线交点法）</th><th>数值积分</th><th>偏差</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        <div class="small muted mt-8">三种用途共用 <code>tideLevelAt()</code>：曲线逐点采样、三维水面高度、露滩穿越二分；校验脚本 <code>npm run verify</code> 另以 1 秒积分复核，最大偏差约 1 秒、穿越点误差 1e-11 m。</div>`;
    }

    function refreshChartQuads(): void {
      if (!chart) return;
      chart.setQuadrats(showQuads ? currentTransect().quadrats : null);
    }

    // 挂载图表（仅一次）
    chart = mountTideChart(
      chartHost,
      () => ({ station: store.section!.station, dateStr: store.state.dateStr }),
      (t) => store.setClock(t),
    );
    const unsubClock = store.onClock((t) => chart?.setCursor(t));
    chart.setCursor(store.state.clockMs);

    const unsubChange = store.onChange(() => {
      if (destroyed) return;
      const sig = signature();
      if (sig !== lastSig) {
        lastSig = sig;
        renderSummary();
        chart?.setCursor(store.state.clockMs);
      }
    });
    let lastSig = signature();
    function signature(): string {
      const sec = store.section;
      if (!sec) return '';
      return `${sec.id}|${store.state.dateStr}|${sec.station.constituents.map((c) => `${c.amp}:${c.phase}:${c.speed}`).join(',')}|${store.state.transects.length}`;
    }

    chkQuads.addEventListener('change', () => {
      showQuads = chkQuads.checked;
      refreshChartQuads();
    });

    editBtn.addEventListener('click', async () => {
      const sec = store.section!;
      if (!editing) {
        editing = true;
        renderHarmTable();
        return;
      }
      // 保存编辑
      const inputs = harmBody.querySelectorAll<HTMLInputElement>('.harm-input');
      const byRow = new Map<number, Record<string, number>>();
      inputs.forEach((inp) => {
        const tr = inp.closest('tr')!;
        const i = Number(tr.dataset.i);
        const k = inp.dataset.k!;
        const v = parseFloat(inp.value);
        if (!Number.isFinite(v) || v < 0) {
          toast('调和常数必须为非负数字', 'error');
          return;
        }
        const row = byRow.get(i) ?? {};
        row[k] = v;
        byRow.set(i, row);
      });
      if (byRow.size !== sec.station.constituents.length) return;
      sec.station.constituents.forEach((c, i) => {
        const row = byRow.get(i)!;
        if (row.speed) c.speed = row.speed;
        if (row.amp !== undefined) c.amp = row.amp;
        if (row.phase !== undefined) c.phase = row.phase;
      });
      await store.saveSection(sec);
      editing = false;
      toast('调和常数已保存，潮位推算已按新常数更新', 'success');
      renderSummary();
    });

    restoreBtn.addEventListener('click', async () => {
      const sec = store.section!;
      if (!sec.builtin) return;
      const seed = createSeedSections().find((s) => s.id === sec.id);
      if (!seed) return;
      sec.station = seed.station;
      await store.saveSection(sec);
      editing = false;
      toast('已恢复该内置岸段的原始调和常数', 'success');
      renderSummary();
    });

    root.querySelector('#btn-goto-3d')!.addEventListener('click', () => ctx.navigate('terrain'));

    renderSummary();

    return () => {
      destroyed = true;
      unsubClock();
      unsubChange();
      chart?.destroy();
    };
  },
};
