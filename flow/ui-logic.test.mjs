import test from 'node:test';
import assert from 'node:assert/strict';
import '../assets/flow-model.js';

const M = globalThis.FlowModel;

function sample() {
  const state = {
    brief: { industry: 'Solar', business: 'Leads', details: '' },
    focus: { problemId: 'p1', goalId: 'g1', solutionId: 's1', planId: 'pl1' },
    nodes: [
      { id: 'root', type: 'root' },
      { id: 'p1', type: 'problem', parentId: 'root', title: 'Slow replies', order: 1 },
      { id: 'p2', type: 'problem', parentId: 'root', title: 'Bad leads', order: 2 },
      { id: 'g1', type: 'goal', parentId: 'p1', problemId: 'p1', solutionId: 's1', title: 'Fast replies', baseline: 40, target: 10, unit: 'minutes', deadline: '2026-12-31', closesProblem: 'yes', checks: [] },
      { id: 's1', type: 'solution', parentId: 'p1', problemId: 'p1', title: 'Auto reply', planId: 'pl1', order: 1 },
      { id: 's2', type: 'solution', parentId: 'p1', problemId: 'p1', title: 'Hire', order: 2 },
      { id: 'pl1', type: 'plan', parentId: 's1', solutionId: 's1', problemId: 'p1', goalId: 'g1', title: 'Cheap', style: 'cheapest', order: 1 },
      { id: 'pl2', type: 'plan', parentId: 's1', solutionId: 's1', problemId: 'p1', goalId: 'g1', title: 'Fast', style: 'fastest', order: 2 },
      { id: 'a1', type: 'action', parentId: 'pl1', planId: 'pl1', solutionId: 's1', goalId: 'g1', step: 1, title: 'Write it', status: 'todo' },
      { id: 'a2', type: 'action', parentId: 'pl1', planId: 'pl1', solutionId: 's1', goalId: 'g1', step: 2, title: 'Send it', status: 'todo' }
    ]
  };
  state.nodes.forEach(n => M.stamp(state, n));
  return state;
}
const get = (state, id) => M.find(state, id);
const visible = state => M.visibleNodes(state).map(n => n.id).sort();

test('each lane appears only once the one before it is chosen', () => {
  const state = sample();
  assert.deepEqual(visible(state), ['a1', 'a2', 'g1', 'p1', 'p2', 'pl1', 'pl2', 'root', 's1', 's2']);
  state.focus.planId = null;
  assert.ok(!visible(state).includes('a1'));
  state.focus.solutionId = null;
  assert.deepEqual(visible(state), ['g1', 'p1', 'p2', 'root', 's1', 's2']);
  state.focus = {};
  assert.deepEqual(visible(state), ['p1', 'p2', 'root']);
});

test('changing the goal flags solutions and plans, and undoing it clears the flags', () => {
  const state = sample();
  assert.equal(M.recheckList(state).length, 0);
  get(state, 'g1').target = 5;
  assert.deepEqual(M.recheckList(state).map(x => x.node.id).sort(), ['pl1', 'pl2', 's1', 's2']);
  M.stamp(state, get(state, 's1'));
  assert.deepEqual(M.changedAbove(state, get(state, 's1')), []);
  get(state, 'g1').target = 10;
  assert.deepEqual(M.changedAbove(state, get(state, 's2')), []);
});

test('switching problem keeps the old path and marks it for a check', () => {
  const state = sample();
  M.markPathForRecheck(state, 'p1');
  M.focusOn(state, 'p2');
  assert.equal(get(state, 'g1').title, 'Fast replies');
  assert.equal(get(state, 'a1').title, 'Write it');
  assert.deepEqual(M.changedAbove(state, get(state, 'g1')), ['problem choice']);
  assert.deepEqual(M.changedAbove(state, get(state, 's1')), ['problem choice']);
  assert.deepEqual(M.changedAbove(state, get(state, 'pl1')), ['problem choice']);
  assert.deepEqual(M.changedAbove(state, get(state, 'a1')), ['problem choice']);
  M.focusOn(state, 'p1');
  assert.ok(M.recheckList(state).some(x => x.node.id === 'g1'));
  M.stamp(state, get(state, 'g1'));
  assert.deepEqual(M.changedAbove(state, get(state, 'g1')), []);
});

