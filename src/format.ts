import type { Grade } from './llm.js';

/** 채점 결과를 Slack 메시지로 */
export function format(g: Grade, userId?: string): string {
  const bullets = (items: string[]) => items.map((s) => `• ${s}`).join('\n');
  const quote = (s: string) => s.trim().split('\n').map((line) => `> ${line}`).join('\n');
  const parts = [
    `${userId ? `<@${userId}> ` : ''}*점수: ${g.score} / 100*`,
    g.summary,
    g.strengths.length ? `*잘한 점*\n${bullets(g.strengths)}` : '',
    g.improvements.length ? `*보완할 점*\n${bullets(g.improvements)}` : '',
    `*면접 답변 대본*\n${quote(g.script)}`,
  ];
  return parts.filter(Boolean).join('\n\n');
}
