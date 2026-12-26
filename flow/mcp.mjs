import { FlowControlError } from './control.mjs';

const SERVER_INFO = { name: 'first-principles-flow', title: 'First Principle Flow', version: '2.0.0' };
const SUPPORTED_PROTOCOLS = ['2024-11-05', '2025-03-26', '2025-06-18'];

const COUNCIL_SCHEMA = {
  type: 'object',
  description: 'Optional council routing: {count:1-6, mode:"auto"|"manual", models:{scout:"provider/model",...}}.',
  additionalProperties: true
};
const caseIdProp = { type: 'string', description: 'Saved brief/case id returned by flow_create_brief or flow_list_briefs.' };

export const MCP_TOOL_DEFINITIONS = [
  {
    name: 'flow_list_briefs',
    description: 'List saved briefs/cases. Use a returned id as caseId for the flow tools.',
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 100 } }, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    handler: 'listBriefs'
  },
  {
    name: 'flow_get_state',
    description: 'Read one saved brief, its current focus, end goal, solution paths, plan steps and full node state.',
    inputSchema: { type: 'object', properties: { caseId: caseIdProp }, required: ['caseId'], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    handler: 'getState'
  },
  {
    name: 'flow_create_brief',
    description: 'Create a new brief/case with root brief node. By default it immediately scans problems with the configured model and returns them. Set scan:false to only create the brief. End goals are never auto-generated.',
    inputSchema: {
      type: 'object',
      properties: {
        industry: { type: 'string', description: 'Industry or niche.' },
        business: { type: 'string', description: 'Offer, business or what you can build.' },
        details: { type: 'string', description: 'Budget, time, constraints or known facts.' },
        overallGoal: { type: 'string', description: 'Optional larger goal that all sub-problem goals should serve.' },
        caseId: { type: 'string', description: 'Optional id (letters, digits, _, ., :, -).' },
        council: COUNCIL_SCHEMA,
        scan: { type: 'boolean', description: 'Default true: surface problems immediately.' }
      },
      required: ['industry', 'business'],
      additionalProperties: false
    },
    handler: 'createBrief'
  },
  {
    name: 'flow_scan_problems',
    description: 'Generate candidate problems for an existing brief. Existing problems are returned unless replace:true; replace sets the old problems and their work aside without deleting them.',
    inputSchema: {
      type: 'object',
      properties: { caseId: caseIdProp, replace: { type: 'boolean' }, council: COUNCIL_SCHEMA },
      required: ['caseId'], additionalProperties: false
    },
    handler: 'scanProblems'
  },
  {
    name: 'flow_focus_problem',
    description: 'Focus a problem by problemId, problemIndex, or the already focused problem. Prefer a root cause over a broad problem. Returns warnings (no proof, not a root cause); they never block. Set the goal next.',
    inputSchema: {
      type: 'object',
      properties: { caseId: caseIdProp, problemId: { type: 'string' }, problemIndex: { type: 'integer', minimum: 1 } },
      required: ['caseId'], additionalProperties: false
    },
    handler: 'focusProblem'
  },
  {
    name: 'flow_set_goal',
    description: 'Set or change the goal for the focused problem: the number today (baseline), the target, the date and how it is measured. The goal belongs to the user; never invent it. Changing it marks solutions and plans as needing a recheck; nothing is deleted.',
    inputSchema: {
      type: 'object',
      properties: {
        caseId: caseIdProp, problemId: { type: 'string' }, problemIndex: { type: 'integer', minimum: 1 },
        title: { type: 'string', description: 'What will be true when the problem is solved.' },
        statement: { type: 'string', description: 'Limits or details the goal must respect.' },
        measure: { type: 'string', description: 'What is counted, e.g. missed calls per week.' },
        baseline: { type: ['number', 'null'], description: 'The number today.' }, target: { type: ['number', 'null'], description: 'The number to reach.' },
        unit: { type: 'string' }, deadline: { type: 'string', description: 'YYYY-MM-DD' }, howMeasured: { type: 'string', description: 'Where the number comes from.' },
        closesProblem: { type: 'string', enum: ['yes', 'partly', 'unsure'], description: 'If the target is met, is the problem gone?' },
        outcome: { type: 'string' }, horizon: { type: 'string' }, proof: { type: 'string' },
        metrics: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, value: { type: 'string' } }, required: ['label', 'value'] } }
      },
      required: ['caseId', 'title'], additionalProperties: false
    },
    handler: 'setGoal'
  },
  {
    name: 'flow_generate_solutions',
    description: 'Propose 3-5 solutions of different kinds that take the focused problem to its goal. Needs a goal. Returns existing ones unless regenerate:true, which sets the old ones aside.',
    inputSchema: {
      type: 'object',
      properties: { caseId: caseIdProp, problemId: { type: 'string' }, problemIndex: { type: 'integer', minimum: 1 }, regenerate: { type: 'boolean' }, council: COUNCIL_SCHEMA },
      required: ['caseId'], additionalProperties: false
    },
    handler: 'generateSolutions'
  },
  {
    name: 'flow_choose_solution',
    description: 'Choose one solution (solutionId, 1-based index, or title). Other solutions keep their plans and results. generatePlan:true also makes one direct plan with steps.',
    inputSchema: {
      type: 'object',
      properties: {
        caseId: caseIdProp, solutionId: { type: 'string' }, index: { type: 'integer', minimum: 1 }, title: { type: 'string' },
        generatePlan: { type: 'boolean' }, council: COUNCIL_SCHEMA
      },
      required: ['caseId'], additionalProperties: false
    },
    handler: 'chooseSolution'
  },
  {
    name: 'flow_generate_plans',
    description: 'Give 2-3 plans to compare for the chosen solution (cheapest, fastest, safest). Outlines only; steps come from flow_choose_plan. regenerate:true sets the old plans aside.',
    inputSchema: {
      type: 'object',
      properties: { caseId: caseIdProp, solutionId: { type: 'string' }, regenerate: { type: 'boolean' }, council: COUNCIL_SCHEMA },
      required: ['caseId'], additionalProperties: false
    },
    handler: 'generatePlans'
  },
  {
    name: 'flow_choose_plan',
    description: 'Choose a plan by planId, style or 1-based index and break it into steps (generateSteps:false to skip). Other plans are kept.',
    inputSchema: {
      type: 'object',
      properties: { caseId: caseIdProp, planId: { type: 'string' }, style: { type: 'string', enum: ['cheapest', 'fastest', 'safest'] }, index: { type: 'integer', minimum: 1 }, generateSteps: { type: 'boolean' }, council: COUNCIL_SCHEMA },
      required: ['caseId'], additionalProperties: false
    },
    handler: 'choosePlan'
  },
  {
    name: 'flow_generate_plan',
    description: 'Break the chosen plan into ordered steps with an expected result and a stop condition. With no plans yet, makes one direct plan. regenerate:true makes a new copy and sets the old plan aside with its results.',
    inputSchema: {
      type: 'object',
      properties: { caseId: caseIdProp, solutionId: { type: 'string' }, regenerate: { type: 'boolean' }, council: COUNCIL_SCHEMA },
      required: ['caseId'], additionalProperties: false
    },
    handler: 'generatePlan'
  },
  {
    name: 'flow_measure_goal',
    description: 'Record the goal number as measured now. Returns progress and, when the date has passed and the target is missed, which level to go back to (plan, solution, goal, problem). Only report numbers the user gave you.',
    inputSchema: {
      type: 'object',
      properties: { caseId: caseIdProp, value: { type: 'number' }, date: { type: 'string', description: 'YYYY-MM-DD, default today' }, note: { type: 'string' }, problemGone: { type: 'boolean', description: 'After the target is met: is the problem really gone?' } },
      required: ['caseId', 'value'], additionalProperties: false
    },
    handler: 'measureGoal'
  },
  {
    name: 'flow_drop_path',
    description: 'Drop a problem, solution or plan and record why. It stays on the map, and later suggestions avoid repeating it.',
    inputSchema: {
      type: 'object',
      properties: { caseId: caseIdProp, nodeId: { type: 'string' }, reason: { type: 'string' } },
      required: ['caseId', 'nodeId', 'reason'], additionalProperties: false
    },
    handler: 'dropPath'
  },
  {
    name: 'flow_keep_card',
    description: 'Mark a card listed in needsRecheck as still right after something above it changed.',
    inputSchema: { type: 'object', properties: { caseId: caseIdProp, nodeId: { type: 'string' } }, required: ['caseId', 'nodeId'], additionalProperties: false },
    handler: 'keepCard'
  },
  {
    name: 'flow_update_node',
    description: 'Edit any card. brief: {industry,business,details}; problem: {title,summary,why,principle,evidence,proof,rootCause,score}; goal: same fields as flow_set_goal; solution: {title,summary,kind,goalReach,cost,assumption,partsMode,picked,effort,fit,score,how,fitWhy,badges}; plan: {title,summary,cost,duration,risk}; step: {title,summary,expected,stopIf,owner,tool,weight,result}.',
    inputSchema: {
      type: 'object',
      properties: { caseId: caseIdProp, nodeId: { type: 'string' }, fields: { type: 'object' } },
      required: ['caseId', 'nodeId', 'fields'], additionalProperties: false
    },
    handler: 'updateNode'
  },
  {
    name: 'flow_update_action',
    description: 'Update a step: status, what happened (result) and how it compares with the expected result (outcome). Only a recorded result counts as evidence. Use actionId or step (of the chosen plan).',
    inputSchema: {
      type: 'object',
      properties: {
        caseId: caseIdProp, actionId: { type: 'string' }, step: { type: 'integer', minimum: 1 },
        status: { type: 'string', enum: ['todo', 'doing', 'review', 'done', 'blocked'] }, result: { type: 'string' },
        outcome: { type: 'string', enum: ['met', 'partly', 'missed', 'stop'] }
      },
      required: ['caseId'], additionalProperties: false
    },
    handler: 'updateAction'
  },
  {
    name: 'flow_chat',
    description: 'Ask the flow conversation assistant about this brief/map. The user message and reply are appended to the saved chat.',
    inputSchema: {
      type: 'object',
      properties: { caseId: caseIdProp, message: { type: 'string' }, model: { type: 'string', description: 'Optional provider/model override, e.g. thinkingmachines/Inkling 2 Mini (free).' } },
      required: ['caseId', 'message'], additionalProperties: false
    },
    handler: 'chat'
  },
  {
    name: 'flow_memory_summary',
    description: 'Read the local memory counts, recent cases/evidence and playbooks.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    handler: 'memorySummary'
  },
  {
    name: 'flow_closeout_case',
    description: 'Close out a case into a playbook candidate in local memory.',
    inputSchema: { type: 'object', properties: { caseId: caseIdProp }, required: ['caseId'], additionalProperties: false },
    handler: 'closeoutCase'
  }
];

