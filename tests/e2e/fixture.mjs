import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const run = promisify(execFile);
const cwd = fileURLToPath(new URL('../../', import.meta.url));
const loopback = '127.0.0.1';

export async function until(description, probe, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await probe();
    if (result) return result;
    await delay(125);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function localPort() {
  const socket = createServer();
  await new Promise((resolve, reject) => socket.once('error', reject).listen(0, loopback, resolve));
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
}

export async function createFixture(provider) {
  await access(new URL('../../.next/BUILD_ID', import.meta.url)).catch(() => {
    throw new Error('Run npm run build before npm run test:e2e.');
  });
  const containers = [];
  const children = [];
  const identifier = randomUUID().slice(0, 12);
  const env = { ...process.env,
    POSTGRES_PASSWORD: randomBytes(24).toString('hex'), NODE_ENV: 'production',
    AUTH_SECRET: randomBytes(40).toString('hex'), COOKIE_SECURE: 'false',
    OPENAI_BASE_URL: provider.baseUrl, OPENAI_API_KEY: provider.key, OPENAI_API_MODE: provider.mode,
    ADMIN_EMAIL: `admin-${identifier}@qa.example`, DEFAULT_MODEL: 'auto',
    AVAILABLE_MODELS: 'auto,test-text', DAILY_MESSAGE_LIMIT: '20', QUEUE_TTL_MINUTES: '15',
    NEXT_TELEMETRY_DISABLED: '1',
  };
  const options = { cwd, env, windowsHide: true, timeout: 120_000 };
  const docker = async (...args) => (await run('docker', args, options)).stdout.trim();

  async function container(name, image, port, args, ready) {
    const id = await docker('run', '--rm', '-d', '--name', `buffett-e2e-${identifier}-${name}`,
      '--label', `buffett.e2e=${identifier}`, '-p', `${loopback}::${port}`, ...args, image);
    assert.match(id, /^[0-9a-f]{64}$/);
    containers.push(id);
    await until(`${name} readiness`, () => docker('exec', id, ...ready).then(() => true, () => false));
    const hostPort = (await docker('port', id, `${port}/tcp`)).match(/^127\.0\.0\.1:(\d+)$/);
    assert.ok(hostPort, `Expected a dedicated loopback port for ${name}`);
    return { id, port: Number(hostPort[1]) };
  }

  function start(label, args, overrides = {}) {
    const child = spawn(process.execPath, args, { cwd, env: { ...env, ...overrides }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { log = (log + chunk).slice(-6000); });
    child.once('error', (error) => { log += `\n${error.message}`; });
    children.push({ child, label, getLog: () => log });
  }

  async function stopProcess(entry) {
    const { child } = entry;
    entry.testStopped = true;
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
    try { await exited; } finally { clearTimeout(timer); }
  }

  async function close() {
    await Promise.all(children.map(stopProcess));
    await Promise.all(containers.map((id) => docker('stop', '--time', '1', id)));
  }

  try {
    const postgres = await container('postgres', 'postgres:16-alpine', 5432,
      ['-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_USER=qa', '-e', 'POSTGRES_DB=buffett_e2e'],
      ['pg_isready', '-h', '127.0.0.1', '-U', 'qa', '-d', 'buffett_e2e']);
    const redis = await container('redis', 'redis:7-alpine', 6379, [], ['redis-cli', 'ping']);
    env.DATABASE_URL = `postgresql://qa:${env.POSTGRES_PASSWORD}@${loopback}:${postgres.port}/buffett_e2e`;
    env.REDIS_URL = `redis://${loopback}:${redis.port}`;
    const port = await localPort();
    const baseUrl = `http://${loopback}:${port}`;
    await run(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], options);
    await run(process.execPath, ['--import', 'tsx', 'prisma/seed.ts'], options);
    start('web', ['node_modules/next/dist/bin/next', 'start', '-p', String(port), '-H', loopback]);
    function startWorkers(timeoutSeconds = 180) {
      for (const label of ['worker 1', 'worker 2']) start(label, ['--import', 'tsx', 'src/worker/index.ts'], { MODEL_TIMEOUT_SECONDS: String(timeoutSeconds) });
    }
    startWorkers();
    const stopWorkers = () => Promise.all(children.filter((entry) => !entry.testStopped && entry.label.startsWith('worker')).map(stopProcess));
    async function whileRedisPaused(check) {
      await docker('pause', redis.id);
      try { await check(); } finally { await docker('unpause', redis.id); }
    }
    function checkProcesses() {
      for (const { child, label, getLog, testStopped } of children) {
        if (!testStopped && (child.exitCode !== null || child.signalCode !== null)) throw new Error(`${label} exited: ${getLog()}`);
      }
    }
    await until('web /api/health with PostgreSQL and Redis', async () => {
      checkProcesses();
      return fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(2500) })
        .then(async (response) => response.ok && (await response.json()).status === 'ok', () => false);
    });
    console.log(`QA web ${baseUrl}, PostgreSQL ${postgres.port}, Redis ${redis.port}, two workers`);
    async function ageQueuedRequest(id) {
      assert.match(id, /^[a-z0-9-]+$/i);
      const sql = `UPDATE "Generation" SET "queuedAt" = CURRENT_TIMESTAMP - INTERVAL '16 minutes' WHERE id = '${id}' AND status = 'QUEUED'`;
      assert.match(await docker('exec', postgres.id, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'qa', '-d', 'buffett_e2e', '-c', sql), /UPDATE 1/);
    }
    return { adminEmail: env.ADMIN_EMAIL, baseUrl, ageQueuedRequest, checkProcesses, close, whileRedisPaused, stopWorkers, startWorkers };
  } catch (error) {
    await close();
    throw error;
  }
}
