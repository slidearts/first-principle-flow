import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createAppServer } from './server.mjs';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve(server.address().port);
    });
  });
}

async function stop(server) {
  await new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections?.();
  });
}

function completionChunk(content, finishReason = null, extra = {}) {
  return {
    id: 'chatcmpl-test',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: 'test-model',
    choices: [{ index: 0, delta: content === null ? {} : { role: 'assistant', content }, finish_reason: finishReason }],
    ...extra
  };
}

async function startMockProvider(t, handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try { body = JSON.parse(raw); } catch { /* Leave null for inspection. */ }
    const record = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      body,
      raw
    };
    requests.push(record);
    try {
      const result = await handler(record, requests.length);
      if (result && result.status) {
        res.writeHead(result.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result.body || { error: { message: 'mock error' } }));
        return;
      }
      const content = typeof result === 'string' ? result : result.content;
      const finishReason = result && result.finishReason ? result.finishReason : 'stop';
      if (body && body.stream) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive'
        });
        res.write(`data: ${JSON.stringify(completionChunk(content))}\n\n`);
        res.write(`data: ${JSON.stringify(completionChunk(null, finishReason, { usage: { prompt_tokens: 20, completion_tokens: 20, total_tokens: 40 } }))}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'mock expected streaming request' }));
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: String(error.message || error) } }));
    }
  });
  const port = await listen(server);
  t.after(() => stop(server));
  return { url: `http://127.0.0.1:${port}/v1`, requests, port };
}

