import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Usage attribution reads claim windows back from task history: the claimed event
// must keep the claim's sessionId, and a PATCH that ends a claim must say so.
const root = join(import.meta.dir, '..');
const dataDir = await mkdtemp(join(tmpdir(), 'forgeax-task-board-claim-session-test-'));
const port = 35_000 + Math.floor(Math.random() * 1_000);
const base = `http://127.0.0.1:${port}`;
let server: ReturnType<typeof Bun.spawn>;

async function request(path: string, init?: RequestInit) {
  const response = await fetch(`${base}${path}`, { headers: { 'content-type': 'application/json' }, ...init });
  return { response, data: await response.json() as any };
}
const post = (path: string, body: unknown) => request(path, { method: 'POST', body: JSON.stringify(body) });

beforeAll(async () => {
  server = Bun.spawn([process.execPath, join(root, 'server.ts')], {
    cwd: root, env: { ...process.env, PORT: String(port), TASK_BOARD_DATA_DIR: dataDir }, stdout: 'ignore', stderr: 'pipe',
  });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try { if ((await fetch(`${base}/api/summary`)).ok) return; } catch {}
    await Bun.sleep(20);
  }
  throw new Error(`claim session test server did not start: ${await new Response(server.stderr).text()}`);
});

afterAll(async () => {
  server?.kill();
  await server?.exited;
  await rm(dataDir, { recursive: true, force: true });
});

test('claimed history keeps sessionId and PATCH that ends a claim is marked', async () => {
  const session = '01a19630-632a-7d52-8788-761efe188e01';
  const created = await post('/api/tasks', { title: 'claim session fixture', test: true });
  const id = created.data.id;
  const claim = { agentId: 'codex-fixture-01a19630', sessionId: session, process: 'codex', cwd: '/tmp' };
  expect((await post(`/api/tasks/${id}/claim`, claim)).response.status).toBe(200);
  const patched = await request(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ progress: 40, actorId: claim.agentId }) });
  expect(patched.data.status).toBe('claimed');
  expect(patched.data.history.at(-1).claimEnded).toBeUndefined();
  const ended = await request(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'blocked', blockedReason: 'fixture', actorId: claim.agentId }) });
  expect(ended.data.claim).toBeNull();
  const history = ended.data.history;
  const claimed = history.find((event: any) => event.type === 'claimed');
  expect(claimed.sessionId).toBe(session);
  expect(claimed.actor).toBe(claim.agentId);
  expect(history.at(-1).type).toBe('updated');
  expect(history.at(-1).claimEnded).toBe(true);
  const again = await request(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ progress: 50 }) });
  expect(again.data.history.at(-1).claimEnded).toBeUndefined();
});