test('switching solution and back keeps the chosen plan and its results', () => {
  const state = sample();
  get(state, 'a1').result = 'Sent 12';
  M.pickSolution(state, get(state, 's2'));
  assert.equal(state.focus.planId, null);
  M.pickSolution(state, get(state, 's1'));
  assert.equal(state.focus.planId, 'pl1');
  assert.equal(get(state, 'a1').result, 'Sent 12');
});

test('only recorded results count as evidence', () => {
  const state = sample();
  Object.assign(get(state, 'a1'), { status: 'done' });
  let ev = M.planEvidence(state, 'pl1');
  assert.deepEqual([ev.done, ev.proven, ev.unproven], [1, 0, 1]);
  Object.assign(get(state, 'a1'), { result: 'Worked', outcome: 'met' });
  ev = M.planEvidence(state, 'pl1');
  assert.deepEqual([ev.proven, ev.unproven, ev.pct], [1, 0, 50]);
});

test('finishing the last step measures the goal from that step result', () => {
  const state = sample();
  get(state, 'a1').status = 'done';
  get(state, 'a1').result = 'Baseline written';
  assert.equal(M.autoMeasureIfComplete(state, 'pl1', '2026-12-24'), null);
  get(state, 'a2').status = 'done';
  get(state, 'a2').result = '31 of 40 clients now see the number';
  const check = M.autoMeasureIfComplete(state, 'pl1', '2026-12-24');
  assert.equal(check.value, 31);
  assert.equal(get(state, 'g1').checks.length, 1);
  assert.equal(M.goalProgress(get(state, 'g1'), Date.parse('2026-12-24')).latest, 31);
  assert.equal(M.autoMeasureIfComplete(state, 'pl1', '2026-12-24'), null);
  assert.equal(get(state, 'g1').checks.length, 1);
});

test('a last step marked done without a result does not measure the goal', () => {
  const state = sample();
  get(state, 'a1').status = 'done';
  get(state, 'a1').result = 'Baseline written';
  get(state, 'a2').status = 'done';
  get(state, 'a2').result = '';
  assert.equal(M.autoMeasureIfComplete(state, 'pl1', '2026-12-24'), null);
  assert.equal((get(state, 'g1').checks || []).length, 0);
  assert.equal(M.goalProgress(get(state, 'g1')).status, 'unmeasured');
});

test('goal progress follows the measured number, also when lower is better', () => {
  const goal = get(sample(), 'g1');
  const before = Date.parse('2026-12-01'), after = Date.parse('2027-02-01');
  assert.equal(M.goalProgress(goal, before).status, 'unmeasured');
  goal.checks = [{ at: '2026-12-01', value: 25 }];
  assert.equal(M.goalProgress(goal, before).pct, 50);
  assert.equal(M.goalProgress(goal, before).status, 'underway');
  assert.equal(M.goalProgress(goal, after).status, 'short');
  goal.checks.push({ at: '2026-12-20', value: 9 });
  assert.equal(M.goalProgress(goal, after).status, 'met');
  assert.equal(M.goalProgress({ title: 'No number' }).status, 'no_number');
});

test('after a miss it goes back one level at a time', () => {
  const state = sample();
  assert.equal(M.goBackTo(state), 'plan');
  M.drop(state, get(state, 'pl2'), 'Too costly');
  assert.equal(M.goBackTo(state), 'solution');
  M.drop(state, get(state, 's2'), 'No budget');
  assert.equal(M.goBackTo(state), 'problem');
  get(state, 'g1').closesProblem = 'partly';
  assert.equal(M.goBackTo(state), 'goal');
  assert.deepEqual(M.lessons(state, 'p1').map(x => x.reason), ['No budget', 'Too costly']);
});

