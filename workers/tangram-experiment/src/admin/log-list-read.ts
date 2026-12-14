// List reads must reconcile against owners: an owner-first deletion may have
// committed while every write to the global index was unavailable. Never cache
// an absence of tombstones or an active state across requests at the index.
import type { AdminSummary } from "./summary.ts";
import type { RecordReception } from "./participant-role.ts";
import { isAdminTermination } from "../../../../dialogue-model/runtime/v2/admin-termination.ts";

export type AdminListRecord = Pick<AdminSummary, "recordId" | "status">;
type OwnerListState = {
  deleted: string[];
  interrupted: { recordId: string; at: string }[];
  receptionLinks: (RecordReception & { recordId: string })[];
};

export const LOG_LIST_OWNER_CONCURRENCY = 4;

/** One RPC per distinct owner, with bounded concurrency and prompt RPC disposal. */
export async function readLogListOwners(items: readonly AdminSummary[],
  read: (objectId: string, records: AdminListRecord[]) => Promise<OwnerListState | undefined>) {
  const grouped = new Map<string, AdminListRecord[]>();
  for (const { objectId, recordId, status } of items) {
    const group = grouped.get(objectId) ?? [];
    group.push({ recordId, status });
    grouped.set(objectId, group);
  }
  const entries = [...grouped];
  const results = new Array<OwnerListState | undefined>(entries.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(LOG_LIST_OWNER_CONCURRENCY, entries.length) }, async () => {
    while (cursor < entries.length) {
      const i = cursor++, [objectId, records] = entries[i];
      const value = await read(objectId, records);
      try { results[i] = structuredClone(value); }
      finally {
        const dispose = (value as { [Symbol.dispose]?: () => void } | undefined)?.[Symbol.dispose];
        if (typeof dispose === "function") dispose.call(value);
      }
    }
  }));
  return results;
}

/** Native DO multi-get avoids serial per-record reads. Keep large archives
 * only for one bounded batch and retain only the interruption projection.
 * Older synthetic adapters can lack the overload; real errors propagate. */
type ArchiveReadStorage = {
  get<T = unknown>(keys: string[]): Promise<Map<string, T>>;
  get<T = unknown>(key: string): Promise<T | undefined>;
};

export async function readLogListInterruptions(storage: ArchiveReadStorage, recordIds: readonly string[]) {
  const ids = [...new Set(recordIds)];
  const interrupted: { recordId: string; at: string }[] = [];
  const batchSize = 12;
  for (let offset = 0; offset < ids.length; offset += batchSize) {
    const batch = ids.slice(offset, offset + batchSize);
    const keys = batch.map(id => "record:" + id);
    const project = (recordId: string, record: Record<string, unknown> | undefined) => {
      if (record?.recordId === recordId && record.status === "interrupted" && isAdminTermination(record.termination)) {
        interrupted.push({ recordId, at: record.termination.at });
      }
    };
    const values = await storage.get<Record<string, unknown>>(keys);
    if (values instanceof Map) {
      for (const [i, key] of keys.entries()) project(batch[i], values.get(key));
    } else {
      if (values !== undefined) throw new Error("invalid_archive_read");
      const entries = await Promise.all(keys.map(key => storage.get<Record<string, unknown>>(key)));
      for (const [i, record] of entries.entries()) project(batch[i], record);
    }
  }
  return interrupted;
}
