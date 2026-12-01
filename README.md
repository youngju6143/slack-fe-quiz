# slack-fe-quiz

평일마다 Slack 채널에 프론트엔드 면접 질문을 올리고, 스레드에 달린 답변을 Gemini로 채점해 피드백을 남기는 봇(맹넌이)입니다.
GitHub Actions 없이 **상시 실행 Node.js 서버** 하나로 동작합니다.

## 구조

```
                ┌──────────── server.ts (Railway, 상시 실행) ────────────┐
Slack ⇄ Socket Mode ─ message 이벤트 → events.ts(필터) → 채점 큐(grade.ts) → Gemini(llm.ts)
                │                                            ▲               │
                │  croner (Asia/Seoul)                       │               ▼
                │   ├ 평일 09:50 / 11:00 → ask.ts (질문 게시)  │        Slack 스레드에 결과
                │   └ 15분마다 → sweep (놓친 답변 재채점) ─────┘
                └────────────────────────────────────────────────────────┘
```

| 파일 | 역할 |
|---|---|
| `src/server.ts` | 진입점. Socket Mode 연결, 스케줄러, 시작 시 복구, 종료 처리, (선택) 헬스체크 |
| `src/ask.ts` | 오늘 질문 게시. 이미 올렸으면 건너뜀, 배포 중 동시 게시되면 하나만 남김 |
| `src/schedule.ts` | 질문 순서(2026-01-05 기준 평일 수), KST 날짜 계산 |
| `src/grade.ts` | 스레드 단위 채점, 직렬 큐, 정기 점검(sweep) |
| `src/llm.ts` | Gemini 호출, 채점 프롬프트, 재시도·대체 모델 |
| `src/events.ts` | Slack 이벤트 중 채점할 스레드 답글만 골라냄 |
| `src/format.ts` | 채점 결과 → Slack 메시지 |
| `src/questions.ts` | 질문 목록 |
| `src/scripts/*.ts` | 수동 1회 실행용 (`npm run ask`, `npm run grade`) |

### 상태 저장: Slack 메시지 metadata

별도 DB 없이 Slack 메시지 metadata를 상태 저장소로 씁니다. (기존 방식 그대로)

- 질문 메시지: `fe_quiz_question` `{ index, question }` → 질문 `ts`와 질문 정보
- 채점 메시지: `fe_quiz_grade` `{ answer_ts }` → 어떤 답변을 채점했는지

그래서 서버가 재시작·재배포되어도 상태가 그대로이고, Railway에 Volume/DB를 붙일 필요가 없습니다. 메모리에는 채점 큐와 실패 횟수만 둡니다.

### 중복·안정성 처리

| 상황 | 처리 |
|---|---|
| 서버 재시작 후 같은 질문 재게시 | 게시 전에 오늘(KST) 올린 질문이 있는지 Slack에서 확인 |
| 배포 중 새/옛 인스턴스가 동시에 게시 | 게시 후 다시 조회해서 가장 먼저 올라간 것만 남기고 삭제 |
| 서버가 09:50 이후에 뜸 | 시작 시 평일 09:50이 지났고 아직 안 올렸으면 바로 게시 |
| Slack 이벤트 재전송·연속 답글 | 이벤트는 "이 스레드 확인" 신호일 뿐. 스레드를 다시 조회해서 채점 메시지가 없는 답변만 채점 → 몇 번 와도 결과 같음 |
| 동시 채점 | 전역 직렬 큐(한 번에 한 스레드). 같은 스레드가 대기 중이면 합침. 게시 직전에 한 번 더 채점 여부 확인 |
| 봇 메시지·수정·삭제 이벤트 | `bot_id`, `message_changed`/`message_deleted` 등 subtype 무시. 채점할 때 최신 스레드를 읽으므로 채점 전에 수정되면 수정본으로, 삭제되면 건너뜀 |
| 서버가 꺼져 있던 동안의 답변 | 시작 시 + 15분마다 최근 4일 안에 답글이 달린 질문 스레드를 훑음 |
| Gemini 429/5xx/네트워크 오류 | 지수 백오프 5회 → 대체 모델 → 그래도 안 되면 보류, 다음 점검에서 재시도 |
| Gemini 영구 오류(400, 응답 파싱 실패) | 다음 점검에서 재시도, 같은 답변이 3회 실패하면 재시작 전까지 건너뜀 |
| 예상 못 한 예외 | 채점·게시 오류는 잡아서 로그만 남기고 서버 유지. 정말 처리 못 한 예외만 종료 → Railway가 재시작 |

