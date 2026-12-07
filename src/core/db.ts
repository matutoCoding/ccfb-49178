/**
 * IndexedDB 持久化层：岸段 / 样带方案 / 采样记录 / 元信息 四个对象仓库。
 * 所有调查数据保存在浏览器本地，不上传服务器。
 */
import type { SampleRecord, ShoreSection, TransectLayout } from './types';

const DB_NAME = 'intertidal-survey-db';
const DB_VERSION = 1;

export const STORE = {
  sections: 'sections',
  transects: 'transects',
  records: 'records',
  meta: 'meta',
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE.sections)) {
        db.createObjectStore(STORE.sections, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE.transects)) {
        const st = db.createObjectStore(STORE.transects, { keyPath: 'id' });
        st.createIndex('sectionId', 'sectionId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE.records)) {
        const st = db.createObjectStore(STORE.records, { keyPath: 'id' });
        st.createIndex('sectionId', 'sectionId', { unique: false });
        st.createIndex('transectId', 'transectId', { unique: false });
        st.createIndex('date', 'date', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE.meta)) {
        db.createObjectStore(STORE.meta, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 打开失败'));
  });
  return dbPromise;
}

function tx<T>(storeName: string, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const txn = db.transaction(storeName, mode);
        const store = txn.objectStore(storeName);
        let result: T;
        try {
          const req = run(store);
          if (req) {
            req.onsuccess = () => {
              result = req.result as T;
            };
            req.onerror = () => reject(req.error);
          }
        } catch (e) {
          reject(e);
          return;
        }
        txn.oncomplete = () => resolve(result as T);
        txn.onerror = () => reject(txn.error);
        txn.onabort = () => reject(txn.error ?? new Error('事务中止'));
      }),
  );
}

export function dbGetAll<T>(storeName: string): Promise<T[]> {
  return tx<T[]>(storeName, 'readonly', (store) => store.getAll() as IDBRequest<T[]>);
}

export function dbPut<T extends { id: string }>(storeName: string, value: T): Promise<void> {
  return tx<void>(storeName, 'readwrite', (store) => {
    store.put(value);
  });
}

/** 写入不带 id 主键约束的对象（如 meta 仓库以 key 为主键） */
export function dbPutValue<T>(storeName: string, value: T): Promise<void> {
  return tx<void>(storeName, 'readwrite', (store) => {
    store.put(value);
  });
}

export function dbBulkPut<T extends { id: string }>(storeName: string, values: T[]): Promise<void> {
  return openDB().then(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const txn = db.transaction(storeName, 'readwrite');
        const store = txn.objectStore(storeName);
        for (const v of values) store.put(v);
        txn.oncomplete = () => resolve();
        txn.onerror = () => reject(txn.error);
        txn.onabort = () => reject(txn.error ?? new Error('批量写入中止'));
      }),
  );
}

export function dbDelete(storeName: string, id: string): Promise<void> {
  return tx<void>(storeName, 'readwrite', (store) => {
    store.delete(id);
  });
}

export function dbClear(storeName: string): Promise<void> {
  return tx<void>(storeName, 'readwrite', (store) => {
    store.clear();
  });
}

export interface MetaEntry {
  key: string;
  value: unknown;
}

export async function metaGet<T>(key: string): Promise<T | undefined> {
  const entry = await tx<MetaEntry | undefined>(STORE.meta, 'readonly', (store) =>
    store.get(key) as IDBRequest<MetaEntry | undefined>,
  );
  return entry?.value as T | undefined;
}

export function metaSet(key: string, value: unknown): Promise<void> {
  return dbPutValue(STORE.meta, { key, value } as MetaEntry);
}

/* ---------------- 领域仓储 ---------------- */

export interface DatabaseSnapshot {
  sections: ShoreSection[];
  transects: TransectLayout[];
  records: SampleRecord[];
}

export async function loadSnapshot(): Promise<DatabaseSnapshot> {
  const [sections, transects, records] = await Promise.all([
    dbGetAll<ShoreSection>(STORE.sections),
    dbGetAll<TransectLayout>(STORE.transects),
    dbGetAll<SampleRecord>(STORE.records),
  ]);
  return {
    sections: sections.sort((a, b) => a.id.localeCompare(b.id)),
    transects: transects.sort((a, b) => b.createdAt - a.createdAt),
    records: records.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)),
  };
}
