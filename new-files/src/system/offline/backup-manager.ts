/**
 * The single module the game and UI talk to for cloud backups. Routes
 * `backupSave()` / `restoreFromBackup()` / `autoSyncCheckpoint()` to
 * whichever {@link BackupProvider} is currently active, and owns everything
 * provider-agnostic: which provider is selected, the debounce/dirty/safety
 * gating for auto-sync, payload collection, and per-provider fingerprint
 * storage.
 *
 * Adding a third provider later only requires a new class implementing
 * `BackupProvider` (see `backup-provider.ts`) and one line in {@link providers}
 * below — everything in this file, and the UI selector wired against it,
 * works for any number of providers already.
 */

import type { BackupProvider, RememberedFingerprint } from "#system/offline/backup-provider";
import {
  AUTO_SYNC_MIN_INTERVAL_MS,
  isSafeToAutoUpload,
  RUN_ARCHIVE_PAYLOAD_KEY,
  SYNC_STATE_KEY_PATTERN,
} from "#system/offline/backup-provider";
import { DropboxProvider } from "#system/offline/dropbox-backup";
import { GoogleDriveProvider } from "#system/offline/google-drive-backup";
import { exportRunArchive, importRunArchive } from "#system/offline/run-archive";

// Matches sessionData_<user>, sessionData1_<user> ... sessionData4_<user>.
const SESSION_KEY_PATTERN = /^sessionData\d*_/;

const ACTIVE_PROVIDER_KEY = "pkrOfflineSync_activeProvider";
const LAST_ATTEMPT_KEY = "pkrOfflineSync_lastAttempt";
const RESTORE_PROMPT_OFFERED_KEY = "pkrOfflineSync_restorePromptOffered";
const CONNECTED_PROVIDER_KEY = "pkrOfflineSync_connectedProvider";
const LAST_RESULT_KEY = "pkrOfflineSync_lastAutoSync";

/** Outcome of the most recent auto-sync that was actually due. */
export interface AutoSyncResult {
  at: number;
  ok: boolean;
  /** Text for the "Last Auto-Sync" row when the upload didn't happen; null on success. */
  reason: string | null;
}

/** First provider ever shipped — kept as the default for existing users, and the one whose fingerprint key stays unsuffixed (no migration). */
const DEFAULT_PROVIDER_ID = "google-drive";

let providers: BackupProvider[] = [new GoogleDriveProvider(), new DropboxProvider()];

/**
 * Test-only seam: substitutes the registered provider list with fakes so
 * backup-manager's routing/gating logic can be unit-tested without making
 * real HTTP calls through GoogleDriveProvider/DropboxProvider. Never called
 * by game or UI code.
 */
export function __setProvidersForTest(testProviders: BackupProvider[]): void {
  providers = testProviders;
}

/**
 * True once a local save has happened since the last successful upload (auto
 * or manual) — set by {@link autoSyncCheckpoint} every time it's invoked,
 * cleared only after a successful upload/restore. In-memory only: it only
 * needs to survive within one running session, and is intentionally not
 * per-provider — switching providers mid-session doesn't invent new local
 * changes to upload.
 */
let isDirty = false;

/** Every registered provider, in selector order. */
export function getProviders(): readonly BackupProvider[] {
  return providers;
}

export function getActiveProviderId(): string {
  return localStorage.getItem(ACTIVE_PROVIDER_KEY) ?? DEFAULT_PROVIDER_ID;
}

export function getActiveProvider(): BackupProvider {
  const id = getActiveProviderId();
  // Falls back to the first registered provider (Google Drive, in
  // production) rather than hardcoding a lookup for DEFAULT_PROVIDER_ID
  // specifically — covers a stored id that no longer matches any
  // registered provider (e.g. a removed third-party provider) without
  // assuming anything about which providers exist.
  return providers.find(p => p.id === id) ?? providers[0];
}

/**
 * Switches the active provider. Purely a local preference change — never
 * makes a network call, never triggers a download. The newly-active
 * provider's own authenticated state (if any) and remembered fingerprint are
 * untouched, so switching back later picks up right where it left off.
 */
export function switchProvider(id: string): void {
  localStorage.setItem(ACTIVE_PROVIDER_KEY, id);
}

function getFingerprintKey(providerId: string): string {
  return providerId === DEFAULT_PROVIDER_ID ? "pkrOfflineSync_fingerprint" : `pkrOfflineSync_${providerId}_fingerprint`;
}