async function startApp(t, env = {}) {
  const server = createAppServer({ env: Object.assign({ FLOW_AUTH_DISABLED: '1' }, env) });
  const port = await listen(server);
  t.after(() => stop(server));
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

function requestData(request, promptStart) {
  const message = request.body.messages.find(item => (
    item.role === 'user' && typeof item.content === 'string' && item.content.startsWith(promptStart)
  ));
  assert.ok(message, `missing prompt starting with: ${promptStart}`);
  const marker = 'DATA:\n';
  const start = message.content.indexOf(marker) + marker.length;
  let text = message.content.slice(start);
  const correction = '\n\nYour previous reply';
  if (text.includes(correction)) text = text.slice(0, text.indexOf(correction));
  return JSON.parse(text);
}

async function postJson(baseUrl, pathname, body) {
  return fetch(`${baseUrl}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

const FRAME = {
  statement: 'Test whether a weekly table brings regulars back.',
  goal: 'Find a small way to increase repeat visits.',
  success: 'Three of five invited people return within two weeks.',
  constraints: 'Two hours a week and a small budget.',
  falsifier: 'Nobody returns for a second visit.',
  criteria: ['Cheap to test', 'Fast signal', 'Fits routine', 'Easy to stop']
};

const FRAME_OUTPUT = {
  principles: {
    observed: 'The question asks about repeat visits but gives no baseline.',
    assumption: 'People do not return because there is no regular reason to come.',
    ground: 'Any test must fit the weekly routine and stay small.'
  },
  trail: {
    questionKeeper: 'What would make a regular visit worth repeating?',
    evidenceScout: 'No attendance baseline is given, so treat the cause as a guess.',
    patternFinder: 'Visits may cluster around a predictable weekly habit.',
    devilAdvocate: 'A weekly table may attract the same few people and add work.',
    decider: 'The frame makes a two-week return test possible.'
  },
  frame: { ...FRAME }
};

function solutionSet(titles = ['Regulars table', 'Buddy invite', 'One-question card']) {
  return {
    solutions: titles.map((title, index) => ({
      title,
      summary: `Try a small version of ${title.toLowerCase()} with a few people and watch what they do.`,
      effort: index === 1 ? 'Low' : 'Medium',
      confidence: index === 2 ? 'Low' : 'Medium',
      fits: ['strong', 'ok', 'strong', 'ok'],
      steps: ['Pick a small group.', 'Run the first test.', 'Compare the result with the signal.'],
      assimilation: {
        premise: 'A small first test can show whether people change their behavior.',
        trail: ['Run the first checkpoint.', 'Watch the response.', 'Compare it with the falsifier.'],
        best: 'People respond early and the response repeats.',
        likely: 'Some people respond and the result is uneven.',
        worst: 'Few people respond and the test cost feels wasted.',
        tail: 'An early success could invite more work than planned.',
        bottleneck: 'Finding time to follow through consistently.',
        helpers: 'A short list of people and one simple way to record results.',
        signal: 'Three of five people return within two weeks.',
        falsifier: 'Nobody returns for a second visit.',
        confidenceNote: 'Medium confidence: this is a reasoned scenario, not a prediction.'
      },
      journey: {
        horizon: 'Two weeks',
        stages: ['Set up', 'First test', 'Read the result'].map((when, stageIndex) => ({
          when: `${stageIndex + 1}`,
          title: `Stage ${when}`,
          problem: 'The first try has not happened yet.',
          move: 'Run one small action and watch the response.',
          watch: 'A response you can count.'
        }))
      }
    }))
  };
}

function solutionsRequest(overrides = {}) {
  return {
    question: 'How do we get regulars to come back?',
    context: 'A small neighborhood cafe has a quiet weekday evening.',
    frame: FRAME,
    existingTitles: ['Regulars table'],
    ...overrides
  };
}

test('offline status, static files, and security headers', async t => {
  const { baseUrl } = await startApp(t, {});

  const statusResponse = await fetch(`${baseUrl}/api/status`);
  assert.equal(statusResponse.status, 200);
  assert.equal(statusResponse.headers.get('cache-control'), 'no-store');
  assert.equal(statusResponse.headers.get('x-content-type-options'), 'nosniff');
  const status = await statusResponse.json();
  assert.deepEqual(status, {
    ok: true,
    live: false,
    harness: 'FX via libfx',
    provider: 'opencode-go',
    model: null,
    reason: 'Set OPENCODE_GO_API_KEY on the server and restart to enable FX live mode.'
  });

  const headStatus = await fetch(`${baseUrl}/api/status`, { method: 'HEAD' });
  assert.equal(headStatus.status, 200);
  assert.equal(await headStatus.text(), '');

  const indexResponse = await fetch(`${baseUrl}/`);
  assert.equal(indexResponse.status, 200);
  assert.match(indexResponse.headers.get('content-type'), /^text\/html/);
  assert.equal(indexResponse.headers.get('x-frame-options'), 'DENY');
  assert.equal(indexResponse.headers.get('referrer-policy'), 'no-referrer');
  assert.match(await indexResponse.text(), /<title>First Principle Flow — problem to result<\/title>/);

  const legacy = await fetch(`${baseUrl}/flow.html`, { redirect: 'manual' });
  assert.equal(legacy.status, 302);
  assert.equal(legacy.headers.get('location'), '/');

  const iconResponse = await fetch(`${baseUrl}/assets/icon.svg`);
  assert.equal(iconResponse.status, 200);
  assert.match(iconResponse.headers.get('content-type'), /^image\/svg\+xml/);

  for (const blocked of ['/package.json', '/server.mjs', '/assets/%2e%2e%2fpackage.json', '/assets/..%2fserver.mjs']) {
    const response = await fetch(`${baseUrl}${blocked}`);
    assert.equal(response.status, 404, blocked);
  }

  const methodResponse = await fetch(`${baseUrl}/api/status`, { method: 'POST' });
  assert.equal(methodResponse.status, 405);
  assert.equal(methodResponse.headers.get('allow'), 'GET, HEAD');
});

test('API input errors are safe and live mode is required before calling a provider', async t => {
  const { baseUrl } = await startApp(t, {});

  const wrongType = await fetch(`${baseUrl}/api/council/frame`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: '{}'
  });
  assert.equal(wrongType.status, 415);
  assert.equal((await wrongType.json()).error.code, 'unsupported_media_type');

  const malformed = await fetch(`${baseUrl}/api/council/frame`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"question":'
  });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error.code, 'invalid_input');

  const missing = await postJson(baseUrl, '/api/council/frame', { question: '   ' });
  assert.equal(missing.status, 400);
  const missingBody = await missing.json();
  assert.equal(missingBody.error.code, 'invalid_input');
  assert.match(missingBody.error.message, /question/);

  const tooLong = await postJson(baseUrl, '/api/council/frame', { question: 'x'.repeat(241) });
  assert.equal(tooLong.status, 400);
  assert.match((await tooLong.json()).error.message, /at most 240/);

  const offline = await postJson(baseUrl, '/api/council/frame', { question: 'A valid question?', context: '' });
  assert.equal(offline.status, 503);
  assert.equal((await offline.json()).error.code, 'live_unavailable');

  const unknown = await fetch(`${baseUrl}/api/council/nope`, { method: 'POST' });
  assert.equal(unknown.status, 404);
  assert.equal((await unknown.json()).error.code, 'not_found');

  const oversized = await fetch(`${baseUrl}/api/council/frame`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'x'.repeat(70 * 1024) })
  });
  assert.equal(oversized.status, 413);
  assert.equal((await oversized.json()).error.code, 'payload_too_large');
});

test('live frame call uses libfx, sends required session headers, and returns validated output', async t => {
  const provider = await startMockProvider(t, () => JSON.stringify(FRAME_OUTPUT));
  const { baseUrl } = await startApp(t, {
    OPENCODE_GO_API_KEY: 'test-secret',
    OPENCODE_GO_BASE_URL: provider.url,
    FX_MODEL: 'test-model'
  });

  const status = await (await fetch(`${baseUrl}/api/status`)).json();
  assert.equal(status.live, true);
  assert.equal(status.model, 'test-model');
  assert.equal(status.reason, 'FX live mode is ready.');

  const response = await postJson(baseUrl, '/api/council/frame', {
    question: 'How do we get regulars to come back?',
    context: 'A neighborhood cafe has a quiet Tuesday evening.'
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.frame, FRAME);
  assert.equal(body.principles.observed, FRAME_OUTPUT.principles.observed);
  assert.equal(body.trail.decider, FRAME_OUTPUT.trail.decider);

  assert.equal(provider.requests.length, 1);
  const request = provider.requests[0];
  assert.equal(request.method, 'POST');
  assert.match(request.url, /\/chat\/completions$/);
  assert.match(request.headers['x-opencode-session'], /^[0-9a-f-]{36}$/);
  assert.equal(request.headers['user-agent'], 'first-principle-flow/1.0');
  assert.equal(request.headers.authorization, 'Bearer test-secret');
  assert.equal(request.body.model, 'test-model');
  assert.ok(Array.isArray(request.body.messages));
  assert.match(request.body.messages.map(message => JSON.stringify(message.content)).join('\n'), /How do we get regulars to come back\?/);
});

test('invalid model JSON is retried once with the same engine session, then rejected cleanly', async t => {
  let mode = 'retry';
  const provider = await startMockProvider(t, (_request, count) => {
    if (mode === 'always-invalid') return 'not json at all';
    if (count === 1) return '```json\n{"frame": {}}\n```';
    return JSON.stringify(FRAME_OUTPUT);
  });
  const { baseUrl } = await startApp(t, {
    OPENCODE_GO_API_KEY: 'test-secret',
    OPENCODE_GO_BASE_URL: provider.url,
    FX_MODEL: 'test-model'
  });

  const response = await postJson(baseUrl, '/api/council/frame', { question: 'Can a retry recover?', context: '' });
  assert.equal(response.status, 200);
  assert.equal(provider.requests.length, 2);
  assert.equal(
    provider.requests[0].headers['x-opencode-session'],
    provider.requests[1].headers['x-opencode-session']
  );
  const secondMessages = provider.requests[1].body.messages.map(message => JSON.stringify(message.content)).join('\n');
  assert.match(secondMessages, /previous reply could not be used/);
  assert.match(secondMessages, /principles must be an object/);

  mode = 'always-invalid';
  const before = provider.requests.length;
  const failed = await postJson(baseUrl, '/api/council/frame', { question: 'Can invalid output fail safely?', context: '' });
  assert.equal(failed.status, 422);
  const failedBody = await failed.json();
  assert.equal(failedBody.error.code, 'fx_invalid_output');
  assert.equal(provider.requests.length, before + 2);
});

test('solutions rejects duplicate titles, retries with the criteria count, and returns all fields', async t => {
  const provider = await startMockProvider(t, (request, count) => {
    if (count === 1) return JSON.stringify(solutionSet(['Regulars table', 'Buddy invite', 'One-question card']));
    const data = requestData(request, 'Generate three solution ideas');
    const fitCount = data.frame.criteria.length;
    const output = solutionSet(['Fresh table', 'Buddy invite', 'One-question card']);
    output.solutions.forEach(item => { item.fits = Array.from({ length: fitCount }, (_, index) => index === 0 ? 'strong' : 'ok'); });
    return JSON.stringify(output);
  });
  const { baseUrl } = await startApp(t, {
    OPENCODE_GO_API_KEY: 'test-secret',
    OPENCODE_GO_BASE_URL: provider.url,
    FX_MODEL: 'test-model'
  });

  const response = await postJson(baseUrl, '/api/council/solutions', solutionsRequest());
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.solutions.length, 3);
  assert.equal(body.solutions[0].title, 'Fresh table');
  assert.deepEqual(body.solutions[0].fits, ['strong', 'ok', 'ok', 'ok']);
  assert.equal(body.solutions[0].journey.stages.length, 3);
  assert.equal(body.solutions[0].assimilation.signal, 'Three of five people return within two weeks.');
  assert.equal(provider.requests.length, 2);
  const retryText = provider.requests[1].body.messages.map(message => JSON.stringify(message.content)).join('\n');
  assert.match(retryText, /must be new and distinct/);

  const badFits = await postJson(baseUrl, '/api/council/solutions', solutionsRequest({
    frame: { ...FRAME, criteria: ['Only one'] }
  }));
  assert.equal(badFits.status, 200);
  assert.equal(provider.requests.length, 3);
});

test('compare maps the numbered model choice to the option id', async t => {
  let choice = 2;
  const provider = await startMockProvider(t, () => JSON.stringify({
    choice,
    reason: 'Option 2 is cheaper to test and fits the weekly routine better.',
    nextTest: 'Invite five people and count who returns next week.'
  }));
  const { baseUrl } = await startApp(t, {
    OPENCODE_GO_API_KEY: 'test-secret',
    OPENCODE_GO_BASE_URL: provider.url,
    FX_MODEL: 'test-model'
  });

  const options = [
    { id: 'idea-a', title: 'Regulars table', summary: 'Host a weekly table.', effort: 'Medium', confidence: 'Medium', fits: ['ok', 'ok', 'ok', 'ok'] },
    { id: 'idea-b', title: 'Buddy invite', summary: 'Ask regulars to bring one person.', effort: 'Low', confidence: 'Medium', fits: ['strong', 'ok', 'strong', 'ok'] }
  ];
  const response = await postJson(baseUrl, '/api/council/compare', {
    question: 'How do we get regulars to come back?',
    context: 'Quiet Tuesday evening.',
    frame: FRAME,
    options
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body, {
    ok: true,
    recommendationId: 'idea-b',
    reason: 'Option 2 is cheaper to test and fits the weekly routine better.',
    nextTest: 'Invite five people and count who returns next week.'
  });
  const compareData = requestData(provider.requests[0], 'Compare these numbered');
  assert.deepEqual(compareData.options.map(option => option.number), [1, 2]);
  assert.deepEqual(compareData.options.map(option => option.id), ['idea-a', 'idea-b']);

  choice = 9;
  const before = provider.requests.length;
  const invalid = await postJson(baseUrl, '/api/council/compare', {
    question: 'How do we get regulars to come back?',
    frame: FRAME,
    options
  });
  assert.equal(invalid.status, 422);
  assert.equal((await invalid.json()).error.code, 'fx_invalid_output');
  assert.equal(provider.requests.length, before + 2);
});

test('review validates verdict details and normalizes stop responses', async t => {
  let output = {
    verdict: 'adjust',
    rationale: 'Three people came once, but only one returned, below the success measure.',
    nextMove: 'Move the table to Thursday and invite five new people.',
    nextReviewInDays: 10
  };
  const provider = await startMockProvider(t, () => JSON.stringify(output));
  const { baseUrl } = await startApp(t, {
    OPENCODE_GO_API_KEY: 'test-secret',
    OPENCODE_GO_BASE_URL: provider.url,
    FX_MODEL: 'test-model'
  });

  const request = {
    question: 'How do we get regulars to come back?',
    context: 'Quiet Tuesday evening.',
    frame: FRAME,
    chosenIdea: {
      title: 'Buddy invite',
      summary: 'Ask regulars to bring one person.',
      effort: 'Low',
      confidence: 'Medium',
      signal: 'Three of five invited people return within two weeks.',
      falsifier: 'Nobody returns for a second visit.',
      steps: ['Ask five regulars.', 'Track who returns.', 'Compare with the signal.']
    },
    decision: { reason: 'Cheapest test with a clear signal.', nextTest: 'Invite five people next week.' },
    recentReviews: [{ dueDate: '2026-12-18', happened: 'First test ran.', verdict: 'adjust', nextMove: 'Try again.', nextReviewDate: '2027-01-01' }],
    happened: 'Three people came once, but only one returned after two weeks.',
    today: '2026-12-18'
  };

  const response = await postJson(baseUrl, '/api/council/review', request);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    verdict: 'adjust',
    rationale: output.rationale,
    nextMove: output.nextMove,
    nextReviewInDays: 10
  });
  const prompt = provider.requests[0].body.messages.map(message => JSON.stringify(message.content)).join('\n');
  assert.match(prompt, /Three people came once, but only one returned/);
  assert.match(prompt, /2026-12-18/);
  assert.match(prompt, /success measure/i);
  assert.match(prompt, /Chosen idea|chosenIdea/i);

  output = {
    verdict: 'stop',
    rationale: 'The falsifier was met: nobody returned for a second visit.',
    nextMove: 'This field should be ignored.',
    nextReviewInDays: 30
  };
  const stopped = await postJson(baseUrl, '/api/council/review', request);
  assert.equal(stopped.status, 200);
  assert.deepEqual(await stopped.json(), {
    ok: true,
    verdict: 'stop',
    rationale: output.rationale,
    nextMove: '',
    nextReviewInDays: null
  });

  output = {
    verdict: 'keep',
    rationale: 'The signal was met.',
    nextMove: '',
    nextReviewInDays: 0
  };
  const invalid = await postJson(baseUrl, '/api/council/review', request);
  assert.equal(invalid.status, 422);
  assert.equal((await invalid.json()).error.code, 'fx_invalid_output');
});

test('provider failures map to safe errors without echoing credentials or upstream details', async t => {
  const provider = await startMockProvider(t, () => ({
    status: 401,
    body: { error: { message: 'Invalid API key: super-secret-upstream-detail' } }
  }));
  const { baseUrl } = await startApp(t, {
    OPENCODE_GO_API_KEY: 'super-secret-test-key',
    OPENCODE_GO_BASE_URL: provider.url,
    FX_MODEL: 'test-model'
  });
  const response = await postJson(baseUrl, '/api/council/frame', { question: 'Will auth fail safely?', context: '' });
  assert.equal(response.status, 502);
  const body = await response.json();
  assert.equal(body.error.code, 'provider_auth');
  assert.equal(body.error.message, 'The live provider rejected the credential. Check OPENCODE_GO_API_KEY.');
  const serialized = JSON.stringify(body);
  assert.doesNotMatch(serialized, /super-secret/);
  assert.doesNotMatch(serialized, /upstream-detail/);
  assert.ok(provider.requests.length >= 1);
});
