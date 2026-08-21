#!/usr/bin/env python3
"""
Numeric regression harness for the v2 keyframe work.

Nothing here launches a viewer — every check is pure arithmetic.

  # BEFORE editing, on a pristine checkout:
  python src/web/tools/regression_check.py --write-baseline <baseline.json>

  # AFTER editing:
  python src/web/tools/regression_check.py --baseline <baseline.json>

Part A  every action registered in src/main.py is instantiated exactly the
        way main.py does it, then update(t) is sampled on a dense grid and
        hashed.  Post-change hashes must match the baseline bit for bit.

Part B  the playback interpolation schedule (step counts + easing alphas)
        for a v1 keyframe file must match the pre-change 200-step
        smoothstep ramp, and a v2 file asking for duration_s = 2.0 with
        smoothstep easing must produce exactly the same numbers.
"""
import os
import sys
import json
import math
import hashlib
import argparse

_HERE = os.path.dirname(os.path.abspath(__file__))
_SRC = os.path.dirname(os.path.dirname(_HERE))
_ROOT = os.path.dirname(_SRC)
sys.path.insert(0, _SRC)

MODEL_PATH = os.path.join(_ROOT, "models", "g1_29dof.xml")
SALUTE_KF = os.path.join(_ROOT, "keyframes", "Salute.json")

GRID_STEP = 0.01
TAIL_S = 1.0
FALLBACK_DURATION = 10.0


# ── Part A: scripted / recorded actions ────────────────────────────────────
def _instantiate(action_cls):
    """Build an action the way src/main.py builds it (loop=False)."""
    try:
        return action_cls(loop=False)
    except TypeError:
        return action_cls()


def _hex(v):
    return float(v).hex()


def sample_action(action):
    """Sample update(t) over a dense grid; return (duration, per-sample hashes)."""
    duration = action.duration
    if duration is None:
        duration = FALLBACK_DURATION
    n = int(round((duration + TAIL_S) / GRID_STEP)) + 1

    hashes = []
    for i in range(n):
        t = i * GRID_STEP
        pose = action.update(t)
        blob = ";".join(f"{k}={_hex(pose[k])}" for k in sorted(pose))
        hashes.append(hashlib.sha256(blob.encode()).hexdigest()[:16])
    return float(duration), hashes


def collect_actions():
    """{action_name: {"duration":…, "hashes":[…], "digest":…}} for every action."""
    import main  # noqa: E402  (src is on sys.path)

    out = {}
    for name, cls in main.ACTIONS.items():
        action = _instantiate(cls)
        duration, hashes = sample_action(action)
        out[name] = {
            "duration": _hex(duration),
            "n": len(hashes),
            "hashes": hashes,
            "digest": hashlib.sha256("".join(hashes).encode()).hexdigest(),
        }
    return out


# ── Part B: playback interpolation schedule ────────────────────────────────
def _model_timestep():
    import mujoco
    model = mujoco.MjModel.from_xml_path(MODEL_PATH)
    return float(model.opt.timestep)


def legacy_playback_schedule():
    """The pre-change schedule, written out literally: 200 smoothstep alphas."""
    import playback
    steps = playback.STEPS_PER_TRANSITION
    alphas = [playback._smoothstep(step / steps) for step in range(steps)]
    return {"steps": steps, "alphas": [_hex(a) for a in alphas]}


def _v2_doc_from(doc, duration_s, easing):
    out = {
        "version": 2,
        "joint_names": doc["joint_names"],
        "frames": [dict(fr) for fr in doc["frames"]],
    }
    for fr in out["frames"]:
        fr["duration_s"] = duration_s
        fr["easing"] = easing
    return out


def current_playback_schedule(doc, timestep):
    """Schedule produced by the (possibly refactored) playback module."""
    import playback
    home = playback._load_home()
    plan = playback.build_transitions(doc, home, timestep)
    return [
        {
            "steps": tr.steps,
            "easing": tr.easing_name,
            "alphas": [_hex(tr.alpha(s)) for s in range(tr.steps)],
        }
        for tr in plan
    ]


# ── Reporting ──────────────────────────────────────────────────────────────
class Report:

    def __init__(self):
        self.rows = []

    def add(self, part, name, ok, detail=""):
        self.rows.append((part, name, bool(ok), detail))

    @property
    def failures(self):
        return [r for r in self.rows if not r[2]]

    def render(self):
        w = max(len(r[1]) for r in self.rows) if self.rows else 10
        print()
        print(f"{'PART':<6} {'CHECK':<{w}}  RESULT  DETAIL")
        print("-" * (6 + w + 26))
        for part, name, ok, detail in self.rows:
            print(f"{part:<6} {name:<{w}}  {'PASS' if ok else 'FAIL':<6}  {detail}")
        print("-" * (6 + w + 26))
        n_fail = len(self.failures)
        print(f"{len(self.rows) - n_fail}/{len(self.rows)} checks passed"
              f"{'' if n_fail == 0 else f' — {n_fail} FAILED'}")
        print()


def write_baseline(path):
    baseline = {
        "actions": collect_actions(),
        "playback_v1": legacy_playback_schedule(),
        "timestep": _hex(_model_timestep()),
    }
    with open(path, "w", encoding="utf-8") as f:
        json.dump(baseline, f)
    print(f"Baseline written: {path}")
    print(f"  actions      : {len(baseline['actions'])}")
    print(f"  playback v1  : {baseline['playback_v1']['steps']} steps")
    print(f"  model dt     : {float.fromhex(baseline['timestep'])}")


