import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { planServer } from './http.mjs';
import { PlanSession } from './plan.mjs';
import { ChatGPTPlanProvider } from './provider.mjs';
import { localOcr } from './local-ocr.mjs';

const directory = '/data/connection';
await mkdir(directory, { recursive: true, mode: 0o700 });
const file = join(directory, 'session.json');
const store = {
  async read() {
    try { return JSON.parse(await readFile(file, 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
  },
  async write(value) {
    const temporary = join(directory, randomUUID() + '.tmp');
    try {
      await writeFile(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true });
      await rename(temporary, file);
    } finally {
      await unlink(temporary).catch(() => {});
    }
  },
};

const appOrigin = 'http://127.0.0.1:3000';
const callback = 'http://127.0.0.1:1456/auth/callback';
const provider = new ChatGPTPlanProvider({
  report: entry => console.warn(JSON.stringify({ event: 'plan_inference_failed', ...entry })),
});
const plan = new PlanSession({ store, provider, callback,
  reportStudy: entry => console.warn(JSON.stringify({event:'study_response_check',...entry})),
});
const server = planServer({ plan, appOrigin, callback, recognizeImage:localOcr() });
server.requestTimeout = 30_000;
server.listen(8080, '0.0.0.0');
