/** 岸段管理页：三段内置测试岸段卡片、底质组成、高程/底质文件导入、模板下载、重置演示。 */
import { store as defaultStore } from '../store';
import type { PageContext, PageModule } from '../page-context';
import { el, esc, toast, openModal, downloadText, readFileAsText } from '../dom';
import { parseGridFile, csvTemplate, gridToJSON, SEDIMENT_META, sedimentComposition } from '../../core/terrain';
import { dayTideSummary } from '../../core/tide';
import type { ShoreSection } from '../../core/types';

/** 在卡片头部绘制岸段平面缩略图（按底质着色 + 高程明暗） */
function drawThumb(canvas: HTMLCanvasElement, sec: ShoreSection): void {
  const g = sec.grid;
  const W = 640;
  // 缩略图按卡片 hero 的宽幅比例绘制（网格 x/y 独立映射，示意即可）
  const H = 150;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const minH = Math.min(...g.heights);
  const maxH = Math.max(...g.heights);
  const cw = W / g.nx;
  const ch = H / g.nz;
  for (let j = 0; j < g.nz; j++) {
    for (let i = 0; i < g.nx; i++) {
      const idx = j * g.nx + i;
      const meta = SEDIMENT_META[g.sediment[idx]];
      const hn = (g.heights[idx] - minH) / Math.max(0.01, maxH - minH);
      const shade = 0.82 + hn * 0.3;
      const c = hexToRgb(meta.color);
      ctx.fillStyle = `rgb(${Math.min(255, Math.round(c.r * shade))},${Math.min(
        255,
        Math.round(c.g * shade),
      )},${Math.min(255, Math.round(c.b * shade))})`;
      ctx.fillRect(i * cw, j * ch, cw + 0.6, ch + 0.6);
    }
  }
  // 海侧方向标注
  ctx.fillStyle = 'rgba(10,44,66,0.72)';
  ctx.font = 'bold 15px "Microsoft YaHei", sans-serif';
  ctx.fillText('陆侧 ↑', 10, 20);
  ctx.fillText('海侧 ↓', 10, H - 10);
}

