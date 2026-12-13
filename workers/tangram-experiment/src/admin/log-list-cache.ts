// Admin-list metadata only. The owner remains authoritative for uncached rows
// and all mutations; a durable generation prevents stale in-flight cache fills.
import { readIndexKeys, PAGE_SIZE } from "./index-store.ts";
import type { IndexStorage } from "./index-store.ts";
import type { AdminSummary } from "./summary.ts";
import type { RecordReception } from "./participant-role.ts";

type ListRecord = Pick<AdminSummary, "recordId" | "status">;
export type LogListState = ListRecord & { interruptedAt: string | null; reception: RecordReception | null };
type OwnerCache = { generation: string; pending: string[]; records: LogListState[] };
export type LogListFill = { objectId: string; generation: string; records: LogListState[] };
const ownerKey = (id: string) => "log-list-owner:" + id;

function groupLogListRecords(items: AdminSummary[]) {
  const groups = new Map<string, ListRecord[]>();
  for (const { objectId, recordId, status } of items) {
    const group = groups.get(objectId) ?? [];
    group.push({ recordId, status }); groups.set(objectId, group);
  }
  return groups;
}

// If the optional cache is unavailable, retain the original authoritative
// owner read rather than failing an otherwise readable list.
export function uncachedLogList(items: AdminSummary[]) {
  return { hits: [] as LogListState[], misses: [...groupLogListRecords(items)].map(([objectId, records]) => ({
    objectId, generation: null, records,
  })) };
}

// Called inside the index transaction. Allocate a unique generation before
// asking any owner, so even a deletion that races a cold read invalidates it.
export async function prepareLogListCache(storage: IndexStorage, items: AdminSummary[]) {
  const groups = groupLogListRecords(items);
  const saved = await readIndexKeys<OwnerCache>(storage, [...groups.keys()].map(ownerKey));
  const updates: Record<string, OwnerCache> = {};
  const hits: LogListState[] = [];
  const misses: { objectId: string; generation: string | null; records: ListRecord[] }[] = [];
  for (const [objectId, records] of groups) {
    const key = ownerKey(objectId);
    let cache = saved.get(key);
    if (!cache) {
      cache = { generation: crypto.randomUUID(), pending: [], records: [] };
      updates[key] = cache;
    }
    const missing: ListRecord[] = [];
    const indexed = new Map(cache.records.map(record => [record.recordId, record]));
    for (const record of records) {
      const hit = indexed.get(record.recordId);
      if (!cache.pending.length && hit?.status === record.status) hits.push(hit);
      else missing.push(record);
    }
    if (missing.length) misses.push({ objectId, generation: cache.pending.length ? null : cache.generation, records: missing });
  }
  if (Object.keys(updates).length) await storage.put(updates);
  return { hits, misses };
}

export async function fillLogListCache(storage: IndexStorage, fills: LogListFill[]): Promise<void> {
  const saved = await readIndexKeys<OwnerCache>(storage, fills.map(fill => ownerKey(fill.objectId)));
  const updates: Record<string, OwnerCache> = {};
  for (const fill of fills) {
    const key = ownerKey(fill.objectId), cache = saved.get(key);
    if (!cache || cache.pending.length || cache.generation !== fill.generation) continue;
    const merged = new Map(cache.records.map(record => [record.recordId, record]));
    for (const record of fill.records) { merged.delete(record.recordId); merged.set(record.recordId, record); }
    updates[key] = { ...cache, records: [...merged.values()].slice(-PAGE_SIZE) };
  }
  if (Object.keys(updates).length) await storage.put(updates);
}

// Start invalidation before an administrative owner mutation, not afterward:
// an index-removal/upsert failure must never leave a valid stale cache.
export async function beginLogListMutation(storage: IndexStorage, objectId: string): Promise<string> {
  const key = ownerKey(objectId), cache = await storage.get<OwnerCache>(key);
  const token = crypto.randomUUID();
  await storage.put({ [key]: { generation: token, pending: [...(cache?.pending ?? []), token], records: [] } });
  return token;
}

export async function endLogListMutation(storage: IndexStorage, objectId: string, token: string): Promise<void> {
  const key = ownerKey(objectId), cache = await storage.get<OwnerCache>(key);
  if (!cache?.pending.includes(token)) return;
  const pending = cache.pending.filter(item => item !== token);
  if (pending.length) await storage.put({ [key]: { ...cache, pending } });
  else await storage.delete([key]); // Next list verifies the owner again.
}