/** Forgets a single provider's stored credentials and remembered fingerprint. */
async function forgetProvider(provider: BackupProvider): Promise<void> {
  await provider.signOut();
  localStorage.removeItem(getFingerprintKey(provider.id));
}

/**
 * Explicit "Disconnect Account" action: forgets the active provider's stored
 * credentials and remembered fingerprint, so a later reconnect always goes
 * through a full interactive sign-in (e.g. to pick up permission changes on
 * the OAuth app, rather than silently reusing a stale cached token).
 */
export async function disconnectActiveProvider(): Promise<void> {
  await forgetProvider(getActiveProvider());
  localStorage.removeItem(RESTORE_PROMPT_OFFERED_KEY);
  localStorage.removeItem(CONNECTED_PROVIDER_KEY);
  localStorage.removeItem(LAST_RESULT_KEY);
}

/**
 * Runs the active provider's interactive sign-in flow, and on success forgets
 * every *other* registered provider's stored credentials/fingerprint — so
 * successfully connecting a new provider always leaves exactly one provider
 * authenticated, never a stale leftover connection to whichever provider was
 * used previously.
 */
export async function authenticateActiveProvider(): Promise<void> {
  const active = getActiveProvider();
  await active.authenticate();
  await Promise.all(providers.filter(p => p.id !== active.id).map(p => forgetProvider(p)));
  localStorage.removeItem(RESTORE_PROMPT_OFFERED_KEY);
  localStorage.removeItem(LAST_RESULT_KEY);
  localStorage.setItem(CONNECTED_PROVIDER_KEY, active.id);
}

/**
 * Whether the player has connected the active provider on this device, whether
 * or not this session has signed in yet. Connections made before this was
 * recorded are recognised by the bookkeeping they left behind.
 */
export function isCloudBackupConfigured(): boolean {
  const connected = localStorage.getItem(CONNECTED_PROVIDER_KEY);
  if (connected !== null) {
    return connected === getActiveProvider().id;
  }
  return hasOfferedRestorePrompt() || getFingerprint(getActiveProvider().id) !== null;
}

let pendingRestore: Promise<boolean> | null = null;

/** Silently signs the active provider back in. Never prompts; concurrent callers share one attempt. */
export function restoreActiveSession(): Promise<boolean> {
  if (pendingRestore) {
    return pendingRestore;
  }
  const provider = getActiveProvider();
  pendingRestore = provider
    .tryRestoreSession()
    .then(restored => {
      if (restored) {
        localStorage.setItem(CONNECTED_PROVIDER_KEY, provider.id);
      }
      return restored;
    })
    .catch(err => {
      console.warn("pkr-offline: silent session restore failed:", err);
      return false;
    })
    .finally(() => {
      pendingRestore = null;
    });
  return pendingRestore;
}

/** Called once from main.ts, so auto-sync works without opening the Backup screen. */
export async function restoreSessionAtStartup(): Promise<void> {
  if (isCloudBackupConfigured()) {
    await restoreActiveSession();
  }
}