test('replaced cards are hidden but never deleted', () => {
  const state = sample();
  const count = state.nodes.length;
  M.setAside(state, [get(state, 's1')]);
  assert.equal(state.nodes.length, count);
  assert.deepEqual([state.focus.solutionId, state.focus.planId], [null, null]);
  assert.ok(!visible(state).includes('s1'));
  state.showReplaced = true;
  assert.ok(visible(state).includes('s1'));
});

test('clubbing hides the member problems and their causes, and splitting brings them back', () => {
  const state = sample();
  state.nodes.push({ id: 'p1a', type: 'problem', parentId: 'p1', title: 'Cause' });
  state.focus = { problemId: 'p1', goalId: 'g1', solutionId: 's1', planId: 'pl1' };
  const club = M.clubProblems(state, ['p1', 'p2'], { id: 'club1', order: 3, title: 'Replies and leads' });
  assert.equal(club.memberIds.length, 2);
  assert.equal(state.focus.problemId, 'club1');
  assert.deepEqual(visible(state), ['club1', 'root']);
  state.showClubbed = true;
  assert.ok(visible(state).includes('p1') && visible(state).includes('p1a') && visible(state).includes('p2'));
  state.showClubbed = false;
  M.unclubProblems(state, 'club1');
  assert.equal(get(state, 'p1').clubbedInto, undefined);
  assert.equal(state.focus.problemId, 'p1');
  assert.ok(visible(state).includes('p1') && visible(state).includes('p2'));
  assert.ok(!visible(state).includes('club1'));
});

test('a dropped problem keeps its cause in the dropped branch and stays in state', () => {
  const state = sample();
  state.nodes.push({ id: 'p1a', type: 'problem', parentId: 'p1', title: 'Cause' });
  M.drop(state, get(state, 'p1'), 'Not the one to work on');
  assert.equal(M.droppedBranch(state, get(state, 'p1')), true);
  assert.equal(M.droppedBranch(state, get(state, 'p1a')), true);
  assert.equal(M.droppedBranch(state, get(state, 'p2')), false);
  assert.ok(get(state, 'p1'));
});

test('finding more problems skips titles already on the brief and numbers the next ones after them', () => {
  const state = sample();
  state.nodes.push({ id: 'p4', type: 'problem', parentId: 'root', title: 'Late invoices', order: 4 });
  const fresh = M.unseenProblems(['Slow replies', 'Bad leads'], [
    { title: 'slow replies' },
    { title: 'Missed calls' },
    { title: 'Missed calls' },
    { title: '' }
  ]);
  assert.deepEqual(fresh.map(p => p.title), ['Missed calls']);
  assert.equal(M.nextRootProblemNumber(state), 5);
  assert.equal(state.nodes.filter(n => n.type === 'problem' && n.parentId === 'root').length, 3);
});

test('an older brief with one plan under the goal is moved to a plan card with nothing lost', () => {
  const state = {
    focus: { problemId: 'p1', solutionId: 's1', goalId: 'g1' },
    nodes: [
      { id: 'root', type: 'root' },
      { id: 'p1', type: 'problem', parentId: 'root', title: 'P' },
      { id: 's1', type: 'solution', parentId: 'p1', problemId: 'p1', title: 'S' },
      { id: 'g1', type: 'goal', parentId: 's1', problemId: 'p1', solutionId: 's1', title: 'G' },
      { id: 'a1', type: 'action', parentId: 'g1', goalId: 'g1', solutionId: 's1', step: 1, title: 'A', status: 'done', result: 'Real result', connected: true },
      { id: 'a1x', type: 'action', parentId: 'a1', goalId: 'g1', title: 'Sub' }
    ]
  };
  M.upgrade(state);
  const plan = state.nodes.find(n => n.type === 'plan');
  assert.equal(state.focus.planId, plan.id);
  assert.equal(get(state, 'a1').planId, plan.id);
  assert.equal(get(state, 'a1').result, 'Real result');
  assert.equal(get(state, 'a1x').planId, plan.id);
  assert.equal(get(state, 'a1').connected, undefined);
  const again = JSON.stringify(state);
  M.upgrade(state);
  assert.equal(JSON.stringify(state), again);
});
