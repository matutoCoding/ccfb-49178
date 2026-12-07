/**
 * 全局应用状态与共享潮汐时钟。
 * - 岸段 / 日期 / 时钟时刻在所有页面间共享：潮汐页拖动曲线、三维页时间轴、
 *   样带页剖面使用同一 clockMs，且潮位都由 tideLevelAt 计算。
 * - 数据变更（岸段/样带/记录）落 IndexedDB 后刷新快照并通知页面。
 */
import { ensureSeeded, resetDemoData } from '../core/repository';
import * as db from '../core/db';
import { dayTideSummary, parseDateStr, DAY_MS } from '../core/tide';
import { chooseRecommendedDate } from '../core/seed';
import { makeStation } from '../core/tide';
import type { SampleRecord, ShoreSection, TransectLayout } from '../core/types';

export type RouteId = 'sections' | 'terrain' | 'tide' | 'transect' | 'records' | 'stats';

export interface AppState {
  ready: boolean;
  sections: ShoreSection[];
  transects: TransectLayout[];
  records: SampleRecord[];
  sectionId: string;
  dateStr: string;
  /** 共享潮汐时钟（毫秒时间戳，落在所选调查日 00:00–24:00） */
  clockMs: number;
  playing: boolean;
  /** 播放速度：模拟分钟 / 真实秒 */
  speedMinPerSec: number;
}

type ChangeListener = () => void;
type ClockListener = (tMs: number) => void;

/** 导入岸段缺少潮汐常数时使用的默认潮汐站（正规半日潮） */
export function defaultImportedStation(name: string): ShoreSection['station'] {
  const st = makeStation(
    `st-${name.slice(0, 8)}`,
    `${name}（默认调和常数）`,
    '导入岸段',
    '正规半日潮（沿用区域典型调和常数，可在潮汐页编辑）',
    [
      ['M2', '主太阴半日分潮', 28.9841, 1.25, 100],
      ['S2', '太阳半日分潮', 30.0, 0.42, 150],
      ['N2', '太阴半日分潮', 28.4397, 0.24, 50],
      ['K1', '太阴太阳全日分潮', 15.0411, 0.18, 200],
      ['O1', '太阴全日分潮', 13.943, 0.12, 140],
      ['M4', '浅海四分潮', 57.9682, 0.08, 290],
    ],
  );
  return st;
}

export class SurveyStore {
  state: AppState = {
    ready: false,
    sections: [],
    transects: [],
    records: [],
    sectionId: '',
    dateStr: '',
    clockMs: Date.now(),
    playing: false,
    speedMinPerSec: 30,
  };

  private changeListeners = new Set<ChangeListener>();
  private clockListeners = new Set<ClockListener>();
  private rafId = 0;
  private lastFrame = 0;

  async init(): Promise<void> {
    const snap = await ensureSeeded();
    this.state.sections = snap.sections;
    this.state.transects = snap.transects;
    this.state.records = snap.records;
    const first = snap.sections[0];
    this.state.sectionId = first?.id ?? '';
    this.state.dateStr = first?.recommendedDate ?? new Date().toISOString().slice(0, 10);
    this.seekToLow();
    this.state.ready = true;
    this.emitChange();
    this.startClockLoop();
  }

  /* ---------- 订阅 ---------- */
  onChange(fn: ChangeListener): () => void {
    this.changeListeners.add(fn);
    return () => this.changeListeners.delete(fn);
  }
  onClock(fn: ClockListener): () => void {
    this.clockListeners.add(fn);
    fn(this.state.clockMs);
    return () => this.clockListeners.delete(fn);
  }
  private emitChange(): void {
    this.changeListeners.forEach((fn) => fn());
  }
  private emitClock(): void {
    this.clockListeners.forEach((fn) => fn(this.state.clockMs));
  }

  /* ---------- 选择器 ---------- */
  get section(): ShoreSection | undefined {
    return this.state.sections.find((s) => s.id === this.state.sectionId);
  }
  get dayStart(): number {
    return parseDateStr(this.state.dateStr);
  }
  /** 当前岸段 + 日期对应的已保存样带（若有） */
  get savedTransect(): TransectLayout | undefined {
    const id = `TL-${this.state.sectionId}-${this.state.dateStr}`;
    return this.state.transects.find((t) => t.id === id);
  }
  transectsOfSection(sectionId: string): TransectLayout[] {
    return this.state.transects.filter((t) => t.sectionId === sectionId);
  }
  sectionName(id: string): string {
    return this.state.sections.find((s) => s.id === id)?.name ?? id;
  }

  /* ---------- 上下文动作 ---------- */
  setSection(id: string): void {
    if (id === this.state.sectionId) return;
    const sec = this.state.sections.find((s) => s.id === id);
    if (!sec) return;
    this.state.sectionId = id;
    this.state.dateStr = sec.recommendedDate;
    this.seekToLow();
    this.emitChange();
    this.emitClock();
  }

  setDate(dateStr: string): void {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return;
    if (dateStr === this.state.dateStr) return;
    this.state.dateStr = dateStr;
    this.seekToLow();
    this.emitChange();
    this.emitClock();
  }

  /** 把时钟定位到当前日的最低潮时刻（规划窗口中心） */
  seekToLow(): void {
    const sec = this.section;
    if (!sec) return;
    const sum = dayTideSummary(sec.station, this.state.dateStr);
    this.state.clockMs = sum.lowTideTime;
  }

