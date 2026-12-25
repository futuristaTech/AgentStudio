const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// Loads src/lib modules without a bundler, resolving their relative imports.
const cache = new Map();
function load(name) {
  const file = path.join(__dirname, '../src/lib', `${name}.ts`);
  if (cache.has(file)) return cache.get(file).exports;
  const module = { exports: {} };
  cache.set(file, module);
  const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } });
  new Function('exports', 'require', 'module', outputText)(module.exports, (r) => load(r.replace('./', '')), module);
  return module.exports;
}

const graph = load('graph');
const history = load('history');
const { fromApi, toApi, fingerprint } = load('convert');
const { validateWorkflow, hasErrors, blocksSave, issuesByNode } = load('validation');
const { diffWorkflow, isDiffEmpty, mergeProposal } = load('irDiff');
const { tidyLayout, freeSpot } = load('layout');
const { demoWorkflow } = load('demo');

const agents = [{ id: 'x1', name: 'Alpha', archived_at: null }, { id: 'x2', name: 'Beta', archived_at: null }, { id: 'old', name: 'Ancien', archived_at: '2026' }];
const step = (id, agent = 'x1') => ({ agent_id: agent, instructions: `faire ${id}`, inputs: '', outputs: '', target: '*', human_validation: false, max_attempts: 1, timeout_seconds: 3600 });
function chain() {
  return {
    name: 'test', description: '',
    nodes: [
      { id: 't', type: 'trigger', label: 'T', config: {}, position: { x: 0, y: 0 } },
      { id: 'a', type: 'agent', label: 'A', config: step('a'), position: { x: 300, y: 0 } },
      { id: 'b', type: 'agent', label: 'B', config: step('b', 'x2'), position: { x: 600, y: 0 } },
      { id: 'c', type: 'condition', label: 'C', config: { mode: 'contains', value: 'ok' }, position: { x: 900, y: 0 } },
      { id: 'o', type: 'output', label: 'O', config: {}, position: { x: 1200, y: 0 } },
    ],
    edges: [
      { id: 'e1', source: 't', target: 'a', branch: null },
      { id: 'e2', source: 'a', target: 'b', branch: null },
      { id: 'e3', source: 'b', target: 'c', branch: null },
      { id: 'e4', source: 'c', target: 'o', branch: 'true' },
    ],
  };
}
const codes = (ir) => validateWorkflow(ir, agents).map((i) => i.code);

test('refuses each forbidden connection with a reason', () => {
  const ir = chain();
  const refused = (source, target, branch) => graph.connectionProblem(ir, { source, target, branch });
  assert.match(refused('a', 'a'), /elle-même/);
  assert.match(refused('b', 'a'), /boucle/);
  assert.match(refused('c', 't', 'false'), /déclencheur/);
  assert.match(refused('o', 'a'), /sortie/i);
  assert.match(refused('a', 'b'), /déjà reliées/);
  assert.match(refused('c', 'o'), /branche/);
  assert.match(refused('c', 'o', 'false'), /déjà reliées/, 'the API has one dependency per pair of steps');
  assert.equal(refused('a', 'c'), null);
});

test('a definition from before the editor loads with a layout and without losing a field', () => {
  const legacy = { name: 'Ancien', description: 'd', steps: [
    { id: 'a', name: 'A', agent_id: 'x1', instructions: 'i', inputs: 'in', outputs: 'out', dependencies: [], target: 'p1', human_validation: true, max_attempts: 3, timeout_seconds: 60 },
    { id: 'b', name: 'B', agent_id: 'x2', instructions: 'j', dependencies: ['a'] },
  ] };
  const ir = fromApi(legacy);
  assert.ok(ir.nodes.every((n) => n.type === 'agent' && Number.isFinite(n.position.x)));
  const back = toApi(ir).steps;
  assert.deepEqual(
    { name: back[0].name, kind: back[0].kind, agent_id: back[0].agent_id, inputs: back[0].inputs, outputs: back[0].outputs, target: back[0].target, human_validation: back[0].human_validation, max_attempts: back[0].max_attempts, timeout_seconds: back[0].timeout_seconds },
    { name: 'A', kind: 'agent', agent_id: 'x1', inputs: 'in', outputs: 'out', target: 'p1', human_validation: true, max_attempts: 3, timeout_seconds: 60 },
  );
  assert.deepEqual(back[1].dependencies, ['a']);
});

