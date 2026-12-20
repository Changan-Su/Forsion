import { createHash } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, normalize } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { deps } from '../seams/runtime.js';
import { ProposalChanged } from './museCloudProposal.js';
import { AUTO_READ_CATEGORIES } from './inboxCategory.js';
import { loadSpecialAgentsConfig, updateMuseConfig, type MuseConfig } from './specialAgentsConfig.js';
import type { State, Preferences } from './superAgent.js';

const range = (minimum: number, maximum: number, description: string) => ({ type: 'integer', minimum, maximum, description });
const flag = (description: string) => ({ type: 'boolean', description });
const text = (maxLength: number, description: string) => ({ type: 'string', maxLength, description });
const oneOf = (values: readonly string[], description: string) => ({ type: 'string', enum: [...values], description });
const activity = {
  pace: range(15, 1440, 'Autonomous activity interval in minutes, distinct from heartbeat.'),
  cap: range(0, 100000000, 'Agent token cap, 0 inherits the shared limit.'),
  autonomy: oneOf(['work', 'guided', 'independent'], 'Autonomous activity mode.'),
  focus: text(800, 'Interests for autonomous activity. Empty clears.'),
  social: flag('Allow contact with other agents.'),
  feedRead: flag('Allow reading the Luoshu feed.'),
  share: flag('Allow local Luoshu drafts.'),
  autoShare: flag('Allow automatic publication if Luoshu also permits it.'),
  freezeGrowth: flag('Freeze growth.'),
  reviewSkill: oneOf(['', 'local:document-writing-cn', 'local:code-review', 'local:debugging-methodology', 'local:amadeus-note-format'], 'Review method.'),
  criterion: text(160, 'Evaluation criterion for existing research.'),
  visibleBrowser: flag('Use the visible browser for research.'),
  discover: flag('Allow discovery from existing research sources.'),
  exchange: flag('Allow discussion of existing research with other agents.'),
  shareFindings: flag('Allow use of existing research for Luoshu.'),
  repeatHours: oneOf(['0','6','24','168'], 'Research repeat interval in hours as a string. 0 runs once.'),
};

// The tool schema and the confirmation validator use the same closed set.
// Each card requests one setting, including the consequences of that change.
export const configFields = {
  enabled: flag('Enable or disable Muse background operation. For periodic heartbeats only use the heartbeat tool.'),
  modelId: text(200, 'Muse background model ID, empty follows background default.'),
  cacheKeepaliveMinutes: range(1, 10080, 'Select manual prompt cache refresh with this interval in minutes.'),
  chatStarters: flag('Suggest conversation starters.'),
  automationSuggestions: flag('Suggest automations.'),
  escalateTo: text(64, 'Agent slug for hard tasks, empty clears.'),
  mode: oneOf(['ask','agent','auto'], 'Approval tier. auto allows unattended commands and writes.'),
  addFolder: text(4096, 'Add one existing absolute directory specified by the user.'),
  removeFolder: text(4096, 'Remove one authorized absolute directory.'),
  inboxAutoRead: { type: 'array', items: oneOf(AUTO_READ_CATEGORIES, 'Category'), description: 'Replace categories allowed to be marked read automatically.' },
  inboxIgnored: { type: 'array', items: oneOf(AUTO_READ_CATEGORIES, 'Category'), description: 'Replace ignored categories.' },
  restartWindowHours: range(1,24,'Restart window in hours.'),
  maxRestartsPerWindow: range(0,100,'Maximum cycles in that window.'),
  maxIterationsPerCycle: range(1,500,'Maximum iterations per cycle.'),
  maxTodosPerWindow: range(0,100,'Maximum new todos per window.'),
  supervisorPollMinutes: range(1,240,'Supervisor poll interval in minutes.'),
  tokenBudgetWindowHours: range(1,168,'Shared token budget window in hours.'),
  maxTokensPerWindow: range(0,100000000,'Shared token budget. 0 disables the limit.'),
  ...activity,
};
type Key = keyof typeof configFields;
type Request = Record<string, unknown>;
type Change = { field: string; from: unknown; to: unknown };
type Super = typeof import('./superAgent.js');
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const invalid = () => { throw new ProposalChanged(); };
const safeText = (v: unknown): v is string => typeof v === 'string' && v === v.trim() &&
  !/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/u.test(v);
