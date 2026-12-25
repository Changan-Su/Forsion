/**
 * Which tool folders a workspace command may read, derived from PATH.
 *
 * A PATH entry is never opened as a whole just because it is on PATH: `~/.local/bin` sits next to `~/.local/share`,
 * `/opt/homebrew/bin` next to `/opt/homebrew/etc` and `var`. Each known tool is followed to its real file and only the
 * folders that tool ships with are listed. Anything unrecognised is left out, which costs a missing command, not a leak.
 */
import { accessSync, constants, existsSync, readdirSync, readlinkSync, lstatSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

export interface WorkspaceToolchain {
  /** PATH inside the sandbox: canonical folders, original order. */
  path: string[];
  /** Canonical folders readable with everything below them. */
  dirs: string[];
  /** Canonical single files. */
  files: string[];
  /** Symlinks that have to resolve on the way to a tool (canonical parent + link name). */
  links: Array<{ path: string; target: string }>;
}

const SYSTEM_BIN = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
/** Only where Homebrew really is: /usr/local without a Cellar is the owner's own folder. */
const BREW_PREFIXES = ['/opt/homebrew', '/usr/local', '/home/linuxbrew/.linuxbrew'];
/** Never `etc` or `var`: service configuration and databases live there. */
const BREW_FOLDERS = ['bin', 'sbin', 'lib', 'libexec', 'opt', 'Cellar', 'share', 'include', 'Frameworks'];
/** Public parts of `etc/openssl@<version>`; its `private` folder is for keys. Programs built on it stop when the configuration is refused. */
const OPENSSL_PUBLIC = ['openssl.cnf', 'cert.pem', 'certs'];
const NODE_PACKAGES = ['npm', 'corepack', 'pnpm', 'yarn'];
const TOOLS = ['node', 'npm', 'npx', 'corepack', 'pnpm', 'pnpx', 'yarn', 'python3', 'python', 'pip3', 'pip', 'git', 'bun', 'deno', 'go'];

export function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}
function real(p: string): string | null { try { return realpathSync.native(p); } catch { return null; } }
function isDir(p: string): boolean { try { return statSync(p).isDirectory(); } catch { return false; } }

/** Every symlink between `start` and the file it ends at. */
function linkChain(start: string): Array<{ path: string; target: string }> {
  const out: Array<{ path: string; target: string }> = [];
  let cursor = start;
  for (let hop = 0; hop < 40; hop++) {
    const parent = real(path.dirname(cursor));
    if (!parent) break;
    const here = path.join(parent, path.basename(cursor));
    let target: string;
    try { if (!lstatSync(here).isSymbolicLink()) break; target = readlinkSync(here); } catch { break; }
    out.push({ path: here, target });
    cursor = path.resolve(parent, target);
  }
  return out;
}

/** What the tool behind `file` needs. Unknown layouts give only the file itself. */
function toolFolders(name: string, file: string): { dirs: string[]; files: string[] } {
  const dirs: string[] = [];
  const files: string[] = [file];
  const prefix = path.basename(path.dirname(file)) === 'bin' ? path.dirname(path.dirname(file)) : null;
  const packageAt = file.lastIndexOf(`${path.sep}node_modules${path.sep}`);
  if (packageAt >= 0) {
    const folder = file.slice(packageAt + '/node_modules/'.length).split(path.sep)[0];
    if (NODE_PACKAGES.includes(folder)) dirs.push(path.join(file.slice(0, packageAt), 'node_modules', folder));
  } else if (prefix && name === 'node') {
    for (const pkg of NODE_PACKAGES) dirs.push(path.join(prefix, 'lib', 'node_modules', pkg));
    dirs.push(path.join(prefix, 'include', 'node'));
  } else if (prefix && /^(python|pip)/.test(name)) {
    if (/\/Python\.framework\/Versions\/[^/]+$/.test(prefix)) dirs.push(prefix);
    else {
      let entries: string[] = [];
      try { entries = readdirSync(path.join(prefix, 'lib')); } catch { /* no lib folder */ }
      for (const entry of entries) {
        const full = path.join(prefix, 'lib', entry);
        if (/^python3\.\d+t?$/.test(entry)) dirs.push(full);
        else if (/^lib(python3|tcl|tk)/.test(entry)) { if (isDir(full)) dirs.push(full); else files.push(full); }
      }
    }
  } else if (prefix && name === 'git') {
    dirs.push(path.join(prefix, 'libexec', 'git-core'), path.join(prefix, 'share', 'git-core'));
  } else if (prefix && name === 'go' && existsSync(path.join(prefix, 'VERSION')) && isDir(path.join(prefix, 'pkg'))) {
    dirs.push(prefix);
  }
  return { dirs, files };
}

