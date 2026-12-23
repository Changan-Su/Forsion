// 学习插件的引擎半:学习本(book.mjs)+ 两个工具 + 给界面半的路由。
// 工具只在学习模式的会话里出现(ctx.modeFace 指向本插件);别的会话、别的模式里看不见。
import { BookError, bookCsv, createBook } from './book.mjs';

const id = 'study';
const publicError = (e) => (e instanceof BookError ? e.message : 'unavailable');
const RECORD_ERROR = {
  damaged: 'The study book file cannot be read. Nothing was recorded. Tell the user the study book needs attention; do not retry.',
  invalid: 'chapter and topic are required strings.',
  name: 'This chapter or topic name is not allowed (empty, or a reserved word such as __proto__ or constructor). Use another name.',
  identity: 'No local user. Nothing was recorded.',
  disabled: 'The study plugin is turned off. Nothing was recorded.',
  unavailable: 'The study book is unavailable right now. Nothing was recorded.',
};
const DUE_ERROR = {
  damaged: 'The study book file cannot be read. Tell the user the study book needs attention; do not retry.',
  identity: 'No local user.',
  disabled: 'The study plugin is turned off.',
  unavailable: 'The study book is unavailable right now.',
};
const toolError = (table, e) => `Error: ${table[publicError(e)] || table.unavailable}`;

// 工具在模式之外不出现;'__list__' 是工具清单接口的占位会话(设置里列权限用)。
const inStudyMode = (c) => c?.modeFace?.plugin === id;
const listing = (c) => c?.sessionId === '__list__' && !c.runOrigin && !c.remote;

export default {
  activate(ctx) {
    const dataDir = ctx.paths.bundleDataDir || ctx.paths.dataDir;
    if (!dataDir) return;
    const book = createBook(dataDir);
    const enabled = () => ctx.sdk.pluginStore.isPluginEnabledSync(id);
    const isEnabledFor = (profile, c) => !!profile.capabilities.hostExec && enabled() && (inStudyMode(c) || listing(c));

    const record = {
      name: 'study_record',
      mode: 'both',
      // 只写本账号学习本,参数不带文件路径
      capabilities: { sideEffect: 'write', parallel: false },
      isEnabledFor,
      definition: {
        type: 'function',
        function: {
          name: 'study_record',
          description:
            "Record the result of one quiz question in the user's study book, after you judged the answer. Never call for a challenge or request for evidence. Instead, re-read the source and quote it with page number. The study book computes the level and the next review date; report them, do not invent your own. Use the same chapter and topic names every time.",
          parameters: {
            type: 'object',
            additionalProperties: false,
            required: ['chapter', 'topic', 'correct', 'sawAnswer', 'attempt'],
            properties: {
              chapter: { type: 'string', description: 'Chapter or unit name, short and stable.' },
              topic: { type: 'string', description: 'The knowledge point the question tested, short and stable.' },
              attempt: { type: 'integer', minimum: 1, maximum: 3, description: 'Attempt in THIS quiz. Always 1 for the answer returned by a new ask_user quiz, even on a retry of the same topic. After a hint increment to 2, then 3. Ignore prior quizzes and book history.' },
              correct: { type: 'boolean', description: 'Whether the final answer was right.' },
              sawAnswer: { type: 'boolean', description: 'True only when the answer was shown in THIS quiz before the learner got it right. A previous quiz or challenge never counts.' },
              confusedWith: { type: 'string', description: 'The other topic the user mixed this up with, if any.' },
              question: { type: 'string', description: 'The question text, for the next review.' },
            },
          },
        },
      },
      async execute(args, context) {
        try {
          if (!enabled()) return toolError(RECORD_ERROR, new BookError('disabled'));
          const result = await book.record(context.userId, context.sessionId, args || {});
          if (!result.correct) {
            const attempt = args.attempt === 3 ? 3 : args.attempt === 2 ? 2 : 1;
            result.nextStep = attempt === 3
              ? 'Third miss. Give the full worked answer with the source now.'
              : `Miss ${attempt} of this quiz. Give ONLY a folded hint ${attempt}/2, then stop and wait. Do not write the target term in ANY language, even in a compound word, translation or negative example. Hint 1: contrast the two processes. Hint 2: state ONE action performed there and end immediately. No trailing question, no location noun, no translation, no source block. Check your draft silently and remove the target word and any compound containing it. If the learner challenged your feedback, override hints and show the verified solution with a quote and page number. Also skip hints on explicit requests for the answer or giving up. Book history is not this quiz attempt count.`;
          }
          return JSON.stringify(result);
        } catch (e) {
          return toolError(RECORD_ERROR, e);
        }
      },
    };

    const due = {
      name: 'study_due',
      mode: 'both',
      capabilities: { sideEffect: 'read', parallel: true },
      isEnabledFor,
      definition: {
        type: 'function',
        function: {
          name: 'study_due',
          description:
            'List knowledge points due for review today (at most 10), oldest first, with the last question and confusable topics. Call it at the start of a study session.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: { chapter: { type: 'string', description: 'Only this chapter.' } },
          },
        },
      },
      async execute(args, context) {
        try {
          if (!enabled()) return toolError(DUE_ERROR, new BookError('disabled'));
          return JSON.stringify(book.due(context.userId, args || {}));
        } catch (e) {
          return toolError(DUE_ERROR, e);
        }
      },
    };

    ctx.registerPlugin({
      id,
      name: '学习模式',
      nameEn: 'Study mode',
      description: '学习模式:一次一题,学习本按间隔安排复习。',
      descriptionEn: 'Study mode: one question at a time; the study book schedules reviews.',
      defaultEnabled: true,
      scopes: ['global'],
      settings: { fields: [] },
      toolProvider: { id: 'plugin:' + id, tools: () => [record, due] },
    });

    // 界面半读学习本、改名、删除、导出。路由只在本机(宿主的 scoped routes 拒远端)。
    ctx.registerScopedRoutes((router) => {
      const guard = (fn) => async (req, res) => {
        try {
          if (!enabled()) return res.status(409).json({ error: 'disabled' });
          res.json(await fn(req));
        } catch (e) {
          res.status(e instanceof BookError ? 409 : 500).json({ error: publicError(e) });
        }
      };
      router.get('/book', guard((req) => book.read(req.user.userId)));
      router.get('/session/:sessionId', guard((req) => ({ subject: book.chapterOfSession(req.user.userId, req.params.sessionId) })));
      router.post('/missed', guard((req) => ({ items: book.missed(req.user.userId, { chapter: typeof req.body?.chapter === 'string' ? req.body.chapter : undefined }) })));
      router.get('/export', guard((req) => ({ csv: bookCsv(book.read(req.user.userId)) })));
      // body: { scope: 'chapter' | 'topic', chapter, topic?, to? };scope 缺了或类型不对 → invalid
      router.post('/rename', guard((req) => book.rename(req.user.userId, req.body)));
      router.post('/remove', guard((req) => book.remove(req.user.userId, req.body)));
    });
  },
};
