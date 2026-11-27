import { BOT_NAME, QUESTION_EVENT } from './config.js';
import { log } from './log.js';
import { QUESTIONS } from './questions.js';
import { kstMidnight, questionIndex } from './schedule.js';
import { channel, isMineFn, slack, type Msg } from './slack.js';

/** 오늘(KST) 봇이 올린 질문 메시지들, 오래된 순 */
async function todaysQuestions(): Promise<Msg[]> {
  const isMine = await isMineFn();
  const history = await slack.conversations.history({
    channel,
    oldest: String(kstMidnight()),
    include_all_metadata: true,
    limit: 100,
  });
  return ((history.messages ?? []) as Msg[])
    .filter((m) => isMine(m) && m.metadata?.event_type === QUESTION_EVENT)
    .sort((a, b) => Number(a.ts) - Number(b.ts));
}

let running: Promise<void> | undefined;

/** 오늘 질문을 올림. 이미 올렸으면 건너뜀 (cron·재시작 따라잡기가 겹쳐도 한 번만) */
export function askToday(): Promise<void> {
  running ??= postIfNeeded().finally(() => (running = undefined));
  return running;
}

async function postIfNeeded(): Promise<void> {
  if ((await todaysQuestions()).length > 0) {
    log.info('ask', '오늘 질문은 이미 올라가 있어서 건너뜁니다.');
    return;
  }

  const index = questionIndex();
  const question = QUESTIONS[index];

  const posted = await slack.chat.postMessage({
    channel,
    username: BOT_NAME,
    text: `*[오늘의 FE 질문 #${index + 1}]*\n${question}\n\n_스레드로 답변을 달면 AI가 채점해 드려요._`,
    metadata: {
      event_type: QUESTION_EVENT,
      event_payload: { index, question },
    },
  });
  log.info('ask', `질문 #${index + 1} 전송 (ts=${posted.ts}): ${question}`);

  // 배포 중 새/옛 인스턴스가 동시에 올렸을 수 있으니, 가장 먼저 올라간 것만 남기고 내 것은 지움
  const all = await todaysQuestions();
  if (all.length > 1 && all[0].ts !== posted.ts) {
    await slack.chat.delete({ channel, ts: posted.ts! });
    log.warn('ask', `다른 인스턴스가 먼저 올린 질문(ts=${all[0].ts})이 있어서 방금 올린 질문을 지웠어요.`);
  }
}
