/*
 * Shared rules for the goal-driven flow. Pure functions over the saved state.
 * Loaded by flow.html as a plain script (so file:// still works) and imported by
 * flow/control.mjs and flow/store.mjs, which read globalThis.FlowModel.
 */
(function (root) {
'use strict';

const KINDS = {
  remove: 'Remove the cause',
  process: 'Change the process',
  tool: 'Build a tool',
  buy: 'Buy or partner',
  manual: 'Do it by hand first'
};
const REACH = ['Full', 'Most', 'Part'];
const STYLES = { cheapest: 'Cheapest', fastest: 'Fastest', safest: 'Safest', own: 'Your own plan', direct: 'Direct plan' };
const OUTCOMES = { met: 'As expected', partly: 'Partly', missed: 'Not as expected', stop: 'Stop condition hit' };
const FAKE_RESULT = 'Agent queued — waiting for the first output.';
const STALE_AFTER_DAYS = 30;

function find(state, id) { return id ? (state.nodes || []).find(n => n.id === id) || null : null; }
function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function clean(v) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); }
function hash(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/* ---------- finding cards ---------- */
function problemTitleKey(title) { return clean(title).toLowerCase(); }
/** Problems the scout returns that are not already a main problem on this brief. */
function unseenProblems(existingTitles, incoming) {
  const seen = new Set((existingTitles || []).map(problemTitleKey).filter(Boolean));
  const out = [];
  for (const item of incoming || []) {
    const key = problemTitleKey(item && item.title);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}
function nextRootProblemNumber(state) {
  let max = 0;
  for (const node of state.nodes || []) {
    const match = /^p(\d+)$/.exec(node.id || '');
    if (match) max = Math.max(max, Number(match[1]));
    if (node.type === 'problem' && node.parentId === 'root' && Number.isFinite(node.order)) max = Math.max(max, node.order);
  }
  return max + 1;
}
function goalFor(state, problemId) {
  if (!problemId) return null;
  return (state.nodes || []).find(n => n.type === 'goal' && n.problemId === problemId && !n.replaced) || null;
}
function isRootSolution(state, n) {
  const p = find(state, n.parentId);
  return n.type === 'solution' && !(p && p.type === 'solution');
}
function byOrder(a, b) { return (a.order || 0) - (b.order || 0); }
function solutionsFor(state, problemId, all) {
  return (state.nodes || []).filter(n => n.type === 'solution' && n.problemId === problemId && isRootSolution(state, n) && (all || !n.replaced)).sort(byOrder);
}
function plansFor(state, solutionId, all) {
  return (state.nodes || []).filter(n => n.type === 'plan' && n.solutionId === solutionId && (all || !n.replaced)).sort(byOrder);
}
function stepsFor(state, planId) {
  return (state.nodes || []).filter(n => n.type === 'action' && n.planId === planId && n.step && !n.replaced).sort((a, b) => a.step - b.step);
}
function partsOf(state, solutionId) {
  return (state.nodes || []).filter(n => n.type === 'solution' && n.parentId === solutionId && !n.replaced).sort(byOrder);
}
function hiddenByReplacement(state, node) {
  let n = node, guard = 0;
  while (n && guard < 20) {
    if (n.replaced) return true;
    n = find(state, n.parentId);
    guard += 1;
  }
  return false;
}
function hiddenByClub(state, node) {
  let n = node, guard = 0;
  while (n && guard < 20) {
    if (n.clubbedInto && !state.showClubbed) {
      const club = find(state, n.clubbedInto);
      if (club && !club.replaced) return true;
    }
    n = n.parentId ? find(state, n.parentId) : null;
    guard += 1;
  }
  return false;
}
function clubMembers(state, clubId) {
  return (state.nodes || []).filter(n => n.type === 'problem' && n.clubbedInto === clubId);
}
function problemIsInside(state, problemId, rootId) {
  let n = find(state, problemId), guard = 0;
  while (n && guard < 20) {
    if (n.id === rootId) return true;
    n = n.parentId ? find(state, n.parentId) : null;
    guard += 1;
  }
  return false;
}
/** Put several main problems under one card when one solution can cover them. Nothing is deleted. */
function clubProblems(state, memberIds, club) {
  const members = (memberIds || []).map(id => find(state, id)).filter(n => n && n.type === 'problem' && n.parentId === 'root' && !n.clubbedInto && !n.replaced && !n.abandoned);
  if (members.length < 2 || !club || !clean(club.title)) return null;
  const node = {
    id: club.id,
    type: 'problem',
    parentId: 'root',
    order: club.order,
    title: clean(club.title).slice(0, 160),
    summary: clean(club.summary || members.map(m => m.title).join('; ')).slice(0, 600),
    why: clean(club.why || 'These complaints can be handled by one solution, so they are one problem on the priority list.').slice(0, 600),
    source: 'user',
    memberIds: members.map(m => m.id),
    badges: ['Clubbed']
  };
  for (const member of members) member.clubbedInto = node.id;
  state.nodes.push(node);
  const focused = state.focus && state.focus.problemId;
  if (focused && members.some(member => problemIsInside(state, focused, member.id))) focusOn(state, node.id);
  return node;
}
function unclubProblems(state, clubId) {
  const club = find(state, clubId);
  if (!club || club.type !== 'problem' || !Array.isArray(club.memberIds)) return null;
  const members = clubMembers(state, clubId);
  for (const member of members) delete member.clubbedInto;
  club.replaced = true;
  club.replacedAt = new Date().toISOString();
  if (state.focus && state.focus.problemId === clubId) focusOn(state, members[0] ? members[0].id : null);
  return members;
}
/** A card is dropped when it, or a card above it in the same column, was dropped. */
function droppedBranch(state, node) {
  let n = node, guard = 0;
  while (n && guard < 20) {
    if (n.abandoned) return true;
    const parent = n.parentId ? find(state, n.parentId) : null;
    n = parent && parent.type === n.type ? parent : null;
    guard += 1;
  }
  return false;
}
function visibleNodes(state) {
  const f = state.focus || {};
  return (state.nodes || []).filter(n => {
    if (!state.showReplaced && hiddenByReplacement(state, n)) return false;
    if (hiddenByClub(state, n)) return false;
    if (n.type === 'goal') return n.problemId === f.problemId;
    if (n.type === 'solution') return n.problemId === f.problemId;
    if (n.type === 'plan') return !!f.solutionId && n.solutionId === f.solutionId;
    if (n.type === 'action') return !!f.planId && n.planId === f.planId;
    return true;
  });
}

/* ---------- what each card was based on ---------- */
function signature(state, node) {
  if (!node) return '';
  let parts;
  if (node.type === 'root') {
    const b = state.brief || {};
    parts = [b.industry, b.business, b.details];
  } else if (node.type === 'problem') parts = [node.title, node.summary, node.why];
  else if (node.type === 'goal') {
    parts = [node.title, node.statement, node.measure, num(node.baseline), num(node.target), node.unit, node.deadline];
    if (num(node.target) === null) parts.push(...(node.metrics || []).map(m => m.value));
  } else if (node.type === 'solution') {
    parts = [node.title, node.summary, ...(node.how || [])];
    if (node.partsMode === 'one') parts.push(...partsOf(state, node.id).filter(p => p.picked).map(p => p.title));
  } else if (node.type === 'plan') parts = [node.title, node.summary, node.style];
  else parts = [node.title, node.summary];
  return hash(parts.map(clean).join('|'));
}
function sourcesOf(state, node) {
  const out = {};
  if (node.type === 'problem' && node.parentId === 'root') out.brief = find(state, 'root');
  if (node.type === 'goal') out.problem = find(state, node.problemId);
  if (node.type === 'solution' && isRootSolution(state, node)) {
    out.problem = find(state, node.problemId);
    out.goal = goalFor(state, node.problemId);
  }
  if (node.type === 'plan') {
    out.problem = find(state, node.problemId);
    out.goal = goalFor(state, node.problemId);
    out.solution = find(state, node.solutionId);
  }
  if (node.type === 'action' && node.step) out.plan = find(state, node.planId);
  return out;
}
/** Record that this card is right for everything above it, as it stands now. */
function stamp(state, node) {
  const basis = {};
  for (const [key, src] of Object.entries(sourcesOf(state, node))) if (src) basis[key] = signature(state, src);
  if (Object.keys(basis).length) node.basis = basis;
  delete node.needsCheck;
  return node;
}
/** Names of the things above this card that changed since it was made or last checked. */
function changedAbove(state, node) {
  if (!node || node.replaced || node.abandoned) return [];
  const out = [];
  if (node.needsCheck) out.push(node.needsCheck);
  if (!node.basis) return out;
  for (const [key, src] of Object.entries(sourcesOf(state, node))) {
    if (src && node.basis[key] && node.basis[key] !== signature(state, src)) out.push(key);
  }
  return out;
}
/** After the user picks a different problem, keep the old path and mark it for a check. */
function markPathForRecheck(state, problemId) {
  if (!problemId) return;
  const goal = goalFor(state, problemId);
  const planIds = new Set();
  for (const n of state.nodes || []) {
    if (n.replaced || n.abandoned) continue;
    if ((n.type === 'goal' || n.type === 'solution' || n.type === 'plan') && n.problemId === problemId) {
      n.needsCheck = 'problem choice';
      if (n.type === 'plan') planIds.add(n.id);
    }
  }
  for (const n of state.nodes || []) {
    if (n.type !== 'action' || n.replaced || n.abandoned) continue;
    if ((goal && n.goalId === goal.id) || planIds.has(n.planId)) n.needsCheck = 'problem choice';
  }
}
function recheckList(state) {
  return visibleNodes(state).map(node => ({ node, changed: changedAbove(state, node) })).filter(x => x.changed.length);
}

/* ---------- goal and evidence ---------- */
function goalHasNumber(goal) { return !!goal && num(goal.target) !== null; }
function goalStart(goal) {
  const base = num(goal && goal.baseline);
  if (base !== null) return base;
  const first = (goal && goal.checks || [])[0];
  return first ? num(first.value) : null;
}
function numberFromResult(text) {
  const match = String(text || '').replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
}
/** When every step is done and the last step has a result with a number, record that number as the goal measurement. */
function autoMeasureIfComplete(state, planId, at) {
  const plan = find(state, planId);
  if (!plan) return null;
  const steps = stepsFor(state, planId);
  if (!steps.length || steps.some(step => step.status !== 'done')) return null;
  const last = steps[steps.length - 1];
  if (!clean(last.result)) return null;
  const value = numberFromResult(last.result);
  if (value === null) return null;
  const goal = find(state, plan.goalId) || goalFor(state, plan.problemId);
  if (!goal || !goalHasNumber(goal)) return null;
  const checks = Array.isArray(goal.checks) ? goal.checks : (goal.checks = []);
  const previous = checks[checks.length - 1];
  if (previous && previous.fromStep === last.id && previous.value === value && previous.note === clean(last.result).slice(0, 400)) return null;
  const check = { at: at || new Date().toISOString().slice(0, 10), value, note: clean(last.result).slice(0, 400), fromStep: last.id };
  checks.push(check);
  checks.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  delete goal.problemGone;
  return check;
}
function goalProgress(goal, nowMs) {
  if (!goal) return null;
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const checks = (goal.checks || []).filter(c => num(c.value) !== null);
  const last = checks[checks.length - 1] || null;
  const target = num(goal.target);
  const start = goalStart(goal);
  const due = goal.deadline ? Date.parse(goal.deadline + 'T23:59:59') : NaN;
  const overdue = Number.isFinite(due) && now > due;
  const out = { measured: !!last, start, target, latest: last ? num(last.value) : null, pct: null, overdue, status: 'unmeasured', checks: checks.length };
  if (target === null) { out.status = 'no_number'; return out; }
  if (!last) return out;
  const falling = start !== null && target < start;
  const met = start === null || start === target ? out.latest === target : (falling ? out.latest <= target : out.latest >= target);
  if (start !== null && start !== target) out.pct = Math.max(0, Math.min(100, Math.round(((out.latest - start) / (target - start)) * 100)));
  if (met) out.pct = 100;
  else if (out.pct === 100) out.pct = 99;
  out.status = met ? 'met' : (overdue ? 'short' : 'underway');
  return out;
}
/** Only a recorded result counts. Ticking a step done proves nothing. */
function planEvidence(state, planId, nowMs) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const steps = stepsFor(state, planId);
  const out = { total: steps.length, done: 0, proven: 0, partly: 0, missed: 0, stopped: 0, unproven: 0, old: 0, pct: 0 };
  for (const s of steps) {
    if (s.status === 'done') out.done += 1;
    const hasResult = !!clean(s.result);
    if (s.status === 'done' && !hasResult) out.unproven += 1;
    if (!hasResult) continue;
    const at = Date.parse(s.resultAt || s.statusUpdatedAt || '');
    if (Number.isFinite(at) && now - at > STALE_AFTER_DAYS * 86400000) out.old += 1;
    if (s.outcome === 'met') out.proven += 1;
    else if (s.outcome === 'partly') out.partly += 1;
    else if (s.outcome === 'missed') out.missed += 1;
    else if (s.outcome === 'stop') out.stopped += 1;
  }
  out.pct = out.total ? Math.round((out.proven / out.total) * 100) : 0;
  return out;
}
function goalWarnings(state, problem, goal) {
  const out = [];
  if (!problem) return out;
  const kids = (state.nodes || []).filter(n => n.type === 'problem' && n.parentId === problem.id && !n.replaced && !n.abandoned);
  if (kids.length) out.push({ key: 'has_parts', text: 'This problem has sub-problems. Picking one of them usually gives a sharper goal.' });
  else if (!problem.rootCause) out.push({ key: 'not_root', text: 'This problem is not marked as a root cause yet. If it can still be broken down, do that first.' });
  if (!clean(problem.proof)) out.push({ key: 'no_proof', text: 'There is no proof yet that this problem is real. Add one thing you saw, counted or were told.' });
  if (goal) {
    if (!goalHasNumber(goal)) out.push({ key: 'no_target', text: 'The goal has no target number, so you cannot tell when it is reached.' });
    else if (num(goal.baseline) === null) out.push({ key: 'no_baseline', text: 'Today’s number is missing. Your first measurement will be used as the start.' });
    if (!goal.deadline) out.push({ key: 'no_deadline', text: 'The goal has no date.' });
    if (goal.closesProblem === 'partly' || goal.closesProblem === 'unsure') out.push({ key: 'not_closing', text: 'You said the problem may still be there after the goal is reached. The goal may be aimed at the wrong thing.' });
  }
  return out;
}
function withUnit(value, unit) {
  const v = num(value);
  if (v === null) return '';
  const u = clean(unit);
  if (/^[$£€₹]$/.test(u)) return u + v.toLocaleString('en-US');
  if (u === '%') return v + '%';
  return v.toLocaleString('en-US') + (u ? ' ' + u : '');
}
function goalLine(goal) {
  if (!goal) return '';
  if (!goalHasNumber(goal)) return clean((goal.metrics && goal.metrics[0] && goal.metrics[0].value) || goal.title);
  const base = num(goal.baseline);
  return (base === null ? '' : withUnit(base, '') + ' → ') + withUnit(goal.target, goal.unit);
}
/** Keeps the old Outcome / Horizon / Proof list filled for memory, prompts and older clients. */
function metricsFromGoal(goal) {
  const out = [];
  if (goalHasNumber(goal)) out.push({ label: 'Outcome', value: (clean(goal.measure) + ': ' + goalLine(goal)).slice(0, 100) });
  if (goal.deadline) out.push({ label: 'Horizon', value: 'by ' + goal.deadline });
  if (clean(goal.howMeasured)) out.push({ label: 'Proof', value: clean(goal.howMeasured).slice(0, 100) });
  return out.length ? out : (goal.metrics || []);
}

/* ---------- closing the loop ---------- */
/** Go back one level at a time: plan, solution, goal, problem. */
function goBackTo(state) {
  const f = state.focus || {};
  const open = n => !n.abandoned && !n.replaced;
  if (f.solutionId && plansFor(state, f.solutionId).some(p => open(p) && p.id !== f.planId)) return 'plan';
  if (f.problemId && solutionsFor(state, f.problemId).some(s => open(s) && s.id !== f.solutionId)) return 'solution';
  const goal = goalFor(state, f.problemId);
  if (goal && goal.closesProblem !== 'yes') return 'goal';
  return 'problem';
}
/** Everything already dropped for this problem, so new ideas do not repeat it. */
function lessons(state, problemId) {
  return (state.nodes || [])
    .filter(n => n.abandoned && clean(n.abandonReason) && (n.problemId === problemId || n.id === problemId))
    .map(n => ({ type: n.type, title: n.title, reason: clean(n.abandonReason).slice(0, 300) }))
    .slice(-8);
}
function drop(state, node, reason) {
  node.abandoned = true;
  node.abandonedAt = new Date().toISOString();
  node.abandonReason = clean(reason).slice(0, 500);
  const f = state.focus || (state.focus = {});
  if (node.type === 'problem' && f.problemId === node.id) state.focus = { problemId: null, goalId: null, solutionId: null, planId: null };
  if (node.type === 'solution' && f.solutionId === node.id) {
    const goal = goalFor(state, node.problemId);
    if (goal && goal.solutionId === node.id) goal.solutionId = null;
    f.solutionId = null; f.planId = null;
  }
  if (node.type === 'plan' && f.planId === node.id) {
    const sol = find(state, node.solutionId);
    if (sol && sol.planId === node.id) sol.planId = null;
    f.planId = null;
  }
}
function restore(node) {
  delete node.abandoned; delete node.abandonedAt; delete node.abandonReason;
  delete node.replaced; delete node.replacedAt;
}
/** Set aside, never delete: steps and results stay attached to the old card. */
function setAside(state, nodes) {
  const at = new Date().toISOString();
  const f = state.focus || (state.focus = {});
  for (const n of nodes) {
    n.replaced = true;
    n.replacedAt = at;
    if (n.type === 'solution') {
      const goal = goalFor(state, n.problemId);
      if (goal && goal.solutionId === n.id) goal.solutionId = null;
      if (f.solutionId === n.id) { f.solutionId = null; f.planId = null; }
    }
    if (n.type === 'plan') {
      const sol = find(state, n.solutionId);
      if (sol && sol.planId === n.id) sol.planId = null;
      if (f.planId === n.id) f.planId = null;
    }
  }
}
function focusOn(state, problemId) {
  const goal = goalFor(state, problemId);
  const usable = n => n && !n.abandoned && !n.replaced ? n : null;
  const sol = goal ? usable(find(state, goal.solutionId)) : null;
  const plan = sol ? usable(find(state, sol.planId)) : null;
  state.focus = { problemId, goalId: goal ? goal.id : null, solutionId: sol ? sol.id : null, planId: plan ? plan.id : null };
  return state.focus;
}
function pickSolution(state, solution) {
  const goal = goalFor(state, solution.problemId);
  restore(solution);
  if (goal) goal.solutionId = solution.id;
  return focusOn(state, solution.problemId);
}
function pickPlan(state, plan) {
  const sol = find(state, plan.solutionId);
  restore(plan);
  if (sol) { sol.planId = plan.id; return pickSolution(state, sol); }
  return state.focus;
}

/* ---------- older saved briefs ---------- */
function uniqueId(state, base) {
  let id = base, i = 2;
  while (find(state, id)) { id = base + '-' + i; i += 1; }
  return id;
}
function upgrade(state, opts) {
  if (!state || !Array.isArray(state.nodes)) return state;
  const demo = !!(opts && opts.demo);
  const f = state.focus = Object.assign({ problemId: null, goalId: null, solutionId: null, planId: null }, state.focus || {});
  const nodes = state.nodes;
  for (const g of nodes.filter(n => n.type === 'goal')) {
    const sol = find(state, g.solutionId);
    if (!g.problemId && sol) g.problemId = sol.problemId;
    if (!g.problemId && f.goalId === g.id) g.problemId = f.problemId;
    if (g.problemId) g.parentId = g.problemId;
    if (!Array.isArray(g.checks)) g.checks = [];
    // Older versions kept one plan straight under the goal. Give it a plan card per solution.
    const loose = nodes.filter(n => n.type === 'action' && n.goalId === g.id && !n.planId);
    const groups = new Map();
    for (const a of loose) {
      const key = a.solutionId || g.planSolutionId || g.solutionId || (f.goalId === g.id ? f.solutionId : null);
      if (!key || !find(state, key)) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(a);
    }
    // Sub-steps carry no solutionId of their own; they follow their parent step.
    for (const [solId, list] of groups) {
      const s = find(state, solId);
      const plan = {
        id: uniqueId(state, solId + '-plan-1'), type: 'plan', parentId: solId, solutionId: solId, problemId: g.problemId, goalId: g.id,
        order: 1, style: 'direct', title: 'First plan', summary: 'The plan this brief already had for “' + clean(s.title) + '”.', source: list[0].source
      };
      nodes.push(plan);
      s.planId = s.planId || plan.id;
      for (const a of list) { a.planId = plan.id; a.solutionId = solId; if (a.step) a.parentId = plan.id; }
      if (f.goalId === g.id && f.solutionId === solId) f.planId = plan.id;
    }
    for (const a of loose) {
      const parent = find(state, a.parentId);
      if (parent && parent.type === 'action' && parent.planId) { a.planId = parent.planId; a.solutionId = parent.solutionId; }
    }
  }
  for (const n of nodes) {
    if (n.type === 'action') {
      delete n.connected;
      if (n.result === FAKE_RESULT) n.result = '';
    }
    if (!n.source && !demo && ['problem', 'solution', 'action', 'plan'].includes(n.type)) n.source = 'sample';
    if (!n.basis && n.type !== 'root') stamp(state, n);
  }
  return state;
}

/* ---------- what is sent to the model ---------- */
const INFO_KEYS = ['why', 'principle', 'evidence', 'proof', 'statement', 'effort', 'fit', 'tool', 'owner', 'cost', 'duration', 'risk', 'assumption', 'measure', 'unit', 'deadline', 'howMeasured'];
function nodeInfo(node, state) {
  if (!node) return { title: 'Unknown', summary: '' };
  const out = { type: node.type, title: node.title, summary: node.summary || '' };
  for (const key of INFO_KEYS) if (node[key]) out[key] = node[key];
  if (KINDS[node.kind]) out.kind = KINDS[node.kind];
  if (STYLES[node.style]) out.style = STYLES[node.style];
  for (const key of ['baseline', 'target', 'score']) if (num(node[key]) !== null) out[key] = num(node[key]);
  for (const key of ['badges', 'how', 'fitWhy', 'metrics']) if (Array.isArray(node[key]) && node[key].length) out[key] = node[key].slice(0, 6);
  if (state && node.type === 'solution') {
    const parts = partsOf(state, node.id).filter(p => !p.abandoned);
    const used = node.partsMode === 'one' ? parts.filter(p => p.picked) : parts;
    if (used.length) out.parts = used.map(p => p.title + ': ' + (p.summary || '')).slice(0, 6);
  }
  return out;
}

root.FlowModel = {
  KINDS, REACH, STYLES, OUTCOMES, STALE_AFTER_DAYS,
  find, num, unseenProblems, nextRootProblemNumber, clubProblems, unclubProblems, clubMembers, droppedBranch, goalFor, isRootSolution, solutionsFor, plansFor, stepsFor, partsOf, visibleNodes,
  signature, stamp, changedAbove, recheckList, markPathForRecheck,
  goalHasNumber, goalStart, goalProgress, planEvidence, goalWarnings, goalLine, withUnit, metricsFromGoal, numberFromResult, autoMeasureIfComplete,
  goBackTo, lessons, drop, restore, setAside, focusOn, pickSolution, pickPlan, upgrade, nodeInfo
};
})(globalThis);
