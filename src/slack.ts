import { WebClient } from '@slack/web-api';
import { env } from './config.js';

export const slack = new WebClient(env('SLACK_BOT_TOKEN'));
export const channel = env('SLACK_CHANNEL_ID');

export type Meta = { event_type?: string; event_payload?: Record<string, unknown> };
export type Msg = {
  ts?: string;
  thread_ts?: string;
  text?: string;
  user?: string;
  bot_id?: string;
  subtype?: string;
  reply_count?: number;
  latest_reply?: string;
  metadata?: Meta;
};

let identity: Promise<{ botId?: string; userId?: string }> | undefined;

/** 봇 자신의 bot_id / user_id (한 번만 조회) */
export function me() {
  identity ??= slack.auth.test().then((a) => ({ botId: a.bot_id, userId: a.user_id }));
  identity.catch(() => (identity = undefined)); // 실패하면 다음 호출에서 다시 시도
  return identity;
}

export async function isMineFn() {
  const { botId, userId } = await me();
  return (m: Msg) => (!!m.bot_id && m.bot_id === botId) || m.user === userId;
}
