import assert from 'node:assert/strict';
import { test } from 'node:test';
import { format } from '../src/format.js';

test('채점 메시지 형식', () => {
  const text = format(
    { score: 72, summary: '오~ 꽤 했네~', strengths: ['A'], improvements: [], script: '첫 줄입니다.\n둘째 줄입니다.' },
    'U1',
  );
  assert.equal(
    text,
    '<@U1> *점수: 72 / 100*\n\n오~ 꽤 했네~\n\n*잘한 점*\n• A\n\n*면접 답변 대본*\n> 첫 줄입니다.\n> 둘째 줄입니다.',
  );
});
