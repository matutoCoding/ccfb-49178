/** 三维地形页：Three.js 渲染地形/潮水/精确岸线/样带叠加，时间轴与播放联动共享时钟。 */
import type { PageContext, PageModule } from '../page-context';
import { el, esc, toast } from '../dom';
import { TerrainViewer, VERTICAL_EXAGGERATION, type ColorMode } from '../../three/TerrainViewer';
import { tideLevelAt, fmtHM } from '../../core/tide';
import { exposedAreaM2, SEDIMENT_META } from '../../core/terrain';
import type { RouteId } from '../store';

export const terrainPage: PageModule = {
  mount(root: HTMLElement, ctx: PageContext): () => void {
    const store = ctx.store;
    root.innerHTML = `
      <div class="page-head">
        <div>
          <h2>🌊 三维地形与露滩范围</h2>
          <div class="sub">任意时刻查看露滩范围：水面高度严格等于潮汐推算值（垂直夸张 ${VERTICAL_EXAGGERATION}× 仅用于显示），金色线为同一潮位提取的精确岸线。鼠标左键旋转、滚轮缩放、右键平移。</div>
        </div>
        <div class="head-actions">
          <button class="btn" id="btn-reset-cam">🎯 复位视角</button>
          <button class="btn btn-primary" id="btn-go-transect">📏 布设样带</button>
        </div>
      </div>
      <div class="terrain-layout">
        <div class="card viewer-card" id="viewer-card">
          <div id="viewer-host" style="position:absolute;inset:0"></div>
          <div class="viewer-overlay-tl">
            <div class="viewer-chip"><span id="ov-section" style="font-weight:700"></span></div>
            <div class="viewer-chip">🕐 <b id="ov-time" class="mono">--:--</b>　潮位 <b id="ov-level" class="mono" style="color:#0a5a7e">-- m</b></div>
            <div class="viewer-chip">🏖️ 露滩面积 <b id="ov-area" class="mono" style="color:#177a5b">-- ha</b>（<span id="ov-pct">--</span>）</div>
          </div>
          <div class="viewer-overlay-tr">
            <button class="btn btn-sm" id="btn-jump-high" title="跳到当日最高潮">⬆ 高潮</button>
            <button class="btn btn-sm" id="btn-jump-low" title="跳到当日最低潮">⬇ 低潮</button>
          </div>
          <div class="viewer-legend" id="viewer-legend"></div>
          <div class="time-dock">
            <button class="td-btn" id="btn-play" title="播放/暂停">▶</button>
            <span class="td-time" id="dock-time">--:--</span>
            <input type="range" id="time-range" min="0" max="1439" step="1" value="0" aria-label="当日时刻"/>
            <select id="speed-select" title="播放速度">
              <option value="10">10 分/秒</option>
              <option value="30" selected>30 分/秒</option>
              <option value="60">1 时/秒</option>
              <option value="120">2 时/秒</option>
            </select>
            <button class="td-btn secondary" id="btn-step-back" title="后退 10 分钟">−10m</button>
            <button class="td-btn secondary" id="btn-step-fwd" title="前进 10 分钟">+10m</button>
          </div>
        </div>

        <div class="control-panel">
          <div class="card">
            <div class="card-title">显示控制</div>
            <div class="cp-section">
              <div class="cp-label">地形着色</div>
              <div class="seg-control" id="color-seg">
                <button data-mode="sediment" class="active">底质类型</button>
                <button data-mode="elevation">高程设色</button>
              </div>
            </div>
            <div class="cp-section">
              <label class="switch-row">水面（潮汐）<span class="switch"><input type="checkbox" id="sw-water" checked/><span class="track"></span></span></label>
              <label class="switch-row">精确岸线（等值线）<span class="switch"><input type="checkbox" id="sw-contour" checked/><span class="track"></span></span></label>
              <label class="switch-row">样带与样方叠加<span class="switch"><input type="checkbox" id="sw-transect" checked/><span class="track"></span></span></label>
            </div>
            <div class="cp-section">
              <div class="cp-label">当前读数</div>
              <div class="readout-row"><span>岸段</span><b id="ro-section" style="max-width:62%;text-align:right"></b></div>
              <div class="readout-row"><span>调查日</span><b id="ro-date"></b></div>
              <div class="readout-row"><span>潮位（MSL）</span><b id="ro-level"></b></div>
              <div class="readout-row"><span>露滩面积</span><b id="ro-area"></b></div>
              <div class="readout-row"><span>露滩比例</span><b id="ro-pct"></b></div>
            </div>
            <div class="cp-section">
              <div class="cp-label">样带方案</div>
              <div id="transect-info" class="small muted"></div>
            </div>
          </div>
          <div class="card">
            <div class="card-title">操作提示</div>
            <p class="small muted" style="margin:0">
              • 左键拖动：旋转视角　• 滚轮：缩放　• 右键拖动：平移<br/>
              • 拖动底部时间轴可查看任意时刻露滩范围<br/>
              • 播放时潮水按调和曲线连续涨落，速度可选<br/>
              • 样带/样方来自「样带布设」页保存的方案
            </p>
          </div>
        </div>
      </div>`;

    const host = root.querySelector('#viewer-host') as HTMLElement;
    const ovSection = root.querySelector('#ov-section') as HTMLElement;
    const ovTime = root.querySelector('#ov-time') as HTMLElement;
    const ovLevel = root.querySelector('#ov-level') as HTMLElement;
    const ovArea = root.querySelector('#ov-area') as HTMLElement;
    const ovPct = root.querySelector('#ov-pct') as HTMLElement;
    const dockTime = root.querySelector('#dock-time') as HTMLElement;
    const timeRange = root.querySelector('#time-range') as HTMLInputElement;
    const btnPlay = root.querySelector('#btn-play') as HTMLButtonElement;
    const speedSelect = root.querySelector('#speed-select') as HTMLSelectElement;
    const legend = root.querySelector('#viewer-legend') as HTMLElement;
    const roSection = root.querySelector('#ro-section') as HTMLElement;
    const roDate = root.querySelector('#ro-date') as HTMLElement;
    const roLevel = root.querySelector('#ro-level') as HTMLElement;
    const roArea = root.querySelector('#ro-area') as HTMLElement;
    const roPct = root.querySelector('#ro-pct') as HTMLElement;
    const transectInfo = root.querySelector('#transect-info') as HTMLElement;

    let viewer: TerrainViewer | null = null;
    let currentSectionId = '';
    let areaThrottle = 0;
    let rafUi = 0;
    let destroyed = false;

    function buildLegend(mode: ColorMode): void {
      if (mode === 'sediment') {
        legend.innerHTML =
          `<div class="lg-row" style="font-weight:700;margin-bottom:5px">底质图例</div>` +
          (Object.keys(SEDIMENT_META) as Array<keyof typeof SEDIMENT_META>)
            .map((k) => `<div class="lg-row"><span class="lg-swatch" style="background:${SEDIMENT_META[k].color}"></span>${SEDIMENT_META[k].label}</div>`)
            .join('') +
          `<div class="lg-row" style="margin-top:6px"><span class="lg-swatch" style="background:#fff3c4"></span>当前岸线</div>`;
      } else {
        legend.innerHTML = `<div class="lg-row" style="font-weight:700;margin-bottom:5px">高程设色（m，MSL）</div>
          <div class="lg-row"><span class="lg-swatch" style="background:#3f6f8e"></span>-3.6 低潮以下</div>
          <div class="lg-row"><span class="lg-swatch" style="background:#c9c08a"></span>≈ 0 平均海平面</div>
          <div class="lg-row"><span class="lg-swatch" style="background:#8d7d66"></span>+4.0 陆侧高岸</div>`;
      }
    }

    function createViewer(): void {
      const sec = store.section;
      if (!sec) return;
      currentSectionId = sec.id;
      host.innerHTML = '';
      try {
        viewer = new TerrainViewer(host, sec, () => store.state.clockMs, (msg) => {
          host.innerHTML = `<div class="viewer-error">${esc(msg)}</div>`;
        });
      } catch {
        host.innerHTML = `<div class="viewer-error">三维初始化失败：当前环境可能未启用 WebGL。请使用最新版 Chrome/Edge 并开启硬件加速。</div>`;
        viewer = null;
        return;
      }
      viewer.setColorMode(colorMode);
      viewer.setWaterVisible(swWater.checked);
      viewer.setContourVisible(swContour.checked);
      viewer.setTransectVisible(swTransect.checked);
      viewer.setTransect(store.savedTransect ?? null);
      buildLegend(colorMode);
      updateInfoStatic();
    }

    let colorMode: ColorMode = 'sediment';
    const swWater = root.querySelector('#sw-water') as HTMLInputElement;
    const swContour = root.querySelector('#sw-contour') as HTMLInputElement;
    const swTransect = root.querySelector('#sw-transect') as HTMLInputElement;

    function updateInfoStatic(): void {
      const sec = store.section!;
      ovSection.textContent = sec.name;
      roSection.textContent = sec.name;
      roDate.textContent = store.state.dateStr;
      const tl = store.savedTransect;
      if (tl) {
        transectInfo.innerHTML = `已保存 <b>${tl.quadratCount}</b> 个样方（x=${tl.alongPos.toFixed(0)}m）<br/>窗口 ${fmtHM(tl.windowStart)}–${fmtHM(tl.windowEnd)}<br/><button class="btn btn-sm btn-teal mt-8" id="btn-save-go">前往样带页调整</button>`;
        (transectInfo.querySelector('#btn-save-go') as HTMLElement)?.addEventListener('click', () => ctx.navigate('transect' as RouteId));
      } else {
        transectInfo.innerHTML = `当前日期尚无保存的样带方案。<br/><button class="btn btn-sm btn-primary mt-8" id="btn-create-tl">自动布设样带</button>`;
        (transectInfo.querySelector('#btn-create-tl') as HTMLElement)?.addEventListener('click', () => ctx.navigate('transect' as RouteId));
      }
    }

    function updateReadouts(tMs: number, forceArea = false): void {
      const sec = store.section;
      if (!sec) return;
      const level = tideLevelAt(sec.station, tMs);
      const hm = fmtHM(tMs);
      ovTime.textContent = hm;
      dockTime.textContent = hm;
      ovLevel.textContent = `${level >= 0 ? '+' : ''}${level.toFixed(2)} m`;
      roLevel.textContent = `${level >= 0 ? '+' : ''}${level.toFixed(2)} m`;
      const mins = Math.round((tMs - store.dayStart) / 60000);
      if (document.activeElement !== timeRange) timeRange.value = String(Math.max(0, Math.min(1439, mins)));
      btnPlay.textContent = store.state.playing ? '⏸' : '▶';

      const now = performance.now();
      if (forceArea || now - areaThrottle > 250) {
        areaThrottle = now;
        const area = exposedAreaM2(sec.grid, level);
        const total = sec.grid.length * sec.grid.width;
        ovArea.textContent = `${(area / 10000).toFixed(2)} ha`;
        roArea.textContent = `${area.toLocaleString('zh-CN')} m²`;
        const pct = (area / total) * 100;
        ovPct.textContent = `${pct.toFixed(1)}%`;
        roPct.textContent = `${pct.toFixed(1)}%`;
      }
    }

    const unsubClock = store.onClock((t) => updateReadouts(t));
    // 仅在岸段或样带方案变化时重建三维叠加；时钟高频变更只刷新读数
    let structSig = '';
    const unsubChange = store.onChange(() => {
      if (destroyed) return;
      const sig = `${store.state.sectionId}|${store.savedTransect?.id ?? '-'}|${store.savedTransect?.createdAt ?? 0}`;
      if (sig === structSig) return;
      structSig = sig;
      if (store.state.sectionId !== currentSectionId) {
        viewer?.dispose();
        viewer = null;
        createViewer();
      } else {
        updateInfoStatic();
        viewer?.setTransect(store.savedTransect ?? null);
      }
      updateReadouts(store.state.clockMs, true);
    });

    // 控件事件
    btnPlay.addEventListener('click', () => store.togglePlay());
    speedSelect.addEventListener('change', () => store.setSpeed(Number(speedSelect.value)));
    speedSelect.value = String(store.state.speedMinPerSec);
    timeRange.addEventListener('input', () => {
      const t = store.dayStart + Number(timeRange.value) * 60000;
      store.setClock(t);
      updateReadouts(t, true);
    });
    const step = (mins: number) => store.setClock(store.state.clockMs + mins * 60000);
    root.querySelector('#btn-step-back')!.addEventListener('click', () => step(-10));
    root.querySelector('#btn-step-fwd')!.addEventListener('click', () => step(10));
    root.querySelector('#btn-jump-high')!.addEventListener('click', () => store.seekToExtreme('high'));
    root.querySelector('#btn-jump-low')!.addEventListener('click', () => store.seekToExtreme('low'));
    root.querySelector('#btn-reset-cam')!.addEventListener('click', () => viewer?.resetView());
    root.querySelector('#btn-go-transect')!.addEventListener('click', () => ctx.navigate('transect' as RouteId));

    root.querySelectorAll<HTMLButtonElement>('#color-seg button').forEach((b) => {
      b.addEventListener('click', () => {
        root.querySelectorAll('#color-seg button').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        colorMode = (b.dataset.mode as ColorMode) ?? 'sediment';
        viewer?.setColorMode(colorMode);
        buildLegend(colorMode);
      });
    });
    swWater.addEventListener('change', () => viewer?.setWaterVisible(swWater.checked));
    swContour.addEventListener('change', () => viewer?.setContourVisible(swContour.checked));
    swTransect.addEventListener('change', () => viewer?.setTransectVisible(swTransect.checked));

    // 先创建查看器，再启动播放（togglePlay 会触发 change 回调同步状态）
    createViewer();
    updateReadouts(store.state.clockMs, true);
    if (!store.state.playing) store.togglePlay();

    // 兜底 UI 刷新（即使时钟未触发）
    const uiTick = () => {
      if (destroyed) return;
      updateReadouts(store.state.clockMs);
      rafUi = requestAnimationFrame(uiTick);
    };
    rafUi = requestAnimationFrame(uiTick);

    return () => {
      destroyed = true;
      cancelAnimationFrame(rafUi);
      unsubClock();
      unsubChange();
      viewer?.dispose();
      viewer = null;
    };
  },
};
