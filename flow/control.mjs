import { randomUUID } from 'node:crypto';
import '../assets/flow-model.js';

const M = globalThis.FlowModel;

export class FlowControlError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const STATUSES = ['todo', 'doing', 'review', 'done', 'blocked'];
const EFFORTS = ['Low', 'Medium', 'High'];
const FITS = ['Strong fit', 'Medium fit', 'Weak fit'];

function nowIso() { return new Date().toISOString(); }
function nowLabel() {
  const d = new Date();
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}
function shortTitle(text, max = 60) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1).trim() + '…' : t;
}
function slugify(value) {
  return String(value || 'brief').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'brief';
}
function newCaseId(industry) {
  return 'case-' + slugify(industry) + '-' + randomUUID().replace(/-/g, '').slice(0, 8);
}
function cleanText(value, field, { required = true, max = 600, min = 1 } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new FlowControlError(400, 'invalid_input', field + ' is required.');
    return '';
  }
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new FlowControlError(400, 'invalid_input', field + ' must be text.');
  }
  const s = String(value).trim();
  if (required && s.length < min) throw new FlowControlError(400, 'invalid_input', field + ' is required.');
  if (!s) return '';
  if (s.length < min) throw new FlowControlError(400, 'invalid_input', field + ' is too short.');
  if (s.length > max) throw new FlowControlError(400, 'invalid_input', field + ' must be at most ' + max + ' characters.');
  return s;
}
function optObj(value, field) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new FlowControlError(400, 'invalid_input', field + ' must be an object.');
  return value;
}
function normalizeCouncil(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const count = Math.max(1, Math.min(6, Math.round(Number(c.count) || 3)));
  const mode = c.mode === 'manual' ? 'manual' : 'auto';
  const models = c.models && typeof c.models === 'object' && !Array.isArray(c.models) ? Object.assign({}, c.models) : {};
  return { count, mode, models };
}
function pickCouncil(state, override) {
  if (override) return normalizeCouncil(override);
  if (state.council) return normalizeCouncil(state.council);
  if (state.settings && state.settings.council) return normalizeCouncil(state.settings.council);
  return normalizeCouncil(null);
}
function pushActivity(state, text) {
  state.activity = Array.isArray(state.activity) ? state.activity : [];
  state.activity.push({ t: nowLabel(), text: String(text).slice(0, 500) });
  if (state.activity.length > 40) state.activity = state.activity.slice(-40);
}
function pushMessage(state, role, text, extra) {
  state.messages = Array.isArray(state.messages) ? state.messages : [];
  state.messages.push(Object.assign({ role, text: String(text) }, extra || {}));
  if (state.messages.length > 80) state.messages = state.messages.slice(-80);
}
function emptyFocus() { return { problemId: null, goalId: null, solutionId: null, planId: null }; }
function nodeById(state, id) { return id ? (state.nodes || []).find(n => n.id === id) || null : null; }
function uniqueNodeId(state, base) {
  let id = base, i = 2;
  while (nodeById(state, id)) { id = base + '-' + i; i += 1; }
  return id;
}
function ancestorsOf(state, node) {
  const out = [];
  let p = node && node.parentId ? nodeById(state, node.parentId) : null;
  let guard = 0;
  while (p && guard < 10) {
    out.unshift({ type: p.type, title: p.title, summary: String(p.summary || '').slice(0, 300) });
    p = p.parentId ? nodeById(state, p.parentId) : null;
    guard += 1;
  }
  return out;
}
function findGoalForProblem(state, problemId) { return M.goalFor(state, problemId); }
function solutionRoots(state, problemId) { return problemId ? M.solutionsFor(state, problemId) : []; }
function rootProblems(state) {
  return (state.nodes || []).filter(n => n.type === 'problem' && n.parentId === 'root' && !n.replaced).sort((a, b) => (a.order || 0) - (b.order || 0));
}
function problemSummary(p) {
  return { id: p.id, title: p.title, summary: p.summary || '', score: p.score != null ? p.score : null, parentId: p.parentId || null, rootCause: !!p.rootCause, proof: p.proof || '', abandoned: !!p.abandoned, abandonReason: p.abandonReason || '' };
}
function solutionSummary(s) {
  return { id: s.id, title: s.title, summary: s.summary || '', kind: s.kind || '', goalReach: s.goalReach || '', cost: s.cost || '', assumption: s.assumption || '', effort: s.effort || '', fit: s.fit || '', score: s.score != null ? s.score : null, order: s.order || 0, abandoned: !!s.abandoned, abandonReason: s.abandonReason || '' };
}
function planSummary(p) {
  return { id: p.id, style: p.style || '', title: p.title, summary: p.summary || '', cost: p.cost || '', duration: p.duration || '', risk: p.risk || '', solutionId: p.solutionId, order: p.order || 0, abandoned: !!p.abandoned, abandonReason: p.abandonReason || '' };
}
function actionSummary(a) {
  return { id: a.id, planId: a.planId || null, step: a.step != null ? a.step : null, title: a.title, summary: a.summary || '', expected: a.expected || '', stopIf: a.stopIf || '', owner: a.owner || '', tool: a.tool || '', weight: a.weight || 0, status: a.status || 'todo', result: a.result || '', outcome: a.outcome || null, statusUpdatedAt: a.statusUpdatedAt || null };
}
function goalSummary(g) {
  if (!g) return null;
  return {
    id: g.id, problemId: g.problemId || null, solutionId: g.solutionId || null, parentId: g.parentId || null, title: g.title, statement: g.statement || '',
    measure: g.measure || '', baseline: M.num(g.baseline), target: M.num(g.target), unit: g.unit || '', deadline: g.deadline || '', howMeasured: g.howMeasured || '', closesProblem: g.closesProblem || null,
    metrics: Array.isArray(g.metrics) ? g.metrics : [], checks: g.checks || [], progress: M.goalProgress(g), source: g.source || null, manual: !!g.manual, updatedAt: g.updatedAt || null
  };
}
function summarize(state) {
  const focus = state.focus || emptyFocus();
  const problem = nodeById(state, focus.problemId);
  const goal = findGoalForProblem(state, focus.problemId);
  const live = (state.nodes || []).filter(n => !n.replaced);
  const steps = live.filter(n => n.type === 'action' && n.step);
  const progress = M.goalProgress(goal);
  return {
    caseId: state.caseId || null,
    brief: state.brief || {},
    focus,
    selectedId: state.selectedId || null,
    counts: {
      problems: live.filter(n => n.type === 'problem').length,
      solutions: live.filter(n => n.type === 'solution').length,
      goals: live.filter(n => n.type === 'goal').length,
      plans: live.filter(n => n.type === 'plan').length,
      actions: steps.length,
      doneActions: steps.filter(a => a.status === 'done').length
    },
    problems: live.filter(n => n.type === 'problem').map(problemSummary),
    focusedProblem: problem && problem.type === 'problem' ? problemSummary(problem) : null,
    goalWarnings: M.goalWarnings(state, problem, goal).map(w => w.text),
    endGoal: goalSummary(goal),
    solutionPaths: solutionRoots(state, focus.problemId).map(solutionSummary),
    planOptions: focus.solutionId ? M.plansFor(state, focus.solutionId).map(planSummary) : [],
    plan: focus.planId ? M.stepsFor(state, focus.planId).map(actionSummary) : [],
    planEvidence: focus.planId ? M.planEvidence(state, focus.planId) : null,
    needsRecheck: M.recheckList(state).map(x => ({ id: x.node.id, type: x.node.type, title: x.node.title, changed: x.changed })),
    goBackTo: progress && progress.status === 'short' ? M.goBackTo(state) : null,
    recentActivity: Array.isArray(state.activity) ? state.activity.slice(-5) : []
  };
}
function resolveProblem(state, args) {
  if (args.problemId) {
    const p = nodeById(state, args.problemId);
    if (!p || p.type !== 'problem') throw new FlowControlError(404, 'problem_not_found', 'No problem node with id ' + args.problemId + '.');
    return p;
  }
  const roots = rootProblems(state);
  if (args.problemIndex !== undefined && args.problemIndex !== null) {
    const idx = Number(args.problemIndex);
    if (!Number.isInteger(idx) || idx < 1 || idx > roots.length) throw new FlowControlError(400, 'invalid_problem_index', 'problemIndex must be 1..' + roots.length + '.');
    return roots[idx - 1];
  }
  if (state.focus && state.focus.problemId) {
    const p = nodeById(state, state.focus.problemId);
    if (p && p.type === 'problem') return p;
  }
  if (roots.length === 1) return roots[0];
  if (!roots.length) throw new FlowControlError(409, 'problems_required', 'No problems exist yet. Generate or scan problems first.');
  throw new FlowControlError(400, 'problem_required', 'Choose a problem with problemId or problemIndex (1..' + roots.length + '), or focus one first.');
}
function resolveSolution(state, args, problemId) {
  const roots = solutionRoots(state, problemId);
  if (args.solutionId) {
    const s = nodeById(state, args.solutionId);
    if (!s || s.type !== 'solution' || s.problemId !== problemId) throw new FlowControlError(404, 'solution_not_found', 'No solution under this problem with id ' + args.solutionId + '.');
    return s;
  }
  if (args.index !== undefined && args.index !== null) {
    const idx = Number(args.index);
    if (!Number.isInteger(idx) || idx < 1 || idx > roots.length) throw new FlowControlError(400, 'invalid_solution_index', 'index must be 1..' + roots.length + '.');
    return roots[idx - 1];
  }
  if (args.title) {
    const wanted = String(args.title).trim().toLowerCase();
    const found = roots.find(s => String(s.title || '').trim().toLowerCase() === wanted);
    if (found) return found;
    throw new FlowControlError(404, 'solution_not_found', 'No solution with title “' + args.title + '”.');
  }
  if (roots.length === 1) return roots[0];
  if (!roots.length) throw new FlowControlError(409, 'solutions_required', 'No solution paths exist yet. Call flow_generate_solutions first.');
  throw new FlowControlError(400, 'solution_required', 'Choose a solution with solutionId, index (1..' + roots.length + ') or title.');
}
function metricsFromArgs(args, existingMetrics, title) {
  if (args.metrics !== undefined) {
    if (!Array.isArray(args.metrics) || !args.metrics.length) throw new FlowControlError(400, 'invalid_input', 'metrics must be a non-empty array of {label,value}.');
    return args.metrics.slice(0, 4).map((m, i) => {
      const item = optObj(m, 'metrics[' + i + ']');
      return {
        label: cleanText(item.label !== undefined ? item.label : 'Metric ' + (i + 1), 'metrics[' + i + '].label', { max: 40 }),
        value: cleanText(item.value, 'metrics[' + i + '].value', { max: 120 })
      };
    });
  }
  const hasConvenience = args.outcome !== undefined || args.horizon !== undefined || args.proof !== undefined;
  if (hasConvenience) {
    const prev = {};
    (existingMetrics || []).forEach(m => { if (m && m.label) prev[String(m.label).toLowerCase()] = m.value; });
    const outcome = args.outcome !== undefined ? cleanText(args.outcome, 'outcome', { max: 120, required: false }) : (prev.outcome || '');
    const horizon = args.horizon !== undefined ? cleanText(args.horizon, 'horizon', { max: 80, required: false }) : (prev.horizon || '');
    const proof = args.proof !== undefined ? cleanText(args.proof, 'proof', { max: 120, required: false }) : (prev.proof || '');
    const out = [];
    if (outcome) out.push({ label: 'Outcome', value: outcome });
    if (horizon) out.push({ label: 'Horizon', value: horizon });
    if (proof) out.push({ label: 'Proof', value: proof });
    if (out.length) return out;
  }
  if (Array.isArray(existingMetrics) && existingMetrics.length) return existingMetrics;
  return [{ label: 'Outcome', value: shortTitle(title, 120) }];
}
function cleanStringList(value, field, maxItems = 6, maxLen = 240) {
  let list = value;
  if (typeof value === 'string') list = value.split(/\r?\n/);
  if (!Array.isArray(list)) throw new FlowControlError(400, 'invalid_input', field + ' must be an array of strings.');
  return list.map(x => cleanText(x, field + '[]', { required: false, max: maxLen })).filter(Boolean).slice(0, maxItems);
}

