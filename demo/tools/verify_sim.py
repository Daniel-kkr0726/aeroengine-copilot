"""Automated verification suite for Role C (Simulation / Data / Surrogate / 10-DOF Skills).

Checks:
  1. JS vs Python 0D cycle numerical parity across 100 random valid operating points (< 1e-6).
  2. Physical trends across idle / cruise / takeoff presets.
  3. Bird-strike fault direction & severity scaling.
  4. Edge-case resilience, envelope clamping, aliases & fallback.
  5. Single-point and 81-point sweep latency (< 100 ms target) + benchmark.
  6. Extended 5 DOFs (deltaISA, bprScale, etaFan, etaComp, etaTurb) physical trends & auto-switch to 0D cycle.
  7. adjustAndSimulate() before/after/diff accuracy for relative audience prompts.
  8. analyzeSensitivity() safety margins & DOF_CATALOG completeness.

Run:
    python3 demo/tools/verify_sim.py
"""

import json
import math
import os
import random
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import fit_surrogate as py_sim  # noqa: E402


NODE_RUNNER = r"""
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = process.argv[1];
const payload = JSON.parse(fs.readFileSync(0, 'utf8'));

const sandbox = { window: {}, globalThis: {} };
sandbox.globalThis = sandbox;
vm.runInNewContext(fs.readFileSync(path.join(root, 'assets', 'surrogate.js'), 'utf8'), sandbox);
const SURROGATE = sandbox.window.SURROGATE;

const sim = require(path.join(root, 'assets', 'sim.js'));
const opts = { surrogate: SURROGATE };

const parity = payload.samples.map((row) => {
  const r = sim.cycle(row);
  return [r.F, r.sfc, r.egt, r.smHpc, r.smFan];
});

const presets = {};
for (const key of ['idle', 'cruise', 'takeoff', 'bird', 'reset']) {
  const p = sim.PRESETS[key];
  presets[key] = {
    cycle: sim.runSimulation(Object.assign({}, p, { model: 'cycle' }), opts),
    surrogate: sim.runSimulation(Object.assign({}, p, { model: 'surrogate' }), opts),
  };
}

const birdHealthy = sim.runSimulation({ n1: 85, h: 1200, ma: 0.32, t4: 1900, model: 'surrogate', fault: false }, opts);
const birdHalf = sim.runSimulation({ n1: 85, h: 1200, ma: 0.32, t4: 1900, model: 'surrogate', fault: 'bird_strike', severity: 0.5 }, opts);
const birdFull = sim.runSimulation({ n1: 85, h: 1200, ma: 0.32, t4: 1900, model: 'surrogate', fault: 'bird_strike', severity: 1.0 }, opts);

const edgeCases = [
  { name: 'nan_inputs', params: { n1: NaN, h: 'abc', ma: null, t4: undefined } },
  { name: 'below_envelope', params: { n1: -10, h: -500, ma: -0.2, t4: 1000, deltaISA: -99, bprScale: 0.1 } },
  { name: 'above_envelope', params: { n1: 150, h: 25000, ma: 2.0, t4: 2500, deltaISA: 80, etaFan: 2.0, fault: 'bird_strike', severity: 3.0 } },
  { name: 'ratio_n1_and_alt_alias', params: { N1: 0.85, alt: 5000, mach: 0.5, T4: 1850 } },
  { name: 'no_surrogate_fallback', params: { n1: 85, h: 0, ma: 0.25, t4: 1880, model: 'surrogate' }, noSurrogate: true },
].map((tc) => ({
  name: tc.name,
  result: sim.runSimulation(tc.params, tc.noSurrogate ? { surrogate: null } : opts),
}));

// 6. 5 个扩展自由量物理方向检验（以海平面 85% 为基线）
const extBase = sim.runSimulation({ n1: 85, h: 0, ma: 0.25, t4: 1880, model: 'cycle' }, opts);
const extTests = {
  base: extBase,
  hotDay: sim.runSimulation({ n1: 85, h: 0, ma: 0.25, t4: 1880, deltaISA: 20, model: 'surrogate' }, opts),
  highBpr: sim.runSimulation({ n1: 85, h: 0, ma: 0.25, t4: 1880, bprScale: 1.3, model: 'surrogate' }, opts),
  wornFan: sim.runSimulation({ n1: 85, h: 0, ma: 0.25, t4: 1880, etaFan: 0.88, model: 'surrogate' }, opts),
  dirtyComp: sim.runSimulation({ n1: 85, h: 0, ma: 0.25, t4: 1880, etaComp: 0.88, model: 'surrogate' }, opts),
  wornTurb: sim.runSimulation({ n1: 85, h: 0, ma: 0.25, t4: 1880, etaTurb: 0.88, model: 'surrogate' }, opts),
};

// 7. adjustAndSimulate 相对增量测试
const adjPowerUp = sim.adjustAndSimulate({ n1: 80, h: 0, ma: 0.25, t4: 1880 }, { deltaN1: 8 }, opts);
const adjHotter = sim.adjustAndSimulate({ n1: 85, h: 0, ma: 0.25, t4: 1880 }, { deltaT4: 40 }, opts);

// 8. analyzeSensitivity & DOF_CATALOG
const sensN1 = sim.analyzeSensitivity({ n1: 85, h: 0, ma: 0.25, t4: 1880 }, 'n1', 5, opts);

// 9. C-1 stations 温度与 10. C3 fanD 平方缩放验证
const fanDTest = {
  base: sim.runSimulation({ n1: 85, h: 0, ma: 0.25, t4: 1880, model: 'cycle' }, opts),
  bigger: sim.runSimulation({ n1: 85, h: 0, ma: 0.25, t4: 1880, fanD: 1.08, model: 'surrogate' }, opts),
};

const sweepSur = sim.sweepN1({ h: 0, ma: 0.25, t4: 1880, model: 'surrogate' }, 1, opts);
const sweepCyc = sim.sweepN1({ h: 0, ma: 0.25, t4: 1880, model: 'cycle' }, 1, opts);
const bench = sim.benchmark({ n1: 85, h: 0, ma: 0.25, t4: 1880 }, opts);

process.stdout.write(JSON.stringify({
  parity,
  presets,
  bird: { healthy: birdHealthy, half: birdHalf, full: birdFull },
  edgeCases,
  extTests,
  adjPowerUp,
  adjHotter,
  sensN1,
  fanDTest,
  dofCatalog: sim.DOF_CATALOG,
  sweep: {
    surPoints: sweepSur.points.length,
    surMs: sweepSur.elapsedMs,
    cycPoints: sweepCyc.points.length,
    cycMs: sweepCyc.elapsedMs,
  },
  bench,
}));
"""