  seekToExtreme(kind: 'high' | 'low'): void {
    const sec = this.section;
    if (!sec) return;
    const sum = dayTideSummary(sec.station, this.state.dateStr);
    this.state.clockMs = kind === 'high' ? sum.highest.t : sum.lowest.t;
    this.emitClock();
  }

  /** 手动设置时钟（拖动曲线/时间轴）；默认暂停播放以便细看 */
  setClock(tMs: number, pause = true): void {
    const start = this.dayStart;
    this.state.clockMs = Math.min(start + DAY_MS - 1000, Math.max(start, tMs));
    if (pause) this.state.playing = false;
    this.emitClock();
    this.emitChange();
  }

  togglePlay(): void {
    this.state.playing = !this.state.playing;
    if (this.state.playing && this.state.clockMs >= this.dayStart + DAY_MS - 2000) {
      this.state.clockMs = this.dayStart;
    }
    this.emitChange();
  }

  setSpeed(minPerSec: number): void {
    this.state.speedMinPerSec = minPerSec;
    this.emitChange();
  }

  /* ---------- 时钟循环 ---------- */
  private startClockLoop(): void {
    const loop = (now: number) => {
      const dt = this.lastFrame ? Math.min(100, now - this.lastFrame) : 16;
      this.lastFrame = now;
      if (this.state.playing) {
        this.state.clockMs += dt * this.state.speedMinPerSec * 60;
        const start = this.dayStart;
        if (this.state.clockMs >= start + DAY_MS) {
          this.state.clockMs = start + ((this.state.clockMs - start) % DAY_MS);
        }
        this.emitClock();
      }
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  /* ---------- 数据动作 ---------- */
  async saveSection(sec: ShoreSection): Promise<void> {
    await db.dbPut(db.STORE.sections, sec);
    const idx = this.state.sections.findIndex((s) => s.id === sec.id);
    if (idx >= 0) this.state.sections[idx] = sec;
    else this.state.sections = [...this.state.sections, sec].sort((a, b) => a.id.localeCompare(b.id));
    this.emitChange();
  }

  async deleteSection(id: string): Promise<void> {
    const sec = this.state.sections.find((s) => s.id === id);
    if (!sec?.builtin) {
      const tls = this.state.transects.filter((t) => t.sectionId === id);
      const recs = this.state.records.filter((r) => r.sectionId === id);
      await Promise.all([
        db.dbDelete(db.STORE.sections, id),
        ...tls.map((t) => db.dbDelete(db.STORE.transects, t.id)),
        ...recs.map((r) => db.dbDelete(db.STORE.records, r.id)),
      ]);
      this.state.sections = this.state.sections.filter((s) => s.id !== id);
      this.state.transects = this.state.transects.filter((t) => t.sectionId !== id);
      this.state.records = this.state.records.filter((r) => r.sectionId !== id);
      if (this.state.sectionId === id && this.state.sections[0]) {
        this.setSection(this.state.sections[0].id);
      } else {
        this.emitChange();
      }
    }
  }

  async saveTransect(tl: TransectLayout): Promise<void> {
    await db.dbPut(db.STORE.transects, tl);
    const idx = this.state.transects.findIndex((t) => t.id === tl.id);
    if (idx >= 0) this.state.transects[idx] = tl;
    else this.state.transects = [tl, ...this.state.transects];
    this.emitChange();
  }

  async saveRecord(rec: SampleRecord): Promise<void> {
    await db.dbPut(db.STORE.records, rec);
    const idx = this.state.records.findIndex((r) => r.id === rec.id);
    if (idx >= 0) this.state.records[idx] = rec;
    else this.state.records.push(rec);
    this.state.records.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    this.emitChange();
  }

  async deleteRecord(id: string): Promise<void> {
    await db.dbDelete(db.STORE.records, id);
    this.state.records = this.state.records.filter((r) => r.id !== id);
    this.emitChange();
  }

  async resetDemo(): Promise<void> {
    const snap = await resetDemoData();
    this.state.sections = snap.sections;
    this.state.transects = snap.transects;
    this.state.records = snap.records;
    this.state.sectionId = snap.sections[0].id;
    this.state.dateStr = snap.sections[0].recommendedDate;
    this.seekToLow();
    this.emitChange();
    this.emitClock();
  }

  /** 为导入的网格构造岸段对象 */
  buildImportedSection(name: string, grid: ShoreSection['grid']): ShoreSection {
    const id = `sec-imp-${Date.now().toString(36)}`;
    const station = defaultImportedStation(name);
    const sec: ShoreSection = {
      id,
      name,
      region: '自定义导入岸段',
      summary: `由用户导入的高程与底质网格（${grid.nx}×${grid.nz} 节点，点距 ${grid.dx.toFixed(1)}m）。潮汐采用区域典型调和常数，可在潮汐页编辑。`,
      grid,
      station,
      recommendedDate: '2026-07-15',
      defaultPlan: { alongPos: grid.length / 2, quadratCount: 9, areaM2: 1, placement: 'distance' },
      createdAt: Date.now(),
      builtin: false,
    };
    sec.recommendedDate = chooseRecommendedDate(station);
    return sec;
  }
}

export const store = new SurveyStore();
