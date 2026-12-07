import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium, expect } from '@playwright/test';
import { createFixture, until } from './fixture.mjs';
import { createProvider } from './provider.mjs';

async function suite(site, model) {
  const { baseUrl, adminEmail } = site;
  const pass = randomUUID();
  async function api(path, { cookie, method = 'GET', body, status = 200 } = {}) {
    const response = await fetch(baseUrl + path, { method, signal: AbortSignal.timeout(10_000),
      headers: { ...(cookie && { cookie }), ...(body && { 'Content-Type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    assert.equal(response.status, status, `${method} ${path} expected ${status}, received ${response.status}: ${text.slice(0, 180)}`);
    return { data: JSON.parse(text), cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const register = async (email) => {
    const { cookie, data } = await api('/api/auth/register', { method: 'POST', body: { email, password: pass }, status: 201 });
    assert.ok(cookie);
    return { cookie, email, role: data.user.role };
  };
  const admin = await register(adminEmail);
  assert.equal(admin.role, 'ADMIN');
  const people = await Promise.all(Array.from({ length: 8 }, (_, index) => register(`tester-${index}@qa.example`)));
  for (const person of people) {
    assert.equal(person.role, 'USER');
    person.conversation = (await api('/api/conversations', { ...person, method: 'POST', body: { model: 'test-text' }, status: 201 })).data.conversation.id;
  }
  const [first, second, third, fourth, fifth, sixth, seventh, eighth] = people;
  const send = async (person, content, { idempotencyKey = randomUUID(), model: choice = 'test-text', status = 202 } = {}) =>
    (await api(`/api/conversations/${person.conversation}/messages`, { ...person, method: 'POST', body: { content, model: choice, idempotencyKey }, status })).data;
  const state = async (person, job) => (await api(`/api/generations/${job.generationId}`, person)).data;
  const finished = (person, job, expected) => until(`${job.generationId} ${expected}`, async () => {
    site.checkProcesses();
    const result = await state(person, job);
    if (result.status === expected) return result;
    assert.ok(['QUEUED', 'RUNNING'].includes(result.status), `Expected ${expected}, received ${JSON.stringify(result)}`);
    return false;
  });
  const stop = (person, job) => api(`/api/generations/${job.generationId}`, { ...person, method: 'DELETE' });
  const usageInfo = async (person) => (await api('/api/usage', person)).data;
  const usage = async (person) => (await usageInfo(person)).used;
  const history = async (person) => (await api('/api/conversations', person)).data;
  const settings = async (limit, models = ['auto', 'test-text']) => api('/api/admin/settings', { ...admin, method: 'PUT', body: { models, dailyMessageLimit: limit } });

  await api('/api/conversations', { status: 401 });
  await api('/api/admin/settings', { ...first, status: 403 });
  assert.equal((await history(first)).conversations.length, 1);
  const requests = [];
  const initialKey = randomUUID();
  for (const [index, person] of [first, second, third].entries()) {
    const question = `hold-${index + 1}`;
    requests.push(await send(person, question, index ? {} : { idempotencyKey: initialKey }));
    await until(`upstream accepted ${question}`, () => model.find(question));
  }
  assert.equal(model.live.size, 3);
  assert.equal((await send(first, 'hold-1', { idempotencyKey: initialKey, status: 200 })).generationId, requests[0].generationId);
  await send(first, 'second-active', { status: 409 });
  await api(`/api/generations/${requests[0].generationId}`, { ...second, method: 'DELETE', status: 404 });
  await api(`/api/conversations/${first.conversation}`, { ...first, method: 'DELETE', status: 409 });
  const fourthJob = await send(fourth, 'hold-4');
  const fifthJob = await send(fifth, 'hold-5');
  const cancelJob = await send(sixth, 'queued-cancel');
  const expireJob = await send(seventh, 'queued-expire');
  assert.equal((await state(fourth, fourthJob)).position, 1);
  assert.equal((await state(fifth, fifthJob)).position, 2);
  assert.equal(await usage(fourth), 0);
  await stop(sixth, cancelJob);
  await finished(sixth, cancelJob, 'CANCELLED');
  await site.ageQueuedRequest(expireJob.generationId);
  await finished(seventh, expireJob, 'EXPIRED');
  assert.equal(await usage(sixth), 0);
  assert.equal(await usage(seventh), 0);
  const allActive = (await api('/api/admin/generations', admin)).data.generations;
  assert.equal(allActive.filter((job) => job.status === 'RUNNING').length, 3);
  assert.equal(allActive.filter((job) => job.status === 'QUEUED').length, 2);

  model.release('hold-1');
  await finished(first, requests[0], 'COMPLETED');
  await until('fourth started before fifth', () => model.find('hold-4'));
  assert.equal(model.find('hold-5'), undefined);
  await until('partial text for second user', async () => (await state(second, requests[1])).content.includes('hold-2'));
  await stop(second, requests[1]);
  assert.match((await finished(second, requests[1], 'CANCELLED')).content, /模拟回复/);
  await until('upstream stopped second request', () => model.find('hold-2').closed);
  await until('fifth started', () => model.find('hold-5'));
  await api(`/api/admin/generations/${fifthJob.generationId}`, { ...admin, method: 'DELETE' });
  await finished(fifth, fifthJob, 'CANCELLED');
  model.release('hold-3');
  model.release('hold-4');
  await finished(third, requests[2], 'COMPLETED');
  await finished(fourth, fourthJob, 'COMPLETED');
  assert.equal(model.maximum, 3);
  assert.equal(await usage(second), 1);
  assert.deepEqual(model.calls.map((call) => call.question), ['hold-1', 'hold-2', 'hold-3', 'hold-4', 'hold-5']);
  console.log('PASS global concurrency 3 across two workers, FIFO, duplicate submits, per-user isolation, admin/user cancel and expiry');

  await settings(1);
  const denied = await send(second, 'must-not-call-provider');
  await finished(second, denied, 'QUOTA_EXCEEDED');
  assert.equal(await usage(second), 1);
  assert.equal(model.find('must-not-call-provider'), undefined);
  await settings(20, ['auto']);
  await send(seventh, 'missing-model', { status: 422 });
  assert.deepEqual((await api('/api/models', seventh)).data.models, ['auto']);
  await settings(20);
  const upstreamError = await send(seventh, 'provider-error');
  const failure = await finished(seventh, upstreamError, 'FAILED');
  assert.ok(failure.error && !failure.error.includes(model.key) && !failure.error.includes('private upstream detail'));
  let context;
  for (let index = 1; index <= 11; index++) {
    const question = `context-${index}`;
    const job = await send(eighth, question);
    await finished(eighth, job, 'COMPLETED');
    context = model.find(question).body;
  }
  assert.equal(context.model, 'test-text');
  assert.equal(context.stream, true);
  const responses = model.mode === 'responses';
  if (responses) assert.equal(context.store, false);
  else assert.equal(context.messages[0].role, 'system');
  const instructions = responses ? context.instructions : context.messages[0].content;
  const turns = responses ? context.input : context.messages.slice(1);
  assert.match(instructions, /巴菲特/);
  assert.match(instructions, /护城河/);
  assert.match(instructions, /AI/);
  assert.equal(turns.length, 20);
  assert.equal(turns.at(-1).content, 'context-11');
  assert.ok(!turns.some((entry) => entry.content === 'context-1'));
  assert.equal((await history(eighth)).conversations[0].messages.length, 22);
  const usageBeforeContinuation = await usage(eighth);
  const continuation = await finished(eighth, await send(eighth, 'truncate-then-continue'), 'COMPLETED');
  assert.match(continuation.content, /这是被截断的前半段。/);
  assert.match(continuation.content, /这里是自动续写的后半段。/);
  assert.equal(model.calls.filter((call) => {
    const turns = model.mode === 'responses' ? call.body.input : call.body.messages;
    return call.question === 'truncate-then-continue' || turns?.some((turn) => turn.role === 'assistant' && turn.content.includes('这是被截断的前半段。'));
  }).length, 2);
  assert.equal(await usage(eighth), usageBeforeContinuation + 1);
  console.log('PASS interrupted upstream stream continues transparently with one quota charge');
  console.log('PASS quota at dispatch, selectable models, sanitized upstream errors, persisted history and 20-message context');

  const ninth = await register('quota-tester@qa.example');
  ninth.conversation = (await api('/api/conversations', { ...ninth, method: 'POST', body: { model: 'test-text' }, status: 201 })).data.conversation.id;
  await api('/api/admin/users', { ...first, status: 403 });
  const usersBefore = (await api('/api/admin/users', admin)).data;
  assert.equal(usersBefore.defaultDailyLimit, 20);
  assert.ok(usersBefore.users.some((user) => user.email === ninth.email && user.effectiveDailyLimit === 20));
  await api(`/api/admin/users/${ninth.id ?? usersBefore.users.find((user) => user.email === ninth.email).id}`, { ...admin, method: 'PATCH', body: { dailyMessageLimit: 1 } });
  assert.equal((await usageInfo(ninth)).limit, 1);
  await finished(ninth, await send(ninth, 'quota-one'), 'COMPLETED');
  await finished(ninth, await send(ninth, 'quota-two'), 'QUOTA_EXCEEDED');
  assert.equal(await usage(ninth), 1);
  const userRecord = (await api('/api/admin/users', admin)).data.users.find((user) => user.email === ninth.email);
  assert.equal(userRecord.dailyMessageLimit, 1);
  assert.equal(userRecord.used, 1);
  const reset = await api(`/api/admin/users/${userRecord.id}/reset-password`, { ...admin, method: 'POST' });
  assert.ok(reset.data.temporaryPassword.length >= 10);
  await api('/api/conversations', { ...ninth, status: 401 });
  const relogin = await api('/api/auth/login', { method: 'POST', body: { email: ninth.email, password: reset.data.temporaryPassword }, status: 200 });
  ninth.cookie = relogin.cookie;
  await api('/api/conversations', ninth);
  await api(`/api/admin/users/${userRecord.id}`, { ...admin, method: 'PATCH', body: { dailyMessageLimit: null } });
  assert.equal((await usageInfo(ninth)).limit, 20);
  console.log('PASS admin user list, per-user quota enforcement, password reset and session revocation');

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${baseUrl}/register`, { waitUntil: 'domcontentloaded' });
    await page.getByLabel('邮箱地址').fill('browser@qa.example');
    await page.getByLabel('密码', { exact: true }).fill(pass);
    await page.getByRole('button', { name: '创建账号', exact: true }).click();
    await page.waitForURL('**/chat');
    await page.getByLabel('聊天模型').selectOption('test-text');
    await page.getByRole('textbox', { name: '消息', exact: true }).fill('hold-browser');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect(page.getByText('模拟回复（hold-browser）', { exact: true })).toBeVisible({ timeout: 20_000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: '停止生成', exact: true })).toBeVisible();
    await expect(page.getByText('模拟回复（hold-browser）', { exact: true })).toBeVisible();
    model.release('hold-browser');
    await expect(page.getByText('模拟回复（hold-browser），已完成。', { exact: true })).toBeVisible({ timeout: 15_000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByText('模拟回复（hold-browser），已完成。', { exact: true })).toBeVisible();
    if (responses) {
      await page.getByRole('textbox', { name: '消息', exact: true }).fill('browser-follow-up');
      await page.getByRole('button', { name: '发送消息', exact: true }).click();
      await expect(page.getByText('模拟回复（browser-follow-up），已完成。', { exact: true })).toBeVisible();
      assert.deepEqual(model.find('browser-follow-up').body.input, [
        { role: 'user', content: 'hold-browser' },
        { role: 'assistant', content: '模拟回复（hold-browser），已完成。' },
        { role: 'user', content: 'browser-follow-up' },
      ]);
    }
    assert.deepEqual(errors, []);
    assert.equal(model.find('hold-browser').body.model, 'test-text');
    console.log('PASS Playwright registration, model selection, streaming reply, resume after reload and persisted response');

    const adminPage = await browser.newPage();
    await adminPage.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
    await adminPage.getByLabel('邮箱地址').fill(adminEmail);
    await adminPage.getByLabel('密码', { exact: true }).fill(pass);
    await adminPage.getByRole('button', { name: '登录', exact: true }).click();
    await adminPage.waitForURL('**/chat');
    await adminPage.getByRole('button', { name: '管理后台' }).click();
    await expect(adminPage.getByText('已注册用户', { exact: true })).toBeVisible();
    await expect(adminPage.getByText(ninth.email, { exact: false })).toBeVisible();
    await adminPage.getByLabel('搜索已注册用户').fill(ninth.email);
    await expect(adminPage.getByText(ninth.email, { exact: false })).toBeVisible();
    const ninthRow = adminPage.locator('.admin-user-row').filter({ hasText: ninth.email });
    await ninthRow.getByLabel(`${ninth.email} 每日额度`).fill('5');
    await ninthRow.getByRole('button', { name: '保存额度' }).click();
    await expect(adminPage.getByText(`已更新 ${ninth.email} 的每日额度。`)).toBeVisible();
    assert.equal((await api('/api/admin/users', admin)).data.users.find((user) => user.email === ninth.email).dailyMessageLimit, 5);
    adminPage.once('dialog', (dialog) => void dialog.accept());
    await ninthRow.getByRole('button', { name: '重置密码' }).click();
    await expect(adminPage.getByLabel('临时密码')).toBeVisible();
    assert.match(await adminPage.getByLabel('临时密码').inputValue(), /^Lv-/);
    await adminPage.getByRole('button', { name: '关闭管理后台' }).click();
    console.log('PASS Playwright admin user directory and search');
  } finally { await browser.close(); }

  const beforeRecovery = await usage(sixth);
  const recoveryKey = randomUUID();
  let recovering;
  await site.whileRedisPaused(async () => {
    recovering = await send(sixth, 'recover-after-redis', { idempotencyKey: recoveryKey });
    await api('/api/health', { status: 503 });
    assert.equal((await state(sixth, recovering)).status, 'QUEUED');
    assert.equal(await usage(sixth), beforeRecovery);
    assert.equal(model.find('recover-after-redis'), undefined);
    assert.equal((await send(sixth, 'recover-after-redis', { idempotencyKey: recoveryKey, status: 200 })).generationId, recovering.generationId);
  });
  await finished(sixth, recovering, 'COMPLETED');
  assert.equal(model.calls.filter((call) => call.question === 'recover-after-redis').length, 1);
  assert.equal(await usage(sixth), beforeRecovery + 1);

  await site.stopWorkers();
  const timeoutJob = await send(sixth, 'hold-timeout');
  assert.equal((await state(sixth, timeoutJob)).status, 'QUEUED');
  assert.equal(await usage(sixth), beforeRecovery + 1);
  site.startWorkers(2);
  const timedOut = await finished(sixth, timeoutJob, 'FAILED');
  assert.match(timedOut.error, /超时/);
  assert.match(timedOut.content, /hold-timeout/);
  await until('provider timeout connection closed', () => model.find('hold-timeout')?.closed);
  assert.equal(model.calls.filter((call) => call.question === 'hold-timeout').length, 1);
  assert.equal(await usage(sixth), beforeRecovery + 2);
  await finished(sixth, await send(sixth, 'after-timeout'), 'COMPLETED');
  console.log('PASS Redis outage and worker restart preserve queued messages with one charge, model timeout saves partial text and releases slot');
  site.checkProcesses();
}

const provider = await createProvider(process.argv.includes('--responses') ? 'responses' : 'chat_completions');
try {
  const fixture = await createFixture(provider);
  try { await suite(fixture, provider); }
  finally { await fixture.close(); }
} finally { await provider.close(); }
