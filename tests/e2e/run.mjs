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
  const oversizedReportForm = new FormData();
  oversizedReportForm.append('stock', JSON.stringify({ market: 'A', code: '600519', name: '贵州茅台', tencentSymbol: 'sh600519' }));
  oversizedReportForm.append('model', 'test-text');
  oversizedReportForm.append('sectorType', 'general');
  oversizedReportForm.append('reports', JSON.stringify([{ year: 2024, title: '2024年年度报告', source: 'upload', uploadIndex: 0 }]));
  oversizedReportForm.append('files[]', new Blob([Buffer.alloc(20 * 1024 * 1024 + 1)], { type: 'application/pdf' }), 'oversized.pdf');
  const oversizedReportResponse = await fetch(`${baseUrl}/api/financial-reports/analyze`, {
    method: 'POST', headers: { cookie: admin.cookie }, body: oversizedReportForm, signal: AbortSignal.timeout(30_000),
  });
  assert.equal(oversizedReportResponse.status, 422);
  assert.match((await oversizedReportResponse.json()).error, /不超过 20 MB/);
  console.log('PASS server-side multipart request accepts and enforces the 20 MB PDF limit');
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

    // The historical valuation chart is fetched separately from LLM analysis and is
    // verified against a deterministic response, including error recovery and mobile width.
    const valuationPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const valuationErrors = [];
    valuationPage.on('pageerror', (error) => valuationErrors.push(error.message));
    let valuationRequests = 0;
    let analyzeRequests = 0;
    const valuationPoints = Array.from({ length: 36 }, (_, index) => {
      const time = new Date(Date.UTC(2024, index + 1, 0));
      const date = time.toISOString().slice(0, 10);
      const estimate = index % 3 === 0;
      return {
        date, close: 42,
        pe: 21, pb: 3,
        peReference: { mean: 40, lower1: 32, upper1: 48, lower2: 24, upper2: 56 },
        pbReference: { mean: 42, lower1: 30.8, upper1: 53.2, lower2: 19.6, upper2: 64.4 },
        peEstimated: estimate, pbEstimated: estimate,
      };
    }).filter((_, index) => index !== 13); // A missing month should split the strokes.
    const valuationCoverage = { start: valuationPoints[0].date, end: valuationPoints.at(-1).date, months: valuationPoints.length };
    const valuationSummary = (mean, standardDeviation, current, lower1, upper1, lower2, upper2) => ({
      mean, standardDeviation, lower1, upper1, lower2, upper2, current,
      currentDate: valuationPoints.at(-1).date, percentile: 68, count: 36,
      observedCount: 23, estimatedCount: 12, coverage: valuationCoverage,
    });
    const valuationFixture = {
      market: 'A', code: '000651', name: '格力电器', available: true, windowYears: 20,
      requestedCoverage: { start: '2006-12-08', end: '2026-12-08' }, asOf: '2026-12-08',
      priceCoverage: valuationCoverage, peCoverage: valuationCoverage, pbCoverage: valuationCoverage,
      points: valuationPoints,
      pe: valuationSummary(20, 4, 21, 16, 24, 12, 28),
      pb: valuationSummary(3, 1.1, 3, 1.9, 4.1, 0.8, 5.2),
      sources: ['E2E 模拟月线与历史财报'], warnings: [], caveat: '图表仅用于历史估值对照。',
    };
    await valuationPage.route('**/api/stocks/search**', (route) => route.fulfill({ json: { results: [{ market: 'A', code: '000651', name: '格力电器', exchange: '深交所', tencentSymbol: 'sz000651' }] } }));
    await valuationPage.route('**/api/stocks/quote**', (route) => route.fulfill({ json: { snapshot: {
      stock: { market: 'A', code: '000651', name: '格力电器', exchange: '深交所', tencentSymbol: 'sz000651' },
      quote: { market: 'A', code: '000651', name: '格力电器', currency: 'CNY', price: 42, changePercent: 0, marketCap: 0, marketCapUnit: '亿元', pe: 21, pb: 3, high52: 44, low52: 31, quoteTime: '20261208150000' },
      fundamentals: null, sources: ['模拟行情'],
    } } }));
    await valuationPage.route('**/api/stocks/valuation-history**', (route) => {
      valuationRequests += 1;
      if (valuationRequests === 1) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '模拟历史数据超时' }) });
      return route.fulfill({ json: valuationFixture });
    });
    await valuationPage.route('**/api/stocks/analyze', (route) => {
      analyzeRequests += 1;
      return route.fulfill({ status: 500, json: { error: '估值页面不应启动模型分析' } });
    });
    await valuationPage.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
    await valuationPage.getByLabel('邮箱地址').fill('browser@qa.example');
    await valuationPage.getByLabel('密码', { exact: true }).fill(pass);
    await valuationPage.getByRole('button', { name: '登录', exact: true }).click();
    await valuationPage.waitForURL('**/chat');
    const aShareAppReady = valuationPage.waitForResponse((response) => response.url().endsWith('/api/models'));
    await valuationPage.goto(`${baseUrl}/analysis`, { waitUntil: 'domcontentloaded' });
    await aShareAppReady;
    const aShareSearch = valuationPage.waitForResponse((response) => response.url().includes('/api/stocks/search?'));
    await valuationPage.getByLabel('股票名称或代码').fill('格力电器');
    await aShareSearch;
    const aShareOption = valuationPage.getByRole('listbox', { name: '股票搜索结果' }).getByRole('button', { name: /格力电器/ });
    await expect(aShareOption).toBeVisible();
    await aShareOption.click();
    await expect(valuationPage.getByText('模拟历史数据超时')).toBeVisible();
    await valuationPage.getByRole('button', { name: '重新加载' }).click();
    await expect(valuationPage.getByTestId('valuation-pe')).toBeVisible();
    await expect(valuationPage.getByTestId('valuation-pb')).toBeVisible();
    await expect(valuationPage.getByText('原始观测 23、财报重建 12 个样本。', { exact: false }).first()).toBeVisible();
    await expect(valuationPage.getByText('最新月份估值不可用')).toHaveCount(0);
    const pePlot = valuationPage.locator('[data-testid="valuation-pe"] [role="slider"]');
    await pePlot.focus();
    await pePlot.press('ArrowLeft');
    await expect(valuationPage.locator('[data-testid="valuation-pe"] .valuation-tooltip strong')).toContainText('2026-11');
    const closePath = await valuationPage.locator('[data-testid="valuation-pe"] [data-channel="close"]').getAttribute('d');
    assert.equal((closePath.match(/M/g) ?? []).length, 2, 'the close series should break at the missing month');
    const noHorizontalOverflow = await valuationPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    assert.equal(noHorizontalOverflow, true, 'valuation charts must fit a 390px viewport');
    assert.equal(valuationRequests, 2);
    assert.equal(analyzeRequests, 0, 'loading valuation history must not invoke the LLM analysis endpoint');
    assert.deepEqual(valuationErrors, []);
    console.log('PASS Playwright PE/PB charts, missing-month breaks, retry, keyboard interaction, 390px fit and no AI quota calls');

    const unavailablePage = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const unavailableErrors = [];
    unavailablePage.on('pageerror', (error) => unavailableErrors.push(error.message));
    await unavailablePage.route('**/api/stocks/search**', (route) => route.fulfill({ json: { results: [{ market: 'HK', code: '00700', name: '腾讯控股', exchange: '港交所', tencentSymbol: 'hk00700' }] } }));
    await unavailablePage.route('**/api/stocks/quote**', (route) => route.fulfill({ json: { snapshot: {
      stock: { market: 'HK', code: '00700', name: '腾讯控股', exchange: '港交所', tencentSymbol: 'hk00700' },
      quote: { market: 'HK', code: '00700', name: '腾讯控股', currency: 'HKD', price: 500, changePercent: 0, marketCap: 0, marketCapUnit: '亿港元', pe: 20, pb: 3, high52: 550, low52: 300, quoteTime: '20261208150000' },
      fundamentals: null, sources: ['模拟行情'],
    } } }));
    await unavailablePage.route('**/api/stocks/valuation-history**', (route) => route.fulfill({ json: {
      market: 'HK', code: '00700', name: '腾讯控股', available: false, windowYears: 20,
      requestedCoverage: { start: '2006-12-08', end: '2026-12-08' }, asOf: '2026-12-08',
      priceCoverage: null, peCoverage: null, pbCoverage: null, points: [], pe: null, pb: null,
      sources: [], warnings: ['该市场暂无此类历史财务数据源。'], caveat: '仅支持 A 股。',
    } }));
    await unavailablePage.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
    await unavailablePage.getByLabel('邮箱地址').fill('browser@qa.example');
    await unavailablePage.getByLabel('密码', { exact: true }).fill(pass);
    await unavailablePage.getByRole('button', { name: '登录', exact: true }).click();
    await unavailablePage.waitForURL('**/chat');
    const hkAppReady = unavailablePage.waitForResponse((response) => response.url().endsWith('/api/models'));
    await unavailablePage.goto(`${baseUrl}/analysis`, { waitUntil: 'domcontentloaded' });
    await hkAppReady;
    const hkSearch = unavailablePage.waitForResponse((response) => response.url().includes('/api/stocks/search?'));
    await unavailablePage.getByLabel('股票名称或代码').fill('腾讯控股');
    await hkSearch;
    const hkOption = unavailablePage.getByRole('listbox', { name: '股票搜索结果' }).getByRole('button', { name: /腾讯控股/ });
    await expect(hkOption).toBeVisible();
    await hkOption.click();
    const unavailableMessage = unavailablePage.getByText('该市场暂未接入历史估值通道');
    await expect(unavailableMessage).toBeVisible();
    await expect(unavailablePage.getByTestId('valuation-pe')).toHaveCount(0);
    assert.equal(await unavailablePage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.deepEqual(unavailableErrors, []);
    await unavailablePage.close();
    await valuationPage.close();

    const financialPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const financialErrors = [];
    financialPage.on('pageerror', (error) => financialErrors.push(error.message));
    let historyRequests = 0;
    let analysisRequests = 0;
    financialPage.route('**/api/stocks/search**', (route) => route.fulfill({ json: { results: [
      { market: 'A', code: '600519', name: '贵州茅台', exchange: '上交所', tencentSymbol: 'sh600519' },
    ] } }));
    financialPage.route('**/api/stocks/quote**', (route) => route.fulfill({ json: { snapshot: {
      stock: { market: 'A', code: '600519', name: '贵州茅台', exchange: '上交所', tencentSymbol: 'sh600519' },
      quote: { market: 'A', code: '600519', name: '贵州茅台', currency: 'CNY', price: 1500, changePercent: 0, marketCap: 100000, marketCapUnit: '亿元', pe: 25, pb: 8, high52: 1800, low52: 1300, quoteTime: '20261208150000' },
      fundamentals: null, sources: ['模拟行情'],
    } } }));
    financialPage.route('**/api/financial-reports/annual**', (route) => route.fulfill({ json: { reports: [
      { year: 2024, announcementId: '1222993920', announcementDate: '2025-04-03', title: '贵州茅台2024年年度报告', sourceUrl: 'https://static.cninfo.com.cn/finalpage/2025-04-03/1222993920.PDF', status: 'cached' },
      { year: 2023, announcementId: '1219506510', announcementDate: '2024-04-03', title: '贵州茅台2023年年度报告', sourceUrl: 'https://static.cninfo.com.cn/finalpage/2024-04-03/1219506510.PDF', status: 'available' },
      { year: 2022, announcementId: '1216281757', announcementDate: '2023-03-31', title: '贵州茅台2022年年度报告', sourceUrl: 'https://static.cninfo.com.cn/finalpage/2023-03-31/1216281757.PDF', status: 'available' },
    ] } }));
    financialPage.route('**/api/financial-reports/history', (route) => {
      historyRequests += 1;
      const conversations = historyRequests > 1 ? [{ id: 'financial-conversation', title: '财报排雷 · 贵州茅台（600519）', createdAt: '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T00:00:00.000Z' }] : [];
      return route.fulfill({ json: { conversations } });
    });
    financialPage.route('**/api/financial-reports/analyze', async (route) => {
      analysisRequests += 1;
      const body = route.request().postDataBuffer()?.toString('latin1') ?? '';
      assert.match(body, /sectorType/);
      assert.match(body, /600519/);
      assert.match(body, /2024/);
      return route.fulfill({ status: 202, json: { generationId: 'financial-generation', conversationId: 'financial-conversation', status: 'QUEUED', position: 1 } });
    });
    financialPage.route('**/api/generations/financial-generation/events', (route) => route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' },
      body: [
        { type: 'queued', generationId: 'financial-generation', position: 1 },
        { type: 'started', generationId: 'financial-generation' },
        { type: 'snapshot', generationId: 'financial-generation', content: '# 财报分析报告\n\n已引用年度和页码。' },
        { type: 'completed', generationId: 'financial-generation' },
      ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
    }));
    await financialPage.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
    await financialPage.getByLabel('邮箱地址').fill('browser@qa.example');
    await financialPage.getByLabel('密码', { exact: true }).fill(pass);
    await financialPage.getByRole('button', { name: '登录', exact: true }).click();
    await financialPage.waitForURL('**/chat');
    await financialPage.goto(`${baseUrl}/financial-reports`, { waitUntil: 'domcontentloaded' });
    const financialSearch = financialPage.waitForResponse((response) => response.url().includes('/api/stocks/search?'));
    await financialPage.getByLabel('A股公司名称或代码').fill('贵州茅台');
    await financialSearch;
    await financialPage.getByRole('listbox', { name: 'A股搜索结果' }).getByRole('button', { name: /贵州茅台/ }).click();
    await expect(financialPage.getByText('选择年报范围')).toBeVisible();
    await expect(financialPage.getByText('已缓存')).toBeVisible();
    await expect(financialPage.getByRole('combobox', { name: '企业行业口径' })).toHaveValue('general');
    const oversized = await financialPage.locator('input[aria-label="上传 2024 年年报 PDF"]').elementHandle();
    await oversized.setInputFiles({ name: 'wrong-large.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(20 * 1024 * 1024 + 1) });
    await expect(financialPage.getByText(/wrong-large\.pdf 超过单份 20 MB 限制/).first()).toBeVisible();
    const replacement = await financialPage.locator('input[aria-label="上传 2024 年年报 PDF"]').elementHandle();
    await replacement.setInputFiles({ name: '600519-2024.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 mock') });
    await financialPage.getByRole('button', { name: '开始财报排雷' }).click();
    await expect(financialPage.getByText('已完成', { exact: true })).toBeVisible();
    await expect(financialPage.getByRole('heading', { name: '财报分析报告' })).toBeVisible();
    await expect(financialPage.getByText(/打开分析记录/)).toBeVisible();
    assert.equal(analysisRequests, 1);
    assert.equal(await financialPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.deepEqual(financialErrors, []);
    console.log('PASS Playwright financial report selection, sector, upload size validation, queued report, history and mobile layout');
    await financialPage.close();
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
