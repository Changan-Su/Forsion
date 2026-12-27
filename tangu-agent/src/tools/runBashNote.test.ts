import { describe, expect, it } from 'vitest';
import { HOST_TOOLS } from './hostExec.js';
import type { ToolContext } from './toolTypes.js';

describe('run_bash note for the user', () => {
  const noteFor = (uiLocale?: string) => {
    const tool = HOST_TOOLS.run_bash.definitionFor!({ uiLocale } as ToolContext);
    return { tool, note: (tool.function.parameters as any).properties.user_note.description as string };
  };
  it('names the interface language, and falls back to the reply language when it is unknown', () => {
    expect(noteFor('zh').note).toContain('Write it in Chinese.');
    expect(noteFor('en').note).toContain('Write it in English.');
    for (const other of [undefined, 'fr', 'constructor']) expect(noteFor(other).note).toContain('the language of your replies');
  });
  it('returns the same object every time and asks for the note first', () => {
    expect(noteFor('zh').tool).toBe(noteFor('zh').tool);
    expect((noteFor('zh').tool.function.parameters as any).required).toEqual(['user_note', 'command']);
  });
  it('runs the command and never the note', async () => {
    const out = await HOST_TOOLS.run_bash.execute({ user_note: 'echo from-note', command: 'echo from-command' }, { cwd: process.cwd() } as ToolContext);
    expect(out).toContain('from-command');
    expect(out).not.toContain('from-note');
    expect(await HOST_TOOLS.run_bash.execute({ command: 'echo no-note' }, { cwd: process.cwd() } as ToolContext)).toContain('no-note');
  });
});
