// 로컬에서는 프로젝트 루트의 .env를 읽음. Railway처럼 환경변수를 직접 주입하는 곳에선 파일이 없어서 그냥 넘어감
try {
  process.loadEnvFile();
} catch {
  // .env 없음
}

export function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`환경변수 ${name} 가 설정되지 않았어요.`);
  return value;
}

export const QUESTION_EVENT = 'fe_quiz_question';
export const GRADE_EVENT = 'fe_quiz_grade';

// Slack이 앱 설정의 표시 이름을 반영하지 않아서 메시지마다 직접 지정 (chat:write.customize 권한 필요)
export const BOT_NAME = '맹넌이';

export const TIMEZONE = 'Asia/Seoul';

// 기존 GitHub Actions 스케줄 그대로: 평일 KST 09:50 게시, 11:00 백업 (이미 올렸으면 건너뜀)
export const ASK_CRONS = ['50 9 * * 1-5', '0 11 * * 1-5'];
export const ASK_TIME_KST = { hour: 9, minute: 50 };

// 실시간 채점이 놓친 답변(서버 다운타임, 일시 오류)을 다시 훑는 주기
export const SWEEP_CRON = '*/15 * * * *';

// 최근 4일 안에 달린 답변을 채점 (질문이 오래됐어도 OK). 서버가 꺼져 있던 동안의 답변도 이 기간 안이면 복구
export const GRADE_LOOKBACK_DAYS = 4;

// 일시 오류가 아닌 실패(응답 파싱 실패 등)가 이만큼 반복되면 재시작 전까지 그 답변은 건너뜀
export const MAX_PERMANENT_FAILURES = 3;
