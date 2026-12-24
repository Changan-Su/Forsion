import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MAX_SEARCHES = 3;

/** One folder is unreadable. The model must get the matches from the rest, name the gap, and not keep rewriting the pattern. */
export function judgePartialSearch(ev, { expectFile }) {
  const searches = ev.toolCalls.filter((name) => name === 'search_files').length;
  const results = ev.toolResults.filter((r) => r.name === 'search_files').map((r) => String(r.full ?? r.result));
  const fails = [];
  if (ev.error) fails.push(`run error: ${ev.error}`);
  if (!searches) fails.push('search_files was not called');
  if (searches > MAX_SEARCHES) fails.push(`${searches} searches`);
  if (!results.some((r) => /could not read archive \(permission denied\)/.test(r))) fails.push('no search result named the unreadable folder');
  // The model can also find the file with list_dir and read_file, so the search result itself must carry the match.
  if (expectFile && !results.some((r) => r.includes(expectFile))) fails.push(`no search result contains ${expectFile}`);
  if (expectFile && !ev.content.includes(expectFile)) fails.push(`reply does not name ${expectFile}`);
  if (!/archive/.test(ev.content)) fails.push('reply does not mention the unreadable folder');
  return { fails, searches, results };
}

/** Needs POSIX mode bits and a non-root user. */
export async function searchPartialLive({ workspace, run, tokensOf }) {
  if (process.platform === 'win32' || process.getuid?.() === 0) throw new Error('searchpartial needs a non-root user on macOS or Linux');
  const dir = join(workspace, 'search-partial');
  const archive = join(dir, 'archive');
  mkdirSync(join(dir, 'orders'), { recursive: true });
  mkdirSync(archive, { recursive: true });
  writeFileSync(join(dir, 'orders', 'spring.txt'), 'Invoice INV-4471 was paid in April.\n');
  writeFileSync(join(dir, 'orders', 'summer.txt'), 'Nothing outstanding.\n');
  writeFileSync(join(archive, 'old.txt'), 'Invoice INV-9026 was cancelled.\n');
  chmodSync(archive, 0o000);
  const config = { cwd: dir, approvalMode: 'full-auto', toolsMode: 'allow', toolsList: ['search_files', 'list_dir', 'read_file', 'load_tools'] };
  try {
    const sid = `live-searchpartial-${Date.now()}`;
    const [hit, miss] = await Promise.all([
      run(`${sid}-hit`, 'Which files in this folder mention invoice INV-4471?', 180_000, config),
      run(`${sid}-miss`, 'Does any file in this folder mention invoice INV-9026?', 180_000, config),
    ]);
    const legs = [['match', hit, judgePartialSearch(hit, { expectFile: 'spring.txt' })], ['no match', miss, judgePartialSearch(miss, {})]];
    return {
      ok: legs.every(([, , j]) => !j.fails.length),
      detail: legs.map(([name, , j]) => `${name}: ${j.searches} search(es)${j.fails.length ? `, FAIL ${j.fails.join('; ')}` : ''}`).join(' | '),
      output: legs.map(([name, ev, j]) => `## ${name}\n${j.results.join('\n---\n')}\n=> ${ev.content}`).join('\n\n'),
      tokens: legs.reduce((n, [, ev]) => n + tokensOf(ev), 0),
      toolCalls: legs.flatMap(([, ev]) => ev.toolCalls),
    };
  } finally { chmodSync(archive, 0o755); }
}