function requested(input: Request) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 1) throw new ProposalChanged();
  const key = Object.keys(input)[0] as Key;
  if (!Object.hasOwn(configFields, key)) throw new ProposalChanged();
  const spec = configFields[key];
  const value = input[key];
  if ('minimum' in spec) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < spec.minimum || value > spec.maximum) invalid();
  } else if ('enum' in spec) {
    if (!safeText(value) || !spec.enum.includes(value)) invalid();
  } else if ('items' in spec) {
    if (!Array.isArray(value) || value.some(x => !spec.items.enum.includes(x)) || new Set(value).size !== value.length) invalid();
  } else if ('maxLength' in spec) {
    if (!safeText(value) || value.length > spec.maxLength) invalid();
  } else if (typeof value !== 'boolean') invalid();
  return { key, value };
}

function account() {
  const owner = deps().brain.amadeus?.accountNamespace?.();
  if (owner !== null && (!owner || !/^[a-f0-9]{64}$/.test(owner))) invalid();
  return owner;
}

function folderIdentity(path: string) {
  try {
    const real = realpathSync(path);
    const info = statSync(real, { bigint: true });
    if (!isAbsolute(path) || !info.isDirectory() || normalize(path) !== real || real !== path) invalid();
    return [info.dev, info.ino, info.birthtimeNs].join(':');
  } catch { throw new ProposalChanged(); }
}

function localChanges(cur: MuseConfig, key: Key, value: unknown) {
  const changes: Change[] = [];
  const patch: Partial<MuseConfig> = {};

  if (key === 'addFolder' || key === 'removeFolder') {
    const path = String(value);
    if (!isAbsolute(path)) invalid();
    let folders = cur.allowedFolders.filter(x => x !== path);
    if (key === 'addFolder') {
      if (cur.allowedFolders.length >= 50 || folders.length !== cur.allowedFolders.length) invalid();
      folders = [...cur.allowedFolders, path];
    }
    patch.allowedFolders = folders;
  } else if (key === 'cacheKeepaliveMinutes') {
    patch.cacheMode = 'manual';
    patch.cacheKeepaliveMinutes = Number(value);
  } else {
    if (key === 'escalateTo' && value && (value === 'muse' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(String(value)))) invalid();
    if ((key === 'inboxAutoRead' || key === 'inboxIgnored') &&
        (value as string[]).some(x => (key === 'inboxAutoRead' ? cur.inboxIgnored : cur.inboxAutoRead).includes(x))) invalid();
    Object.assign(patch, { [key]: value });
  }
  for (const field of Object.keys(patch) as (keyof MuseConfig)[]) {
    if (!isDeepStrictEqual(cur[field], patch[field]) || (field === 'cacheKeepaliveMinutes' && cur.cacheMode !== 'manual'))
      changes.push({ field, from: cur[field], to: patch[field] });
  }
  // Removing a folder can promote the next one into the writable set. Bind the
  // resulting scope, but allow removal of a path that has already disappeared.
  const scope = patch.allowedFolders ?? (key === 'mode' || (key === 'enabled' && value) ? cur.allowedFolders : []);
  return { patch, changes, identity: scope.map(folderIdentity) };
}

function activityChanges(cur: MuseConfig, key: Key, value: unknown, mod: Super, s: State) {
  const before = { ...mod.defaults, ...s.profiles.muse, enabled: cur.enabled, model: cur.modelId };
  const next = structuredClone(s);
  const target = key === 'repeatHours' ? Number(value) : value;
  if (['discover','exchange','shareFindings','repeatHours'].includes(key) && !before.reading) invalid();
  mod.updatePreferences(next, 'muse', { enabled: cur.enabled, model: cur.modelId, [key]: target });
  const after = next.profiles.muse;
  if (after[key as keyof Preferences] !== target) invalid();
  const changes: Change[] = [];
  for (const field of Object.keys(mod.defaults) as (keyof Preferences)[]) {
    if (before[field] !== after[field]) changes.push({ field, from: before[field], to: after[field] });
  }
  return { changes, identity: hash(before), patch: {} };
}

const usesProfile = (key: string) => Object.hasOwn(activity, key) || key === 'enabled' || key === 'modelId';

