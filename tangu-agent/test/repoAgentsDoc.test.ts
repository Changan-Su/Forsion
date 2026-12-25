/**
 * The repository's own AGENTS.md must reach coding agents whole.
 *
 * Codex and Tangu read only the instruction files between the git root and the working directory, and
 * both stop at 32 KB in total (Codex also counts its global instructions against that budget). Anything
 * past the cap is silently dropped, so an oversized AGENTS.md loses its last sections without a warning.
 * This test reads the file through Tangu's real loader from deep working directories, the way an agent
 * working in this repo sees it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProjectDoc, PROJECT_DOC_MAX_BYTES } from '../src/services/projectDoc.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const agentsMd = path.join(repo, 'AGENTS.md');
// Leave room under the 32 KB cap for global instructions and for nested AGENTS.md files in subfolders.
const BUDGET = 24 * 1024;

describe('repository AGENTS.md', () => {
  it('stays within the instruction budget', () => {
    const bytes = Buffer.byteLength(readFileSync(agentsMd, 'utf8'));
    expect(BUDGET).toBeLessThan(PROJECT_DOC_MAX_BYTES);
    expect(bytes, `AGENTS.md is ${bytes} bytes; keep it under ${BUDGET}. Coding agents read at most 32 KB of project instructions and silently drop the rest. Move detail into docs/ and link to it.`).toBeLessThanOrEqual(BUDGET);
  });

  it('keeps the generated block intact', () => {
    const text = readFileSync(agentsMd, 'utf8');
    const begins = text.split('<!-- forsion-agents:begin -->').length - 1;
    const ends = text.split('<!-- forsion-agents:end -->').length - 1;
    expect([begins, ends], 'AGENTS.md must contain exactly one forsion-agents begin/end marker pair; the block between them is generated, so regenerate it instead of editing by hand.').toEqual([1, 1]);
  });

  it.each(['desktop/frontend/src', 'tangu-agent/src/services', 'lcl/engine', 'mobile'])('is read whole from %s', (rel) => {
    const doc = loadProjectDoc(path.join(repo, rel));
    expect(doc?.sources, `an agent working in ${rel} must see the repository AGENTS.md`).toContain(agentsMd);
    expect(doc?.truncated, `project instructions seen from ${rel} were truncated; shrink AGENTS.md or nested instruction files`).toBe(false);
  });
});
