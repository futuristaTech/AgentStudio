const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const source = fs.readFileSync(path.join(__dirname, '../src/lib/layout.ts'), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const exported = {};
new Function('exports', compiled.outputText)(exported);
const { autoLayout, isFinitePosition } = exported;

test('repairs missing, null and non-finite coordinates before JSON serialization', () => {
  const positions = [undefined, null, { x: null, y: null }, { x: NaN, y: 2 }, { x: 1, y: Infinity }];
  const nodes = positions.map((position, i) => ({ id: String(i), type: 'aggregate', config: {}, position }));
  const edges = nodes.slice(1).map((n, i) => ({ id: `e${i}`, source: String(i), target: n.id }));
  const repaired = autoLayout(nodes, edges);
  assert.ok(repaired.every(n => isFinitePosition(n.position)));
  assert.deepEqual(repaired.map(n => n.position.x), [0, 260, 520, 780, 1040]);
  assert.ok(JSON.parse(JSON.stringify(repaired)).every(n => isFinitePosition(n.position)));
});

test('preserves valid user positions including zero, negative and fractional values', () => {
  const valid = { id: 'valid', position: { x: -12.5, y: 0 } };
  const nodes = [valid];
  assert.equal(autoLayout(nodes, []), nodes);
  assert.equal(autoLayout([valid, { id: 'invalid', position: { x: null, y: 4 } }], [])[0], valid);
});
