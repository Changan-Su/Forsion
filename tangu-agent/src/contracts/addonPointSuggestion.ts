/** Only these fields may travel from a device to the store. A report describes one device. */
export interface AddonPointReport {
  parentId: string;
  parentVersion: string;
  viewId?: string;
  point: { kind: 'mount' | 'menu' | 'collection' | 'data' | 'selector'; name: string };
  count: number;
}

export interface AddonPointSuggestion extends AddonPointReport {
  kind: 'addon-point-suggestion';
  parent: { id: string; name: string };
  source: 'device';
  selfReported: true;
  /** Reports from distinct accounts. Never add their device counts together. */
  reportCount: number;
  sampleLine: string;
}

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const publicViewId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v);
export const publicPointName = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-z0-9][a-z0-9._-]{0,31}$/.test(v) && !/^\d+$/.test(v);
export const publicPluginVersion = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 64 && /^v?\d+(\.\d+){0,3}(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.test(v);

// A CSS identifier alone does not distinguish a UI location from a name or other user data.
const locationWords = new Set((
  'action actions anchor area bar body bottom btn button buttons card cards center column container content controls ' +
  'divider editor end face footer form grid group hdr head header icon input item items left list main menu nav navigation ' +
  'panel review right root row search section side sidebar slot start status tab tabs title tool toolbar tools top view wrapper'
).split(' '));

export function publicLocation(name: string): boolean {
  if (!publicPointName(name) || !/^[a-z0-9_-]+$/.test(name)) return false;
  const parts = name.replace(/[-_]?\d{1,2}$/, '').split(/[-_]+/);
  if (parts.length > 1 && ['ui', 'app', 'ext', 'fc'].includes(parts[0])) parts.shift();
  return parts.every(word => locationWords.has(word));
}

function example({ name, kind }: AddonPointReport['point']): string {
  switch (kind) {
    case 'menu': return `ctx.ui.contextMenu(at, items, { point: '${name}' })`;
    case 'collection': return `ctx.ext.collection('${name}')`;
    case 'data': return `ctx.ext.data('${name}', readData)`;
    default: return `ctx.ext.mount('${name}', ${name === 'toolbar' ? 'toolbarEl' : 'element'})`;
  }
}

/** Rebuild an allowlisted value for both the native inbox and the cloud channel. Never copy arbitrary code. */
export function parseAddonPointSuggestion(raw: unknown): AddonPointSuggestion | null {
  if (!object(raw) || raw.kind !== 'addon-point-suggestion' || raw.source !== 'device' || raw.selfReported !== true) return null;
  const { parent, parentId, parentVersion, viewId, point, count, reportCount, sampleLine } = raw;
  if (typeof parentId !== 'string' || !/^[0-9A-Za-z-]{1,36}$/.test(parentId) ||
      !object(parent) || parent.id !== parentId || typeof parent.name !== 'string' || !parent.name.trim() ||
      parent.name.length > 255 || /[\0\r\n\u2028\u2029]/.test(parent.name) || !publicPluginVersion(parentVersion) ||
      (viewId !== undefined && !publicViewId(viewId)) ||
      typeof count !== 'number' || !Number.isInteger(count) || count < 3 || count > 99 ||
      typeof reportCount !== 'number' || !Number.isSafeInteger(reportCount) || reportCount < 1 || !object(point)) return null;
  const { kind, name } = point;
  if (kind !== 'mount' && kind !== 'menu' && kind !== 'collection' && kind !== 'data' && kind !== 'selector') return null;
  if (!publicPointName(name) || (kind === 'selector' && !publicLocation(name)) || sampleLine !== example({ kind, name })) return null;
  return {
    kind: 'addon-point-suggestion', parent: { id: parentId, name: parent.name }, parentId, parentVersion,
    ...(viewId ? { viewId } : {}), point: { kind, name }, count, source: 'device', selfReported: true, reportCount, sampleLine,
  };
}
