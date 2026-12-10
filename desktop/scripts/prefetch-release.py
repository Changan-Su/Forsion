"""Fetch immutable Actions archives as jobs finish. All release writes occur after attestation."""
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

repo = os.environ["GITHUB_REPOSITORY"]
commit = os.environ["GITHUB_SHA"]
branch = os.environ["GITHUB_REF_NAME"]
source = os.environ["SOURCE_RUN"]
if not source.isdecimal() or source == os.environ["GITHUB_RUN_ID"]:
    raise ValueError("Invalid candidate run")
names = json.loads(subprocess.check_output([
    "node", "-p", "JSON.stringify(require('./desktop/scripts/release-candidate.cjs').archives)"
]))
root = Path("downloads")
root.mkdir()

def api(endpoint):
    # A temporary GitHub gateway outage can span several producer polling intervals.
    for attempt in range(7):
        try:
            return json.loads(subprocess.check_output(["gh", "api", f"repos/{repo}/{endpoint}"]))
        except (subprocess.CalledProcessError, json.JSONDecodeError):
            if attempt == 6:
                raise
            time.sleep(min(2 ** (attempt + 1), 32))


workflow_id = api("actions/workflows/build-desktop.yml")["id"]

def source_run():
    run = api(f"actions/runs/{source}")
    if (run["event"] != "workflow_dispatch" or run["head_repository"]["full_name"] != repo
            or run["head_sha"] != commit or run["head_branch"] != branch
            or run["workflow_id"] != workflow_id
            or run["run_number"] >= int(os.environ["GITHUB_RUN_NUMBER"])):
        raise ValueError("Wrong candidate repository, workflow, branch or commit")
    if run["status"] == "completed" and run["conclusion"] != "success":
        raise ValueError("Candidate concluded " + str(run["conclusion"]))
    return run

class StopRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

def download(item, raw, chunks):
    # Large archives are already compressed. Read independent ranges from the
    # Actions blob in parallel, then verify the digest of the complete archive.
    size = item["size_in_bytes"]
    endpoint = f"repos/{repo}/actions/artifacts/{item['id']}/zip"
    if size < 32 * 1024 * 1024:
        subprocess.run(["gh", "api", endpoint], stdout=raw, check=True)
        return
    api_url = os.environ.get("GITHUB_API_URL", "https://api.github.com")
    req = urllib.request.Request(f"{api_url}/{endpoint}", headers={
        "Authorization": "Bearer " + os.environ["GH_TOKEN"], "User-Agent":"Forsion-release"
    })
    try:
        with urllib.request.build_opener(StopRedirect).open(req, timeout=30) as stream:
            shutil.copyfileobj(stream, raw, 1024 * 1024)
        return
    except urllib.error.HTTPError as error:
        if error.code not in (302, 307):
            raise
        blob = error.headers["Location"]
    if urllib.parse.urlsplit(blob).scheme != "https":
        raise ValueError("Invalid Actions blob redirect")

    def read(start, end):
        for attempt in range(3):
            try:
                req = urllib.request.Request(blob, headers={"Range": f"bytes={start}-{end}"})
                with urllib.request.urlopen(req, timeout=45) as stream:
                    if stream.status != 206 or stream.headers["Content-Range"] != f"bytes {start}-{end}/{size}":
                        raise ValueError("Invalid Actions blob range")
                    offset = start
                    while data := stream.read(1024 * 1024):
                        if offset + len(data) > end + 1 or os.pwrite(raw.fileno(), data, offset) != len(data):
                            raise OSError("Incomplete archive write")
                        offset += len(data)
                    if offset != end + 1:
                        raise OSError("Incomplete archive range")
                return
            except (OSError, ValueError):
                if attempt == 2:
                    raise RuntimeError("Failed to retrieve an Actions archive range") from None
                time.sleep(2 ** attempt)

    width = 32 * 1024 * 1024
    futures = [chunks.submit(read, start, min(size, start + width) - 1) for start in range(0, size, width)]
    # All writes must finish before this file is closed, even after one range fails.
    concurrent.futures.wait(futures)
    for task in futures:
        task.result()

def archive(item, chunks):
    name, asset_id = item["name"], item["id"]
    directory = root / name
    directory.mkdir()
    with tempfile.TemporaryFile() as raw:
        for attempt in range(3):
            try:
                raw.seek(0)
                raw.truncate(0)
                download(item, raw, chunks)
                break
            except (OSError, RuntimeError, subprocess.CalledProcessError):
                if attempt == 2:
                    raise
                # Request a new signed redirect for the archive ID on every retry.
                time.sleep(2 ** attempt)
        raw.seek(0)
        digest = "sha256:" + hashlib.file_digest(raw, "sha256").hexdigest()
        if digest != item["digest"]:
            raise ValueError("Archive digest mismatch: " + name)
        raw.seek(0)
        with zipfile.ZipFile(raw) as contents:
            for entry in contents.infolist():
                if (Path(entry.filename).name != entry.filename or entry.filename in (".", "..")
                        or "\\" in entry.filename or entry.is_dir() or stat.S_ISLNK(entry.external_attr >> 16)):
                    raise ValueError("Unexpected archive entry in " + name)
                with contents.open(entry) as src, (directory / entry.filename).open("xb") as dst:
                    shutil.copyfileobj(src, dst, 1024 * 1024)
    print("Verified " + name, flush=True)
    return {"name": name, "id": asset_id, "digest": digest}

with concurrent.futures.ThreadPoolExecutor(max_workers=16) as chunks, concurrent.futures.ThreadPoolExecutor(max_workers=len(names)) as pool:
    downloads = {}
    while True:
        run = source_run()
        items = api(f"actions/runs/{source}/artifacts?per_page=100")["artifacts"]
        for item in items:
            name = item["name"]
            if name in names and name not in downloads and not item["expired"]:
                downloads[name] = pool.submit(archive, item, chunks)
        for task in downloads.values():
            if task.done():
                task.result()
        if run["status"] == "completed":
            if set(downloads) != set(names):
                raise ValueError("Complete candidate archive set is required")
            break
        time.sleep(5)
    entries = [downloads[name].result() for name in names]
expected = {"repo":repo,"commit":commit,"run":source,"artifacts":entries}
subprocess.run(["node", "desktop/scripts/find-release-candidate.cjs", "--verify-receipt"],
               input=json.dumps(expected), text=True, check=True)
