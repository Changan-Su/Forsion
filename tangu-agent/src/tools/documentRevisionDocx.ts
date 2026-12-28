import path from 'node:path';
import { runBoundedProcess } from '../utils/boundedProcess.js';
import type { ToolContext } from './toolTypes.js';
import { isHostSandboxRestricted } from '../sandbox/hostSandboxPolicy.js';

export const DOCX_LIMIT = 8 * 1024 * 1024;
export type WordParagraph = {
  paragraph: number; text: string; editable: boolean;
  comments: { id: string; author: string; text: string }[];
};
type WordEdit = { paragraph: number; before: string; after: string };

// Isolated stdlib only. No document paths, shell, Office automation, external resources or
// extracted files. Parse structure with namespaces, splice only the selected XML text bytes.
// Re-serializing the XML tree would lose extension namespaces, prefixes and revision metadata.
const worker = String.raw`
import sys, io, json, base64, zipfile, re
from xml.etree import ElementTree as ET
from xml.parsers import expat
from xml.sax.saxutils import escape

def check(ok, reason="Unsupported DOCX structure"):
    if not ok:
        raise ValueError(reason)

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
D = 'word/document.xml'
C = 'word/comments.xml'
req = json.load(sys.stdin)
src = zipfile.ZipFile(io.BytesIO(base64.b64decode(req['data'])))
entries = src.infolist()
names = [i.filename.lower() for i in entries]
check(len(names) <= 2048 and len(set(names)) == len(names))
check(sum(i.file_size for i in entries) <= 32*1024*1024)
check(all(i.compress_type in (0,8) and not i.flag_bits & 1 and i.filename == i.orig_filename
          and not i.filename.startswith('/') and '\\' not in i.filename and '..' not in i.filename.split('/')
          for i in entries))
check(not any('vbaproject' in n or '_xmlsignatures' in n for n in names), "Signed or macro document")

def xml(name):
    check(src.getinfo(name).file_size <= 4*1024*1024)
    raw = src.read(name)
    raw.decode('utf-8')
    check(b'\x00' not in raw and b'<!' not in raw)
    check(not re.search(br'<\?xml[^?]*encoding\s*=\s*["\'](?!utf-8["\'])', raw, re.I))
    return raw, ET.fromstring(raw)

def relation(name, kind, target):
    links = [n for n in xml(name)[1] if n.get('Type') == R + kind]
    check(len(links) == 1 and links[0].get('TargetMode','Internal') == 'Internal'
          and links[0].get('Target') in target, "Missing or ambiguous DOCX relationship")

relation('_rels/.rels','officeDocument',[D,'/'+D])
types = xml('[Content_Types].xml')[1]
check(any(n.get('PartName') == '/'+D and n.get('ContentType') ==
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml' for n in types))
raw, root = xml(D)
check(root.tag == W+'document' and len(root.findall(W+'body')) == 1)

# Inline separators belong to runs. A w:tab under paragraph properties only
# configures a tab stop and must never become part of a verbatim quote.
separators = {W+'br':'\n', W+'cr':'\n', W+'tab':'\t'}
def paragraph_text(p):
    return ''.join((node.text or '') if node.tag == W+'t' else separators.get(node.tag,'')
                   for run in p.iter(W+'r') for node in run)

comments = {}
if C in src.namelist():
    relation('word/_rels/document.xml.rels','comments',['comments.xml','/'+C])
    for c in xml(C)[1].findall(W+'comment'):
        key = c.get(W+'id')
        check(key and re.fullmatch(r'-?[0-9]{1,10}',key) and key not in comments)
        comments[key] = dict(id=key,author=c.get(W+'author',''),
            text='\n'.join(paragraph_text(p) for p in c.iter(W+'p')))

# Match the exact element events to ElementTree nodes in document order.
parser = expat.ParserCreate(namespace_separator='}')
nodes = iter(root.iter())
offsets = {}
def start(name, attrs):
    n = next(nodes)
    if n.tag == W+'t':
        offsets[n] = parser.CurrentByteIndex
parser.StartElementHandler = start
parser.Parse(raw,True)
def ids(parent,tag):
    return [n.get(W+'id') for n in parent.iter(W+tag)]
markers = ['commentRangeStart','commentRangeEnd','commentReference']
all_ids = [ids(root,t) for t in markers]
anchored = all(len(set(a)) == len(a) and set(a) == set(comments) for a in all_ids)
paragraphs = root.find(W+'body').findall(W+'p')
# An interior paragraph in a multi-paragraph comment may have no local marker.
# Avoid treating it as unannotated. Keep these packages comparison-only.
anchored = anchored and all(set(ids(p,markers[0])) == set(ids(p,markers[1])) == set(ids(p,markers[2])) for p in paragraphs)
fields = any(n.tag in (W+'fldChar',W+'instrText',W+'altChunk') for n in root.iter())
edits = {e['paragraph']:e for e in req['edits']}
check(len(edits) == len(req['edits']), "Duplicate DOCX paragraph")
patches, rows = [], []
for number,p in enumerate(paragraphs,1):
    ts = list(p.iter(W+'t'))
    text = paragraph_text(p)
    a,b,c = [ids(p,t) for t in markers]
    refs = list(dict.fromkeys(a+b+c))
    notes = [comments[k] for k in refs if k in comments]
    # Only normal top-level paragraphs with one ordinary run. Never replace a title,
    # partial range, field, table, hyperlink, tracked edit, drawing or styled heading.
    safe = (anchored and not fields and len(ts)==1 and text.strip() != '' and
            set(a)==set(b)==set(c) and all(n.tag in (W+'pPr',W+'r',W+'commentRangeStart',W+'commentRangeEnd') for n in p))
    for prop in p.findall(W+'pPr'):
        safe &= all(n.tag == W+'pStyle' and n.get(W+'val') in ('Normal','BodyText') for n in prop)
    for run in p.findall(W+'r'):
        safe &= all(n.tag in (W+'t',W+'commentReference',W+'rPr') for n in run)
        safe &= not any(n.tag in (W+'rPrChange',W+'vanish',W+'webHidden') for n in run.iter())
        if run.find(W+'t') is not None and run.find(W+'rPr/'+W+'rStyle') is not None:
            safe = False
    if safe and a:
        seq = {n:i for i,n in enumerate(p.iter())}
        safe = all(seq[n]<seq[ts[0]] for n in p.findall(W+'commentRangeStart')) and all(
            seq[n]>seq[ts[0]] for n in p.findall(W+'commentRangeEnd'))
    rows.append(dict(paragraph=number,text=text,comments=notes,editable=bool(safe)))
    edit = edits.pop(number,None)
    if edit:
        check(safe and text == edit['before'], "Locked or changed DOCX paragraph")
        pos = offsets[ts[0]]
        first = raw.index(b'>',pos)+1
        last = raw.index(b'<',first)
        check(raw[last:last+2] == b'</')
        patches.append((first,last,escape(edit['after']).encode('utf-8')))
check(not edits,"Missing DOCX paragraph")
result = dict(rows=rows)
if patches:
    output = bytearray()
    cursor = 0
    for first,last,content in patches:
        output.extend(raw[cursor:first])
        output.extend(content)
        cursor = last
    output.extend(raw[cursor:])
    revised = ET.fromstring(output)
    for edit in req['edits']:
        p = revised.find(W+'body').findall(W+'p')[edit['paragraph']-1]
        check(next(p.iter(W+'t')).text == edit['after'])
    dst = io.BytesIO()
    with zipfile.ZipFile(dst,'w') as z:
        z.comment = src.comment
        for entry in entries:
            z.writestr(entry, bytes(output) if entry.filename == D else src.read(entry))
    result['data'] = base64.b64encode(dst.getvalue()).decode('ascii')
print(json.dumps(result,ensure_ascii=False))
`;

