import { promises as fs } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readProjectSettings } from './projectContext.js';

beforeEach(() => {
  vi.stubEnv('TANGU_HOME', '/Notes');
  vi.spyOn(fs, 'realpath').mockResolvedValue('/Work');
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it('待发读取区分项目未配置、默认只读和设置损坏', async () => {
  const read = vi.spyOn(fs, 'readFile');
  read.mockRejectedValueOnce(Object.assign(new Error('missing'), { code: 'ENOENT' }));
  expect(await readProjectSettings('/Work', true)).toBeNull();
  read.mockResolvedValueOnce('{"projects":{}}');
  expect(await readProjectSettings('/Work', true)).toBeNull();
  read.mockResolvedValueOnce('{"projects":{"/Work":{"approvalMode":"readonly"}}}');
  expect(await readProjectSettings('/Work', true)).toEqual({ approvalMode: 'readonly' });
  for (const value of ['', '{}', '{"projects":[]}', '{"projects":{"/Work":false}}']) {
    read.mockResolvedValueOnce(value);
    await expect(readProjectSettings('/Work', true)).rejects.toThrow();
  }
  read.mockRejectedValueOnce(new Error('unavailable'));
  await expect(readProjectSettings('/Work', true)).rejects.toThrow();
  read.mockRejectedValueOnce(new Error('unavailable'));
  expect(await readProjectSettings('/Work')).toBeNull();
});
