/**
 * The helper that runs inside an account's sandbox: it fills the work folder from the saved files, finds what changed and
 * sends it. Python standard library only. Contents go straight between the sandbox and the file storage through limited
 * addresses; the engine only sees lists.
 *
 * Calls: python3 helper.py <operation> <state dir> <work dir> <call id>, with the input in io/<id>.json and the answer in
 * io/<id>.out. The paths come as arguments and inputs hold only relative paths, so tests can run it in any directory.
 * Everything it reports is checked again by the engine: the user of the sandbox can change this file.
 */
export const HELPER_SOURCE = String.raw`
import errno, fcntl, hashlib, http.client, json, os, select, shutil, signal, ssl, stat, sys, threading, time
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit

STATE, WORK = sys.argv[2], sys.argv[3]
STAGE, BLOBS, INDEX, MARK, HOLD, LOCK = (os.path.join(STATE, n) for n in ('stage', 'blobs', 'index.json', 'mark.json', 'hold.json', 'lock'))
CHUNK = 1 << 20
CACHE_DIRS = {b'__pycache__', b'.pytest_cache', b'.mypy_cache', b'.ruff_cache'}
CACHE_TAG = b'Signature: 8a477f597d28d172789f06886806bc55'
VENV_NAMES = {b'pyvenv.cfg', b'bin', b'lib', b'lib64', b'include', b'share', b'etc', b'.gitignore', b'.lock', b'CACHEDIR.TAG'}
# How many names of left out files are reported. The count is always complete.
MAX_NAMES = 40000

class Failed(Exception):
    pass

def load(path):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return None

def store(path, value):
    tmp = path + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(value, f)
    os.replace(tmp, path)

def fresh_dir(path):
    shutil.rmtree(path, ignore_errors=True)
    os.makedirs(path)

def shown(raw):
    return os.fsencode(raw).decode('utf-8', 'replace')

def key_of(sha, md5, size):
    return '%s-%s-%d' % (sha, md5, size)

def hash_file(path):
    sha, md5, size = hashlib.sha256(), hashlib.md5(), 0
    with open(path, 'rb') as f:
        while True:
            block = f.read(CHUNK)
            if not block:
                return sha.hexdigest(), md5.hexdigest(), size
            sha.update(block); md5.update(block); size += len(block)

# -- stopping everything else while files are copied --------------------------------------------------------------------

class Freeze:
    """
    Stops the other processes of the machine for at most a given time. A child process continues them: when this one is
    done, when this one dies, or when the time is up. With hold it keeps them stopped after this one has ended, until
    release() or until that time is up. That child can be killed too, so what was stopped is written down first: the next
    release() continues it, and a process that stays stopped is never mistaken for one that needs no stopping.
    """
    def __init__(self, wanted, limit):
        self.pids, self.pipe, self.child = [], None, 0
        self.complete = not wanted
        if not wanted or not os.path.isdir('/proc/self'):
            return
        read, self.pipe = os.pipe()
        # Whoever ends this process may send the same signal to the child, which has to go on until everything runs again.
        before = signal.signal(signal.SIGTERM, signal.SIG_IGN)
        self.child = os.fork()
        if self.child == 0:
            self.keep(read, time.monotonic() + limit)
        signal.signal(signal.SIGTERM, before)
        os.close(read)
        for _ in range(5):
            found = self.running()
            if not found:
                self.complete = True
                break
            self.pids += found
            store(HOLD, {'pid': self.child, 'stopped': self.pids})
            try:
                os.write(self.pipe, b''.join(b'%d ' % pid for pid in found))
            except OSError:
                break  # the child is gone: nothing is stopped any more, end() continues the rest
            for pid in found:
                try:
                    os.kill(pid, signal.SIGSTOP)
                except OSError:
                    pass
            time.sleep(0.02)

    def keep(self, read, until):
        data = b''
        try:
            os.setsid()
            os.close(self.pipe); os.close(LOCKED)
            null = os.open(os.devnull, os.O_RDWR)
            for fd in (0, 1, 2):  # whoever waits for the output of this call must not wait for this process
                os.dup2(null, fd)
            while select.select([read], [], [], max(0, until - time.monotonic()))[0]:
                part = os.read(read, 65536)
                if not part:
                    break
                data += part
            data, _, hold = data.partition(b'hold')
            if hold:
                def released(*_):
                    signal.signal(signal.SIGTERM, signal.SIG_IGN)  # asked again while it continues them: it must finish
                    raise Failed('released')
                signal.signal(signal.SIGTERM, released)
                time.sleep(float(hold))
        except BaseException:
            pass
        for pid in data.partition(b'hold')[0].split():
            try:
                os.kill(int(pid), signal.SIGCONT)
            except (OSError, ValueError):
                pass
        os._exit(0)

    def running(self):
        spare, pid = {1}, os.getpid()
        while pid > 1:
            spare.add(pid)
            pid = info(pid)[1]
        out = []
        for name in os.listdir('/proc'):
            if not name.isdigit() or int(name) in spare:
                continue
            state, parent, comm = info(int(name))
            if state in 'TtZX' or parent == os.getpid() or comm == 'envd' or not has_command(int(name)):
                continue
            out.append(int(name))
        return out

    def end(self, hold=0):
        if self.pipe is None:
            return
        held = False
        if hold:
            try:
                os.write(self.pipe, b'hold%d' % hold)
                held = os.waitpid(self.child, os.WNOHANG)[0] == 0
            except OSError:
                pass
        os.close(self.pipe)
        self.pipe = None
        if held:
            return
        try:
            os.waitpid(self.child, 0)
        except OSError:
            pass
        go_on(self.pids)
        drop(HOLD)
        if hold:
            raise Failed('the other processes could not be kept stopped')

def go_on(pids):
    """Harmless for one that already runs, and for a number that belongs to another process by now."""
    for pid in pids:
        try:
            os.kill(pid, signal.SIGCONT)
        except OSError:
            pass

def drop(path):
    try:
        os.unlink(path)
    except OSError:
        pass

def release():
    """Continues what an earlier call left stopped."""
    held = load(HOLD)
    if not held:
        return
    try:
        with open('/proc/%d/cmdline' % held['pid'], 'rb') as f:
            ours = b'helper.py' in f.read()
        for _ in range(100 if ours else 0):
            if info(held['pid'])[0] in 'ZX':
                break
            os.kill(held['pid'], signal.SIGTERM)
            time.sleep(0.05)
    except OSError:
        pass
    go_on(held.get('stopped', []))
    drop(HOLD)

def info(pid):
    try:
        with open('/proc/%d/stat' % pid) as f:
            text = f.read()
        head, tail = text.rsplit(')', 1)
        fields = tail.split()
        return fields[0], int(fields[1]), head.split('(', 1)[1]
    except (OSError, IndexError, ValueError):
        return 'X', 0, ''

def has_command(pid):  # kernel threads have none
    try:
        with open('/proc/%d/cmdline' % pid, 'rb') as f:
            return bool(f.read(1))
    except OSError:
        return False

# -- finding what changed ------------------------------------------------------------------------------------------------

def reinstallable(folder, name, names, full):
    if name == b'node_modules' and b'package.json' in names:
        return 'packages'
    if name in CACHE_DIRS:
        return 'cache'
    # Someone may turn a project folder itself into an environment: then only the installed packages are left out.
    if os.path.isfile(os.path.join(full, b'pyvenv.cfg')) and set(os.listdir(full)) <= VENV_NAMES:
        return 'python environment'
    if name.startswith(b'python') and os.path.basename(folder) == b'lib' and os.path.isfile(os.path.join(os.path.dirname(folder), b'pyvenv.cfg')):
        return 'python environment'
    try:
        with open(os.path.join(full, b'CACHEDIR.TAG'), 'rb') as f:
            if f.read(len(CACHE_TAG)) == CACHE_TAG:
                return 'cache'
    except OSError:
        pass
    return None

def listing(root):
    out = {}
    for folder, names, files in os.walk(root):
        for name in names + files:
            path = os.path.join(folder, name)
            try:
                st = os.lstat(path)
                out[path] = facts(st) + [st.st_mode]
            except OSError:
                out[path] = None
    return out

def facts(st):
    return [st.st_size, st.st_mtime_ns, st.st_ctime_ns, st.st_ino]

class Scan:
    def __init__(self, root, options):
        self.root = os.fsencode(root)
        # all = a folder this file just built: leave nothing out, and hash in place, because nobody else writes there.
        self.max_file, self.deadline, self.all = options['maxFile'], None, options.get('all')
        self.known = {} if options.get('fresh') else (load(INDEX) or {})
        self.entries, self.skipped, self.unsaved, self.staged, self.count = [], [], [], [], 0

    def leave_out(self, rel, why):
        self.unsaved.append({'path': shown(rel), 'why': why})

    def folder(self, rel):
        if self.deadline and time.monotonic() > self.deadline:
            raise Failed('time')
        full = os.path.join(self.root, rel) if rel else self.root
        try:
            items = {e.name: e for e in os.scandir(full)}
        except OSError as e:
            # A folder that cannot be read must not look like a folder whose files were deleted.
            raise Failed('unreadable folder: ' + shown(rel or b'.') + ' (' + (e.strerror or 'error') + ')')
        found = 0
        for name in sorted(items):
            path = os.path.join(rel, name) if rel else name
            item = os.path.join(full, name)
            try:
                st = os.lstat(item)
            except FileNotFoundError:
                continue
            try:
                text = path.decode('utf-8')
            except UnicodeDecodeError:
                self.leave_out(path, 'name'); found += 1
                continue
            if stat.S_ISDIR(st.st_mode):
                why = None if self.all else reinstallable(full, name, items, item)
                if why:
                    self.skipped.append({'path': text, 'why': why})
                    continue
                inside = self.folder(path)
                if not inside:
                    self.entries.append(['d', text])
                found += 1
            elif stat.S_ISLNK(st.st_mode):
                try:
                    self.entries.append(['l', text, os.readlink(item).decode('utf-8')])
                except UnicodeDecodeError:
                    self.leave_out(path, 'link')
                except OSError:
                    self.leave_out(path, 'unreadable')
                found += 1
            elif stat.S_ISREG(st.st_mode):
                self.file(path, text, item, st); found += 1
            else:
                self.leave_out(path, 'special'); found += 1
        return found

    def file(self, path, text, item, st):
        if st.st_size > self.max_file:
            return self.leave_out(path, 'too large')
        execute = 1 if st.st_mode & 0o100 else 0
        old = self.known.get(text)
        if old and old[:4] == facts(st):
            self.entries.append(['f', text, execute, st.st_size, old[4], old[5]])
            return
        if self.all:
            entry = ['f', text, execute, st.st_size, None, None]
            self.entries.append(entry); self.staged.append((item, entry, facts(st)))
            return
        name = os.path.join(STAGE, str(self.count)); self.count += 1
        for _ in range(2):
            if self.deadline and time.monotonic() > self.deadline:
                raise Failed('time')
            try:
                shutil.copyfile(item, name, follow_symlinks=False)
                after = os.lstat(item)
            except FileNotFoundError as e:
                if e.filename == item or not os.path.lexists(item):
                    return  # deleted just now
                raise Failed('the copies were removed')
            except OSError as e:
                return self.leave_out(path, 'no space' if e.errno == errno.ENOSPC else 'unreadable')
            if facts(after) == facts(st):
                entry = ['f', text, execute, st.st_size, None, None]
                self.entries.append(entry); self.staged.append((name, entry, facts(st)))
                return
            st = after
        self.leave_out(path, 'changing')

    def finish(self):
        """Hashes the copies, not the originals: what is sent is exactly what was hashed."""
        stage = {}
        for name, entry, _ in self.staged:
            sha, md5, size = hash_file(name)
            entry[3:] = [size, sha, md5]
            key = key_of(sha, md5, size)
            if self.all:
                continue
            if key in stage:
                os.unlink(name)
            else:
                os.rename(name, os.path.join(STAGE, key)); stage[key] = True
        self.entries.sort(key=lambda e: e[1].encode('utf-8'))
        index = {e[1]: self.known[e[1]] for e in self.entries if e[0] == 'f' and e[1] in self.known}
        for _, entry, seen in self.staged:
            index[entry[1]] = seen + entry[4:6]
        store(INDEX, index)
        text = ''.join(json.dumps(e, ensure_ascii=False, separators=(',', ':')) + '\n' for e in self.entries)
        return {'manifest': text, 'entries': len(self.entries), 'digest': hashlib.sha256(text.encode('utf-8')).hexdigest(),
                'skipped': self.skipped[:MAX_NAMES], 'skippedCount': len(self.skipped), 'unsaved': self.unsaved[:MAX_NAMES], 'unsavedCount': len(self.unsaved)}

def marked():
    mark = load(MARK)
    if not mark:
        return 'missing'
    try:
        st = os.lstat(WORK)
    except OSError:
        return 'replaced'
    return 'ok' if stat.S_ISDIR(st.st_mode) and [st.st_dev, st.st_ino] == mark.get('folder') else 'replaced'

def background():
    """Whether a command started through tools.py is still running. It may write at any time."""
    folder = os.path.join(STATE, 'tools', 'cmd')
    for name in os.listdir(folder) if os.path.isdir(folder) else []:
        try:
            with open(os.path.join(folder, name, 'watcher')) as f:
                pid = int(f.read())
            try:
                os.kill(pid, 0)
            except PermissionError:
                pass
            if not os.path.isdir('/proc/self') or info(pid)[0] not in 'ZX':
                return True
        except (OSError, ValueError):
            pass
    return False

def op_check(_):
    return {'mark': marked()}

def op_release(_):
    release()
    return {}

def op_scan(options):
    release()
    mark = marked()
    if mark != 'ok':
        return {'mark': mark}
    fresh_dir(STAGE)
    scan = Scan(WORK, options)
    scan.deadline = time.monotonic() + options['seconds']
    running = background()  # asked before the copying: one that ends meanwhile may still have written
    freeze, hold = Freeze(options.get('freeze'), options['seconds'] + 5), 0
    try:
        if options.get('freeze'):
            os.sync()  # afterwards even a write through mapped memory changes the time of its file
        before = None if freeze.complete else listing(scan.root)
        scan.folder(b'')
        if before is not None and listing(scan.root) != before:
            raise Failed('files kept changing while they were copied')
        mark = marked()  # the folder may have been swapped meanwhile
        if time.monotonic() > scan.deadline:
            raise Failed('time')
        hold = options.get('hold', 0)
    finally:
        freeze.end(hold)
    if mark != 'ok':
        release()
        return {'mark': mark}
    out = scan.finish()
    out.update(mark=mark, stopped=freeze.complete, background=running)
    return out

# -- transfers -----------------------------------------------------------------------------------------------------------

def request(method, url, headers, body, size, sink):
    u = urlsplit(url)
    kind = http.client.HTTPSConnection if u.scheme == 'https' else http.client.HTTPConnection
    extra = {'context': ssl.create_default_context()} if u.scheme == 'https' else {}
    connection = kind(u.netloc, timeout=60, **extra)
    try:
        target = u.path + ('?' + u.query if u.query else '')
        if body is not None:
            headers = dict(headers, **{'Content-Length': str(size)})
        connection.request(method, target, body=body, headers=headers)
        answer = connection.getresponse()
        if not 200 <= answer.status < 300:
            answer.read(2000)
            raise Failed('HTTP %d' % answer.status)
        while True:
            block = answer.read(CHUNK)
            if not block:
                return
            if sink:
                sink(block)
    finally:
        connection.close()

def each(items, work):
    failed, lock = [], threading.Lock()
    def one(item):
        why = ''
        for attempt in range(3):
            time.sleep(attempt)
            try:
                return work(item)
            except (OSError, Failed, http.client.HTTPException) as e:
                why = str(e)[:100] if isinstance(e, Failed) else type(e).__name__
                if why == 'not staged':
                    break
        with lock:
            failed.append({'key': item['key'], 'why': why})
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(one, items))
    return {'failed': failed}

def op_fetch(options):
    os.makedirs(BLOBS, exist_ok=True)
    def work(item):
        target = os.path.join(BLOBS, item['key'])
        if os.path.exists(target):
            return
        part = target + '.part'
        with open(part, 'wb') as f:
            request('GET', item['url'], {}, None, 0, f.write)
        if key_of(*hash_file(part)) != item['key']:
            raise Failed('content does not match')
        os.replace(part, target)
    return each(options['items'], work)

def op_upload(options):
    def work(item):
        source = os.path.join(STAGE, item['key'])
        if not os.path.exists(source):
            raise Failed('not staged')
        with open(source, 'rb') as f:
            request('PUT', item['url'], item['headers'], f, os.path.getsize(source), None)
    return each(options['items'], work)

def op_place(options):
    """Builds the folder next to the final one, reads it back, and only then puts it in place and marks it."""
    new, old = WORK + '.new', WORK + '.old'
    for path in (new, old):
        shutil.rmtree(path, ignore_errors=True)
    try:
        os.unlink(MARK)
    except OSError:
        pass
    fresh_dir(STAGE); store(INDEX, {}); os.makedirs(BLOBS, exist_ok=True)
    os.makedirs(new)
    owner = None
    if os.getuid() == 0:
        import pwd
        try:
            found = pwd.getpwnam('user'); owner = (found.pw_uid, found.pw_gid)
        except KeyError:
            pass
    def own(path):
        if owner:
            os.lchown(path, *owner)
    own(new)
    made = {new}
    def parent(path):
        folder = os.path.dirname(path)
        if folder not in made:
            parent(folder); os.mkdir(folder); own(folder); made.add(folder)
    used = {}
    for line in options['manifest'].split('\n')[:-1]:
        e = json.loads(line)
        path = os.path.join(new, e[1])
        parent(path)
        if e[0] == 'd':
            os.mkdir(path); made.add(path)
        elif e[0] == 'l':
            os.symlink(e[2], path)
        else:
            key = key_of(e[4], e[5], e[3])
            if key in used:
                shutil.copyfile(used[key], path)
            else:
                shutil.move(os.path.join(BLOBS, key), path); used[key] = path
            os.chmod(path, 0o755 if e[2] else 0o644)
        own(path)
    scan = Scan(new, {'maxFile': options['maxFile'], 'fresh': True, 'all': True})
    scan.folder(b'')
    out = scan.finish()
    if out['digest'] != options['digest'] or out['unsavedCount']:
        raise Failed('the restored folder does not match the saved list')
    if os.path.lexists(WORK):
        try:
            os.rename(WORK, old)
        except OSError as e:
            if e.errno != errno.EXDEV:
                raise
            shutil.rmtree(WORK)  # comes with the image, on a file system that cannot rename such a folder; it goes away in any case
    st = os.lstat(new)
    os.rename(new, WORK)
    store(MARK, {'folder': [st.st_dev, st.st_ino]})  # exactly the folder that was just checked
    shutil.rmtree(old, ignore_errors=True)
    shutil.rmtree(BLOBS, ignore_errors=True)
    fresh_dir(STAGE)
    return {'digest': out['digest'], 'entries': out['entries']}

def op_clean(_):
    fresh_dir(STAGE)
    return {}

def locked():
    """One call at a time: a call the engine gave up on may still be running, and they share the folder with the copies."""
    fd = os.open(LOCK, os.O_RDWR | os.O_CREAT, 0o600)
    for _ in range(300):
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return fd
        except OSError:
            time.sleep(0.1)
    raise Failed('an earlier call is still running')

def main():
    global LOCKED
    call = os.path.join(STATE, 'io', sys.argv[4])
    os.umask(0o022)
    try:
        LOCKED = locked()
        with open(call + '.json') as f:
            options = json.load(f)
        out = {'ok': True, **globals()['op_' + sys.argv[1]](options)}
    except Failed as e:
        out = {'ok': False, 'why': str(e)}
    except Exception as e:
        out = {'ok': False, 'why': type(e).__name__ + ': ' + str(e)[:200]}
    text = json.dumps(out, ensure_ascii=False).encode('utf-8', 'replace')
    with open(call + '.out', 'wb') as f:
        f.write(text)
    try:
        os.unlink(call + '.json')
    except OSError:
        pass
    print(len(text))

main()
`;
