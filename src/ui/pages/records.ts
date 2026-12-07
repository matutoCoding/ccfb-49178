/** 采样记录页：按岸段/潮区/物种/关键词筛选，记录物种、个数、湿重；新增/编辑弹窗与样方级联；CSV 导出。 */
import type { PageContext, PageModule } from '../page-context';
import { el, esc, toast, openModal, downloadText } from '../dom';
import { filterRecords, recordsToCSV, computeTotals } from '../../core/stats';
import { buildTransect } from '../../core/transect';
import { SPECIES_NAMES, OBSERVERS, speciesInfo } from '../../core/species';
import { ZONE_META } from '../../core/terrain';
import { fmtHM } from '../../core/tide';
import type { SampleRecord, TransectLayout } from '../../core/types';

interface FilterState {
  sectionId: string; // 'all' or id
  zone: string;
  species: string;
  keyword: string;
}

const SED_LABEL: Record<string, string> = { mud: '淤泥', sand: '沙质', gravel: '砂砾', rock: '基岩' };

function confirmDelete(message: string): Promise<boolean> {
  return new Promise((resolve) => {
    const body = el(`<div style="font-size:14px;line-height:1.7">${esc(message)}</div>`);
    const modal = openModal('删除记录', body);
    const foot = el(`<div class="modal-foot">
      <button class="btn" data-act="cancel">取消</button>
      <button class="btn btn-danger" data-act="ok">确认删除</button>
    </div>`);
    modal.body.appendChild(foot);
    foot.querySelector('[data-act="cancel"]')!.addEventListener('click', () => { modal.close(); resolve(false); });
    foot.querySelector('[data-act="ok"]')!.addEventListener('click', () => { modal.close(); resolve(true); });
  });
}

