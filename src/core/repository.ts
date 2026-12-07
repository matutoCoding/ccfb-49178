/** 仓储引导：首次启动写入内置三段岸段与演示数据；重置演示数据。 */
import { buildSeedData, SEED_VERSION } from './seed';
import {
  dbBulkPut,
  dbClear,
  dbGetAll,
  loadSnapshot,
  metaGet,
  metaSet,
  STORE,
  type DatabaseSnapshot,
} from './db';

export async function ensureSeeded(): Promise<DatabaseSnapshot> {
  const version = await metaGet<string>('seedVersion');
  if (version === SEED_VERSION) {
    const [sections, transects, records] = await Promise.all([
      dbGetAll<DatabaseSnapshot['sections'][number]>(STORE.sections),
      dbGetAll<DatabaseSnapshot['transects'][number]>(STORE.transects),
      dbGetAll<DatabaseSnapshot['records'][number]>(STORE.records),
    ]);
    if (sections.length > 0) {
      return {
        sections: sections.sort((a, b) => a.id.localeCompare(b.id)),
        transects: transects.sort((a, b) => b.createdAt - a.createdAt),
        records: records.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)),
      };
    }
  }

  // 首次使用或版本升级且库为空：播种
  const existing = await dbGetAll(STORE.sections);
  if (existing.length === 0) {
    const data = buildSeedData();
    await dbBulkPut(STORE.sections, data.sections);
    await dbBulkPut(STORE.transects, data.transects);
    await dbBulkPut(STORE.records, data.records);
    await metaSet('seedVersion', SEED_VERSION);
  } else {
    await metaSet('seedVersion', SEED_VERSION);
  }
  return loadSnapshot();
}

/** 清空全部业务数据并重新生成内置演示数据 */
export async function resetDemoData(): Promise<DatabaseSnapshot> {
  await Promise.all([
    dbClear(STORE.sections),
    dbClear(STORE.transects),
    dbClear(STORE.records),
  ]);
  const data = buildSeedData();
  await dbBulkPut(STORE.sections, data.sections);
  await dbBulkPut(STORE.transects, data.transects);
  await dbBulkPut(STORE.records, data.records);
  await metaSet('seedVersion', SEED_VERSION);
  return loadSnapshot();
}