/**
 * @param forbidden canonical paths that must stay unreadable; a folder that equals, contains or lies inside one is dropped.
 */
export function resolveWorkspaceToolchain(pathValue: string, home: string, forbidden: string[]): WorkspaceToolchain {
  const out: WorkspaceToolchain = { path: [], dirs: [], files: [], links: [] };
  const homeReal = real(home) ?? path.resolve(home);
  const clean = (candidate: string): string | null => {
    const at = real(candidate);
    if (!at || isInside(homeReal, at)) return null;
    return forbidden.some((f) => isInside(at, f) || isInside(f, at)) ? null : at;
  };
  const addDir = (candidate: string): void => { const at = clean(candidate); if (at && isDir(at) && !out.dirs.includes(at)) out.dirs.push(at); };
  const addFile = (candidate: string): void => { const at = clean(candidate); if (at && !isDir(at) && !out.files.includes(at)) out.files.push(at); };

  for (const entry of pathValue.split(path.delimiter)) {
    // Version-manager shims re-run the manager, which reads its own settings in the home folder. The real tool comes later on PATH.
    if (!path.isAbsolute(entry) || path.basename(entry) === 'shims') continue;
    const dir = real(entry);
    if (!dir || !isDir(dir) || out.path.includes(dir) || forbidden.some((f) => isInside(dir, f))) continue;
    if (SYSTEM_BIN.includes(entry) || SYSTEM_BIN.includes(dir)) { out.path.push(dir); continue; }
    const brew = BREW_PREFIXES.find((p) => { const at = real(p); return at !== null && isInside(dir, at) && isDir(path.join(at, 'Cellar')); });
    let used = false;
    if (brew) {
      for (const name of BREW_FOLDERS) addDir(path.join(brew, name));
      addDir(path.join(brew, 'etc', 'ca-certificates'));
      let settings: string[] = [];
      try { settings = readdirSync(path.join(brew, 'etc')).filter((name) => name.startsWith('openssl@')); } catch { /* no etc folder */ }
      for (const name of settings) {
        for (const part of OPENSSL_PUBLIC) {
          const at = path.join(brew, 'etc', name, part);
          addDir(at);
          addFile(at);
          for (const link of linkChain(at)) if (!out.links.some((l) => l.path === link.path)) out.links.push(link);
        }
      }
      used = true;
    }
    for (const name of TOOLS) {
      const start = path.join(dir, name);
      const file = real(start);
      if (!file || !clean(file)) continue;
      try { accessSync(file, constants.X_OK); if (!statSync(file).isFile()) continue; } catch { continue; }
      const needs = toolFolders(name, file);
      needs.dirs.forEach(addDir);
      needs.files.forEach(addFile);
      for (const link of linkChain(start)) if (!out.links.some((l) => l.path === link.path)) out.links.push(link);
      used = true;
    }
    if (used) out.path.push(dir);
  }
  for (const dir of SYSTEM_BIN) { const at = real(dir); if (at && !out.path.includes(at)) out.path.push(at); }
  return out;
}