export const recordsPage: PageModule = {
  mount(root: HTMLElement, ctx: PageContext): () => void {
    const store = ctx.store;
    const filter: FilterState = { sectionId: store.state.sectionId || 'all', zone: '', species: '', keyword: '' };
    let destroyed = false;

    root.innerHTML = `
      <div class="page-head">
        <div>
          <h2>🐚 采样记录</h2>
          <div class="sub">每个样方按物种记录个体数与湿重（克），数据保存在浏览器 IndexedDB。选择样方后自动带入潮区、高程与样方面积，统计与报告直接使用这些快照。</div>
        </div>
        <div class="head-actions">
          <button class="btn" id="btn-csv">⬇ 导出筛选结果 CSV</button>
          <button class="btn btn-primary" id="btn-add">＋ 新增采样记录</button>
        </div>
      </div>

      <div class="card">
        <div class="toolbar">
          <select id="f-section" style="min-width:200px"></select>
          <select id="f-zone">
            <option value="">全部潮区</option>
            <option value="high">高潮区</option>
            <option value="mid">中潮区</option>
            <option value="low">低潮区</option>
          </select>
          <select id="f-species"><option value="">全部物种</option></select>
          <input class="search-input" id="f-kw" type="search" placeholder="搜索物种 / 调查员 / 样方 / 备注"/>
          <span class="spacer"></span>
          <span class="pill-info" id="filter-summary"></span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr>
              <th>日期时间</th><th>岸段</th><th>样带/样方</th><th>潮区</th><th>底质</th>
              <th>物种</th><th class="num">个数</th><th class="num">湿重(g)</th><th>调查员</th><th>备注</th><th class="center">操作</th>
            </tr></thead>
            <tbody id="rec-body"></tbody>
          </table>
        </div>
      </div>`;

    const fSection = root.querySelector('#f-section') as HTMLSelectElement;
    const fZone = root.querySelector('#f-zone') as HTMLSelectElement;
    const fSpecies = root.querySelector('#f-species') as HTMLSelectElement;
    const fKw = root.querySelector('#f-kw') as HTMLInputElement;
    const recBody = root.querySelector('#rec-body') as HTMLElement;
    const filterSummary = root.querySelector('#filter-summary') as HTMLElement;

    function fillFilterOptions(): void {
      fSection.innerHTML =
        `<option value="all">全部岸段（${store.state.sections.length}）</option>` +
        store.state.sections.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
      fSection.value = filter.sectionId;
      const species = Array.from(new Set(store.state.records.map((r) => r.species))).sort();
      fSpecies.innerHTML = `<option value="">全部物种（${species.length}）</option>` +
        species.map((sp) => `<option value="${esc(sp)}">${esc(sp)}</option>`).join('');
      fSpecies.value = filter.species;
      fZone.value = filter.zone;
      fKw.value = filter.keyword;
    }

    function renderTable(): void {
      const rows = filterRecords(store.state.records, {
        sectionId: filter.sectionId,
        zone: (filter.zone || '') as '' | 'high' | 'mid' | 'low',
        species: filter.species,
        keyword: filter.keyword,
      }).sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));

      const totals = computeTotals(rows);
      filterSummary.textContent = `筛选 ${rows.length} 条 · ${totals.individuals} 个 · ${(totals.wetWeightG / 1000).toFixed(2)} kg`;

      if (rows.length === 0) {
        recBody.innerHTML = `<tr><td colspan="11">
          <div class="empty-state">
            <div class="empty-ico">🐚</div>
            <h4>暂无采样记录</h4>
            <p>点击右上角「新增采样记录」开始录入，或先在「样带布设」页保存样带方案。</p>
          </div></td></tr>`;
        return;
      }

      recBody.innerHTML = rows
        .map((r) => {
          const secName = store.sectionName(r.sectionId);
          const zoneCls = r.zone === 'high' ? 'badge-high' : r.zone === 'mid' ? 'badge-mid' : 'badge-low';
          const sedLabel = { mud: '淤泥', sand: '沙质', gravel: '砂砾', rock: '基岩' }[r.sediment] ?? r.sediment;
          return `<tr data-id="${esc(r.id)}">
            <td class="mono" style="white-space:nowrap">${r.date}<br/><span class="muted">${r.time}</span></td>
            <td style="white-space:nowrap">${esc(secName)}</td>
            <td style="white-space:nowrap"><span class="mono small">${esc(r.transectId.replace(/^TL-/, ''))}</span><br/><b>${esc(r.quadratId)}</b> <span class="muted small">h=${r.elevation.toFixed(2)}</span></td>
            <td><span class="badge ${zoneCls}">${ZONE_META[r.zone]?.label ?? r.zone}</span></td>
            <td><span class="tag">${sedLabel}</span></td>
            <td><b>${esc(r.species)}</b>${speciesInfo(r.species) ? `<br/><span class="small muted" style="font-style:italic">${esc(speciesInfo(r.species)!.latin)}</span>` : ''}</td>
            <td class="num"><b>${r.count}</b></td>
            <td class="num">${r.wetWeightG.toFixed(1)}</td>
            <td>${esc(r.observer)}</td>
            <td class="small muted" style="max-width:160px">${esc(r.note ?? '')}</td>
            <td><div class="row-actions">
              <button class="btn btn-sm" data-act="edit">编辑</button>
              <button class="btn btn-sm btn-danger" data-act="del">删除</button>
            </div></td>
          </tr>`;
        })
        .join('');

      recBody.querySelectorAll<HTMLTableRowElement>('tr[data-id]').forEach((tr) => {
        const id = tr.dataset.id!;
        tr.querySelector('[data-act="edit"]')!.addEventListener('click', () => openRecordForm(id));
        tr.querySelector('[data-act="del"]')!.addEventListener('click', async () => {
          const r = store.state.records.find((x) => x.id === id);
          if (!r) return;
          const ok = await confirmDelete(`确定删除记录「${r.date} ${r.time} ${r.species} × ${r.count}」吗？`);
          if (ok) {
            await store.deleteRecord(id);
            toast('记录已删除', 'success');
          }
        });
      });
    }

    /* ---------------- 新增/编辑表单 ---------------- */

    async function ensureTransect(sectionId: string): Promise<TransectLayout | undefined> {
      const sec = store.state.sections.find((s) => s.id === sectionId);
      if (!sec) return undefined;
      let tl = store.transectsOfSection(sectionId).find((t) => t.dateStr === sec.recommendedDate);
      if (!tl) {
        tl = buildTransect(sec, sec.recommendedDate);
        await store.saveTransect(tl);
      }
      return tl;
    }

    function openRecordForm(existingId?: string): void {
      const existing = existingId ? store.state.records.find((r) => r.id === existingId) : undefined;
      const form = el<HTMLFormElement>(`
        <form id="rec-form">
          <div class="form-row">
            <div class="field"><label>岸段 *</label>
              <select name="sectionId" id="rf-section"></select>
            </div>
            <div class="field"><label>样带方案 *</label>
              <select name="transectId" id="rf-transect"></select>
            </div>
          </div>
          <div class="form-row">
            <div class="field"><label>样方 *</label>
              <select name="quadratId" id="rf-quadrat"></select>
            </div>
            <div class="field"><label>物种 *</label>
              <input name="species" id="rf-species" list="species-list" placeholder="选择或输入物种名" required/>
              <datalist id="species-list">${SPECIES_NAMES.map((s) => `<option value="${esc(s)}"></option>`).join('')}</datalist>
            </div>
          </div>
          <div id="rf-quad-info" class="pill-info" style="margin-bottom:13px;flex-wrap:wrap"></div>
          <div class="form-row-3">
            <div class="field"><label>日期 *</label><input type="date" name="date" id="rf-date" required/></div>
            <div class="field"><label>时间 *</label><input type="time" name="time" id="rf-time" required/></div>
            <div class="field"><label>调查员</label>
              <input name="observer" id="rf-observer" list="observer-list" placeholder="姓名"/>
              <datalist id="observer-list">${OBSERVERS.map((o) => `<option value="${esc(o)}"></option>`).join('')}</datalist>
            </div>
          </div>
          <div class="form-row">
            <div class="field"><label>个体数（个）*</label><input type="number" name="count" id="rf-count" min="1" step="1" required/></div>
            <div class="field"><label>湿重（克，g）*</label><input type="number" name="wetWeightG" id="rf-weight" min="0" step="0.1" required/></div>
          </div>
          <div class="field"><label>备注</label><textarea name="note" id="rf-note" rows="2" placeholder="壳长、分布、底质、天气等补充信息（可选）"></textarea></div>
        </form>`);

      const modal = openModal(existing ? '编辑采样记录' : '新增采样记录', form, { wide: true });
      const foot = el(`<div class="modal-foot">
        <button class="btn" data-act="cancel">取消</button>
        <button class="btn btn-primary" data-act="save">${existing ? '保存修改' : '录入记录'}</button>
      </div>`);
      modal.body.appendChild(foot);

      const sectionSel = form.querySelector('#rf-section') as HTMLSelectElement;
      const transectSel = form.querySelector('#rf-transect') as HTMLSelectElement;
      const quadSel = form.querySelector('#rf-quadrat') as HTMLSelectElement;
      const quadInfo = form.querySelector('#rf-quad-info') as HTMLElement;
      const dateInput = form.querySelector('#rf-date') as HTMLInputElement;
      const timeInput = form.querySelector('#rf-time') as HTMLInputElement;
      const speciesInput = form.querySelector('#rf-species') as HTMLInputElement;
      const countInput = form.querySelector('#rf-count') as HTMLInputElement;
      const weightInput = form.querySelector('#rf-weight') as HTMLInputElement;
      const observerInput = form.querySelector('#rf-observer') as HTMLInputElement;
      const noteInput = form.querySelector('#rf-note') as HTMLTextAreaElement;

      sectionSel.innerHTML = store.state.sections
        .map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`)
        .join('');

      const fillTransects = (sectionId: string, selectedTransectId?: string) => {
        const tls = store.transectsOfSection(sectionId);
        transectSel.innerHTML = tls.length
          ? tls
              .map((t) => `<option value="${esc(t.id)}">${t.dateStr} · x=${t.alongPos.toFixed(0)}m · ${t.quadratCount}样方 · ${t.quadratAreaM2}m²</option>`)
              .join('')
          : '<option value="">（该岸段尚无样带，选择样方时自动生成默认方案）</option>';
        if (selectedTransectId && tls.some((t) => t.id === selectedTransectId)) {
          transectSel.value = selectedTransectId;
        }
        fillQuadrats();
      };

      const fillQuadrats = () => {
        const tl = store.state.transects.find((t) => t.id === transectSel.value);
        quadSel.innerHTML = tl
          ? tl.quadrats
              .map((q) => `<option value="${esc(q.id)}">${q.id}｜${q.zoneLabel}｜h=${q.elevation.toFixed(2)}m｜${SED_LABEL[q.sediment]}｜露滩 ${Math.round(q.exposureTotalMs / 3600000 * 10) / 10}h</option>`)
              .join('')
          : '<option value="">（请先选择/生成样带）</option>';
        if (existing?.quadratId) quadSel.value = existing.quadratId;
        updateQuadInfo();
      };

      function updateQuadInfo(): void {
        const tl = store.state.transects.find((t) => t.id === transectSel.value);
        const q = tl?.quadrats.find((qq) => qq.id === quadSel.value);
        if (!tl || !q) {
          quadInfo.textContent = '选择样方后自动带入潮区、高程、底质与样方面积';
          return;
        }
        quadInfo.innerHTML =
          `样方 <b>${q.id}</b> · <span class="badge badge-${q.zone === 'high' ? 'high' : q.zone === 'mid' ? 'mid' : 'low'}">${q.zoneLabel}</span> ` +
          `高程 <b class="mono">${q.elevation.toFixed(2)}m</b> · 底质 <b>${SED_LABEL[q.sediment]}</b> · 面积 <b class="mono">${tl.quadratAreaM2} m²</b> · ` +
          `全天露滩 <b>${fmtDurationShort(q.exposureTotalMs)}</b> · 窗口露滩 <b>${fmtDurationShort(q.exposureWindowMs)}</b>`;
        // 物种参考密度提示
        const info = speciesInfo(speciesInput.value.trim());
        if (info && !countInput.value) {
          const suggested = Math.round((info.densityRange[0] + info.densityRange[1]) / 2 * tl.quadratAreaM2);
          countInput.placeholder = `参考密度 ${info.densityRange[0]}–${info.densityRange[1]} ind/m²，本样方建议约 ${suggested} 个`;
        }
      }

      function fmtDurationShort(ms: number): string {
        const h = ms / 3600000;
        return h >= 1 ? `${h.toFixed(1)}h` : `${Math.round(ms / 60000)}min`;
      }

      // 初始值
      if (existing) {
        sectionSel.value = existing.sectionId;
        fillTransects(existing.sectionId, existing.transectId);
        quadSel.value = existing.quadratId;
        updateQuadInfo();
        dateInput.value = existing.date;
        timeInput.value = existing.time;
        speciesInput.value = existing.species;
        countInput.value = String(existing.count);
        weightInput.value = String(existing.wetWeightG);
        observerInput.value = existing.observer;
        noteInput.value = existing.note ?? '';
      } else {
        sectionSel.value = filter.sectionId !== 'all' && store.state.sections.some((s) => s.id === filter.sectionId)
          ? filter.sectionId
          : store.state.sections[0]?.id ?? '';
        fillTransects(sectionSel.value);
        const tl = store.transectsOfSection(sectionSel.value)[0];
        if (tl) {
          transectSel.value = tl.id;
          fillQuadrats();
          dateInput.value = tl.dateStr;
          // 默认时间取第一个中低潮样方的最佳时刻附近
          const q = tl.quadrats[Math.min(2, tl.quadrats.length - 1)];
          const best = q ? (q.windowIntervals[0] ? (q.windowIntervals[0].start + q.windowIntervals[0].end) / 2 : tl.lowTideTime) : tl.lowTideTime;
          timeInput.value = fmtHM(best);
        } else {
          dateInput.value = store.state.dateStr;
          timeInput.value = '10:00';
        }
        observerInput.value = OBSERVERS[0];
        countInput.value = '';
        weightInput.value = '';
      }

      sectionSel.addEventListener('change', () => fillTransects(sectionSel.value));
      transectSel.addEventListener('change', fillQuadrats);
      quadSel.addEventListener('change', updateQuadInfo);
      speciesInput.addEventListener('change', updateQuadInfo);

      foot.querySelector('[data-act="cancel"]')!.addEventListener('click', () => modal.close());
      foot.querySelector('[data-act="save"]')!.addEventListener('click', async () => {
        if (!form.reportValidity()) return;
        const sectionId = sectionSel.value;
        let tl = store.state.transects.find((t) => t.id === transectSel.value);
        let q = tl?.quadrats.find((qq) => qq.id === quadSel.value);
        if (!tl || !q) {
          // 自动生成该岸段推荐日默认样带
          tl = await ensureTransect(sectionId);
          q = tl?.quadrats[0];
        }
        if (!tl || !q) {
          toast('请先选择有效样方', 'error');
          return;
        }
        const species = speciesInput.value.trim();
        const count = Number(countInput.value);
        const wet = Math.round(Number(weightInput.value) * 10) / 10;
        if (!species || count < 1 || !Number.isFinite(wet) || wet < 0) {
          toast('请正确填写物种、个数与湿重', 'error');
          return;
        }
        const rec: SampleRecord = {
          id: existing?.id ?? `REC-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`,
          sectionId,
          transectId: tl.id,
          quadratKey: `${tl.id}:${q.id}`,
          quadratId: q.id,
          zone: q.zone,
          elevation: q.elevation,
          areaM2: tl.quadratAreaM2,
          alongPos: q.alongPos,
          crossPos: q.crossPos,
          sediment: q.sediment,
          date: dateInput.value,
          time: timeInput.value,
          species,
          count,
          wetWeightG: wet,
          observer: observerInput.value.trim() || '未署名',
          note: noteInput.value.trim() || undefined,
          createdAt: existing?.createdAt ?? Date.now(),
        };
        await store.saveRecord(rec);
        modal.close();
        toast(existing ? '记录已更新' : '采样记录已保存', 'success');
        renderTable();
      });
    }

    /* ---------------- 事件与订阅 ---------------- */
    fSection.addEventListener('change', () => { filter.sectionId = fSection.value; renderTable(); });
    fZone.addEventListener('change', () => { filter.zone = fZone.value; renderTable(); });
    fSpecies.addEventListener('change', () => { filter.species = fSpecies.value; renderTable(); });
    let kwTimer = 0;
    fKw.addEventListener('input', () => {
      window.clearTimeout(kwTimer);
      kwTimer = window.setTimeout(() => { filter.keyword = fKw.value; renderTable(); }, 180);
    });
    root.querySelector('#btn-add')!.addEventListener('click', () => openRecordForm());
    root.querySelector('#btn-csv')!.addEventListener('click', () => {
      const rows = filterRecords(store.state.records, {
        sectionId: filter.sectionId,
        zone: filter.zone as '' | 'high' | 'mid' | 'low',
        species: filter.species,
        keyword: filter.keyword,
      });
      if (rows.length === 0) { toast('当前筛选无记录可导出', 'error'); return; }
      const csv = '﻿' + recordsToCSV(rows, (id) => store.sectionName(id));
      downloadText(`采样记录_${new Date().toISOString().slice(0, 10)}.csv`, csv, 'text/csv');
      toast(`已导出 ${rows.length} 条记录 CSV`, 'success');
    });

    const unsub = store.onChange(() => {
      if (destroyed) return;
      fillFilterOptions();
      renderTable();
    });

    fillFilterOptions();
    renderTable();

    return () => {
      destroyed = true;
      window.clearTimeout(kwTimer);
      unsub();
    };
  },
};
