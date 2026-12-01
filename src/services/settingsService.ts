// Platform settings that admins can change at runtime. Values live in the
// `settings` collection; until an admin sets one, the environment variable (or a
// built-in default) applies. Values are cached and re-read at most once a minute,
// so every server instance picks up a change within about a minute.
import Setting from '../models/Setting';

export interface SettingDef {
  env: string;
  default: number;
  min: number;
  max: number;
  integer?: boolean;
}

export const SETTINGS: Record<string, SettingDef> = {
  commissionPercent: { env: 'PLATFORM_COMMISSION_PERCENT', default: 10, min: 0, max: 50 },
  freeCancelHours: { env: 'FREE_CANCEL_HOURS', default: 24, min: 0, max: 168, integer: true },
  lateCancelRefundPercent: { env: 'LATE_CANCEL_REFUND_PERCENT', default: 50, min: 0, max: 100, integer: true },
  autoConfirmHours: { env: 'AUTO_CONFIRM_HOURS', default: 72, min: 1, max: 720, integer: true },
};
export type SettingKey = keyof typeof SETTINGS;

const TTL_MS = 60_000;
let cache: Record<string, number> = {};
let loadedAt = 0;

const inRange = (def: SettingDef, n: number) =>
  Number.isFinite(n) && n >= def.min && n <= def.max && (!def.integer || Number.isInteger(n));

/** The current value: admin setting, then environment variable, then default. */
export const getSetting = (key: SettingKey): number => {
  const def = SETTINGS[key]!;
  if (key in cache) return cache[key]!;
  const raw = process.env[def.env];
  const env = raw === undefined || raw === '' ? NaN : Number(raw);
  return inRange(def, env) ? env : def.default;
};

/** Re-reads settings from the database if the cache is older than a minute. */
export const refreshSettings = async (force = false) => {
  if (!force && Date.now() - loadedAt < TTL_MS) return;
  const rows = await Setting.find({ key: { $in: Object.keys(SETTINGS) } }).lean();
  const next: Record<string, number> = {};
  for (const r of rows) {
    const n = Number(r.value);
    if (inRange(SETTINGS[r.key]!, n)) next[r.key] = n;
  }
  cache = next;
  loadedAt = Date.now();
};

/** Clears the cache (tests). */
export const resetSettingsCache = () => {
  cache = {};
  loadedAt = 0;
};

export const allSettings = () =>
  Object.fromEntries(Object.keys(SETTINGS).map((k) => [k, getSetting(k as SettingKey)])) as Record<SettingKey, number>;

/** Validates and saves changed settings. Returns an error message, or null. */
export const saveSettings = async (input: Record<string, unknown>, by: unknown): Promise<string | null> => {
  const changes: Record<string, number> = {};
  for (const [key, value] of Object.entries(input)) {
    const def = SETTINGS[key];
    if (!def) return `Unknown setting: ${key}`;
    const n = Number(value);
    if (value === '' || value === null || !inRange(def, n)) {
      return `${key} must be ${def.integer ? 'a whole number ' : ''}between ${def.min} and ${def.max}`;
    }
    changes[key] = n;
  }
  for (const [key, value] of Object.entries(changes)) {
    await Setting.updateOne({ key }, { $set: { value, updatedBy: by } }, { upsert: true });
  }
  await refreshSettings(true);
  return null;
};
