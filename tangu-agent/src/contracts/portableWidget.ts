import { validateUIDocument } from './intelligentUi.js';

// Portable definitions are intentionally static. Never import actions, links,
// HTML, recorded input, expressions, or access to another document's data.
export function portableWidget(content: string) {
  if (typeof content !== 'string' || content.length > 32000) throw Error('Invalid widget');
  const doc = validateUIDocument(JSON.parse(content), { widget: true, maxVersion: 2 });
  if (doc.inputs.length || doc.resources.length || doc.state?.length || doc.derived?.length ||
    doc.blocks.some(block => block.kind !== 'text' || block.when)) throw Error('Not a static widget');
  const safe = (value: string) => {
    if (!value.trim() || /[\\/<>@{}[\]]|(?:https?|file|data):/i.test(value)) throw Error('Not plain text');
    return value;
  };
  return JSON.stringify({ version: 1, id: 'template', title: safe(doc.title), inputs: [], resources: [],
    blocks: doc.blocks.map((b,i) => ({ kind: 'text', id: 'text'+i, markdown: safe(b.kind === 'text' ? b.markdown : '') })) });
}