export function getLastAutoSync(): AutoSyncResult | null {
  try {
    const raw = localStorage.getItem(LAST_RESULT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    console.error("backup-manager: failed to read last auto-sync result", err);
    return null;
  }
}

function recordAutoSync(reason: string | null): AutoSyncResult {
  const result: AutoSyncResult = { at: Date.now(), ok: reason === null, reason };
  localStorage.setItem(LAST_RESULT_KEY, JSON.stringify(result));
  return result;
}

/**
 * Whether the "a backup was found, restore it?" prompt has already been
 * offered for the current connection. Persisted (not in-memory) because the
 * prompt's own "yes" path reloads the page — an in-memory flag would forget
 * it was already offered and re-ask on the very next silent
 * `tryRestoreSession()` reconnect. Cleared only by a genuinely new
 * connection ({@link authenticateActiveProvider}, which covers both a fresh
 * sign-in and switching to another provider) or an explicit
 * {@link disconnectActiveProvider}, so a silent reconnect of the *same*
 * already-known connection never re-triggers it.
 */
export function hasOfferedRestorePrompt(): boolean {
  return localStorage.getItem(RESTORE_PROMPT_OFFERED_KEY) === "1";
}

/** Marks the restore prompt as offered for the current connection — see {@link hasOfferedRestorePrompt}. */
export function markRestorePromptOffered(): void {
  localStorage.setItem(RESTORE_PROMPT_OFFERED_KEY, "1");
}

function getFingerprint(providerId: string): RememberedFingerprint | null {
  try {
    const raw = localStorage.getItem(getFingerprintKey(providerId));
    if (!raw) {
      return null;
    }
    return JSON.parse(raw);
  } catch (err) {
    console.error("backup-manager: failed to read sync fingerprint", err);
    return null;
  }
}

function setFingerprint(providerId: string, fingerprint: RememberedFingerprint): void {
  localStorage.setItem(getFingerprintKey(providerId), JSON.stringify(fingerprint));
}

function getLastAutoSyncAttempt(): number {
  const raw = localStorage.getItem(LAST_ATTEMPT_KEY);
  const parsed = raw ? Number(raw) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

function setLastAutoSyncAttempt(ms: number): void {
  localStorage.setItem(LAST_ATTEMPT_KEY, String(ms));
}

/** Reads the persisted "Include Current Run" toggle directly from the shared settings blob. */
function includeCurrentRunEnabled(): boolean {
  try {
    const raw = localStorage.getItem("settings");
    if (!raw) {
      return false;
    }
    const parsed = JSON.parse(raw);
    return parsed?.offline?.includeCurrentRun === true;
  } catch (err) {
    console.error("backup-manager: failed to read Include Current Run setting", err);
    return false;
  }
}

/**
 * Collect every localStorage key/value — session keys included only if the
 * "Include Current Run" toggle (Offline settings tab) is on. This module's
 * own local-only sync bookkeeping (`pkrOfflineSync_*`) is always excluded —
 * it describes this device's relationship to the active provider, not save
 * data, and must never be uploaded or restored. Provider-agnostic: every
 * provider uploads/downloads exactly this same payload shape.
 */
function collectBackupPayload(): Record<string, string> {
  const includeSession = includeCurrentRunEnabled();
  const payload: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key) {
      continue;
    }
    if (!includeSession && SESSION_KEY_PATTERN.test(key)) {
      continue;
    }
    if (SYNC_STATE_KEY_PATTERN.test(key)) {
      continue;
    }
    const value = localStorage.getItem(key);
    if (value !== null) {
      payload[key] = value;
    }
  }
  return payload;
}

/** {@link collectBackupPayload} plus the unlimited run history, which lives outside localStorage. */
async function collectFullPayload(): Promise<Record<string, string>> {
  const payload = collectBackupPayload();
  try {
    const runArchive = await exportRunArchive();
    if (runArchive) {
      payload[RUN_ARCHIVE_PAYLOAD_KEY] = runArchive;
    }
  } catch (err) {
    console.warn("backup-manager: backing up without the run history", err);
  }
  return payload;
}

/**
 * Uploads (or overwrites) the backup on the active provider, unconditionally
 * — this is the forced, manual "Backup Save" path, and always wins
 * regardless of what's currently remote, since it's a deliberate player
 * action. Throws if the active provider isn't authenticated.
 */
export async function backupSave(): Promise<void> {
  const provider = getActiveProvider();
  const outcome = await provider.upload(await collectFullPayload());
  if (outcome.status !== "uploaded") {
    // backupSave() never passes expectedFingerprint, so every provider's
    // upload() is unconditional here — a "conflict" outcome would mean a
    // provider implementation bug, not a real concurrent-write scenario.
    throw new Error(`${provider.displayName}: unexpected conflict on an unconditional backup save.`);
  }
  setFingerprint(provider.id, {
    headRevisionId: outcome.fingerprint.headRevisionId,
    md5Checksum: outcome.fingerprint.md5Checksum,
    syncToken: outcome.syncToken,
  });
  isDirty = false;
}

/**
 * Downloads and restores the active provider's existing backup, overwriting
 * every key it contains directly into localStorage (this module's own
 * `pkrOfflineSync_*` bookkeeping keys are skipped defensively). The caller is
 * still expected to force a reload afterward so the game actually picks up
 * the restored data. Manual-only — never called automatically.
 *
 * After a successful restore, the active provider's remembered fingerprint is
 * reset to match the just-downloaded file exactly — local now mirrors
 * remote, so there's nothing new to auto-upload until something actually
 * changes. Throws if there's no existing backup to restore from.
 */