const INSTRUCTIONS = [
  'First Principle Flow is a map: brief → problems → sub-problem → end goal → solutions → plans → steps → measured result.',
  'Loop: flow_create_brief → flow_focus_problem (a root cause if possible) → flow_set_goal (the user decides it) → flow_generate_solutions → flow_choose_solution → flow_generate_plans → flow_choose_plan → flow_update_action with results → flow_measure_goal.',
  'The problem and the goal together decide the solutions. When either changes, check needsRecheck in the summary and use flow_keep_card, flow_update_node or regenerate:true. If the goal is missed, go back one level with flow_drop_path and a reason.',
  'The app opens blank for humans; no demo data is needed for MCP control. All tool results are JSON; ids are stable within the saved case in .flow-data.'
].join(' ');

function jsonText(value) { return JSON.stringify(value, null, 2); }
function rpcError(id, code, message, data) {
  const error = { code, message: String(message || 'Error') };
  if (data !== undefined) error.data = data;
  return { jsonrpc: '2.0', id: id === undefined ? null : id, error };
}
function rpcResult(id, result) { return { jsonrpc: '2.0', id, result }; }

export function createMcpController(control) {
  const byName = new Map(MCP_TOOL_DEFINITIONS.map(t => [t.name, t]));

  async function callTool(name, args) {
    const tool = byName.get(name);
    if (!tool) throw Object.assign(new Error('Unknown tool: ' + name), { rpcCode: -32602 });
    const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
    try {
      const fn = control[tool.handler];
      if (typeof fn !== 'function') throw new Error('Tool handler is not implemented: ' + tool.handler);
      const result = await fn.call(control, input);
      return { content: [{ type: 'text', text: jsonText(result) }], structuredContent: result };
    } catch (error) {
      const code = (error && error.code) || (error instanceof FlowControlError ? 'flow_control_error' : 'tool_error');
      const structured = { ok: false, error: { code, message: String((error && error.message) || 'Tool failed.').slice(0, 1200) } };
      return { content: [{ type: 'text', text: jsonText(structured) }], structuredContent: structured, isError: true };
    }
  }

  async function handleRpc(message) {
    if (Array.isArray(message)) {
      const out = [];
      for (const item of message) {
        const reply = await handleRpc(item);
        if (reply) out.push(reply);
      }
      return out.length ? out : null;
    }
    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return rpcError(message && message.id, -32600, 'Invalid JSON-RPC request.');
    }
    const notification = !Object.prototype.hasOwnProperty.call(message, 'id');
    const id = message.id;
    const method = message.method;
    const params = message.params && typeof message.params === 'object' ? message.params : {};

    if (method === 'initialize') {
      const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested) ? requested : '2025-03-26';
      return notification ? null : rpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS
      });
    }
    if (method === 'notifications/initialized' || method === 'notifications/cancelled' || method === 'notifications/progress') {
      return null;
    }
    if (method === 'ping') return notification ? null : rpcResult(id, {});
    if (method === 'tools/list') {
      const tools = MCP_TOOL_DEFINITIONS.map(({ handler, ...def }) => def);
      return notification ? null : rpcResult(id, { tools });
    }
    if (method === 'tools/call') {
      const name = typeof params.name === 'string' ? params.name : '';
      if (!byName.has(name)) return notification ? null : rpcError(id, -32602, 'Unknown tool: ' + name);
      const result = await callTool(name, params.arguments || {});
      return notification ? null : rpcResult(id, result);
    }
    if (method === 'resources/list') return notification ? null : rpcResult(id, { resources: [] });
    if (method === 'prompts/list') return notification ? null : rpcResult(id, { prompts: [] });
    if (method === 'logging/setLevel') return notification ? null : rpcResult(id, {});
    return notification ? null : rpcError(id, -32601, 'Method not found: ' + method);
  }

  return { handleRpc, callTool, tools: MCP_TOOL_DEFINITIONS, serverInfo: SERVER_INFO };
}

export async function handleMcpHttp(req, res, mcp) {
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8', 'Allow': 'POST', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Use POST /mcp with an MCP Streamable HTTP client.' } }));
    return;
  }
  let size = 0;
  const chunks = [];
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1024 * 1024) {
        res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'MCP request too large.' } }));
        return;
      }
      chunks.push(chunk);
    }
  } catch (error) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Could not read request.' } }));
    return;
  }
  let message;
  try {
    message = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
  } catch (error) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error.' } }));
    return;
  }
  const reply = await mcp.handleRpc(message);
  if (reply === null) {
    res.writeHead(202, { 'Cache-Control': 'no-store' });
    res.end();
    return;
  }
  const body = JSON.stringify(reply);
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}
