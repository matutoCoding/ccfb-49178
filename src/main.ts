/**
 * 应用入口：外壳（顶栏导航 + 全局岸段/日期上下文条 + 共享时钟读数）、
 * hash 路由与页面挂载/卸载。
 */
import './styles.css';
import { store, type RouteId } from './ui/store';
import { fmtHM } from './core/tide';
import { tideLevelAt } from './core/tide';
import { sectionsPage } from './ui/pages/sections';
import { terrainPage } from './ui/pages/terrain';
import { tidePage } from './ui/pages/tide';
import { transectPage } from './ui/pages/transect';
import { recordsPage } from './ui/pages/records';
import { statsPage } from './ui/pages/stats';
import type { PageModule } from './ui/page-context';

const NAV_ICONS: Record<RouteId, string> = {
  sections:
    '<svg class="nav-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2Z"/><path d="M9 4v14M15 6v14"/></svg>',
  terrain:
    '<svg class="nav-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m3 20 6.5-11 3.5 6 2-2.5L21 20Z"/><circle cx="17" cy="6" r="1.6"/></svg>',
  tide:
    '<svg class="nav-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 7c2.2 0 2.2 2 4.5 2S8.8 7 11 7s2.2 2 4.5 2S17.8 7 20 7s1.7 1.6 2 2"/><path d="M2 13c2.2 0 2.2 2 4.5 2s2.3-2 4.5-2 2.2 2 4.5 2 2.3-2 4.5-2 1.7 1.6 2 2"/><path d="M2 19c2.2 0 2.2 2 4.5 2s2.3-2 4.5-2 2.2 2 4.5 2 2.3-2 4.5-2 1.7 1.6 2 2"/></svg>',
  transect:
    '<svg class="nav-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="6" r="2.2"/><path d="M8.2 18H14a3.5 3.5 0 0 0 0-7h-4a3.5 3.5 0 0 1 0-7h5.8"/></svg>',
  records:
    '<svg class="nav-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4a3 3 0 0 1 6 0"/><path d="M9 11h6M9 15h4"/></svg>',
  stats:
    '<svg class="nav-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20V11M10 20V4M16 20v-6M22 20H2"/></svg>',
};

const NAV_ITEMS: Array<{ route: RouteId; label: string }> = [
  { route: 'sections', label: '岸段' },
  { route: 'terrain', label: '地形' },
  { route: 'tide', label: '潮汐' },
  { route: 'transect', label: '样带布设' },
  { route: 'records', label: '采样记录' },
  { route: 'stats', label: '统计报告' },
];

const PAGES: Record<RouteId, PageModule> = {
  sections: sectionsPage,
  terrain: terrainPage,
  tide: tidePage,
  transect: transectPage,
  records: recordsPage,
  stats: statsPage,
};

const SHELL_HTML = `
  <header class="topbar">
    <div class="brand" id="brand-home" title="返回岸段管理">
      <svg class="brand-logo" viewBox="0 0 48 48" fill="none">
        <defs><linearGradient id="lg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#39c6e6"/><stop offset="100%" stop-color="#0e7aa8"/>
        </linearGradient></defs>
        <rect x="2" y="2" width="44" height="44" rx="12" fill="url(#lg)"/>
        <path d="M9 26c3 0 3 3 6 3s3-3 6-3 3 3 6 3 3-3 6-3 3 3 6 3" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/>
        <path d="M9 33c3 0 3 3 6 3s3-3 6-3 3 3 6 3 3-3 6-3 3 3 6 3" stroke="#cdeffb" stroke-width="2.6" stroke-linecap="round" opacity="0.85"/>
        <path d="M24 10c4 3 6 6 6 9a6 6 0 1 1-12 0c0-3 2-6 6-9Z" fill="#fff" opacity="0.95"/>
      </svg>
      <div class="brand-text">
        <h1>潮间带调查规划与采样系统</h1>
        <p>INTERTIDAL SURVEY PLANNER · 海洋站贝类资源调查</p>
      </div>
    </div>
    <nav class="main-nav" id="main-nav">
      ${NAV_ITEMS.map(
        (it) =>
          `<button class="nav-tab" data-route="${it.route}">${NAV_ICONS[it.route]}<span>${it.label}</span></button>`,
      ).join('')}
    </nav>
  </header>
  <div class="context-bar">
    <span class="ctx-label">当前岸段</span>
    <select id="ctx-section" aria-label="当前岸段"></select>
    <span class="ctx-label">调查日期</span>
    <input type="date" id="ctx-date" aria-label="调查日期"/>
    <div class="context-clock">
      <span class="live-dot" id="ctx-live"></span>
      <span class="cc-time" id="ctx-time">--:--</span>
      <span class="cc-level" id="ctx-level">-- m</span>
    </div>
  </div>
  <main id="page" class="page"></main>
  <footer style="text-align:center;color:#8298ab;font-size:12px;padding:8px 20px 26px">
    潮汐调和推算 · 自研地形渲染 · 露滩时间与潮位曲线同源 · 数据存储于本机 IndexedDB
  </footer>`;

