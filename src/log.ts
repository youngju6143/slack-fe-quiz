import { TransientGeminiError, GeminiError } from './llm.js';

type Scope = 'server' | 'scheduler' | 'ask' | 'grade' | 'slack' | 'gemini';

const stamp = () => new Date().toISOString();

export const log = {
  info: (scope: Scope, msg: string) => console.log(`${stamp()} [${scope}] ${msg}`),
  warn: (scope: Scope, msg: string) => console.warn(`${stamp()} [${scope}] ${msg}`),
  error: (scope: Scope, msg: string, e?: unknown) =>
    console.error(`${stamp()} [${scope}] ${msg}${e === undefined ? '' : ` — ${describeError(e)}`}`),
};

/** Slack API 오류와 Gemini API 오류를 구분해서 한 줄로 */
export function describeError(e: unknown): string {
  if (e instanceof TransientGeminiError) return `[gemini:transient] ${e.message}`;
  if (e instanceof GeminiError) return `[gemini] ${e.message}`;
  const code = (e as { code?: unknown })?.code;
  if (typeof code === 'string' && code.startsWith('slack_')) {
    const apiError = (e as { data?: { error?: string } }).data?.error;
    return `[slack:${code}${apiError ? `:${apiError}` : ''}] ${(e as Error).message}`;
  }
  return e instanceof Error ? `${e.name}: ${e.message}\n${e.stack ?? ''}` : String(e);
}
