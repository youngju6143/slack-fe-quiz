import assert from 'node:assert/strict';
import { test } from 'node:test';
import { threadToCheck } from '../src/events.js';

const CH = 'C123';
const base = { type: 'message', channel: CH, user: 'U1', ts: '200.000', thread_ts: '100.000' };

test('지정 채널의 사람 스레드 답글이면 질문 ts 반환', () => {
  assert.equal(threadToCheck(base, CH), '100.000');
  assert.equal(threadToCheck({ ...base, subtype: 'thread_broadcast' }, CH), '100.000');
  assert.equal(threadToCheck({ ...base, subtype: 'file_share' }, CH), '100.000');
});

test('다른 채널, 스레드가 아닌 메시지, 스레드 부모는 무시', () => {
  assert.equal(threadToCheck({ ...base, channel: 'C999' }, CH), undefined);
  assert.equal(threadToCheck({ ...base, thread_ts: undefined }, CH), undefined);
  assert.equal(threadToCheck({ ...base, ts: '100.000' }, CH), undefined);
});

test('봇 메시지, 수정·삭제 이벤트는 무시', () => {
  assert.equal(threadToCheck({ ...base, bot_id: 'B1' }, CH), undefined);
  assert.equal(threadToCheck({ ...base, subtype: 'bot_message' }, CH), undefined);
  assert.equal(threadToCheck({ ...base, subtype: 'message_changed' }, CH), undefined);
  assert.equal(threadToCheck({ ...base, subtype: 'message_deleted', user: undefined }, CH), undefined);
});
