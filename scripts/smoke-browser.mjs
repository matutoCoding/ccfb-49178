/**
 * 浏览器端冒烟测试（puppeteer-core + 系统 Edge）：
 * 遍历六个页面，捕获 console/page 错误，校验关键 DOM 与 WebGL 画布，
 * 走一遍“新增采样记录 → IndexedDB”流程，打开报告预览，并截图供人工复核。
 * 前置：先启动 `npm run preview`（http://127.0.0.1:4173）。
 * 运行：node scripts/smoke-browser.mjs
 */
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SHOT_DIR = join(__dirname, 'shots');
mkdirSync(SHOT_DIR, { recursive: true });

const URL = process.env.SMOKE_URL ?? 'http://127.0.0.1:4173/#/sections';
const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

const errors = [];
const consoleErrors = [];
const results = [];
function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond, extra });
  console.log(`${cond ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) errors.push(name);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: EDGE_CANDIDATES.find((p) => {
    try {
      return true;
    } catch {
      return false;
    }
  }),
  headless: true,
  defaultViewport: { width: 1600, height: 1000 },
  args: [
    '--no-sandbox',
    '--disable-gpu',
    '--enable-unsafe-swiftshader',
    '--use-angle=swiftshader',
    '--ignore-gpu-blocklist',
    '--window-size=1600,1000',
  ],
});

try {
  const page = await browser.newPage();
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 300));
  });
  page.on('pageerror', (err) => consoleErrors.push(`PAGEERROR: ${err.message}`));
  page.on('requestfailed', (req) => {
    if (!req.url().includes('favicon')) consoleErrors.push(`REQFAIL: ${req.url()} ${req.failure()?.errorText}`);
  });

  await page.goto(URL, { waitUntil: 'networkidle0', timeout: 60000 });
  await sleep(1500);

  // 1. 岸段页
  await page.waitForSelector('.section-card', { timeout: 15000 });
  const cardCount = await page.$$eval('.section-card', (els) => els.length);
  check('岸段页渲染 3 张测试岸段卡片', cardCount === 3, `实际 ${cardCount}`);
  const thumbCount = await page.$$eval('.thumb-canvas', (els) => els.filter((c) => c.width > 0).length);
  check('岸段缩略图已绘制', thumbCount === 3, `${thumbCount}/3`);
  await page.screenshot({ path: join(SHOT_DIR, '01-sections.png') });

  // 2. 三维地形页
  await page.click('[data-route="terrain"]');
  await sleep(3500);
  const hasCanvas = await page.$('.terrain-canvas');
  check('三维页创建 three.js canvas', !!hasCanvas);
  const glInfo = await page.evaluate(() => {
    const c = document.querySelector('.terrain-canvas');
    if (!c) return null;
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    return gl ? gl.getParameter(gl.VERSION) : 'no-gl-context';
  });
  // 注意：再次 getContext 可能返回同一上下文；仅作信息
  check('WebGL 上下文可用', typeof glInfo === 'string' && !String(glInfo).includes('no-gl'), String(glInfo).slice(0, 60));
  const viewerError = await page.$('.viewer-error');
  check('三维页无 WebGL 错误遮罩', !viewerError);
  const areaText = await page.$eval('#ov-area', (el) => el.textContent).catch(() => '');
  check('三维页实时露滩面积读数', /ha/.test(areaText), areaText);
  const levelText = await page.$eval('#ov-level', (el) => el.textContent).catch(() => '');
  check('三维页潮位读数', /m/.test(levelText), levelText);
  await page.screenshot({ path: join(SHOT_DIR, '02-terrain.png') });

  // 拖动时间轴
  await page.$eval('#time-range', (el) => {
    el.value = '420';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(800);
  const timeAfterDrag = await page.$eval('#dock-time', (el) => el.textContent);
  check('时间轴拖动联动时刻', timeAfterDrag === '07:00', timeAfterDrag);
  await page.screenshot({ path: join(SHOT_DIR, '02b-terrain-drag.png') });

  // 3. 潮汐页
  await page.click('[data-route="tide"]');
  await sleep(1200);
  const chartSvg = await page.$('.tide-chart-svg');
  check('潮汐页曲线 SVG 已挂载', !!chartSvg);
  const curvePath = await page.$('.tc-curve');
  check('潮汐曲线路径已绘制', !!curvePath);
  const hourlyCells = await page.$$eval('.hour-cell', (els) => els.length);
  check('逐时潮位 24 格', hourlyCells === 24, `${hourlyCells}`);
  const harmRows = await page.$$eval('#harm-body tr', (els) => els.length);
  check('调和常数表有分潮行', harmRows >= 6, `${harmRows}`);
  const consistencyRows = await page.$$eval('#consistency tbody tr', (els) => els.length);
  check('一致性自检表覆盖样方', consistencyRows >= 9, `${consistencyRows}`);
  const cursorText = await page.$eval('.tc-cursor-text', (el) => el.textContent).catch(() => '');
  check('曲线光标显示时刻与潮位', /\d{2}:\d{2}.*m/.test(cursorText), cursorText);
  await page.screenshot({ path: join(SHOT_DIR, '03-tide.png') });

  // 4. 样带页
  await page.click('[data-route="transect"]');
  await sleep(1500);
  const quadRows = await page.$$eval('#quad-body tr', (els) => els.length);
  check('样带页样方清单行数（默认 9/11/9）', quadRows >= 9, `${quadRows}`);
  const planW = await page.$eval('#plan-canvas', (c) => c.width);
  check('平面图画布已初始化', planW > 0, `${planW}`);
  const profileSvg = await page.$('.profile-svg');
  check('地形剖面 SVG 已绘制', !!profileSvg);
  const expText = await page.$eval('#quad-body tr:first-child td:nth-child(8)', (el) => el.textContent).catch(() => '');
  check('样方露滩时长有值', /小时|分钟/.test(expText), expText);
  await page.screenshot({ path: join(SHOT_DIR, '04-transect.png') });

  // 调整样方数量到 12 并保存
  await page.$eval('#cfg-count', (el) => {
    el.value = '12';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(600);
  const quadRows12 = await page.$$eval('#quad-body tr', (els) => els.length);
  check('样方数量参数联动为 12', quadRows12 === 12, `${quadRows12}`);
  await page.click('#btn-save');
  await sleep(1200);
  const saveStatus = await page.$eval('#save-status', (el) => el.textContent).catch(() => '');
  check('样带方案保存状态', /已保存/.test(saveStatus), saveStatus);
  await page.screenshot({ path: join(SHOT_DIR, '04b-transect-saved.png') });
  // 恢复 9 个样方并保存，保持种子一致性
  await page.$eval('#cfg-count', (el) => {
    el.value = '9';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(500);
  await page.click('#btn-save');
  await sleep(800);

  // 5. 记录页 + 新增记录端到端
  await page.click('[data-route="records"]');
  await sleep(1200);
  // 记录页默认跟随全局当前岸段；冒烟时切到“全部岸段”以校验完整种子数据
  await page.select('#f-section', 'all');
  await sleep(600);
  const beforeCount = await page.$$eval('#rec-body tr[data-id]', (els) => els.length);
  check('记录页渲染全部演示记录（>=50）', beforeCount >= 50, `${beforeCount}`);
  await page.screenshot({ path: join(SHOT_DIR, '05-records.png') });

  await page.click('#btn-add');
  await page.waitForSelector('#rec-form', { timeout: 5000 });
  await sleep(500);
  await page.screenshot({ path: join(SHOT_DIR, '06-record-form.png') });
  // 填写新记录（表单其余字段已预填）
  await page.$eval('#rf-species', (el) => { el.value = '菲律宾蛤仔'; });
  await page.$eval('#rf-count', (el) => { el.value = '77'; });
  await page.$eval('#rf-weight', (el) => { el.value = '888.5'; });
  await page.$eval('#rf-observer', (el) => { el.value = '冒烟测试员'; });
  const saveBtn = await page.$$eval('.modal-foot [data-act="save"]', (els) => els[0]?.outerHTML ?? '');
  check('记录表单保存按钮存在', /录入记录|保存修改/.test(saveBtn));
  await page.click('.modal-foot [data-act="save"]');
  await sleep(1500);
  const modalGone = await page.$('.modal-overlay');
  check('保存后弹窗关闭', !modalGone);
  const afterCount = await page.$$eval('#rec-body tr[data-id]', (els) => els.length);
  check('新增记录后表格行数 +1（IndexedDB 写入）', afterCount === beforeCount + 1, `${beforeCount} → ${afterCount}`);
  const foundTest = await page.evaluate(() => document.body.innerText.includes('冒烟测试员'));
  check('新记录内容出现在列表', foundTest);
  await page.screenshot({ path: join(SHOT_DIR, '07-records-after-add.png') });

  // 刷新页面验证 IndexedDB 持久化
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(1500);
  await page.click('[data-route="records"]');
  await sleep(1200);
  const persisted = await page.evaluate(() => document.body.innerText.includes('冒烟测试员'));
  check('刷新后新记录仍在（IndexedDB 持久化）', persisted);

  // 删除测试记录，恢复干净数据
  const delBtn = await page.evaluateHandle(() => {
    const rows = Array.from(document.querySelectorAll('#rec-body tr[data-id]'));
    const row = rows.find((r) => r.textContent?.includes('冒烟测试员'));
    return row?.querySelector('[data-act="del"]') ?? null;
  });
  if (delBtn) {
    await delBtn.asElement()?.click();
    await sleep(500);
    await page.click('.modal-foot [data-act="ok"]');
    await sleep(1000);
  }

  // 6. 统计页
  await page.click('[data-route="stats"]');
  await sleep(1200);
  const kpiText = await page.$eval('#kpis', (el) => el.textContent);
  check('统计页 KPI 渲染', /记录条数/.test(kpiText) && /总个体数/.test(kpiText));
  const barCharts = await page.$$eval('.bar-chart-svg', (els) => els.length);
  check('潮区柱状图 2 个', barCharts === 2, `${barCharts}`);
  const hBars = await page.$$eval('.hbar-chart-svg', (els) => els.length);
  check('物种条形图 2 个', hBars === 2, `${hBars}`);
  const zoneRows = await page.$$eval('#zone-body tr', (els) => els.length);
  check('潮区统计表 3 行', zoneRows === 3, `${zoneRows}`);
  await page.screenshot({ path: join(SHOT_DIR, '08-stats.png') });

  // 报告预览
  await page.click('#btn-report-preview');
  await page.waitForSelector('.modal iframe', { timeout: 5000 });
  await sleep(1200);
  const reportLen = await page.evaluate(() => {
    const f = document.querySelector('.modal iframe');
    return f?.srcdoc?.length ?? 0;
  });
  check('报告预览 iframe 内含完整 HTML', reportLen > 20000, `${reportLen} chars`);
  await page.screenshot({ path: join(SHOT_DIR, '09-report-preview.png') });
  await page.click('.modal-foot [data-act="close"]');
  await sleep(400);

  // 全局上下文切换岸段
  await page.select('#ctx-section', 'sec-xitan');
  await sleep(1000);
  const ctxName = await page.$eval('#ctx-section', (el) => el.value);
  check('全局上下文切换到西滩', ctxName === 'sec-xitan', ctxName);
  await page.click('[data-route="tide"]');
  await sleep(1000);
  const tideName = await page.$eval('#chart-date', (el) => el.textContent);
  check('潮汐页跟随切换岸段', /西滩/.test(tideName), tideName);
  await page.screenshot({ path: join(SHOT_DIR, '10-xitan-tide.png') });
} catch (e) {
  console.error('SMOKE FATAL:', e);
  errors.push(`fatal: ${e.message}`);
  try {
    await page.screenshot({ path: join(SHOT_DIR, 'error.png') });
  } catch {
    /* ignore */
  }
} finally {
  await browser.close();
}

console.log('\n════════ 浏览器冒烟结果 ════════');
const failed = results.filter((r) => !r.ok);
console.log(`通过 ${results.length - failed.length}/${results.length}`);
if (consoleErrors.length) {
  console.log(`\n浏览器 console/page 错误 ${consoleErrors.length} 条：`);
  for (const e of consoleErrors.slice(0, 25)) console.log('  •', e);
} else {
  console.log('浏览器 console/page 错误：0');
}
if (failed.length || consoleErrors.length) {
  process.exit(1);
}
console.log('全部冒烟检查通过，截图见 scripts/shots/');
