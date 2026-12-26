/**
 * Video cards: what the engine stores for one requested clip and what the clients draw.
 * A card only becomes a paid video through POST /agent/video-tickets/:id/shoot. An engine started by the desktop app
 * also asks that request for a one-time permit, which the app signs for a press on the button or for a request from
 * another device of the same account (contracts/shootPermit.ts).
 */
import type { StoryboardView } from './storyboard.js';

export type VideoResolution = '480p' | '720p' | '768p' | '1080p' | '2k' | '4k';
/** Low to high; switching model picks the nearest one. */
export const VIDEO_RESOLUTIONS: readonly VideoResolution[] = ['480p', '720p', '768p', '1080p', '2k', '4k'];
/** With a first frame the picture shape always follows that frame. */
export const FOLLOW_FRAME = 'adaptive';

export interface VideoCapabilities {
  duration: { min: number; max: number; default: number };
  ratios: string[];
  defaultRatio: string;
  resolutions: VideoResolution[];
  defaultResolution: VideoResolution;
  maxCount: number;
  firstFrame: boolean;
  lastFrame: boolean;
  /** Whether the soundtrack can be turned off. */
  audio: boolean;
}
export interface VideoModel {
  id: string;
  name: string;
  provider: string;
  capabilities: VideoCapabilities;
  /** Resolutions that have a price. Absent for a model reached with the user's own key. */
  priced?: string[];
}
export interface VideoParams {
  model: string;
  duration: number;
  ratio: string;
  resolution: VideoResolution;
  count: number;
  audio: boolean;
  firstFrame: boolean;
  lastFrame: boolean;
}
/** Where the money would come from. Computed by the server; `own_key` is the user's own provider account. */
export type VideoEstimate =
  | { source: 'quota'; period: 'weekly' | 'daily'; percent: number; underOne: boolean }
  | { source: 'points'; points: number }
  | { source: 'quota_points'; points: number }
  | { source: 'insufficient'; canEnablePoints: boolean }
  | { source: 'unlimited' }
  | { source: 'unpriced' }
  | { source: 'own_key' };
export interface VideoOption<T> { value: T; estimate: VideoEstimate | null }
export interface VideoQuote {
  params: VideoParams;
  adjusted: string[];
  estimate: VideoEstimate;
  /** null = this card cannot be shot as it stands (unless the estimate is `own_key`, which needs no quote). */
  quote: { id: string; expiresAt: string } | null;
  options: {
    model: VideoOption<string>[];
    duration: VideoOption<number>[];
    resolution: VideoOption<string>[];
    count: VideoOption<number>[];
  };
}

export type VideoClipState = 'queued' | 'running' | 'saving' | 'ready' | 'failed' | 'cancelled';
export interface VideoClipView {
  index: number;
  state: VideoClipState;
  startedAt?: string;
  error?: { code: string; message: string };
  /** Present once the clip is on this computer. `path` is absolute. */
  file?: { name: string; path: string; bytes: number };
}
export type VideoTicketField = 'prompt' | 'model' | 'duration' | 'ratio' | 'resolution' | 'count' | 'audio' | 'firstFrame' | 'lastFrame';
export type VideoTicketState = 'draft' | 'shooting' | 'done' | 'failed' | 'dismissed';
export interface VideoTicket {
  id: string;
  /** The conversation the card is shown in. */
  sessionId: string;
  /** Set when another conversation (a child session, Muse) asked for it. */
  from?: { sessionId: string; title: string };
  /** The card the agent wrote; cards made from a finished clip carry the first one's id so they stay in its place. */
  anchorId: string;
  rev: number;
  state: VideoTicketState;
  prompt: string;
  params: VideoParams;
  modelName: string;
  /** `version` changes with the picture, so clients know when to fetch it again. */
  frames: { first?: { name: string; version: string }; last?: { name: string; version: string } };
  clips: VideoClipView[];
  /** The user stopped waiting; the clip is still saved when it is finished. */
  notWaiting?: boolean;
  /** Why the last check failed while filming (network, disk). The engine keeps trying. */
  trouble?: string;
  /** Why the last press did not start anything (nothing was filmed or charged). */
  notice?: { code: string; message: string };
  /** What the agent changed the last time it edited this card. Gone once the user changes something themselves. */
  revised?: VideoTicketField[];
  /** The user pressed the button and the service has not confirmed yet that it took the request. */
  unconfirmed?: boolean;
  /** When the card was last put in front of the user (ms). After VIDEO_TICKET_TTL_MS it folds into one line. */
  openedAt: number;
  createdAt: number;
}
export const VIDEO_TICKET_TTL_MS = 7 * 86_400_000;

export interface VideoTicketList {
  tickets: VideoTicket[];
  models: VideoModel[];
  /** false = this device may only look (paired over the local network, or not signed in to the same account). */
  canShoot: boolean;
  /** Only when this chat has one. */
  storyboard?: StoryboardView;
}
/** Tool results name the card so that clients can find the message it belongs to. */
export const VIDEO_TICKET_ID_RE = /\bvt_[0-9a-f]{20}\b/;
