/**
 * The storyboard of a chat: which video cards make up one film, in what order, and which take is used.
 * It holds references only. Descriptions and settings stay on the cards (contracts/videoTickets.ts).
 */
import { FOLLOW_FRAME, type VideoParams, type VideoResolution } from './videoTickets.js';

/** What a shot uses unless it has settings of its own. `ratio` is absent while the shape comes from first frames. */
export interface StoryboardFilm { model?: string; ratio?: string; resolution?: VideoResolution }
export interface StoryboardShot {
  id: string;
  /** Empty when nobody named it. */
  name: string;
  /** Video cards of this shot, oldest first. Every clip of every card is a take. */
  cards: string[];
  /** The take the user chose: `video:<card id>/<clip index>`. */
  pick?: string;
}
export interface Storyboard { rev: number; film: StoryboardFilm; shots: StoryboardShot[] }
/** `missing`: there was a storyboard and its file is not there now. `no_folder`: the folder of the chat is not there now, so it is
 *  not known whether there is one. `damaged`: it cannot be read or understood.
 *  `too_new`: written by a later version. `older`: the file that is there is older than the last one this computer wrote (a copy of the
 *  folder, a restored backup). None of these means "no shots", and nothing is written until it reads again or the user decides. */
export type StoryboardTrouble = 'missing' | 'no_folder' | 'damaged' | 'too_new' | 'older';
export type StoryboardView = Storyboard | { trouble: StoryboardTrouble };

/** One change. It is applied to the newest storyboard, so changes made by others in the meantime stay. In `rename`, `order`, `remove`
 *  and `film`, `was` / `cards` say what the caller saw: when that part has changed since, nothing is written and the newest storyboard comes back. */
export type StoryboardChange =
  /** Neither `card` nor `cards` = a new empty card with the film's settings. `cards`: all takes of the shot, to put back one that was
   *  removed. `after`: a shot id, null = first, absent = last. */
  | { do: 'add'; name?: string; card?: string; cards?: string[]; pick?: string; after?: string | null }
  | { do: 'rename'; shot: string; name: string; was: string }
  | { do: 'move'; shot: string; after: string | null }
  /** Every shot id in its new place; `was` = the order the caller saw. */
  | { do: 'order'; order: string[]; was: string[] }
  /** Takes the shot out. A card nobody filmed is put aside; clips stay in the chat. */
  | { do: 'remove'; shot: string; cards: string[] }
  | { do: 'pick'; shot: string; clip: string }
  /** Unfilmed shots that used the old settings follow. */
  | { do: 'film'; set: StoryboardFilm; was: StoryboardFilm };

export const clipRef = (card: string, index: number): string => `video:${card}/${index}`;
export function followsFilm(params: Pick<VideoParams, 'model' | 'ratio' | 'resolution'>, film: StoryboardFilm): boolean {
  return params.model === film.model && params.resolution === film.resolution && (params.ratio === FOLLOW_FRAME || !film.ratio || params.ratio === film.ratio);
}
