import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backgroundLanguage, languagePath, languageRule, rememberUiLocale } from './backgroundLanguage.js';

const dirs: string[] = [];
const tempFile = () => {
  const dir = mkdtempSync(join(tmpdir(), 'bg-lang-'));
  dirs.push(dir);
  return languagePath(join(dir, 'super-agents.json'));
};

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('background language', () => {
  it('remembers the reported interface language next to the Super Agent state and follows later changes', () => {
    const file = tempFile();
    expect(file.endsWith('ui-locale.json')).toBe(true);
    expect(backgroundLanguage(file)).toBeUndefined();
    rememberUiLocale('zh', () => file);
    expect(JSON.parse(readFileSync(file, 'utf8')).locale).toBe('zh');
    expect(backgroundLanguage(file)).toBe('zh');
    rememberUiLocale('en', () => file);
    expect(backgroundLanguage(file)).toBe('en');
  });

  it('reads a change written by another process (no cache)', () => {
    const file = tempFile();
    rememberUiLocale('en', () => file);
    writeFileSync(file, JSON.stringify({ locale: 'zh' }));
    expect(backgroundLanguage(file)).toBe('zh');
  });

  it('ignores values it does not know', () => {
    const file = tempFile();
    rememberUiLocale('fr', () => file);
    rememberUiLocale(undefined, () => file);
    expect(backgroundLanguage(file)).toBeUndefined();
  });

  it('treats an unreadable or unsupported file as unknown and never overwrites it', () => {
    for (const content of ['\0\0\0', '', JSON.stringify({ locale: 'ja' })]) {
      const file = tempFile();
      writeFileSync(file, content);
      expect(backgroundLanguage(file)).toBeUndefined();
      rememberUiLocale('zh', () => file);
      expect(readFileSync(file, 'utf8')).toBe(content);
    }
  });

  it('does not let a failing path lookup escape into the run', () => {
    expect(() => rememberUiLocale('zh', () => { throw Error('no scope'); })).not.toThrow();
  });

  it('names the target language and keeps quotations and reused labels verbatim', () => {
    const zh = languageRule('zh');
    expect(zh).toContain('in Simplified Chinese, even when the persona, the inputs or your earlier posts use another language');
    expect(zh).toContain('evidence quotes');
    expect(zh).toContain('tentativeInterest');
    expect(zh).toContain('If the task itself asks for a specific language, follow the task.');
    expect(languageRule('en')).toContain('in English');
  });
});

describe('Super Agent prompt suffix', () => {
  it('states the language for authored text, breaks ties for replies, and adds nothing when unknown', async () => {
    const { languageSuffix } = await import('./superRuntime.js');
    expect(languageSuffix('write', 'zh')).toBe('\n' + languageRule('zh'));
    expect(languageSuffix('reply', 'zh')).toBe(' If the language of the discussion is unclear, use Simplified Chinese.');
    expect(languageSuffix('write', undefined)).toBe('');
    expect(languageSuffix('reply', undefined)).toBe('');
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
    // The kickoff message is the stable prompt prefix; the language note stays out of it.
    expect(message).not.toContain('Simplified Chinese');
  });
});
