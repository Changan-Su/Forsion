import { AmadeusConflictError, AmadeusNotFoundError, AmadeusTooLargeError, AMADEUS_MAX_FILE_BYTES, type AmadeusNotes } from '../../seams/cloudBrain.js';
import {
  isVaultSeq, readVaultText, validVaultFileId, validVaultPath, vaultFileKind, vaultHash,
  VAULT_WORK_MAX_BYTES, VaultWorkHttpError, VaultWorkScopeChangedError, VaultWorkTooLargeError, vaultScopeKey, type VaultLibraryScope, type VaultWriteGuard, type VaultFile, type VaultFileTicket, type VaultWorkRemote,
} from '../../core/amadeusWorkProtocol.js';

type Request = (path: string, init?: RequestInit, bytes?: number) => Promise<Response>;
type Ref = { libraryId: string; vaultId: string; prefix: string };
interface Library {
  id: string;
  vaultId: string;
  prefix: string;
  kind: 'default' | 'own' | 'legacy';
  bytes?: number;
  deleted?: unknown;
  split?: { state: string; toVaultId: string };
  splitFrom?: { vaultId: string; prefix: string };
}
interface Scope { library: Library; excluded: string[] }
const identity = (target: Scope): VaultLibraryScope => ({
  vaultId: target.library.vaultId, libraryId: target.library.id, prefix: target.library.prefix,
});

const hashLike = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const subpath = (prefix: string) => prefix.slice('Amadeus/'.length);
const under = (path: string, prefix: string) => path.startsWith(prefix) || path === prefix.slice(0, -1);
const urlFor = (vaultId: string, suffix: string) => `/api/amadeus/vaults/${encodeURIComponent(vaultId)}${suffix}`;
const queryPath = (path: string) => new URLSearchParams({ path });
const noFile = (error: unknown) => error instanceof VaultWorkHttpError && error.status === 404 && error.body.detail === 'file not found';

