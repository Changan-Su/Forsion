/**
 * The helper that runs inside a remote sandbox. It keeps one Python process alive between calls (the same driver the
 * Docker sandbox uses), so imports and variables survive, and it reports what changed in the workspace.
 *
 * Every action is one short command. The long-lived process sits behind a Unix socket inside the sandbox, so nothing
 * depends on a connection staying open while the session is idle, or on the service supporting stdin.
 *
 * Everything it prints comes from a machine that untrusted code controls: the caller validates paths, sizes and counts.
 */
export const REMOTE_WORKSPACE = '/workspace';
export const REMOTE_PACKAGES = '/pkgs';
export const AGENT_DIR = '/tmp/.tangu-sandbox';
export const AGENT_FILE = `${AGENT_DIR}/agent.py`;
export const DRIVER_FILE = `${AGENT_DIR}/driver.py`;
export const REPLY_MARK = '\u0001TANGU';

/** Run once as root: directories the tools promise to the model, owned by the user that runs the code. */
export const PREPARE_COMMAND = [
  'set -e',
  `mkdir -p ${REMOTE_WORKSPACE} ${REMOTE_PACKAGES} ${AGENT_DIR} /mnt`,
  '[ -e /mnt/data ] && [ ! -L /mnt/data ] && rmdir /mnt/data || true',
  `ln -sfn ${REMOTE_WORKSPACE} /mnt/data`,
  // Files saved in a /mnt/data of the template's own would never be found.
  `[ "$(readlink -f '/mnt/data')" = "$(readlink -f '${REMOTE_WORKSPACE}')" ] || { echo "/mnt/data is already used by this template" >&2; exit 1; }`,
  `chown "$(id -u user 2>/dev/null || id -u)" ${REMOTE_WORKSPACE} ${REMOTE_PACKAGES} ${AGENT_DIR}`,
].join('\n');

