export const revisionStrings = {
  'revision.quote': { zh: '原句', en: 'Source quote' },
  'revision.comment': { zh: '原批注', en: 'Source comment' },
  'revision.inference': { zh: '推断依据', en: 'Evidence for inference' },
  'revision.proposal': { zh: '建议', en: 'Proposal' },
  'revision.extractedLine': { zh: '提取文本行号', en: 'Extracted line' },
  'revision.paragraph': { zh: '正文段落', en: 'Body paragraph' },
  'revision.page': { zh: '来源页', en: 'Source page' },
  'revision.native': {
    zh: '仅替换所选 DOCX 正文段落的文字，保留原生批注与锚点。按段落定位，换页可能随排版变化。',
    en: 'Only selected DOCX body text changes. Native comments and anchors are retained. Locate by paragraph because pagination may change.',
  },
  'revision.text': {
    zh: '只替换选中的纯文本行，其他字节保持不变。',
    en: 'Only selected plain text lines change. All other bytes are preserved.',
  },
  'revision.bodyOnly': {
    zh: '只改选中的正文行，保留标题、属性和未选内容。外部批注不会复制。',
    en: 'Selected body lines only. Titles, properties and unselected content stay intact. External annotations are not copied.',
  },
  'revision.comparison': {
    zh: '仅生成对照稿，未迁移批注或版式。请回到标注版本的原件核对。',
    en: 'Comparison only. Annotations and layout are not transferred. Check the cited revision of the original.',
  },
} as const;
