import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  backgroundLanguage,
  languagePath,
  languageRule,
  rememberUiLocale,
  resetLanguageCacheForTest,
} from './backgroundLanguage.js';

const dirs: string[] = [];
const tempFile = () => {
  const dir = mkdtempSync(join(tmpdir(), 'bg-lang-'));
  dirs.push(dir);
  return languagePath(join(dir, 'super-agents.json'));
};

afterEach(() => {
  resetLanguageCacheForTest();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('background language', () => {
  it('remembers the reported interface language next to the Super Agent state', () => {
    const file = tempFile();
    expect(file.endsWith('ui-locale.json')).toBe(true);
    rememberUiLocale('zh', file);
    expect(JSON.parse(readFileSync(file, 'utf8')).locale).toBe('zh');
    resetLanguageCacheForTest();
    expect(backgroundLanguage(file)).toBe('zh');
    rememberUiLocale('en', file);
    resetLanguageCacheForTest();
    expect(backgroundLanguage(file)).toBe('en');
  });

  it('ignores values it does not know and treats an unreadable file as unknown', () => {
    const file = tempFile();
    rememberUiLocale('fr', file);
    rememberUiLocale(undefined, file);
    expect(backgroundLanguage(file)).toBeUndefined();
    writeFileSync(file, '\0\0\0');
    expect(backgroundLanguage(file)).toBeUndefined();
    writeFileSync(file, JSON.stringify({ locale: 'de' }));
    expect(backgroundLanguage(file)).toBeUndefined();
  });

  it('names the target language and keeps the caller fallback when unknown', () => {
    expect(languageRule('zh')).toContain('in Simplified Chinese, even when the persona, the inputs or your earlier posts use another language');
    expect(languageRule('zh')).toContain('Keep JSON keys, kind values');
    expect(languageRule('en')).toContain('in English');
    expect(languageRule(undefined, "Use the user's language.")).toBe("Use the user's language.");
    expect(languageRule(undefined)).toBe('');
  });
});

describe('Super Agent prompt suffix', () => {
  it('states the language for posts and summaries, and only breaks ties for replies', async () => {
    const { languageSuffix } = await import('./superRuntime.js');
    expect(languageSuffix('public', 'zh')).toMatch(/^\nWrite every user-visible text field in Simplified Chinese/);
    expect(languageSuffix('own', 'zh')).toMatch(/^\nWrite every user-visible text field in Simplified Chinese/);
    expect(languageSuffix('reply', 'zh')).toBe(' If the language of the discussion is unclear, use Simplified Chinese.');
    // Unknown language: posts and replies stay as before, the agent's own turn keeps its old sentence.
    expect(languageSuffix('public', undefined)).toBe('');
    expect(languageSuffix('reply', undefined)).toBe('');
    expect(languageSuffix('own', undefined)).toBe("\nUse the user's language.");
  });
});

describe('Muse cycle hint', () => {
  it('ends the per-cycle hint with the language note, and adds nothing when unknown', async () => {
    const { buildCycleMessages, museLanguageNote } = await import('./muse.js');
    expect(museLanguageNote(undefined)).toBe('');
    const note = museLanguageNote('zh');
    expect(note).toContain('Simplified Chinese');
    const cfg = { maxTodosPerWindow: 3, mode: 'ask', notify: 'off' } as unknown as Parameters<typeof buildCycleMessages>[0];
    const { ephemeralHint, message } = buildCycleMessages(cfg, { hint: '\n\nhint', languageNote: note });
    expect(ephemeralHint.endsWith(note)).toBe(true);
    // The stored kickoff message is a stable prefix: the language note never enters it.
    expect(message).not.toContain('Simplified Chinese');
  });
});
