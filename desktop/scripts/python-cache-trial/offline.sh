#!/usr/bin/env bash
set -euo pipefail
dir=$(mktemp -d "$RUNNER_TEMP/forsion relocated.XXXXXXXX")
ditto desktop/build/python "$dir/python"
export TRIAL_OUTPUT="$dir" MPLCONFIGDIR="$dir/matplotlib"
sandbox-exec -p '(version 1)(allow default)(deny network*)' "$dir/python/bin/python3" -I -B - <<'PY'
import io,os,socket,sys,sysconfig
from pathlib import Path
root=Path(os.environ['TRIAL_OUTPUT'])
assert Path(sys.prefix).resolve()==(root/'python').resolve()
try:
    with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as s: s.connect(("127.0.0.1",9))
except PermissionError: pass
else: raise RuntimeError("network sandbox inactive")
from docx import Document
from openpyxl import Workbook,load_workbook
from pptx import Presentation
from reportlab.pdfgen.canvas import Canvas
from pypdf import PdfReader
import pandas,numpy,pdfplumber,pypdfium2,xlsxwriter,lxml.etree,markdown,bs4,tabulate,cryptography.hazmat.primitives.ciphers
import PIL.Image,matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
doc=Document();doc.add_paragraph('offline');doc.save(root/'doc.docx');assert Document(root/'doc.docx').paragraphs[0].text=='offline'
with xlsxwriter.Workbook(root/'writer.xlsx') as writer:
    writer.add_worksheet('upgrade').write('A1','offline')
assert load_workbook(root/'writer.xlsx')['upgrade']['A1'].value=='offline'
w=Workbook();w.active['A1']=42;w.save(root/'data.xlsx');assert load_workbook(root/'data.xlsx').active['A1'].value==42
prs=Presentation();prs.slides.add_slide(prs.slide_layouts[6]);prs.save(root/'slides.pptx');assert len(Presentation(root/'slides.pptx').slides)==1
cv=Canvas(str(root/'a.pdf'));cv.drawString(30,30,'offline');cv.save();assert 'offline' in PdfReader(root/'a.pdf').pages[0].extract_text()
assert pypdfium2.PdfDocument(str(root/'a.pdf'))[0].render().to_pil().width>0
plt.plot([1,2]);plt.savefig(root/'plot.png');assert PIL.Image.open(root/'plot.png').width>0
assert pandas.DataFrame({'x':[1,2]}).sum().iloc[0]==3
print('Offline fresh-process document, spreadsheet, slides, PDF render, plot and data checks passed:',sys.executable)
PY