/** 轻量 hex→rgb（避免本页依赖 three） */
function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const n = parseInt(hex.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function confirmDialog(title: string, message: string, confirmText = '确认删除'): Promise<boolean> {
  return new Promise((resolve) => {
    const body = el(`<div style="font-size:14px;line-height:1.7">${esc(message)}</div>`);
    const modal = openModal(title, body);
    const foot = el(`<div class="modal-foot">
      <button class="btn" data-act="cancel">取消</button>
      <button class="btn btn-danger" data-act="ok">${esc(confirmText)}</button>
    </div>`);
    modal.body.appendChild(foot);
    foot.querySelector('[data-act="cancel"]')!.addEventListener('click', () => {
      modal.close();
      resolve(false);
    });
    foot.querySelector('[data-act="ok"]')!.addEventListener('click', () => {
      modal.close();
      resolve(true);
    });
  });
}

export const sectionsPage: PageModule = {
  mount(root: HTMLElement, ctx: PageContext): () => void {
    const store = ctx.store ?? defaultStore;
    root.innerHTML = `
      <div class="page-head">
        <div>
          <h2>🗺️ 岸段管理</h2>
          <div class="sub">维护调查岸段的高程网格与底质类型。系统内置三段测试岸段（沙砾岸、淤泥潮滩、基岩岸），也可导入 CSV 长表或 JSON 网格。高程与潮位统一以平均海平面为基准。</div>
        </div>
        <div class="head-actions">
          <button class="btn" id="btn-template">⬇ 下载 CSV 模板</button>
          <button class="btn" id="btn-reset">↺ 重置演示数据</button>
          <button class="btn btn-primary" id="btn-import">＋ 导入岸段（CSV/JSON）</button>
          <input type="file" id="import-file" accept=".csv,.json,text/csv,application/json" hidden />
        </div>
      </div>
      <div class="section-cards" id="section-cards"></div>
      <div class="card mt-16" id="import-help">
        <div class="card-title">导入格式说明</div>
        <div class="grid-2">
          <div>
            <p class="small muted" style="margin-top:0">
              <b>CSV 长表</b>：每行一个网格节点，表头四列 <code>x_m,z_m,elevation_m,sediment</code>
              （也兼容中文列名：横坐标/纵坐标/高程/底质）。<code>x</code> 为沿岸走向坐标，
              <code>z</code> 为垂直岸线由陆向海坐标，<code>elevation</code> 为相对平均海平面的高程（米，陆侧为正、海侧为负），
              <code>sediment</code> 取 <code>mud/sand/gravel/rock</code> 或“淤泥/沙/砂砾/基岩”。
            </p>
            <p class="small muted">系统按唯一坐标自动推断网格行列与点距；导入后自动配备区域典型调和常数，可在「潮汐」页编辑。</p>
          </div>
          <div>
            <p class="small muted" style="margin-top:0"><b>JSON 网格</b>：本系统「岸段卡片 → 导出 JSON」产生的完整网格格式（含 nx/nz、heights、sediment 数组），可直接修改后再导入。</p>
            <button class="btn btn-sm" id="btn-export-first">导出第一个岸段网格 JSON</button>
          </div>
        </div>
      </div>`;

    const cardsEl = root.querySelector('#section-cards') as HTMLElement;
    const fileInput = root.querySelector('#import-file') as HTMLInputElement;

    function renderCards(): void {
      const sections = store.state.sections;
      cardsEl.innerHTML = sections
        .map((sec) => {
          const comp = sedimentComposition(sec.grid);
          const total = sec.grid.nx * sec.grid.nz;
          const bar = (Object.keys(SEDIMENT_META) as Array<keyof typeof SEDIMENT_META>)
            .map((k) => `<span style="width:${((comp[k] / total) * 100).toFixed(1)}%;background:${SEDIMENT_META[k].color}" title="${SEDIMENT_META[k].label} ${((comp[k] / total) * 100).toFixed(1)}%"></span>`)
            .join('');
          const legend = (Object.keys(SEDIMENT_META) as Array<keyof typeof SEDIMENT_META>)
            .filter((k) => comp[k] > 0)
            .map(
              (k) =>
                `<span><i style="background:${SEDIMENT_META[k].dot}"></i>${SEDIMENT_META[k].label} ${((comp[k] / total) * 100).toFixed(0)}%</span>`,
            )
            .join('');
          let range = '-';
          try {
            range = dayTideSummary(sec.station, sec.recommendedDate).range.toFixed(2);
          } catch {
            /* ignore */
          }
          return `
          <article class="section-card" data-id="${esc(sec.id)}">
            <div class="section-card-hero"><canvas class="thumb-canvas"></canvas></div>
            <div class="section-card-body">
              <h3>${esc(sec.name)} ${sec.builtin ? '<span class="badge badge-neutral">内置测试段</span>' : '<span class="badge badge-mid">已导入</span>'}</h3>
              <div class="section-meta">
                <span class="tag">${esc(sec.region)}</span>
                <span class="tag">${sec.grid.length}×${sec.grid.width} m</span>
                <span class="tag">${sec.grid.nx}×${sec.grid.nz} 网格</span>
                <span class="tag">调查日 ${sec.recommendedDate}</span>
              </div>
              <div class="section-desc">${esc(sec.summary)}</div>
              <div>
                <div class="sediment-bar">${bar}</div>
                <div class="sediment-legend mt-8">${legend}</div>
              </div>
              <div class="section-stat-line"><span>潮汐性质</span><b style="font-size:11.5px;text-align:right;max-width:62%">${esc(sec.station.regime)}</b></div>
              <div class="section-stat-line"><span>推荐日潮差</span><b>${range} m</b></div>
              <div class="section-card-foot">
                <button class="btn btn-primary btn-sm" data-act="terrain">🌊 三维地形</button>
                <button class="btn btn-sm" data-act="tide">📈 潮汐</button>
                <button class="btn btn-teal btn-sm" data-act="transect">📏 布设样带</button>
                <button class="btn btn-sm" data-act="export">导出JSON</button>
                ${sec.builtin ? '' : '<button class="btn btn-danger btn-sm" data-act="delete">删除</button>'}
              </div>
            </div>
          </article>`;
        })
        .join('');

      // 绘制缩略图
      cardsEl.querySelectorAll<HTMLElement>('.section-card').forEach((card) => {
        const id = card.dataset.id!;
        const sec = store.state.sections.find((s) => s.id === id);
        const canvas = card.querySelector('.thumb-canvas') as HTMLCanvasElement;
        if (sec && canvas) drawThumb(canvas, sec);
      });

      // 卡片按钮事件
      cardsEl.querySelectorAll<HTMLElement>('.section-card').forEach((card) => {
        const id = card.dataset.id!;
        card.querySelectorAll<HTMLButtonElement>('button[data-act]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const act = btn.dataset.act!;
            const sec = store.state.sections.find((s) => s.id === id);
            if (!sec) return;
            if (act === 'terrain') {
              store.setSection(id);
              ctx.navigate('terrain');
            } else if (act === 'tide') {
              store.setSection(id);
              ctx.navigate('tide');
            } else if (act === 'transect') {
              store.setSection(id);
              ctx.navigate('transect');
            } else if (act === 'export') {
              downloadText(`${sec.name}-地形网格.json`, gridToJSON(sec), 'application/json');
              toast('网格 JSON 已导出', 'success');
            } else if (act === 'delete') {
              const ok = await confirmDialog(
                `删除岸段「${sec.name}」`,
                `将同时删除该岸段下的全部样带方案与采样记录，且不可恢复。确定删除吗？`,
              );
              if (ok) {
                await store.deleteSection(id);
                toast(`已删除岸段「${sec.name}」`, 'success');
              }
            }
          });
        });
      });
    }

    const unsub = store.onChange(() => renderCards());
    renderCards();

    root.querySelector('#btn-template')!.addEventListener('click', () => {
      downloadText('岸段高程底质导入模板.csv', '﻿' + csvTemplate(), 'text/csv');
      toast('CSV 模板已下载（Excel 打开中文不乱码）', 'success');
    });

    root.querySelector('#btn-export-first')!.addEventListener('click', () => {
      const sec = store.state.sections[0];
      if (!sec) return;
      downloadText(`${sec.name}-地形网格.json`, gridToJSON(sec), 'application/json');
    });

    root.querySelector('#btn-reset')!.addEventListener('click', async () => {
      const ok = await confirmDialog(
        '重置演示数据',
        '将清空当前全部岸段、样带与采样记录，并重新生成三段内置测试岸段与演示数据。确定继续吗？',
        '重置',
      );
      if (ok) {
        await store.resetDemo();
        toast('演示数据已重置', 'success');
      }
    });

    root.querySelector('#btn-import')!.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (!file) return;
      try {
        const text = await readFileAsText(file);
        const parsed = parseGridFile(file.name, text);
        const name = parsed.name && parsed.name.length > 1 ? parsed.name : file.name.replace(/\.(csv|json)$/i, '');
        const sec = store.buildImportedSection(name, parsed.grid);
        await store.saveSection(sec);
        store.setSection(sec.id);
        toast(`岸段「${sec.name}」导入成功：${sec.grid.nx}×${sec.grid.nz} 节点`, 'success');
        renderCards();
      } catch (e) {
        toast(`导入失败：${(e as Error).message}`, 'error');
      }
    });

    return () => {
      unsub();
    };
  },
};