export function createFlowControl({ store, generateTask, chatReply }) {
  function loadState(caseId) {
    const id = cleanText(caseId, 'caseId', { max: 100 });
    if (!/^[a-zA-Z0-9_.:-]+$/.test(id)) throw new FlowControlError(400, 'invalid_case_id', 'caseId has invalid characters.');
    const found = store.getCase(id);
    if (!found || !found.state || !Array.isArray(found.state.nodes)) {
      throw new FlowControlError(404, 'case_not_found', 'No saved brief/case with id ' + id + '.');
    }
    const state = found.state;
    state.caseId = id;
    state.focus = state.focus && typeof state.focus === 'object' ? Object.assign(emptyFocus(), state.focus) : emptyFocus();
    state.nodes = state.nodes.filter(n => n && n.id && n.type);
    M.upgrade(state, { demo: state.isSample === true });
    state.messages = Array.isArray(state.messages) ? state.messages : [];
    state.activity = Array.isArray(state.activity) ? state.activity : [];
    return { found, state };
  }
  function saveState(caseId, state) {
    state.caseId = caseId;
    store.syncCase({ caseId, state });
    return state;
  }
  function stampCouncil(state, override) {
    const council = pickCouncil(state, override);
    state.council = council;
    state.settings = state.settings && typeof state.settings === 'object' ? state.settings : {};
    state.settings.council = council;
    return council;
  }

  async function listBriefs(args = {}) {
    const limit = Math.max(1, Math.min(100, Number(args.limit) || 25));
    return { ok: true, briefs: store.listCases(limit) };
  }

  async function getState(args = {}) {
    const { found, state } = loadState(args.caseId);
    return { ok: true, caseId: state.caseId, brief: found.title, summary: summarize(state), state };
  }

  async function createBrief(args = {}) {
    const industry = cleanText(args.industry, 'industry', { max: 160 });
    const business = cleanText(args.business, 'business', { max: 600 });
    const details = cleanText(args.details, 'details', { max: 1200, required: false });
    const requestedId = args.caseId !== undefined ? cleanText(args.caseId, 'caseId', { max: 100 }) : '';
    if (requestedId && !/^[a-zA-Z0-9_.:-]+$/.test(requestedId)) throw new FlowControlError(400, 'invalid_case_id', 'caseId may use letters, digits, _, ., :, - only.');
    if (requestedId && store.getCase(requestedId)) throw new FlowControlError(409, 'case_exists', 'A case with id ' + requestedId + ' already exists.');
    const caseId = requestedId || newCaseId(industry);
    const brief = { industry, business, details };
    const overallGoal = cleanText(args.overallGoal, 'overallGoal', { max: 300, required: false });
    if (overallGoal) brief.overallGoal = overallGoal;
    const council = normalizeCouncil(args.council);
    const root = {
      id: 'root', type: 'root', title: industry, subtitle: shortTitle(business, 60), summary: details || business,
      principles: [
        'Value appears where a repeated manual handoff costs time or money.',
        'The scarce resource is usually time, trust or attention — not demand.',
        'A problem is worth solving when someone already pays to work around it.'
      ]
    };
    const state = {
      brief, nodes: [root], focus: emptyFocus(), selectedId: 'root',
      messages: [
        { role: 'agent', text: 'Give me the industry, your business, and what you already know. I’ll strip it to first principles and surface the real problems before we talk solutions.' },
        { role: 'user', kind: 'brief', brief, text: 'Find the problems worth solving in this business.' }
      ],
      activity: [{ t: nowLabel(), text: 'Brief received' }],
      settings: { council }, council, caseId, isSample: false, openScenario: 'likely',
      view: { zoom: 0.85, initialized: true }
    };
    saveState(caseId, state);
    if (args.scan === false) return { ok: true, created: true, scanned: false, caseId, summary: summarize(state) };
    try {
      const scanned = await scanProblems({ caseId, council });
      return Object.assign({ created: true, scanned: true }, scanned);
    } catch (error) {
      const { state: current } = loadState(caseId);
      return {
        ok: true, created: true, scanned: false, caseId, summary: summarize(current),
        scanError: { code: error.code || 'generation_failed', message: error.message || 'Problem scan failed.' }
      };
    }
  }

  async function scanProblems(args = {}) {
    const { state } = loadState(args.caseId);
    const caseId = state.caseId;
    const existing = rootProblems(state);
    if (existing.length && !args.replace) {
      return { ok: true, generated: false, existing: true, caseId, problems: existing.map(problemSummary), summary: summarize(state), note: 'Problems already exist. Pass replace:true to rescan; the old problems and their work are set aside, not deleted.' };
    }
    const council = stampCouncil(state, args.council);
    const data = await generateTask('problems', { brief: state.brief, council, caseId });
    const root = (state.nodes || []).find(n => n.id === 'root' && n.type === 'root');
    if (!root) throw new FlowControlError(409, 'brief_root_missing', 'The case has no root brief node.');
    const routed = data.routing || null;
    if (args.replace) { M.setAside(state, existing); state.focus = emptyFocus(); }
    const problems = (data.problems || []).map((p, i) => M.stamp(state, {
      id: uniqueNodeId(state, 'p' + (i + 1)), type: 'problem', parentId: 'root', order: i + 1,
      title: p.title, summary: p.summary, why: p.why || '', principle: p.principle || '', evidence: p.evidence || '',
      badges: Array.isArray(p.badges) ? p.badges.slice(0, 4) : [], score: p.score != null ? p.score : 70,
      source: 'mcp', model: routed ? routed.model : ''
    }));
    state.nodes.push(...problems);
    state.selectedId = problems[0] ? problems[0].id : 'root';
    pushActivity(state, 'MCP scout' + (routed ? ' (' + routed.model + ')' : '') + ' surfaced ' + problems.length + ' candidate problems');
    pushMessage(state, 'agent', 'Scan complete' + (routed ? ' (' + (routed.seat || 'scout') + ' · ' + routed.model + ')' : '') + '. I surfaced ' + problems.length + ' candidate problems. They are guesses until checked. Break one down, pick the sub-problem, then set its goal.');
    saveState(caseId, state);
    return { ok: true, generated: true, caseId, problems: problems.map(problemSummary), routing: routed, memoryUsed: data.memoryUsed || null, summary: summarize(state) };
  }

  async function focusProblem(args = {}) {
    const { state } = loadState(args.caseId);
    const caseId = state.caseId;
    const problem = resolveProblem(state, args);
    M.restore(problem);
    const goal = findGoalForProblem(state, problem.id);
    M.focusOn(state, problem.id);
    state.selectedId = problem.id;
    pushActivity(state, 'MCP focused problem “' + shortTitle(problem.title, 36) + '”');
    pushMessage(state, 'agent', goal
      ? 'Focused “' + problem.title + '”. Its goal is “' + goal.title + '”.'
      : 'Focused “' + problem.title + '”. Set its goal next: the number today, the target and the date.');
    saveState(caseId, state);
    return { ok: true, caseId, focusedProblem: problemSummary(problem), endGoal: goalSummary(goal), warnings: M.goalWarnings(state, problem, goal).map(w => w.text), summary: summarize(state), solutions: solutionRoots(state, problem.id).map(solutionSummary) };
  }

  function applyGoalFields(goal, args) {
    const applied = [];
    const has = key => args[key] !== undefined;
    if (has('title')) { goal.title = cleanText(args.title, 'title', { max: 140 }); applied.push('title'); }
    if (has('statement')) { goal.statement = cleanText(args.statement, 'statement', { max: 700, required: false }); applied.push('statement'); }
    for (const [key, max] of [['measure', 120], ['unit', 30], ['howMeasured', 200]]) {
      if (has(key)) { goal[key] = cleanText(args[key], key, { max, required: false }); applied.push(key); }
    }
    for (const key of ['baseline', 'target']) {
      if (!has(key)) continue;
      const n = M.num(args[key]);
      if (n === null && args[key] !== null && args[key] !== '') throw new FlowControlError(400, 'invalid_input', key + ' must be a number.');
      goal[key] = n; applied.push(key);
    }
    if (has('deadline')) {
      const d = cleanText(args.deadline, 'deadline', { max: 10, required: false });
      if (d && (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !Number.isFinite(Date.parse(d)))) throw new FlowControlError(400, 'invalid_input', 'deadline must be a date like 2027-03-31.');
      goal.deadline = d; applied.push('deadline');
    }
    if (has('closesProblem')) {
      if (!['yes', 'partly', 'unsure'].includes(args.closesProblem)) throw new FlowControlError(400, 'invalid_input', 'closesProblem must be yes, partly or unsure.');
      goal.closesProblem = args.closesProblem; applied.push('closesProblem');
    }
    if (has('metrics') || has('outcome') || has('horizon') || has('proof')) { goal.metrics = metricsFromArgs(args, goal.metrics, goal.title); applied.push('metrics'); }
    else if (M.goalHasNumber(goal)) goal.metrics = M.metricsFromGoal(goal);
    else if (!goal.metrics) goal.metrics = metricsFromArgs({}, null, goal.title);
    return applied;
  }

  async function setGoal(args = {}) {
    const { state } = loadState(args.caseId);
    const caseId = state.caseId;
    const problem = resolveProblem(state, args);
    let goal = findGoalForProblem(state, problem.id);
    const created = !goal;
    if (!goal) goal = { id: uniqueNodeId(state, 'goal-' + problem.id), type: 'goal', parentId: problem.id, problemId: problem.id, solutionId: null, checks: [] };
    if (args.title === undefined && created) throw new FlowControlError(400, 'invalid_input', 'title is required.');
    applyGoalFields(goal, args);
    Object.assign(goal, { source: 'user', manual: true, updatedAt: nowIso() });
    if (created) state.nodes.push(goal);
    M.stamp(state, goal);
    M.focusOn(state, problem.id);
    state.selectedId = goal.id;
    const recheck = M.recheckList(state);
    pushActivity(state, 'MCP ' + (created ? 'set' : 'updated') + ' the end goal: “' + shortTitle(goal.title, 40) + '”');
    pushMessage(state, 'agent', (created ? 'End goal set' : 'End goal updated') + ': “' + goal.title + '”.' + (recheck.length ? ' ' + recheck.length + ' cards made for the old goal need a recheck.' : ' Solutions will be made to take the problem to this goal.'));
    saveState(caseId, state);
    return { ok: true, caseId, created, goal: goalSummary(goal), problemId: problem.id, planNeedsRebuild: recheck.length > 0, warnings: M.goalWarnings(state, problem, goal).map(w => w.text), summary: summarize(state) };
  }

  async function generateSolutions(args = {}) {
    const { state } = loadState(args.caseId);
    const caseId = state.caseId;
    const problem = resolveProblem(state, args);
    const goal = findGoalForProblem(state, problem.id);
    if (!goal) throw new FlowControlError(409, 'goal_required', 'Set the end goal with flow_set_goal first. The problem and the goal together decide the solutions.');
    const council = stampCouncil(state, args.council);
    const existing = solutionRoots(state, problem.id);
    if (existing.length && !args.regenerate) {
      return { ok: true, generated: false, existing: true, caseId, solutions: existing.map(solutionSummary), summary: summarize(state), note: 'Solutions already exist. Pass regenerate:true for a new set; the old ones are set aside with their plans and results.' };
    }
    const data = await generateTask('solutions', {
      brief: state.brief, council, caseId, avoid: M.lessons(state, problem.id),
      problem: M.nodeInfo(problem), ancestors: ancestorsOf(state, problem), goal: M.nodeInfo(goal)
    });
    const routed = data.routing || null;
    M.focusOn(state, problem.id);
    M.setAside(state, existing);
    const roots = (data.solutions || []).map((s, i) => {
      const node = Object.assign({}, s, {
        id: uniqueNodeId(state, problem.id + '-sol-' + (i + 1)), type: 'solution', parentId: problem.id, problemId: problem.id, order: i + 1,
        source: 'mcp', model: routed ? routed.model : ''
      });
      M.stamp(state, node);
      state.nodes.push(node);
      return node;
    });
    state.selectedId = roots[0] ? roots[0].id : goal.id;
    pushActivity(state, 'MCP architect' + (routed ? ' (' + routed.model + ')' : '') + ' proposed ' + roots.length + ' solutions for “' + shortTitle(problem.title, 32) + '”');
    pushMessage(state, 'agent', 'Proposed ' + roots.length + ' solutions that take “' + problem.title + '” to “' + goal.title + '”. Compare them, then choose one.');
    saveState(caseId, state);
    return { ok: true, generated: true, caseId, solutions: roots.map(solutionSummary), setAside: existing.length, routing: routed, memoryUsed: data.memoryUsed || null, summary: summarize(state) };
  }

  function pathContext(state, args) {
    const problem = nodeById(state, state.focus.problemId);
    if (!problem || problem.type !== 'problem') throw new FlowControlError(409, 'problem_required', 'Focus a problem first.');
    const goal = findGoalForProblem(state, problem.id);
    if (!goal) throw new FlowControlError(409, 'goal_required', 'Set the end goal with flow_set_goal first.');
    const solutionId = args.solutionId || state.focus.solutionId;
    if (!solutionId) throw new FlowControlError(409, 'solution_required', 'Choose a solution first with flow_choose_solution.');
    const solution = nodeById(state, solutionId);
    if (!solution || solution.type !== 'solution' || solution.problemId !== problem.id) throw new FlowControlError(404, 'solution_not_found', 'That solution is not under the focused problem.');
    return { problem, goal, solution };
  }
  function pathPayload(state, { problem, goal, solution }) {
    return { brief: state.brief, avoid: M.lessons(state, problem.id), problem: M.nodeInfo(problem), goal: M.nodeInfo(goal), solution: M.nodeInfo(solution, state) };
  }

  async function chooseSolution(args = {}) {
    const { state } = loadState(args.caseId);
    const caseId = state.caseId;
    const pid = args.problemId || state.focus.problemId;
    const problem = nodeById(state, pid);
    if (!problem || problem.type !== 'problem') throw new FlowControlError(409, 'problem_required', 'Focus a problem first.');
    const goal = findGoalForProblem(state, problem.id);
    if (!goal) throw new FlowControlError(409, 'goal_required', 'Set the end goal with flow_set_goal before choosing a solution.');
    const solution = resolveSolution(state, args, problem.id);
    M.pickSolution(state, solution);
    state.selectedId = solution.id;
    pushActivity(state, 'MCP chose solution “' + shortTitle(solution.title, 36) + '”');
    pushMessage(state, 'agent', 'Chosen solution: “' + solution.title + '” for the goal “' + goal.title + '”. Compare plans next.');
    saveState(caseId, state);
    const out = { ok: true, caseId, chosen: solutionSummary(solution), endGoal: goalSummary(goal), summary: summarize(state) };
    if (args.generatePlan) {
      try {
        const plan = await generatePlan({ caseId, council: args.council });
        out.plan = plan.actions;
        out.routing = plan.routing || null;
        out.summary = plan.summary;
      } catch (error) {
        out.planError = { code: error.code || 'generation_failed', message: error.message || 'Plan generation failed.' };
      }
    }
    return out;
  }

  async function generatePlans(args = {}) {
    const { state } = loadState(args.caseId);
    const caseId = state.caseId;
    const ctx = pathContext(state, args);
    const existing = M.plansFor(state, ctx.solution.id);
    if (existing.length && !args.regenerate) {
      return { ok: true, generated: false, existing: true, caseId, plans: existing.map(planSummary), summary: summarize(state), note: 'Plans already exist. Pass regenerate:true for a new set; the old ones are set aside with their steps and results.' };
    }
    const council = stampCouncil(state, args.council);
    const data = await generateTask('plans', Object.assign({ council, caseId }, pathPayload(state, ctx)));
    const routed = data.routing || null;
    M.pickSolution(state, ctx.solution);
    M.setAside(state, existing);
    const plans = (data.plans || []).map((p, i) => {
      const node = Object.assign({}, p, {
        id: uniqueNodeId(state, ctx.solution.id + '-plan-' + (i + 1)), type: 'plan', parentId: ctx.solution.id, solutionId: ctx.solution.id,
        problemId: ctx.problem.id, goalId: ctx.goal.id, order: i + 1, source: 'mcp', model: routed ? routed.model : ''
      });
      M.stamp(state, node);
      state.nodes.push(node);
      return node;
    });
    state.selectedId = plans[0] ? plans[0].id : ctx.solution.id;
    pushActivity(state, 'MCP operator' + (routed ? ' (' + routed.model + ')' : '') + ' gave ' + plans.length + ' plans to compare');
    saveState(caseId, state);
    return { ok: true, generated: true, caseId, plans: plans.map(planSummary), setAside: existing.length, routing: routed, summary: summarize(state) };
  }

  async function choosePlan(args = {}) {
    const { state } = loadState(args.caseId);
    const caseId = state.caseId;
    const { solution } = pathContext(state, args);
    const plans = M.plansFor(state, solution.id);
    if (!plans.length) throw new FlowControlError(409, 'plans_required', 'No plans yet. Call flow_generate_plans first.');
    const plan = args.planId ? plans.find(p => p.id === args.planId)
      : args.style ? plans.find(p => p.style === args.style)
      : args.index !== undefined ? plans[Number(args.index) - 1] : null;
    if (!plan) throw new FlowControlError(404, 'plan_not_found', 'Choose a plan with planId, style or index (1..' + plans.length + ').');
    M.pickPlan(state, plan);
    state.selectedId = plan.id;
    pushActivity(state, 'MCP chose plan “' + shortTitle(plan.title, 36) + '”');
    saveState(caseId, state);
    if (args.generateSteps === false) return { ok: true, caseId, chosen: planSummary(plan), summary: summarize(state) };
    const steps = await generatePlan({ caseId, council: args.council });
    return Object.assign({ chosen: planSummary(plan) }, steps);
  }

  async function generatePlan(args = {}) {
    const { state } = loadState(args.caseId);
    const caseId = state.caseId;
    const ctx = pathContext(state, args);
    if (state.focus.solutionId !== ctx.solution.id) M.pickSolution(state, ctx.solution);
    const old = nodeById(state, state.focus.planId);
    const existing = old ? M.stepsFor(state, old.id) : [];
    if (existing.length && !args.regenerate) {
      return { ok: true, generated: false, existing: true, caseId, planId: old.id, actions: existing.map(actionSummary), summary: summarize(state), note: 'This plan already has steps. Pass regenerate:true to make a new copy; the old plan is set aside with its results.' };
    }
    if (!old && M.plansFor(state, ctx.solution.id).length && !args.solutionId) {
      throw new FlowControlError(409, 'plan_required', 'Several plans exist. Pick one with flow_choose_plan first.');
    }
    const council = stampCouncil(state, args.council);
    const payload = Object.assign({ council, caseId }, pathPayload(state, ctx));
    if (old) payload.plan = M.nodeInfo(old);
    const data = await generateTask('plan', payload);
    const routed = data.routing || null;
    let plan = old;
    if (!old || existing.length) {
      if (old) M.setAside(state, [old]);
      plan = Object.assign({ style: 'direct', title: 'Direct plan', summary: 'One plan made straight from the goal and solution.' }, old || {}, {
        id: uniqueNodeId(state, ctx.solution.id + '-plan-1'), type: 'plan', parentId: ctx.solution.id, solutionId: ctx.solution.id,
        problemId: ctx.problem.id, goalId: ctx.goal.id, order: old ? old.order : 1, source: 'mcp', model: routed ? routed.model : ''
      });
      M.restore(plan);
      M.stamp(state, plan);
      state.nodes.push(plan);
    }
    M.pickPlan(state, plan);
    const actions = (data.actions || []).map((a, i) => M.stamp(state, Object.assign({}, a, {
      id: uniqueNodeId(state, plan.id + '-a' + (i + 1)), type: 'action', parentId: plan.id, planId: plan.id, goalId: ctx.goal.id,
      solutionId: ctx.solution.id, step: i + 1, status: 'todo', result: '', source: 'mcp', model: routed ? routed.model : ''
    })));
    state.nodes.push(...actions);
    state.selectedId = plan.id;
    pushActivity(state, 'MCP operator' + (routed ? ' (' + routed.model + ')' : '') + ' broke the plan into ' + actions.length + ' steps');
    pushMessage(state, 'agent', 'Broke “' + plan.title + '” into ' + actions.length + ' steps toward “' + ctx.goal.title + '”.');
    saveState(caseId, state);
    return { ok: true, generated: true, caseId, planId: plan.id, actions: actions.map(actionSummary), routing: routed, memoryUsed: data.memoryUsed || null, summary: summarize(state) };
  }

  async function measureGoal(args = {}) {
    const { state } = loadState(args.caseId);
    const goal = findGoalForProblem(state, state.focus.problemId);
    if (!goal) throw new FlowControlError(409, 'goal_required', 'No focused end goal.');
    const value = M.num(args.value);
    if (value === null) throw new FlowControlError(400, 'invalid_input', 'value must be a number.');
    const at = cleanText(args.date, 'date', { max: 10, required: false }) || nowIso().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(at)) throw new FlowControlError(400, 'invalid_input', 'date must look like 2027-03-31.');
    goal.checks = (goal.checks || []).concat({ at, value, note: cleanText(args.note, 'note', { max: 500, required: false }) })
      .sort((a, b) => String(a.at).localeCompare(String(b.at)));
    delete goal.problemGone;
    if (args.problemGone !== undefined) goal.problemGone = args.problemGone ? 'yes' : 'no';
    const progress = M.goalProgress(goal);
    pushActivity(state, 'MCP measured the goal: ' + M.withUnit(value, goal.unit));
    saveState(state.caseId, state);
    return { ok: true, caseId: state.caseId, progress, goBackTo: progress.status === 'short' ? M.goBackTo(state) : null, goal: goalSummary(goal), summary: summarize(state) };
  }

  async function dropPath(args = {}) {
    const { state } = loadState(args.caseId);
    const node = nodeById(state, cleanText(args.nodeId, 'nodeId', { max: 200 }));
    if (!node || !['problem', 'solution', 'plan'].includes(node.type)) throw new FlowControlError(404, 'node_not_found', 'Give the id of a problem, solution or plan.');
    M.drop(state, node, cleanText(args.reason, 'reason', { max: 500 }));
    pushActivity(state, 'MCP dropped ' + node.type + ' “' + shortTitle(node.title, 36) + '”: ' + node.abandonReason);
    saveState(state.caseId, state);
    return { ok: true, caseId: state.caseId, dropped: { id: node.id, type: node.type, title: node.title, reason: node.abandonReason }, summary: summarize(state) };
  }

  async function keepCard(args = {}) {
    const { state } = loadState(args.caseId);
    const node = nodeById(state, cleanText(args.nodeId, 'nodeId', { max: 200 }));
    if (!node) throw new FlowControlError(404, 'node_not_found', 'No card with that id.');
    const changed = M.changedAbove(state, node);
    M.stamp(state, node);
    pushActivity(state, 'MCP checked “' + shortTitle(node.title, 36) + '”: still right');
    saveState(state.caseId, state);
    return { ok: true, caseId: state.caseId, nodeId: node.id, wasChanged: changed, summary: summarize(state) };
  }

  async function updateNode(args = {}) {
    const { state } = loadState(args.caseId);
    const caseId = state.caseId;
    const nodeId = cleanText(args.nodeId, 'nodeId', { max: 200 });
    const node = nodeById(state, nodeId);
    if (!node) throw new FlowControlError(404, 'node_not_found', 'No node with id ' + nodeId + '.');
    const fields = optObj(args.fields, 'fields');
    const applied = [];
    let planNeedsRebuild = false;
    const has = key => Object.prototype.hasOwnProperty.call(fields, key);
    if (node.type === 'root') {
      state.brief = state.brief && typeof state.brief === 'object' ? state.brief : { industry: '', business: '', details: '' };
      if (has('industry')) { const v = cleanText(fields.industry, 'industry', { max: 160 }); state.brief.industry = v; node.title = v; applied.push('industry'); }
      if (has('business')) { const v = cleanText(fields.business, 'business', { max: 600 }); state.brief.business = v; node.subtitle = shortTitle(v, 60); applied.push('business'); }
      if (has('details')) { const v = cleanText(fields.details, 'details', { max: 1200, required: false }); state.brief.details = v; node.summary = v || state.brief.business; applied.push('details'); }
      if (!applied.length) throw new FlowControlError(400, 'invalid_input', 'Brief cards accept industry, business and details.');
    } else if (node.type === 'problem') {
      if (has('title')) { node.title = cleanText(fields.title, 'title', { max: 160 }); applied.push('title'); }
      if (has('summary')) { node.summary = cleanText(fields.summary, 'summary', { max: 600 }); applied.push('summary'); }
      for (const key of ['why', 'principle', 'evidence', 'proof']) {
        if (has(key)) { node[key] = cleanText(fields[key], key, { max: 600, required: false }); applied.push(key); }
      }
      if (has('rootCause')) { node.rootCause = fields.rootCause === true; applied.push('rootCause'); }
      if (has('score')) { const n = Number(fields.score); if (!Number.isFinite(n)) throw new FlowControlError(400, 'invalid_input', 'score must be a number.'); node.score = Math.max(0, Math.min(100, Math.round(n))); applied.push('score'); }
      if (!applied.length) throw new FlowControlError(400, 'invalid_input', 'Problem cards accept title, summary, why, principle, evidence, proof, rootCause and score.');
    } else if (node.type === 'solution') {
      if (has('title')) { node.title = cleanText(fields.title, 'title', { max: 160 }); applied.push('title'); }
      if (has('summary')) { node.summary = cleanText(fields.summary, 'summary', { max: 600 }); applied.push('summary'); }
      if (has('effort')) { const v = cleanText(fields.effort, 'effort', { max: 20 }); if (!EFFORTS.includes(v)) throw new FlowControlError(400, 'invalid_input', 'effort must be Low, Medium or High.'); node.effort = v; applied.push('effort'); }
      if (has('fit')) { const v = cleanText(fields.fit, 'fit', { max: 20 }); if (!FITS.includes(v)) throw new FlowControlError(400, 'invalid_input', 'fit must be Strong fit, Medium fit or Weak fit.'); node.fit = v; applied.push('fit'); }
      if (has('score')) { const n = Number(fields.score); if (!Number.isFinite(n)) throw new FlowControlError(400, 'invalid_input', 'score must be a number.'); node.score = Math.max(0, Math.min(100, Math.round(n))); applied.push('score'); }
      if (has('kind')) { if (!M.KINDS[fields.kind]) throw new FlowControlError(400, 'invalid_input', 'kind must be one of ' + Object.keys(M.KINDS).join(', ') + '.'); node.kind = fields.kind; applied.push('kind'); }
      if (has('goalReach')) { if (!M.REACH.includes(fields.goalReach)) throw new FlowControlError(400, 'invalid_input', 'goalReach must be Full, Most or Part.'); node.goalReach = fields.goalReach; applied.push('goalReach'); }
      if (has('partsMode')) { if (!['all', 'one'].includes(fields.partsMode)) throw new FlowControlError(400, 'invalid_input', 'partsMode must be all or one.'); node.partsMode = fields.partsMode; applied.push('partsMode'); }
      if (has('picked')) { state.nodes.forEach(x => { if (x.type === 'solution' && x.parentId === node.parentId) x.picked = x.id === node.id && fields.picked === true; }); applied.push('picked'); }
      for (const [key, max] of [['cost', 200], ['assumption', 400]]) if (has(key)) { node[key] = cleanText(fields[key], key, { max, required: false }); applied.push(key); }
      if (has('how')) { node.how = cleanStringList(fields.how, 'how', 6, 240); applied.push('how'); }
      if (has('fitWhy')) { node.fitWhy = cleanStringList(fields.fitWhy, 'fitWhy', 6, 240); applied.push('fitWhy'); }
      if (has('badges')) { node.badges = cleanStringList(fields.badges, 'badges', 4, 40); applied.push('badges'); }
      if (!applied.length) throw new FlowControlError(400, 'invalid_input', 'Solution cards accept title, summary, kind, goalReach, cost, assumption, partsMode, picked, effort, fit, score, how, fitWhy and badges.');
    } else if (node.type === 'goal') {
      applied.push(...applyGoalFields(node, fields));
      if (!applied.length) throw new FlowControlError(400, 'invalid_input', 'Goal cards accept title, statement, measure, baseline, target, unit, deadline, howMeasured, closesProblem, metrics, outcome, horizon and proof.');
      node.source = 'user'; node.manual = true; node.updatedAt = nowIso();
      planNeedsRebuild = M.recheckList(state).length > 0;
    } else if (node.type === 'plan') {
      for (const [key, max, required] of [['title', 160, true], ['summary', 600, true], ['cost', 200, false], ['duration', 100, false], ['risk', 400, false]]) {
        if (has(key)) { node[key] = cleanText(fields[key], key, { max, required }); applied.push(key); }
      }
      if (!applied.length) throw new FlowControlError(400, 'invalid_input', 'Plan cards accept title, summary, cost, duration and risk.');
    } else if (node.type === 'action') {
      if (has('title')) { node.title = cleanText(fields.title, 'title', { max: 160 }); applied.push('title'); }
      if (has('summary')) { node.summary = cleanText(fields.summary, 'summary', { max: 600 }); applied.push('summary'); }
      if (has('owner')) { node.owner = cleanText(fields.owner, 'owner', { max: 80, required: false }); applied.push('owner'); }
      if (has('tool')) { node.tool = cleanText(fields.tool, 'tool', { max: 100, required: false }); applied.push('tool'); }
      if (has('weight')) { const n = Number(fields.weight); if (!Number.isFinite(n) || n < 1 || n > 25) throw new FlowControlError(400, 'invalid_input', 'weight must be 1..25.'); node.weight = Math.round(n); applied.push('weight'); }
      for (const key of ['expected', 'stopIf']) if (has(key)) { node[key] = cleanText(fields[key], key, { max: 400, required: false }); applied.push(key); }
      if (has('result')) { node.result = cleanText(fields.result, 'result', { max: 1200, required: false }); node.resultAt = nowIso(); applied.push('result'); }
      if (!applied.length) throw new FlowControlError(400, 'invalid_input', 'Step cards accept title, summary, expected, stopIf, owner, tool, weight and result. Use flow_update_action for status.');
    } else {
      throw new FlowControlError(400, 'invalid_node_type', 'That node cannot be edited.');
    }
    M.stamp(state, node);
    pushActivity(state, 'MCP updated ' + node.type + ' card “' + shortTitle(node.title, 36) + '” manually');
    saveState(caseId, state);
    return { ok: true, caseId, nodeId: node.id, updatedFields: applied, node: node.type === 'goal' ? goalSummary(node) : node, planNeedsRebuild, summary: summarize(state) };
  }

  async function updateAction(args = {}) {
    const { state } = loadState(args.caseId);
    const caseId = state.caseId;
    let action = null;
    if (args.actionId) {
      action = nodeById(state, cleanText(args.actionId, 'actionId', { max: 200 }));
    } else if (args.step !== undefined && args.step !== null) {
      if (!state.focus.planId) throw new FlowControlError(409, 'plan_required', 'No plan is chosen.');
      action = M.stepsFor(state, state.focus.planId).find(n => n.step === Number(args.step)) || null;
    }
    if (!action || action.type !== 'action') throw new FlowControlError(404, 'action_not_found', 'Provide actionId or a step number of the chosen plan.');
    if (args.status === undefined && args.result === undefined && args.outcome === undefined) throw new FlowControlError(400, 'invalid_input', 'Provide status, result and/or outcome.');
    let changed = false;
    if (args.status !== undefined) {
      const status = cleanText(args.status, 'status', { max: 20 });
      if (!STATUSES.includes(status)) throw new FlowControlError(400, 'invalid_input', 'status must be one of todo, doing, review, done, blocked.');
      if (action.status !== status) { action.status = status; action.statusUpdatedAt = nowIso(); changed = true; }
    }
    if (args.result !== undefined) {
      const result = cleanText(args.result, 'result', { max: 1200, required: false });
      if (action.result !== result) { action.result = result; action.resultAt = nowIso(); changed = true; }
    }
    if (args.outcome !== undefined) {
      if (!M.OUTCOMES[args.outcome]) throw new FlowControlError(400, 'invalid_input', 'outcome must be met, partly, missed or stop.');
      if (!String(action.result || '').trim()) throw new FlowControlError(400, 'result_required', 'Record what happened before judging it.');
      if (action.outcome !== args.outcome) { action.outcome = args.outcome; changed = true; }
    }
    if (changed) {
      pushActivity(state, 'MCP updated step ' + (action.step || '') + ' “' + shortTitle(action.title, 32) + '”' + (args.status ? ' → ' + action.status : ''));
      saveState(caseId, state);
    }
    return { ok: true, caseId, changed, action: actionSummary(action), summary: summarize(state) };
  }

  async function chat(args = {}) {
    const { state } = loadState(args.caseId);
    const caseId = state.caseId;
    const message = cleanText(args.message, 'message', { max: 4000 });
    const history = (state.messages || [])
      .filter(m => (m.role === 'user' || m.role === 'agent') && typeof m.text === 'string')
      .slice(-16)
      .map(m => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.kind === 'brief' ? ('Brief — Industry: ' + state.brief.industry + ' | Offer: ' + state.brief.business + ' | Facts: ' + (state.brief.details || '—') + ' | Request: ' + m.text) : m.text }));
    history.push({ role: 'user', content: message });
    const context = JSON.stringify(summarize(state)).slice(0, 7000);
    const result = await chatReply({ brief: state.brief, messages: history, context, caseId, model: args.model });
    pushMessage(state, 'user', message);
    pushMessage(state, 'agent', result.reply, { model: result.model });
    saveState(caseId, state);
    return { ok: true, caseId, reply: result.reply, model: result.model, provider: result.provider, modelRequested: result.requestedModel, routedVia: result.routedVia, latencyMs: result.latencyMs, fallback: result.fallback, fallbackFrom: result.fallbackFrom, memoryUsed: result.memoryUsed };
  }

  async function memorySummary() {
    return { ok: true, memory: store.memorySummary() };
  }

  async function closeoutCase(args = {}) {
    const { state } = loadState(args.caseId);
    const playbook = store.closeoutCase(state.caseId);
    if (!playbook) throw new FlowControlError(404, 'case_not_found', 'No case to close out.');
    return { ok: true, caseId: state.caseId, playbook };
  }

  return {
    listBriefs, getState, createBrief, scanProblems, focusProblem, setGoal,
    generateSolutions, chooseSolution, generatePlans, choosePlan, generatePlan, updateNode, updateAction,
    measureGoal, dropPath, keepCard,
    chat, memorySummary, closeoutCase
  };
}
