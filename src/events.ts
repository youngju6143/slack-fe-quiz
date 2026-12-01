export interface MessageEvent {
  type?: string;
  channel?: string;
  ts?: string;
  thread_ts?: string;
  subtype?: string;
  bot_id?: string;
  user?: string;
}

// 사람이 쓴 스레드 답글로 볼 subtype. message_changed / message_deleted / bot_message / channel_join 등은 무시
const ANSWER_SUBTYPES = new Set([undefined, 'thread_broadcast', 'file_share']);

/**
 * 이 이벤트가 채점할 스레드 답글이면 그 스레드(질문)의 ts를, 아니면 undefined.
 * 질문인지·답변이 채점 기간 안인지·이미 채점했는지는 스레드를 다시 조회해서 grade.ts가 판단함.
 */
export function threadToCheck(event: MessageEvent, channel: string): string | undefined {
  if (event.type !== 'message' || event.channel !== channel) return;
  if (!ANSWER_SUBTYPES.has(event.subtype)) return;
  if (event.bot_id || !event.user) return;
  if (!event.thread_ts || event.thread_ts === event.ts) return;
  return event.thread_ts;
}
