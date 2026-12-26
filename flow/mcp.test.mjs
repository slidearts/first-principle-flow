import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createAppServer } from '../server.mjs';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

test('MCP endpoint exposes flow control from brief through goal, solutions and plan', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-mcp-test-'));
  t.after(() => { try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {} });
  const env = {
    FLOW_DATA_DIR: dataDir,
    FLOW_AUTH_DISABLED: '1',
    FLOW_LOCAL_AUTH: '0',
    FLOW_CLI_DETECT: '0',
    PATH: '/nonexistent',
    OPENCODE_GO_API_KEY: 'test-key',
    OPENCODE_GO_BASE_URL: 'http://mock.local/v1',
    FLOW_TIMEOUT_MS: '5000'
  };
  const server = createAppServer({ env });
  const port = await listen(server);
  t.after(async () => { await new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); }); });
  const baseUrl = `http://127.0.0.1:${port}`;

  const nativeFetch = globalThis.fetch;
  const prompts = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith('http://mock.local/v1/chat/completions')) {
      const sent = JSON.parse(init.body);
      const prompt = sent.messages.map(m => m.content).join('\n');
      prompts.push(prompt);
      let content;
      if (prompt.includes('CONVERSATION SO FAR')) {
        content = 'Focus the problem, write the end goal yourself, then generate solutions.';
      } else if (prompt.includes('Propose solutions that take this problem to this goal.')) {
        content = JSON.stringify({ solutions: [
          { kind: 'manual', goalReach: 'Part', title: 'Manual standby desk', summary: 'Run a white-glove waitlist by hand for one clinic.', effort: 'Low', fit: 'Strong fit', score: 84, badges: ['Manual'], how: ['Collect cancellations', 'Text waitlist', 'Fill chair'], fitWhy: ['No build', 'Fast test'] },
          { kind: 'tool', goalReach: 'Most', assumption: 'Patients want short-notice slots.', title: 'SMS standby list', summary: 'A lightweight SMS list that fills cancellations.', effort: 'Medium', fit: 'Strong fit', score: 78, badges: ['Automated'], how: ['Add opt-in link', 'Blast on cancel', 'Confirm slot'], fitWhy: ['Low cost', 'Reuses front desk'] },
          { kind: 'buy', goalReach: 'Full', title: 'Full front-desk suite', summary: 'Replace scheduling and waitlist in one suite.', effort: 'High', fit: 'Weak fit', score: 45, badges: ['Suite'], how: ['Integrate calendar', 'Build app', 'Migrate staff'], fitWhy: ['Too slow for budget'] }
        ] });
      } else if (prompt.includes('Give different plans for this solution and goal.')) {
        content = JSON.stringify({ plans: [
          { style: 'cheapest', title: 'Text by hand', summary: 'Run the list from one phone.', cost: '$20', duration: '6 weeks', risk: 'You become the bottleneck.' },
          { style: 'fastest', title: 'Use a ready tool', summary: 'Start with an SMS tool this week.', cost: '$80 a month', duration: '3 weeks', risk: 'The tool may not fit.' }
        ] });
      } else if (prompt.includes('Break this plan into ordered steps.')) {
        content = JSON.stringify({ actions: [
          { title: 'Recruit 5 pilot clinics', summary: 'Call clinics with frequent cancellations.', owner: 'You', tool: 'Phone', weight: 12, status: 'todo', result: '' },
          { title: 'Collect cancellation timestamps', summary: 'Log a week of cancelled slots.', owner: 'Agent + You', tool: 'Sheet', weight: 12, status: 'todo', result: '' },
          { title: 'Send standby SMS', summary: 'Text opted-in patients when a slot frees.', owner: 'Agent', tool: 'SMS', weight: 18, status: 'todo', result: '' },
          { title: 'Record filled chairs', summary: 'Log which texts filled a chair.', owner: 'You', tool: 'Sheet', weight: 16, status: 'todo', result: '' },
          { title: 'Ask for paid renewal', summary: 'Send the pilot summary and invoice.', owner: 'You', tool: 'Stripe', weight: 14, status: 'todo', result: '' }
        ] });
      } else {
        content = JSON.stringify({ problems: [
          { title: 'Empty chairs from late cancels', summary: 'Last-minute cancellations leave gaps.', why: 'Chair time leaks.', principle: 'Trigger recovery when slot frees.', evidence: 'Count cancels this week.', badges: ['Frequent'], score: 86 },
          { title: 'Front desk cannot call everyone', summary: 'Manual callbacks take hours.', why: 'Staff time is limited.', principle: 'Reach patients where they reply.', evidence: 'Time callback attempts.', badges: ['Pain'], score: 74 },
          { title: 'No-shows', summary: 'Some patients forget visits.', why: 'Slots go unused.', principle: 'Reminder must ask for confirmation.', evidence: 'Check no-show rate.', badges: ['Hypothesis'], score: 62 }
        ] });
      }
      return new Response(JSON.stringify({
        model: sent.model,
        choices: [{ message: { role: 'assistant', content } }],
        usage: { prompt_tokens: 20, completion_tokens: 30 }
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return nativeFetch(input, init);
  };
  t.after(() => { globalThis.fetch = nativeFetch; });

  let idSeq = 0;
  async function rpc(method, params, notification = false) {
    const payload = { jsonrpc: '2.0', method, params };
    if (!notification) payload.id = ++idSeq;
    const res = await fetch(baseUrl + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' }, body: JSON.stringify(payload) });
    if (notification) { assert.ok(res.status === 202 || res.status === 200); return null; }
    const body = await res.json();
    assert.equal(res.status, 200);
    return body;
  }
  async function tool(name, args) {
    const reply = await rpc('tools/call', { name, arguments: args });
    assert.ok(reply.result, 'missing MCP tool result: ' + JSON.stringify(reply));
    return { result: reply.result, data: reply.result.structuredContent };
  }

  const init = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'mcp-test', version: '1' } });
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(init.result.capabilities.tools.listChanged, false);
  assert.match(init.result.instructions, /flow_create_brief/);
  assert.match(init.result.instructions, /end goal/i);
  await rpc('notifications/initialized', {}, true);
  const list = await rpc('tools/list', {});
  const names = list.result.tools.map(x => x.name);
  for (const required of ['flow_create_brief', 'flow_focus_problem', 'flow_set_goal', 'flow_generate_solutions', 'flow_choose_solution', 'flow_generate_plans', 'flow_choose_plan', 'flow_generate_plan', 'flow_measure_goal', 'flow_drop_path', 'flow_keep_card', 'flow_update_node', 'flow_update_action', 'flow_chat']) {
    assert.ok(names.includes(required), 'missing tool ' + required);
  }

  const created = await tool('flow_create_brief', { industry: 'Dental clinics', business: 'Standby list SMS', details: '$500 and 10 hrs/week' });
  assert.equal(created.result.isError, undefined);
  assert.equal(created.data.ok, true);
  assert.equal(created.data.created, true);
  assert.equal(created.data.scanned, true);
  const caseId = created.data.caseId;
  assert.equal(created.data.problems.length, 3);
  assert.match(created.data.routing.model, /claude-haiku/);

  const focused = await tool('flow_focus_problem', { caseId, problemIndex: 1 });
  assert.equal(focused.data.focusedProblem.title, 'Empty chairs from late cancels');
  assert.equal(focused.data.endGoal, null);

  const blocked = await tool('flow_generate_solutions', { caseId });
  assert.equal(blocked.result.isError, true);
  assert.equal(blocked.data.error.code, 'goal_required');

  const goal = await tool('flow_set_goal', {
    caseId, title: 'Test end goal', statement: 'Fill 20 extra chair-hours per month with a standby list.',
    measure: 'Filled chair-hours', baseline: 2, target: 20, unit: 'hours', deadline: '2020-01-31', closesProblem: 'yes'
  });
  assert.equal(goal.result.isError, undefined);
  assert.equal(goal.data.goal.manual, true);
  assert.equal(goal.data.goal.source, 'user');
  assert.equal(goal.data.goal.title, 'Test end goal');
  assert.equal(goal.data.created, true);

  const sols = await tool('flow_generate_solutions', { caseId });
  assert.equal(sols.data.solutions.length, 3);
  assert.match(prompts[prompts.length - 1], /Test end goal/);
  assert.match(prompts[prompts.length - 1], /Fill 20 extra chair-hours/);

  const chosen = await tool('flow_choose_solution', { caseId, index: 2 });
  assert.equal(chosen.data.chosen.title, 'SMS standby list');

  // Plans are compared first; steps are only made for the one that is chosen.
  const options = await tool('flow_generate_plans', { caseId });
  assert.deepEqual(options.data.plans.map(p => p.style), ['cheapest', 'fastest']);
  assert.match(prompts[prompts.length - 1], /Empty chairs from late cancels/);
  const unpicked = await tool('flow_generate_plan', { caseId });
  assert.equal(unpicked.data.error.code, 'plan_required');
  const plan = await tool('flow_choose_plan', { caseId, style: 'cheapest' });
  assert.equal(plan.data.actions.length, 5);
  assert.match(prompts[prompts.length - 1], /Test end goal/);
  assert.match(prompts[prompts.length - 1], /SMS standby list/);
  assert.match(prompts[prompts.length - 1], /Text by hand/);
  assert.match(prompts[prompts.length - 1], /Empty chairs from late cancels/);
  assert.equal(plan.data.summary.plan[0].status, 'todo');

  const review = await tool('flow_update_action', { caseId, step: 1, status: 'review', result: '2 clinics agreed to pilot' });
  assert.equal(review.data.action.status, 'review');
  assert.equal(review.data.action.result, '2 clinics agreed to pilot');
  const done = await tool('flow_update_action', { caseId, actionId: review.data.action.id, status: 'done' });
  assert.equal(done.data.action.status, 'done');
  assert.equal(done.data.summary.planEvidence.proven, 0);
  const judged = await tool('flow_update_action', { caseId, step: 1, outcome: 'met' });
  assert.equal(judged.data.summary.planEvidence.proven, 1);

  const edited = await tool('flow_update_node', { caseId, nodeId: done.data.action.id, fields: { title: 'Recruit 5 pilot clinics now', weight: 15 } });
  assert.equal(edited.data.node.title, 'Recruit 5 pilot clinics now');
  const goalEdited = await tool('flow_update_node', { caseId, nodeId: goal.data.goal.id, fields: { statement: 'Updated: fill 25 extra chair-hours per month.' } });
  assert.equal(goalEdited.data.node.statement, 'Updated: fill 25 extra chair-hours per month.');
  assert.equal(goalEdited.data.planNeedsRebuild, true);
  const flagged = goalEdited.data.summary.needsRecheck;
  assert.deepEqual([...new Set(flagged.map(x => x.type))].sort(), ['plan', 'solution']);
  const kept = await tool('flow_keep_card', { caseId, nodeId: flagged[0].id });
  assert.equal(kept.data.summary.needsRecheck.length, flagged.length - 1);

  const state = await tool('flow_get_state', { caseId });
  assert.equal(state.data.state.nodes.find(n => n.id === goal.data.goal.id).manual, true);
  assert.equal(state.data.summary.solutionPaths.length, 3);
  assert.equal(state.data.summary.plan.length, 5);
  assert.equal(state.data.summary.plan.find(a => a.step === 1).status, 'done');

  // Missed after the date: go back one level, and remember why.
  const measured = await tool('flow_measure_goal', { caseId, value: 11, date: '2020-02-02' });
  assert.equal(measured.data.progress.status, 'short');
  assert.equal(measured.data.progress.pct, 50);
  assert.equal(measured.data.goBackTo, 'plan');
  const older = await tool('flow_measure_goal', { caseId, value: 5, date: '2020-01-05' });
  assert.equal(older.data.progress.latest, 11);
  const dropped = await tool('flow_drop_path', { caseId, nodeId: plan.data.chosen.id, reason: 'Texting by hand was too slow' });
  assert.equal(dropped.data.summary.focus.planId, null);
  await tool('flow_generate_plans', { caseId, regenerate: true });
  assert.match(prompts[prompts.length - 1], /Texting by hand was too slow/);
  const after = await tool('flow_get_state', { caseId });
  assert.equal(after.data.state.nodes.filter(n => n.type === 'action').length, 5);

  const chat = await tool('flow_chat', { caseId, message: 'What should happen next?' });
  assert.match(chat.data.reply, /write the end goal yourself/i);

  const briefs = await tool('flow_list_briefs', {});
  assert.ok(briefs.data.briefs.some(b => b.id === caseId));
  const memory = await tool('flow_memory_summary', {});
  assert.ok(memory.data.memory.counts.cases >= 1);
  const closed = await tool('flow_closeout_case', { caseId });
  assert.equal(closed.result.isError, undefined);
  assert.ok(closed.data.playbook);

  // stdio wrapper forwards JSON-RPC lines to the same HTTP MCP endpoint.
  const child = spawn(process.execPath, ['flow/mcp-stdio.mjs', '--url', baseUrl + '/mcp'], { cwd: path.join(import.meta.dirname, '..'), stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => { try { child.kill(); } catch {} });
  const lines = [];
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => { lines.push(...chunk.split('\n').filter(Boolean)); });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'stdio-test', version: '1' } } }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
  const started = Date.now();
  while (lines.length < 2 && Date.now() - started < 5000) await new Promise(r => setTimeout(r, 30));
  assert.ok(lines.length >= 2, 'stdio wrapper returned no responses');
  const initLine = JSON.parse(lines.find(line => JSON.parse(line).id === 1));
  assert.equal(initLine.result.serverInfo.name, 'first-principles-flow');
  const toolsLine = JSON.parse(lines.find(line => JSON.parse(line).id === 2));
  assert.ok(toolsLine.result.tools.some(x => x.name === 'flow_set_goal'));
});
