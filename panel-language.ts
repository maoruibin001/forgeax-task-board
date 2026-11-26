import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const nonEnglishScript = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Devanagari}\p{Script=Thai}]/u;
const prose = new Set(['title', 'description', 'result', 'note', 'blockedReason',
  'criterion', 'evidence', 'reviewer', 'reason', 'detail', 'source', 'name', 'agentName']);
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export const pendingTranslation = 'English translation pending. Check the original task record.';

export async function loadPanelTranslations(path: string): Promise<ReadonlyMap<string, string>> {
  const raw = await readFile(path, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '{}';
    throw error;
  });
  const entries = Object.entries(JSON.parse(raw));
  if (entries.some(([key, value]) => !/^[a-f0-9]{64}$/.test(key)
    || typeof value !== 'string' || !value.trim() || nonEnglishScript.test(value))) {
    throw new Error('Invalid Task Center English translation file');
  }
  return new Map(entries as [string, string][]);
}

export function panelEnglish(value: unknown, translations: ReadonlyMap<string, string>): unknown {
  if (Array.isArray(value)) return value.map(item => panelEnglish(item, translations));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key,
    prose.has(key) && typeof field === 'string' && nonEnglishScript.test(field)
      ? translations.get(digest(field)) ?? pendingTranslation
      : panelEnglish(field, translations),
  ]));
}

export function panelWriteError(input: unknown, previous?: unknown, path = ''): string | null {
  if (!input || typeof input !== 'object') return null;
  for (const [key, value] of Object.entries(input)) {
    const field = path ? `${path}.${key}` : key;
    const old = previous && typeof previous === 'object' ? Object.getOwnPropertyDescriptor(previous, key)?.value : undefined;
    if (value === old) continue;
    if (key !== 'agentName' && prose.has(key) && typeof value === 'string' && (nonEnglishScript.test(value) || value === pendingTranslation)) {
      return `Enter English text in ${field} and retry.`;
    }
    const error = panelWriteError(value, old, field);
    if (error) return error;
  }
  return null;
}
