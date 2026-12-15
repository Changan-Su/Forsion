import type { ToolProvider } from '../toolRegistry.js';
import { READ_ONLY_PROGRAM_TOOLS, runReadOnlyProgram } from '../readOnlyProgram.js';

export const readOnlyCodeProvider: ToolProvider = {
  id: 'builtin:read-only-code',
  tools: () => [{
    name: 'read_only_code',
    deferred: true,
    deferHint: 'Read/filter/aggregate several files in one program; only printed evidence enters context. No writes or shell.',
    isEnabledFor: (_profile, ctx) => ctx.supportsReadOnlyCode === true,
    capabilities: { sideEffect: 'read', parallel: false, defaultTimeoutMs: 65_000 },
    definition: { type: 'function', function: {
      name: 'read_only_code',
      description: `Use direct reads for one lookup. For several sources, run isolated JavaScript to filter and aggregate data. tool(name, args) synchronously returns the tool's TEXT result; parse JSON yourself if needed. Only print(value) and a read coverage note return to the model. No await, imports, Node, filesystem or network globals. Available names (subject to current permissions): ${[...READ_ONLY_PROGRAM_TOOLS].join(', ')}. Maximum 32 calls, 2 MB input, 24000 printed characters, 60 seconds. Example: const text = tool("read_file", {path:"data.csv"}); print(text.split("\\n").filter(x => x.includes("ERROR"))); Print source paths, ranges, missing items and counterexamples. A tool error fails the program. Check pagination and truncation before claiming completeness.`,
      parameters: { type: 'object', properties: { code: { type: 'string', description: 'Synchronous JavaScript using tool(name, args) and print(value).' } }, required: ['code'], additionalProperties: false },
    } },
    execute: async (args, ctx) => {
      if (!ctx.runReadOnlyTool) throw new Error('Read-only programs are unavailable in this context');
      const sources: string[] = [];
      let partial = 0, failed = 0;
      const coverage = () => {
        const details = sources.join(', ');
        return `[Read coverage: ${sources.length} calls, ${partial} partial, ${failed} failed. ${details.slice(0, 1600)}${details.length > 1600 ? '…' : ''}]`;
      };
      let selected: string;
      try {
        selected = await runReadOnlyProgram(String(args.code || ''), {
          signal: ctx.signal,
          call: async (name, input, signal) => {
            const path = typeof input.path === 'string' ? input.path : undefined;
            const source = path ? JSON.stringify(path.slice(0, 180)) : name;
            try {
              const text = await ctx.runReadOnlyTool!(name, input, signal, ctx.toolCallId || '');
              const range = /^\[lines (\d+)-(\d+) of (\d+)\]/.exec(text);
              const incomplete = !!(range && (Number(range[1]) > 1 || Number(range[2]) < Number(range[3])))
                || /\n…\[(?:truncated at |line \d+ alone exceeds |\d+ chars omitted)/.test(text);
              if (incomplete) partial++;
              sources.push(source + (range ? ' ' + range[0] : '') + (incomplete ? ' (partial)' : ''));
              return text;
            } catch (error) {
              failed++;
              sources.push(source + ' (failed)');
              throw error;
            }
          },
        });
      } catch (error) {
        ctx.signal?.throwIfAborted();
        throw new Error(`${error instanceof Error ? error.message : error}\n${coverage()}`);
      }
      const result = selected + '\n' + coverage();
      if (result.length > 24_000) throw new Error('Printed output plus read coverage exceeds 24000 characters. Filter the evidence and retry.');
      return result;
    },
  }],
};
