import { ASK_TIME_KST } from './config.js';
import { QUESTIONS } from './questions.js';

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 2026-01-05(월)부터 지난 평일 수. 주말은 건너뛰어서 평일마다 다음 질문이 나와요. */
export function weekdayCount(now = new Date()): number {
  const kst = new Date(now.getTime() + KST_OFFSET_MS);
  const start = Date.UTC(2026, 0, 5);
  const today = Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate());
  const days = Math.floor((today - start) / 86_400_000);
  return Math.floor(days / 7) * 5 + Math.min(days % 7, 5);
}

/** 오늘(KST) 질문 번호(0부터) */
export function questionIndex(now = new Date()): number {
  return weekdayCount(now) % QUESTIONS.length;
}

/** 오늘 KST 자정의 unix 초 */
export function kstMidnight(now = new Date()): number {
  return Math.floor((now.getTime() + KST_OFFSET_MS) / 86_400_000) * 86_400 - KST_OFFSET_MS / 1000;
}

/** 평일이고 게시 시각(09:50 KST)이 지났는지 — 서버가 늦게 떴을 때 오늘 질문을 따라잡을지 판단 */
export function isPastAskTime(now = new Date()): boolean {
  const kst = new Date(now.getTime() + KST_OFFSET_MS);
  const day = kst.getUTCDay();
  if (day === 0 || day === 6) return false;
  const minutes = kst.getUTCHours() * 60 + kst.getUTCMinutes();
  return minutes >= ASK_TIME_KST.hour * 60 + ASK_TIME_KST.minute;
}
