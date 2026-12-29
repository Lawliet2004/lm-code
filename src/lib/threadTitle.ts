/** The backend saves this title until a thread gets its own. It is data: the app shows "New thread". */
export const UNTITLED = 'New conversation';

/** The title to show. An older thread may be titled with the saved form of its first message. */
export function historyTitle(title: string) {
  if (title === UNTITLED) return 'New thread';
  if (!title.startsWith('{"kind":"lmcode-attachments-v1"')) return title;
  const text = /^\{"kind":"lmcode-attachments-v1","text":"((?:[^"\\]|\\.)*)/.exec(title)?.[1];
  if (!text) return 'Attached files';
  try {
    return JSON.parse(`"${text}"`).trim() || 'Attached files';
  } catch {
    return 'Attached files';
  }
}