test('graph to API and back keeps branches, positions and every kind', () => {
  const demo = demoWorkflow('x1');
  const api = toApi(demo);
  const validation = api.steps.find((s) => s.id === 'validation');
  assert.deepEqual(validation.branches, { conformite: 'true' });
  assert.equal(validation.message, 'Approuver la livraison de ce livrable ?');
  assert.deepEqual(api.steps.find((s) => s.id === 'conformite').condition_value, 'NON_CONFORME');
  assert.deepEqual(api.steps.find((s) => s.id === 'qa').dependencies, ['developpeur']);
  assert.ok(!('agent_id' in api.steps.find((s) => s.id === 'synthese')), 'a control step carries no agent');
  const back = fromApi(api);
  assert.equal(fingerprint(back), fingerprint(demo));
  assert.deepEqual(back.nodes.map((n) => n.position), demo.nodes.map((n) => n.position));
});

test('saved state ignores local edge identifiers', () => {
  const ir = chain();
  const renamed = { ...ir, edges: ir.edges.map((e) => ({ ...e, id: `autre-${e.id}` })) };
  assert.equal(fingerprint(ir), fingerprint(renamed));
  assert.notEqual(fingerprint(ir), fingerprint({ ...ir, name: 'autre' }));
});

test('undo restores a deleted step and its links; redo removes them again', () => {
  const ir = chain();
  let h = history.createHistory(ir);
  h = history.commit(h, graph.removeSteps(ir, ['b']));
  assert.ok(!h.present.nodes.some((n) => n.id === 'b'));
  assert.ok(!h.present.edges.some((e) => e.source === 'b' || e.target === 'b'));
  h = history.undo(h);
  assert.equal(h.present, ir);
  h = history.redo(h);
  assert.ok(!h.present.nodes.some((n) => n.id === 'b'));
});

test('history merges rapid edits of one field but not separate actions', () => {
  let h = history.createHistory(0);
  h = history.commit(h, 1, 'label', 1000);
  h = history.commit(h, 2, 'label', 1100);
  assert.equal(h.past.length, 1);
  h = history.commit(h, 3, 'label', 5000);
  assert.equal(h.past.length, 2);
  h = history.commit(h, 4, 'other', 5100);
  assert.equal(h.past.length, 3);
  assert.equal(history.commit(history.undo(h), 9).future.length, 0, 'a new edit clears redo');
});

test('the trigger stays when deleting a selection', () => {
  const next = graph.removeSteps(chain(), ['t', 'b']);
  assert.ok(next.nodes.some((n) => n.id === 't') && !next.nodes.some((n) => n.id === 'b'));
});

test('inserting on a link keeps the incoming branch and continues on the first branch', () => {
  const ir = chain();
  const { ir: next, id } = graph.insertOnEdge(ir, 'e4', 'approval');
  assert.ok(!next.edges.some((e) => e.id === 'e4'));
  assert.equal(next.edges.find((e) => e.target === id).branch, 'true');
  const out = next.edges.find((e) => e.source === id);
  assert.equal(out.target, 'o');
  assert.equal(out.branch, 'approved');
  assert.equal(graph.insertOnEdge(ir, 'e4', 'output'), null);
  assert.equal(graph.insertOnEdge(ir, 'e4', 'trigger'), null);
});

test('duplicating copies inner links only, never the trigger, and keeps the agent', () => {
  const ir = chain();
  const { ir: next, ids } = graph.duplicateSteps(ir, ['t', 'a', 'b']);
  assert.equal(ids.length, 2);
  assert.equal(next.edges.length, ir.edges.length + 1);
  assert.equal(next.nodes.find((n) => n.id === ids[0]).config.agent_id, 'x1');
});

test('validation refuses what the API refuses', () => {
  const valid = chain();
  assert.equal(hasErrors(validateWorkflow(valid, agents)), false);
  assert.deepEqual(codes(valid), ['branch-open']);
  const blocking = (ir, code) => assert.equal(validateWorkflow(ir, agents).find((i) => i.code === code)?.severity, 'error', code);
  const editNode = (id, patch) => ({ ...valid, nodes: valid.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) });
  blocking({ ...valid, name: ' ' }, 'name');
  blocking(editNode('a', { config: { ...step('a'), agent_id: undefined } }), 'agent-missing');
  blocking(editNode('a', { config: step('a', 'ghost') }), 'agent-unknown');
  blocking(editNode('a', { config: step('a', 'old') }), 'agent-archived');
  blocking(editNode('a', { config: { ...step('a'), instructions: ' ' } }), 'instructions');
  blocking(editNode('c', { config: { value: '' } }), 'condition-value');
  blocking(editNode('a', { label: ' ' }), 'label');
  blocking({ ...valid, edges: [...valid.edges, { id: 'x', source: 'b', target: 'a' }] }, 'cycle');
  blocking({ ...valid, edges: [...valid.edges, { id: 'x', source: 'ghost', target: 'a' }] }, 'edge-unknown');
  blocking({ ...valid, edges: [...valid.edges, { id: 'x', source: 'a', target: 't' }] }, 'edge-trigger');
  blocking({ ...valid, edges: [...valid.edges, { id: 'x', source: 'o', target: 'a' }] }, 'edge-output');
  blocking({ ...valid, edges: [...valid.edges, { id: 'x', source: 'c', target: 'a' }] }, 'edge-branch');
  blocking({ ...valid, edges: [...valid.edges, { ...valid.edges[1], id: 'x' }] }, 'edge-double');
  blocking({ ...valid, nodes: [...valid.nodes, { id: 't2', type: 'trigger', label: 'T2', config: {} }] }, 'trigger');
});

