import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import '../assets/flow-model.js';

const M = globalThis.FlowModel;

function now() { return Date.now(); }
function safeJson(value, fallback = null) {
  try { return JSON.parse(value); } catch { return fallback; }
}
function str(value, max = 4000) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/**
 * Local memory store for First Principle Flow.
 * Single SQLite file: snapshots + append-only events + evidence + playbooks + profile + model runs.
 */
export function createMemoryStore({ dataDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'flow.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS cases (
      id TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      title TEXT,
      industry TEXT,
      business TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      outcome TEXT,
      goal_title TEXT,
      node_count INTEGER NOT NULL DEFAULT 0,
      state_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      case_id TEXT NOT NULL,
      at INTEGER NOT NULL,
      type TEXT NOT NULL,
      node_id TEXT,
      payload_json TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_events_case ON events(case_id, at);
    CREATE TABLE IF NOT EXISTS evidence (
      id TEXT PRIMARY KEY,
      case_id TEXT NOT NULL,
      node_id TEXT,
      action_title TEXT,
      text TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'user',
      recorded_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_evidence_case ON evidence(case_id, recorded_at);
    CREATE TABLE IF NOT EXISTS playbooks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      segment TEXT,
      problem_pattern TEXT,
      solution_pattern TEXT,
      steps_json TEXT,
      signals_json TEXT,
      falsifiers_json TEXT,
      status TEXT NOT NULL DEFAULT 'candidate',
      evidence_count INTEGER NOT NULL DEFAULT 0,
      success_count INTEGER NOT NULL DEFAULT 0,
      source_case_id TEXT,
      last_used_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS profile (
      key TEXT PRIMARY KEY,
      value_json TEXT,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS model_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      case_id TEXT,
      role TEXT,
      provider TEXT,
      model TEXT,
      latency_ms INTEGER,
      prompt_tokens INTEGER,
      completion_tokens INTEGER,
      validation_retries INTEGER NOT NULL DEFAULT 0,
      ok INTEGER NOT NULL DEFAULT 1,
      error TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_model_runs_at ON model_runs(created_at);
  `);

  const stmts = {
    getCase: db.prepare('SELECT * FROM cases WHERE id = ?'),
    upsertCase: db.prepare(`
      INSERT INTO cases (id, created_at, updated_at, title, industry, business, status, outcome, goal_title, node_count, state_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        updated_at = excluded.updated_at, title = excluded.title, industry = excluded.industry,
        business = excluded.business, status = excluded.status, goal_title = excluded.goal_title,
        node_count = excluded.node_count, state_json = excluded.state_json
    `),
    updateCaseStatus: db.prepare('UPDATE cases SET status = ?, outcome = ?, updated_at = ? WHERE id = ?'),
    listCases: db.prepare(`
      SELECT id, created_at, updated_at, title, industry, business, status, outcome, goal_title, node_count
      FROM cases ORDER BY updated_at DESC LIMIT ?
    `),
    insertEvent: db.prepare('INSERT INTO events (case_id, at, type, node_id, payload_json) VALUES (?, ?, ?, ?, ?)'),
    getEvents: db.prepare('SELECT id, at, type, node_id, payload_json FROM events WHERE case_id = ? ORDER BY id DESC LIMIT ?'),
    insertEvidence: db.prepare('INSERT INTO evidence (id, case_id, node_id, action_title, text, source, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    evidenceForCase: db.prepare('SELECT * FROM evidence WHERE case_id = ? ORDER BY recorded_at DESC'),
    recentEvidence: db.prepare('SELECT * FROM evidence ORDER BY recorded_at DESC LIMIT ?'),
    countEvidence: db.prepare('SELECT COUNT(*) AS n FROM evidence'),
    insertPlaybook: db.prepare(`
      INSERT INTO playbooks (id, title, segment, problem_pattern, solution_pattern, steps_json, signals_json, falsifiers_json,
        status, evidence_count, success_count, source_case_id, last_used_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
    `),
    updatePlaybook: db.prepare(`
      UPDATE playbooks SET title = ?, segment = ?, problem_pattern = ?, solution_pattern = ?, steps_json = ?, signals_json = ?,
        falsifiers_json = ?, status = ?, evidence_count = ?, success_count = ?, updated_at = ? WHERE id = ?
    `),
    getPlaybook: db.prepare('SELECT * FROM playbooks WHERE id = ?'),
    getPlaybookByCase: db.prepare('SELECT * FROM playbooks WHERE source_case_id = ? ORDER BY updated_at DESC LIMIT 1'),
    listPlaybooks: db.prepare('SELECT * FROM playbooks ORDER BY updated_at DESC LIMIT ?'),
    setPlaybookStatus: db.prepare('UPDATE playbooks SET status = ?, updated_at = ? WHERE id = ?'),
    deletePlaybook: db.prepare('DELETE FROM playbooks WHERE id = ?'),
    setProfile: db.prepare(`
      INSERT INTO profile (key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
    `),
    getProfile: db.prepare('SELECT key, value_json, updated_at FROM profile ORDER BY key'),
    insertModelRun: db.prepare(`
      INSERT INTO model_runs (case_id, role, provider, model, latency_ms, prompt_tokens, completion_tokens, validation_retries, ok, error, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    modelStats: db.prepare(`
      SELECT provider, model, role, COUNT(*) AS runs, AVG(latency_ms) AS avg_ms,
             SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS failures,
             AVG(validation_retries) AS avg_retries
      FROM model_runs GROUP BY provider, model, role ORDER BY runs DESC LIMIT 40
    `),
    countCases: db.prepare('SELECT COUNT(*) AS n FROM cases'),
    countPlaybooks: db.prepare('SELECT COUNT(*) AS n FROM playbooks'),
    countValidated: db.prepare("SELECT COUNT(*) AS n FROM playbooks WHERE status = 'validated'"),
    countModelRuns: db.prepare('SELECT COUNT(*) AS n FROM model_runs')
  };

  function addEvent(caseId, type, nodeId, payload) {
    stmts.insertEvent.run(caseId, now(), type, nodeId || null, JSON.stringify(payload || {}));
  }

  function parseEvents(rows) {
    return rows.map(row => ({
      id: row.id, at: row.at, type: row.type, nodeId: row.node_id || null,
      payload: safeJson(row.payload_json, {})
    }));
  }

  function deriveCaseSummary(state) {
    const brief = state && state.brief ? state.brief : {};
    const nodes = Array.isArray(state && state.nodes) ? state.nodes : [];
    const focus = state && state.focus ? state.focus : {};
    const goal = nodes.find(n => n.id === focus.goalId) || null;
    return {
      title: str(brief.industry || 'Untitled brief', 120),
      industry: str(brief.industry, 160),
      business: str(brief.business, 500),
      status: 'active',
      outcome: goal ? str(goal.title, 160) : '',
      goalTitle: goal ? str(goal.title, 160) : '',
      nodeCount: nodes.length
    };
  }

  function diffState(prev, next) {
    const events = [];
    const evidence = [];
    if (!prev) {
      events.push({ type: 'case.created', nodeId: null, payload: { title: deriveCaseSummary(next).title, nodeCount: (next.nodes || []).length } });
      return { events, evidence };
    }
    const prevNodes = new Map((prev.nodes || []).map(n => [n.id, n]));
    const nextNodes = new Map((next.nodes || []).map(n => [n.id, n]));
    const prevFocus = prev.focus || {};
    const nextFocus = next.focus || {};

    for (const node of next.nodes || []) {
      if (!prevNodes.has(node.id)) {
        const kind = node.type || 'node';
        const eventType = node.parentId && prevNodes.has(node.parentId) ? 'node.added' : (kind === 'problem' ? 'problem.surfaced' : 'node.added');
        events.push({ type: eventType, nodeId: node.id, payload: {
          nodeType: kind, title: str(node.title, 200), parentId: node.parentId || null
        }});
      }
    }
    for (const [id, oldNode] of prevNodes.entries()) {
      const newNode = nextNodes.get(id);
      if (!newNode) {
        events.push({ type: 'node.removed', nodeId: id, payload: { title: str(oldNode.title, 200) } });
        continue;
      }
      if (oldNode.status !== newNode.status) {
        events.push({ type: 'action.status', nodeId: id, payload: {
          title: str(newNode.title, 200), from: oldNode.status || null, to: newNode.status || null
        }});
      }
      if (!oldNode.abandoned && newNode.abandoned) {
        events.push({ type: 'path.dropped', nodeId: id, payload: { nodeType: newNode.type, title: str(newNode.title, 200), reason: str(newNode.abandonReason, 500) } });
      }
      const oldChecks = Array.isArray(oldNode.checks) ? oldNode.checks.length : 0;
      for (const check of (Array.isArray(newNode.checks) ? newNode.checks : []).slice(oldChecks)) {
        const line = str(newNode.measure || newNode.title, 200) + ': ' + check.value + (newNode.unit ? ' ' + newNode.unit : '') + ' on ' + check.at + (check.note ? ' — ' + str(check.note, 500) : '');
        events.push({ type: 'goal.measured', nodeId: id, payload: { title: str(newNode.title, 200), value: check.value, at: check.at } });
        evidence.push({ id: 'ev-' + randomUUID(), caseId: null, nodeId: id, actionTitle: 'Goal measured: ' + str(newNode.title, 200), text: line, source: 'user' });
      }
      const oldResult = str(oldNode.result, 8000).trim();
      const newResult = str(newNode.result, 8000).trim();
      if (newResult && newResult !== oldResult) {
        events.push({ type: 'evidence.recorded', nodeId: id, payload: {
          title: str(newNode.title, 200), text: newResult
        }});
        evidence.push({
          id: 'ev-' + randomUUID(), caseId: null, nodeId: id,
          actionTitle: str(newNode.title, 240), text: newResult, source: 'user'
        });
      }
    }
    if (prevFocus.problemId !== nextFocus.problemId) {
      const node = nextNodes.get(nextFocus.problemId);
      events.push({ type: 'problem.focused', nodeId: nextFocus.problemId || null, payload: {
        title: node ? str(node.title, 200) : null,
        previousTitle: (() => { const p = prevNodes.get(prevFocus.problemId); return p ? str(p.title, 200) : null; })()
      }});
    }
    if (prevFocus.solutionId !== nextFocus.solutionId) {
      const node = nextNodes.get(nextFocus.solutionId);
      events.push({ type: 'solution.chosen', nodeId: nextFocus.solutionId || null, payload: { title: node ? str(node.title, 200) : null } });
    }
    if (prevFocus.goalId !== nextFocus.goalId) {
      const node = nextNodes.get(nextFocus.goalId);
      events.push({ type: 'goal.set', nodeId: nextFocus.goalId || null, payload: { title: node ? str(node.title, 200) : null } });
    }
    return { events, evidence };
  }

  function syncCase({ caseId, state }) {
    if (!state || typeof state !== 'object' || !Array.isArray(state.nodes)) {
      throw new Error('A flow state with nodes is required.');
    }
    let id = typeof caseId === 'string' && /^[a-zA-Z0-9_.:-]{1,100}$/.test(caseId) ? caseId : '';
    if (!id) {
      // Deterministic-ish id derived from the brief so repeated demo syncs do not create new cases.
      const seed = (state.brief && state.brief.industry ? state.brief.industry : 'untitled').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
      id = 'case-' + seed + '-' + randomUUID().slice(0, 8);
    }
    const existing = stmts.getCase.get(id);
    const prev = existing ? safeJson(existing.state_json, null) : null;
    const nextJson = JSON.stringify(state);
    if (nextJson.length > 600_000) throw new Error('Flow state is too large to store.');
    const summary = deriveCaseSummary(state);
    const createdAt = existing ? existing.created_at : now();
    stmts.upsertCase.run(
      id, createdAt, now(), summary.title, summary.industry, summary.business,
      existing ? existing.status : 'active', existing ? existing.outcome : summary.outcome,
      summary.goalTitle, summary.nodeCount, nextJson
    );
    if (!prev) {
      const { events } = diffState(null, state);
      for (const ev of events) addEvent(id, ev.type, ev.nodeId, ev.payload);
      return { id, created: true, events: events.length, evidence: 0 };
    }
    if (prev === nextJson) return { id, created: false, events: 0, evidence: 0 };
    const { events, evidence } = diffState(prev, state);
    for (const ev of events) addEvent(id, ev.type, ev.nodeId, ev.payload);
    for (const ev of evidence) {
      stmts.insertEvidence.run(ev.id, id, ev.nodeId, ev.actionTitle, ev.text, ev.source, now());
    }
    return { id, created: false, events: events.length, evidence: evidence.length };
  }

  function listCases(limit = 20) {
    const n = Math.max(1, Math.min(100, Number(limit) || 20));
    return stmts.listCases.all(n).map(row => ({
      id: row.id, createdAt: row.created_at, updatedAt: row.updated_at,
      title: row.title, industry: row.industry, business: row.business, status: row.status,
      outcome: row.outcome, goalTitle: row.goal_title, nodeCount: row.node_count
    }));
  }

  function getCase(id) {
    const row = stmts.getCase.get(String(id || ''));
    if (!row) return null;
    return {
      id: row.id, createdAt: row.created_at, updatedAt: row.updated_at, title: row.title,
      industry: row.industry, business: row.business, status: row.status, outcome: row.outcome,
      goalTitle: row.goal_title, nodeCount: row.node_count,
      state: safeJson(row.state_json, null)
    };
  }

  function getCaseEvents(id, limit = 60) {
    return parseEvents(stmts.getEvents.all(String(id || ''), Math.max(1, Math.min(200, Number(limit) || 60))));
  }

  function evidenceForCase(id) {
    return stmts.evidenceForCase.all(String(id || '')).map(row => ({
      id: row.id, caseId: row.case_id, nodeId: row.node_id, actionTitle: row.action_title,
      text: row.text, source: row.source, recordedAt: row.recorded_at
    }));
  }

  function addEvidence({ caseId, nodeId, actionTitle, text, source = 'user' }) {
    const clean = str(text, 8000).trim();
    if (!clean) throw new Error('Evidence text is required.');
    const id = 'ev-' + randomUUID();
    const at = now();
    stmts.insertEvidence.run(id, str(caseId, 100), str(nodeId, 100), str(actionTitle, 240), clean, str(source, 40), at);
    if (caseId) addEvent(caseId, 'evidence.recorded', nodeId || null, { title: str(actionTitle, 200), text: clean });
    return { id, caseId, nodeId, actionTitle, text: clean, source, recordedAt: at };
  }

  function playbookFromRow(row) {
    if (!row) return null;
    return {
      id: row.id, title: row.title, segment: row.segment, problemPattern: row.problem_pattern,
      solutionPattern: row.solution_pattern, steps: safeJson(row.steps_json, []),
      signals: safeJson(row.signals_json, []), falsifiers: safeJson(row.falsifiers_json, []),
      status: row.status, evidenceCount: row.evidence_count, successCount: row.success_count,
      sourceCaseId: row.source_case_id, lastUsedAt: row.last_used_at,
      createdAt: row.created_at, updatedAt: row.updated_at
    };
  }

  function closeoutCase(caseId, { outcome, success, status = 'candidate' } = {}) {
    const row = stmts.getCase.get(String(caseId || ''));
    if (!row) return null;
    const state = safeJson(row.state_json, null);
    if (!state) return null;
    const nodes = state.nodes || [];
    const focus = state.focus || {};
    const byId = new Map(nodes.map(n => [n.id, n]));
    const problem = byId.get(focus.problemId) || nodes.find(n => n.type === 'problem') || null;
    const solution = byId.get(focus.solutionId) || null;
    const goal = byId.get(focus.goalId) || null;
    const actions = nodes.filter(n => n.type === 'action' && n.step && (focus.planId ? n.planId === focus.planId : n.goalId === focus.goalId)).sort((a, b) => a.step - b.step);
    const steps = actions.map(a => ({
      step: a.step, title: str(a.title, 200), summary: str(a.summary, 300),
      status: a.status || 'todo', expected: str(a.expected, 260), outcome: str(a.outcome, 20), result: str(a.result, 400), tool: str(a.tool, 80), owner: str(a.owner, 80)
    }));
    const withResults = actions.filter(a => str(a.result, 1000).trim());
    const likely = goal && Array.isArray(goal.scenarios) ? goal.scenarios.find(s => s.key === 'likely') : null;
    const worst = goal && Array.isArray(goal.scenarios) ? goal.scenarios.find(s => s.key === 'worst') : null;
    const signals = likely && likely.signals ? likely.signals.slice()
      : actions.filter(a => a.outcome === 'met' && a.expected).map(a => str(a.expected, 260));
    const falsifiers = (worst && worst.must ? worst.must.slice() : actions.filter(a => a.stopIf).map(a => str(a.stopIf, 260)))
      .concat(M.lessons(state, focus.problemId).map(l => 'Dropped “' + str(l.title, 120) + '”: ' + l.reason));
    const reached = goal ? M.goalProgress(goal) : null;
    if (success === undefined && reached && reached.status === 'met' && goal.problemGone !== 'no') success = true;
    if (!outcome && reached && reached.measured) outcome = str(goal.title, 160) + ' — measured ' + M.withUnit(reached.latest, goal.unit) + ' against a target of ' + M.withUnit(reached.target, goal.unit);
    const titleParts = [];
    if (state.brief && state.brief.industry) titleParts.push(str(state.brief.industry, 60));
    if (solution) titleParts.push(str(solution.title, 60));
    const title = (titleParts.join(': ') || 'Candidate playbook').slice(0, 120);
    const pbId = 'pb-' + randomUUID().slice(0, 8);
    const prev = stmts.getPlaybookByCase.get(String(caseId));
    const pbStatus = ['candidate', 'validated', 'archived'].includes(status) ? status : 'candidate';
    const successCount = success === true ? 1 : (prev ? prev.success_count : 0);
    const finalOutcome = str(outcome || row.outcome || (goal ? goal.title : ''), 400);
    const at = now();
    let id;
    if (prev) {
      id = prev.id;
      stmts.updatePlaybook.run(
        title, str(row.industry || (state.brief && state.brief.industry) || '', 120),
        problem ? (str(problem.title, 220) + (problem.summary ? ' — ' + str(problem.summary, 400) : '')) : '',
        solution ? (str(solution.title, 220) + (solution.summary ? ' — ' + str(solution.summary, 400) : '')) : '',
        JSON.stringify(steps), JSON.stringify(signals),
        JSON.stringify(falsifiers),
        pbStatus, withResults.length, successCount, at, id
      );
    } else {
      id = pbId;
      stmts.insertPlaybook.run(
        id, title, str(row.industry || (state.brief && state.brief.industry) || '', 120),
        problem ? (str(problem.title, 220) + (problem.summary ? ' — ' + str(problem.summary, 400) : '')) : '',
        solution ? (str(solution.title, 220) + (solution.summary ? ' — ' + str(solution.summary, 400) : '')) : '',
        JSON.stringify(steps), JSON.stringify(signals),
        JSON.stringify(falsifiers),
        pbStatus, withResults.length, successCount, String(caseId), at, at
      );
    }
    stmts.updateCaseStatus.run('reviewed', finalOutcome, at, String(caseId));
    addEvent(caseId, 'case.closed', null, { outcome: finalOutcome, playbookId: id, status: pbStatus });
    return playbookFromRow(stmts.getPlaybook.get(id));
  }

  function listPlaybooks(limit = 20) {
    return stmts.listPlaybooks.all(Math.max(1, Math.min(100, Number(limit) || 20))).map(playbookFromRow);
  }
  function setPlaybookStatus(id, status) {
    if (!['candidate', 'validated', 'archived'].includes(status)) throw new Error('Unknown playbook status.');
    stmts.setPlaybookStatus.run(status, now(), String(id || ''));
    return playbookFromRow(stmts.getPlaybook.get(String(id || '')));
  }
  function deletePlaybook(id) {
    const row = stmts.getPlaybook.get(String(id || ''));
    if (!row) return false;
    stmts.deletePlaybook.run(String(id));
    return true;
  }

  function getProfile() {
    const out = {};
    for (const row of stmts.getProfile.all()) out[row.key] = safeJson(row.value_json, null);
    return out;
  }
  function setProfile(key, value) {
    const cleanKey = str(key, 60).replace(/[^a-zA-Z0-9_.-]/g, '');
    if (!cleanKey) throw new Error('Profile key is required.');
    const json = JSON.stringify(value);
    if (json.length > 4000) throw new Error('Profile value is too large.');
    stmts.setProfile.run(cleanKey, json, now());
    return getProfile();
  }
  function replaceProfile(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('Profile must be an object.');
    for (const [k, v] of Object.entries(obj)) {
      const cleanKey = str(k, 60).replace(/[^a-zA-Z0-9_.-]/g, '');
      if (!cleanKey) continue;
      const json = JSON.stringify(v);
      if (json.length > 4000) throw new Error('Profile value is too large.');
      stmts.setProfile.run(cleanKey, json, now());
    }
    return getProfile();
  }

  function recordModelRun(run) {
    stmts.insertModelRun.run(
      str(run.caseId, 100) || null, str(run.role, 40) || null, str(run.provider, 40) || null, str(run.model, 120) || null,
      Number(run.latencyMs) || null, Number(run.promptTokens) || null, Number(run.completionTokens) || null,
      Number(run.validationRetries) || 0, run.ok === false ? 0 : 1, str(run.error, 300) || null, now()
    );
  }
  function modelStats() {
    return stmts.modelStats.all().map(row => ({
      provider: row.provider, model: row.model, role: row.role, runs: row.runs,
      avgMs: row.avg_ms ? Math.round(row.avg_ms) : null, failures: row.failures || 0,
      avgRetries: row.avg_retries != null ? Number(row.avg_retries.toFixed ? row.avg_retries.toFixed(2) : row.avg_retries) : null
    }));
  }

  function tokenize(value) {
    return String(value || '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2);
  }

  function retrieveMemory({ industry, caseId, limitCases = 3, limitPlaybooks = 3 } = {}) {
    const profile = getProfile();
    const tokens = new Set(tokenize(industry));
    const scoredCases = listCases(80)
      .filter(c => c.id !== caseId)
      .map(c => {
        const hay = tokenize([c.industry, c.business, c.title, c.goalTitle, c.outcome].join(' '));
        let score = 0;
        for (const t of hay) if (tokens.has(t)) score += 1;
        return { c, score };
      })
      .sort((a, b) => (b.score - a.score) || (b.c.updatedAt - a.c.updatedAt))
      .slice(0, Math.max(0, limitCases))
      .map(({ c, score }) => {
        const full = getCase(c.id);
        const state = (full && full.state) || {};
        const focus = state.focus || {};
        const nodes = Array.isArray(state.nodes) ? state.nodes : [];
        const byId = new Map(nodes.map(n => [n.id, n]));
        const problem = byId.get(focus.problemId) || null;
        const solution = byId.get(focus.solutionId) || null;
        const goal = byId.get(focus.goalId) || null;
        return {
          id: c.id, title: c.title, industry: c.industry, status: c.status, outcome: c.outcome,
          goal: goal ? goal.title : c.goalTitle,
          problem: problem ? problem.title : '',
          solution: solution ? solution.title : '',
          updatedAt: c.updatedAt, score
        };
      });
    const scoredPlaybooks = listPlaybooks(80)
      .filter(p => p.sourceCaseId !== caseId)
      .map(p => {
        const hay = tokenize([p.title, p.segment, p.problemPattern, p.solutionPattern].join(' '));
        let score = 0;
        for (const t of hay) if (tokens.has(t)) score += 1;
        if (p.status === 'validated') score += 0.5;
        if (p.status === 'archived') score -= 5;
        return { p, score };
      })
      .sort((a, b) => (b.score - a.score) || (b.p.updatedAt - a.p.updatedAt))
      .slice(0, Math.max(0, limitPlaybooks))
      .map(({ p, score }) => Object.assign({}, p, { score }));
    const lines = [];
    const profileKeys = Object.keys(profile);
    if (profileKeys.length) {
      lines.push('OPERATOR PROFILE: ' + profileKeys.map(k => k + ': ' + String(typeof profile[k] === 'string' ? profile[k] : JSON.stringify(profile[k])).slice(0, 220)).join(' · '));
    }
    if (scoredCases.length) {
      lines.push('RELEVANT PRIOR CASES:');
      for (const c of scoredCases) {
        lines.push('- [' + c.id + '] ' + c.title +
          (c.industry ? ' (' + c.industry + ')' : '') +
          (c.problem ? ' · problem: ' + c.problem : '') +
          (c.solution ? ' · solution: ' + c.solution : '') +
          (c.outcome ? ' · outcome: ' + c.outcome : '') +
          ' · status: ' + c.status);
      }
    }
    if (scoredPlaybooks.length) {
      lines.push('RELEVANT PLAYBOOKS:');
      for (const p of scoredPlaybooks) {
        lines.push('- [' + p.id + '] ' + p.title + ' (' + p.status + ', evidence ' + p.evidenceCount + ', wins ' + p.successCount + ')');
        if (p.problemPattern) lines.push('  problem: ' + String(p.problemPattern).slice(0, 280));
        if (p.solutionPattern) lines.push('  solution: ' + String(p.solutionPattern).slice(0, 280));
        if (Array.isArray(p.steps) && p.steps.length) {
          lines.push('  steps: ' + p.steps.slice(0, 4).map(s => (s && s.title) || '').filter(Boolean).join(' -> ').slice(0, 320));
        }
        if (Array.isArray(p.signals) && p.signals.length) {
          lines.push('  signals: ' + p.signals.slice(0, 3).join('; ').slice(0, 260));
        }
        if (Array.isArray(p.falsifiers) && p.falsifiers.length) {
          lines.push('  warning signs and dropped paths: ' + p.falsifiers.slice(-4).join('; ').slice(0, 400));
        }
      }
    }
    const summary = lines.join('\n').slice(0, 4500);
    return {
      profile, cases: scoredCases, playbooks: scoredPlaybooks, summary,
      used: { cases: scoredCases.map(c => c.id), playbooks: scoredPlaybooks.map(p => p.id), profileKeys }
    };
  }

  function memorySummary() {
    const counts = {
      cases: stmts.countCases.get().n,
      playbooks: stmts.countPlaybooks.get().n,
      validated: stmts.countValidated.get().n,
      evidence: stmts.countEvidence.get().n,
      modelRuns: stmts.countModelRuns.get().n
    };
    return {
      counts,
      profile: getProfile(),
      cases: listCases(8),
      playbooks: listPlaybooks(12),
      recentEvidence: stmts.recentEvidence.all(12).map(row => ({
        id: row.id, caseId: row.case_id, nodeId: row.node_id, actionTitle: row.action_title,
        text: row.text, source: row.source, recordedAt: row.recorded_at
      })),
      modelStats: modelStats()
    };
  }

  return {
    syncCase, listCases, getCase, getCaseEvents, evidenceForCase, addEvidence,
    closeoutCase, listPlaybooks, setPlaybookStatus, deletePlaybook,
    getProfile, setProfile, replaceProfile,
    recordModelRun, modelStats, memorySummary, retrieveMemory,
    close: () => { try { db.close(); } catch { /* ignore */ } }
  };
}