def check(path):
    with open(path, encoding="utf-8") as f:
        baseline = json.load(f)

    report = Report()

    # ── Part A ────────────────────────────────────────────────────────────
    current = collect_actions()
    for name in sorted(set(baseline["actions"]) | set(current)):
        old = baseline["actions"].get(name)
        new = current.get(name)
        if old is None:
            report.add("A", name, False, "action is new (not in baseline)")
            continue
        if new is None:
            report.add("A", name, False, "action disappeared")
            continue
        if old["digest"] == new["digest"]:
            report.add("A", name, True, f"{new['n']} samples identical")
            continue
        first = next(
            (i for i, (a, b) in enumerate(zip(old["hashes"], new["hashes"]))
             if a != b),
            min(len(old["hashes"]), len(new["hashes"])),
        )
        report.add("A", name, False,
                   f"first mismatch at t={first * GRID_STEP:.2f}s")

    # ── Part B ────────────────────────────────────────────────────────────
    timestep = _model_timestep()
    report.add("B", "model timestep", _hex(timestep) == baseline["timestep"],
               f"dt={timestep}")

    with open(SALUTE_KF, encoding="utf-8") as f:
        doc_v1 = json.load(f)

    base_alphas = baseline["playback_v1"]["alphas"]
    base_steps = baseline["playback_v1"]["steps"]

    try:
        plan_v1 = current_playback_schedule(doc_v1, timestep)
    except Exception as exc:  # noqa: BLE001
        report.add("B", "v1 schedule", False, f"error: {exc}")
        plan_v1 = None

    if plan_v1 is not None:
        n_expected = len(doc_v1["frames"])
        ok_len = len(plan_v1) == n_expected
        report.add("B", "v1 transition count", ok_len,
                   f"{len(plan_v1)} transitions (home + {n_expected - 1})")
        ok_steps = all(tr["steps"] == base_steps for tr in plan_v1)
        report.add("B", "v1 step counts", ok_steps,
                   f"all == {base_steps}")
        ok_alphas = all(tr["alphas"] == base_alphas for tr in plan_v1)
        report.add("B", "v1 alphas bitwise", ok_alphas,
                   f"{len(base_alphas)} alphas per transition")
        ok_easing = all(tr["easing"] == "smoothstep" for tr in plan_v1)
        report.add("B", "v1 default easing", ok_easing, "smoothstep")

    doc_v2 = _v2_doc_from(doc_v1, 2.0, "smoothstep")
    try:
        plan_v2 = current_playback_schedule(doc_v2, timestep)
    except Exception as exc:  # noqa: BLE001
        report.add("B", "v2 schedule", False, f"error: {exc}")
        plan_v2 = None

    if plan_v2 is not None:
        ok = (all(tr["steps"] == base_steps for tr in plan_v2)
              and all(tr["alphas"] == base_alphas for tr in plan_v2))
        report.add("B", "v2 2.0s smoothstep == v1", ok,
                   f"{plan_v2[0]['steps']} steps, alphas identical")

    # A v2 file with genuinely custom timing must actually change the plan.
    doc_v2b = _v2_doc_from(doc_v1, 0.5, "linear")
    try:
        plan_v2b = current_playback_schedule(doc_v2b, timestep)
        want = max(1, round(0.5 / (10 * timestep)))
        ok = all(tr["steps"] == want for tr in plan_v2b)
        alphas_linear = [_hex(s / want) for s in range(want)]
        ok = ok and all(tr["alphas"] == alphas_linear for tr in plan_v2b)
        report.add("B", "v2 0.5s linear", ok, f"{want} steps, alpha == t")
    except Exception as exc:  # noqa: BLE001
        report.add("B", "v2 0.5s linear", False, f"error: {exc}")

    # ── Part C: easing formulas ───────────────────────────────────────────
    try:
        from easing import EASINGS, get_easing
        expected = {
            "linear": lambda t: t,
            "smoothstep": lambda t: t * t * (3 - 2 * t),
            "cosine": lambda t: (1 - math.cos(math.pi * t)) / 2,
            "ease_in": lambda t: t * t,
            "ease_out": lambda t: 1 - (1 - t) ** 2,
        }
        grid = [i / 1000 for i in range(1001)]
        for name, fn in expected.items():
            got = EASINGS.get(name)
            ok = got is not None and all(got(t) == fn(t) for t in grid)
            report.add("C", f"easing {name}", ok, "1001 points bitwise")
        report.add("C", "get_easing(None)", get_easing(None) is EASINGS["smoothstep"],
                   "→ smoothstep")
        report.add("C", "get_easing('nope')",
                   get_easing("nope") is EASINGS["smoothstep"],
                   "→ smoothstep (warns)")
    except Exception as exc:  # noqa: BLE001
        report.add("C", "easing module", False, f"error: {exc}")

    report.render()
    return 0 if not report.failures else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write-baseline", metavar="PATH")
    parser.add_argument("--baseline", metavar="PATH")
    args = parser.parse_args()

    if args.write_baseline:
        write_baseline(args.write_baseline)
        return 0
    if not args.baseline:
        parser.error("pass --baseline PATH or --write-baseline PATH")
    return check(args.baseline)


if __name__ == "__main__":
    sys.exit(main())
