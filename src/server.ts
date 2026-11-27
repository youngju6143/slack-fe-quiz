import { createServer } from 'node:http';
import { SocketModeClient } from '@slack/socket-mode';
import { Cron } from 'croner';
import { askToday } from './ask.js';
import { ASK_CRONS, env, SWEEP_CRON, TIMEZONE } from './config.js';
import { threadToCheck, type MessageEvent } from './events.js';
import { drain, enqueueThread, sweep } from './grade.js';
import { log } from './log.js';
import { isPastAskTime } from './schedule.js';
import { channel, me } from './slack.js';

process.on('unhandledRejection', (e) => log.error('server', '처리되지 않은 Promise 오류', e));
process.on('uncaughtException', (e) => {
  // 상태를 알 수 없으니 종료하고 Railway가 다시 띄우게 함 (상태는 Slack에 있어서 유실 없음)
  log.error('server', '예상하지 못한 오류로 종료합니다', e);
  process.exit(1);
});

// ── Slack Socket Mode: 스레드 답글 실시간 수신 ──

const socket = new SocketModeClient({ appToken: env('SLACK_APP_TOKEN') });
let connected = false;

socket.on('connected', () => {
  connected = true;
  log.info('slack', 'Socket Mode 연결됨');
});
socket.on('reconnecting', () => {
  connected = false;
  log.warn('slack', 'Socket Mode 재연결 중');
});
socket.on('disconnected', () => {
  connected = false;
  log.warn('slack', 'Socket Mode 연결 끊김');
});

socket.on('message', async ({ event, ack, retry_num }: { event: MessageEvent; ack: () => Promise<void>; retry_num?: number }) => {
  // 3초 안에 ack 해야 Slack이 재전송하지 않음. 채점은 큐에서 비동기로
  await ack();
  const questionTs = threadToCheck(event, channel);
  if (!questionTs) return;
  if (retry_num) log.info('slack', `재전송된 이벤트 (retry=${retry_num}, ts=${event.ts}) — 이미 채점했으면 건너뜀`);
  void enqueueThread(questionTs);
});

// ── 스케줄러 ──

const runAsk = (reason: string) =>
  askToday().catch((e) => log.error('ask', `질문 게시 실패 (${reason})`, e));

const runSweep = (reason: string) =>
  sweep()
    .then((s) => {
      if (s.graded || s.deferred || s.failed)
        log.info('grade', `점검 완료 (${reason}): 채점 ${s.graded}, 보류 ${s.deferred}, 실패 ${s.failed}`);
    })
    .catch((e) => log.error('grade', `점검 실패 (${reason})`, e));

const crons: Cron[] = [];

// ── 헬스체크 (PORT가 주어질 때만. Railway 워커로 돌리면 필요 없음) ──

const health = process.env.PORT
  ? createServer((_req, res) => {
      res.writeHead(connected ? 200 : 503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: connected }));
    }).listen(Number(process.env.PORT), () => log.info('server', `헬스체크 :${process.env.PORT}`))
  : undefined;

// ── 시작 ──

const identity = await me(); // 토큰이 잘못됐으면 여기서 바로 실패
log.info('server', `봇 확인됨 (bot_id=${identity.botId}, channel=${channel})`);
await socket.start();

// 서버가 꺼져 있던 동안 들어온 답변부터 채점
void runSweep('시작');

// 오늘 게시 시각이 지났는데 아직 안 올렸으면 (서버가 늦게 떴거나 재시작) 바로 올림
if (isPastAskTime()) void runAsk('시작 시 따라잡기');

for (const pattern of ASK_CRONS)
  crons.push(new Cron(pattern, { timezone: TIMEZONE, protect: true }, () => runAsk(`cron ${pattern}`)));
crons.push(new Cron(SWEEP_CRON, { timezone: TIMEZONE, protect: true }, () => runSweep('정기')));

log.info('scheduler', `다음 질문 게시: ${crons[0].nextRun()?.toISOString()} (${TIMEZONE} ${ASK_CRONS.join(', ')})`);

// ── 종료 (Railway는 재배포 시 SIGTERM을 보냄) ──

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log.info('server', `${signal} 받음, 종료합니다`);
  crons.forEach((c) => c.stop());
  await socket.disconnect().catch(() => {});
  health?.close();
  // 진행 중인 채점은 최대 20초 기다림. 그 안에 못 끝나도 채점 메시지가 없으니 다음 실행에서 다시 채점됨
  await Promise.race([drain(), new Promise((r) => setTimeout(r, 20_000))]);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