export async function inspectDocx(bytes: Buffer, ctx: ToolContext, edits: WordEdit[] = []) {
  if (isHostSandboxRestricted(ctx) || bytes.length > DOCX_LIMIT) throw new Error('Native DOCX unavailable in sandbox or above 8 MiB.');
  const signals = [ctx.signal, ctx.userTurnSignal].filter((s): s is AbortSignal => !!s);
  const { code, reason, stdout, stderr } = await runBoundedProcess(
    process.env.TANGU_PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3'),
    ['-I', '-B', '-S', '-X', 'utf8', '-c', worker], {
      cwd: path.parse(process.execPath).root, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
      input: JSON.stringify({ data: bytes.toString('base64'), edits }), timeoutMs: 10_000,
      maxOutputBytes: 20 * 1024 * 1024, signal: AbortSignal.any(signals),
    });
  ctx.signal?.throwIfAborted();
  ctx.userTurnSignal?.throwIfAborted();
  if (code || reason) {
    if (stderr.includes('Locked or changed DOCX paragraph')) throw new Error('Locked or changed DOCX paragraph. Use a .txt comparison.');
    throw new Error('Native DOCX unavailable (requires Python 3 and a supported document). Use a .txt comparison.');
  }
  const result = JSON.parse(stdout) as { rows: WordParagraph[]; data?: string };
  return { rows: result.rows, output: result.data ? Buffer.from(result.data, 'base64') : undefined };
}
