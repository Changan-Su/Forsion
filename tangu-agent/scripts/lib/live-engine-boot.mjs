import { rmSync, symlinkSync } from 'node:fs';

/** Each new engine reads provider credentials during startup. Keep the link only for that boot. */
export async function bootWithLiveModel({ authPath, authLink, modelId, launch, listModels, directOnly = false }) {
  symlinkSync(authPath, authLink);
  try {
    const health = await launch();
    const models = await listModels();
    if (!models.some(model => model.id === modelId && (!directOnly || model.source === 'direct'))) {
      const direct = models.filter(model => model.source === 'direct').map(model => model.id);
      const requirement = directOnly ? ' as a direct model' : '';
      throw new Error(`The engine did not load ${modelId}${requirement}. Available direct models: ${direct.join(', ') || '(none)'}.`);
    }
    return health;
  } finally {
    rmSync(authLink, { force: true });
  }
}
