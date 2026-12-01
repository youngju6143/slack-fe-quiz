// Slack WebClient와 Gemini fetch를 가짜로 바꿔 채점 흐름(중복 방지·필터·재시도)을 검증
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

process.env.SLACK_BOT_TOKEN = 'xoxb-test';
process.env.SLACK_CHANNEL_ID = 'C1';
process.env.GEMINI_API_KEY = 'test';

const { slack } = await import('../src/slack.js');
const { enqueueThread, sweep } = await import('../src/grade.js');
const { GRADE_EVENT, QUESTION_EVENT } = await import('../src/config.js');

const BOT = { bot_id: 'B_ME', user: 'U_ME' };
const now = () => (Date.now() / 1000).toFixed(6);

let thread: any[];
let posted: any[];
let geminiStatus: number;
let geminiCalls: number;

const s = slack as any;
s.auth.test = async () => ({ ok: true, bot_id: 'B_ME', user_id: 'U_ME' });
s.conversations.replies = async () => ({ messages: thread });
s.conversations.history = async () => ({
  messages: [{ ...thread[0], reply_count: thread.length - 1, latest_reply: thread.slice(1).map((m) => m.ts).sort().at(-1) }],
});
s.chat.postMessage = async (args: any) => {
  posted.push(args);
  thread.push({ ...BOT, ts: now(), text: args.text, metadata: args.metadata });
  return { ok: true, ts: now() };
};

globalThis.fetch = (async () => {
  geminiCalls++;
  if (geminiStatus !== 200) return new Response('overloaded', { status: geminiStatus });
  const grade = { score: 80, summary: '좋아~', strengths: ['정확해'], improvements: [], script: '대본입니다.' };
  return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(grade) }] } }] });
}) as typeof fetch;

const Q_TS = now();
const A_TS = now(); // 답변 ts는 채점 기간(최근 4일) 안이어야 함
const OLD_TS = (Date.now() / 1000 - 30 * 86_400).toFixed(6);
beforeEach(() => {
  thread = [
    { ...BOT, ts: Q_TS, text: '질문', metadata: { event_type: QUESTION_EVENT, event_payload: { index: 0, question: '이벤트 루프?' } } },
    { user: 'U_A', ts: A_TS, text: '답변 A' },
    { user: 'U_B', ts: '1.000002', text: '   ' }, // 빈 답변
    { bot_id: 'B_OTHER', ts: '1.000003', text: '다른 봇' },
  ];
  posted = [];
  geminiStatus = 200;
  geminiCalls = 0;
});

test('사람 답변만 채점하고, 같은 스레드를 여러 번 넣어도 한 번만 채점', async () => {
  const results = await Promise.all([enqueueThread(Q_TS), enqueueThread(Q_TS), enqueueThread(Q_TS)]);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].thread_ts, Q_TS);
  assert.deepEqual(posted[0].metadata, { event_type: GRADE_EVENT, event_payload: { answer_ts: A_TS } });
  assert.match(posted[0].text, /^<@U_A> \*점수: 80 \/ 100\*/);
  assert.equal(results[0].graded, 1);

  // 재전송 이벤트·정기 점검이 와도 이미 채점한 답변은 건너뜀
  await enqueueThread(Q_TS);
  await sweep();
  assert.equal(posted.length, 1);
  assert.equal(geminiCalls, 1);
});

test('질문이 아닌 스레드(봇 질문 metadata 없음)는 무시', async () => {
  thread[0] = { user: 'U_X', ts: Q_TS, text: '그냥 대화' };
  await enqueueThread(Q_TS);
  assert.equal(posted.length, 0);
  assert.equal(geminiCalls, 0);
});

test('Gemini 400(영구 오류)은 채점 메시지 없이 실패로 남아 다음 점검에서 재시도', async () => {
  geminiStatus = 400;
  const r = await enqueueThread(Q_TS);
  assert.equal(r.failed, 1);
  assert.equal(posted.length, 0);

  geminiStatus = 200;
  const r2 = await sweep();
  assert.equal(r2.graded, 1);
  assert.equal(posted.length, 1);
});

test('오래된 질문이라도 최근 답변이면 채점 (정기 점검 포함)', async () => {
  thread[0] = { ...thread[0], ts: OLD_TS };
  const r = await sweep();
  assert.equal(r.graded, 1);
  assert.equal(posted[0].thread_ts, OLD_TS);
});

test('채점 기간보다 오래된 답변은 채점하지 않음', async () => {
  thread[0] = { ...thread[0], ts: OLD_TS };
  thread[1] = { ...thread[1], ts: (Number(OLD_TS) + 1).toFixed(6) };
  await enqueueThread(OLD_TS);
  assert.equal(posted.length, 0);
  assert.equal(geminiCalls, 0);
});
