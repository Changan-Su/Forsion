/** What a chat card needs to show a linked widget where the engine that holds the widget cannot be asked (web, phone): it goes
 *  with the result of link_table and of saving the card, and the client reads the table itself. */
import type { WidgetTableLink } from '../contracts/widgetLink.js';
import { readWidgetData, type WidgetInfo } from './widgetStore.js';

export function widgetCardLink(w: WidgetInfo): { id: string; link: WidgetTableLink } | null {
  const { link } = readWidgetData(w);
  return link ? { id: w.manifest.id, link } : null;
}
