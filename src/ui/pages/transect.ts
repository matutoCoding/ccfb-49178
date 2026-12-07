/** 样带布设页：高/低潮线自动识别、系统布点、平面图标点、地形剖面、逐样方露滩时长、方案保存。 */
import type { PageContext, PageModule } from '../page-context';
import { el, esc, toast } from '../dom';
import { buildTransect, bestSampleTime, type BuildTransectOptions } from '../../core/transect';
import { tideLevelAt, fmtHM, fmtDuration, DAY_MS } from '../../core/tide';
import { contourSegments, findProfileCrossings, heightAt, SEDIMENT_META, ZONE_META } from '../../core/terrain';
import type { TransectLayout } from '../../core/types';

const PLAN_W = 980;

export const transectPage: PageModule = {
  mount(root: HTMLElement, ctx: PageContext): () => void {
    const store = ctx.store;
    const sec0 = store.section!;
    const saved0 = store.savedTransect;
    type TransectDraft = Required<
      Pick<BuildTransectOptions, 'alongPos' | 'quadratCount' | 'placement' | 'areaM2'>
    >;
    const draft: TransectDraft = {
      alongPos: saved0?.alongPos ?? sec0.defaultPlan.alongPos,
      quadratCount: saved0?.quadratCount ?? sec0.defaultPlan.quadratCount,
      placement: saved0?.placement ?? sec0.defaultPlan.placement,
      areaM2: saved0?.quadratAreaM2 ?? sec0.defaultPlan.areaM2,
    };

    let layout: TransectLayout = buildTransect(sec0, store.state.dateStr, draft);
    let destroyed = false;
    let dynQueued = false;
    let dynRaf = 0;

    root.innerHTML = `
      <div class="page-head">
        <div>
          <h2>📏 样带布设与露滩时间</h2>
          <div class="sub">沿固定沿岸位置从当日高潮线到低潮线自动系统布点；每个样方的全天/作业窗口露滩时长由潮汐引擎逐穿越点精确计算，与潮汐曲线完全同源。点击平面图可调整样带位置，点击表格行可定位最佳采样时刻。</div>
        </div>
        <div class="head-actions">
          <span id="save-status" class="pill-info"></span>
          <button class="btn" id="btn-save-3d">🌊 保存并在三维查看</button>
          <button class="btn btn-primary" id="btn-save">💾 保存样带方案</button>
        </div>
      </div>

      <div class="transect-layout">
        <div>
          <div class="card">
            <div class="card-title">样带平面图（底质 + 高/低潮线 + 样方）
              <span class="title-actions small muted">点击图面设置样带沿岸位置</span>
            </div>
            <div class="plan-canvas-wrap">
              <canvas class="plan-canvas" id="plan-canvas"></canvas>
              <div class="plan-hint" id="plan-hint"></div>
            </div>
          </div>
          <div class="card">
            <div class="card-title">样带地形剖面与潮位</div>
            <div id="profile-box"></div>
          </div>
        </div>

        <div>
          <div class="card">
            <div class="card-title">布设参数</div>
            <div class="field">
              <label>样带沿岸位置 x = <b id="cfg-along-val"></b> m（岸段总长 <span id="cfg-length"></span> m）</label>
              <div class="flex">
                <input type="range" id="cfg-along" min="0" max="100" step="5" style="flex:1"/>
                <button class="btn btn-sm" id="cfg-along-default">默认</button>
              </div>
            </div>
            <div class="field">
              <label>样方数量：<b id="cfg-count-val"></b> 个</label>
              <input type="range" id="cfg-count" min="5" max="15" step="1"/>
            </div>
            <div class="field">
              <label>布点方式</label>
              <div class="seg-control" id="cfg-placement">
                <button data-p="distance">等距布点</button>
                <button data-p="elevation">等高程布点</button>
              </div>
            </div>
            <div class="field">
              <label>样方面积</label>
              <select id="cfg-area">
                <option value="0.25">0.25 m²（0.5 m × 0.5 m）</option>
                <option value="1">1 m²（1 m × 1 m）</option>
                <option value="4">4 m²（2 m × 2 m）</option>
              </select>
            </div>
            <div class="divider"></div>
            <div id="summary-box"></div>
            <div id="warn-box"></div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-title">样方清单与露滩时长（${''}<span id="quad-count"></span>）</div>
        <div class="table-wrap">
          <table class="data-table quadrat-table">
            <thead><tr>
              <th>样方</th><th class="num">沿岸 x(m)</th><th class="num">向海 z(m)</th><th class="num">高程(m)</th>
              <th>底质</th><th>潮区</th><th class="num">距高潮线(m)</th>
              <th>全天露滩</th><th style="min-width:150px">两小时窗口露滩</th><th>作业判定</th>
            </tr></thead>
            <tbody id="quad-body"></tbody>
          </table>
        </div>
      </div>`;

    const planCanvas = root.querySelector('#plan-canvas') as HTMLCanvasElement;
    const profileBox = root.querySelector('#profile-box') as HTMLElement;
    const quadBody = root.querySelector('#quad-body') as HTMLElement;
    const quadCount = root.querySelector('#quad-count') as HTMLElement;
    const summaryBox = root.querySelector('#summary-box') as HTMLElement;
    const warnBox = root.querySelector('#warn-box') as HTMLElement;
    const saveStatus = root.querySelector('#save-status') as HTMLElement;
    const planHint = root.querySelector('#plan-hint') as HTMLElement;
    const cfgAlong = root.querySelector('#cfg-along') as HTMLInputElement;
    const cfgAlongVal = root.querySelector('#cfg-along-val') as HTMLElement;
    const cfgCount = root.querySelector('#cfg-count') as HTMLInputElement;
    const cfgCountVal = root.querySelector('#cfg-count-val') as HTMLElement;
    const cfgArea = root.querySelector('#cfg-area') as HTMLSelectElement;
    const cfgLength = root.querySelector('#cfg-length') as HTMLElement;

    const baseCanvas = document.createElement('canvas');
    const baseCtx = baseCanvas.getContext('2d')!;
    const planCtx = planCanvas.getContext('2d')!;

    function planSize(): { W: number; H: number } {
      const g = store.section!.grid;
      const W = PLAN_W;
      const H = Math.max(280, Math.min(640, Math.round((W * g.width) / g.length)));
      return { W, H };
    }

    function drawBase(): void {
      const sec = store.section!;
      const g = sec.grid;
      const { W, H } = planSize();
      planCanvas.width = W;
      planCanvas.height = H;
      baseCanvas.width = W;
      baseCanvas.height = H;
      const px = (x: number) => (x / g.length) * W;
      const py = (z: number) => (z / g.width) * H;

      // 底质着色 + 高程明暗
      const minH = Math.min(...g.heights);
      const maxH = Math.max(...g.heights);
      const cw = W / g.nx;
      const ch = H / g.nz;
      const rgb = (hex: string, shade: number): string => {
        const n = parseInt(hex.slice(1), 16);
        const r = Math.min(255, Math.round(((n >> 16) & 255) * shade));
        const gg = Math.min(255, Math.round(((n >> 8) & 255) * shade));
        const b = Math.min(255, Math.round((n & 255) * shade));
        return `rgb(${r},${gg},${b})`;
      };
      for (let j = 0; j < g.nz; j++) {
        for (let i = 0; i < g.nx; i++) {
          const idx = j * g.nx + i;
          const hn = (g.heights[idx] - minH) / Math.max(0.01, maxH - minH);
          baseCtx.fillStyle = rgb(SEDIMENT_META[g.sediment[idx]].color, 0.8 + hn * 0.32);
          baseCtx.fillRect(i * cw, j * ch, cw + 0.7, ch + 0.7);
        }
      }

      // 高/低潮线
      const drawContourPath = (level: number, color: string, dash: number[]) => {
        const segs = contourSegments(g, level);
        baseCtx.save();
        baseCtx.strokeStyle = color;
        baseCtx.lineWidth = 2.4;
        baseCtx.setLineDash(dash);
        baseCtx.beginPath();
        for (const s of segs) {
          baseCtx.moveTo(px(s.x1), py(s.z1));
          baseCtx.lineTo(px(s.x2), py(s.z2));
        }
        baseCtx.stroke();
        baseCtx.restore();
        return segs;
      };
      const hiSegs = drawContourPath(layout.highLevel, '#e8833a', [9, 5]);
      const loSegs = drawContourPath(layout.lowLevel, '#1f7fd1', [9, 5]);
      const labelSeg = (segs: Array<{ x1: number; z1: number; x2: number; z2: number }>, text: string, color: string, yOff: number) => {
        if (segs.length === 0) return;
        const s = segs[Math.floor(segs.length / 2)];
        const mx = px((s.x1 + s.x2) / 2);
        const my = py((s.z1 + s.z2) / 2) + yOff;
        baseCtx.font = 'bold 15px "Microsoft YaHei", sans-serif';
        const w = baseCtx.measureText(text).width + 14;
        baseCtx.fillStyle = 'rgba(255,255,255,0.92)';
        baseCtx.fillRect(mx - w / 2, my - 12, w, 22);
        baseCtx.fillStyle = color;
        baseCtx.textAlign = 'center';
        baseCtx.textBaseline = 'middle';
        baseCtx.fillText(text, mx, my);
      };
      labelSeg(hiSegs, `高潮线 ${layout.highLevel.toFixed(2)}m`, '#c2611f', -12);
      labelSeg(loSegs, `低潮线 ${layout.lowLevel.toFixed(2)}m`, '#1f5fa8', 16);

      // 样带线（深色描边 + 白色主线）
      baseCtx.lineCap = 'round';
      baseCtx.strokeStyle = 'rgba(10,44,66,0.55)';
      baseCtx.lineWidth = 6;
      baseCtx.beginPath();
      baseCtx.moveTo(px(layout.alongPos), py(layout.highCross));
      baseCtx.lineTo(px(layout.alongPos), py(layout.lowCross));
      baseCtx.stroke();
      baseCtx.strokeStyle = '#ffffff';
      baseCtx.lineWidth = 2.6;
      baseCtx.beginPath();
      baseCtx.moveTo(px(layout.alongPos), py(layout.highCross));
      baseCtx.lineTo(px(layout.alongPos), py(layout.lowCross));
      baseCtx.stroke();

      // 样方点
      for (const q of layout.quadrats) {
        const x = px(q.alongPos);
        const y = py(q.crossPos);
        const color = ZONE_META[q.zone].color;
        baseCtx.beginPath();
        baseCtx.arc(x, y, 7.5, 0, Math.PI * 2);
        baseCtx.fillStyle = color;
        baseCtx.fill();
        baseCtx.lineWidth = 2.2;
        baseCtx.strokeStyle = '#fff';
        baseCtx.stroke();
        baseCtx.font = 'bold 12px "Microsoft YaHei", sans-serif';
        baseCtx.fillStyle = '#0c2f47';
        baseCtx.textAlign = 'left';
        baseCtx.textBaseline = 'middle';
        baseCtx.fillText(q.id, x + 10, y - 9);
      }

      // 方位标注
      baseCtx.font = 'bold 14px "Microsoft YaHei", sans-serif';
      baseCtx.fillStyle = 'rgba(10,44,66,0.75)';
      baseCtx.textAlign = 'left';
      baseCtx.fillText('陆侧 z=0', 10, 18);
      baseCtx.fillText(`海侧 z=${g.width}m`, 10, H - 10);
      planHint.textContent = `x=${layout.alongPos.toFixed(0)}m · ${layout.quadratCount} 样方`;
    }

    function drawDynamic(): void {
      if (destroyed) return;
      const sec = store.section!;
      const g = sec.grid;
      const { W, H } = planSize();
      planCtx.clearRect(0, 0, W, H);
      planCtx.drawImage(baseCanvas, 0, 0, W, H);
      const px = (x: number) => (x / g.length) * W;
      const py = (z: number) => (z / g.width) * H;
      const level = tideLevelAt(sec.station, store.state.clockMs);

      // 当前潮位岸线（青色）
      const segs = contourSegments(g, level);
      planCtx.save();
      planCtx.strokeStyle = 'rgba(56,225,255,0.95)';
      planCtx.lineWidth = 2;
      planCtx.beginPath();
      for (const s of segs) {
        planCtx.moveTo(px(s.x1), py(s.z1));
        planCtx.lineTo(px(s.x2), py(s.z2));
      }
      planCtx.stroke();
      planCtx.restore();

      // 当前水面与样带剖面的交点（菱形）
      const crosses = findProfileCrossings(g, layout.alongPos, level, 1);
      for (const z of crosses) {
        if (z < layout.highCross - 5 || z > layout.lowCross + 5) continue;
        const x = px(layout.alongPos);
        const y = py(z);
        planCtx.save();
        planCtx.translate(x, y);
        planCtx.rotate(Math.PI / 4);
        planCtx.fillStyle = '#38e1ff';
        planCtx.strokeStyle = '#06304a';
        planCtx.lineWidth = 1.6;
        planCtx.fillRect(-5, -5, 10, 10);
        planCtx.strokeRect(-5, -5, 10, 10);
        planCtx.restore();
      }

      // 时刻标签
      planCtx.font = 'bold 14px Consolas, monospace';
      const txt = `${fmtHM(store.state.clockMs)}  潮位 ${level >= 0 ? '+' : ''}${level.toFixed(2)}m`;
      const w = planCtx.measureText(txt).width + 18;
      planCtx.fillStyle = 'rgba(6,48,74,0.85)';
      planCtx.fillRect(W - w - 10, 10, w, 26);
      planCtx.fillStyle = '#bff3ff';
      planCtx.textAlign = 'center';
      planCtx.textBaseline = 'middle';
      planCtx.fillText(txt, W - w / 2 - 10, 24);

      // 同步剖面潮位线
      const tideLine = profileBox.querySelector<SVGLineElement>('#prof-tide-line');
      if (tideLine) {
        const y = profileY(level);
        tideLine.setAttribute('y1', String(y));
        tideLine.setAttribute('y2', String(y));
      }
    }

    const scheduleDynamic = (): void => {
      if (dynQueued) return;
      dynQueued = true;
      dynRaf = requestAnimationFrame(() => {
        dynQueued = false;
        drawDynamic();
      });
    };

    /* ---------------- 剖面图 ---------------- */
    const PF = { W: 920, H: 300, l: 56, r: 20, t: 18, b: 42 };
    let yMin = -3;
    let yMax = 4;
    const profileX = (z: number) => PF.l + (z / store.section!.grid.width) * (PF.W - PF.l - PF.r);
    const profileY = (h: number) => PF.t + ((yMax - h) / (yMax - yMin)) * (PF.H - PF.t - PF.b);

    function renderProfile(): void {
      const sec = store.section!;
      const g = sec.grid;
      const prof: Array<{ z: number; h: number }> = [];
      for (let z = 0; z <= g.width; z += 2) prof.push({ z, h: heightAt(g, layout.alongPos, z) });
      yMin = Math.min(...prof.map((p) => p.h), layout.lowLevel) - 0.5;
      yMax = Math.max(...prof.map((p) => p.h), layout.highLevel) + 0.5;

      let grid = '';
      for (let i = 0; i <= 6; i++) {
        const lv = yMin + ((yMax - yMin) * i) / 6;
        const y = profileY(lv);
        grid += `<line x1="${PF.l}" y1="${y}" x2="${PF.W - PF.r}" y2="${y}" class="tc-grid"/>`;
        grid += `<text x="${PF.l - 8}" y="${y + 4}" class="tc-axis-text" text-anchor="end">${lv.toFixed(1)}</text>`;
      }
      for (let z = 0; z <= g.width; z += 40) {
        const x = profileX(z);
        grid += `<text x="${x}" y="${PF.H - 16}" class="tc-axis-text" text-anchor="middle">${z}</text>`;
      }
      const lineD = prof.map((p, i) => `${i === 0 ? 'M' : 'L'}${profileX(p.z).toFixed(1)},${profileY(p.h).toFixed(1)}`).join(' ');
      const areaD = `${lineD} L${profileX(g.width)},${profileY(yMin)} L${profileX(0)},${profileY(yMin)} Z`;

      const qDots = layout.quadrats
        .map((q) => {
          const c = ZONE_META[q.zone].color;
          return `<circle cx="${profileX(q.crossPos).toFixed(1)}" cy="${profileY(q.elevation).toFixed(1)}" r="6" fill="${c}" stroke="#fff" stroke-width="2">
            <title>${q.id}｜z=${q.crossPos.toFixed(1)}m｜h=${q.elevation.toFixed(2)}m｜${q.zoneLabel}｜全天露滩 ${fmtDuration(q.exposureTotalMs)}</title>
          </circle>`;
        })
        .join('');

      profileBox.innerHTML = `
        <svg viewBox="0 0 ${PF.W} ${PF.H}" class="profile-svg" role="img">
          <defs><linearGradient id="profFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#c9b189" stop-opacity="0.85"/>
            <stop offset="100%" stop-color="#c9b189" stop-opacity="0.25"/>
          </linearGradient></defs>
          ${grid}
          <text x="${PF.l - 44}" y="${PF.t - 4}" class="tc-axis-title">高程 m</text>
          <text x="${PF.W - PF.r}" y="${PF.H - 2}" class="tc-axis-text" text-anchor="end">向海距离 z (m)</text>
          <path d="${areaD}" fill="url(#profFill)"/>
          <path d="${lineD}" fill="none" stroke="#8a7a5f" stroke-width="2.2"/>
          <line x1="${PF.l}" y1="${profileY(layout.highLevel)}" x2="${PF.W - PF.r}" y2="${profileY(layout.highLevel)}" stroke="#e8833a" stroke-width="1.8" stroke-dasharray="8 4"/>
          <text x="${PF.W - PF.r - 4}" y="${profileY(layout.highLevel) - 5}" text-anchor="end" class="tc-ext-label" fill="#c2611f">高潮线 ${layout.highLevel.toFixed(2)}</text>
          <line x1="${PF.l}" y1="${profileY(layout.lowLevel)}" x2="${PF.W - PF.r}" y2="${profileY(layout.lowLevel)}" stroke="#2f7fd1" stroke-width="1.8" stroke-dasharray="8 4"/>
          <text x="${PF.W - PF.r - 4}" y="${profileY(layout.lowLevel) + 16}" text-anchor="end" class="tc-ext-label" fill="#1f5fa8">低潮线 ${layout.lowLevel.toFixed(2)}</text>
          <line id="prof-tide-line" x1="${PF.l}" y1="${profileY(tideLevelAt(store.section!.station, store.state.clockMs))}" x2="${PF.W - PF.r}" y2="${profileY(tideLevelAt(store.section!.station, store.state.clockMs))}" stroke="#38e1ff" stroke-width="2"/>
          ${qDots}
        </svg>`;
    }

    /* ---------------- 表格与摘要 ---------------- */
    function renderTable(): void {
      quadCount.textContent = `共 ${layout.quadrats.length} 个样方`;
      quadBody.innerHTML = layout.quadrats
        .map((q) => {
          const pct = Math.min(100, (q.exposureWindowMs / DAY_MS) * 100);
          const badge = q.accessibleWholeWindow
            ? '<span class="badge badge-mid">全程可作业</span>'
            : '<span class="badge badge-high">需择时</span>';
          return `<tr data-qid="${q.id}" style="cursor:pointer" title="点击定位到 ${q.id} 最佳采样时刻">
            <td><b style="color:${ZONE_META[q.zone].color}">${q.id}</b></td>
            <td class="num">${q.alongPos.toFixed(0)}</td>
            <td class="num">${q.crossPos.toFixed(1)}</td>
            <td class="num">${q.elevation.toFixed(2)}</td>
            <td><span class="tag tag-sediment" style="background:${SEDIMENT_META[q.sediment].color}">${SEDIMENT_META[q.sediment].label}</span></td>
            <td><span class="badge badge-${q.zone === 'high' ? 'high' : q.zone === 'mid' ? 'mid' : 'low'}">${q.zoneLabel}</span></td>
            <td class="num">${q.distanceFromHighM.toFixed(1)}</td>
            <td class="num">${fmtDuration(q.exposureTotalMs)}</td>
            <td><div class="flex" style="gap:8px"><div class="expo-bar" style="flex:1"><span style="width:${pct.toFixed(0)}%"></span></div><span class="mono small" style="min-width:64px;text-align:right">${fmtDuration(q.exposureWindowMs)}</span></div></td>
            <td>${badge}</td>
          </tr>`;
        })
        .join('');
      quadBody.querySelectorAll('tr').forEach((tr) => {
        tr.addEventListener('click', () => {
          const q = layout.quadrats.find((qq) => qq.id === tr.dataset.qid);
          if (!q) return;
          const t = bestSampleTime(q) ?? layout.lowTideTime;
          store.setClock(t);
          toast(`${q.id} 最佳采样时刻约 ${fmtHM(t)}（窗口内露滩 ${fmtDuration(q.exposureWindowMs)}）`, 'info');
        });
      });
    }

    function renderSummary(): void {
      summaryBox.innerHTML = `
        <div class="readout-row"><span>调查日期</span><b>${layout.dateStr}</b></div>
        <div class="readout-row"><span>高潮线 / 潮位</span><b style="color:#c2611f">z=${layout.highCross.toFixed(1)}m / ${layout.highLevel.toFixed(2)}m</b></div>
        <div class="readout-row"><span>低潮线 / 潮位</span><b style="color:#1f5fa8">z=${layout.lowCross.toFixed(1)}m / ${layout.lowLevel.toFixed(2)}m</b></div>
        <div class="readout-row"><span>样带长度（沿线弧长近似）</span><b>${(layout.lowCross - layout.highCross).toFixed(1)} m</b></div>
        <div class="readout-row"><span>作业窗口</span><b>${fmtHM(layout.windowStart)}–${fmtHM(layout.windowEnd)}</b></div>
        <div class="readout-row"><span>样方面积合计</span><b>${(layout.quadratCount * layout.quadratAreaM2).toFixed(2)} m²</b></div>`;
      warnBox.innerHTML = layout.warnings.length
        ? `<div style="background:var(--warn-bg);border:1px solid var(--warn-line);border-radius:9px;padding:9px 12px;margin-top:12px;font-size:12.5px;color:#8a5410">
            <b>布设提示</b><ul style="margin:6px 0 0;padding-left:18px">${layout.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>`
        : '<div class="small muted mt-12">布设参数合理，高/低潮线交点完整。</div>';
      const saved = store.savedTransect;
      const isSaved =
        saved &&
        saved.id === layout.id &&
        saved.alongPos === layout.alongPos &&
        saved.quadratCount === layout.quadratCount &&
        saved.placement === layout.placement &&
        saved.quadratAreaM2 === layout.quadratAreaM2;
      saveStatus.textContent = isSaved ? '✓ 当前方案已保存' : '● 当前为预览参数，尚未保存';
      saveStatus.style.background = isSaved ? '#e2f5ec' : 'var(--warn-bg)';
      saveStatus.style.color = isSaved ? '#1e7a52' : '#8a5410';
    }

    function syncControls(): void {
      const g = store.section!.grid;
      cfgAlong.max = String(g.length);
      cfgAlong.value = String(draft.alongPos);
      cfgAlongVal.textContent = draft.alongPos.toFixed(0);
      cfgCount.value = String(draft.quadratCount);
      cfgCountVal.textContent = String(draft.quadratCount);
      cfgArea.value = String(draft.areaM2);
      cfgLength.textContent = String(g.length);
      root.querySelectorAll<HTMLButtonElement>('#cfg-placement button').forEach((b) => {
        b.classList.toggle('active', b.dataset.p === draft.placement);
      });
    }

    function renderAll(): void {
      layout = buildTransect(store.section!, store.state.dateStr, draft);
      syncControls();
      drawBase();
      renderProfile();
      renderTable();
      renderSummary();
      scheduleDynamic();
    }

    /* ---------------- 事件 ---------------- */
    cfgAlong.addEventListener('input', () => {
      draft.alongPos = Number(cfgAlong.value);
      cfgAlongVal.textContent = draft.alongPos.toFixed(0);
      renderAll();
    });
    root.querySelector('#cfg-along-default')!.addEventListener('click', () => {
      draft.alongPos = store.section!.defaultPlan.alongPos;
      renderAll();
    });
    cfgCount.addEventListener('input', () => {
      draft.quadratCount = Number(cfgCount.value);
      cfgCountVal.textContent = String(draft.quadratCount);
      renderAll();
    });
    root.querySelectorAll<HTMLButtonElement>('#cfg-placement button').forEach((b) => {
      b.addEventListener('click', () => {
        draft.placement = b.dataset.p as 'distance' | 'elevation';
        renderAll();
      });
    });
    cfgArea.addEventListener('change', () => {
      draft.areaM2 = Number(cfgArea.value);
      renderAll();
    });

    planCanvas.addEventListener('pointerdown', (e) => {
      const rect = planCanvas.getBoundingClientRect();
      const { W } = planSize();
      const localX = ((e.clientX - rect.left) / rect.width) * W;
      const xM = Math.min(store.section!.grid.length, Math.max(0, (localX / W) * store.section!.grid.length));
      draft.alongPos = Math.round(xM / 5) * 5;
      renderAll();
    });

    async function saveAndGo(go3d: boolean): Promise<void> {
      const tl = buildTransect(store.section!, store.state.dateStr, draft);
      await store.saveTransect(tl);
      toast(`样带方案已保存：${tl.quadratCount} 个样方`, 'success');
      if (go3d) ctx.navigate('terrain');
      else renderAll();
    }
    root.querySelector('#btn-save')!.addEventListener('click', () => void saveAndGo(false));
    root.querySelector('#btn-save-3d')!.addEventListener('click', () => void saveAndGo(true));

    const unsubClock = store.onClock(() => scheduleDynamic());
    let lastCtxSig = `${store.state.sectionId}|${store.state.dateStr}`;
    const unsubChange = store.onChange(() => {
      if (destroyed) return;
      const sig = `${store.state.sectionId}|${store.state.dateStr}`;
      if (sig !== lastCtxSig) {
        lastCtxSig = sig;
        const t = store.savedTransect;
        const dp = store.section!.defaultPlan;
        draft.alongPos = t?.alongPos ?? dp.alongPos;
        draft.quadratCount = t?.quadratCount ?? dp.quadratCount;
        draft.placement = t?.placement ?? dp.placement;
        draft.areaM2 = t?.quadratAreaM2 ?? dp.areaM2;
        renderAll();
      }
    });

    renderAll();

    return () => {
      destroyed = true;
      cancelAnimationFrame(dynRaf);
      unsubClock();
      unsubChange();
    };
  },
};