export async function restoreFromBackup(): Promise<void> {
  const provider = getActiveProvider();
  const { data, fingerprint, syncToken } = await provider.download();

  for (const [key, value] of Object.entries(data)) {
    if (SYNC_STATE_KEY_PATTERN.test(key) || key === RUN_ARCHIVE_PAYLOAD_KEY) {
      continue;
    }
    localStorage.setItem(key, value);
  }

  const runArchive = data[RUN_ARCHIVE_PAYLOAD_KEY];
  if (runArchive) {
    // The saves are already back; a history that cannot be read does not undo that.
    await importRunArchive(runArchive).catch(err => console.warn("backup-manager: run history not restored", err));
  }

  setFingerprint(provider.id, {
    headRevisionId: fingerprint.headRevisionId,
    md5Checksum: fingerprint.md5Checksum,
    syncToken,
  });
  isDirty = false;
}

/**
 * Called by the patched wave-advance hook (patches/all/node/auto-drive-sync.js)
 * every 5 waves — the same cadence the online game itself checkpoints on.
 * Uploads only if: the active provider is signed in (a silent sign-in is tried
 * first if the player has connected it), the minimum debounce interval has
 * elapsed since the last attempt, AND the anti-overwrite safety check passes.
 *
 * Resolves to null when no upload was due (not set up, or inside the debounce
 * window), otherwise to what happened. Never throws — a network hiccup can
 * never interrupt gameplay.
 */
export async function autoSyncCheckpoint(): Promise<AutoSyncResult | null> {
  isDirty = true;

  const provider = getActiveProvider();

  if (!provider.isAuthenticated() && !isCloudBackupConfigured()) {
    return null;
  }
  if (Date.now() - getLastAutoSyncAttempt() < AUTO_SYNC_MIN_INTERVAL_MS) {
    return null;
  }
  if (!isDirty) {
    return null;
  }

  try {
    // Covers a startup sign-in that failed (e.g. offline at launch) and a
    // session that expired and couldn't be renewed at the time.
    if (!provider.isAuthenticated() && !(await restoreActiveSession())) {
      return recordAutoSync("Failed: not signed in");
    }

    const remote = await provider.getRemoteFingerprint();
    const remembered = getFingerprint(provider.id);

    if (!isSafeToAutoUpload(remembered, remote)) {
      // A remote write exists that this device doesn't know about — skip
      // rather than clobber it. Still record the attempt so a busy stretch of
      // checkpoints doesn't retry the (cheap, but not free) metadata lookup
      // every single wave.
      setLastAutoSyncAttempt(Date.now());
      return recordAutoSync("Skipped: cloud differs");
    }

    // `exactOptionalPropertyTypes` forbids explicitly assigning `undefined`
    // to an optional property, so the `{ expectedFingerprint }` object is
    // only constructed when there's an actual remote fingerprint to attach.
    const outcome = remote
      ? await provider.upload(await collectFullPayload(), { expectedFingerprint: remote })
      : await provider.upload(await collectFullPayload());

    if (outcome.status === "conflict") {
      // Only reachable for providers with real conditional-write support
      // (Dropbox): a concurrent write landed between the pre-check and this
      // upload — treat exactly like the safety check having failed.
      setLastAutoSyncAttempt(Date.now());
      return recordAutoSync("Skipped: cloud differs");
    }

    setFingerprint(provider.id, {
      headRevisionId: outcome.fingerprint.headRevisionId,
      md5Checksum: outcome.fingerprint.md5Checksum,
      syncToken: outcome.syncToken,
    });
    setLastAutoSyncAttempt(Date.now());
    isDirty = false;
    return recordAutoSync(null);
  } catch (err) {
    console.warn("pkr-offline: auto-sync checkpoint failed, will retry at the next checkpoint:", err);
    return recordAutoSync(provider.isAuthenticated() ? "Failed: upload error" : "Failed: not signed in");
  }
}

/**
 * Downloads the active provider's existing backup (if any) purely to read
 * the embedded save's last-played time — doesn't write anything to
 * localStorage. Used by the "Last Backup Played" info row and by the
 * sign-in restore prompt (to decide whether there's anything worth offering
 * to restore). Returns null if there's no backup yet, rather than throwing.
 */
export async function getRemoteLastPlayed(): Promise<string | null> {
  const provider = getActiveProvider();

  const remote = await provider.getRemoteFingerprint();
  if (!remote) {
    return null;
  }

  const { data } = await provider.download();
  const rawSystemData = data["data_Guest"];
  if (!rawSystemData) {
    return null;
  }

  try {
    const json = decodeURIComponent(atob(rawSystemData));
    const saveData = JSON.parse(json);
    return saveData?.timestamp ? new Date(saveData.timestamp).toLocaleString() : null;
  } catch (err) {
    console.error("backup-manager: failed to parse embedded save data from backup", err);
    return null;
  }
}
