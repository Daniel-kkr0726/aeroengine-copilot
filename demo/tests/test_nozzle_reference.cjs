const assert = require('node:assert/strict');
const { evaluate } = require('../assets/nozzle_reference.js');
const audit = require('../tools/nozzle_reference_validation.json');

for (const sample of audit.fit) {
  const result = evaluate(sample.ratio * 100);
  assert.ok(Math.abs(result.netThrustKN - sample.net_thrust_kN) < 1e-12);
  assert.ok(Math.abs(result.inletFlowKgPerSec - sample.inlet_flow_kg_s) < 1e-12);
}

for (const sample of audit.holdout) {
  const result = evaluate(sample.ratio * 100);
  const thrustErrorPct = 100 * Math.abs(result.netThrustKN / sample.net_thrust_kN - 1);
  const flowErrorPct = 100 * Math.abs(result.inletFlowKgPerSec / sample.inlet_flow_kg_s - 1);
  assert.ok(thrustErrorPct < 0.0062);
  assert.ok(flowErrorPct < 0.0021);
}

for (const unsupported of [97.9, 102.1, NaN, Infinity, null, '100']) {
  assert.equal(evaluate(unsupported), null);
}
console.log('PASS: 5 nozzle samples, 4 independent holdouts, and rejection outside the supported range.');
