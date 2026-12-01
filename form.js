"use strict";
/*
 * Form check core: rep counting and form review from MediaPipe pose landmarks.
 * A plain JS port of Clyde's Kotlin core (adhd-buddy app/src/main/java/com/michael/adhdbuddy/form:
 * Pose.kt, Pattern.kt, RepCounter.kt, FormRules.kt, SetReport.kt, Analyzer.kt). Same signals, thresholds,
 * flags and messages; tests/form_parity.mjs checks it against the Kotlin results on the same landmark clips.
 *
 * Kotlin keeps landmarks as 32-bit floats and does some arithmetic in floats; Math.fround reproduces that
 * where it can change a result.
 *
 * Frame: { t: ms from set start, lm: [] or 33 landmarks { x, y, z, v, wx, wy, wz } (x, y image 0..1, y down;
 * v visibility; w* world coords in meters, NaN when missing) }.
 */
(function (root) {
  const F = Math.fround;
  const R2D = 180 / Math.PI;
  const D2R = Math.PI / 180;

  // ---------------- Pose.kt ----------------
  const P = {
    NOSE: 0, L_SHOULDER: 11, R_SHOULDER: 12, L_ELBOW: 13, R_ELBOW: 14, L_WRIST: 15, R_WRIST: 16, L_HIP: 23, R_HIP: 24,
    L_KNEE: 25, R_KNEE: 26, L_ANKLE: 27, R_ANKLE: 28, L_HEEL: 29, R_HEEL: 30, L_FOOT: 31, R_FOOT: 32,
  };
  P.BODY = [P.NOSE, P.L_SHOULDER, P.R_SHOULDER, P.L_ELBOW, P.R_ELBOW, P.L_WRIST, P.R_WRIST, P.L_HIP, P.R_HIP,
    P.L_KNEE, P.R_KNEE, P.L_ANKLE, P.R_ANKLE, P.L_HEEL, P.R_HEEL, P.L_FOOT, P.R_FOOT];

  /** A landmark with its numbers stored as 32-bit floats, like Kotlin's Lm. */
  function lm(x, y, z, v, wx = NaN, wy = NaN, wz = NaN) {
    return { x: F(x), y: F(y), z: F(z), v: F(v), wx: F(wx), wy: F(wy), wz: F(wz) };
  }
  const BLANK = lm(0, 0, 0, 0);
  const hasWorld = (l) => !isNaN(l.wx) && !isNaN(l.wy) && !isNaN(l.wz);
  const hasBody = (f) => f.lm.length > P.R_FOOT;

  // 3D vectors as [x, y, z]
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const len = (a) => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
  const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

  const Geo = {
    p(f, i) { const l = f.lm[i]; return hasWorld(l) ? [l.wx, l.wy, l.wz] : [l.x, l.y, 0]; },
    mid(f, a, b) { return mul(add(Geo.p(f, a), Geo.p(f, b)), 0.5); },
    angleV(u, w) {
      const nu = len(u), nw = len(w);
      if (nu < 1e-9 || nw < 1e-9) return NaN;
      return Math.acos(clamp(dot(u, w) / nu / nw, -1, 1)) * R2D;
    },
    angle(f, a, b, c) { const pb = Geo.p(f, b); return Geo.angleV(sub(Geo.p(f, a), pb), sub(Geo.p(f, c), pb)); },
    torsoLen(f) { return len(sub(Geo.mid(f, P.L_SHOULDER, P.R_SHOULDER), Geo.mid(f, P.L_HIP, P.R_HIP))); },
    facing(f) {
      const feet = Math.min(f.lm[P.L_FOOT].v, f.lm[P.R_FOOT].v, f.lm[P.L_HEEL].v, f.lm[P.R_HEEL].v) >= F(0.5);
      const d = feet ? sub(Geo.mid(f, P.L_FOOT, P.R_FOOT), Geo.mid(f, P.L_HEEL, P.R_HEEL))
        : sub(Geo.p(f, P.NOSE), Geo.mid(f, P.L_SHOULDER, P.R_SHOULDER));
      const n = Math.sqrt(d[0] * d[0] + d[2] * d[2]);
      return n > 1e-6 ? [d[0] / n, 0, d[2] / n] : [0, 0, 0];
    },
    signedLean(f, fac) {
      const v = sub(Geo.mid(f, P.L_SHOULDER, P.R_SHOULDER), Geo.mid(f, P.L_HIP, P.R_HIP));
      return Math.atan2(v[0] * fac[0] + v[2] * fac[2], -v[1]) * R2D;
    },
  };

  const num = (a, b) => a - b;
  const Smooth = {
    median5(xs) {
      const out = new Array(xs.length);
      for (let i = 0; i < xs.length; i++) {
        if (isNaN(xs[i])) { out[i] = NaN; continue; }
        const w = [];
        for (let j = Math.max(0, i - 2); j <= Math.min(xs.length - 1, i + 2); j++) if (!isNaN(xs[j])) w.push(xs[j]);
        w.sort(num);
        out[i] = w[w.length >> 1];
      }
      return out;
    },
    centered(ts, raw, winMs) {
      const xs = Smooth.median5(raw);
      const out = new Array(xs.length);
      const half = winMs / 2;
      for (let i = 0; i < xs.length; i++) {
        if (isNaN(xs[i])) { out[i] = NaN; continue; }
        let s = 0, c = 0, j = i;
        while (j >= 0 && ts[i] - ts[j] <= half) { if (!isNaN(xs[j])) { s += xs[j]; c++; } j--; }
        j = i + 1;
        while (j < xs.length && ts[j] - ts[i] <= half) { if (!isNaN(xs[j])) { s += xs[j]; c++; } j++; }
        out[i] = s / c;
      }
      return out;
    },
    pct(xs, p) {
      const v = xs.filter((x) => !isNaN(x)).sort(num);
      if (!v.length) return NaN;
      const k = ((v.length - 1) * p) / 100;
      const f = Math.trunc(k), c = Math.min(f + 1, v.length - 1);
      return v[f] + (v[c] - v[f]) * (k - f);
    },
    ema(prev, x, dtMs, tauMs) { return isNaN(prev) ? x : prev + (x - prev) * (1 - Math.exp(-dtMs / tauMs)); },
    stdev(xs) {
      if (xs.length < 2) return 0;
      const m = avg(xs);
      let s = 0;
      for (const x of xs) s += (x - m) * (x - m);
      return Math.sqrt(s / (xs.length - 1));
    },
  };
  function avg(xs) { let s = 0; for (const x of xs) s += x; return s / xs.length; }
  /** Kotlin's DoubleArray.maxOrNull(): NaN if any value is NaN. */
  function maxOrNull(xs) {
    if (!xs.length) return null;
    let m = xs[0];
    for (const x of xs) { if (isNaN(x)) return NaN; if (x > m) m = x; }
    return m;
  }

  // ---------------- Pattern.kt ----------------
  const Pattern = ["SQUAT", "HINGE", "LUNGE", "PRESS_OVERHEAD", "PRESS_HORIZONTAL", "PUSH_UP", "CURL", "RAISE_LATERAL", "PULL_VERTICAL", "ROW", "UNKNOWN"];

  const mkJ = (name, left, right, isAngle) => ({ name, left, right, isAngle });
  const Joint = {
    KNEE: mkJ("KNEE", [P.L_HIP, P.L_KNEE, P.L_ANKLE], [P.R_HIP, P.R_KNEE, P.R_ANKLE], true),
    HIP: mkJ("HIP", [P.L_SHOULDER, P.L_HIP, P.L_KNEE], [P.R_SHOULDER, P.R_HIP, P.R_KNEE], true),
    ELBOW: mkJ("ELBOW", [P.L_SHOULDER, P.L_ELBOW, P.L_WRIST], [P.R_SHOULDER, P.R_ELBOW, P.R_WRIST], true),
    SHOULDER: mkJ("SHOULDER", [P.L_HIP, P.L_SHOULDER, P.L_ELBOW], [P.R_HIP, P.R_SHOULDER, P.R_ELBOW], true),
    SPREAD: mkJ("SPREAD", [P.L_SHOULDER, P.L_WRIST], [P.R_SHOULDER, P.R_WRIST], false),
    RISE: mkJ("RISE", [P.L_SHOULDER, P.L_HIP], [P.R_SHOULDER, P.R_HIP], false),
    KNEE_RISE: mkJ("KNEE_RISE", [P.L_SHOULDER, P.L_HIP, P.L_KNEE], [P.R_SHOULDER, P.R_HIP, P.R_KNEE], false),
    SHRUG: mkJ("SHRUG", [P.NOSE, P.L_SHOULDER, P.L_HIP], [P.NOSE, P.R_SHOULDER, P.R_HIP], false),
    PRESS_HEIGHT: mkJ("PRESS_HEIGHT", [P.L_SHOULDER, P.L_ELBOW, P.L_WRIST], [P.R_SHOULDER, P.R_ELBOW, P.R_WRIST], false),
    HAND_DROP: mkJ("HAND_DROP", [P.L_SHOULDER, P.L_ELBOW, P.L_WRIST], [P.R_SHOULDER, P.R_ELBOW, P.R_WRIST], false),
    // BigMike additions (not in the Kotlin core): lifts of the BigMike plan that its setups don't cover.
    /** Ankle angle (knee, ankle, toe): calf raises on the leg press, where the body doesn't rise. */
    ANKLE: mkJ("ANKLE", [P.L_KNEE, P.L_ANKLE, P.L_FOOT], [P.R_KNEE, P.R_ANKLE, P.R_FOOT], true),
    /** Distance between the knees as % of hip width (world coords): hip abduction. */
    KNEE_SPREAD: mkJ("KNEE_SPREAD", [P.L_HIP, P.L_KNEE], [P.R_HIP, P.R_KNEE], false),
  };
  const ANGLES = [Joint.KNEE, Joint.HIP, Joint.ELBOW, Joint.SHOULDER];

  const spec = (joint, combine, startHigh, startDeg, targetDeg, minRom, concentricFirst) =>
    ({ joint, combine, startHigh, startDeg, targetDeg, minRom, concentricFirst });

  /** Lower-cased name with spaces around it, '-' and '_' as spaces (Kotlin's `n`). */
  const norm = (name) => " " + String(name).toLowerCase().replace(/-/g, " ").replace(/_/g, " ") + " ";
  const hasAny = (n, ks) => ks.some((k) => n.includes(k));

  const Patterns = {
    spec(p) {
      switch (p) {
        case "SQUAT": return spec(Joint.KNEE, "MEAN", true, 170, 95, 35, false);
        case "LUNGE": return spec(Joint.KNEE, "MEAN", true, 170, 95, 35, false);
        case "HINGE": return spec(Joint.HIP, "MEAN", true, 170, 100, 35, false);
        case "PRESS_OVERHEAD": return spec(Joint.ELBOW, "MEAN", false, 75, 165, 40, true);
        case "PRESS_HORIZONTAL": return spec(Joint.ELBOW, "MEAN", true, 165, 85, 35, false);
        case "PUSH_UP": return spec(Joint.ELBOW, "MEAN", true, 165, 85, 35, false);
        case "CURL": return spec(Joint.ELBOW, "MIN", true, 160, 55, 45, true);
        case "RAISE_LATERAL": return spec(Joint.SHOULDER, "MAX", false, 20, 85, 30, true);
        case "PULL_VERTICAL": return spec(Joint.ELBOW, "MEAN", true, 160, 75, 35, true);
        case "ROW": return spec(Joint.ELBOW, "MEAN", true, 160, 80, 35, true);
        default: return spec(Joint.KNEE, "MEAN", true, 170, 95, 35, false);
      }
    },
    unknownSpec(j) {
      if (j === Joint.KNEE) return Patterns.spec("SQUAT");
      if (j === Joint.HIP) return Patterns.spec("HINGE");
      if (j === Joint.ELBOW) return spec(Joint.ELBOW, "MEAN", true, 160, 70, 35, false);
      if (j === Joint.SHOULDER) return spec(Joint.SHOULDER, "MEAN", false, 20, 85, 35, false);
      throw new Error("not an angle: " + j.name);
    },
    /** BigMike lifts the Kotlin core has no setup for. Checked before the core's own rules. */
    extraSpec(n) {
      if (hasAny(n, ["leg press calf"])) return spec(Joint.ANKLE, "MEAN", false, 100, 135, 15, true);
      if (hasAny(n, ["hip abduction", "abductor"])) return spec(Joint.KNEE_SPREAD, "MEAN", false, 110, 180, 25, true);
      if (hasAny(n, ["straight arm pulldown", "straight arm pull down", "stiff arm pulldown"]))
        return spec(Joint.SHOULDER, "MEAN", true, 150, 25, 35, true);
      return null;
    },
    countSpec(exercise) {
      const n = norm(exercise);
      const has = (...ks) => hasAny(n, ks);
      const extra = Patterns.extraSpec(n);
      if (extra) return extra;
      const p = Patterns.forExercise(exercise);
      const one = has("single arm", "one arm", "1 arm", "single leg", "one leg", "alternating");
      if (has("calf")) return has("seated") ? spec(Joint.KNEE_RISE, "MEAN", false, 0, 15, 10, true) : spec(Joint.RISE, "MEAN", false, 0, 15, 10, true);
      if (has("shrug")) return spec(Joint.SHRUG, "MEAN", true, 35, 20, 8, true);
      if (has("reverse pec", "reverse fly", "rear delt fly", "rear delt raise", "reverse flye", "rear fly")) return spec(Joint.SPREAD, "MEAN", false, 80, 250, 60, true);
      if (has("pec deck", " fly ", " flye", " flys", " flies", "crossover")) return spec(Joint.SPREAD, "MEAN", true, 250, 80, 60, true);
      if (has("leg curl", "hamstring curl", "nordic")) return spec(Joint.KNEE, "MEAN", true, 160, 80, 35, true);
      if (has("leg extension")) return spec(Joint.KNEE, "MEAN", false, 90, 165, 35, true);
      if (has("leg press", "hack squat", "hack ")) return spec(Joint.KNEE, "MEAN", true, 150, 90, 25, false);
      if (has("overhead", "skull", "french press") && has("tricep", "extension", "skull", "french")) return spec(Joint.ELBOW, "MEAN", false, 70, 160, 25, true);
      if (has("triceps", "tricep", "pushdown", "push down", "kickback")) return spec(Joint.ELBOW, "MEAN", false, 80, 165, 25, true);
      if (p === "PRESS_HORIZONTAL" && !has(" dip", "dips", "machine", "chest press", "cable", "smith") && !one) return spec(Joint.PRESS_HEIGHT, "MEAN", true, 180, 30, 50, false);
      if (has("crunch", "sit up", "situp")) return spec(Joint.HIP, "MEAN", true, 110, 70, 20, true);
      if (has("leg raise", "knee raise", "toes to bar")) return spec(Joint.HIP, "MEAN", true, 170, 95, 35, true);
      if (p === "UNKNOWN") return null;
      if (one && (p === "ROW" || p === "CURL" || p === "PRESS_OVERHEAD" || p === "PRESS_HORIZONTAL")) {
        const s = Patterns.spec(p);
        return { ...s, combine: s.startHigh ? "MIN" : "MAX" };
      }
      return Patterns.spec(p);
    },
    drawnJoint(p) {
      if (p === "SQUAT" || p === "LUNGE" || p === "UNKNOWN") return Joint.KNEE;
      if (p === "HINGE") return Joint.HIP;
      if (p === "RAISE_LATERAL") return Joint.SHOULDER;
      return Joint.ELBOW;
    },
    forExercise(name) {
      const n = norm(name);
      const has = (...ks) => hasAny(n, ks);
      // BigMike additions: shoulder-only lifts that would otherwise read as a pull-up or nothing
      if (has("straight arm pulldown", "straight arm pull down", "stiff arm pulldown", "hip abduction", "abductor")) return "UNKNOWN";
      if (has("triceps", "tricep", "pushdown", "skull", "kickback")) return "UNKNOWN";
      if (has("leg curl", "hamstring curl", "nordic")) return "UNKNOWN";
      if (has("leg extension", "calf", "shrug", "crunch", "leg raise", "knee raise", "plank", "sit up", "situp")) return "UNKNOWN";
      if (has("pec deck", " fly ", " flye", " flys", "crossover")) return "UNKNOWN";
      if (has("split squat", "bulgarian", "lunge", "step up", "stepup", "pistol")) return "LUNGE";
      if (has("squat", "leg press", "hack ")) return "SQUAT";
      if (has("deadlift", " rdl", "romanian", "good morning", "back extension", "hyperextension",
        "hip thrust", "glute bridge", "pull through", "kettlebell swing", " kb swing", "rack pull")) return "HINGE";
      if (has("push up", "pushup", "press up")) return "PUSH_UP";
      if (has("overhead", "shoulder press", "military", " ohp", "push press", "arnold", "landmine press")) return "PRESS_OVERHEAD";
      if (has("bench", "chest press", "floor press", " dip", "dips ", "incline press", "decline press",
        "dumbbell press", "db press", "incline dumbbell press", "flat dumbbell press")) return "PRESS_HORIZONTAL";
      if (has("pull up", "pullup", "chin up", "chinup", "pulldown", "pull down", "lat pull", "muscle up")) return "PULL_VERTICAL";
      if (has("face pull", "upright row", " row", "rows ")) return "ROW";
      if (has("curl")) return "CURL";
      if (has("lateral raise", "side raise", "front raise", "y raise", "lateral")) return "RAISE_LATERAL";
      if (has("press")) return "PRESS_HORIZONTAL";
      return "UNKNOWN";
    },
    suggestedView(p) {
      if (p === "CURL" || p === "RAISE_LATERAL" || p === "PULL_VERTICAL") return "FRONT";
      if (p === "UNKNOWN") return "ANGLED";
      return "SIDE";
    },
    setupTip(p) {
      switch (p) {
        case "SQUAT": case "HINGE": case "LUNGE": return "Put the phone at hip height to your side, whole body in view.";
        case "PUSH_UP": case "PRESS_HORIZONTAL": return "Put the phone low and to your side, head to feet in view.";
        case "PRESS_OVERHEAD": return "Put the phone to your side, hands overhead still in view.";
        case "CURL": return "Face the phone or turn a little to the side, arms and hips in view.";
        case "RAISE_LATERAL": return "Face the phone, arms and hips in view.";
        case "PULL_VERTICAL": return "Face the phone from a few steps back, bar and feet in view.";
        case "ROW": return "Put the phone to your side, arms and hips in view.";
        default: return "Put the phone where it sees your whole body.";
      }
    },
  };

  // ---------------- RepCounter.kt: Signals, Meter ----------------
  /** The points a signal needs, in the order a Java HashSet of small ints iterates them (it matters for float sums). */
  const neededCache = new Map();
  function needed(j) {
    let r = neededCache.get(j);
    if (r) return r;
    const ins = [];
    for (const k of [...j.left, ...j.right, P.L_SHOULDER, P.R_SHOULDER]) if (!ins.includes(k)) ins.push(k);
    r = ins.map((k, i) => [k, i]).sort((a, b) => (a[0] & 15) - (b[0] & 15) || a[1] - b[1]).map((a) => a[0]);
    neededCache.set(j, r);
    return r;
  }

  const VIS_MIN = F(0.5);
  const VIS_SIDE = F(VIS_MIN * F(0.6));
  const Signals = {
    VIS_MIN,
    bodyOk(f, j) {
      if (!hasBody(f)) return false;
      const need = needed(j);
      let vs = 0;
      for (const k of need) {
        const l = f.lm[k];
        const top = k === P.L_WRIST || k === P.R_WRIST ? F(-0.15) : F(-0.02);
        if (l.x < F(-0.02) || l.x > F(1.02) || l.y < top || l.y > F(1.02)) return false;
        vs = F(vs + l.v);
      }
      return F(vs / need.length) >= VIS_MIN;
    },
    angle(f, j, c, side = 0) {
      if (!j.isAngle) return NaN;
      if (!Signals.bodyOk(f, j)) return NaN;
      const vl = Signals.sideVis(f, j, -1), vr = Signals.sideVis(f, j, 1);
      const al = Geo.angle(f, j.left[0], j.left[1], j.left[2]);
      const ar = Geo.angle(f, j.right[0], j.right[1], j.right[2]);
      if (side === 0 && vl >= VIS_MIN && vr >= VIS_MIN) return c === "MIN" ? Math.min(al, ar) : c === "MAX" ? Math.max(al, ar) : (al + ar) / 2;
      if (side === -1) return vl >= VIS_SIDE ? al : NaN;
      if (side === 1) return vr >= VIS_SIDE ? ar : NaN;
      if (Math.max(vl, vr) >= VIS_SIDE) return vl >= vr ? al : ar;
      return NaN;
    },
    sideVis(f, j, side) {
      const ids = side < 0 ? j.left : j.right;
      let m = Infinity;
      for (const i of ids) m = Math.min(m, f.lm[i].v);
      return m;
    },
    handDrop(f) {
      if (!Signals.bodyOk(f, Joint.ELBOW)) return NaN;
      let sum = 0, n = 0;
      for (const s of [Joint.ELBOW.left, Joint.ELBOW.right]) {
        const v = Math.min(f.lm[s[0]].v, f.lm[s[1]].v, f.lm[s[2]].v);
        if (v >= VIS_SIDE) { sum += F(f.lm[s[2]].y - f.lm[s[0]].y); n++; }
      }
      return n === 0 ? NaN : sum / n;
    },
    handAngle(d, ref) { return isNaN(d) || isNaN(ref) || ref <= 1e-3 ? NaN : 180 * clamp(d / ref, 0, 1.2); },
    imgY(f, ...ids) { let s = 0; for (const i of ids) s += f.lm[i].y; return s / ids.length; },
    torsoImg(f) {
      const sx = F(f.lm[P.L_SHOULDER].x + f.lm[P.R_SHOULDER].x) / 2, sy = Signals.imgY(f, P.L_SHOULDER, P.R_SHOULDER);
      const hx = F(f.lm[P.L_HIP].x + f.lm[P.R_HIP].x) / 2, hy = Signals.imgY(f, P.L_HIP, P.R_HIP);
      return Math.hypot(sx - hx, sy - hy);
    },
    value(f, j, c, scale = NaN) {
      if (j.isAngle) return Signals.angle(f, j, c);
      if (!Signals.bodyOk(f, j)) return NaN;
      switch (j) {
        case Joint.SPREAD: {
          const sw = len(sub(Geo.p(f, P.L_SHOULDER), Geo.p(f, P.R_SHOULDER)));
          if (sw < 1e-6 || Math.min(f.lm[P.L_WRIST].v, f.lm[P.R_WRIST].v) < VIS_SIDE) return NaN;
          return (100 * len(sub(Geo.p(f, P.L_WRIST), Geo.p(f, P.R_WRIST)))) / sw;
        }
        case Joint.SHRUG: {
          const sh = Signals.imgY(f, P.L_SHOULDER, P.R_SHOULDER);
          const gap = Signals.imgY(f, P.L_HIP, P.R_HIP) - sh;
          return gap < 1e-3 ? NaN : (100 * (sh - f.lm[P.NOSE].y)) / gap;
        }
        case Joint.PRESS_HEIGHT: {
          const ua = (len(sub(Geo.p(f, P.L_SHOULDER), Geo.p(f, P.L_ELBOW))) + len(sub(Geo.p(f, P.R_SHOULDER), Geo.p(f, P.R_ELBOW)))) / 2;
          if (ua < 1e-6) return NaN;
          return (-100 * (Geo.mid(f, P.L_WRIST, P.R_WRIST)[1] - Geo.mid(f, P.L_SHOULDER, P.R_SHOULDER)[1])) / ua;
        }
        case Joint.RISE:
          return isNaN(scale) || scale < 1e-3 ? NaN : (-100 * Signals.imgY(f, P.L_SHOULDER, P.R_SHOULDER, P.L_HIP, P.R_HIP)) / scale;
        case Joint.KNEE_RISE:
          return isNaN(scale) || scale < 1e-3 ? NaN : (-100 * Signals.imgY(f, P.L_KNEE, P.R_KNEE)) / scale;
        case Joint.KNEE_SPREAD: {
          const hw = len(sub(Geo.p(f, P.L_HIP), Geo.p(f, P.R_HIP)));
          if (hw < 1e-6 || Math.min(f.lm[P.L_KNEE].v, f.lm[P.R_KNEE].v) < VIS_SIDE) return NaN;
          return (100 * len(sub(Geo.p(f, P.L_KNEE), Geo.p(f, P.R_KNEE)))) / hw;
        }
        default: return NaN;
      }
    },
  };

  const SCALE_TAU_MS = 3000, SIDE_GAP_ON = F(0.3), SIDE_GAP_OFF = F(0.15);
  /** Frames to the raw signal of one counting setup (shared by the live counter and the whole-set analysis). */
  class Meter {
    constructor(sp) { this.spec = sp; this.scale = NaN; this.lastT = -1; this.side = 0; this.handWin = []; this.handRef = NaN; }
    next(f) {
      const sp = this.spec;
      if (sp.joint === Joint.HAND_DROP) {
        const d = Signals.handDrop(f);
        if (!isNaN(d)) {
          this.handWin.push(d); while (this.handWin.length > 5) this.handWin.shift();
          const md = [...this.handWin].sort(num)[this.handWin.length >> 1];
          if (isNaN(this.handRef) || md > this.handRef) this.handRef = md;
        }
        return Signals.handAngle(d, this.handRef);
      }
      if (sp.joint === Joint.RISE || sp.joint === Joint.KNEE_RISE) {
        if (!hasBody(f) || !Signals.bodyOk(f, sp.joint)) return NaN;
        const tl = Signals.torsoImg(f);
        const dt = this.lastT < 0 ? 0 : f.t - this.lastT;
        this.lastT = f.t;
        if (tl > 1e-3) this.scale = Smooth.ema(this.scale, tl, dt, SCALE_TAU_MS);
      }
      if (sp.joint.isAngle && hasBody(f)) {
        const gap = F(Signals.sideVis(f, sp.joint, -1) - Signals.sideVis(f, sp.joint, 1));
        this.side = gap > SIDE_GAP_ON ? -1 : gap < -SIDE_GAP_ON ? 1 : Math.abs(gap) < SIDE_GAP_OFF ? 0 : this.side;
      }
      return sp.joint.isAngle ? Signals.angle(f, sp.joint, sp.combine, this.side) : Signals.value(f, sp.joint, sp.combine, this.scale);
    }
  }

  // ---------------- RepCounter.kt: streaming counter ----------------
  const RC = { TAU_MS: 90, GAP_MS: 700, MIN_REP_MS: 400, MIN_LIFT_MS: 200 };

  class Track {
    constructor(sp) {
      this.spec = sp; this.meter = new Meter(sp);
      this.x = NaN; this.reps = 0; this.last = null;
      this.win = []; this.lastT = -1;
      this.tgtSign = sp.startHigh ? -1 : 1;
      this.rev = sp.minRom * Analyzer.REV_FRAC;
      this.dir = 0; this.hi = NaN; this.hiT = 0; this.lo = NaN; this.loT = 0;
      this.startV = NaN; this.startT = 0; this.startSeen = false;
      this.tgtV = NaN; this.tgtT = 0; this.fresh = true;
      this.lastRepT = -Number.MAX_SAFE_INTEGER; this.counted = true;
      this.swings = []; this.tgtLevels = []; this.lo0 = NaN; this.hi0 = NaN;
    }
    span() { return isNaN(this.lo0) ? 0 : this.hi0 - this.lo0; }
    score() { return this.reps >= 2 ? this.typ() * 1.5 : this.span() * 0.5; }
    typ() {
      if (!this.swings.length) return NaN;
      const r = this.swings.slice(-5).sort(num);
      return r[r.length >> 1];
    }
    need() { const t = this.typ(); return isNaN(t) ? this.spec.minRom : Math.max(this.spec.minRom, 0.5 * t); }
    toward(a, b) { return (b - a) * this.tgtSign; }
    push(f) {
      const a = this.meter.next(f);
      if (isNaN(a)) return null;
      const t = f.t;
      if (this.lastT >= 0 && t - this.lastT > RC.GAP_MS) {
        this.win = []; this.x = NaN; this.dir = 0; this.startSeen = false; this.counted = true; this.tgtV = NaN; this.fresh = true;
      }
      const dt = this.lastT < 0 ? 0 : t - this.lastT;
      this.lastT = t;
      this.win.push(a); while (this.win.length > 5) this.win.shift();
      const m = [...this.win].sort(num)[this.win.length >> 1];
      this.x = Smooth.ema(this.x, m, dt, RC.TAU_MS);
      const x = this.x;
      if (isNaN(this.lo0) || x < this.lo0) this.lo0 = x;
      if (isNaN(this.hi0) || x > this.hi0) this.hi0 = x;
      if (this.fresh) { this.hi = x; this.hiT = t; this.lo = x; this.loT = t; this.fresh = false; }
      if (x > this.hi) { this.hi = x; this.hiT = t; }
      if (x < this.lo) { this.lo = x; this.loT = t; }
      let ev = null;
      if (this.dir >= 0 && this.hi - x >= this.rev) { ev = this.turn(this.hi, this.hiT, this.dir === 0 ? 0 : 1, -1); this.dir = -1; this.lo = x; this.loT = t; }
      else if (this.dir <= 0 && x - this.lo >= this.rev) { ev = this.turn(this.lo, this.loT, this.dir === 0 ? 0 : -1, 1); this.dir = 1; this.hi = x; this.hiT = t; }
      if (ev == null) ev = this.check(t);
      return ev;
    }
    turn(v, tv, kind, moving) {
      const sp = this.spec;
      if (kind === 0) {
        if (moving === this.tgtSign) { this.startV = v; this.startT = tv; this.startSeen = true; this.counted = false; }
        else { this.tgtV = v; this.tgtT = tv; this.startSeen = false; this.counted = sp.concentricFirst; }
        return null;
      }
      const isTgt = kind === this.tgtSign;
      let ev = null;
      if (isTgt) {
        if (sp.concentricFirst && !this.counted && this.startSeen && this.toward(this.startV, v) >= this.need() && tv - this.startT >= RC.MIN_LIFT_MS)
          ev = this.count(this.startV, this.startT, v, tv, tv);
        this.tgtV = v; this.tgtT = tv;
        this.tgtLevels.push(v); while (this.tgtLevels.length > 3) this.tgtLevels.shift();
        this.counted = !!sp.concentricFirst;
      } else {
        if (!sp.concentricFirst && !this.counted && !isNaN(this.tgtV) && tv - this.tgtT >= RC.MIN_LIFT_MS) {
          const back = this.toward(v, this.tgtV);
          const ty = this.typ();
          const ok = this.startSeen ? back >= this.need() && this.toward(this.startV, this.tgtV) >= this.need()
            : back >= Math.max(this.need(), 0.75 * (isNaN(ty) ? 0 : ty));
          if (ok) ev = this.count(this.startV, this.startT, this.tgtV, this.tgtT, tv);
        }
        this.startV = v; this.startT = tv; this.startSeen = true;
        this.counted = false;
      }
      return ev;
    }
    check(now) {
      if (this.counted) return null;
      const sp = this.spec, n = this.need(), ty = this.typ();
      if (sp.concentricFirst) {
        if (!this.startSeen || this.dir !== this.tgtSign) return null;
        const exc = this.toward(this.startV, this.x);
        const far = isNaN(ty) ? 0.8 * Math.abs(sp.startDeg - sp.targetDeg) : 0.85 * ty;
        if (exc >= Math.max(n, far) && now - this.startT >= RC.MIN_LIFT_MS) { this.counted = true; return this.count(this.startV, this.startT, this.x, now, now); }
      } else {
        if (isNaN(this.tgtV) || this.dir !== -this.tgtSign) return null;
        const back = this.toward(this.x, this.tgtV);
        const down = this.startSeen ? this.toward(this.startV, this.tgtV) : NaN;
        if (this.startSeen && down < n) return null;
        const far = !isNaN(down) ? 0.75 * down : isNaN(ty) ? n : 0.75 * ty;
        if (back >= Math.max(n, far) && now - this.tgtT >= RC.MIN_LIFT_MS) { this.counted = true; return this.count(this.startV, this.startT, this.tgtV, this.tgtT, now); }
      }
      return null;
    }
    count(sv, st, tv, tt, end) {
      this.counted = true;
      const s0 = this.startSeen ? st : tt;
      if (end - this.lastRepT < RC.MIN_REP_MS) return null;
      this.lastRepT = end;
      this.reps++;
      const swing = this.startSeen ? Math.abs(tv - sv) : Math.abs(this.x - tv);
      this.swings.push(swing);
      this.last = { index: this.reps, startMs: s0, bottomMs: tt, endMs: end,
        minAngle: F(Math.min(sv, tv, this.x)), maxAngle: F(Math.max(this.startSeen ? sv : tv, tv, this.x)) };
      return this.last;
    }
    progress() {
      const sp = this.spec, x = this.x;
      if (isNaN(x)) return 0;
      const ty = this.typ();
      const s0 = this.startSeen ? this.startV : !isNaN(this.tgtV) ? this.tgtV - this.tgtSign * (isNaN(ty) ? Math.abs(sp.startDeg - sp.targetDeg) : ty) : x;
      const t0 = this.tgtLevels.length ? [...this.tgtLevels].sort(num)[this.tgtLevels.length >> 1] : s0 + this.tgtSign * Math.abs(sp.startDeg - sp.targetDeg);
      const r = t0 - s0;
      if (Math.abs(r) < 1e-6) return 0;
      return clamp(F((x - s0) / r), 0, 1);
    }
    phase() {
      const pr = this.progress();
      if (pr >= F(0.85)) return "BOTTOM";
      if (pr < F(0.15)) return "TOP";
      if (this.dir === this.tgtSign) return "DOWN";
      if (this.dir === -this.tgtSign) return "UP";
      return "DOWN";
    }
  }

  /** Streaming rep counter: push frames in time order. Prefer RepCounter.forExercise(name). */
  class RepCounter {
    constructor(pattern, sp) {
      if (sp === undefined) sp = pattern === "UNKNOWN" ? null : Patterns.spec(pattern);
      this.pattern = pattern;
      if (sp == null) this.tracks = ANGLES.map((j) => new Track(Patterns.unknownSpec(j)));
      else if (pattern === "ROW" && sp.joint === Joint.ELBOW) this.tracks = [new Track(sp), new Track({ ...sp, joint: Joint.HAND_DROP })];
      else this.tracks = [new Track(sp)];
      this.lead = this.tracks[0];
      this.said = 0;
      this.drawn = this.lead.spec.joint === Patterns.drawnJoint(pattern);
    }
    static forExercise(exercise) { return new RepCounter(Patterns.forExercise(exercise), Patterns.countSpec(exercise)); }
    push(f) {
      let ev = null;
      for (const t of this.tracks) { const e = t.push(f); if (t === this.lead) ev = e; }
      if (this.tracks.length > 1) {
        let best = this.tracks[0];
        for (const t of this.tracks) if (t.score() > best.score()) best = t;
        if (best !== this.lead && best.score() > this.lead.score() * 1.3 && best.span() >= best.spec.minRom) this.lead = best;
      }
      if (this.lead.reps <= this.said) return null;
      this.said++;
      const e = ev || this.lead.last;
      return e == null ? { index: this.said, startMs: f.t, bottomMs: f.t, endMs: f.t, minAngle: NaN, maxAngle: NaN } : { ...e, index: this.said };
    }
    get reps() { return this.said; }
    get progress() { return this.lead.progress(); }
    get angle() { return this.drawn && this.lead.spec.joint.isAngle && this.lead === this.tracks[0] ? F(this.lead.x) : NaN; }
    get target() { return this.drawn && this.lead.spec.joint.isAngle && this.lead === this.tracks[0] ? F(this.lead.spec.targetDeg) : NaN; }
    get phase() { return this.lead.phase(); }
  }

  // ---------------- FormRules.kt ----------------
  const MESSAGES = {
    SHALLOW: [2, "Go deeper. Get your hips down to knee height."],
    KNEE_CAVE: [3, "Knees caving in. Push them out over your toes."],
    TORSO_LEAN: [2, "Too much forward lean. Keep your chest up."],
    HIPS_FIRST: [2, "Hips rose first. Lift your chest and hips together."],
    UNEVEN: [1, "Uneven. One side is doing more than the other."],
    LOCKOUT: [2, "Finish the rep. Stand all the way up."],
    LEAN_BACK: [2, "Leaning back at the top. Stand tall and stop there."],
    ROUNDING: [3, "Back is rounding. Brace and keep your chest proud."],
    BAR_DRIFT: [1, "Keep the weight close to your legs."],
    RDL_SQUAT: [2, "Too much knee bend for an RDL. Push your hips back instead."],
    PRESS_LOCKOUT: [2, "Press all the way up until your arms are straight."],
    BACK_ARCH: [2, "Leaning back to press. Ribs down and squeeze your glutes."],
    PRESS_ROM: [2, "Go lower. Bring your chest close to the floor."],
    BENCH_ROM: [2, "Bring the weight all the way down to your chest."],
    ARM_LOCKOUT: [1, "Straighten your arms fully at the top."],
    HIP_SAG: [3, "Hips sagging. Squeeze your glutes and hold a straight line."],
    HIP_PIKE: [1, "Hips too high. Keep a straight line from shoulders to heels."],
    ELBOW_FLARE: [1, "Elbows flared wide. Tuck them in a bit."],
    CURL_TOP: [2, "Curl all the way up."],
    CURL_BOTTOM: [1, "Lower until your arm is straight."],
    ELBOW_DRIFT: [1, "Elbows drifting forward. Keep them by your sides."],
    SWING: [2, "Swinging. Keep your body still and let the arms work."],
    FAST_LOWER: [1, "Lower slower, about two seconds down."],
    RAISE_LOW: [2, "Raise your arms to shoulder height."],
    RAISE_HIGH: [1, "Stop at shoulder height."],
    SHRUG: [1, "Shrugging. Keep your shoulders down."],
    PULL_TOP: [2, "Pull higher. Get your chin over the bar."],
    PULL_BOTTOM: [1, "Start each rep from a full hang."],
    KIPPING: [2, "Kipping. Keep your legs still and pull with your back."],
    ROW_TOP: [2, "Pull further. Bring your elbows past your body."],
    DEPTH_VARIES: [1, "Depth changed a lot from rep to rep."],
    ROM_VARIES: [1, "Range of motion changed a lot from rep to rep."],
  };

  const FormRules = {
    MESSAGES, SWING_DEG: 20, UNEVEN_DEG: 35,
    flag(code, rep) { const m = MESSAGES[code] || [1, code]; return { code, rep, severity: m[0], message: m[1] }; },
    thighFromVertical(f) {
      const d = sub(Geo.mid(f, P.L_KNEE, P.R_KNEE), Geo.mid(f, P.L_HIP, P.R_HIP));
      return Math.atan2(Math.hypot(d[0], d[2]), d[1]) * R2D;
    },
    elbowGap(seg, i) {
      const v = [];
      for (let k = Math.max(0, i - 2); k <= Math.min(seg.length - 1, i + 2); k++) {
        const g = Math.abs(Geo.angle(seg[k], P.L_SHOULDER, P.L_ELBOW, P.L_WRIST) - Geo.angle(seg[k], P.R_SHOULDER, P.R_ELBOW, P.R_WRIST));
        if (!isNaN(g)) v.push(g);
      }
      v.sort(num);
      return v.length ? v[v.length >> 1] : 0;
    },
    /** One rep's checks. Returns { flags, extra, depthOk, lockOk }. */
    check(pattern, exercise, view, seg, xs, ib, startV, rep, counted = null) {
      const out = [];
      const extra = {};
      const b = seg[ib], s = seg[0], e = seg[seg.length - 1];
      const fac = Geo.facing(s);
      const leans = seg.map((f) => { const l = Geo.signedLean(f, fac); return Math.abs(l) > 100 ? NaN : l; });
      const okLeans = leans.filter((l) => !isNaN(l));
      const leanMax = okLeans.length ? Math.max(...okLeans) : 0;
      const leanMin = okLeans.length ? Math.min(...okLeans) : 0;
      const ex = " " + String(exercise).toLowerCase().replace(/-/g, " ") + " ";
      const has = (...ks) => hasAny(ex, ks);
      const supported = has("leg press", "hack squat", "pendulum", "belt squat");
      const lyingHinge = has("back extension", "hyperextension", "hip thrust", "glute bridge", "reverse hyper");
      const machine = has("machine", "smith", "pulldown", "pull down", "lat pull");
      const bot = xs[ib];
      let depthOk = null, lockOk = null;
      const put = (k, v) => { if (!isNaN(v)) extra[k] = F(v); };
      const kneeAvg = (f) => (Geo.angle(f, P.L_HIP, P.L_KNEE, P.L_ANKLE) + Geo.angle(f, P.R_HIP, P.R_KNEE, P.R_ANKLE)) / 2;
      const sideOk = view === "SIDE" || view === "ANGLED";

      switch (pattern) {
        case "SQUAT": case "LUNGE": {
          put("bottomKnee", bot);
          if (sideOk) {
            const lim = pattern === "SQUAT" ? 100 : 105;
            depthOk = bot <= lim;
            if (bot > lim + 10) out.push("SHALLOW");
            put("maxLean", leanMax);
            if (!supported && leanMax > (pattern === "SQUAT" ? 60 : 28)) out.push("TORSO_LEAN");
            if (pattern === "SQUAT" && view === "SIDE" && !supported) {
              let topK = bot;
              for (let i = ib; i < seg.length; i++) topK = Math.max(topK, xs[i]);
              for (let i = ib; i < seg.length; i++) {
                if (xs[i] >= bot + 0.5 * (topK - bot)) {
                  const d = Geo.signedLean(seg[i], fac) - leans[ib];
                  if (!isNaN(leans[ib]) && d >= 12 && d <= 100) out.push("HIPS_FIRST");
                  break;
                }
              }
            }
          }
          if (pattern === "SQUAT" && (view === "FRONT" || view === "ANGLED")) {
            const kw = Math.abs(F(b.lm[P.L_KNEE].x - b.lm[P.R_KNEE].x));
            const aw = Math.abs(F(b.lm[P.L_ANKLE].x - b.lm[P.R_ANKLE].x));
            if (aw > 1e-3) {
              put("kneeAnkleRatio", kw / aw);
              if (view === "FRONT" && kw / aw < 0.75) out.push("KNEE_CAVE");
            }
          }
          if (pattern === "SQUAT" && view === "FRONT") {
            if (Math.abs(Geo.angle(b, P.L_HIP, P.L_KNEE, P.L_ANKLE) - Geo.angle(b, P.R_HIP, P.R_KNEE, P.R_ANKLE)) > 20) out.push("UNEVEN");
          }
          break;
        }
        case "HINGE": {
          const raw = Smooth.median5(seg.map((f) => Signals.angle(f, Joint.HIP, "MEAN")));
          let top = bot;
          for (let i = ib; i < seg.length; i++) { top = Math.max(top, xs[i]); if (!isNaN(raw[i])) top = Math.max(top, raw[i]); }
          put("topHip", top);
          if (sideOk) {
            lockOk = top >= 160;
            if (top < 155) out.push("LOCKOUT");
          }
          if (sideOk && !lyingHinge) {
            put("minLean", leanMin);
            if (leanMin < -15) out.push("LEAN_BACK");
            const kb = kneeAvg(b);
            put("bottomKnee", kb);
            const th = [];
            for (let i = Math.max(0, ib - 2); i <= Math.min(seg.length - 1, ib + 2); i++) { const v = FormRules.thighFromVertical(seg[i]); if (!isNaN(v)) th.push(v); }
            th.sort(num);
            const thigh = th.length ? th[th.length >> 1] : NaN;
            put("bottomThigh", thigh);
            if (has("romanian", " rdl", "stiff") && kb < 125 && thigh > 70) out.push("RDL_SQUAT");
          }
          if (view === "SIDE" && !lyingHinge) {
            const tl = Geo.torsoLen(b) / Math.max(Geo.torsoLen(e), 1e-6);
            put("torsoRatio", tl);
            if (tl < 0.8) out.push("ROUNDING");
            const k0 = kneeAvg(seg[ib]);
            let kt = k0;
            for (let i = ib; i < seg.length; i++) kt = Math.max(kt, kneeAvg(seg[i]));
            if (kt - k0 > 25) {
              for (let i = ib; i < seg.length; i++) {
                if (kneeAvg(seg[i]) >= k0 + 0.8 * (kt - k0)) {
                  if (xs[i] < bot + 0.35 * (top - bot)) out.push("HIPS_FIRST");
                  break;
                }
              }
            }
          }
          break;
        }
        case "PRESS_OVERHEAD": {
          const mx = maxOrNull(xs);
          const top = mx == null ? bot : mx;
          put("topElbow", top);
          lockOk = top >= 160;
          if (top < 150) out.push("PRESS_LOCKOUT");
          if (sideOk) {
            const d = isNaN(leans[0]) ? 0 : leanMin - leans[0];
            put("leanBack", d);
            if (d < -12) out.push("BACK_ARCH");
          }
          if (view === "FRONT") {
            let ti = 0;
            for (let i = 0; i < xs.length; i++) if (xs[i] > xs[ti]) ti = i;
            const ud = FormRules.elbowGap(seg, ti);
            put("elbowGap", ud);
            if (ud > FormRules.UNEVEN_DEG) out.push("UNEVEN");
          }
          break;
        }
        case "PRESS_HORIZONTAL": case "PUSH_UP": {
          put("bottomElbow", bot);
          const romRule = pattern === "PUSH_UP" || (!(machine || has(" dip", "dips", "chest press")) && view === "SIDE");
          if (romRule) {
            depthOk = bot <= 100;
            if (bot > 110) out.push(pattern === "PUSH_UP" ? "PRESS_ROM" : "BENCH_ROM");
          }
          const mx = maxOrNull(xs);
          const top = mx == null ? bot : mx;
          lockOk = top >= 145;
          if (top < 135) out.push("ARM_LOCKOUT");
          const feetOk = [P.L_ANKLE, P.R_ANKLE].every((k) => { const l = b.lm[k]; return l.v >= F(0.6) && l.x >= 0 && l.x <= 1 && l.y >= 0 && l.y <= 1; });
          if (pattern === "PUSH_UP" && sideOk && feetOk) {
            const sh = Geo.mid(b, P.L_SHOULDER, P.R_SHOULDER), hp = Geo.mid(b, P.L_HIP, P.R_HIP), an = Geo.mid(b, P.L_ANKLE, P.R_ANKLE);
            const line = Geo.angleV(sub(sh, hp), sub(an, hp));
            put("bodyLine", line);
            const midSa = mul(add(sh, an), 0.5);
            const upDown = -sub(hp, midSa)[1];
            if (line < 160 && upDown < 0) out.push("HIP_SAG");
            else if (line < 150 && upDown > 0) out.push("HIP_PIKE");
          }
          if (view === "FRONT") {
            const fl = (Geo.angle(b, P.L_HIP, P.L_SHOULDER, P.L_ELBOW) + Geo.angle(b, P.R_HIP, P.R_SHOULDER, P.R_ELBOW)) / 2;
            put("flare", fl);
            if (fl > 80) out.push("ELBOW_FLARE");
            const ud = FormRules.elbowGap(seg, ib);
            put("elbowGap", ud);
            if (ud > FormRules.UNEVEN_DEG && !machine) out.push("UNEVEN");
          }
          break;
        }
        case "CURL": {
          put("topElbow", bot);
          const la = Geo.angle(b, P.L_SHOULDER, P.L_ELBOW, P.L_WRIST), ra = Geo.angle(b, P.R_SHOULDER, P.R_ELBOW, P.R_WRIST);
          const [sI, eI, wI] = la <= ra || isNaN(ra) ? [P.L_SHOULDER, P.L_ELBOW, P.L_WRIST] : [P.R_SHOULDER, P.R_ELBOW, P.R_WRIST];
          let ua = Math.abs(F(b.lm[eI].y - b.lm[sI].y));
          if (ua < 1e-3) ua = 1e-3;
          const fh = F(b.lm[eI].y - b.lm[wI].y) / ua;
          put("forearmUp", fh);
          depthOk = fh >= 0.3;
          if (fh < 0.2) out.push("CURL_TOP");
          lockOk = startV >= 140;
          if (startV < 130) out.push("CURL_BOTTOM");
          const rng = leanMax - leanMin;
          put("swing", rng);
          if (sideOk) {
            if (rng > FormRules.SWING_DEG) out.push("SWING");
            const uaF = (f) => (Geo.angle(f, P.L_HIP, P.L_SHOULDER, P.L_ELBOW) + Geo.angle(f, P.R_HIP, P.R_SHOULDER, P.R_ELBOW)) / 2;
            const uaAng = uaF(b);
            put("upperArm", uaAng);
            const drift = uaAng - uaF(s);
            put("upperArmDrift", drift);
            if (uaAng > 40 && drift > 35) out.push("ELBOW_DRIFT");
          }
          break;
        }
        case "RAISE_LATERAL": {
          put("topAbduction", bot);
          depthOk = bot >= 75;
          if (bot < 65) out.push("RAISE_LOW");
          if (bot > 125) out.push("RAISE_HIGH");
          const sn = (f) => len(sub(Geo.mid(f, P.L_SHOULDER, P.R_SHOULDER), Geo.p(f, P.NOSE))) / Math.max(Geo.torsoLen(f), 1e-6);
          const r = sn(b) / Math.max(sn(s), 1e-6);
          put("shrug", r);
          if (r < 0.55) out.push("SHRUG");
          const rng = leanMax - leanMin;
          put("swing", rng);
          if (sideOk && rng > FormRules.SWING_DEG) out.push("SWING");
          break;
        }
        case "PULL_VERTICAL": {
          put("topElbow", bot);
          const half = (a, c) => F(F(a + c) / 2);
          let arm = Math.abs(F(half(s.lm[P.L_SHOULDER].y, s.lm[P.R_SHOULDER].y) - half(s.lm[P.L_WRIST].y, s.lm[P.R_WRIST].y)));
          if (arm < 1e-3) arm = 1e-3;
          const ch = F(b.lm[P.NOSE].y - half(b.lm[P.L_WRIST].y, b.lm[P.R_WRIST].y)) / arm;
          put("noseBelowBar", ch);
          depthOk = ch <= 0.1;
          if (ch > 0.2) out.push("PULL_TOP");
          lockOk = startV >= 145;
          if (startV < 135) out.push("PULL_BOTTOM");
          let swLo = Number.MAX_VALUE, swHi = -Number.MAX_VALUE;
          for (const f of seg) {
            const hy = F(f.lm[P.L_HIP].y + f.lm[P.R_HIP].y) / 2;
            const ay = F(f.lm[P.L_ANKLE].y + f.lm[P.R_ANKLE].y) / 2;
            const v = (F(f.lm[P.L_ANKLE].x + f.lm[P.R_ANKLE].x) / 2 - F(f.lm[P.L_HIP].x + f.lm[P.R_HIP].x) / 2) / Math.max(Math.abs(ay - hy), 1e-3);
            swLo = Math.min(swLo, v); swHi = Math.max(swHi, v);
          }
          put("legSwing", swHi - swLo);
          if (swHi - swLo > 0.65 && !machine) out.push("KIPPING");
          if (view === "FRONT") {
            if (Math.abs(Geo.angle(b, P.L_SHOULDER, P.L_ELBOW, P.L_WRIST) - Geo.angle(b, P.R_SHOULDER, P.R_ELBOW, P.R_WRIST)) > 35) out.push("UNEVEN");
          }
          break;
        }
        case "ROW": {
          const topElbow = Signals.angle(b, Joint.ELBOW, "MEAN");
          put("topElbow", topElbow);
          if (sideOk && !isNaN(topElbow) && counted !== Joint.HAND_DROP) {
            depthOk = topElbow <= 90;
            if (topElbow > 100) out.push("ROW_TOP");
          }
          const rng = leanMax - leanMin;
          put("swing", rng);
          if (sideOk && rng > 18 && !machine && !has("chest supported", "seal row")) out.push("SWING");
          break;
        }
        default: break;
      }
      return { flags: [...new Set(out)].map((c) => FormRules.flag(c, rep)), extra, depthOk, lockOk };
    },
  };

  // ---------------- Analyzer.kt ----------------
  const Analyzer = {
    SMOOTH_MS: 250, GAP_MS: 700, MIN_REP_MS: 400, REV_FRAC: 0.6, END_FRAC: 0.75, SETUP_HANDS: 40, VIEW_FRONT: 30, VIEW_SIDE: 58, HAND_ROW_PICK: 1.3,

    signal(pattern, frames, exercise = "") {
      const ts = frames.map((f) => f.t);
      const sp = (String(exercise).trim() ? Patterns.countSpec(exercise) : null) || (pattern !== "UNKNOWN" ? Patterns.spec(pattern) : null);
      if (sp) {
        const m = new Meter(sp);
        const raw = frames.map((f) => m.next(f));
        const xs = Smooth.centered(ts, raw, Analyzer.SMOOTH_MS);
        if (pattern === "ROW" && sp.joint === Joint.ELBOW) {
          const d = frames.map((f) => Signals.handDrop(f));
          const ref = Smooth.pct(d, 95);
          const hx = Smooth.centered(ts, d.map((v) => Signals.handAngle(v, ref)), Analyzer.SMOOTH_MS);
          const re = range(xs), rh = range(hx);
          if (!isNaN(rh) && (isNaN(re) || rh > Analyzer.HAND_ROW_PICK * re)) return { ts, xs: hx, spec: { ...sp, joint: Joint.HAND_DROP } };
        }
        return { ts, xs, spec: sp };
      }
      let best = null, bestR = -1;
      for (const j of ANGLES) {
        const raw = frames.map((f) => Signals.angle(f, j, "MEAN"));
        const xs = Smooth.centered(ts, raw, Analyzer.SMOOTH_MS);
        const hi = Smooth.pct(xs, 95), lo = Smooth.pct(xs, 5);
        const r = isNaN(hi) ? -1 : hi - lo;
        if (r > bestR) {
          const med = Smooth.pct(xs, 50);
          const startHigh = Math.abs(med - hi) < Math.abs(med - lo);
          bestR = r;
          best = { ts, xs, spec: spec(j, "MEAN", startHigh, startHigh ? hi : lo, startHigh ? lo : hi, 35, false) };
        }
      }
      if (!best) throw new Error("no body seen");
      return best;
    },

    segments(sig) {
      const out = [];
      let cur = [], lastT = -1;
      for (let i = 0; i < sig.xs.length; i++) {
        if (isNaN(sig.xs[i])) continue;
        if (lastT >= 0 && sig.ts[i] - lastT > Analyzer.GAP_MS) { if (cur.length > 2) out.push(cur); cur = []; }
        cur.push(i); lastT = sig.ts[i];
      }
      if (cur.length > 2) out.push(cur);
      return out;
    },

    zigzag(xs, seg, rev) {
      const ext = [];
      let d = 0, hi = seg[0], lo = seg[0];
      for (let n = 1; n < seg.length; n++) {
        const i = seg[n], x = xs[i];
        if (x > xs[hi]) hi = i;
        if (x < xs[lo]) lo = i;
        if (d >= 0 && xs[hi] - x >= rev) { ext.push([hi, 1]); d = -1; lo = i; continue; }
        if (d <= 0 && x - xs[lo] >= rev) { ext.push([lo, -1]); d = 1; hi = i; }
      }
      const tail = seg[seg.length - 1];
      if (d === -1 && lo !== tail && xs[tail] - xs[lo] > 0) ext.push([lo, -1]);
      else if (d === 1 && hi !== tail && xs[hi] - xs[tail] > 0) ext.push([hi, 1]);
      const out = [];
      if (!ext.length || ext[0][0] !== seg[0]) out.push([seg[0], !ext.length ? 0 : -ext[0][1]]);
      out.push(...ext);
      if (out[out.length - 1][0] !== tail) out.push([tail, -out[out.length - 1][1]]);
      const m = [];
      for (const p of out) {
        const l = m[m.length - 1];
        if (l && l[1] === p[1] && p[1] !== 0) {
          if ((p[1] === 1 && xs[p[0]] > xs[l[0]]) || (p[1] === -1 && xs[p[0]] < xs[l[0]])) m[m.length - 1] = p;
        } else m.push(p);
      }
      return m;
    },

    countReps(sig) {
      const xs = sig.xs, sp = sig.spec;
      const sgn = sp.startHigh ? -1 : 1;
      const cands = [];
      for (const seg of Analyzer.segments(sig)) {
        const zz = Analyzer.zigzag(xs, seg, sp.minRom * Analyzer.REV_FRAC);
        const n0 = cands.length;
        for (let k = 0; k < zz.length; k++) {
          const i = zz[k][0];
          if (zz[k][1] !== sgn) continue;
          const v = xs[i];
          let first = k === 0;
          const last = k === zz.length - 1;
          if (sp.concentricFirst) {
            if (first) continue;
            const prev = xs[zz[k - 1][0]];
            const nxt = last ? NaN : xs[zz[k + 1][0]];
            cands.push({ i, v, down: Math.abs(v - prev), up: last ? 0 : Math.abs(nxt - v), cutEnd: last, s: zz[k - 1][0], e: last ? i : zz[k + 1][0], cf: true, firstInSeg: false });
            continue;
          }
          if (last) continue;
          if (k === 1 && zz[0][0] === seg[0]) first = true;
          const nxt = xs[zz[k + 1][0]];
          let none = true;
          for (let c = n0; c < cands.length; c++) if (cands[c].up >= sp.minRom) { none = false; break; }
          cands.push({ i, v, down: first ? null : Math.abs(v - xs[zz[k - 1][0]]), up: Math.abs(nxt - v), cutEnd: k + 1 === zz.length - 1,
            s: first ? i : zz[k - 1][0], e: zz[k + 1][0], cf: false, firstInSeg: none });
        }
      }
      const big = cands.map((c) => Math.max(c.down == null ? 0 : c.down, c.up)).filter((x) => x >= sp.minRom).sort(num);
      if (!big.length) return [];
      const typ = big[big.length >> 1];
      const need = Math.max(sp.minRom, 0.5 * typ);
      const needEnd = Math.max(sp.minRom, Analyzer.END_FRAC * typ);
      const reps = [];
      for (const c of cands) {
        let ok;
        if (c.cf) ok = c.down >= (c.cutEnd ? needEnd : need);
        else {
          const okDown = c.down == null || (c.firstInSeg && c.down < need) ? c.up >= needEnd : c.down >= need;
          const okUp = c.up >= (c.cutEnd ? needEnd : need);
          ok = okDown && okUp;
        }
        if (ok && sig.ts[c.e] - sig.ts[c.s] >= Analyzer.MIN_REP_MS) reps.push({ s: c.s, b: c.i, e: c.e, v: c.v });
      }
      return reps;
    },

    handsOnTorso(f) {
      if (!hasBody(f)) return NaN;
      if ([P.L_WRIST, P.R_WRIST, P.L_SHOULDER, P.R_SHOULDER, P.L_HIP, P.R_HIP].some((i) => f.lm[i].v < F(0.3))) return NaN;
      const sh = Geo.mid(f, P.L_SHOULDER, P.R_SHOULDER), a = sub(Geo.mid(f, P.L_HIP, P.R_HIP), sh);
      const l2 = dot(a, a);
      if (l2 < 1e-9) return NaN;
      return (100 * dot(sub(Geo.mid(f, P.L_WRIST, P.R_WRIST), sh), a)) / l2;
    },

    dropSetupReps(pattern, sig, frames, reps) {
      if (pattern !== "PRESS_HORIZONTAL" && pattern !== "PRESS_OVERHEAD") return reps;
      if (reps.length < 3) return reps;
      const at = (i) => {
        const v = [];
        for (let k = Math.max(0, i - 2); k <= Math.min(frames.length - 1, i + 2); k++) { const h = Analyzer.handsOnTorso(frames[k]); if (!isNaN(h)) v.push(h); }
        v.sort(num);
        return v.length ? v[v.length >> 1] : NaN;
      };
      const pos = reps.map((r) => [r.s === r.b ? NaN : at(r.s), at(r.b), r.e === r.b ? NaN : at(r.e)]);
      const med = [0, 1, 2].map((k) => Smooth.pct(pos.map((p) => p[k]), 50));
      const odd = (k) => [0, 1, 2].some((j) => !isNaN(pos[k][j]) && !isNaN(med[j]) && Math.abs(pos[k][j] - med[j]) > Analyzer.SETUP_HANDS);
      let lo = 0, hi = reps.length - 1;
      while (lo < hi && odd(lo)) lo++;
      while (hi > lo && odd(hi)) hi--;
      if (hi - lo + 1 < 2) return reps;
      return reps.slice(lo, hi + 1);
    },

    viewOf(frames) {
      const angs = [];
      for (const f of frames) {
        if (!hasBody(f)) continue;
        for (const [a, b] of [[P.L_SHOULDER, P.R_SHOULDER], [P.L_HIP, P.R_HIP]]) {
          const la = f.lm[a], lb = f.lm[b];
          if (Math.min(la.v, lb.v) < F(0.3) || !hasWorld(la) || !hasWorld(lb)) continue;
          const dx = F(la.wx - lb.wx), dz = F(la.wz - lb.wz);
          if (Math.abs(dx) + Math.abs(dz) < 1e-6) continue;
          angs.push(Math.atan2(Math.abs(dz), Math.abs(dx)) * R2D);
        }
      }
      if (angs.length < 5) return "UNKNOWN";
      const m = Smooth.pct(angs, 50);
      return m < Analyzer.VIEW_FRONT ? "FRONT" : m > Analyzer.VIEW_SIDE ? "SIDE" : "ANGLED";
    },

    /** Whole set, after the fact. */
    analyze(exercise, frames) {
      const pattern = Patterns.forExercise(exercise);
      if (frames.length < 3) return report(exercise, pattern, 0, [], [], null, 100, null, null, "UNKNOWN", ["I couldn't see a set. Check that your whole body is in the frame."]);
      const sig = Analyzer.signal(pattern, frames, exercise);
      const reps = Analyzer.dropSetupReps(pattern, sig, frames, Analyzer.countReps(sig));
      const view = Analyzer.viewOf(frames);
      const xs = sig.xs, ts = sig.ts;
      let ang;
      if (sig.spec.joint.isAngle) ang = xs;
      else if (pattern !== "UNKNOWN") {
        const m = new Meter(Patterns.spec(pattern));
        ang = Smooth.centered(ts, frames.map((f) => m.next(f)), Analyzer.SMOOTH_MS);
      } else ang = null;
      const per = [], conc = [];
      reps.forEach((r, k) => {
        const idx = [];
        for (let i = r.s; i <= r.e; i++) if (hasBody(frames[i]) && !isNaN(xs[i])) idx.push(i);
        const seg = idx.map((i) => frames[i]);
        const src = ang || xs;
        const xseg = idx.map((i) => src[i]);
        for (let j = 0; j < xseg.length; j++) {
          if (!isNaN(xseg[j])) continue;
          let bi = -1;
          for (let q = 0; q < xseg.length; q++) if (!isNaN(xseg[q]) && (bi < 0 || Math.abs(q - j) < Math.abs(bi - j))) bi = q;
          xseg[j] = bi < 0 ? NaN : xseg[bi];
        }
        let ib = 0;
        for (let j = 0; j < idx.length; j++) if (Math.abs(idx[j] - r.b) < Math.abs(idx[ib] - r.b)) ib = j;
        let rom;
        if (ang === xs) rom = Math.max(Math.abs(xs[r.s] - xs[r.b]), Math.abs(xs[r.e] - xs[r.b]));
        else if (ang) { const v = xseg.filter((x) => !isNaN(x)); rom = v.length ? Math.max(...v) - Math.min(...v) : NaN; }
        else rom = NaN;
        let startV;
        if (!ang) startV = xs[r.s];
        else { const fv = xseg.find((x) => !isNaN(x)); startV = fv === undefined ? NaN : fv; }
        const dn = Math.abs(xs[r.s] - xs[r.b]), upR = Math.abs(xs[r.e] - xs[r.b]);
        let j0 = r.b;
        for (let j = r.s; j <= r.b; j++) if (!isNaN(xs[j]) && Math.abs(xs[j] - xs[r.b]) >= 0.85 * dn) j0 = j;
        let j1 = r.e;
        for (let j = r.b; j <= r.e; j++) if (!isNaN(xs[j]) && Math.abs(xs[j] - xs[r.b]) >= 0.85 * upR) { j1 = j; break; }
        const downMs = r.s === r.b ? 0 : ts[r.b] - ts[j0];
        const upMs = r.e === r.b ? 0 : ts[j1] - ts[r.b];
        const cMs = sig.spec.concentricFirst ? downMs : upMs;
        if (cMs > 0) conc.push(cMs);
        const chk = seg.length ? FormRules.check(pattern, exercise, view, seg, xseg, ib, startV, k + 1, sig.spec.joint)
          : { flags: [], extra: {}, depthOk: null, lockOk: null };
        const extra = { ...chk.extra, startMs: F(ts[r.s]), bottomMs: F(ts[r.b]), endMs: F(ts[r.e]), concentricMs: F(cMs) };
        per.push({ index: k + 1, rom: F(rom), depthOk: chk.depthOk, lockoutOk: chk.lockOk, downMs, upMs, extra, flags: chk.flags });
      });
      return Analyzer.summarize(exercise, pattern, per, conc, view);
    },

    summarize(exercise, pattern, per, conc, view) {
      const flags = [];
      per.forEach((r) => flags.push(...r.flags));
      if (per.length >= 3) {
        if ((pattern === "SQUAT" || pattern === "LUNGE") && (view === "SIDE" || view === "ANGLED")) {
          const bk = per.map((r) => r.extra.bottomKnee).filter((v) => v != null);
          let sd = Smooth.stdev(bk);
          if (pattern === "LUNGE" && bk.length >= 4)
            sd = Math.min(sd, Math.max(Smooth.stdev(bk.filter((_, i) => i % 2 === 0)), Smooth.stdev(bk.filter((_, i) => i % 2 === 1))));
          if (bk.length >= 3 && sd > 12) flags.push(FormRules.flag("DEPTH_VARIES", 0));
        } else if (pattern !== "UNKNOWN" && view === "SIDE") {
          const roms = per.map((r) => r.rom).filter((v) => !isNaN(v));
          if (roms.length >= 3 && Smooth.stdev(roms) > 0.25 * avg(roms)) flags.push(FormRules.flag("ROM_VARIES", 0));
        }
      }
      let loss = null, rir = null;
      if (per.length >= 4 && conc.length >= 4) {
        const best = avg(conc.slice(0, 3).sort(num).slice(0, 2));
        const last = avg(conc.slice(-2));
        const l = Math.max(0, 1 - best / last) * 100;
        loss = F(l);
        rir = l < 10 ? 3 : l < 20 ? 2 : l < 30 ? 1 : 0;
      }
      const n = Math.max(1, per.length);
      const byCode = new Map();
      for (const f of flags) { if (!byCode.has(f.code)) byCode.set(f.code, []); byCode.get(f.code).push(f); }
      const cost = new Map();
      for (const [code, fs] of byCode) {
        const sev = Math.max(...fs.map((f) => f.severity));
        const w = sev === 3 ? 20 : sev === 2 ? 12 : 6;
        const affected = fs.some((f) => f.rep === 0) ? n : new Set(fs.map((f) => f.rep)).size;
        cost.set(code, w * (0.5 + 0.5 * Math.min(1, affected / n)));
      }
      let total = 0;
      for (const v of cost.values()) total += v;
      const score = clamp(Math.trunc(100 - total), 0, 100);
      let worst = null, worstSum = -Infinity;
      for (const r of per) {
        if (!r.flags.length) continue;
        const s = r.flags.reduce((a, f) => a + f.severity, 0);
        if (s > worstSum) { worstSum = s; worst = r.index; }
      }
      const tips = [];
      [...cost.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).forEach(([code]) => tips.push(byCode.get(code)[0].message));
      if (rir === 0) tips.push("Your last reps slowed down a lot. That set was close to failure.");
      if (!per.length) tips.push("No reps counted. Check that your whole body is in the frame.");
      else if (!flags.length) tips.push("Nothing to fix on this set.");
      return report(exercise, pattern, per.length, per, flags, worst, score, loss, rir, view, tips);
    },

    framingProblem(pattern, f) {
      if (!hasBody(f)) return "I can't see you. Step into the frame.";
      const LEGS = [P.L_SHOULDER, P.R_SHOULDER, P.L_HIP, P.R_HIP, P.L_KNEE, P.R_KNEE, P.L_ANKLE, P.R_ANKLE];
      const ARMS = [P.L_SHOULDER, P.R_SHOULDER, P.L_ELBOW, P.R_ELBOW, P.L_WRIST, P.R_WRIST];
      let need;
      switch (pattern) {
        case "PRESS_HORIZONTAL": case "PULL_VERTICAL": need = [...ARMS, P.L_HIP, P.R_HIP]; break;
        case "RAISE_LATERAL": need = [P.L_SHOULDER, P.R_SHOULDER, P.L_ELBOW, P.R_ELBOW, P.L_HIP, P.R_HIP]; break;
        case "PRESS_OVERHEAD": case "CURL": case "ROW": need = ARMS; break;
        default: need = LEGS;
      }
      for (const k of need) {
        const l = f.lm[k];
        const foot = k === P.L_ANKLE || k === P.R_ANKLE || k === P.L_KNEE || k === P.R_KNEE;
        const hand = k === P.L_WRIST || k === P.R_WRIST;
        if (l.y > F(1.02)) return foot ? "Step back, your feet are cut off." : "Step back, you're cut off at the bottom.";
        if (l.y < (hand ? F(-0.15) : F(-0.02))) return hand ? "Step back, your hands are cut off at the top." : "Tilt the phone up, you're cut off at the top.";
        if (l.x < F(-0.02) || l.x > F(1.02)) return "Move to the middle of the frame.";
      }
      if (avg(need.map((k) => f.lm[k].v)) < 0.5) return "I can't see you clearly. Add light or turn a bit toward the camera.";
      const sh = f.lm[P.L_SHOULDER], hp = f.lm[P.L_HIP], rs = f.lm[P.R_SHOULDER], rh = f.lm[P.R_HIP];
      const torso = Math.hypot(F(F(sh.x + rs.x) - F(hp.x + rh.x)) / 2, F(F(sh.y + rs.y) - F(hp.y + rh.y)) / 2);
      if (torso < 0.08) return "Move closer to the camera.";
      return null;
    },

    keyFrameTimes(rep, frames) {
      const withBody = frames.filter(hasBody);
      if (!withBody.length) return [];
      const want = [];
      let bottoms = rep.perRep.map((r) => r.extra.bottomMs).filter((v) => v != null).map(Math.trunc);
      let first = rep.perRep.length ? rep.perRep[0].extra.startMs : null;
      let last = rep.perRep.length ? rep.perRep[rep.perRep.length - 1].extra.endMs : null;
      if (first != null) first = Math.trunc(first);
      if (last != null) last = Math.trunc(last);
      if (!bottoms.length && rep.reps > 0) {
        const sig = Analyzer.signal(rep.pattern, frames, rep.exercise);
        const reps = Analyzer.dropSetupReps(rep.pattern, sig, frames, Analyzer.countReps(sig));
        bottoms = reps.map((r) => frames[r.b].t);
        first = reps.length ? frames[reps[0].s].t : null;
        last = reps.length ? frames[reps[reps.length - 1].e].t : null;
      }
      if (bottoms.length > 6) { const b = bottoms; bottoms = [0, 1, 2, 3, 4, 5].map((i) => b[Math.trunc((i * (b.length - 1)) / 5)]); }
      if (first != null) want.push(first);
      want.push(...bottoms);
      if (last != null) want.push(last);
      if (!want.length) want.push(...[0, withBody.length >> 1, withBody.length - 1].map((i) => withBody[i].t));
      const snapped = want.map((t) => { let best = withBody[0]; for (const f of withBody) if (Math.abs(f.t - t) < Math.abs(best.t - t)) best = f; return best.t; });
      return [...new Set(snapped)].sort(num);
    },

    /** The user's own frame moved to the corrected position for a flag (image x, y only), or null. */
    ghostFor(flag, frame) {
      if (!hasBody(frame)) return null;
      const lmA = frame.lm.map((l) => ({ ...l }));
      const x = (i) => lmA[i].x, y = (i) => lmA[i].y;
      const set = (i, nx, ny) => { lmA[i] = { ...lmA[i], x: F(nx), y: F(ny) }; };
      const move = (ids, dx, dy) => { for (const i of ids) set(i, x(i) + dx, y(i) + dy); };
      const dist = (a, b) => Math.hypot(x(a) - x(b), y(a) - y(b));
      const upper = [P.NOSE, P.L_SHOULDER, P.R_SHOULDER, P.L_ELBOW, P.R_ELBOW, P.L_WRIST, P.R_WRIST];
      const hipMx = (x(P.L_HIP) + x(P.R_HIP)) / 2, hipMy = (y(P.L_HIP) + y(P.R_HIP)) / 2;
      const torsoTo = (deg) => {
        const vx = (x(P.L_SHOULDER) + x(P.R_SHOULDER)) / 2 - hipMx, vy = (y(P.L_SHOULDER) + y(P.R_SHOULDER)) / 2 - hipMy;
        const cur = Math.atan2(vx, -vy);
        const tgt = deg * D2R * (cur === 0 ? 1 : Math.sign(cur));
        const d = tgt - cur, c = Math.cos(d), s = Math.sin(d);
        for (const i of upper) {
          const px = x(i) - hipMx, py = y(i) - hipMy;
          const rx = px * c + -py * s, ry = -(-px * s + -py * c);
          set(i, hipMx + rx, hipMy + ry);
        }
      };
      const straightenArm = (sI, eI, wI) => {
        const ul = dist(sI, eI), fl = dist(eI, wI);
        if (ul < 1e-6) return;
        const ux = (x(eI) - x(sI)) / ul, uy = (y(eI) - y(sI)) / ul;
        set(wI, x(sI) + ux * (ul + fl), y(sI) + uy * (ul + fl));
      };
      const bendArm = (sI, eI, wI, deg) => {
        const ul = dist(sI, eI), fl = dist(eI, wI);
        if (ul < 1e-6) return;
        const ux = (x(sI) - x(eI)) / ul, uy = (y(sI) - y(eI)) / ul;
        const cross = (x(sI) - x(eI)) * (y(wI) - y(eI)) - (y(sI) - y(eI)) * (x(wI) - x(eI));
        const a = deg * D2R * (cross >= 0 ? 1 : -1), c = Math.cos(a), s = Math.sin(a);
        set(wI, x(eI) + (ux * c - uy * s) * fl, y(eI) + (ux * s + uy * c) * fl);
      };
      const onLine = (pt, a, b) => {
        const dx = x(b) - x(a), dy = y(b) - y(a), l2 = dx * dx + dy * dy;
        if (l2 < 1e-9) return;
        const t = ((x(pt) - x(a)) * dx + (y(pt) - y(a)) * dy) / l2;
        set(pt, x(a) + t * dx, y(a) + t * dy);
      };
      const arms = [[P.L_SHOULDER, P.L_ELBOW, P.L_WRIST], [P.R_SHOULDER, P.R_ELBOW, P.R_WRIST]];
      switch (flag.code) {
        case "SHALLOW": {
          let dy = 0;
          for (const [h, k] of [[P.L_HIP, P.L_KNEE], [P.R_HIP, P.R_KNEE]]) dy = Math.max(dy, y(k) - y(h));
          for (const [h, k] of [[P.L_HIP, P.L_KNEE], [P.R_HIP, P.R_KNEE]]) {
            const tl = dist(h, k), sgn = x(h) >= x(k) ? 1 : -1;
            set(h, x(k) + sgn * tl * 0.95, y(k));
          }
          move(upper, 0, dy);
          break;
        }
        case "KNEE_CAVE": {
          const mx = (x(P.L_ANKLE) + x(P.R_ANKLE)) / 2;
          for (const [k, a] of [[P.L_KNEE, P.L_ANKLE], [P.R_KNEE, P.R_ANKLE]]) set(k, x(a) + (x(a) - mx) * 0.15, y(k));
          break;
        }
        case "TORSO_LEAN": torsoTo(35); break;
        case "LEAN_BACK": case "BACK_ARCH": case "LOCKOUT": case "SWING": torsoTo(0); break;
        case "ROUNDING": {
          const smx = (x(P.L_SHOULDER) + x(P.R_SHOULDER)) / 2, smy = (y(P.L_SHOULDER) + y(P.R_SHOULDER)) / 2;
          const bx = smx - hipMx, by = smy - hipMy, bl = Math.hypot(bx, by);
          if (bl < 1e-6) return null;
          const nl = Math.hypot(x(P.NOSE) - smx, y(P.NOSE) - smy);
          set(P.NOSE, smx + (bx / bl) * nl, smy + (by / bl) * nl);
          break;
        }
        case "HIP_SAG": case "HIP_PIKE":
          for (const [s, h, k, a] of [[P.L_SHOULDER, P.L_HIP, P.L_KNEE, P.L_ANKLE], [P.R_SHOULDER, P.R_HIP, P.R_KNEE, P.R_ANKLE]]) { onLine(h, s, a); onLine(k, s, a); }
          break;
        case "PRESS_LOCKOUT": case "ARM_LOCKOUT": case "CURL_BOTTOM": case "PULL_BOTTOM":
          arms.forEach(([s, e, w]) => straightenArm(s, e, w)); break;
        case "CURL_TOP": arms.forEach(([s, e, w]) => bendArm(s, e, w, 40)); break;
        case "ELBOW_DRIFT":
          for (const [s, e, w] of arms) {
            const ul = dist(s, e);
            const dx = x(s) - x(e), dy = y(s) + ul - y(e);
            set(e, x(s), y(s) + ul); set(w, x(w) + dx, y(w) + dy);
          }
          break;
        case "RAISE_LOW":
          for (const [s, e, w] of arms) {
            const ul = dist(s, e), fl = dist(e, w), sgn = x(e) >= x(s) ? 1 : -1;
            set(e, x(s) + sgn * ul, y(s)); set(w, x(s) + sgn * (ul + fl), y(s));
          }
          break;
        case "PULL_TOP": {
          const wy = (y(P.L_WRIST) + y(P.R_WRIST)) / 2;
          const dy = wy - 0.02 - y(P.NOSE);
          if (dy >= 0) return null;
          for (const i of P.BODY) if (i !== P.L_WRIST && i !== P.R_WRIST) set(i, x(i), y(i) + dy);
          break;
        }
        default: return null;
      }
      return { t: frame.t, lm: lmA };
    },
  };
  function range(xs) { return Smooth.pct(xs, 95) - Smooth.pct(xs, 5); }
  function report(exercise, pattern, reps, perRep, flags, worstRep, score, velocityLossPct, estRir, view, tips) {
    return { v: 1, exercise, pattern, reps, perRep, flags, worstRep, score, velocityLossPct, estRir, view, tips };
  }

  /** Fixture rows (tools/form/extract.py): [tMs, then x,y,z,v,wx,wy,wz x1000 per index in idx]; a row of only tMs has no person. */
  function framesFromFixture(m) {
    const idx = m.idx;
    return m.frames.map((row) => {
      const t = row[0];
      if (row.length === 1) return { t, lm: [] };
      const out = new Array(33).fill(BLANK);
      idx.forEach((k, j) => {
        const g = (o) => F(F(row[1 + j * 7 + o]) / 1000);
        out[k] = { x: g(0), y: g(1), z: g(2), v: g(3), wx: g(4), wy: g(5), wz: g(6) };
      });
      return { t, lm: out };
    });
  }

  /** Lunges and split squats are logged per leg; the camera counts every rep on either leg. */
  const perLeg = (exercise) => /lunge|split squat/i.test(exercise);

  const API = { P, lm, hasBody, Geo, Smooth, Joint, Patterns, Signals, Meter, RepCounter, FormRules, Analyzer, framesFromFixture, perLeg };
  root.BMForm = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})(typeof window !== "undefined" ? window : globalThis);
