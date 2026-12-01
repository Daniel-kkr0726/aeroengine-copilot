"""Fit the demo surrogate model from the teaching-level 0D performance model.

The cycle below is deliberately simple (no component maps, no transients), but it
keeps the physically expected trends: thrust grows with N1/T4 and falls with
altitude; EGT grows with T4 and falls with N1; surge margin shrinks at high T4.

Run:
    python tools/fit_surrogate.py
Outputs:
    assets/surrogate.js   (window.SURROGATE = {...})
"""

import json
import math
import os

import numpy as np

R = 287.05
CP = 1004.5
GAMMA = 1.4
LHV = 43.0e6


def isa(h):
    t = 288.15 - 0.0065 * h
    p = 101325.0 * (t / 288.15) ** 5.25588
    return t, p


def cycle(n1, h, ma, t4max):
    """Teaching-level turbofan deck. Returns [thrust_kN, sfc, egt_C, sm_hpc, sm_fan]."""
    n = n1 / 100.0
    t0, p0 = isa(h)
    a0 = math.sqrt(GAMMA * R * t0)
    v0 = ma * a0
    tt0 = t0 * (1.0 + 0.2 * ma * ma)
    pt0 = p0 * (tt0 / t0) ** 3.5
    sigma = pt0 / 101325.0

    mdot = 360.0 * n ** 1.15 * sigma ** 0.55 * math.sqrt(288.15 / tt0) * (1.0 + 0.05 * ma)
    fpr = 1.18 + 0.42 * n ** 2
    opr = 7.0 + 30.0 * n ** 2
    bpr = 5.6 - 1.4 * n

    # fuel schedule: idle T4 is much lower than max T4
    t4 = 950.0 + (t4max - 950.0) * n ** 1.1

    tt13 = tt0 * (1.0 + (fpr ** 0.2857 - 1.0) / 0.90)
    tt3 = tt13 * (1.0 + (opr ** 0.2857 - 1.0) / 0.88)
    dt_core = tt3 - tt13
    dt_fan = tt13 - tt0
    dt_turb = dt_core + (1.0 + bpr) * dt_fan * 0.98
    tt5 = max(t4 - dt_turb / 0.99, 650.0)

    tr = max(0.30, 1.0 - dt_turb / (0.90 * t4))
    pt5 = pt0 * fpr * opr * tr ** 3.5
    mcore = mdot / (1.0 + bpr)
    mby = mdot - mcore

    npr = pt5 / p0
    if npr > 1.85:
        t5 = tt5 * (2.0 / (GAMMA + 1.0))
        v5 = math.sqrt(GAMMA * R * t5)
        p5 = pt5 / 1.85
        rho5 = p5 / (R * t5)
        a5 = mcore / (rho5 * v5)
        fcore = mcore * (v5 - v0) + (p5 - p0) * a5
    else:
        v5 = math.sqrt(2.0 * CP * tt5 * (1.0 - (1.0 / npr) ** 0.2857))
        fcore = mcore * (v5 - v0)

    pt13 = pt0 * fpr
    nprb = pt13 / p0
    if nprb > 1.85:
        t13 = tt13 * (2.0 / (GAMMA + 1.0))
        v13 = math.sqrt(GAMMA * R * t13)
        p13 = pt13 / 1.85
        rho13 = p13 / (R * t13)
        a13 = mby / (rho13 * v13)
        ffan = mby * (v13 - v0) + (p13 - p0) * a13
    else:
        v13 = math.sqrt(2.0 * CP * tt13 * (1.0 - (1.0 / nprb) ** 0.2857))
        ffan = mby * (v13 - v0)

    thrust = 0.96 * (fcore + ffan) / 1000.0
    mf = 1.45 * mcore * CP * (t4 - tt3) / (LHV * 0.995)
    sfc = mf / max(thrust, 1.0) * 3600.0
    egt = tt5 - 273.15
    sm_hpc = 34.0 - 8.0 * n - 14.0 * (t4 - 1200.0) / 700.0 - 4.0 * ma
    sm_fan = 30.0 - 6.0 * n - 6.0 * (t4 - 1200.0) / 700.0 - 3.0 * ma
    return [thrust, sfc, egt, sm_hpc, sm_fan]


def exponents():
    out = []
    for a in range(6):
        for b in range(6 - a):
            for c in range(6 - a - b):
                for d in range(6 - a - b - c):
                    out.append([a, b, c, d])
    return out


