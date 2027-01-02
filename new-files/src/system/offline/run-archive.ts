/**
 * Unlimited run history.
 *
 * The game keeps its own run history in localStorage and drops the oldest run
 * past 25. That list is left exactly as it is; every run is also copied here,
 * into IndexedDB, which has room for all of them. Nothing in this module ever
 * deletes a run except {@link clearRunArchive} (Clear All Data).
 *
 * Two object stores share one id: `summaries` holds the little that the list
 * and search screens need, `runs` holds the full session data.
 */

import type { RunEntry, RunHistoryData, SessionSaveData } from "#types/save-data";

const DB_NAME = "pkrOfflineRunArchive";
const DB_VERSION = 1;
const SUMMARY_STORE = "summaries";
const RUN_STORE = "runs";

/** Ability ids resolved while the run was live, one per party member. */
export interface ResolvedAbilities {
  ability: number;
  passive: number | null;
}

export interface RunSummary {
  id: string;
  user: string;
  timestamp: number;
  isVictory: boolean;
  isFavorite: boolean;
  /** Species (and fused species) of the party, for search. */
  species: number[];
}

export interface RunRecord {
  id: string;
  /** JSON of the run's `SessionSaveData`, in the same form the game stores it. */
  entry: string;
  abilities?: ResolvedAbilities[];
}

interface ArchiveDump {
  version: 1;
  summaries: RunSummary[];
  runs: RunRecord[];
}

export function runArchiveAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

export function runId(user: string, timestamp: number): string {
  return `${user}|${timestamp}`;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore(SUMMARY_STORE, { keyPath: "id" });
      db.createObjectStore(RUN_STORE, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(err => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function speciesOf(entry: SessionSaveData): number[] {
  const species = new Set<number>();
  for (const p of (entry.party ?? []) as any[]) {
    for (const id of [p?.species, p?.fusionSpecies]) {
      if (id) {
        species.add(Number(id));
      }
    }
  }
  return [...species];
}

/**
 * Copies into the archive every run of the game's own history that is not there
 * yet. Runs already archived are left alone, so this is safe to call often.
 */
export async function archiveRuns(
  user: string,
  history: RunHistoryData,
  abilities: Record<number, ResolvedAbilities[]> = {},
): Promise<void> {
  if (!runArchiveAvailable()) {
    return;
  }
  const db = await openDb();
  const existing = new Set(
    await result(db.transaction(SUMMARY_STORE).objectStore(SUMMARY_STORE).getAllKeys() as IDBRequest<IDBValidKey[]>),
  );
  const missing = Object.entries(history).filter(([ts]) => !existing.has(runId(user, Number(ts))));
  if (missing.length === 0) {
    return;
  }
  const tx = db.transaction([SUMMARY_STORE, RUN_STORE], "readwrite");
  for (const [ts, run] of missing as [string, RunEntry][]) {
    const timestamp = Number(ts);
    const id = runId(user, timestamp);
    const summary: RunSummary = {
      id,
      user,
      timestamp,
      isVictory: !!run.isVictory,
      isFavorite: !!run.isFavorite,
      species: speciesOf(run.entry),
    };
    const record: RunRecord = { id, entry: JSON.stringify(run.entry) };
    if (abilities[timestamp]) {
      record.abilities = abilities[timestamp];
    }
    tx.objectStore(SUMMARY_STORE).put(summary);
    tx.objectStore(RUN_STORE).put(record);
  }
  await done(tx);
}

/** This user's runs, newest first. */
export async function listRuns(user: string): Promise<RunSummary[]> {
  const db = await openDb();
  const all = await result<RunSummary[]>(db.transaction(SUMMARY_STORE).objectStore(SUMMARY_STORE).getAll());
  return all.filter(r => r.user === user).sort((a, b) => b.timestamp - a.timestamp);
}

export async function getRun(id: string): Promise<RunRecord | undefined> {
  const db = await openDb();
  return result<RunRecord | undefined>(db.transaction(RUN_STORE).objectStore(RUN_STORE).get(id));
}

export async function setFavorite(id: string, isFavorite: boolean): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(SUMMARY_STORE, "readwrite");
  const store = tx.objectStore(SUMMARY_STORE);
  const request = store.get(id);
  request.onsuccess = () => {
    if (request.result) {
      store.put({ ...request.result, isFavorite });
    }
  };
  await done(tx);
}

export async function clearRunArchive(): Promise<void> {
  if (!runArchiveAvailable()) {
    return;
  }
  const db = await openDb();
  const tx = db.transaction([SUMMARY_STORE, RUN_STORE], "readwrite");
  tx.objectStore(SUMMARY_STORE).clear();
  tx.objectStore(RUN_STORE).clear();
  await done(tx);
}

// ── Backup form ─────────────────────────────────────────────────────────────

const GZIP_PREFIX = "gz:";
const PLAIN_PREFIX = "json:";

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Runs bytes through a (de)compression stream. */
async function pipe(
  bytes: Uint8Array<ArrayBuffer>,
  through: CompressionStream | DecompressionStream,
): Promise<Uint8Array> {
  const writer = through.writable.getWriter();
  // Not awaited: writing only finishes as the other end is read.
  writer.write(bytes).catch(() => {});
  writer.close().catch(() => {});
  const reader = through.readable.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    chunks.push(next.value);
    length += next.value.length;
  }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

/** Gzips where the platform can; older WebViews keep plain JSON. */
export async function packArchive(json: string): Promise<string> {
  if (typeof CompressionStream === "undefined") {
    return PLAIN_PREFIX + json;
  }
  return GZIP_PREFIX + toBase64(await pipe(new TextEncoder().encode(json), new CompressionStream("gzip")));
}

export async function unpackArchive(packed: string): Promise<string> {
  if (packed.startsWith(PLAIN_PREFIX)) {
    return packed.slice(PLAIN_PREFIX.length);
  }
  if (!packed.startsWith(GZIP_PREFIX) || typeof DecompressionStream === "undefined") {
    throw new Error("This device cannot read the run history in the backup.");
  }
  const bytes = Uint8Array.from(atob(packed.slice(GZIP_PREFIX.length)), c => c.charCodeAt(0));
  return new TextDecoder().decode(await pipe(bytes, new DecompressionStream("gzip")));
}

/** The whole archive as one string for the cloud backup, or null when there is nothing to send. */
export async function exportRunArchive(): Promise<string | null> {
  if (!runArchiveAvailable()) {
    return null;
  }
  const db = await openDb();
  const tx = db.transaction([SUMMARY_STORE, RUN_STORE]);
  const [summaries, runs] = await Promise.all([
    result<RunSummary[]>(tx.objectStore(SUMMARY_STORE).getAll()),
    result<RunRecord[]>(tx.objectStore(RUN_STORE).getAll()),
  ]);
  if (summaries.length === 0) {
    return null;
  }
  const dump: ArchiveDump = { version: 1, summaries, runs };
  return packArchive(JSON.stringify(dump));
}

/**
 * Restores a backed-up archive. Runs in the backup replace the local copy of
 * the same run; runs only on this device are kept.
 */
export async function importRunArchive(packed: string): Promise<void> {
  if (!runArchiveAvailable()) {
    return;
  }
  const dump = JSON.parse(await unpackArchive(packed)) as ArchiveDump;
  const db = await openDb();
  const tx = db.transaction([SUMMARY_STORE, RUN_STORE], "readwrite");
  for (const summary of dump.summaries ?? []) {
    tx.objectStore(SUMMARY_STORE).put(summary);
  }
  for (const run of dump.runs ?? []) {
    tx.objectStore(RUN_STORE).put(run);
  }
  await done(tx);
}