test('a draft without agent step can be saved but not launched', () => {
  const issues = validateWorkflow(graph.emptyWorkflow(), agents);
  assert.equal(hasErrors(issues), true);
  assert.equal(blocksSave(issues), false);
});

test('validation reports what the scheduler would really do', () => {
  const ir = chain();
  const warning = (next, code) => assert.equal(validateWorkflow(next, agents).find((i) => i.code === code)?.severity, 'warning', code);
  warning({ ...ir, edges: ir.edges.slice(1) }, 'unreachable');
  warning(ir, 'branch-open');
  warning({ ...ir, nodes: ir.nodes.filter((n) => n.id !== 'o'), edges: ir.edges.slice(0, 3) }, 'output-missing');
  warning({ ...ir, nodes: ir.nodes.filter((n) => n.id !== 't'), edges: ir.edges.slice(1) }, 'trigger-missing');
  warning({ ...ir, edges: ir.edges.filter((e) => e.id !== 'e3') }, 'no-output-path');
  warning({ ...ir, edges: ir.edges.filter((e) => e.id !== 'e3') }, 'condition-input');
  warning({ ...ir, nodes: ir.nodes.map((n) => (n.id === 'a' ? { ...n, config: { ...n.config, target: 'p1' } } : n)) }, 'target-mismatch');
});

test('an unknown agent blocks only once the agent list is known', () => {
  const ir = chain();
  ir.nodes[1].config = step('a', 'ghost');
  assert.ok(!validateWorkflow(ir).some((i) => i.code === 'agent-unknown'));
  assert.ok(codes(ir).includes('agent-unknown'));
});

test('issues mark their step, errors winning over warnings', () => {
  const marks = issuesByNode([{ severity: 'warning', nodeId: 'x' }, { severity: 'error', nodeId: 'x' }, { severity: 'warning', nodeId: 'x' }, { severity: 'warning', nodeId: 'y' }, { severity: 'error' }]);
  assert.deepEqual(marks, { x: 'error', y: 'warning' });
});

test('a diff ignores moves and names what changed', () => {
  const before = chain();
  const moved = { ...before, nodes: before.nodes.map((n) => ({ ...n, position: { x: 1, y: 1 } })) };
  assert.equal(isDiffEmpty(diffWorkflow(before, moved)), true);
  const { ir: after } = graph.insertOnEdge(before, 'e2', 'approval');
  const diff = diffWorkflow(before, after);
  assert.deepEqual(diff.added, ['Validation humaine']);
  assert.deepEqual(diff.linksRemoved, ['A → B']);
});

test('applying a proposal keeps manual positions and places only new steps', () => {
  const current = chain();
  current.nodes[1].position = { x: 333, y: -77 };
  const proposal = {
    ...chain(),
    nodes: [...chain().nodes.map((n) => ({ ...n, position: null })).filter((n) => n.id !== 'b'), { id: 'sec', type: 'agent', label: 'Sécurité', config: step('sec'), position: null }],
    edges: [{ id: 'e1', source: 't', target: 'a' }, { id: 'n1', source: 'a', target: 'sec' }, { id: 'n2', source: 'sec', target: 'c' }, { id: 'e4', source: 'c', target: 'o', branch: 'true' }],
  };
  const merged = mergeProposal(current, proposal);
  assert.deepEqual(merged.nodes.find((n) => n.id === 'a').position, { x: 333, y: -77 });
  const added = merged.nodes.find((n) => n.id === 'sec').position;
  assert.ok(Number.isFinite(added.x) && Number.isFinite(added.y));
  assert.ok(!merged.nodes.some((n) => n.id !== 'sec' && n.position.x === added.x && n.position.y === added.y));
});

