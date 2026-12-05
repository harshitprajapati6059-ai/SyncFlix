import type { ChatMessage } from '@/types/room';

/**
 * One line that stands in for a message wherever only text fits: a reply
 * quote, a toast, a desktop notification. A picture with no caption has no
 * words of its own, and a poll's words are its question.
 */
export function chatPreviewText(message: Pick<ChatMessage, 'message' | 'image' | 'poll'>): string {
  if (message.poll) return `📊 ${message.message}`;
  if (message.image) return message.message ? `📷 ${message.message}` : '📷 Photo';
  return message.message;
}
