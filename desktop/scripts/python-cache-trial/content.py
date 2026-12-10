from pathlib import Path
import hashlib, json, os, stat, sys
root=Path('desktop/build/python')
items={}
for file in sorted(root.rglob('*')):
    mode=file.lstat().st_mode
    name=file.relative_to(root).as_posix()
    if stat.S_ISLNK(mode): value=os.readlink(file)
    elif stat.S_ISREG(mode):
        with file.open('rb') as f: value=hashlib.file_digest(f,'sha256').hexdigest()
    elif stat.S_ISDIR(mode): value='directory'
    else: raise ValueError(name)
    items[name]=[mode,value]
Path(sys.argv[1]).write_text(json.dumps(items, sort_keys=True))
print('Runtime inventory',len(items),hashlib.sha256(json.dumps(items,sort_keys=True).encode()).hexdigest())