export const agentCommand = (action: string, ...args: string[]): string =>
  ['python3', AGENT_FILE, action, ...args].map((part) => `'${part.replace(/'/g, `'\\''`)}'`).join(' ');

export const REMOTE_AGENT = String.raw`
import base64, hashlib, importlib.util, json, os, platform, shutil, signal, socket, stat, subprocess, sys, threading, time

BASE = "${AGENT_DIR}"
ROOT = "${REMOTE_WORKSPACE}"
PACKAGES = "${REMOTE_PACKAGES}"
SOCKET = BASE + "/kernel.sock"
PIDS = BASE + "/pids"
SCAN = BASE + "/scan.json"
MAX_FILES = 2000
ENV = {"PYTHONPATH": PACKAGES, "HOME": "/tmp", "TMPDIR": "/tmp", "MPLCONFIGDIR": "/tmp/mpl",
       "XDG_CACHE_HOME": "/tmp/.cache", "XDG_CONFIG_HOME": "/tmp/.config", "XDG_DATA_HOME": "/tmp/.local"}

def reply(value):
    body = json.dumps(value)
    sys.stdout.write("\x01TANGU" + "%010d" % len(body) + body)
    sys.stdout.flush()

def read_frame(source):
    header = source.read(10)
    if len(header) != 10 or not header.isdigit():
        return None
    body = source.read(int(header))
    return body if len(body) == int(header) else None

def frame(body):
    return b"%010d" % len(body) + body

def serve():
    if os.fork():
        return
    os.setsid()
    if os.fork():
        os._exit(0)
    idle = os.open(os.devnull, os.O_RDWR)
    for fd in (0, 1, 2):
        os.dup2(idle, fd)
    env = dict(os.environ)
    env.update(ENV)
    kernel = subprocess.Popen([sys.executable, "-u", BASE + "/driver.py"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, cwd=ROOT, env=env, start_new_session=True)
    if read_frame(kernel.stdout) is None:
        os._exit(1)
    with open(PIDS, "w") as f:
        f.write("%d %d" % (kernel.pid, os.getpid()))
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    pending = SOCKET + ".new"
    if os.path.exists(pending):
        os.unlink(pending)
    server.bind(pending)
    server.listen(4)
    os.rename(pending, SOCKET)
    while True:
        client, _ = server.accept()
        try:
            code = read_frame(client.makefile("rb"))
            if code is None:
                continue
            kernel.stdin.write(frame(code))
            kernel.stdin.flush()
            result = read_frame(kernel.stdout)
            if result is None:
                os.unlink(SOCKET)
                client.close()
                os._exit(1)
            client.sendall(frame(result))
        except OSError:
            pass
        finally:
            client.close()

def attach():
    client = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        client.connect(SOCKET)
        return client
    except OSError:
        client.close()
        return None

def execute(code):
    client = attach()
    if client is None:
        if os.path.exists(SOCKET):
            os.unlink(SOCKET)
        serve()
        deadline = time.time() + 30
        while client is None and time.time() < deadline:
            time.sleep(0.02)
            client = attach()
        if client is None:
            return {"stdout": "", "stderr": "[Python did not start in the sandbox]", "ok": False}
    client.sendall(frame(code))
    result = read_frame(client.makefile("rb"))
    if result is None:
        return {"stdout": "", "stderr": "[Python exited while running this code; variables from earlier calls are gone]", "ok": False}
    return json.loads(result.decode("utf-8"))

def scan():
    try:
        with open(SCAN) as f:
            known = json.load(f)
    except (OSError, ValueError):
        known = {}
    files, other, problems = {}, [], []
    for folder, folders, names in os.walk(ROOT, onerror=problems.append):
        folders.sort()
        for name in sorted(names) + [f for f in folders if os.path.islink(os.path.join(folder, f))]:
            path = os.path.join(folder, name)
            try:
                info = os.lstat(path)
                rel = os.path.relpath(path, ROOT)
                rel.encode("utf-8")
                if len(files) + len(other) >= MAX_FILES:
                    problems.append(rel)
                    continue
                if not stat.S_ISREG(info.st_mode):
                    other.append(rel)
                    continue
                old = known.get(rel)
                if old and old[0] == info.st_size and old[1] == info.st_mtime_ns:
                    files[rel] = old
                    continue
                digest = hashlib.sha256()
                with open(path, "rb") as f:
                    for chunk in iter(lambda: f.read(1 << 20), b""):
                        digest.update(chunk)
                files[rel] = [info.st_size, info.st_mtime_ns, digest.hexdigest()]
            except (OSError, UnicodeError) as error:
                problems.append(error)
    with open(SCAN, "w") as f:
        json.dump(files, f)
    return {"files": [[rel, item[0], item[2]] for rel, item in files.items()], "other": other, "complete": not problems}

def remove(paths):
    root = os.path.realpath(ROOT)
    for rel in paths:
        path = os.path.join(root, rel)
        folder = os.path.realpath(os.path.dirname(path))
        if folder == root or folder.startswith(root + "/"):
            try:
                os.unlink(path)
            except OSError:
                pass

def run(request):
    with open(request, "rb") as f:
        body = json.loads(f.read().decode("utf-8"))
    os.unlink(request)
    remove(body.get("remove") or [])
    result = execute(base64.b64decode(body["code"]))
    result.update(scan())
    reply(result)

def stop():
    try:
        with open(PIDS) as f:
            for pid in f.read().split():
                try:
                    os.killpg(int(pid), signal.SIGKILL)
                except OSError:
                    pass
                try:
                    os.kill(int(pid), signal.SIGKILL)
                except OSError:
                    pass
    except (OSError, ValueError):
        pass
    reply(scan())

def probe(targets):
    reached = []
    def attempt(target):
        host, port = target.rsplit(":", 1)
        try:
            socket.create_connection((host, int(port)), timeout=1.5).close()
            reached.append(target)
        except OSError:
            pass
    threads = [threading.Thread(target=attempt, args=(target,), daemon=True) for target in targets]
    for thread in threads:
        thread.start()
    limit = time.time() + 2.5
    for thread in threads:
        thread.join(max(0, limit - time.time()))
    reply({"reached": list(reached)})

def describe(modules):
    reply({"python": platform.python_version(), "machine": platform.machine(), "cpus": os.cpu_count(),
           "memoryMB": os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") // (1 << 20),
           "node": bool(shutil.which("node")), "missing": [name for name in modules if importlib.util.find_spec(name) is None]})

action, rest = sys.argv[1], sys.argv[2:]
if action == "run":
    run(rest[0])
elif action == "stop":
    stop()
elif action == "probe":
    probe(rest)
elif action == "describe":
    describe(rest)
`.trim();

/** Login shells may print before the reply; everything in front of the mark is noise. */
export function parseAgentReply(stdout: string): any {
  const at = stdout.lastIndexOf(REPLY_MARK);
  if (at < 0) return null;
  const start = at + REPLY_MARK.length;
  const length = Number(stdout.slice(start, start + 10));
  const body = stdout.slice(start + 10);
  if (!Number.isInteger(length) || body.length < length) return null;
  try { return JSON.parse(body.slice(0, length)); } catch { return null; }
}
