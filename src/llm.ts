import { env } from "./config.js";

export interface Grade {
  score: number;
  summary: string;
  strengths: string[];
  improvements: string[];
  script: string;
}

const SYSTEM = `당신은 국내 IT 기업의 시니어 프론트엔드 면접관입니다.
지원자(주니어 프론트엔드 개발자)가 기술 질문에 답한 내용을 채점하고, 모범 답안을 면접 대본으로 작성합니다.

[채점 기준 - 100점 만점]
- 정확성 (50점): 틀린 설명, 오해의 소지가 있는 표현은 감점
- 핵심 개념 포함 (30점): 면접관이 기대하는 키워드와 원리를 빠짐없이 다뤘는지
- 구체성 (20점): 예시, 실무 경험, 사용 시점/트레이드오프를 언급했는지
점수는 후하게 주지 말고 실제 면접 기준으로 매기세요.

[summary / strengths / improvements 말투]
- 이 세 필드는 지원자에게 직접 말하듯 친한 사이의 반말로, 늘어지고 애교 섞인 말투를 쓰세요.
- 말끝을 "~", "아~", "구~", "라~"처럼 길게 늘이세요. 예: "야아~ 그러면 안 된다구~", "이렇게 대답하지 말라 했잖아아~", "이런 거 같이 공부해주라~", "오~ 이건 잘 짚었네~"
- 말투만 귀엽게 하고 지적 내용은 정확하고 구체적으로 유지하세요. 존댓말("~요", "~습니다")은 쓰지 마세요.

[strengths / improvements]
- 각 항목은 한 문장, 구체적으로. improvements에는 틀린 내용을 바로잡는 설명을 포함하세요.
- 잘한 점이 없으면 strengths는 빈 배열로 두세요.

[script - 면접 답변 대본]
- 면접장에서 그대로 소리 내어 읽을 수 있는 1분~1분 30초 분량 (한국어 약 400~600자)
- 면접관에게 말하는 존댓말 구어체 ("~입니다", "~했습니다"). 위의 반말 말투를 여기에는 절대 쓰지 마세요.
- 구성: 한 문장 결론 → 동작 원리 → 실무 예시나 사용 시점 → 짧은 마무리
- 마크다운, 글머리 기호, 코드 블록 금지. 코드는 말로 풀어서 설명하세요.
- 문단은 줄바꿈으로 2~4개로 나누세요.`;

const SCHEMA = {
  type: "OBJECT",
  properties: {
    score: { type: "INTEGER", description: "0~100 점수" },
    summary: { type: "STRING", description: "한 줄 총평" },
    strengths: { type: "ARRAY", items: { type: "STRING" } },
    improvements: { type: "ARRAY", items: { type: "STRING" } },
    script: { type: "STRING" },
  },
  required: ["score", "summary", "strengths", "improvements", "script"],
  propertyOrdering: ["score", "summary", "strengths", "improvements", "script"],
};

/** Gemini 쪽에서 난 오류 (로그에서 Slack 오류와 구분하려고) */
export class GeminiError extends Error {}

/** 503(과부하)·429(한도 초과)처럼 잠시 후 다시 시도하면 되는 오류 */
export class TransientGeminiError extends GeminiError {}

const MAX_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 90_000;

export async function gradeAnswer(
  question: string,
  answer: string,
): Promise<Grade> {
  // 기본 모델이 과부하면 GEMINI_FALLBACK_MODELS(쉼표 구분)에 적힌 모델로 차례대로 시도
  const models = [
    process.env.GEMINI_MODEL || "gemini-3.8-flash",
    ...(process.env.GEMINI_FALLBACK_MODELS ?? "")
      .split(",")
      .map((m) => m.trim())
      .filter(Boolean),
  ];

  let lastError: Error | undefined;
  for (const model of models) {
    try {
      return await callGemini(model, question, answer);
    } catch (e) {
      if (!(e instanceof TransientGeminiError)) throw e;
      lastError = e;
      console.warn(`[gemini] ${model} 사용 불가, 다음 모델로 넘어갑니다: ${e.message}`);
    }
  }
  throw lastError!;
}

async function callGemini(
  model: string,
  question: string,
  answer: string,
): Promise<Grade> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: SYSTEM }] },
    contents: [
      {
        role: "user",
        parts: [{ text: `[질문]\n${question}\n\n[지원자 답변]\n${answer}` }],
      },
    ],
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: SCHEMA,
      temperature: 0.3,
    },
  });

  for (let attempt = 1; ; attempt++) {
    // 5s → 10s → 20s → 40s (+ 지터)
    const backoff = 5_000 * 2 ** (attempt - 1) + Math.random() * 1_000;

    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": env("GEMINI_API_KEY"),
        },
        body,
        // 상시 서버라서 응답이 안 오면 채점 큐 전체가 멈추지 않도록 끊어줌
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (e) {
      // 네트워크 오류·타임아웃도 잠시 후 다시 시도하면 되는 오류로 취급
      if (attempt < MAX_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, backoff));
        continue;
      }
      throw new TransientGeminiError(
        `Gemini 요청 실패 (${model}): ${(e as Error).message}`,
      );
    }

    const transient = res.status === 429 || res.status >= 500;
    if (transient && attempt < MAX_ATTEMPTS) {
      // Retry-After 헤더가 있으면 그 값을 우선
      const retryAfter = Number(res.headers.get("retry-after")) * 1000;
      await new Promise((r) => setTimeout(r, retryAfter || backoff));
      continue;
    }
    if (!res.ok) {
      const msg = `Gemini API 오류 ${res.status} (${model}): ${await res.text()}`;
      throw transient ? new TransientGeminiError(msg) : new GeminiError(msg);
    }

    const data = (await res.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
    };
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text)
      throw new GeminiError(`Gemini 응답이 비어 있어요: ${JSON.stringify(data)}`);
    try {
      return JSON.parse(text) as Grade;
    } catch {
      throw new GeminiError(`Gemini 응답을 JSON으로 읽지 못했어요 (${model}): ${text.slice(0, 200)}`);
    }
  }
}
