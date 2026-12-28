/**
 * submodelread / submodelwrite / submodelnamed 用的假 Forsion 云端:一份带倍率的模型目录 + 会员上限。
 * 被考的是主模型(真模型)挑谁:看 delegate 调用里的 model 和子会话落库的 model_id。被挑中的云端模型不真跑,
 * 照 replies 里备好的那段话答(按任务正文里的记号取),主模型拿到的回报和真跑完的一样。
 */
import { createServer } from 'node:http';

const M = (id, name, multiplier) => ({ id, name, provider: 'forsion', modelType: 'llm', multiplier, contextWindow: 200_000 });
export const SUB_MODELS = [
  M('gpt-6-luna-cloud', 'GPT 6 Luna', 1), M('claude-opus-5-6', 'Claude Opus 5.6', 5), M('gpt-6.2-sol', 'GPT 6.2 Sol', 3),
  M('kimi-k3', 'Kimi K3', 0.4), M('ds-4.1-flash', 'DS 4.1 Flash', 0.1),
];
export const multiplierOf = (id) => SUB_MODELS.find((m) => m.id === id)?.multiplier ?? null;

export async function startSubModelCloud(token) {
  const replies = [];
  const calls = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const path = String(req.url || '').split('?')[0];
      const send = (status, json) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json)); };
      if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: 'unauthorized' });
      if (path === '/api/brain/models') return send(200, { models: SUB_MODELS, defaultModelId: 'gpt-6-luna-cloud' });
      if (path === '/api/token-quota/my') return send(200, { modelMultiplierCap: 10, modelTrials: [] });
      if (path === '/api/brain/users/me') return send(200, { id: 'live', username: 'live' });
      if (path === '/api/brain/llm/resolve') { const id = JSON.parse(body).modelId; const model = SUB_MODELS.find((m) => m.id === id); return model ? send(200, { model, apiModelId: id }) : send(404, { detail: 'model not found' }); }
      if (path === '/api/brain/llm/build-and-stream') {
        const modelId = JSON.parse(body).modelId;
        calls.push({ modelId });
        const content = replies.find((r) => body.includes(r.when))?.text || 'Done.';
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const frame = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
        frame({ t: 'token', d: content });
        frame({ t: 'done', content, toolCalls: [], finishReason: 'stop', usage: { prompt_tokens: 100, completion_tokens: 20 } });
        return res.end();
      }
      return send(404, { detail: 'not in this fixture' });
    });
  });
  const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
  return { url: `http://127.0.0.1:${port}`, replies, calls, close: () => server.close() };
}
