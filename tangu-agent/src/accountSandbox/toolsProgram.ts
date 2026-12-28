/**
 * The program inside an account's sandbox that does what the engine's tools ask for: commands, file operations, search,
 * reading documents. It is separate from helper.ts on purpose. That one takes a lock and may work for minutes; a command that
 * runs for an hour must not wait for it, nor keep files from being saved.
 *
 * Calls: python3 tools.py <operation> <state dir> <call id> <input, base64 of JSON, or - when it is in calls/<call id>.in>.
 * The answer goes to stdout: its length, a line break, one line of JSON.
 *
 * - An operation that changes something runs once per call id, however often it is asked for. Its answer is kept, so an answer
 *   that got lost on the way is asked for again instead of doing the work twice.
 * - A command belongs to a watcher that outlives the call. The watcher counts the time in small steps and leaves out the ones
 *   in which it was stopped itself: while files are copied for saving, everything here stands still.
 * - A file is replaced only if it still is what the engine last saw (`expect`), and in one step.
 * - Runs as the user of the sandbox, not as root. Everything it reports is checked again by the engine.
 */
export const TOOLS_SOURCE = String.raw`
import base64, contextlib, errno, fcntl, hashlib, json, os, re, select, shutil, signal, stat, subprocess, sys, time

OP, STATE, CALL = sys.argv[1], sys.argv[2], sys.argv[3]
CALLS, CMD = os.path.join(STATE, 'tools', 'calls'), os.path.join(STATE, 'tools', 'cmd')
LOG_MAX, LOG_KEEP = 4 << 20, 2 << 20
SKIP = {'.git', 'node_modules', '__pycache__', '.venv', '.pytest_cache', '.mypy_cache', '.ruff_cache'}

class Failed(Exception):
    def __init__(self, why, code='FAILED'):
        super().__init__(why)
        self.code = code

def load(path):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return None

def store(path, value):
    tmp = '%s.%d.tmp' % (path, os.getpid())
    with open(tmp, 'w') as f:
        json.dump(value, f)
    os.replace(tmp, path)

def text_of(raw):
    return raw.decode('utf-8', 'replace')

# -- commands ------------------------------------------------------------------------------------------------------------

class Log:
    """One stream of a command in a file. When it gets too long the beginning goes; dropped = how much of it."""
    def __init__(self, path):
        self.path, self.size, self.dropped, self.f = path, 0, 0, open(path, 'wb', buffering=0)
    def add(self, block):
        try:
            self.f.write(block); self.size += len(block)
            if self.size > LOG_MAX:
                with open(self.path, 'rb') as f:
                    f.seek(self.size - LOG_KEEP); tail = f.read()
                self.f.seek(0); self.f.truncate(); self.f.write(tail)
                self.dropped += self.size - len(tail); self.size = len(tail)
        except OSError:
            pass  # the disk is full: the command goes on without its output

def folder_of(name):
    if not re.fullmatch(r'[0-9a-zA-Z-]{1,64}', str(name)):
        raise Failed('no such command', 'NO_COMMAND')
    return os.path.join(CMD, name)

def group_lives(pgid):
    """Something of the group still runs. What has ended and only waits to be collected does not count."""
    try:
        os.killpg(pgid, 0)
    except PermissionError:
        return True
    except OSError:
        return False
    if not os.path.isdir('/proc/self'):
        return True
    for pid in os.listdir('/proc'):
        if pid.isdigit():
            try:
                with open('/proc/%s/stat' % pid) as f:
                    state, _, group = f.read().rpartition(')')[2].split()[:3]
            except OSError:
                continue
            if int(group) == pgid and state not in 'ZX':
                return True
    return False

def end_group(pgid, collect=lambda: None):
    """Asks, then forces. False = something of it is still there."""
    for sig, limit in ((signal.SIGTERM, 3.0), (signal.SIGKILL, 5.0)):
        try:
            os.killpg(pgid, sig); os.killpg(pgid, signal.SIGCONT)
        except OSError:
            pass
        until = time.monotonic() + limit
        while time.monotonic() < until:
            collect()
            if not group_lives(pgid):
                return True
            time.sleep(0.05)
    return not group_lives(pgid)

def watch(folder, o, command):
    os.setsid()
    with open(os.path.join(folder, 'watcher'), 'w') as f:
        f.write(str(os.getpid()))
    null = os.open(os.devnull, os.O_RDWR)
    for fd in (0, 1, 2):  # whoever waits for the output of the call must not wait for this process
        os.dup2(null, fd)
    signal.signal(signal.SIGTERM, signal.SIG_IGN); signal.signal(signal.SIGHUP, signal.SIG_IGN)
    state = {'state': 'running', 'code': None, 'elapsed': 0.0, 'pgid': None, 'timedOut': False, 'stopped': False, 'leftover': False, 'dropped': [0, 0]}
    status = os.path.join(folder, 'status.json')
    logs = [Log(os.path.join(folder, 'out')), Log(os.path.join(folder, 'err'))]
    entry = null
    if o.get('stdin'):
        os.mkfifo(os.path.join(folder, 'in'), 0o600)
        entry = os.open(os.path.join(folder, 'in'), os.O_RDWR)
    def fresh():
        for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGPIPE):
            signal.signal(sig, signal.SIG_DFL)
    try:
        p = subprocess.Popen(['/bin/bash', '-c', command], cwd=o['cwd'], stdin=entry, stdout=subprocess.PIPE,
                             stderr=subprocess.STDOUT if o.get('merge') else subprocess.PIPE, start_new_session=True, preexec_fn=fresh)
    except OSError as e:
        logs[1].add(('the command could not be started: %s\n' % e).encode())
        state.update(state='exited', code=126); store(status, state)
        return
    state['pgid'] = p.pid
    store(status, state)
    pipes = {p.stdout.fileno(): logs[0]}
    if p.stderr:
        pipes[p.stderr.fileno()] = logs[1]
    last, saved, exited = time.monotonic(), 0.0, None
    while True:
        ready = select.select(list(pipes), [], [], 0.2)[0] if pipes else []
        if not pipes:
            time.sleep(0.02)
        for fd in ready:
            block = os.read(fd, 65536)
            if block:
                pipes[fd].add(block)
            else:
                del pipes[fd]
        now = time.monotonic()
        if exited is None:
            state['elapsed'] += min(now - last, 1.0)
        last = now
        state['dropped'] = [log.dropped for log in logs]
        if exited is None and p.poll() is not None:
            exited = now
        if exited is None and (os.path.exists(os.path.join(folder, 'stop')) or o.get('timeout') and state['elapsed'] > o['timeout']):
            state['timedOut'] = not os.path.exists(os.path.join(folder, 'stop')); state['stopped'] = not state['timedOut']
            gone = end_group(p.pid, p.poll)
            try:
                p.wait(1)
            except subprocess.TimeoutExpired:
                pass
            exited = now
            state['leftover'] = not gone
        # The rest of the output comes right after the end. What keeps the pipe open longer is a process it left behind.
        if state['state'] == 'running' and exited is not None and (not pipes or now - exited > 0.5):
            state.update(state='exited', code=p.returncode, leftover=state['leftover'] or bool(pipes))
            store(status, state)
        if exited is not None and not pipes:
            break
        if now - saved > 1:
            store(status, state); saved = now
    state['dropped'] = [log.dropped for log in logs]
    state['leftover'] = state['leftover'] and group_lives(p.pid)
    store(status, state)

def watcher_lives(folder):
    try:
        with open(os.path.join(folder, 'watcher')) as f:
            os.kill(int(f.read()), 0)
        return True
    except PermissionError:
        return True
    except (OSError, ValueError):
        return False

def status_of(folder):
    s = load(os.path.join(folder, 'status.json'))
    if not s:
        if not os.path.isdir(folder):
            raise Failed('no such command', 'NO_COMMAND')
        s = {'state': 'running', 'code': None, 'elapsed': 0, 'pgid': None, 'timedOut': False, 'stopped': False, 'leftover': False, 'dropped': [0, 0]}
    if s['state'] == 'running' and not watcher_lives(folder):
        s = load(os.path.join(folder, 'status.json')) or s
        if s['state'] == 'running' and time.time() - os.stat(folder).st_mtime > 5:
            s['state'] = 'lost'  # whoever watched it was killed
    return s

def op_start(o):
    """The folder is made in one step, so a command id is only ever started once."""
    folder = folder_of(o['id'])
    command = o['command']
    try:
        os.mkdir(folder)
        first = True
    except FileExistsError:
        first = False
    if first:
        if not os.path.isdir(o['cwd']):
            os.rmdir(folder)
            raise Failed('the working directory %s does not exist' % o['cwd'], 'ENOENT')
        with open(os.path.join(folder, 'command'), 'w', newline='') as f:
            f.write(command)
        with open(os.path.join(folder, 'command'), newline='') as f:
            command = f.read()
        meta = {'id': o['id'], 'session': o.get('session'), 'background': bool(o.get('background')), 'started': time.time(), 'cwd': o['cwd'],
                'sha256': hashlib.sha256(command.encode('utf-8')).hexdigest()}
        if meta['sha256'] != o['sha256']:
            shutil.rmtree(folder)
            raise Failed('the command that arrived is not the one that was sent', 'CHANGED')
        store(os.path.join(folder, 'meta.json'), meta)
        prune()
        sys.stdout.flush()
        if os.fork() == 0:
            try:
                if os.fork() == 0:
                    watch(folder, o, command)
            finally:
                os._exit(0)
        os.wait()
    return op_wait(o)

def prune():
    done = []
    for name in os.listdir(CMD):
        folder = os.path.join(CMD, name)
        if not watcher_lives(folder):
            done.append((os.stat(folder).st_mtime, folder))
    for _, folder in sorted(done)[:-200]:
        shutil.rmtree(folder, ignore_errors=True)

def slice_of(path, dropped, start, limit):
    """Bytes from an absolute position; what is already gone is skipped."""
    try:
        size = os.stat(path).st_size
        at = max(0, start - dropped) if start >= 0 else max(0, size - limit)
        with open(path, 'rb') as f:
            f.seek(at); data = f.read(limit)
        return {'text': text_of(data), 'from': dropped + at, 'to': dropped + at + len(data), 'total': dropped + size}
    except OSError:
        return {'text': '', 'from': 0, 'to': 0, 'total': 0}

def op_wait(o):
    """Until the command has ended, but not longer than asked for."""
    folder = folder_of(o['id'])
    until = time.monotonic() + o.get('wait', 0)
    while True:
        s = status_of(folder)
        if s['state'] != 'running' or time.monotonic() >= until:
            break
        time.sleep(0.05)
    meta = load(os.path.join(folder, 'meta.json')) or {}
    out = {'id': o['id'], 'status': s, 'sha256': meta.get('sha256'), 'logs': [os.path.join(folder, 'out'), os.path.join(folder, 'err')]}
    if s['state'] != 'running':
        for i, name in enumerate(('out', 'err')):
            path, limit = os.path.join(folder, name), 100000
            head = slice_of(path, s['dropped'][i], 0, limit)
            out[name] = dict(head, tail=slice_of(path, s['dropped'][i], -1, 20000)['text'] if head['to'] < head['total'] else None)
    return out

def op_output(o):
    folder = of_session(o)
    s = status_of(folder)
    until = time.monotonic() + o.get('wait', 0)
    seen = None
    while True:
        data = slice_of(os.path.join(folder, 'out'), s['dropped'][0], o['offset'] if o.get('offset') is not None else -1, o['limit'])
        quiet = data['total'] == seen and (seen or 0) > (o.get('offset') or 0)
        if s['state'] != 'running' or quiet or time.monotonic() >= until:
            return {'id': o['id'], 'status': s, 'data': data}
        seen = data['total']
        time.sleep(0.25)
        s = status_of(folder)

def op_list(o):
    out = []
    for name in os.listdir(CMD):
        folder = os.path.join(CMD, name)
        meta = load(os.path.join(folder, 'meta.json'))
        if not meta or meta['session'] != o['session'] or not (meta['background'] or os.path.exists(os.path.join(folder, 'kept'))):
            continue
        try:
            with open(os.path.join(folder, 'command'), newline='') as f:
                command = f.read(400)
        except OSError:
            continue
        out.append({'id': name, 'command': command, 'started': meta['started'], 'now': time.time(), 'status': status_of(folder)})
    return {'commands': sorted(out, key=lambda c: c['started'])[-100:]}

def of_session(o):
    folder = folder_of(o['id'])
    meta = load(os.path.join(folder, 'meta.json'))
    if not meta or meta['session'] != o['session']:
        raise Failed('no such command', 'NO_COMMAND')
    return folder

def op_keep(o):
    """A command somebody waited for goes on in the background."""
    open(os.path.join(of_session(o), 'kept'), 'w').close()
    return {}

def op_stop(o):
    folder = of_session(o)
    s = status_of(folder)
    if s['state'] == 'running' and watcher_lives(folder):
        open(os.path.join(folder, 'stop'), 'w').close()
        until = time.monotonic() + 15
        while s['state'] == 'running' and time.monotonic() < until:
            time.sleep(0.05)
            s = status_of(folder)
    pgid = s.get('pgid')
    return {'gone': not pgid or not group_lives(pgid) or end_group(pgid), 'status': status_of(folder)}

def op_stdin(o):
    folder = of_session(o)
    if status_of(folder)['state'] != 'running':
        raise Failed('the process has ended', 'ENDED')
    if o['text'] == '\x03':
        os.killpg(status_of(folder)['pgid'], signal.SIGINT)
        return {}
    try:
        fd = os.open(os.path.join(folder, 'in'), os.O_WRONLY | os.O_NONBLOCK)
    except OSError:
        raise Failed('this process takes no input')
    try:
        data = o['text'].encode('utf-8')
        while data:
            if not select.select([], [fd], [], 5)[1]:
                raise Failed('the process does not read its input')
            data = data[os.write(fd, data):]
    finally:
        os.close(fd)
    return {}

# -- files ---------------------------------------------------------------------------------------------------------------

def kind_of(st):
    return 'dir' if stat.S_ISDIR(st.st_mode) else 'file' if stat.S_ISREG(st.st_mode) else 'link' if stat.S_ISLNK(st.st_mode) else 'other'

def facts(st):
    return {'kind': kind_of(st), 'size': st.st_size, 'mtimeMs': st.st_mtime_ns / 1e6, 'mode': st.st_mode, 'ino': st.st_ino}

def sha_of(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()

def op_stat(o):
    return facts(os.stat(o['path']) if o.get('follow', True) else os.lstat(o['path']))

def op_readdir(o):
    out = []
    for e in sorted(os.scandir(o['path']), key=lambda e: e.name):
        try:
            out.append(dict(facts(e.stat(follow_symlinks=False)), name=e.name))
        except OSError:
            out.append({'name': e.name, 'kind': 'other', 'size': 0, 'mtimeMs': 0, 'mode': 0, 'ino': 0})
        if len(out) >= 5000:
            break
    return {'entries': out}

def regular(path, limit):
    st = os.stat(path)
    if stat.S_ISDIR(st.st_mode):
        raise Failed('EISDIR: %s is a folder' % path, 'EISDIR')
    if not stat.S_ISREG(st.st_mode):
        raise Failed('%s is not a regular file' % path)
    if st.st_size > limit:
        raise Failed('%s is too large (%d bytes, at most %d)' % (path, st.st_size, limit), 'TOO_LARGE')

def op_read(o):
    regular(o['path'], o['limit'])
    with open(o['path'], 'rb') as f:
        data = f.read(o['limit'] + 1)
    if len(data) > o['limit']:
        raise Failed('%s grew while it was read' % o['path'])
    return {'data': base64.b64encode(data).decode(), 'sha256': hashlib.sha256(data).hexdigest()}

def op_sha(o):
    regular(o['path'], o['limit'])
    return {'sha256': sha_of(o['path']), 'size': os.stat(o['path']).st_size}

@contextlib.contextmanager
def alone():
    """Between looking at a file and replacing it, no other call of this program changes one. Commands do not ask."""
    with open(os.path.join(STATE, 'tools', 'write.lock'), 'a') as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        yield

def checked(path, expect):
    """expect: absent key = no matter, None = it must not exist, otherwise the sha256 it must have."""
    try:
        now = sha_of(path)
    except FileNotFoundError:
        now = None
    if now != expect:
        raise Failed('%s has changed since it was read' % path, 'CHANGED')

def op_write(o):
    path = os.path.realpath(o['path'])  # through a link, like any program would
    if os.path.isdir(path):
        raise Failed('EISDIR: %s is a folder' % path, 'EISDIR')
    data = base64.b64decode(o['data'])
    if hashlib.sha256(data).hexdigest() != o['sha256']:
        raise Failed('the content did not arrive whole')
    if o.get('parents'):
        os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = os.path.join(os.path.dirname(path), '.%s.%s.tmp' % (os.path.basename(path)[:80], CALL[:8]))
    try:
        with open(tmp, 'xb') as f:
            f.write(data); f.flush(); os.fsync(f.fileno())
        try:
            shutil.copymode(path, tmp)
        except FileNotFoundError:
            pass
        with alone():
            if 'expect' in o:
                checked(path, o['expect'])
            os.replace(tmp, path)
    finally:
        try:
            os.unlink(tmp)
        except OSError:
            pass
    return {}

def op_mkdir(o):
    if o.get('parents'):
        os.makedirs(o['path'], exist_ok=True)
    else:
        os.mkdir(o['path'])
    return {}

def broad(path):
    """The work folder itself, what lies above it, and home. Moving or deleting them is never what was meant."""
    full, real = os.path.normpath(path), os.path.realpath(path)
    for keep in (o_work, os.path.expanduser('~'), STATE):
        for x in (full, real):
            if os.path.commonpath([x, os.path.realpath(keep)]) == x or os.path.commonpath([x, keep]) == x:
                raise Failed('refusing to move or delete %s' % path)

def lexists(path):
    return os.path.lexists(path)

def into(source, target):
    return os.path.join(target, os.path.basename(source.rstrip('/'))) if os.path.isdir(target) and not (lexists(source) and os.path.samefile(source, target)) else target

def moving(o, verb):
    source, target = os.path.normpath(o['from']), into(os.path.normpath(o['from']), os.path.normpath(o['to']))
    if not lexists(source):
        raise Failed('%s does not exist' % source, 'ENOENT')
    if source == target:
        raise Failed('source and destination are the same')
    if os.path.isdir(source) and not os.path.islink(source) and (os.path.realpath(target) + '/').startswith(os.path.realpath(source) + '/'):
        raise Failed('cannot %s a folder into itself' % verb)
    if lexists(target):
        if os.path.isdir(target) and not os.path.islink(target):
            raise Failed('%s already exists and is a folder; folders are never merged. Pick another name.' % target, 'EXISTS')
        if not o.get('overwrite'):
            raise Failed('%s already exists. Pass overwrite: true to replace it, or pick another name.' % target, 'EXISTS')
    os.makedirs(os.path.dirname(target), exist_ok=True)
    return source, target

def op_move(o):
    with alone():
        return move(o)

def move(o):
    global o_work
    o_work = o['work']
    broad(o['from'])
    source, target = moving(o, 'move')
    folder = os.path.isdir(source) and not os.path.islink(source)
    try:
        os.replace(source, target)
    except OSError as e:
        if e.errno != errno.EXDEV:
            raise
        shutil.move(source, target)
    return {'from': source, 'to': target, 'folder': folder}

def op_copy(o):
    source, target = moving(o, 'copy')
    folder = os.path.isdir(source) and not os.path.islink(source)
    if folder:
        shutil.copytree(source, target, symlinks=True)
    else:
        tmp = '%s.%s.tmp' % (target, CALL[:8])
        try:
            shutil.copy2(source, tmp, follow_symlinks=False)
            with alone():
                moving(o, 'copy')
                os.replace(tmp, target)
        finally:
            if lexists(tmp):
                os.unlink(tmp)
    return {'from': source, 'to': target, 'folder': folder}

def op_delete(o):
    with alone():
        return delete(o)

def delete(o):
    global o_work
    o_work = o['work']
    path = os.path.normpath(o['path'])
    if not lexists(path):
        raise Failed('%s does not exist' % path, 'ENOENT')
    if 'expect' in o:
        checked(path, o['expect'])
    folder = os.path.isdir(path) and not os.path.islink(path)
    if folder and o.get('fileOnly'):
        raise Failed('EISDIR: %s is a folder' % path, 'EISDIR')
    if folder or os.path.isdir(path):
        broad(path)
    if folder:
        shutil.rmtree(path)
    else:
        os.unlink(path)
    return {'folder': folder}

def files_below(root, all_names=False):
    for folder, names, files in os.walk(root):
        names[:] = sorted(n for n in names if all_names or n not in SKIP)
        for name in sorted(files):
            full = os.path.join(folder, name)
            yield os.path.relpath(full, root), full

def op_search(o):
    """The engine checked the pattern as a JavaScript one. Named groups are written differently here."""
    flags = 0 if o.get('caseSensitive') else re.IGNORECASE
    try:
        pattern = re.compile(re.sub(r'\(\?<(?![=!])', '(?P<', o['pattern']), flags)
        include = re.compile(o['include']) if o.get('include') else None
    except re.error as e:
        raise Failed('invalid regular expression here: %s' % e)
    signal.signal(signal.SIGALRM, signal.SIG_DFL); signal.alarm(int(o['seconds']))
    if not os.path.isdir(o['path']):
        raise Failed('%s does not exist' % o['path'], 'ENOENT')
    hits, unread = [], 0
    for rel, full in files_below(o['path']):
        if include and not include.search(rel):
            continue
        try:
            st = os.lstat(full)
            if not stat.S_ISREG(st.st_mode):
                continue
            if st.st_size > 5 << 20:
                unread += 1
                continue
            with open(full, 'rb') as f:
                raw = f.read()
        except OSError:
            unread += 1
            continue
        if b'\0' in raw[:8000]:
            continue
        for n, line in enumerate(raw.decode('utf-8', 'replace').split('\n'), 1):
            if pattern.search(line):
                hits.append([rel, n, line.strip()[:300]])
                if len(hits) >= o['max']:
                    return {'hits': hits, 'capped': True, 'unread': unread}
    return {'hits': hits, 'capped': False, 'unread': unread}

def op_tree(o):
    out = []
    for rel, full in files_below(o['path']):
        try:
            st = os.lstat(full)
        except OSError:
            continue
        if stat.S_ISREG(st.st_mode):
            out.append([rel, st.st_size, st.st_mtime_ns // 1000000])
            if len(out) >= o['max']:
                break
    return {'files': out}

def op_unpack(o):
    """A folder of small files in one go, in place of what was there."""
    root = o['path']
    if not os.path.isdir(os.path.dirname(root)):
        parent = os.path.dirname(root)
        make = 'mkdir -p "$0" && chown "$1" "$0"'
        for program in ([], ['sudo', '-n']):
            if subprocess.call(program + ['sh', '-c', make, parent, str(os.getuid())], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) == 0:
                break
    shutil.rmtree(root, ignore_errors=True)
    os.makedirs(root)
    for rel, data, run in o['files']:
        full = os.path.join(root, rel)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, 'wb') as f:
            f.write(base64.b64decode(data))
        os.chmod(full, 0o755 if run else 0o644)
    return {}

def op_glob(o):
    if not os.path.isdir(o['path']):
        raise Failed('%s does not exist' % o['path'], 'ENOENT')
    include, out = re.compile(o['include']), []
    for rel, _ in files_below(o['path']):
        if include.search(rel):
            out.append(rel)
            if len(out) >= o['max']:
                break
    return {'files': out}

# -- documents -----------------------------------------------------------------------------------------------------------

def op_document(o):
    """Text of a document as [[page or part, text]]. Uses the libraries the template brings along."""
    path = o['path']
    regular(path, o['limit'])
    kind = os.path.splitext(path)[1].lower()
    try:
        if kind == '.pdf':
            import pypdf
            return {'unit': 'page', 'pages': [[i + 1, p.extract_text() or ''] for i, p in enumerate(pypdf.PdfReader(path).pages)]}
        if kind == '.docx':
            import docx
            d = docx.Document(path)
            rows = [p.text for p in d.paragraphs] + ['\t'.join(c.text for c in r.cells) for t in d.tables for r in t.rows]
            return {'unit': 'document', 'pages': [[1, '\n'.join(rows)]]}
        if kind == '.xlsx':
            import openpyxl
            book = openpyxl.load_workbook(path, read_only=True, data_only=True)
            return {'unit': 'sheet', 'pages': [[i + 1, sheet.title + '\n' + '\n'.join('\t'.join('' if v is None else str(v) for v in row) for row in sheet.iter_rows(values_only=True))]
                                               for i, sheet in enumerate(book.worksheets)]}
        if kind == '.pptx':
            import pptx
            return {'unit': 'slide', 'pages': [[i + 1, '\n'.join(s.text_frame.text for s in slide.shapes if s.has_text_frame)] for i, slide in enumerate(pptx.Presentation(path).slides)]}
    except ImportError as e:
        raise Failed('the Python library %s is missing here' % e.name, 'NO_LIBRARY')
    except Failed:
        raise
    except Exception as e:
        raise Failed('the document could not be read: %s: %s' % (type(e).__name__, str(e)[:200]))
    raise Failed('only pdf, docx, xlsx and pptx can be read as documents')

# -- calls ---------------------------------------------------------------------------------------------------------------

ONCE = {'unpack', 'write', 'mkdir', 'move', 'copy', 'delete', 'stdin', 'stop'}

def answer(work, o):
    try:
        return {'ok': True, **work(o)}
    except Failed as e:
        return {'ok': False, 'why': str(e), 'code': e.code}
    except OSError as e:
        return {'ok': False, 'why': '%s: %s%s' % (errno.errorcode.get(e.errno, 'EIO'), e.strerror, " '%s'" % e.filename if e.filename else ''), 'code': errno.errorcode.get(e.errno, 'EIO')}
    except Exception as e:
        return {'ok': False, 'why': type(e).__name__ + ': ' + str(e)[:200], 'code': 'FAILED'}

def once(work, o):
    """The first call with an id does the work. A later one waits for its answer, and says so if there is none yet."""
    kept, mine = os.path.join(CALLS, CALL + '.out'), os.path.join(CALLS, CALL + '.run')
    try:
        os.close(os.open(mine, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
    except FileExistsError:
        until = time.monotonic() + 20
        while time.monotonic() < until:
            out = load(kept)
            if out:
                return out
            time.sleep(0.1)
        return {'ok': False, 'why': 'not finished', 'code': 'PENDING'}
    out = answer(work, o)
    store(kept, out)
    return out

def main():
    os.umask(0o022)
    for folder in (CALLS, CMD):
        os.makedirs(folder, exist_ok=True)
    source, before = os.path.join(CALLS, CALL + '.in'), load(os.path.join(CALLS, CALL + '.out')) if OP in ONCE else None
    if before: # asked again because the answer got lost; the input is gone by now
        o = {}
    elif sys.argv[4] == '-':
        with open(source) as f:
            o = json.load(f)
    else:
        o = json.loads(base64.b64decode(sys.argv[4]))
    work = globals()['op_' + OP]
    out = before or (once(work, o) if OP in ONCE else answer(work, o))
    now = time.time()
    for e in list(os.scandir(CALLS)):
        try:
            if now - e.stat().st_mtime > 3600 or e.path == source and out.get('code') != 'PENDING':
                os.unlink(e.path)
        except OSError:
            pass
    text = json.dumps(out)
    sys.stdout.write('%d\n%s\n' % (len(text), text))

main()
`;
