import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QUESTIONS } from '../src/questions.js';
import { isPastAskTime, kstMidnight, questionIndex, weekdayCount } from '../src/schedule.js';

// KST 시각 → Date
const kst = (iso: string) => new Date(`${iso}+09:00`);

test('weekdayCount: 기준일 2026-01-05(월)은 0, 평일마다 1씩, 주말은 그대로', () => {
  assert.equal(weekdayCount(kst('2026-01-05T10:00:00')), 0);
  assert.equal(weekdayCount(kst('2026-01-09T10:00:00')), 4); // 금
  assert.equal(weekdayCount(kst('2026-01-10T10:00:00')), 5); // 토 — 다음 평일 값과 같아짐 (기존 공식 유지)
  assert.equal(weekdayCount(kst('2026-01-12T10:00:00')), 5); // 다음 주 월
});

test('weekdayCount: UTC로는 전날이어도 KST 날짜 기준', () => {
  // KST 2026-01-06 00:30 = UTC 2026-01-05 15:30
  assert.equal(weekdayCount(new Date('2026-01-05T15:30:00Z')), 1);
});

test('questionIndex는 질문 개수 안에서 순환', () => {
  const i = questionIndex(kst('2026-11-27T10:00:00'));
  assert.ok(i >= 0 && i < QUESTIONS.length);
});

test('kstMidnight: KST 자정의 unix 초', () => {
  assert.equal(kstMidnight(kst('2026-11-27T13:45:00')), kst('2026-11-27T00:00:00').getTime() / 1000);
  assert.equal(kstMidnight(kst('2026-11-27T00:00:00')), kst('2026-11-27T00:00:00').getTime() / 1000);
});

test('isPastAskTime: 평일 09:50 KST 이후만 true', () => {
  assert.equal(isPastAskTime(kst('2026-11-27T09:49:59')), false); // 금
  assert.equal(isPastAskTime(kst('2026-11-27T09:50:00')), true);
  assert.equal(isPastAskTime(kst('2026-11-27T23:59:00')), true);
  assert.equal(isPastAskTime(kst('2026-11-28T12:00:00')), false); // 토
  assert.equal(isPastAskTime(kst('2026-11-29T12:00:00')), false); // 일
});
