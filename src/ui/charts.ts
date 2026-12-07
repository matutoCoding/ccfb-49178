/** SVG 图表：交互式潮汐过程曲线（光标/拖动Seek/极值标注/样方高程线）与统计柱状图。 */
import {
  tideCurve,
  dayTideSummary,
  tideLevelAt,
  fmtHM,
  parseDateStr,
  DAY_MS,
} from '../core/tide';
import { ZONE_META } from '../core/terrain';
import type { Quadrat, TideStation } from '../core/types';
import { esc } from './dom';

/* ================= 潮汐曲线 ================= */

export interface TideChartController {
  setCursor: (tMs: number) => void;
  setQuadrats: (qs: Quadrat[] | null) => void;
  destroy: () => void;
}

interface ChartContext {
  station: TideStation;
  dateStr: string;
}

const VW = 960;
const VH = 380;
const M = { l: 60, r: 28, t: 28, b: 44 };
const PW = VW - M.l - M.r;
const PH = VH - M.t - M.b;

/**
 * 挂载潮汐曲线到 container。onSeek 在点击/拖动时回调时刻。
 * 结构（日期/常数/样方线）变化时内部重建 SVG，但指针监听只绑定一次。
 */
export function mountTideChart(
  container: HTMLElement,
  getCtx: () => ChartContext,
  onSeek: (tMs: number) => void,
): TideChartController {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${VW} ${VH}`);
  svg.setAttribute('class', 'tide-chart-svg');
  svg.setAttribute('role', 'img');
  container.innerHTML = '';
  container.appendChild(svg);

  let quadrats: Quadrat[] | null = null;
  let dragging = false;
  let cursorSetter: ((tMs: number) => void) | null = null;
  let seekFromPointer: ((e: PointerEvent) => void) | null = null;
  let initialCursor = 0;

  const xOf = (t: number, dayStart: number) => M.l + ((t - dayStart) / DAY_MS) * PW;
  const yOf = (level: number, yMin: number, yMax: number) =>
    M.t + ((yMax - level) / (yMax - yMin)) * PH;

  /** 依据当前上下文重建图形内容，并更新光标/Seek 闭包 */
  const build = (): void => {
    const { station, dateStr } = getCtx();
    const dayStart = parseDateStr(dateStr);
    const samples = tideCurve(station, dayStart, 5);
    const summary = dayTideSummary(station, dateStr);

    let yMin = Math.min(...samples.map((s) => s.level), summary.lowest.level);
    let yMax = Math.max(...samples.map((s) => s.level), summary.highest.level);
    if (quadrats) {
      for (const q of quadrats) {
        yMin = Math.min(yMin, q.elevation);
        yMax = Math.max(yMax, q.elevation);
      }
    }
    const pad = Math.max(0.35, (yMax - yMin) * 0.12);
    yMin -= pad;
    yMax += pad;

    let grid = '';
    const yTicks = 5;
    for (let i = 0; i <= yTicks; i++) {
      const lv = yMin + ((yMax - yMin) * i) / yTicks;
      const y = yOf(lv, yMin, yMax);
      grid += `<line x1="${M.l}" y1="${y}" x2="${VW - M.r}" y2="${y}" class="tc-grid"/>`;
      grid += `<text x="${M.l - 10}" y="${y + 4}" class="tc-axis-text" text-anchor="end">${lv.toFixed(1)}</text>`;
    }
    for (let h = 0; h <= 24; h += 2) {
      const x = xOf(dayStart + h * 3600_000, dayStart);
      grid += `<line x1="${x}" y1="${M.t}" x2="${x}" y2="${M.t + PH}" class="tc-grid-v"/>`;
      grid += `<text x="${x}" y="${VH - 16}" class="tc-axis-text" text-anchor="middle">${String(h).padStart(2, '0')}:00</text>`;
    }
    grid += `<text x="${M.l - 46}" y="${M.t - 12}" class="tc-axis-title">潮位 (m)</text>`;

    let qLines = '';
    if (quadrats) {
      // 样方高程线全画；右侧文字标签做简单防重叠（间距不足则省略文字，线与表格仍可对照）
      let lastLabelY = -Infinity;
      for (const q of quadrats.slice(0, 12)) {
        const y = yOf(q.elevation, yMin, yMax);
        const color = ZONE_META[q.zone].color;
        qLines += `<line x1="${M.l}" y1="${y}" x2="${VW - M.r}" y2="${y}" stroke="${color}" stroke-width="1" stroke-dasharray="5 4" opacity="0.55"/>`;
        const labelY = y - 3;
        if (Math.abs(labelY - lastLabelY) >= 14) {
          qLines += `<text x="${VW - M.r - 4}" y="${labelY}" class="tc-q-label" text-anchor="end" fill="${color}">${q.id} ${q.elevation.toFixed(2)}</text>`;
          lastLabelY = labelY;
        }
      }
    }

    const pathD = samples
      .map((s, i) => `${i === 0 ? 'M' : 'L'}${xOf(s.t, dayStart).toFixed(1)},${yOf(s.level, yMin, yMax).toFixed(1)}`)
      .join(' ');
    const areaD = `${pathD} L${xOf(dayStart + DAY_MS, dayStart).toFixed(1)},${yOf(yMin, yMin, yMax)} L${xOf(dayStart, dayStart)},${yOf(yMin, yMin, yMax)} Z`;

    let marks = '';
    for (const ex of summary.extrema) {
      const x = xOf(ex.t, dayStart);
      const y = yOf(ex.level, yMin, yMax);
      const isHi = ex.kind === 'high';
      marks += `
        <g class="tc-extreme">
          <circle cx="${x}" cy="${y}" r="4.5" fill="${isHi ? '#e8833a' : '#2f7fd1'}" stroke="#fff" stroke-width="1.6"/>
          <text x="${x}" y="${isHi ? y - 10 : y + 20}" class="tc-ext-label" text-anchor="middle" fill="${isHi ? '#c2611f' : '#1f5fa8'}">
            ${isHi ? '高' : '低'} ${fmtHM(ex.t)} ${ex.level.toFixed(2)}
          </text>
        </g>`;
    }

    svg.innerHTML = `
      <defs>
        <linearGradient id="tideAreaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#2f9fd1" stop-opacity="0.38"/>
          <stop offset="100%" stop-color="#2f9fd1" stop-opacity="0.03"/>
        </linearGradient>
        <clipPath id="tidePlotClip"><rect x="${M.l}" y="${M.t}" width="${PW}" height="${PH}"/></clipPath>
      </defs>
      ${grid}
      <g clip-path="url(#tidePlotClip)">
        <path d="${areaD}" fill="url(#tideAreaGrad)"/>
        ${qLines}
        <path d="${pathD}" class="tc-curve" fill="none" stroke="#1479a8" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>
      </g>
      ${marks}
      <line class="tc-cursor-line" x1="${M.l}" y1="${M.t}" x2="${M.l}" y2="${M.t + PH}"/>
      <g class="tc-cursor-g">
        <circle class="tc-cursor-dot" r="5.5" fill="#0b3d5c" stroke="#fff" stroke-width="2"/>
        <rect class="tc-cursor-box" rx="5" width="118" height="24" x="0" y="0"/>
        <text class="tc-cursor-text" x="59" y="16" text-anchor="middle"></text>
      </g>
      <rect class="tc-hit" x="${M.l}" y="${M.t}" width="${PW}" height="${PH}" fill="transparent"/>
    `;

    const cursorG = svg.querySelector('.tc-cursor-g') as SVGGElement;
    const cursorDot = svg.querySelector('.tc-cursor-dot') as SVGCircleElement;
    const cursorLine = svg.querySelector('.tc-cursor-line') as SVGLineElement;
    const cursorBox = svg.querySelector('.tc-cursor-box') as SVGRectElement;
    const cursorText = svg.querySelector('.tc-cursor-text') as SVGTextElement;

    cursorSetter = (tMs: number) => {
      const t = Math.min(dayStart + DAY_MS - 1000, Math.max(dayStart, tMs));
      const lv = tideLevelAt(station, t);
      const x = xOf(t, dayStart);
      const y = yOf(lv, yMin, yMax);
      cursorLine.setAttribute('x1', String(x));
      cursorLine.setAttribute('x2', String(x));
      cursorDot.setAttribute('cx', String(x));
      cursorDot.setAttribute('cy', String(y));
      const boxX = Math.min(Math.max(x - 59, M.l), VW - M.r - 118);
      const boxY = Math.max(M.t + 2, y - 38);
      cursorBox.setAttribute('x', String(boxX));
      cursorBox.setAttribute('y', String(boxY));
      cursorText.setAttribute('x', String(boxX + 59));
      cursorText.setAttribute('y', String(boxY + 16));
      cursorText.textContent = `${fmtHM(t)}  ${lv >= 0 ? '+' : ''}${lv.toFixed(2)}m`;
      void cursorG;
    };

    seekFromPointer = (e: PointerEvent) => {
      const pt = svg.createSVGPoint();
      pt.x = e.clientX;
      pt.y = e.clientY;
      const ctm = svg.getScreenCTM();
      if (!ctm) return;
      const loc = pt.matrixTransform(ctm.inverse());
      const frac = Math.min(1, Math.max(0, (loc.x - M.l) / PW));
      onSeek(dayStart + frac * DAY_MS);
    };

    cursorSetter(initialCursor);
  };

  // 指针事件永久绑定一次（重建 innerHTML 不影响 svg 本身的监听）
  svg.addEventListener('pointerdown', (e) => {
    dragging = true;
    try {
      svg.setPointerCapture(e.pointerId);
    } catch {
      /* noop */
    }
    seekFromPointer?.(e);
  });
  svg.addEventListener('pointermove', (e) => {
    if (dragging) seekFromPointer?.(e);
  });
  const endDrag = (e: PointerEvent) => {
    dragging = false;
    try {
      svg.releasePointerCapture(e.pointerId);
    } catch {
      /* noop */
    }
  };
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);

  build();

  return {
    setCursor: (tMs) => {
      initialCursor = tMs;
      cursorSetter?.(tMs);
    },
    setQuadrats: (qs) => {
      quadrats = qs;
      build();
      cursorSetter?.(initialCursor);
    },
    destroy: () => svg.remove(),
  };
}

/* ================= 柱状图 ================= */

export interface BarItem {
  label: string;
  value: number;
  color?: string;
  display?: string;
}

/** 纵向柱状图 SVG 字符串（用于统计页与报告） */
export function barChartSVG(items: BarItem[], opts: { unit?: string; height?: number; max?: number } = {}): string {
  const W = 560;
  const H = opts.height ?? 260;
  const m = { l: 56, r: 16, t: 26, b: 46 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;
  const maxV = opts.max ?? Math.max(...items.map((i) => i.value), 1) * 1.15;
  const bw = Math.min(72, (pw / Math.max(1, items.length)) * 0.52);
  const slot = pw / Math.max(1, items.length);
  const y = (v: number) => m.t + ph - (v / maxV) * ph;

  let grid = '';
  for (let i = 0; i <= 4; i++) {
    const v = (maxV * i) / 4;
    const yy = y(v);
    grid += `<line x1="${m.l}" y1="${yy}" x2="${W - m.r}" y2="${yy}" class="bc-grid"/>`;
    grid += `<text x="${m.l - 8}" y="${yy + 4}" class="bc-axis" text-anchor="end">${v >= 100 ? Math.round(v) : v.toFixed(v >= 10 ? 0 : 1)}</text>`;
  }
  let bars = '';
  items.forEach((it, i) => {
    const cx = m.l + slot * i + slot / 2;
    const yy = y(it.value);
    const bwActual = Math.max(2, bw);
    const x = cx - bwActual / 2;
    const color = it.color ?? '#2f9fd1';
    bars += `
      <rect x="${x}" y="${yy}" width="${bwActual}" height="${Math.max(0, m.t + ph - yy)}" rx="5" fill="${color}" class="bc-bar">
        <title>${esc(it.label)}：${it.display ?? it.value}${opts.unit ? ` ${opts.unit}` : ''}</title>
      </rect>
      <text x="${cx}" y="${yy - 8}" class="bc-value" text-anchor="middle">${esc(it.display ?? (Number.isInteger(it.value) ? String(it.value) : it.value.toFixed(1)))}</text>
      <text x="${cx}" y="${H - 22}" class="bc-label" text-anchor="middle">${esc(it.label)}</text>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" class="bar-chart-svg" role="img">${grid}${bars}</svg>`;
}