function build(cur: MuseConfig, source: string, input: Request, mod?: Super, s?: State) {
  if (!source || typeof source !== 'string') invalid();
  const { key, value } = requested(input);
  const owner = account();
  if (cur.heartbeatMode === 'cloud' && (!owner || owner !== cur.heartbeatOwner)) invalid();
  const isActivity = Object.hasOwn(activity, key);
  const { changes, patch, identity } = mod && s && isActivity ? activityChanges(cur, key, value, mod, s) : localChanges(cur, key, value);
  if (!changes.length) invalid();
  const profile = s?.profiles.muse;
  const activates = (isActivity && cur.enabled && !profile?.enabled) ||
    (key === 'enabled' && value === true && !!profile);
  if (activates && mod) {
    const active = { ...mod.defaults, ...profile };
    for (const field of ['social', 'share', 'feedRead', 'autoShare'] as const) {
      if (active[field] && !changes.some(c => c.field === field)) changes.push({ field, from: false, to: true });
    }
  }
  const stamp = hash([owner, source, cur, key, value, changes, identity, profile]);
  const scope = key === 'mode' || key === 'enabled' ? { folders: cur.allowedFolders, mode: cur.mode } :
    key === 'addFolder' || key === 'removeFolder' ? { mode: cur.mode } : {};
  return { payload: { configProposal: { source, stamp, key, value, owner: hash(owner), ...(activates && { activates }), ...scope }, changes }, patch };
}

export async function configProposal(cur: MuseConfig, source: string, input: Request) {
  try {
    const { key, value } = requested(input);
    if (key === 'escalateTo' && value && !(await (await import('../agents/agentRegistry.js')).getAgent(String(value)))) invalid();
    const mod = usesProfile(key) ? await import('./superAgent.js') : undefined;
    const { payload } = build(cur, source, input, mod, mod?.state(undefined, undefined, true));
    return { payload };
  } catch {
    return { error: 'No proposal created. Request one changed, valid setting for this account. Use exact IDs and canonical absolute directory paths.' } as const;
  }
}

export function configVisible(payload: Request) {
  try { return (payload.configProposal as any)?.owner === hash(account()); } catch { return false; }
}

/** Prepare imports before the synchronous card transaction. All comparisons and writes are inside it. */
export async function configConfirmation(payload: Record<string, any>, expected?: string) {
  const { source, key, value, stamp }: { source: string; key: string; value: unknown; stamp: string } = payload.configProposal;
  if (!expected || expected !== stamp || typeof key !== 'string' || !Object.hasOwn(configFields, key)) invalid();
  if (key === 'escalateTo' && value && !(await (await import('../agents/agentRegistry.js')).getAgent(String(value)))) invalid();
  if (usesProfile(key)) {
    const mod = await import('./superAgent.js');
    if (key === 'enabled' || key === 'modelId') return () => {
      let undo: (() => void) | undefined;
      try {
        mod.state(s => {
          let previous: string | boolean;
          const saved = updateMuseConfig(cur => {
            const fresh = build(cur, source, { [key]: value }, mod, s);
            if (!isDeepStrictEqual(payload, fresh.payload)) invalid();
            previous = cur[key];
            return fresh.patch;
          }).muse;
          // Compensate a failed roster save without overwriting an intervening edit.
          undo = () => { updateMuseConfig(cur => {
            if (cur[key] !== saved[key]) invalid();
            return { [key]: previous };
          }); };
          if (s.profiles.muse) {
            if (key === 'enabled') s.profiles.muse.enabled = saved.enabled;
            else s.profiles.muse.model = saved.modelId;
          }
        });
      } catch (error) {
        undo?.();
        throw error;
      }
    };
    return () => mod.state(s => {
      const cur = loadSpecialAgentsConfig().muse;
      const fresh = build(cur, source, { [key]: value }, mod, s);
      if (!isDeepStrictEqual(payload, fresh.payload)) invalid();
      mod.bindIdentity(s, 'muse');
      mod.updatePreferences(s, 'muse', { enabled: cur.enabled, model: cur.modelId, [key]: key === 'repeatHours' ? Number(value) : value });
    });
  }
  return () => updateMuseConfig(cur => {
    const fresh = build(cur, source, { [key]: value });
    if (!isDeepStrictEqual(payload, fresh.payload)) invalid();
    return fresh.patch;
  });
}
