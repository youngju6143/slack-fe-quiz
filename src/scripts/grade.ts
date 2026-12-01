// 수동 실행용: 최근 4일 안에 답글이 달린 질문 스레드를 한 번 훑어 채점하고 종료. `npm run grade`
import { sweep } from '../grade.js';
import { log } from '../log.js';

const s = await sweep();
log.info('grade', `채점 완료: ${s.graded}건 (보류 ${s.deferred}, 실패 ${s.failed})`);
if (s.failed) process.exitCode = 1;
