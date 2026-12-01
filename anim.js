// Stick-figure animations of each lift, with the bench, machine or cable, from the angle that
// shows the movement best. Ported from the Clyde app. Everything is drawn in a 100 x 80 box,
// ground at y = 76, the figure facing right. Limb lengths stay fixed; elbows and knees are solved
// from where the hands and feet need to be, so feet stay planted and bars move in straight lines.
//
// Use: <canvas class="lift-anim" data-ex="Exercise name"></canvas>. Any such canvas on the page
// animates on its own.
(function () {
  const P = (x, y) => ({ x, y });
  const add = (a, b) => P(a.x + b.x, a.y + b.y);
  const sub = (a, b) => P(a.x - b.x, a.y - b.y);
  const mul = (a, k) => P(a.x * k, a.y * k);
  const hyp = (x, y) => Math.hypot(x, y);
  /** Direction for an angle in degrees: 0 down, 90 forward (right), 180 up, 270 back (left). */
  const dir = (deg) => { const r = (deg * Math.PI) / 180; return P(Math.sin(r), Math.cos(r)); };

  const TORSO = 24, NECK = 7.5, HEAD = 4.6, UPPER = 13, FORE = 12, THIGH = 17, SHIN = 17, GROUND = 76;

  /** Where a two-part limb's middle joint goes: pref picks which of the two ways it bends. */
  function ik(root, target, l1, l2, pref) {
    let d = hyp(target.x - root.x, target.y - root.y);
    const max = (l1 + l2) * 0.999;
    const to = d > max ? add(root, mul(sub(target, root), max / d)) : target;
    d = Math.max(Math.min(d, max), 0.01);
    const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(l1 * l1 - a * a, 0));
    const ux = (to.x - root.x) / d, uy = (to.y - root.y) / d;
    const base = P(root.x + ux * a, root.y + uy * a);
    const c1 = P(base.x - uy * h, base.y + ux * h);
    const c2 = P(base.x + uy * h, base.y - ux * h);
    const s1 = (c1.x - base.x) * pref.x + (c1.y - base.y) * pref.y;
    const s2 = (c2.x - base.x) * pref.x + (c2.y - base.y) * pref.y;
    return s1 >= s2 ? c1 : c2;
  }

  /** Joints for a side-on pose. Arms and legs go by hand and foot targets when given, otherwise by angles. */
  function solve(s) {
    s = Object.assign({ ua: 0, fa: 0, elbowPref: P(0, 1), th: 0, sh: 0, kneePref: P(1, 0), shrug: 0, head: 0 }, s);
    const shoulder = add(s.hip, mul(dir(s.torso), TORSO + s.shrug));
    const head = add(shoulder, mul(dir(s.torso + s.head), NECK));
    const arm = (target) => {
      if (!target) { const e = add(shoulder, mul(dir(s.ua), UPPER)); return [e, add(e, mul(dir(s.fa), FORE))]; }
      const e = ik(shoulder, target, UPPER, FORE, s.elbowPref);
      const v = sub(target, e), len = Math.max(hyp(v.x, v.y), 0.01);
      return [e, add(e, mul(v, FORE / len))];
    };
    const leg = (target, pref) => {
      if (!target) { const k = add(s.hip, mul(dir(s.th), THIGH)); return [k, add(k, mul(dir(s.sh), SHIN))]; }
      const k = ik(s.hip, target, THIGH, SHIN, pref);
      const v = sub(target, k), len = Math.max(hyp(v.x, v.y), 0.01);
      return [k, add(k, mul(v, SHIN / len))];
    };
    const [e1, h1] = arm(s.hand);
    const [e2, h2] = s.hand2 ? arm(s.hand2) : [e1, h1];
    const [k1, f1] = leg(s.foot, s.kneePref);
    const [k2, f2] = s.foot2 ? leg(s.foot2, s.kneePref2 || s.kneePref) : [k1, f1];
    return { hip: s.hip, shoulder, head, elbow: e1, hand: h1, elbow2: e2, hand2: h2, knee: k1, foot: f1, knee2: k2, foot2: f2 };
  }

  // ---------------- drawing ----------------

  // A pen is {w, color, alpha, fill}. Widths are in the 100 x 80 box's units.
  function line(c, a, b, pen) {
    c.globalAlpha = pen.alpha ?? 1;
    c.strokeStyle = pen.color; c.lineWidth = pen.w;
    c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.stroke();
    c.globalAlpha = 1;
  }
  const ln = (c, x1, y1, x2, y2, pen) => line(c, P(x1, y1), P(x2, y2), pen);
  function circle(c, x, y, r, pen) {
    c.globalAlpha = pen.alpha ?? 1;
    c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2);
    if (pen.fill) { c.fillStyle = pen.color; c.fill(); } else { c.strokeStyle = pen.color; c.lineWidth = pen.w; c.stroke(); }
    c.globalAlpha = 1;
  }
  function roundRect(c, l, t, r, b, rad, pen) {
    c.globalAlpha = pen.alpha ?? 1;
    c.beginPath();
    if (c.roundRect) c.roundRect(l, t, r - l, b - t, rad); else c.rect(l, t, r - l, b - t);
    if (pen.fill) { c.fillStyle = pen.color; c.fill(); } else { c.strokeStyle = pen.color; c.lineWidth = pen.w; c.stroke(); }
    c.globalAlpha = 1;
  }
  const thick = (pen, k) => Object.assign({}, pen, { w: pen.w * k });
  const asStroke = (pen, w) => Object.assign({}, pen, { fill: false, w });

  function drawSide(c, j, p, farArm = true, farLeg = true) {
    if (farLeg) { line(c, j.hip, j.knee2, p.far); line(c, j.knee2, j.foot2, p.far); }
    if (farArm) { line(c, j.shoulder, j.elbow2, p.far); line(c, j.elbow2, j.hand2, p.far); }
    line(c, j.hip, j.shoulder, p.body);
    circle(c, j.head.x, j.head.y, HEAD, p.head);
    line(c, j.hip, j.knee, p.body); line(c, j.knee, j.foot, p.body);
    line(c, j.shoulder, j.elbow, p.body); line(c, j.elbow, j.hand, p.body);
  }

  /** A front-on pose: arm angles out from the sides (0 hanging, 90 straight out, 180 overhead). */
  function drawFront(c, f, p, gear) {
    f = Object.assign({ hipY: 42, shrug: 0, legs: 0, seated: false }, f);
    if (f.uaR === undefined) f.uaR = f.ua;
    if (f.faR === undefined) f.faR = f.fa;
    const cx = 50;
    const hip = P(cx, f.hipY);
    const neck = P(cx, f.hipY - TORSO - f.shrug);
    const shL = P(cx - 7, neck.y + 2), shR = P(cx + 7, neck.y + 2);
    circle(c, cx, neck.y - NECK + 1, HEAD, p.head);
    line(c, hip, neck, p.body);
    line(c, shL, shR, p.body);
    const spread = 5 + f.legs;
    line(c, P(cx - 3, f.hipY), P(cx - spread, f.hipY + THIGH + SHIN), p.body);
    line(c, P(cx + 3, f.hipY), P(cx + spread, f.hipY + THIGH + SHIN), p.body);
    let eL, hL, eR, hR;
    if (f.hand) {
      const target = P(f.hand.x, f.hand.y - f.shrug);
      eR = ik(shR, target, UPPER, FORE, P(1, 0.5));
      const v = sub(target, eR);
      hR = add(eR, mul(v, FORE / Math.max(hyp(v.x, v.y), 0.01)));
      eL = P(100 - eR.x, eR.y); hL = P(100 - hR.x, hR.y);
    } else {
      eL = add(shL, mul(dir(-f.ua), UPPER)); hL = add(eL, mul(dir(-f.fa), FORE));
      eR = add(shR, mul(dir(f.uaR), UPPER)); hR = add(eR, mul(dir(f.faR), FORE));
    }
    line(c, shL, eL, p.body); line(c, eL, hL, p.body);
    line(c, shR, eR, p.body); line(c, eR, hR, p.body);
    if (gear) gear(hL, hR);
  }

  // ---------------- equipment ----------------

  function dumbbell(c, at, p, vertical = false, s = 1) {
    const w = 4.2 * s, h = 2.2 * s;
    if (vertical) roundRect(c, at.x - h, at.y - w, at.x + h, at.y + w, 1, p.gearFill);
    else roundRect(c, at.x - w, at.y - h, at.x + w, at.y + h, 1, p.gearFill);
  }
  /** A barbell seen end on: the plate as a circle around the hand. */
  function plate(c, at, p, r = 6) { circle(c, at.x, at.y, r, p.gear); circle(c, at.x, at.y, 1.2, p.gearFill); }
  const rect = (c, l, t, r, b, p) => roundRect(c, l, t, r, b, 1.5, p.gearFill);
  /** A cable stack at x with the pulley; the cable runs to the hand. */
  function cable(c, x, pulley, hand, p, stack = true) {
    if (stack) { ln(c, x, 4, x, GROUND, p.gear); rect(c, x - 3, 56, x + 3, 70, p); }
    circle(c, pulley.x, pulley.y, 1.8, p.gearFill);
    line(c, pulley, hand, p.gear);
  }
  const floor = (c, p) => ln(c, 4, GROUND + 1.5, 96, GROUND + 1.5, p.gear);

  const m = (a, b, t) => a + (b - a) * t;
  const mp = (a, b, t) => P(m(a.x, b.x, t), m(a.y, b.y, t));
  const STAND_HIP = P(46, GROUND - THIGH - SHIN + 0.5);

  function side(c, pose, p, farArm = true, farLeg = true) {
    const j = solve(pose);
    drawSide(c, j, p, farArm, farLeg);
    return j;
  }
  function benchFlat(c, p, y, l, r) {
    rect(c, l, y, r, y + 3, p);
    ln(c, l + 4, y + 3, l + 4, GROUND, p.gear);
    ln(c, r - 4, y + 3, r - 4, GROUND, p.gear);
  }
  function seat(c, p, hip, back = 180, backLen = 22) {
    rect(c, hip.x - 9, hip.y + 2, hip.x + 7, hip.y + 5, p);
    ln(c, hip.x, hip.y + 5, hip.x, GROUND, p.gear);
    if (back !== null) {
      const b0 = add(hip, P(-3.5, 1));
      line(c, b0, add(b0, mul(dir(back), backLen)), thick(p.gear, 2.2));
    }
  }
  /** Seen from above: both arms at spread degrees from straight ahead. Returns the hands. */
  function top(c, spread, p) {
    const cy = 50, shL = P(41, cy), shR = P(59, cy);
    c.globalAlpha = p.far.alpha; c.strokeStyle = p.far.color; c.lineWidth = p.far.w;
    c.beginPath(); c.ellipse(50, cy, 12, 5, 0, 0, Math.PI * 2); c.stroke(); c.globalAlpha = 1;
    circle(c, 50, cy, HEAD, p.head);
    const arm = (sh, sd) => {
      const a = (spread * Math.PI) / 180, a2 = ((spread - 8) * Math.PI) / 180;
      const e = P(sh.x + sd * Math.sin(a) * UPPER, sh.y - Math.cos(a) * UPPER);
      const h = P(e.x + sd * Math.sin(a2) * FORE, e.y - Math.cos(a2) * FORE);
      line(c, sh, e, p.body); line(c, e, h, p.body);
      return h;
    };
    return [arm(shL, -1), arm(shR, 1)];
  }

  // Each entry: (ctx, t, pens). t is 0 (start of the rep) to 1. noFloor: seen from above or hanging.
  const A = (draw, noFloor = false) => ({ draw, noFloor });
  const ALL = {
    "Flat Barbell Bench Press": A((c, t, p) => {
      benchFlat(c, p, 52, 20, 70);
      const j = side(c, { hip: P(62, 49.5), torso: 270, hand: mp(P(46, 41), P(44, 24), t), elbowPref: P(-0.4, 1), foot: P(80, GROUND), kneePref: P(0, -1) }, p, true, false);
      plate(c, j.hand, p);
    }),
    "Incline Dumbbell Press": A((c, t, p) => {
      const hip = P(58, 54);
      seat(c, p, hip, 225, 26);
      const j = side(c, { hip, torso: 225, hand: mp(P(44, 33), P(55, 19), t), elbowPref: P(-0.3, 1), foot: P(74, GROUND), kneePref: P(0, -1) }, p, true, false);
      dumbbell(c, j.hand, p);
    }),
    "Machine Chest Press": A((c, t, p) => {
      const hip = P(36, 52);
      seat(c, p, hip, 186);
      ln(c, 30, 54, 30, 6, p.gear); ln(c, 30, 6, 44, 6, p.gear);
      const hand = mp(P(47, 31), P(64, 31), t), piv = P(44, 6);
      circle(c, piv.x, piv.y, 2, p.gearFill);
      line(c, piv, hand, thick(p.gear, 1.8));
      const j = side(c, { hip, torso: 180, hand, elbowPref: P(-1, 0.4), foot: P(56, GROUND), kneePref: P(0, -1) }, p, true, false);
      ln(c, j.hand.x, j.hand.y - 3.5, j.hand.x, j.hand.y + 3.5, asStroke(p.gearFill, p.body.w));
    }),
    "Cable Fly": A((c, t, p) => {
      const [hl, hr] = top(c, m(92, -4, t), p);
      circle(c, 10, 58, 2, p.gearFill); circle(c, 90, 58, 2, p.gearFill);
      line(c, P(10, 58), hl, p.gear); line(c, P(90, 58), hr, p.gear);
      rect(c, 4, 52, 9, 64, p); rect(c, 91, 52, 96, 64, p);
      circle(c, hl.x, hl.y, 1.6, p.gearFill); circle(c, hr.x, hr.y, 1.6, p.gearFill);
    }, true),
    "Overhead Cable Triceps Extension": A((c, t, p) => {
      const j = side(c, { hip: add(STAND_HIP, P(2, 0)), torso: 160, ua: 168, fa: m(262, 168, t), foot: P(56, GROUND), foot2: P(36, GROUND) }, p);
      cable(c, 8, P(10, 30), j.hand, p);
    }),
    "Triceps Pushdown": A((c, t, p) => {
      const j = side(c, { hip: STAND_HIP, torso: 175, ua: 8, fa: m(150, 2, t), foot: P(48, GROUND) }, p);
      cable(c, 80, P(78, 6), j.hand, p);
      ln(c, j.hand.x - 2, j.hand.y, j.hand.x + 2, j.hand.y, asStroke(p.gearFill, p.body.w));
    }),
    "Lat Pulldown": A((c, t, p) => {
      const hip = P(42, 54);
      seat(c, p, hip, null);
      rect(c, 52, 44, 60, 47, p);
      const j = side(c, { hip, torso: 182, hand: mp(P(47, 4), P(46, 24), t), elbowPref: P(1, 0.4), foot: P(60, GROUND), kneePref: P(1, -1) }, p, true, false);
      ln(c, j.hand.x - 8, j.hand.y, j.hand.x + 8, j.hand.y, asStroke(p.gearFill, p.body.w));
      ln(c, j.hand.x, j.hand.y, j.hand.x, 0, p.gear);
    }),
    "Chest-Supported Row": A((c, t, p) => {
      const hip = P(38, 46), tor = 138;
      const p0 = add(add(hip, mul(dir(tor - 90), 3.6)), mul(dir(tor), 6));
      line(c, p0, add(p0, mul(dir(tor), 18)), thick(p.gear, 2.6));
      ln(c, p0.x + 4, p0.y + 2, p0.x + 4, GROUND, p.gear);
      const sh = add(hip, mul(dir(tor), TORSO));
      const j = side(c, { hip, torso: tor, hand: mp(add(sh, P(1, 24)), add(sh, P(-8, 12)), t), elbowPref: P(-1, -0.4), foot: P(30, GROUND), kneePref: P(1, 0) }, p, true, false);
      dumbbell(c, j.hand, p);
    }),
    "Single-Arm Cable Row": A((c, t, p) => {
      const hip = P(36, 54);
      seat(c, p, hip, null);
      const j = side(c, { hip, torso: 176, hand: mp(P(64, 36), P(42, 38), t), hand2: P(42, 50), elbowPref: P(-0.2, 1), foot: P(62, GROUND), kneePref: P(0, -1) }, p, true, false);
      cable(c, 88, P(86, 36), j.hand, p);
    }),
    "Incline Dumbbell Curl": A((c, t, p) => {
      const hip = P(56, 54);
      seat(c, p, hip, 222, 26);
      const j = side(c, { hip, torso: 222, ua: -12, fa: m(-12, 160, t), foot: P(74, GROUND), kneePref: P(0, -1) }, p, true, false);
      dumbbell(c, j.hand, p);
    }),
    "Hammer Curl": A((c, t, p) => {
      const j = side(c, { hip: STAND_HIP, torso: 180, ua: 2, fa: m(2, 155, t), foot: P(48, GROUND) }, p, false);
      dumbbell(c, j.hand, p, true);
    }),
    "Dumbbell Shrug": A((c, t, p) => {
      drawFront(c, { ua: 8, fa: 6, shrug: m(0, 3.5, t) }, p, (hl, hr) => { dumbbell(c, hl, p); dumbbell(c, hr, p); });
    }),
    "Seated Dumbbell Shoulder Press": A((c, t, p) => {
      const hip = P(46, 52);
      seat(c, p, hip, 184);
      const j = side(c, { hip, torso: 180, hand: mp(P(50, 22), P(48, 3), t), elbowPref: P(1, 0.6), foot: P(64, GROUND), kneePref: P(0, -1) }, p, true, false);
      dumbbell(c, j.hand, p);
    }),
    "Cable Lateral Raise": A((c, t, p) => {
      const a = m(14, 88, t);
      drawFront(c, { ua: 6, fa: 4, uaR: a, faR: a + 6 }, p, (_, hr) => cable(c, 8, P(10, 70), hr, p));
    }),
    "Dumbbell Lateral Raise": A((c, t, p) => {
      const a = m(12, 88, t);
      drawFront(c, { ua: a, fa: a + 6 }, p, (hl, hr) => { dumbbell(c, hl, p); dumbbell(c, hr, p); });
    }),
    "Reverse Pec Deck": A((c, t, p) => {
      rect(c, 42, 34, 58, 40, p);
      const [hl, hr] = top(c, m(-4, 92, t), p);
      const piv = P(50, 26);
      circle(c, piv.x, piv.y, 2, p.gearFill);
      line(c, piv, hl, p.gear); line(c, piv, hr, p.gear);
      circle(c, hl.x, hl.y, 1.6, p.gearFill); circle(c, hr.x, hr.y, 1.6, p.gearFill);
    }, true),
    "Ab Crunch Machine": A((c, t, p) => {
      const hip = P(42, 52);
      seat(c, p, hip, null);
      const tor = m(180, 140, t);
      const sh = add(hip, mul(dir(tor), TORSO));
      const hand = add(add(sh, mul(dir(tor), 4)), mul(dir(tor - 90), 4));
      const piv = P(34, 8);
      circle(c, piv.x, piv.y, 2, p.gearFill);
      line(c, piv, hand, thick(p.gear, 1.6));
      side(c, { hip, torso: tor, hand, elbowPref: P(1, 0.3), foot: P(60, GROUND), kneePref: P(0, -1), head: m(0, -15, t) }, p, true, false);
    }),
    "Cable Crunch": A((c, t, p) => {
      const hip = P(42, 58), tor = m(160, 100, t);
      const j = side(c, { hip, torso: tor, ua: tor + 160, fa: tor - 40, foot: P(26, GROUND), th: 0, kneePref: P(0, 1), head: m(0, -20, t) }, p, true, false);
      ln(c, j.knee.x, j.knee.y, 26, GROUND, p.body);
      cable(c, 84, P(82, 6), j.hand, p);
    }),
    "Hanging Leg Raise": A((c, t, p) => {
      ln(c, 30, 2, 70, 2, asStroke(p.gearFill, p.body.w));
      const leg = m(4, 95, t);
      side(c, { hip: P(50, 2 + UPPER + FORE + TORSO - 2), torso: 180, ua: 180, fa: 180, th: leg, sh: leg - m(0, 8, t) }, p);
    }, true),
    "Face Pull": A((c, t, p) => {
      const j = side(c, { hip: add(STAND_HIP, P(-4, 0)), torso: 182, hand: mp(P(68, 16), P(46, 14), t), elbowPref: P(-0.6, -1), foot: P(48, GROUND), foot2: P(34, GROUND) }, p);
      cable(c, 86, P(84, 16), j.hand, p);
    }),
    "Neutral-Grip Pull-Up": A((c, t, p) => {
      const bar = 3;
      ln(c, 24, bar, 76, bar, asStroke(p.gearFill, p.body.w));
      const hipY = m(GROUND - THIGH - SHIN - 1, bar + TORSO + 1, t);
      drawFront(c, { hipY, ua: 0, fa: 0, legs: -3, hand: P(62, bar) }, p);
    }),
    "Hack Squat": A((c, t, p) => {
      const up = dir(205), front = dir(115);
      const r0 = P(68, 73), railTop = add(r0, mul(up, 70));
      line(c, r0, railTop, thick(p.gear, 1.4));
      ln(c, railTop.x, railTop.y, railTop.x - 4, GROUND, p.gear);
      ln(c, railTop.x - 6, GROUND, r0.x + 8, GROUND, p.gear);
      const pl0 = add(add(r0, mul(up, 2)), mul(front, 3));
      line(c, pl0, add(pl0, mul(front, 14)), asStroke(p.gearFill, p.body.w * 1.4));
      const foot = add(add(r0, mul(up, 4.5)), mul(front, 10));
      const s = m(36, 17, t);
      const hip = add(add(r0, mul(up, s)), mul(front, 4.5));
      const sh = add(hip, mul(up, TORSO));
      const b0 = add(add(r0, mul(up, s - 2)), mul(front, 1.8));
      line(c, b0, add(b0, mul(up, TORSO + 3)), thick(p.gear, 2.6));
      rect(c, sh.x - 1, sh.y - 4.5, sh.x + 6, sh.y - 1.5, p);
      side(c, { hip, torso: 205, hand: add(add(sh, mul(front, 5)), mul(up, 1)), elbowPref: P(1, 0.6), foot, kneePref: P(1, -0.6) }, p, false, false);
    }),
    "Romanian Deadlift": A((c, t, p) => {
      const hip = P(48 + m(0, -7, t), STAND_HIP.y + m(0, 2, t));
      const j = side(c, { hip, torso: m(180, 110, t), ua: 0, fa: 0, foot: P(50, GROUND), kneePref: P(1, 0) }, p, false);
      plate(c, j.hand, p, 5.5);
    }),
    "Trap Bar Deadlift": A((c, t, p) => {
      const up = 1 - t;
      const hip = P(m(40, 47, up), m(54, STAND_HIP.y, up));
      const j = side(c, { hip, torso: m(135, 180, up), ua: 0, fa: 0, foot: P(50, GROUND), kneePref: P(1, 0) }, p, false);
      plate(c, j.hand, p, 5.5);
    }),
    "Back Squat": A((c, t, p) => {
      const hip = P(m(47, 36, t), m(STAND_HIP.y, 58, t)), tor = m(178, 140, t);
      const j = side(c, { hip, torso: tor, ua: tor + 160, fa: tor - 20, foot: P(50, GROUND), kneePref: P(1, 0) }, p, false);
      plate(c, add(j.shoulder, mul(dir(tor + 90), -2)), p, 5.5);
    }),
    "Bulgarian Split Squat": A((c, t, p) => {
      benchFlat(c, p, 52, 6, 22);
      const hip = P(m(40, 38, t), m(42, 56, t));
      const j = side(c, { hip, torso: m(178, 172, t), ua: 0, fa: 0, foot: P(54, GROUND), kneePref: P(1, 0), foot2: P(18, 51), kneePref2: P(0, 1) }, p, false);
      dumbbell(c, j.hand, p, true);
    }),
    "Walking Lunge": A((c, t, p) => {
      // Long step: the back knee drops toward the floor, the front shin stays fairly upright.
      const hip = P(m(42, 40, t), m(43, 58, t));
      const j = side(c, { hip, torso: m(180, 176, t), ua: 0, fa: 0, foot: P(58, GROUND), kneePref: P(1, 0), foot2: P(22, GROUND - 1), kneePref2: P(0, 1) }, p, false);
      dumbbell(c, j.hand, p, true);
    }),
    "Leg Press": A((c, t, p) => {
      const hip = P(30, 62);
      line(c, P(27, 65), add(P(27, 65), mul(dir(225), 26)), thick(p.gear, 2.4));
      rect(c, 24, 64, 42, 67, p);
      ln(c, 32, 67, 32, GROUND, p.gear);
      const pushDir = dir(130);
      const foot = add(P(50, 47), mul(pushDir, m(0, 16, 1 - t)));
      line(c, add(P(50, 47), mul(pushDir, -2)), add(P(50, 47), mul(pushDir, 44)), p.gear);
      const plateA = add(foot, mul(dir(220), 9)), plateB = add(foot, mul(dir(40), 9));
      line(c, add(plateA, mul(pushDir, 1.5)), add(plateB, mul(pushDir, 1.5)), asStroke(p.gearFill, p.body.w * 1.5));
      circle(c, foot.x + pushDir.x * 6, foot.y + pushDir.y * 6, 4, p.gear);
      side(c, { hip, torso: 225, ua: 110, fa: 80, foot, kneePref: P(0, -1) }, p, false, false);
    }),
    "Leg Extension": A((c, t, p) => {
      const hip = P(40, 50);
      seat(c, p, hip, 188);
      const sh = m(-2, 88, t);
      const j = side(c, { hip, torso: 182, ua: 20, fa: 40, th: 92, sh }, p, false, false);
      const roller = add(j.foot, mul(dir(sh + 90), 2.6));
      circle(c, j.knee.x, j.knee.y, 2, p.gearFill);
      line(c, add(j.knee, mul(dir(sh + 90), 2.6)), roller, thick(p.gear, 1.6));
      circle(c, roller.x, roller.y, 2.4, p.gearFill);
    }),
    "Seated Leg Curl": A((c, t, p) => {
      const hip = P(40, 50);
      seat(c, p, hip, 188);
      rect(c, 46, 44, 58, 47, p);
      const sh = m(88, -8, t);
      const j = side(c, { hip, torso: 182, ua: 20, fa: 40, th: 92, sh }, p, false, false);
      const roller = add(j.foot, mul(dir(sh - 90), 2.6));
      circle(c, j.knee.x, j.knee.y, 2, p.gearFill);
      line(c, add(j.knee, mul(dir(sh - 90), 2.6)), roller, thick(p.gear, 1.6));
      circle(c, roller.x, roller.y, 2.4, p.gearFill);
    }),
    "Lying Leg Curl": A((c, t, p) => {
      benchFlat(c, p, 54, 14, 64);
      const sh = m(90, 195, t);
      const j = side(c, { hip: P(46, 51), torso: 270, ua: 268, fa: 250, th: 90, sh }, p, false, false);
      const roller = add(j.foot, mul(dir(sh + 90), -2.6));
      circle(c, j.knee.x, j.knee.y, 2, p.gearFill);
      line(c, add(j.knee, mul(dir(sh + 90), -2.6)), roller, thick(p.gear, 1.6));
      circle(c, roller.x, roller.y, 2.4, p.gearFill);
    }),
    "Standing Calf Raise": A((c, t, p) => {
      const lift = m(0, 4, t);
      rect(c, 40, GROUND - 3, 56, GROUND + 1, p);
      const j = side(c, { hip: add(STAND_HIP, P(0, -3 - lift)), torso: 180, ua: 2, fa: 2, foot: P(48, GROUND - 3 - lift) }, p, false);
      ln(c, j.foot.x - 3, j.foot.y + lift, j.foot.x + 2, j.foot.y, p.body);
      plate(c, j.shoulder, p, 3);
    }),
    "Seated Calf Raise": A((c, t, p) => {
      const lift = m(0, 4, t), hip = P(38, 50);
      seat(c, p, hip, null);
      rect(c, 50, GROUND - 2, 62, GROUND + 1, p);
      const foot = P(56, GROUND - 2 - lift);
      const knee = ik(hip, foot, THIGH, SHIN, P(0, -1));
      rect(c, knee.x - 4, knee.y - 4, knee.x + 6, knee.y - 1, p);
      const j = side(c, { hip, torso: 180, hand: add(knee, P(0, -5)), elbowPref: P(1, 0.5), foot, kneePref: P(0, -1) }, p, false, false);
      ln(c, j.foot.x - 3, j.foot.y + lift, j.foot.x + 2, j.foot.y, p.body);
    }),
    "Hip Thrust": A((c, t, p) => {
      // Upper back on the bench edge, feet planted; hips drive up until level with the shoulders.
      benchFlat(c, p, 52, 4, 26);
      const hip = mp(P(40, 64), P(45, 51), t);
      const j = side(c, { hip, torso: m(232, 268, t), hand: add(hip, P(3, -6)), elbowPref: P(0, -1), foot: P(62, GROUND), kneePref: P(0, -1) }, p, false, false);
      plate(c, j.hand, p, 6);
    }),
    "Back Extension": A((c, t, p) => {
      // 45 degree bench: feet locked behind, hips on the pad; the body hinges down and comes back up in line with the legs.
      line(c, P(22, 76), P(52, 46), thick(p.gear, 2.2));
      rect(c, 21, 64, 31, 67, p);
      const hip = P(52, 40);
      line(c, P(51, 45), P(59, 37), thick(p.gear, 2.8));
      const tor = m(35, 135, t);
      side(c, { hip, torso: tor, hand: add(hip, mul(dir(tor), 17)), elbowPref: P(-1, 0), foot: P(29, 63), kneePref: P(1, -1), head: m(10, 0, t) }, p, false, false);
    }),
  };

  /** The animation for a lift, or the closest known movement. Null when nothing fits. */
  function forName(name) {
    if (!name) return null;
    if (ALL[name]) return ALL[name];
    const n = name.toLowerCase();
    const has = (...w) => w.some((x) => n.includes(x));
    const key =
      has("seated calf") ? "Seated Calf Raise" :
      has("calf") ? "Standing Calf Raise" :
      has("cable crunch") ? "Cable Crunch" :
      has("crunch", "sit-up", "situp") ? "Ab Crunch Machine" :
      has("leg raise", "knee raise", "hanging") ? "Hanging Leg Raise" :
      has("romanian", "rdl", "stiff", "good morning") ? "Romanian Deadlift" :
      has("deadlift") ? "Trap Bar Deadlift" :
      has("lunge") ? "Walking Lunge" :
      has("split squat", "step-up", "step up") ? "Bulgarian Split Squat" :
      has("hack") ? "Hack Squat" :
      has("leg press") ? "Leg Press" :
      has("squat") ? "Back Squat" :
      has("leg extension") ? "Leg Extension" :
      has("lying leg curl", "prone") ? "Lying Leg Curl" :
      has("leg curl", "hamstring curl") ? "Seated Leg Curl" :
      has("hammer") ? "Hammer Curl" :
      has("curl") ? "Incline Dumbbell Curl" :
      has("straight-arm") ? null :
      has("pulldown", "pull-down") ? "Lat Pulldown" :
      has("pull-up", "pullup", "chin-up", "chinup") ? "Neutral-Grip Pull-Up" :
      has("face pull") ? "Face Pull" :
      has("cable row", "seated row") ? "Single-Arm Cable Row" :
      has("row") ? "Chest-Supported Row" :
      has("rear delt", "reverse fly", "reverse pec") ? "Reverse Pec Deck" :
      has("cable lateral") ? "Cable Lateral Raise" :
      has("lateral", "side raise") ? "Dumbbell Lateral Raise" :
      has("fly", "flye", "pec deck") ? "Cable Fly" :
      has("shrug") ? "Dumbbell Shrug" :
      has("pushdown", "push-down") ? "Triceps Pushdown" :
      has("overhead") && has("tricep", "extension") ? "Overhead Cable Triceps Extension" :
      has("skull", "tricep") ? "Overhead Cable Triceps Extension" :
      has("shoulder press", "overhead press", "military") ? "Seated Dumbbell Shoulder Press" :
      has("incline") && has("press") ? "Incline Dumbbell Press" :
      has("bench") ? "Flat Barbell Bench Press" :
      has("machine") && has("press") ? "Machine Chest Press" :
      has("hip thrust", "glute bridge") ? "Hip Thrust" :
      has("back extension", "hyperextension") ? "Back Extension" :
      has("bench", "chest press", "push-up", "pushup", "dumbbell press") ? "Flat Barbell Bench Press" :
      null;
    return key ? ALL[key] : null;
  }

  function pens(body, gear) {
    return {
      body: { w: 2.6, color: body },
      far: { w: 2.3, color: body, alpha: 0.41 },
      gear: { w: 1.4, color: gear },
      gearFill: { w: 1.4, color: gear, fill: true },
      head: { w: 1, color: body, fill: true },
    };
  }

  /** Smooth back and forth: 0 to 1 over the lift, then back. */
  const phase = (ms, period = 2400) => (1 - Math.cos(((ms % period) / period) * 2 * Math.PI)) / 2;

  /** Draws one frame of anim into the canvas at t (0 to 1). */
  function frame(canvas, anim, t, body, gear) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    const c = canvas.getContext("2d");
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, canvas.width, canvas.height);
    const s = Math.min(w / 100, h / 80) * dpr;
    c.translate((canvas.width - 100 * s) / 2, (canvas.height - 80 * s) / 2);
    c.scale(s, s);
    c.lineCap = "round"; c.lineJoin = "round";
    const p = pens(body, gear);
    if (!anim.noFloor) floor(c, p);
    anim.draw(c, t, p);
  }

  // Animate every .lift-anim canvas on the page. Colors come from the theme's CSS variables.
  let colors = null;
  function loop(now) {
    const list = document.querySelectorAll("canvas.lift-anim");
    if (list.length) {
      if (!colors) {
        const cs = getComputedStyle(document.documentElement);
        colors = {
          body: cs.getPropertyValue("--anim-body").trim() || cs.getPropertyValue("--text").trim() || "#B49CFF",
          gear: cs.getPropertyValue("--anim-gear").trim() || cs.getPropertyValue("--muted").trim() || "#949CAD",
        };
      }
      const t = phase(now);
      list.forEach((cv) => {
        const anim = forName(cv.dataset.ex);
        if (anim) frame(cv, anim, t, colors.body, colors.gear);
      });
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  window.LiftAnim = { forName, frame, phase, all: ALL };
})();
