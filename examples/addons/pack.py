"""Build deterministic submission ZIPs. No upload, app install, or external tools."""
import argparse
import hashlib
import json
import re
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

HERE = Path(__file__).resolve().parent


def package(source, output):
    fields = json.loads((source / "manifest.json").read_text(encoding="utf-8"))
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:[-+][a-zA-Z0-9.+-]+)?", fields["version"]):
        raise ValueError("Use a version such as 1.0.0")
    if not (fields["id"] == source.name and fields["apiVersion"] == 2
            and fields["main"] == "main.js" and fields["extends"]["id"]):
        raise ValueError("Expected an API v2 add-on with a matching folder name and a base")
    archive = output / f"{source.name}-{fields['version']}.zip"
    with ZipFile(archive, "w") as bundle:
        for name in ("manifest.json", "main.js", "LICENSE", "NOTICE"):
            bundle.writestr(ZipInfo(name), (source / name).read_bytes(), compress_type=ZIP_DEFLATED)
    print(hashlib.sha256(archive.read_bytes()).hexdigest(), archive.name, sep="  ")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("folders", nargs="*", type=Path, default=[HERE / "flashcards-read-aloud", HERE / "flashcards-anki"])
    args = parser.parse_args()
    args.output.mkdir(exist_ok=True, parents=True)
    for folder in args.folders:
        package(folder, args.output)
