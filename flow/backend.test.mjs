import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createAppServer } from '../server.mjs';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}
async function startFlowApp(t, env) {
  const server = createAppServer({ env });
  const port = await listen(server);
  t.after(async () => {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
  });
  return `http://127.0.0.1:${port}`;
}
async function postJson(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
}

test('flow API: providers, live generation, case sync and memory closeout', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-backend-test-'));
  t.after(() => { try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {} });
  const env = {
    FLOW_DATA_DIR: dataDir,
    FLOW_AUTH_DISABLED: '1',
    FLOW_LOCAL_AUTH: '0',
    FLOW_CLI_DETECT: '0',
    PATH: '/nonexistent',
    OPENCODE_GO_API_KEY: 'test-key',
    OPENCODE_GO_BASE_URL: 'http://mock.local/v1',
    TINKER_API_KEY: 'test-tinker-key',
    TINKER_BASE_URL: 'http://mock-tm.local/v1',
    FLOW_TINKER_ENV: '0',
    FLOW_TIMEOUT_MS: '5000'
  };
  const baseUrl = await startFlowApp(t, env);

  const nativeFetch = globalThis.fetch;
  let mockCalls = 0;
  let mockTmFailFree = false;
  let mockTmFailPaid = false;
  const mockPrompts = [];
  const mockTmBodies = [];
  const mockChatModels = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith('http://mock.local/v1/chat/completions') || url.startsWith('http://mock-tm.local/v1/chat/completions')) {
      mockCalls += 1;
      let sent = null;
      try {
        sent = JSON.parse(init.body);
        mockPrompts.push(sent.messages.map(m => m.content).join('\n'));
        if (url.startsWith('http://mock-tm.local/v1')) mockTmBodies.push(sent);
      } catch {}
      if (url.startsWith('http://mock-tm.local/v1') && mockTmFailFree && sent && sent.model === 'thinkingmachines/Inkling-2-Mini:peft:65536:free') {
        return new Response(JSON.stringify({ error: { message: 'maximum context length exceeded for free Mini' } }), {
          status: 400, headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.startsWith('http://mock-tm.local/v1') && mockTmFailPaid && sent && sent.model === 'thinkingmachines/Inkling-2-Mini') {
        return new Response(JSON.stringify({ error: { message: 'paid fallback unavailable super-secret-upstream' } }), {
          status: 503, headers: { 'Content-Type': 'application/json' }
        });
      }
      if ((url.startsWith('http://mock.local/v1') || url.startsWith('http://mock-tm.local/v1')) && sent && Array.isArray(sent.messages) && String(sent.messages[1] && sent.messages[1].content || '').includes('CONVERSATION SO FAR')) {
        mockChatModels.push(sent.model);
        return new Response(JSON.stringify({
          model: sent.model,
          choices: [{ message: { role: 'assistant', content: 'Start with the emptiest hour: test a two-message standby list.' } }],
          usage: { prompt_tokens: 30, completion_tokens: 15 }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      const content = JSON.stringify({
        problems: [
          { title: 'Demo problem one', summary: 'One sentence.', why: 'Why.', principle: 'Principle.', evidence: 'Check.', badges: ['Hypothesis'], score: 80 },
          { title: 'Demo problem two', summary: 'One sentence.', why: 'Why.', principle: 'Principle.', evidence: 'Check.', badges: ['Hypothesis'], score: 71 },
          { title: 'Demo problem three', summary: 'One sentence.', why: 'Why.', principle: 'Principle.', evidence: 'Check.', badges: ['Hypothesis'], score: 66 }
        ]
      });
      return new Response(JSON.stringify({
        model: 'claude-haiku-5-5',
        choices: [{ message: { role: 'assistant', content } }],
        usage: { prompt_tokens: 10, completion_tokens: 20 }
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return nativeFetch(input, init);
  };
  t.after(() => { globalThis.fetch = nativeFetch; });

  const prov = await (await fetch(`${baseUrl}/api/flow/providers`)).json();
  assert.equal(prov.ok, true);
  assert.deepEqual(prov.providers.map(p => p.id), ['openai', 'anthropic', 'opencode-go', 'cursor', 'thinkingmachines']);
  const byId = Object.fromEntries(prov.providers.map(p => [p.id, p]));
  assert.equal(byId['opencode-go'].connected, true);
  assert.equal(byId['opencode-go'].source, 'env');
  assert.equal(byId.openai.connected, false);
  assert.equal(byId.thinkingmachines.connected, true);
  assert.equal(byId.thinkingmachines.source, 'env');
  assert.deepEqual(byId.thinkingmachines.models, ['Inkling 2 Mini (free)', 'Inkling 2 Mini', 'Inkling 2 Small']);
  assert.equal(JSON.stringify(prov).includes('test-key'), false);
  assert.equal(JSON.stringify(prov).includes('test-tinker-key'), false);

  const brief = { industry: 'Independent dental clinics', business: 'Front-desk tools', details: '$500 / 10 hrs' };
  const gen = await postJson(`${baseUrl}/api/flow/generate/problems`, {
    brief, council: { count: 3, mode: 'manual', models: { scout: 'opencode-go/claude-haiku-5-5' } }, caseId: 'case-test-1'
  });
  assert.equal(gen.status, 200);
  assert.equal(gen.data.ok, true);
  assert.equal(gen.data.problems.length, 3);
  assert.equal(gen.data.routing.model, 'claude-haiku-5-5');
  assert.equal(gen.data.routing.seat, 'scout');
  assert.equal(mockCalls, 1);

  const more = await postJson(`${baseUrl}/api/flow/generate/problems`, {
    brief,
    alreadyFound: ['Demo problem one', 'Demo problem two'],
    council: { count: 3, mode: 'manual', models: { scout: 'opencode-go/claude-haiku-5-5' } },
    caseId: 'case-test-more'
  });
  assert.equal(more.status, 200);
  assert.equal(more.data.ok, true);
  assert.match(mockPrompts[mockPrompts.length - 1], /Find 3 to 5 more real problems/);
  assert.match(mockPrompts[mockPrompts.length - 1], /Demo problem one/);
  assert.equal(mockCalls, 2);

  const genTm = await postJson(`${baseUrl}/api/flow/generate/problems`, {
    brief,
    council: { count: 1, mode: 'manual', models: { scout: 'thinkingmachines/Inkling 2 Mini (free)' } },
    caseId: 'case-test-tm'
  });
  assert.equal(genTm.status, 200);
  assert.equal(genTm.data.routing.provider, 'thinkingmachines');
  assert.equal(genTm.data.routing.model, 'Inkling 2 Mini (free)');
  assert.equal(mockCalls, 3);
  assert.equal(mockTmBodies.length, 1);
  assert.equal(mockTmBodies[0].model, 'thinkingmachines/Inkling-2-Mini:peft:65536:free');
  assert.equal(mockTmBodies[0].messages[0].role, 'system');
  assert.equal(mockTmBodies[0].reasoning_effort, 'medium');

  // Free Mini context/rate limit -> automatic paid Inkling 2 Mini retry.
  mockTmFailFree = true;
  const genTmFallback = await postJson(`${baseUrl}/api/flow/generate/problems`, {
    brief,
    council: { count: 1, mode: 'manual', models: { scout: 'thinkingmachines/Inkling 2 Mini (free)' } },
    caseId: 'case-test-tm-fallback'
  });
  mockTmFailFree = false;
  assert.equal(genTmFallback.status, 200);
  assert.equal(genTmFallback.data.routing.provider, 'thinkingmachines');
  assert.equal(genTmFallback.data.routing.model, 'Inkling 2 Mini');
  assert.equal(genTmFallback.data.routing.fallback, true);
  assert.equal(genTmFallback.data.routing.fallbackFrom, 'Inkling 2 Mini (free)');
  assert.match(genTmFallback.data.routing.reason, /auto fallback to paid Inkling 2 Mini/);
  assert.equal(mockTmBodies.length, 3);
  assert.equal(mockTmBodies[1].model, 'thinkingmachines/Inkling-2-Mini:peft:65536:free');
  assert.equal(mockTmBodies[2].model, 'thinkingmachines/Inkling-2-Mini');

  const state1 = {
    brief,
    nodes: [
      { id: 'root', type: 'root', title: 'Independent dental clinics' },
      { id: 'p1', type: 'problem', parentId: 'root', title: 'Empty chairs', summary: 'Late cancels' },
      { id: 's1', type: 'solution', parentId: 'p1', problemId: 'p1', title: 'SMS standby list', summary: 'Text waitlist' },
      { id: 'g1', type: 'goal', parentId: 's1', solutionId: 's1', title: '10 clinics', statement: 'MRR', metrics: [{ label: 'Outcome', value: '$1,990 MRR' }], baseConfidence: 22, scenarios: [{ key: 'likely', signals: ['replies'] }, { key: 'worst', must: ['no replies'] }] },
      { id: 'a1', type: 'action', parentId: 'g1', goalId: 'g1', step: 1, status: 'todo', weight: 10, title: 'Build list', summary: 'List', result: '' }
    ],
    focus: { problemId: 'p1', solutionId: 's1', goalId: 'g1' }
  };
  const sync1 = await postJson(`${baseUrl}/api/flow/cases/sync`, { caseId: 'case-test-1', state: state1 });
  assert.equal(sync1.status, 200);
  assert.equal(sync1.data.created, true);
  assert.equal(sync1.data.events, 1);

  const state2 = JSON.parse(JSON.stringify(state1));
  state2.nodes.find(n => n.id === 'a1').status = 'done';
  state2.nodes.find(n => n.id === 'a1').result = '18 replies from 60 emails';
  const sync2 = await postJson(`${baseUrl}/api/flow/cases/sync`, { caseId: 'case-test-1', state: state2 });
  assert.equal(sync2.data.events, 2);
  assert.equal(sync2.data.evidence, 1);

  const closeout = await postJson(`${baseUrl}/api/flow/cases/case-test-1/closeout`, {});
  assert.equal(closeout.status, 200);
  assert.equal(closeout.data.playbook.status, 'candidate');
  assert.equal(closeout.data.playbook.evidenceCount, 1);
  assert.match(closeout.data.playbook.title, /Independent dental clinics/);

  const genWithMemory = await postJson(`${baseUrl}/api/flow/generate/problems`, {
    brief, council: { count: 3, mode: 'manual', models: { scout: 'opencode-go/claude-haiku-5-5' } }, caseId: 'case-test-2'
  });
  assert.equal(genWithMemory.status, 200);
  assert.equal(genWithMemory.data.memoryUsed.playbooks.length, 1);
  assert.match(genWithMemory.data.memoryUsed.playbooks[0], /^pb-/);
  assert.match(mockPrompts[mockPrompts.length - 1], /SMS standby list|RELEVANT PLAYBOOKS/);
  assert.equal(mockCalls, 6);

  const memory = await (await fetch(`${baseUrl}/api/flow/memory`)).json();
  assert.equal(memory.ok, true);
  assert.equal(memory.counts.cases, 1);
  assert.equal(memory.counts.evidence, 1);
  assert.equal(memory.counts.playbooks, 1);
  assert.equal(memory.counts.modelRuns, 5);
  assert.equal(memory.modelStats[0].model, 'claude-haiku-5-5');

  const connect = await postJson(`${baseUrl}/api/flow/providers/openai/connect`, { apiKey: 'sk-test-secret' });
  assert.equal(connect.status, 200);
  assert.equal(connect.data.provider.connected, true);
  assert.equal(JSON.stringify(connect.data).includes('sk-test-secret'), false);
  const disconnect = await postJson(`${baseUrl}/api/flow/providers/openai/disconnect`, {});
  assert.equal(disconnect.data.provider.connected, false);

  // Live conversation uses OpenCode Go with default DeepSeek V4.1 Flash 1214.
  const chat = await postJson(`${baseUrl}/api/flow/chat`, {
    brief,
    messages: [{ role: 'user', content: 'What should I test first?' }],
    context: JSON.stringify({ selected: { title: 'Empty chairs' } }),
    caseId: 'case-test-chat'
  });
  assert.equal(chat.status, 200);
  assert.equal(chat.data.ok, true);
  assert.equal(chat.data.provider, 'opencode-go');
  assert.equal(chat.data.model, 'deepseek-v4.1-flash');
  assert.equal(chat.data.requestedModel, 'deepseek-v4.1-flash');
  assert.match(chat.data.routedVia, /OpenCode Go/);
  assert.match(chat.data.reply, /standby list/);
  assert.equal(mockChatModels[mockChatModels.length - 1], 'deepseek-v4.1-flash');
  assert.match(mockPrompts[mockPrompts.length - 1], /CONVERSATION SO FAR/);
  assert.match(mockPrompts[mockPrompts.length - 1], /What should I test first/);
  assert.match(mockPrompts[mockPrompts.length - 1], /Empty chairs/);

  const tmChat = await postJson(`${baseUrl}/api/flow/chat`, {
    brief,
    messages: [{ role: 'user', content: 'Review this flow.' }],
    model: 'thinkingmachines/Inkling 2 Mini (free)',
    caseId: 'case-test-chat-tm'
  });
  assert.equal(tmChat.status, 200);
  assert.equal(tmChat.data.provider, 'thinkingmachines');
  assert.equal(tmChat.data.model, 'Inkling 2 Mini (free)');
  assert.equal(tmChat.data.requestedModel, 'thinkingmachines/Inkling 2 Mini (free)');
  assert.equal(mockChatModels[mockChatModels.length - 1], 'thinkingmachines/Inkling-2-Mini:peft:65536:free');

  const badChat = await postJson(`${baseUrl}/api/flow/chat`, { brief, messages: [] });
  assert.equal(badChat.status, 400);

  // Free failure followed by paid fallback failure reports both attempts safely.
  mockTmFailFree = true;
  mockTmFailPaid = true;
  const fallbackFailed = await postJson(`${baseUrl}/api/flow/generate/problems`, {
    brief,
    council: { count: 1, mode: 'manual', models: { scout: 'thinkingmachines/Inkling 2 Mini (free)' } },
    caseId: 'case-test-fallback-failed'
  });
  mockTmFailFree = false;
  mockTmFailPaid = false;
  assert.equal(fallbackFailed.status, 502);
  assert.equal(fallbackFailed.data.ok, false);
  assert.equal(fallbackFailed.data.error.code, 'provider_fallback_failed');
  assert.equal(fallbackFailed.data.error.fallbackAttempted, true);
  assert.equal(fallbackFailed.data.error.initialStatus, 400);
  assert.equal(fallbackFailed.data.error.finalStatus, 503);
  assert.match(fallbackFailed.data.error.message, /Free Inkling 2 Mini failed \(HTTP 400\); paid Inkling 2 Mini fallback failed \(HTTP 503\)/);
  assert.doesNotMatch(JSON.stringify(fallbackFailed.data), /super-secret|maximum context/);
});