export async function bindHttpAmadeusLibrary(ref: Ref, request: Request, verificationSignal: AbortSignal): Promise<AmadeusNotes | null> {
  if (!validVaultFileId(ref.vaultId) || ref.vaultId === 'default') return null;
  let gone: VaultWorkHttpError | undefined;
  async function failure(response: Response): Promise<VaultWorkHttpError> {
    const body = await response.json().catch(() => null);
    const error = new VaultWorkHttpError(response.status, body && typeof body === 'object' ? body as Record<string, unknown> : {});
    if (error.status === 410) gone = error;
    return error;
  }
  async function json(response: Response): Promise<any> {
    if (!response.ok) throw await failure(response);
    return response.json();
  }
  async function libraries(signal?: AbortSignal): Promise<Library[]> {
    const j = await json(await request('/api/amadeus/libraries?include=moved,deleted', { signal }));
    if (!Array.isArray(j?.libraries)) throw new Error('Invalid Amadeus library list');
    return j.libraries;
  }
  function exact(entries: Library[]) {
    const matches = entries.filter(l => l?.id === ref.libraryId && l.vaultId === ref.vaultId && l.prefix === ref.prefix);
    return matches.length === 1 ? matches[0] : undefined;
  }
  function scope(library: Library, entries: Library[]): Scope {
    const excluded = library.kind === 'default' ? entries
      .filter(l => l?.kind === 'legacy' && l.vaultId === library.vaultId && l.prefix.startsWith('Amadeus/'))
      .map(l => subpath(l.prefix)) : [];
    return { library, excluded };
  }
  function movedScope(entries: Library[], from: Library, prefix: string, vaultId: string): Scope {
    const original = entries.find(l => l?.kind === 'legacy' && l.vaultId === from.vaultId && l.prefix === prefix &&
      l.split?.state === 'done' && l.split.toVaultId === vaultId);
    const destinations = entries.filter(l => l?.kind === 'own' && l.vaultId === vaultId && l.id === vaultId && l.prefix === 'Amadeus/' &&
      l.splitFrom?.vaultId === from.vaultId && l.splitFrom.prefix === prefix);
    if (!original || destinations.length !== 1 || vaultId === from.vaultId || !validVaultFileId(vaultId)) throw new Error('Unconfirmed Amadeus library move');
    if (destinations[0].deleted) {
      gone = new VaultWorkHttpError(410, { code: 'VAULT_DELETED' });
      throw gone;
    }
    return scope(destinations[0], entries);
  }

  const entries = await libraries(verificationSignal);
  const selection = exact(entries);
  if (!selection || !['own', 'default', 'legacy'].includes(selection.kind) ||
      (selection.kind === 'legacy' ? !/^Amadeus\/[^/]+\/$/.test(selection.prefix) || selection.id !== `${selection.vaultId}:${selection.prefix}`
        : selection.prefix !== 'Amadeus/' || selection.id !== selection.vaultId)) return null;

  let current = scope(selection, entries);
  if (selection.deleted) gone = new VaultWorkHttpError(410, { code: 'VAULT_DELETED' });

  async function checkedLibraries(signal?: AbortSignal): Promise<Library[]> {
    if (gone) throw gone;
    const timeout = AbortSignal.timeout(5_000);
    return libraries(signal ? AbortSignal.any([signal, timeout]) : timeout);
  }
  async function refreshLegacy(signal?: AbortSignal) {
    if (gone) throw gone;
    if (current.library.kind !== 'legacy') return;
    const latestEntries = await checkedLibraries(signal);
    const latest = exact(latestEntries);
    if (!latest) throw new Error('The original Amadeus library is unavailable');
    current = latest.split ? movedScope(latestEntries, latest, latest.prefix, latest.split.toVaultId) : scope(latest, latestEntries);
  }
  if (selection.split) {
    try { current = movedScope(entries, selection, selection.prefix, selection.split.toVaultId); }
    catch (error) { if (!gone) throw error; }
  }
  const initialMoveFrom = current.library !== selection ? vaultScopeKey(identity(scope(selection, entries))) : undefined;

  let writeScopeChanged = false;
  async function checkWriteScope() {
    if (writeScopeChanged) throw new VaultWorkScopeChangedError();
    const target = current;
    const verified = await checkedLibraries();
    const matches = verified.filter(l => l?.id === target.library.id && l.vaultId === target.library.vaultId &&
      l.kind === target.library.kind && l.prefix === target.library.prefix);
    if (matches.length === 1 && matches[0].deleted) {
      gone = new VaultWorkHttpError(410, { code: 'VAULT_DELETED' });
      throw gone;
    }
    if (matches.length !== 1 || matches[0].split ||
        JSON.stringify(scope(matches[0], verified).excluded.sort()) !== JSON.stringify([...target.excluded].sort())) {
      writeScopeChanged = true;
      throw new VaultWorkScopeChangedError();
    }
    if (current === target) current = scope(matches[0], verified);
  }
  function verifiedMoveFrom(location: string): boolean { return location === initialMoveFrom; }
  function checkTicket(ticket?: VaultFileTicket) {
    if (ticket && vaultScopeKey(ticket.scope) !== vaultScopeKey(identity(current)) &&
        !verifiedMoveFrom(vaultScopeKey(ticket.scope))) throw new VaultWorkScopeChangedError();
  }

  function toRemote(target: Scope, path: string): string {
    if (!validVaultPath(path) || target.excluded.some(p => under(path, p))) throw new Error('Path outside the selected Amadeus library');
    if (target.library.kind === 'legacy' && path === '.forsion-vault.md') throw new Error('Path outside the selected Amadeus library');
    return subpath(target.library.prefix) + path;
  }
  function fromRemote(target: Scope, path: string): string | undefined {
    const prefix = subpath(target.library.prefix);
    if (!path.startsWith(prefix)) return;
    const relative = path.slice(prefix.length);
    if (!relative || target.excluded.some(p => under(relative, p)) ||
        (target.library.kind === 'legacy' && relative === '.forsion-vault.md')) return;
    if (!validVaultPath(relative)) throw new Error('Invalid Amadeus file path');
    return relative;
  }

  async function route<T>(
    path: string, operation: (target: Scope, serverPath: string) => Promise<T>, guard?: VaultWriteGuard,
  ): Promise<T> {
    if (gone) throw gone;
    const target = current;
    const serverPath = toRemote(target, path);
    const at = (target: Scope, path: string) => guard
      ? guard.atDestination(identity(target), () => operation(target, path))
      : operation(target, path);
    try {
      return await at(target, serverPath);
    } catch (error) {
      if (!(error instanceof VaultWorkHttpError) || ![409, 423].includes(error.status) || error.body.code !== 'VAULT_MOVED') throw error;
      const { prefix, vaultId } = error.body;
      if (typeof prefix !== 'string' || !prefix.endsWith('/') || !validVaultPath(prefix.slice(0, -1)) ||
          !validVaultFileId(vaultId) || !serverPath.startsWith(prefix) ||
          target.library.kind !== 'legacy' || prefix !== subpath(target.library.prefix)) throw error;
      const destination = movedScope(await checkedLibraries(), target.library, `Amadeus/${prefix}`, vaultId);
      const newPath = serverPath.slice(prefix.length);
      current = destination;
      return at(destination, toRemote(destination, newPath));
    }
  }

  async function textRead(target: Scope, path: string) {
    const j = await json(await request(urlFor(target.library.vaultId, `/file?${queryPath(path)}`)));
    if (typeof j?.content !== 'string' || !isVaultSeq(j.seq) || !j.seq || !validVaultFileId(j.id)) {
      throw new Error('Invalid online Amadeus file response');
    }
    return { content: j.content as string, seq: j.seq, fileId: j.id };
  }
  async function textWrite(target: Scope, path: string, content: string, baseSeq: number, expectedFileId?: string) {
    const bytes = Buffer.byteLength(content);
    if (bytes > AMADEUS_MAX_FILE_BYTES) throw new AmadeusTooLargeError(path);
    const response = await request(urlFor(target.library.vaultId, '/file'), {
      method: 'PUT',
      body: JSON.stringify({ path, content, baseSeq, expectedFileId }),
    }, bytes);
    if (!response.ok) throw await failure(response);
    return response.json().catch(() => null) as Promise<{ seq?: unknown; fileId?: unknown; hash?: unknown } | null>;
  }
  function binaryForm(path: string, bytes: Buffer, baseSeq: number, fileId?: string) {
    const form = new FormData();
    form.set('path', path);
    form.set('baseSeq', String(baseSeq));
    if (fileId !== undefined) form.set('expectedFileId', fileId);
    form.set('file', new Blob([bytes as Uint8Array<ArrayBuffer>]), 'attachment');
    return form;
  }
  // The HTTP API does not advertise acceptance of expectedFileId. An empty
  // path is invalid on every server, including versions that ignore the ticket.
  const ticketSupport = new Set<string>();
  async function requireTicketCheck(target: Scope, operation: 'binary' | 'delete') {
    const vaultId = target.library.vaultId;
    const key = `${vaultId}:${operation}`;
    if (ticketSupport.has(key)) return;
    const response = operation === 'binary'
      ? await request(urlFor(vaultId, '/binary'), { method: 'POST', body: binaryForm('', Buffer.alloc(0), 0, '') })
      : await request(urlFor(vaultId, '/file?path=&baseSeq=1&expectedFileId='), { method: 'DELETE' });
    const error = await failure(response);
    if (error.status !== 400 || error.body.detail !== 'invalid expectedFileId') {
      if (error.status === 410) throw error;
      throw new Error('The server did not confirm file identity checks');
    }
    ticketSupport.add(key);
  }
  interface AttachmentRow { path: string; kind: string; deleted: boolean; busy: boolean; version: string; size: number; file: unknown }
  const attachmentIndex = new Map<string, Promise<AttachmentRow[]>>();
  async function attachmentRows(vaultId: string, ns: string) {
    let pending = attachmentIndex.get(vaultId);
    if (!pending) {
      pending = request(`/api/remotesync/content/${encodeURIComponent(ns)}`).then(json).then(j => {
        if (!Array.isArray(j?.nodes)) throw new Error('Invalid attachment identity response');
        return j.nodes;
      });
      attachmentIndex.set(vaultId, pending);
    }
    return pending;
  }
  async function readBinary(target: Scope, path: string, entry: VaultFile) {
    // /tree and /asset do not return the binary row id. Match content manifest
    // metadata against the tree before acquiring the bytes.
    const ns = target.library.kind === 'own' ? `vault-${target.library.vaultId}` : 'default';
    const rows = await attachmentRows(target.library.vaultId, ns);
    const matches = rows.filter(node => node?.path === `Amadeus/${path}` && node.kind === 'file' &&
      node.deleted === false && !node.busy && node.version === `${entry.seq}:${entry.hash}` && node.size === entry.size);
    if (matches.length !== 1 || !validVaultFileId(matches[0].file)) throw new Error('Unconfirmed attachment identity');
    const response = await request(urlFor(target.library.vaultId, `/asset?${new URLSearchParams({ ref: path })}`), {}, entry.size);
    if (!response.ok) throw await failure(response);
    if (Number(response.headers.get('content-length')) !== entry.size) throw new Error('Invalid attachment size');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length !== entry.size || vaultHash(bytes) !== entry.hash) throw new Error('Attachment changed during download');
    return { ...entry, bytes, fileId: matches[0].file as string, scope: identity(target) };
  }

  const work: VaultWorkRemote = {
    get bytes() { return current.library.bytes; },
    get scope() { return identity(current); },
    verifiedMoveFrom,
    checkWriteScope,
    async tree({ signal, metadataOnly } = {}) {
      attachmentIndex.clear();
      await refreshLegacy(signal);
      if (current.library.kind === 'default') {
        const entries = await checkedLibraries(signal);
        const latest = exact(entries);
        if (!latest) throw new Error('The default Amadeus library is unavailable');
        current = scope(latest, entries);
      }
      let target = current;
      let j = await json(await request(urlFor(target.library.vaultId, '/tree'), { signal }));
      if (target.library.kind === 'legacy' && Array.isArray(j?.moved) &&
          j.moved.some((m: any) => m?.prefix === subpath(target.library.prefix))) {
        await refreshLegacy(signal);
        if (current.library.kind === 'legacy') throw new Error('Unconfirmed Amadeus library move');
        target = current;
        j = await json(await request(urlFor(target.library.vaultId, '/tree'), { signal }));
      }
      if (!Array.isArray(j?.entries) || !isVaultSeq(j.seq)) throw new Error('Invalid Amadeus tree');
      const files = new Map<string, VaultFile>();
      let total = 0;
      for (const row of j.entries) {
        if (typeof row?.path !== 'string') throw new Error('Invalid Amadeus tree path');
        const relative = fromRemote(target, row.path);
        if (relative === undefined) continue;
        if (files.has(relative) || !isVaultSeq(row.seq) || !row.seq || !isVaultSeq(row.size) ||
            !hashLike(row.hash) || row.kind !== vaultFileKind(relative)) throw new Error('Invalid Amadeus tree entry');
        total += row.size;
        if (!metadataOnly && total > VAULT_WORK_MAX_BYTES) throw new VaultWorkTooLargeError();
        files.set(relative, { seq: row.seq, kind: row.kind, size: row.size, hash: row.hash });
      }
      return { cursor: j.seq as number, files };
    },
    async changes(since) {
      const before = current.library.id;
      await refreshLegacy();
      const target = current;
      if (target.library.id !== before) return { cursor: since, paths: new Set(), reset: true };
      const j = await json(await request(urlFor(target.library.vaultId, `/changes?since=${since}`)));
      if (!Array.isArray(j?.changes) || !isVaultSeq(j.seq)) throw new Error('Invalid Amadeus changes');
      const paths = new Set<string>();
      let reset = j.reset === true || j.seq < since;
      for (const change of j.changes) {
        if (typeof change?.path !== 'string' || (change.newPath !== null && typeof change.newPath !== 'string')) throw new Error('Invalid Amadeus change');
        for (const p of [change.path, change.newPath]) {
          if (p === null) continue;
          if (change.type === 'structure' || p.endsWith('/.forsion-vault.md')) reset = true;
          const relative = fromRemote(target, p);
          if (relative !== undefined) paths.add(relative);
        }
      }
      return { cursor: j.seq as number, paths, reset };
    },
    async read(path, entry) {
      if (gone) throw gone;
      if (entry?.kind === 'binary' || (!entry && vaultFileKind(path) === 'binary')) {
        const target = current;
        const remotePath = toRemote(target, path);
        let info = entry;
        if (!info) {
          attachmentIndex.delete(target.library.vaultId);
          const j = await json(await request(urlFor(target.library.vaultId, '/tree')));
          if (!Array.isArray(j?.entries)) throw new Error('Invalid Amadeus tree');
          const row = j.entries.find((candidate: any) => candidate?.path === remotePath);
          if (!row) return null;
          if (row.kind !== 'binary' || !isVaultSeq(row.seq) || !row.seq || !isVaultSeq(row.size) ||
              row.size > VAULT_WORK_MAX_BYTES || !hashLike(row.hash)) throw new Error('Invalid Amadeus attachment');
          info = { seq: row.seq, hash: row.hash, size: row.size, kind: 'binary' };
        }
        return readBinary(target, remotePath, info);
      }
      try {
        const file = await route(path, textRead);
        const bytes = Buffer.from(file.content);
        return { seq: file.seq, fileId: file.fileId, bytes, hash: vaultHash(bytes), size: bytes.length, kind: vaultFileKind(path), scope: identity(current) };
      } catch (error) { if (noFile(error)) return null; throw error; }
    },
    async write(path, bytes, base, guard) {
      await checkWriteScope();
      checkTicket(base);
      if (current.library.kind === 'default' && path.includes('/')) {
        throw new Error('The server cannot confirm this write stays within the default Amadeus library.');
      }
      const kind = vaultFileKind(path);
      const seq = base?.seq ?? 0;
      const fileId = base?.fileId;
      const hash = vaultHash(bytes);
      return route(path, async (target, remotePath) => {
        if (kind === 'binary') await requireTicketCheck(target, 'binary');
        const scope = identity(target);
        const write = async () => {
          await guard?.check();
          try {
            const reply = kind !== 'binary' ? await textWrite(target, remotePath, readVaultText(bytes), seq, fileId)
              : await json(await request(urlFor(target.library.vaultId, '/binary'), {
                method: 'POST', body: binaryForm(remotePath, bytes, seq, fileId),
              }, bytes.length));
            if (!confirmedWrite(reply, seq, fileId, hash)) throw new Error('Amadeus write result unconfirmed');
            const receipt = { seq: reply.seq, fileId: reply.fileId, hash, size: bytes.length, kind, scope } satisfies VaultFileTicket;
            guard?.observe?.(path, receipt);
            return receipt;
          } catch (error) {
            if (unknownWrite(error)) guard?.observe?.(path, null, scope);
            throw error;
          }
        };
        return guard?.publish ? guard.publish(scope, write) : write();
      }, guard);
    },
    // These addresses may change owners without changing the backing file's id.
    // The HTTP delete route currently has no atomic library-ownership predicate.
    removable: (path) => !(current.library.kind === 'legacy' || (current.library.kind === 'default' && path.includes('/'))),
    async remove(path, base, confirmed, guard) {
      await checkWriteScope();
      checkTicket(base);
      if (!work.removable!(path)) {
        throw new Error('The server cannot confirm this deletion stays within the selected Amadeus library.');
      }
      await route(path, async (target, remotePath) => {
        await requireTicketCheck(target, 'delete');
        const scope = identity(target);
        const remove = async () => {
          await guard?.check();
          const query = new URLSearchParams({ path: remotePath, baseSeq: String(base.seq), expectedFileId: base.fileId });
          try {
            await json(await request(urlFor(target.library.vaultId, `/file?${query}`), {
              method: 'DELETE', headers: confirmed ? { 'X-Amadeus-Delete-Confirmed': '1' } : {},
            }));
            guard?.observe?.(path, null, scope);
          } catch (error) {
            if (unknownWrite(error)) guard?.observe?.(path, null, scope);
            throw error;
          }
        };
        await (guard?.publish ? guard.publish(scope, remove) : remove());
      }, guard);
    },
  };

  return {
    work,
    async list() {
      await refreshLegacy();
      const target = current;
      const j = await json(await request(urlFor(target.library.vaultId, '/tree')));
      if (!Array.isArray(j?.pages) || !Array.isArray(j?.files)) throw new Error('Invalid online Amadeus tree response');
      const files = new Map<string, number>();
      for (const p of j.pages) {
        if (typeof p !== 'string') throw new Error('Invalid Amadeus note path');
        const relative = fromRemote(target, /\.md$/i.test(p) ? p : `${p}.md`);
        if (relative !== undefined) files.set(relative, 0);
      }
      for (const f of j.files) {
        if (typeof f?.path !== 'string') throw new Error('Invalid Amadeus file path');
        const relative = fromRemote(target, f.path);
        if (relative !== undefined && !files.has(relative)) files.set(relative, Number(f.size) || 0);
      }
      return Array.from(files, ([path, size]) => ({ path, size }));
    },
    async read(path) {
      await refreshLegacy();
      try { return { ...await route(path, textRead), scope: identity(current) }; }
      catch (error) { if (noFile(error)) throw new AmadeusNotFoundError(path); throw error; }
    },
    async write(path, content, opts) {
      try {
        const seq = opts?.baseSeq ?? 0;
        await checkWriteScope();
        if (current.library.kind === 'default' && path.includes('/')) {
          throw new Error('The server cannot confirm this write stays within the default Amadeus library.');
        }
        if (opts?.expectedScope && vaultScopeKey(opts.expectedScope) !== vaultScopeKey(identity(current))) throw new VaultWorkScopeChangedError();
        return await route(path, (target, remotePath) => {
          const scope = identity(target);
          const write = async () => {
            try {
              const j = await textWrite(target, remotePath, content, seq, opts?.expectedFileId);
              if (!isVaultSeq(j?.seq) || j.seq <= seq) throw new Error('Save result unconfirmed. Read the note to check its current contents before retrying.');
              const hash = vaultHash(Buffer.from(content));
              const receipt = confirmedWrite(j, seq, opts?.expectedFileId, hash) ? { fileId: j.fileId, hash, scope } : undefined;
              if (!receipt && opts?.expectedFileId && validVaultFileId(j.fileId) && j.fileId !== opts.expectedFileId) {
                throw new Error('Save result unconfirmed. Read the note to check its current contents before retrying.');
              }
              opts?.observe?.(path, receipt ? { ...receipt, seq: j.seq } : null, scope);
              return { seq: j.seq, ...(receipt ? { receipt } : {}) };
            } catch (error) {
              if (unknownWrite(error)) opts?.observe?.(path, null, scope);
              throw error;
            }
          };
          return opts?.publish ? opts.publish(scope, write) : write();
        });
      } catch (error) {
        if (error instanceof VaultWorkHttpError) {
          if (error.status === 409 && ['CONFLICT', 'EXISTS', undefined].includes(error.body.code as string | undefined)) {
            throw new AmadeusConflictError(Number(error.body.seq) || 0, String(error.body.content ?? ''));
          }
          if (error.status === 404 && noFile(error)) throw new AmadeusNotFoundError(path);
        }
        throw error;
      }
    },
  };
}

function confirmedWrite(reply: { seq?: unknown; fileId?: unknown; hash?: unknown } | null, seq: number, expectedFileId: string | undefined, hash: string):
  reply is { seq: number; fileId: string; hash: string } {
  return isVaultSeq(reply?.seq) && reply.seq > seq && validVaultFileId(reply.fileId) &&
    (expectedFileId === undefined || reply.fileId === expectedFileId) && reply.hash === hash;
}

function unknownWrite(error: unknown): boolean {
  return !(error instanceof VaultWorkHttpError) || error.status >= 500 || error.status === 408;
}