function currentRoute(): RouteId {
  const raw = location.hash.replace(/^#\/?/, '').split('?')[0] ?? '';
  return (raw in PAGES ? raw : 'sections') as RouteId;
}

async function boot(): Promise<void> {
  const app = document.getElementById('app')!;
  app.innerHTML = SHELL_HTML;

  const nav = document.getElementById('main-nav')!;
  const ctxSection = document.getElementById('ctx-section') as HTMLSelectElement;
  const ctxDate = document.getElementById('ctx-date') as HTMLInputElement;
  const ctxTime = document.getElementById('ctx-time') as HTMLElement;
  const ctxLevel = document.getElementById('ctx-level') as HTMLElement;
  const ctxLive = document.getElementById('ctx-live') as HTMLElement;
  const main = document.getElementById('page')!;

  nav.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-route]');
    if (!btn) return;
    const route = btn.dataset.route as RouteId;
    if (location.hash === `#/${route}`) renderRoute();
    else location.hash = `#/${route}`;
  });
  document.getElementById('brand-home')!.addEventListener('click', () => {
    location.hash = '#/sections';
  });

  await store.init();

  function syncContextControls(): void {
    ctxSection.innerHTML = store.state.sections
      .map((s) => `<option value="${s.id}">${s.name}</option>`)
      .join('');
    ctxSection.value = store.state.sectionId;
    ctxDate.value = store.state.dateStr;
  }
  function syncContextClock(tMs: number): void {
    const sec = store.section;
    ctxTime.textContent = fmtHM(tMs);
    if (sec) {
      const lv = tideLevelAt(sec.station, tMs);
      ctxLevel.textContent = `${lv >= 0 ? '+' : ''}${lv.toFixed(2)} m`;
    }
    ctxLive.classList.toggle('live', store.state.playing);
  }

  syncContextControls();
  syncContextClock(store.state.clockMs);
  store.onChange(() => {
    syncContextControls();
    syncContextClock(store.state.clockMs);
  });
  store.onClock((t) => syncContextClock(t));

  ctxSection.addEventListener('change', () => store.setSection(ctxSection.value));
  ctxDate.addEventListener('change', () => store.setDate(ctxDate.value));

  let cleanupPage: (() => void) | null = null;
  function renderRoute(): void {
    const route = currentRoute();
    nav.querySelectorAll<HTMLButtonElement>('.nav-tab').forEach((b) => {
      b.classList.toggle('active', b.dataset.route === route);
    });
    cleanupPage?.();
    cleanupPage = null;
    main.innerHTML = '';
    try {
      cleanupPage = PAGES[route].mount(main, {
        store,
        navigate: (r) => {
          location.hash = `#/${r}`;
        },
      });
    } catch (e) {
      console.error('页面挂载失败', e);
      main.innerHTML = `<div class="card"><div class="empty-state"><div class="empty-ico">⚠️</div><h4>页面加载出错</h4><p>${String((e as Error)?.message ?? e)}</p></div></div>`;
    }
    window.scrollTo({ top: 0 });
  }

  window.addEventListener('hashchange', renderRoute);
  if (!location.hash) location.hash = '#/sections';
  renderRoute();
}

boot().catch((e) => {
  console.error(e);
  document.getElementById('app')!.innerHTML =
    `<div style="padding:60px;text-align:center;font-family:sans-serif">
      <h2>系统启动失败</h2><p>${String((e as Error)?.message ?? e)}</p>
      <p>请通过 <code>npm run dev</code> 启动开发服务器访问，或先执行 <code>npm run build</code>。</p>
    </div>`;
});
