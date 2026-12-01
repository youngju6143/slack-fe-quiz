import { BOT_NAME, GRADE_EVENT, GRADE_LOOKBACK_DAYS, MAX_PERMANENT_FAILURES, QUESTION_EVENT } from './config.js';
import { format } from './format.js';
import { gradeAnswer, TransientGeminiError } from './llm.js';
import { log } from './log.js';
import { channel, isMineFn, slack, type Msg } from './slack.js';

export interface Stats {
  graded: number;
  deferred: number; // 일시 오류로 보류 → 다음 점검에서 재시도
  failed: number;
}

const emptyStats = (): Stats => ({ graded: 0, deferred: 0, failed: 0 });
const lookbackOldest = () => Math.floor(Date.now() / 1000) - GRADE_LOOKBACK_DAYS * 86_400;

// 일시 오류가 아닌 실패 횟수 (answer ts → 횟수). 같은 답변에 Gemini를 무한히 부르지 않도록
const permanentFailures = new Map<string, number>();

async function fetchThread(questionTs: string): Promise<Msg[]> {
  const replies = await slack.conversations.replies({ channel, ts: questionTs, include_all_metadata: true, limit: 200 });
  return (replies.messages ?? []) as Msg[];
}

/** 질문 스레드에서 아직 채점 안 된 답변을 모두 채점. 상태는 Slack의 채점 메시지 metadata가 기준이라 몇 번 불러도 안전 */
async function gradeThread(questionTs: string): Promise<Stats> {
  const stats = emptyStats();
  const isMine = await isMineFn();
  const doneIn = (thread: Msg[]) =>
    new Set(
      thread
        .filter((m) => isMine(m) && m.metadata?.event_type === GRADE_EVENT)
        .map((m) => String(m.metadata?.event_payload?.answer_ts)),
    );

  const thread = await fetchThread(questionTs);
  const q = thread[0];
  // 봇이 올린 질문 스레드만. 질문이 오래됐어도 최근 답변이면 채점
  if (!q || q.ts !== questionTs || !isMine(q) || q.metadata?.event_type !== QUESTION_EVENT) return stats;

  const questionText = String(q.metadata?.event_payload?.question ?? q.text);
  const done = doneIn(thread);
  // 채점 기간(최근 4일) 안에 달린 답변만 — 예전에 채점 안 된 답변이 한꺼번에 채점되지 않도록
  const oldest = lookbackOldest();
  const pending = thread
    .slice(1)
    .filter((m) => !isMine(m) && !m.bot_id && m.text?.trim() && Number(m.ts) >= oldest && !done.has(m.ts!));

  for (const answer of pending) {
    if ((permanentFailures.get(answer.ts!) ?? 0) >= MAX_PERMANENT_FAILURES) continue;
    try {
      const result = await gradeAnswer(questionText, answer.text!);

      // 채점하는 동안 다른 인스턴스(배포 중 겹침)가 먼저 채점했으면 올리지 않음
      if (doneIn(await fetchThread(questionTs)).has(answer.ts!)) continue;

      await slack.chat.postMessage({
        channel,
        username: BOT_NAME,
        thread_ts: q.ts,
        text: format(result, answer.user),
        metadata: { event_type: GRADE_EVENT, event_payload: { answer_ts: answer.ts! } },
      });
      permanentFailures.delete(answer.ts!);
      stats.graded++;
      log.info('grade', `채점 완료 (question ts=${q.ts}, answer ts=${answer.ts}, score=${result.score})`);
    } catch (e) {
      if (e instanceof TransientGeminiError) {
        // 채점 메시지를 안 남겼으니 다음 점검에서 자동으로 다시 시도됨
        stats.deferred++;
        log.warn('gemini', `일시적 오류로 채점 보류, 다음 점검에서 재시도 (answer ts=${answer.ts}): ${e.message}`);
        continue;
      }
      const count = (permanentFailures.get(answer.ts!) ?? 0) + 1;
      permanentFailures.set(answer.ts!, count);
      stats.failed++;
      log.error(
        'grade',
        `채점 실패 ${count}/${MAX_PERMANENT_FAILURES}회 (answer ts=${answer.ts})` +
          (count >= MAX_PERMANENT_FAILURES ? ' — 재시작 전까지 이 답변은 건너뜁니다' : ', 다음 점검에서 재시도'),
        e,
      );
    }
  }
  return stats;
}

// ── 채점 큐: Gemini 무료 한도(RPM)를 넘기지 않도록 한 번에 한 스레드씩 처리 ──

let tail: Promise<unknown> = Promise.resolve();
const waiting = new Map<string, Promise<Stats>>();

/** 스레드 채점을 큐에 넣음. 같은 스레드가 이미 대기 중이면 그 작업을 공유 (Slack 이벤트 재전송·연속 답글 대비) */
export function enqueueThread(questionTs: string): Promise<Stats> {
  const existing = waiting.get(questionTs);
  if (existing) return existing;

  const job = tail.then(() => {
    // 실행 시작 이후 들어온 답글은 새 작업으로 다시 큐에 들어가야 하니 대기 목록에서 뺌
    waiting.delete(questionTs);
    return gradeThread(questionTs).catch((e) => {
      log.error('slack', `스레드 처리 실패 (question ts=${questionTs}), 다음 점검에서 재시도`, e);
      return { ...emptyStats(), failed: 1 };
    });
  });
  waiting.set(questionTs, job);
  tail = job;
  return job;
}

/** 진행 중·대기 중인 채점이 끝날 때까지 기다림 (종료 시) */
export const drain = () => tail;

/** 최근 4일 안에 답글이 달린 질문 스레드를 모두 훑음 (질문 날짜 무관) — 서버가 꺼져 있던 동안 놓친 답변, 일시 오류로 보류된 답변 복구 */
export async function sweep(): Promise<Stats> {
  const isMine = await isMineFn();
  const oldest = lookbackOldest();
  const questions: Msg[] = [];
  let cursor: string | undefined;
  do {
    const history = await slack.conversations.history({ channel, cursor, include_all_metadata: true, limit: 200 });
    for (const m of (history.messages ?? []) as Msg[])
      if (isMine(m) && m.metadata?.event_type === QUESTION_EVENT && Number(m.latest_reply ?? 0) >= oldest) questions.push(m);
    cursor = history.response_metadata?.next_cursor || undefined;
  } while (cursor);

  const results = await Promise.all(questions.map((q) => enqueueThread(q.ts!)));
  return results.reduce(
    (a, b) => ({ graded: a.graded + b.graded, deferred: a.deferred + b.deferred, failed: a.failed + b.failed }),
    emptyStats(),
  );
}
