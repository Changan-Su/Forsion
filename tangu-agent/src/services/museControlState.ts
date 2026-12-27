/** What the admin-managed Muse layer looks like from outside: for the settings pages, and for the desktop host that reports it. */
import { clearMuseCache } from './museCacheKeepalive.js';
import { heartbeatStatus, resetHeartbeat } from './museHeartbeat.js';
import { kickMuse } from './muse.js';
import {
  CLOUD_BACKGROUND_MODEL, controlAccount, managedFields, readMuseControl, storeMuseControl,
  type ActiveHours, type ApplyResult, type MuseControlField, type MuseControlReason, type MuseControlSettings, type TimedMode,
} from './museControl.js';
import { effectiveMuseConfig } from './effectiveMuse.js';
import { loadSpecialAgentsConfig, resolveBackgroundModelId, type MuseConfig } from './specialAgentsConfig.js';
import { state } from './superAgent.js';
import { paused } from './superQuota.js';

/** `{ museControl }` for the settings pages, or `{}` when nothing is managed. `fields` are the ones to lock. */
export function museControlView(): { museControl?: { unreadable: boolean; fields: MuseControlField[]; settings: MuseControlSettings } } {
  const layer = readMuseControl();
  const fields = managedFields(layer);
  if (!fields.length) return {};
  return { museControl: { unreadable: layer.state === 'unreadable', fields, settings: layer.state === 'managed' ? layer.settings : {} } };
}

/** Only the fields the admin can manage. The model ID is the one free-form value. */
export interface MuseControlValues {
  heartbeat: TimedMode<'fixed'>;
  cache: TimedMode<'manual'>;
  activeHours: ActiveHours;
  model: { source: 'cloud-background' | 'explicit' | 'follow'; id: string | null };
}
export interface MuseControlSnapshot {
  v: 1;
  /** Account these values belong to; null = signed out, or the account changed while they were being read. */
  account: string | null;
  /** none = never managed on this computer for this account. */
  state: 'none' | 'managed' | 'released' | 'unreadable';
  revision: number | null;
  /** Why Muse is not running on these settings right now. */
  reason: MuseControlReason | null;
  effective: MuseControlValues;
  local: MuseControlValues;
}

const PERMIT_WAIT_MS = 6000;
const within = <T>(task: Promise<T>): Promise<T | undefined> => {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([task, new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), PERMIT_WAIT_MS); })])
    .catch(() => undefined).finally(() => clearTimeout(timer));
};

async function values(cfg: MuseConfig): Promise<MuseControlValues> {
  const mode = cfg.heartbeatMode ?? (cfg.heartbeatMinutes ? 'fixed' : 'off');
  const cache = cfg.cacheMode ?? (cfg.cacheKeepalive ? 'manual' : 'off');
  return {
    heartbeat: mode === 'fixed' ? { mode, minutes: cfg.heartbeatMinutes } : { mode },
    cache: cache === 'manual' ? { mode: cache, minutes: cfg.cacheKeepaliveMinutes } : { mode: cache },
    // Equal hours mean all day, see isWithinActiveHours.
    activeHours: cfg.activeHours && cfg.activeHours.start !== cfg.activeHours.end ? { start: cfg.activeHours.start, end: cfg.activeHours.end } : 'all',
    model: {
      source: cfg.modelId === CLOUD_BACKGROUND_MODEL ? 'cloud-background' : cfg.modelId ? 'explicit' : 'follow',
      id: (await within(resolveBackgroundModelId(cfg.modelId))) || null,
    },
  };
}

export async function museControlSnapshot(): Promise<MuseControlSnapshot> {
  const account = controlAccount() ?? null;
  const layer = readMuseControl();
  const cfg = effectiveMuseConfig();
  const [effective, local] = await Promise.all([values(cfg), values(loadSpecialAgentsConfig().muse)]);
  let reason: MuseControlReason | null = null;
  if (layer.state === 'unreadable') reason = 'read-failed';
  else if (layer.state === 'managed') {
    if (!cfg.enabled || paused(state(), 'muse')) reason = 'muse-off';
    else if (!effective.model.id) reason = 'model';
    else {
      const advice = await within(heartbeatStatus(cfg));
      if (advice?.reason === 'model' || advice?.reason === 'account') reason = advice.reason;
    }
  }
  return { v: 1, account: account === controlAccount() ? account : null, state: layer.state, revision: 'revision' in layer ? layer.revision : null, reason, effective, local };
}

export function applyMuseControl(owner: unknown, envelope: unknown): ApplyResult {
  const result = storeMuseControl(owner, envelope);
  if (result.ok && result.changed) {
    resetHeartbeat(); // drops the permit taken under the previous settings
    clearMuseCache();
    kickMuse();
  }
  return result;
}