def main():
    rng = random.Random(20261130)
    samples = [
        [
            rng.uniform(20.0, 100.0),
            rng.uniform(0.0, 11000.0),
            rng.uniform(0.0, 0.85),
            rng.uniform(1600.0, 1950.0),
        ]
        for _ in range(100)
    ]

    proc = subprocess.run(
        ["node", "-e", NODE_RUNNER, ROOT],
        input=json.dumps({"samples": samples}),
        text=True,
        capture_output=True,
        check=True,
    )
    data = json.loads(proc.stdout)

    # 1. JS vs Python 0D cycle parity
    max_diff = 0.0
    for row, js_vals in zip(samples, data["parity"]):
        py_vals = py_sim.cycle(*row)
        for pv, jv in zip(py_vals, js_vals):
            diff = abs(pv - jv)
            if diff > max_diff:
                max_diff = diff
    assert max_diff < 1e-6, f"JS/Python 0D cycle mismatch: max_diff={max_diff}"
    print(f"[PASS] 1. JS vs Python 0D cycle parity (100 random pts): max_abs_diff = {max_diff:.3e}")

    # 2. Physical trends across 3 presets
    p_idle = data["presets"]["idle"]["surrogate"]
    p_cruise = data["presets"]["cruise"]["surrogate"]
    p_takeoff = data["presets"]["takeoff"]["surrogate"]
    assert p_takeoff["F"] > p_cruise["F"] > p_idle["F"], "Thrust ordering violated: takeoff > cruise > idle"
    assert p_takeoff["egt"] > p_idle["egt"], "EGT ordering violated: takeoff > idle"
    assert p_idle["smHpc"] > p_takeoff["smHpc"], "Surge margin ordering violated: idle > takeoff"
    print(
        f"[PASS] 2. 3-preset physical trends: "
        f"F(idle={p_idle['F']:.1f}, cruise={p_cruise['F']:.1f}, takeoff={p_takeoff['F']:.1f} kN)"
    )

    # 3. Bird-strike fault direction & severity scaling
    bh = data["bird"]["healthy"]
    bm = data["bird"]["half"]
    bf = data["bird"]["full"]
    assert bf["F"] < bm["F"] < bh["F"], "Bird-strike thrust should drop monotonically with severity"
    assert bf["egt"] > bm["egt"] > bh["egt"], "Bird-strike EGT should rise monotonically with severity"
    assert bf["smFan"] < bm["smFan"] < bh["smFan"], "Bird-strike fan surge margin should drop monotonically"
    assert abs(bf["F"] / bh["F"] - 0.80) < 1e-6, "Full bird strike should drop thrust by 20%"
    assert abs((bf["egt"] - bh["egt"]) - 60.0) < 1e-6, "Full bird strike should raise EGT by 60 C"
    print(
        f"[PASS] 3. Bird-strike trend & severity scaling: "
        f"F {bh['F']:.1f}->{bm['F']:.1f}->{bf['F']:.1f} kN, "
        f"EGT {bh['egt']:.1f}->{bm['egt']:.1f}->{bf['egt']:.1f} C, "
        f"smFan {bh['smFan']:.1f}->{bm['smFan']:.1f}->{bf['smFan']:.1f}%"
    )

    # 4. Edge-case resilience & envelope clamping
    for tc in data["edgeCases"]:
        r = tc["result"]
        for k in ("F", "sfc", "egt", "smHpc", "smFan", "mf"):
            assert math.isfinite(r[k]), f"Non-finite output {k}={r[k]} in edge case {tc['name']}"
        if tc["name"] in ("nan_inputs", "below_envelope", "above_envelope"):
            assert r["clamped"] is True and len(r["warnings"]) > 0, f"Expected clamping warning in {tc['name']}"
        if tc["name"] == "ratio_n1_and_alt_alias":
            assert abs(r["inputs"]["n1"] - 85.0) < 1e-6 and r["inputs"]["h"] == 5000.0
        if tc["name"] == "no_surrogate_fallback":
            assert r["model"] == "cycle", "Expected automatic fallback to 0D cycle when surrogate missing"
    print(f"[PASS] 4. Edge-case resilience ({len(data['edgeCases'])} cases): 0 NaN/Inf, clamping & fallback verified")

    # 5. Latency & benchmark
    sw = data["sweep"]
    assert sw["surPoints"] == 81 and sw["surMs"] < 100.0
    b = data["bench"]
    assert b["ok"] is True
    print(
        f"[PASS] 5. Latency & benchmark: 81-pt sweep sur={sw['surMs']:.3f}ms cyc={sw['cycMs']:.3f}ms | "
        f"bench cycle={b['cycleUs']:.2f}us vs sur={b['surrogateUs']:.2f}us (ratio={b['speedup']:.2f}x)"
    )

    # 6. Extended 5 DOFs physical trends & auto-switch to 0D cycle
    et = data["extTests"]
    eb = et["base"]
    for key in ("hotDay", "highBpr", "wornFan", "dirtyComp", "wornTurb"):
        assert et[key]["model"] == "cycle" and et[key]["extendedDofActive"] is True, f"{key} should auto-switch to 0D cycle"
    assert et["hotDay"]["F"] < eb["F"], "Hot day (+20C ISA) should reduce thrust"
    assert et["highBpr"]["sfc"] < eb["sfc"], "Higher BPR should improve (lower) SFC"
    assert et["wornFan"]["F"] < eb["F"] and et["wornFan"]["smFan"] < eb["smFan"], "Worn fan should drop thrust & fan margin"
    assert et["dirtyComp"]["F"] < eb["F"] and et["dirtyComp"]["smHpc"] < eb["smHpc"], "Dirty compressor should drop thrust & HPC margin"
    assert et["wornTurb"]["F"] < eb["F"] and et["wornTurb"]["egt"] > eb["egt"], "Worn turbine should drop thrust & raise EGT"
    print(
        f"[PASS] 6. Extended 5 DOFs verified: hotDay F={et['hotDay']['F']:.1f}kN (<{eb['F']:.1f}), "
        f"highBpr SFC={et['highBpr']['sfc']:.1f} (<{eb['sfc']:.1f}), "
        f"wornTurb EGT={et['wornTurb']['egt']:.1f}C (>{eb['egt']:.1f})"
    )

    # 7. adjustAndSimulate before/after/diff
    ap = data["adjPowerUp"]
    ah = data["adjHotter"]
    assert ap["diff"]["F"] > 0 and ap["after"]["inputs"]["n1"] == 88
    assert ah["diff"]["egt"] > 0 and ah["after"]["inputs"]["t4"] == 1920
    print(
        f"[PASS] 7. adjustAndSimulate(): +8% N1 -> dF=+{ap['diff']['F']:.1f}kN (+{ap['diff']['F_pct']:.1f}%), "
        f"+40K T4 -> dEGT=+{ah['diff']['egt']:.1f}C"
    )

    # 8. analyzeSensitivity & DOF_CATALOG
    sn = data["sensN1"]
    assert sn["actualDelta"] == 5 and sn["responseDelta"]["F"] > 0 and sn["safetyMargins"]["egtToRedlineC"] > 0
    assert len(data["dofCatalog"]) == 11, f"Expected 11 DOFs in catalog, got {len(data['dofCatalog'])}"
    print(
        f"[PASS] 8. analyzeSensitivity() & DOF_CATALOG (11 DOFs): "
        f"EGT margin={sn['safetyMargins']['egtToRedlineC']:.1f}C, +5% N1 -> +{sn['responseDelta']['F']:.1f}kN"
    )

    # 9. C-1 stations temperatures (for B2 temperature coloring)
    st_to = p_takeoff["stations"]
    assert st_to and all(k in st_to and isinstance(st_to[k], (int, float)) for k in ("t3C", "t4C", "t45C", "t5C"))
    assert st_to["t4C"] > st_to["t45C"] >= st_to["t5C"] > 0 and st_to["t4C"] > st_to["t3C"] > 0, f"Station temperature order invalid: {st_to}"
    assert bf["stations"]["t5C"] > bh["stations"]["t5C"], "Bird strike should raise stations.t5C"
    print(
        f"[PASS] 9. C-1 stations temperatures (takeoff): "
        f"t3={st_to['t3C']}C, t4={st_to['t4C']}C, t45={st_to['t45C']}C, t5={st_to['t5C']}C"
    )

    # 10. C3 fanD geometric scaling verification (F ~ fanD^2)
    fd_base = data["fanDTest"]["base"]
    fd_big = data["fanDTest"]["bigger"]
    ratio = fd_big["F"] / fd_base["F"]
    assert fd_big["model"] == "cycle" and fd_big["extendedDofActive"] is True
    assert abs(ratio - 1.08 ** 2) < 1e-4, f"Expected F ratio ~ 1.08^2 (1.1664), got {ratio}"
    print(
        f"[PASS] 10. C3 fanD=1.08 scaling: F {fd_base['F']:.1f} -> {fd_big['F']:.1f} kN "
        f"(ratio={ratio:.4f}, expected 1.1664)"
    )

    print("\nALL 10 ROLE-C SIMULATION & SKILLS CHECKS PASSED.")


if __name__ == "__main__":
    main()
