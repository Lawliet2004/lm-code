import { onDemand } from '../lib/onDemand';

/** The transcript's renderer, with its Markdown and highlighting. The home page
 * starts without it. Opening a thread or typing the first message fetches it. */
export const transcriptCode = onDemand(() => import('./ConversationTurn'));