/** 横向条形图 SVG（物种排行） */
export function hBarChartSVG(items: BarItem[], opts: { unit?: string } = {}): string {
  const rowH = 34;
  const W = 620;
  const m = { l: 96, r: 78, t: 8, b: 8 };
  const H = m.t + m.b + items.length * rowH;
  const pw = W - m.l - m.r;
  const maxV = Math.max(...items.map((i) => i.value), 1);
  let rows = '';
  items.forEach((it, i) => {
    const y0 = m.t + i * rowH;
    const w = Math.max(2, (it.value / maxV) * pw);
    const color = it.color ?? '#1479a8';
    rows += `
      <text x="${m.l - 10}" y="${y0 + rowH / 2 + 4}" class="hb-label" text-anchor="end">${esc(it.label)}</text>
      <rect x="${m.l}" y="${y0 + 7}" width="${pw}" height="${rowH - 16}" rx="4" fill="#e8eef3"/>
      <rect x="${m.l}" y="${y0 + 7}" width="${w}" height="${rowH - 16}" rx="4" fill="${color}">
        <title>${esc(it.label)}：${it.display ?? it.value}${opts.unit ? ` ${opts.unit}` : ''}</title>
      </rect>
      <text x="${m.l + w + 8}" y="${y0 + rowH / 2 + 4}" class="hb-value">${esc(it.display ?? it.value)}</text>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" class="hbar-chart-svg" role="img">${rows}</svg>`;
}