로그는 `[slack]`, `[gemini]`, `[grade]`, `[ask]`, `[scheduler]` 범위로 남고, 오류는 `[slack:slack_webapi_platform_error:invalid_auth]`, `[gemini:transient]`처럼 출처가 구분됩니다.

### 정책 (기존과 동일)

- 질문: 평일 KST 09:50 게시, 11:00 백업(이미 올렸으면 건너뜀). 2026-01-05(월)부터 센 평일 수 순서
- 채점: 최근 4일 안에 달린 스레드 답변만 (질문은 오래된 것도 OK). 채점 기준·프롬프트·메시지 형식 그대로
- 바뀐 점: 15분 폴링 → **답변 즉시 채점** (15분 점검은 안전망으로 남김)

---

## 1. Slack 앱 설정

[api.slack.com/apps](https://api.slack.com/apps)에서 기존 앱을 엽니다.

1. **Socket Mode** → Enable Socket Mode 켜기
2. **Basic Information → App-Level Tokens** → Generate Token
   - 스코프: `connections:write`
   - 발급된 `xapp-...` → `SLACK_APP_TOKEN`
3. **OAuth & Permissions → Bot Token Scopes** (변경하면 *Reinstall to Workspace* 필요)

   | 스코프 | 용도 |
   |---|---|
   | `chat:write` | 질문·채점 메시지 게시, 중복 질문 삭제 |
   | `chat:write.customize` | 봇 이름(맹넌이) 지정 |
   | `channels:history` | 공개 채널 메시지 조회 + `message.channels` 이벤트 |
   | `groups:history` | (비공개 채널일 때만) |

4. **Event Subscriptions** → Enable Events 켜기 (Socket Mode라 Request URL은 필요 없음)
   - **Subscribe to bot events**: `message.channels` (비공개 채널이면 `message.groups`)
   - Save Changes → 안내가 뜨면 앱 재설치
5. 채널에 봇이 초대되어 있는지 확인 (`/invite @앱이름`)

## 2. 로컬 실행

Node.js 22.19 이상이 필요합니다 (`.node-version`은 24, `nvm use 24`).

```bash
npm install
cp .env.example .env   # 값 채우기
npm run dev            # 서버 실행 (파일 변경 시 재시작)
```

- `npm run ask` — 오늘 질문을 한 번 올리고 종료 (이미 올렸으면 건너뜀)
- `npm run grade` — 최근 4일 안에 답글이 달린 스레드를 한 번 채점하고 종료
- `npm test` — 단위·통합 테스트 (Slack/Gemini는 가짜로 대체, 토큰 불필요)
- `npm run typecheck`, `npm run build && npm start` — 배포와 같은 방식으로 실행

> ⚠️ 로컬 서버와 Railway 서버를 같은 토큰으로 동시에 띄우면 Slack이 이벤트를 둘 중 한 곳에만 보내고, 둘 다 스케줄러를 돌립니다. 중복 게시·채점은 막혀 있지만 테스트용 채널/앱을 따로 쓰는 걸 권장합니다.

## 3. Railway 배포

1. [railway.com](https://railway.com) → New Project → **Deploy from GitHub repo** → 이 저장소 선택
2. 서비스 **Variables**에 추가: `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `SLACK_CHANNEL_ID`, `GEMINI_API_KEY` (필요하면 `GEMINI_MODEL`, `GEMINI_FALLBACK_MODELS`)
3. 빌드·시작 명령과 재시작 정책은 `railway.json`에 있음 (`npm run build` → `npm start`, 실패 시 재시작)
4. **Settings**
   - 공개 도메인(Networking) 필요 없음 — Socket Mode는 서버가 Slack으로 나가는 연결만 씀
   - Serverless(App Sleeping)는 **끄기** — 상시 연결·스케줄러가 있어야 함
   - Replicas는 **1개**
5. Deploy 후 로그에 `Socket Mode 연결됨`, `다음 질문 게시: ...`가 보이면 성공

`main`에 push하면 자동 재배포됩니다. 재배포 시 SIGTERM을 받으면 스케줄러·연결을 정리하고 진행 중인 채점을 최대 20초 기다린 뒤 종료합니다. 못 끝낸 채점은 새 인스턴스가 시작 시 점검에서 이어서 처리합니다.

### 비용

- **Railway Hobby ($5/월, $5 사용량 포함)**: 이 봇은 메모리 수십 MB, CPU 거의 0이라 포함 사용량 안에서 충분합니다. 신규 가입 시 Trial 크레딧으로 먼저 써볼 수 있습니다.
- 대안
  - **무료 VM (Oracle Cloud Always Free, GCP e2-micro 등)**: 비용 0, 대신 `pm2`나 systemd로 직접 운영 (`npm run build && pm2 start dist/server.js`)
  - **Render 무료 Web Service**: 15분간 들어오는 HTTP가 없으면 잠들어서 Socket Mode·스케줄러에 맞지 않음 (비추천)
- Gemini는 무료 티어로 운영 가능. 모델별 분당/일일 한도가 있어서 채점을 한 번에 하나씩 처리하고, 429면 백오프 후 대체 모델로 넘어갑니다. 한도를 자주 넘으면 `GEMINI_FALLBACK_MODELS`에 다른 모델을 추가하세요.

### 기존 GitHub Actions 정리

- `.github/workflows/ask.yml`, `grade.yml`은 삭제했습니다. (남겨두면 Billing 복구 시 서버와 함께 돌아 중복 실행)
- **cron-job.org에 등록한 `workflow_dispatch` 호출 작업도 꺼주세요.**
- GitHub Secrets의 토큰은 더 이상 쓰이지 않으니 지워도 됩니다.

## 4. 테스트·검증 체크리스트

자동 테스트(`npm test`): 질문 순서·KST 계산, 이벤트 필터, 메시지 형식, 채점 중복 방지·질문 아닌 스레드 무시·실패 후 재시도.

배포 후 수동 확인:

- [ ] 로그에 `봇 확인됨`, `Socket Mode 연결됨`, `다음 질문 게시: ...(09:50 KST에 해당하는 UTC 00:50)`
- [ ] 평일 09:50에 질문이 한 번만 올라옴 (11:00 백업 때 `이미 올라가 있어서 건너뜁니다`)
- [ ] 질문 스레드에 답변 → 수 초~수십 초 안에 채점 메시지
- [ ] 같은 스레드에 답변을 여러 개 연속으로 → 각각 한 번씩만 채점
- [ ] 봇이 아닌 일반 메시지의 스레드, 다른 채널의 스레드 → 채점 안 함
- [ ] 서버를 멈춘 상태에서 답변 → 다시 띄우면 시작 시 점검에서 채점
- [ ] Railway에서 Redeploy → 질문 재게시·중복 채점 없음
- [ ] 평일 09:50 이후에 처음 배포 → 시작하자마자 오늘 질문 게시 (이미 있으면 건너뜀)
- [ ] `GEMINI_API_KEY`를 일부러 틀리게 → `[gemini]` 오류 로그만 남고 서버 유지, 고치고 재배포하면 다음 점검에서 채점
