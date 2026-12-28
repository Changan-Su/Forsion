/** Cuts that never leave half of a surrogate pair (half an emoji). Postgres refuses such a
 * string in jsonb, so a tool result holding one could never be saved. */
const isHigh = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;
const splitsPair = (text: string, at: number): boolean =>
  at > 0 && at < text.length && isHigh(text.charCodeAt(at - 1)) && isLow(text.charCodeAt(at));

/** First `max` characters, one fewer when the cut would split a pair. */
export function headChars(text: string, max: number): string {
  return text.slice(0, splitsPair(text, max) ? max - 1 : max);
}
/** Last `max` characters, one fewer when the cut would split a pair. */
export function tailChars(text: string, max: number): string {
  const start = Math.max(0, text.length - max);
  return text.slice(splitsPair(text, start) ? start + 1 : start);
}
/** Page length from `start`: one fewer when the page would end inside a pair, but a page that
 * would become empty takes the whole pair, so a reader following nextOffset always advances. */
export function pageLength(text: string, start: number, length: number): number {
  if (length <= 0 || !splitsPair(text, start + length)) return length;
  return length > 1 ? length - 1 : 2;
}