test('a proposal on an empty workflow gets a whole clean layout', () => {
  const merged = mergeProposal(graph.emptyWorkflow(), demoWorkflow('x1'));
  assert.ok(merged.nodes.every((n) => n.position));
  assert.equal(new Set(merged.nodes.map((n) => `${n.position.x},${n.position.y}`)).size, merged.nodes.length);
});

test('tidy layout puts parallel steps in one column without overlap and keeps chains flat', () => {
  const demo = demoWorkflow('x1');
  const at = (id) => demo.nodes.find((n) => n.id === id).position;
  assert.equal(at('qa').x, at('securite').x);
  assert.ok(Math.abs(at('qa').y - at('securite').y) >= 150);
  assert.equal(at('demande').y, at('architecte').y);
  assert.equal(new Set(demo.nodes.map((n) => `${n.position.x},${n.position.y}`)).size, demo.nodes.length);
});

test('tidy layout survives a cycle from an imported file', () => {
  const nodes = [{ id: 'a', type: 'agent', position: null }, { id: 'b', type: 'agent', position: null }];
  const laid = tidyLayout(nodes, [{ id: '1', source: 'a', target: 'b' }, { id: '2', source: 'b', target: 'a' }]);
  assert.ok(laid.every((n) => Number.isFinite(n.position.x) && Number.isFinite(n.position.y)));
});

test('a new step never lands on an existing card', () => {
  const nodes = [{ id: 'a', position: { x: 0, y: 0 } }];
  assert.ok(Math.abs(freeSpot({ x: 10, y: 10 }, nodes).y) >= 112);
  assert.deepEqual(freeSpot({ x: 900, y: 0 }, nodes), { x: 900, y: 0 });
});

test('the demonstration matches the requested structure and passes validation', () => {
  const demo = demoWorkflow('x1');
  assert.deepEqual(validateWorkflow(demo, agents), []);
  const targets = (source, branch) => demo.edges.filter((e) => e.source === source && (branch === undefined || e.branch === branch)).map((e) => e.target);
  assert.deepEqual(targets('developpeur').sort(), ['qa', 'securite']);
  assert.deepEqual(targets('conformite', 'true'), ['validation']);
  assert.deepEqual(targets('conformite', 'false'), ['corrections']);
  assert.deepEqual(targets('validation', 'approved'), ['livrable']);
  assert.deepEqual(targets('validation', 'rejected'), ['retour']);
  assert.ok(validateWorkflow(demoWorkflow(), agents).some((i) => i.code === 'agent-missing'), 'without an agent on this instance, it says so');
});

test('only an untouched default workflow counts as empty', () => {
  assert.equal(graph.isEmptyWorkflow(graph.emptyWorkflow()), true);
  assert.equal(graph.isEmptyWorkflow(chain()), false);
  assert.equal(graph.isEmptyWorkflow(graph.addStep(graph.emptyWorkflow(), 'agent').ir), false);
});

test('question routing: old steps default to a person, the setting round-trips, and agent routing needs another agent', () => {
  const old = fromApi({ name: 'w', steps: [{ id: 'a', name: 'A', agent_id: 'x1', instructions: 'faire' }] });
  assert.equal(old.nodes[0].config.question_mode, 'human');
  assert.equal(toApi(old).steps[0].question_mode, 'human');
  assert.equal(toApi(old).steps[0].question_agent_id, null);

  const ir = chain();
  ir.nodes[1].config = { ...ir.nodes[1].config, question_mode: 'agent', question_agent_id: 'x2' };
  const back = fromApi(toApi(ir));
  assert.equal(back.nodes[1].config.question_mode, 'agent');
  assert.equal(back.nodes[1].config.question_agent_id, 'x2');
  assert.ok(!codes(ir).some((c) => c.startsWith('responder')));

  ir.nodes[1].config.question_agent_id = undefined;
  assert.ok(codes(ir).includes('responder-missing'));
  ir.nodes[1].config.question_agent_id = 'x1';
  assert.ok(codes(ir).includes('responder-self'));
  ir.nodes[1].config.question_agent_id = 'old';
  assert.ok(codes(ir).includes('responder-archived'));
  ir.nodes[1].config.question_agent_id = 'missing';
  assert.ok(codes(ir).includes('responder-unknown'));
  // A person answering does not keep a stale responder in what is saved.
  ir.nodes[1].config.question_mode = 'human';
  assert.equal(toApi(ir).steps[1].question_agent_id, null);
});