RANGES = {"n1": [20.0, 100.0], "h": [0.0, 11000.0], "ma": [0.0, 0.85], "t4": [1600.0, 1950.0]}
KEYS = ["n1", "h", "ma", "t4"]
EXPS = exponents()


def design(rng, count):
    raw = np.empty((count, 4))
    for j in range(4):
        raw[:, j] = rng.random(count)
    # Latin-hypercube style: one sample per stratum per dimension
    for j in range(4):
        order = rng.permutation(count)
        raw[order, j] = (np.arange(count) + rng.random(count)) / count
    out = np.empty_like(raw)
    for j, k in enumerate(KEYS):
        lo, hi = RANGES[k]
        out[:, j] = lo + raw[:, j] * (hi - lo)
    return out


def features(x):
    xn = np.empty_like(x)
    for j, k in enumerate(KEYS):
        lo, hi = RANGES[k]
        xn[:, j] = 2.0 * (x[:, j] - lo) / (hi - lo) - 1.0
    cols = [np.ones(len(x))]
    for e in EXPS[1:]:
        cols.append(np.prod(xn ** np.array(e, dtype=float), axis=1))
    return np.column_stack(cols)


def main():
    rng = np.random.default_rng(20261128)
    xs = design(rng, 4000)
    ys = np.array([cycle(*row) for row in xs])
    xs_test = design(rng, 800)
    ys_test = np.array([cycle(*row) for row in xs_test])

    a = features(xs)
    a_test = features(xs_test)
    coeffs = {}
    metrics = {}
    names = ["thrust_kN", "sfc", "egt_C", "sm_hpc", "sm_fan"]
    for i, name in enumerate(names):
        w, *_ = np.linalg.lstsq(a, ys[:, i], rcond=None)
        pred = a_test @ w
        err = pred - ys_test[:, i]
        scale = max(float(np.mean(np.abs(ys_test[:, i]))), 1e-9)
        ss_res = float(np.sum(err ** 2))
        ss_tot = float(np.sum((ys_test[:, i] - np.mean(ys_test[:, i])) ** 2))
        r2 = 1.0 - ss_res / ss_tot if ss_tot > 1e-12 else 1.0
        metrics[name] = {
            "rmse": float(np.sqrt(np.mean(err ** 2))),
            "rmse_pct": float(np.sqrt(np.mean(err ** 2)) / scale * 100.0),
            "max_abs": float(np.max(np.abs(err))),
            "max_pct": float(np.max(np.abs(err)) / scale * 100.0),
            "r2": r2,
        }
        coeffs[name] = [round(float(v), 10) for v in w]

    payload = {
        "meta": {
            "generated": "2026-11-30",
            "inputs": RANGES,
            "order": KEYS,
            "outputs": names,
            "samples": 4000,
            "test_samples": 800,
            "terms": EXPS,
            "metrics": metrics,
            "note": "Teaching-level surrogate fitted offline from the simplified 0D deck; not real engine data.",
        },
        "weights": coeffs,
    }

    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    out = os.path.join(root, "assets", "surrogate.js")
    with open(out, "w", encoding="utf-8") as f:
        f.write("// Auto-generated by tools/fit_surrogate.py -- do not edit by hand.\n")
        f.write("window.SURROGATE = ")
        json.dump(payload, f, ensure_ascii=False, indent=1)
        f.write(";\n")

    print("wrote", out)
    for name in names:
        m = metrics[name]
        print(
            f"{name:10s} RMSE {m['rmse']:.4f} ({m['rmse_pct']:.2f}%)  "
            f"max {m['max_abs']:.4f} ({m['max_pct']:.2f}%)  R2 {m['r2']:.6f}"
        )

    presets = [
        ("idle", [27.0, 0.0, 0.0, 1880.0]),
        ("cruise", [82.0, 10668.0, 0.78, 1820.0]),
        ("takeoff", [100.0, 0.0, 0.25, 1920.0]),
        ("bird_base", [85.0, 1200.0, 0.32, 1900.0]),
    ]
    print("\n--- Preset comparison (0D cycle vs surrogate) ---")
    for label, row in presets:
        c_val = cycle(*row)
        f_row = features(np.array([row]))[0]
        s_val = [float(f_row @ np.array(coeffs[n])) for n in names]
        print(f"{label:10s} cycle    ", [round(v, 2) for v in c_val])
        print(f"{label:10s} surrogate", [round(v, 2) for v in s_val])


if __name__ == "__main__":
    main()

