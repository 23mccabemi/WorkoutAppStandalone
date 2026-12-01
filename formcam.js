"use strict";
/*
 * Form check screen: camera, live stick figure and rep count, then the report. Ported from Clyde's
 * FormCameraActivity, StickFigure and FormReportScreen. Pose comes from MediaPipe Pose Landmarker (web) running
 * on the phone. No video is stored or uploaded: only the pose points of this set, kept in memory until the screen
 * closes, plus the report (numbers and flags) in this phone's storage.
 *
 * FormCam.open({ exercise, practice, onUse(report) -> message })
 */
(function () {
  const MP_VER = "0.10.32";
  const MP_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VER}`;
  const MODELS = [
    "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task",
    "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task",
  ];
  const STILL_MS = 6000;
  const MAX_SET_MS = 5 * 60000;
  const IN_FRAME_MS = 1500;
  const HIST_KEY = "bigmike.form.v1";
  const KEEP = 20;
  const C = { live: "#39FF88", joint: "#FFFFFF", ghost: "#4FC3FF", arc: "#FFC94D", hit: "#39FF88", target: "#FF4D6D", worst: "#FF8A3D", good: "#39D98A", ok: "#F5B04C", bad: "#FF6B6B", dim: "#949CAD" };
  const F = () => window.BMForm;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ICON = {
    close: `<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>`,
    flip: `<svg viewBox="0 0 24 24"><path d="M3.5 8.5A1.5 1.5 0 0 1 5 7h2.5l1.6-2.2h5.8L16.5 7H19a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z"/><path d="M9 12.5a3 3 0 0 1 5.2-2M15 13.5a3 3 0 0 1-5.2 2"/><path d="M14.6 8.6v2h-2M9.4 17.4v-2h2"/></svg>`,
    play: `<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>`,
    pause: `<svg viewBox="0 0 24 24"><path d="M7 5h3v14H7zM14 5h3v14h-3z" fill="currentColor"/></svg>`,
  };

  // ---------------- pose model (loaded once, kept for the session) ----------------
  let landmarker = null, loading = null;
  async function getLandmarker() {
    if (landmarker) return landmarker;
    if (!loading) loading = (async () => {
      const vision = await import(`${MP_BASE}/vision_bundle.mjs`);
      const fileset = await vision.FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`);
      let err = null;
      let order = ["GPU", "CPU"];
      try { if (localStorage.getItem("bigmike.formDelegate") === "CPU") order = ["CPU"]; } catch (e) { /* default */ }
      for (const delegate of order) {
        for (const url of MODELS) {
          try {
            return await vision.PoseLandmarker.createFromOptions(fileset, {
              baseOptions: { modelAssetPath: url, delegate },
              runningMode: "VIDEO", numPoses: 1,
              minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
            });
          } catch (e) { err = e; }
        }
      }
      throw err || new Error("no model");
    })();
    try { landmarker = await loading; } catch (e) { loading = null; throw e; }
    return landmarker;
  }

  // ---------------- history (last 20 reports per lift, this phone only) ----------------
  function readHist() { try { return JSON.parse(localStorage.getItem(HIST_KEY)) || {}; } catch (e) { return {}; } }
  function history(ex) { return readHist()[ex.trim().toLowerCase()] || []; }
  function saveReport(r) {
    try {
      const all = readHist(), k = r.exercise.trim().toLowerCase();
      all[k] = (all[k] || []).concat([{ at: Date.now(), r }]).slice(-KEEP);
      localStorage.setItem(HIST_KEY, JSON.stringify(all));
    } catch (e) { /* storage full or blocked: the report still shows */ }
  }

  // ---------------- where to put the phone ----------------
  const VIEW_WORD = { SIDE: "from the side", FRONT: "from the front", ANGLED: "at an angle", UNKNOWN: "where it sees you" };
  /** Setup tip and best view for a lift: the pattern's, or by what it's counted on for lifts without one. */
  function setupFor(exercise) {
    const { Patterns } = F();
    const p = Patterns.forExercise(exercise);
    if (p !== "UNKNOWN") return { tip: Patterns.setupTip(p), view: Patterns.suggestedView(p) };
    const j = Patterns.countSpec(exercise)?.joint?.name;
    const T = {
      SPREAD: ["Face the phone, both arms and your hips in view.", "FRONT"],
      KNEE_SPREAD: ["Face the phone, hips and knees in view.", "FRONT"],
      SHRUG: ["Face the phone, head, shoulders and hips in view.", "FRONT"],
      RISE: ["Put the phone to your side and keep it still, whole body in view.", "SIDE"],
      KNEE_RISE: ["Put the phone to your side and keep it still, hips and knees in view.", "SIDE"],
      ANKLE: ["Put the phone to your side, legs and feet in view.", "SIDE"],
      KNEE: ["Put the phone to your side, hips to feet in view.", "SIDE"],
      ELBOW: ["Put the phone to your side, shoulder, arm and hips in view.", "SIDE"],
      HIP: ["Put the phone to your side, whole body in view.", "SIDE"],
      SHOULDER: ["Put the phone to your side, arms and hips in view.", "SIDE"],
    }[j];
    return T ? { tip: T[0], view: T[1] } : { tip: Patterns.setupTip(p), view: Patterns.suggestedView(p) };
  }
  const PHASE = { TOP: "Start", DOWN: "Working", BOTTOM: "At the target", UP: "Coming back" };

  // ---------------- stick figure (StickFigure.kt) ----------------
  const BONES = [[11, 12], [23, 24], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 25], [25, 27], [24, 26], [26, 28],
    [27, 29], [29, 31], [27, 31], [28, 30], [30, 32], [28, 32]];
  const MIN_VIS = Math.fround(0.35);
  function figureMap(w, h, aspect, fill, mirror) {
    const a = Math.min(5, Math.max(0.2, aspect || 0.75));
    const s = fill ? Math.max(w / a, h) : Math.min(w / a, h);
    const dw = a * s, dh = s, ox = (w - dw) / 2, oy = (h - dh) / 2;
    return (l) => [ox + (mirror ? 1 - l.x : l.x) * dw, oy + l.y * dh];
  }
  function line(c, a, b, color, w, dash) {
    c.strokeStyle = color; c.lineWidth = w; c.lineCap = "round"; c.setLineDash(dash || []);
    c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]); c.stroke();
  }
  function drawFigure(c, f, pt, color, sw, dashed) {
    if (!f || f.lm.length < 33) return;
    const dash = dashed ? [sw * 1.6, sw * 1.1] : null;
    if (!dashed) BONES.forEach(([a, b]) => { const la = f.lm[a], lb = f.lm[b]; if (la.v >= MIN_VIS && lb.v >= MIN_VIS) line(c, pt(la), pt(lb), "rgba(0,0,0,.6)", sw + 4); });
    BONES.forEach(([a, b]) => { const la = f.lm[a], lb = f.lm[b]; if (la.v >= MIN_VIS && lb.v >= MIN_VIS) line(c, pt(la), pt(lb), color, sw, dash); });
    const nose = f.lm[0], ls = f.lm[11], rs = f.lm[12];
    if (nose.v >= MIN_VIS) {
      const n = pt(nose), shOk = ls.v >= MIN_VIS && rs.v >= MIN_VIS;
      const sh = shOk ? Math.hypot(pt(ls)[0] - pt(rs)[0], pt(ls)[1] - pt(rs)[1]) : 0;
      const r = Math.max(sh * 0.32, sw * 2.2);
      c.strokeStyle = color; c.lineWidth = sw * 0.8; c.setLineDash(dash || []);
      c.beginPath(); c.arc(n[0], n[1], r, 0, Math.PI * 2); c.stroke();
      if (shOk) {
        const m = [(pt(ls)[0] + pt(rs)[0]) / 2, (pt(ls)[1] + pt(rs)[1]) / 2];
        const dx = m[0] - n[0], dy = m[1] - n[1], d = Math.hypot(dx, dy);
        if (d > r) line(c, [n[0] + (dx / d) * r, n[1] + (dy / d) * r], m, color, sw, dash);
      }
    }
    c.setLineDash([]);
    if (!dashed) [13, 14, 25, 26, 23, 24, 11, 12, 15, 16].forEach((i) => {
      const l = f.lm[i];
      if (l.v >= MIN_VIS) { const p = pt(l); c.fillStyle = C.joint; c.beginPath(); c.arc(p[0], p[1], sw * 0.45, 0, Math.PI * 2); c.fill(); }
    });
  }
  /** The main joint each pattern is judged by (left side); the right side is each index + 1. */
  function mainJoint(p, f) {
    const l = p === "HINGE" ? [11, 23, 25] : p === "RAISE_LATERAL" ? [23, 11, 13] : ["SQUAT", "LUNGE", "UNKNOWN"].includes(p) ? [23, 25, 27] : [11, 13, 15];
    const r = l.map((i) => i + 1);
    const vis = (t) => Math.min(f.lm[t[0]].v, f.lm[t[1]].v, f.lm[t[2]].v);
    const best = vis(l) >= vis(r) ? l : r;
    return vis(best) >= Math.fround(0.3) ? best : null;
  }
  function drawArc(c, f, pt, pattern, target, color, sw) {
    if (!f || f.lm.length < 33) return;
    const t = mainJoint(pattern, f);
    if (!t) return;
    const pa = pt(f.lm[t[0]]), pj = pt(f.lm[t[1]]), pb = pt(f.lm[t[2]]);
    const angA = Math.atan2(pa[1] - pj[1], pa[0] - pj[0]) * 180 / Math.PI;
    const angB = Math.atan2(pb[1] - pj[1], pb[0] - pj[0]) * 180 / Math.PI;
    const sweep = (((angB - angA) % 360) + 540) % 360 - 180;
    const r = Math.max(Math.min(Math.hypot(pa[0] - pj[0], pa[1] - pj[1]), Math.hypot(pb[0] - pj[0], pb[1] - pj[1])) * 0.45, sw * 3);
    c.globalAlpha = 0.9; c.strokeStyle = color; c.lineWidth = sw * 0.7; c.lineCap = "round"; c.setLineDash([]);
    c.beginPath(); c.arc(pj[0], pj[1], r, angA * Math.PI / 180, (angA + sweep) * Math.PI / 180, sweep < 0); c.stroke();
    c.globalAlpha = 1;
    if (target != null && !isNaN(target)) {
      const a = (angA + (sweep >= 0 ? 1 : -1) * target) * Math.PI / 180, dx = Math.cos(a), dy = Math.sin(a);
      line(c, [pj[0] + dx * (r - sw * 1.4), pj[1] + dy * (r - sw * 1.4)], [pj[0] + dx * (r + sw * 1.6), pj[1] + dy * (r + sw * 1.6)], C.target, sw * 0.7);
    }
    c.fillStyle = color; c.beginPath(); c.arc(pj[0], pj[1], sw * 0.7, 0, Math.PI * 2); c.fill();
  }
  /** Sizes a canvas to its box at the screen's pixel ratio and returns its 2D context in CSS pixels. */
  function prep(cv) {
    const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const c = cv.getContext("2d");
    c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
    return { c, w, h };
  }

  // ---------------- state ----------------
  let st = null, root = null, video = null, canvas = null, stream = null, raf = 0, wake = null;
  const $ = (s) => root.querySelector(s);

  function open(opts) {
    if (!window.BMForm) return;
    close(true);
    const { Patterns } = F();
    st = {
      exercise: opts.exercise, practice: !!opts.practice || !opts.onUse, onUse: opts.onUse || null,
      pattern: Patterns.forExercise(opts.exercise), setup: setupFor(opts.exercise),
      stage: "loading", front: false, recording: false, armed: false, error: null, framing: null,
      frame: null, frames: [], counter: null, goodSince: 0, lastMoveTs: 0, refAngle: NaN, liveStart: 0,
      lastTs: 0, lastVideoTime: -1, lastCue: null, reps: 0, aspect: 0.75, report: null, used: null, uiKey: "",
    };
    root = document.getElementById("formcam");
    root.innerHTML = `<video class="fc-video" playsinline muted autoplay></video><div class="fc-dim"></div><canvas class="fc-canvas"></canvas><div class="fc-ui"></div>`;
    video = root.querySelector("video"); canvas = root.querySelector("canvas");
    root.classList.add("open");
    document.body.classList.add("cam-open");
    paint();
    keepAwake();
    if (!opts.noCamera) begin();
  }

  async function begin() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return fail("error", "This browser can't use the camera here. Open BigMike from the home screen icon or in Safari.");
    }
    try { await getLandmarker(); } catch (e) {
      return fail("error", "The pose model didn't load. It needs internet the first time. Check the connection and try again.");
    }
    if (!st) return;
    await startCamera();
  }

  async function startCamera() {
    stopStream();
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: st.front ? "user" : "environment" } });
      // no width/height: asking for 640x480 makes browsers crop a portrait camera to landscape (cuts off head and feet)
    } catch (e) {
      if (!st) return;
      if (e && (e.name === "NotAllowedError" || e.name === "SecurityError")) return fail("denied");
      return fail("error", "The camera didn't open" + (e && e.name === "NotFoundError" ? ": no camera found." : ". Close other apps that use it and try again."));
    }
    if (!st) { stopStream(); return; }
    video.srcObject = stream;
    video.classList.toggle("mirror", st.front);
    stream.getVideoTracks().forEach((t) => { t.onended = () => { if (st && st.stage === "camera") { st.error = "The camera stopped. Tap Done, or close and try again."; paint(); } }; });
    try { await video.play(); } catch (e) { /* autoplay with muted + playsinline should not need a tap */ }
    st.stage = "camera"; st.error = null;
    paint();
    cancelAnimationFrame(raf); raf = requestAnimationFrame(loop);
  }

  function fail(stage, msg) {
    if (!st) return;
    st.stage = stage; st.error = msg || null;
    paint();
  }

  function stopStream() {
    if (stream) stream.getTracks().forEach((t) => { try { t.onended = null; t.stop(); } catch (e) { /* ignore */ } });
    stream = null;
    if (video) video.srcObject = null;
  }

  function close(silent) {
    cancelAnimationFrame(raf); raf = 0;
    stopStream();
    try { speechSynthesis.cancel(); } catch (e) { /* no speech */ }
    try { wake?.release(); } catch (e) { /* ignore */ }
    wake = null;
    if (root) { root.classList.remove("open"); root.innerHTML = ""; }
    document.body.classList.remove("cam-open");
    st = null;
    if (!silent && typeof render === "function") render();
  }

  async function keepAwake() {
    try { if ("wakeLock" in navigator && !wake) { wake = await navigator.wakeLock.request("screen"); wake.addEventListener("release", () => { wake = null; }); } } catch (e) { wake = null; }
  }

  function speak(text) {
    try {
      if (!("speechSynthesis" in window)) return;
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 1.05;
      speechSynthesis.cancel();
      speechSynthesis.speak(u);
    } catch (e) { /* no speech */ }
  }

  // ---------------- live loop ----------------
  function loop() {
    if (!st) return;
    raf = requestAnimationFrame(loop);
    if (st.stage !== "camera" || !landmarker || !video || video.readyState < 2) return;
    if (video.currentTime === st.lastVideoTime) return;
    st.lastVideoTime = video.currentTime;
    if (video.videoWidth) st.aspect = video.videoWidth / video.videoHeight;
    let ts = Math.round(performance.now());
    if (ts <= st.lastTs) ts = st.lastTs + 1;
    st.lastTs = ts;
    let res;
    const t0 = performance.now();
    try { res = landmarker.detectForVideo(video, ts); st.detMs = st.detMs ? st.detMs * 0.9 + (performance.now() - t0) * 0.1 : performance.now() - t0; } catch (e) {
      st.error = "Pose tracking stopped. Close and try again."; paint(); return;
    }
    onPose(res, ts);
  }

  function toFrame(res, t) {
    const img = res && res.landmarks && res.landmarks[0];
    if (!img) return { t, lm: [] };
    const world = res.worldLandmarks && res.worldLandmarks[0];
    return {
      t,
      lm: img.map((l, i) => {
        const w = world && world[i];
        return F().lm(l.x, l.y, l.z, l.visibility ?? 1, w ? w.x : NaN, w ? w.y : NaN, w ? w.z : NaN);
      }),
    };
  }

  function onPose(res, ts) {
    const { Analyzer, RepCounter } = F();
    const fr = toFrame(res, 0);
    let problem = null;
    try { problem = Analyzer.framingProblem(st.pattern, fr); } catch (e) { problem = null; }
    if (!problem && !fr.lm.length) problem = "Step into the frame.";
    st.framing = problem;
    // how long the body has been still (for tests and the start hint)
    const prev = st.frame && st.frame.lm.length ? st.frame.lm : null;
    if (prev && fr.lm.length) {
      let d = 0;
      for (const i of F().P.BODY) d += Math.hypot(fr.lm[i].x - prev[i].x, fr.lm[i].y - prev[i].y);
      if (d / F().P.BODY.length > 0.004) st.movedAt = ts;
    } else st.movedAt = ts;
    if (!st.recording) {
      if (st.armed) {
        if (!problem) { if (!st.goodSince) st.goodSince = ts; if (ts - st.goodSince >= IN_FRAME_MS) beginSet(); }
        else st.goodSince = 0;
      }
      st.frame = fr;
      drawLive();
      paint();
      return;
    }
    const f = { t: ts - st.liveStart, lm: fr.lm };
    st.frames.push(f);
    st.frame = f;
    const c = st.counter || (st.counter = RepCounter.forExercise(st.exercise));
    let ev = null;
    try { ev = c.push(f); } catch (e) { ev = null; }
    if (f.lm.length) {
      const a = c.angle;
      if (!isNaN(a) && (isNaN(st.refAngle) || Math.abs(a - st.refAngle) > 10)) { st.refAngle = a; st.lastMoveTs = ts; }
    }
    if (ev) { st.lastMoveTs = ts; speakRep(c.reps); }
    st.reps = c.reps;
    drawLive();
    paint();
    const still = st.reps >= 1 && ts - st.lastMoveTs > STILL_MS;
    if (still || f.t > MAX_SET_MS) endSet();
  }

  /** The rep number, plus at most one short cue for that rep (never the same cue twice in a row). */
  function speakRep(n) {
    const snap = st.frames.slice(), ex = st.exercise;
    setTimeout(() => {
      if (!st || !st.recording) return;
      let cue = null;
      try {
        const r = F().Analyzer.analyze(ex, snap);
        const last = r.perRep.length ? r.perRep[r.perRep.length - 1].index : null;
        cue = r.flags.filter((f) => f.rep === last && f.severity >= 2 && f.message.length <= 40 && f.code !== st.lastCue)
          .reduce((a, f) => (!a || f.severity > a.severity ? f : a), null);
      } catch (e) { cue = null; }
      if (cue) st.lastCue = cue.code;
      speak(cue ? `${n}. ${cue.message}` : String(n));
    }, 0);
  }

  function drawLive() {
    if (!canvas) return;
    const { c, w, h } = prep(canvas);
    if (!st.frame) return;
    const pt = figureMap(w, h, st.aspect, true, st.front);
    const ctr = st.counter;
    const hit = st.recording && ctr && ctr.progress >= 0.95;
    drawFigure(c, st.frame, pt, C.live, 9, false);
    drawArc(c, st.frame, pt, st.pattern, st.recording && ctr ? ctr.target : null, hit ? C.hit : C.arc, 9);
    // per-frame readouts without rebuilding the overlay
    if (st.recording && ctr) {
      const bar = $(".fc-bar i");
      if (bar) { bar.style.width = Math.round(Math.max(0, Math.min(1, ctr.progress)) * 100) + "%"; bar.classList.toggle("hit", !!hit); }
      const ph = $(".fc-phase");
      if (ph) ph.textContent = PHASE[ctr.phase] + (!isNaN(ctr.angle) && !isNaN(ctr.target) ? `  ·  ${Math.round(ctr.angle)}° of ${Math.round(ctr.target)}°` : "");
    }
  }

  // ---------------- set flow ----------------
  function arm() {
    st.armed = true; st.goodSince = 0;
    speak("Get in position. I'll start when I can see all of you.");
    paint();
  }
  function beginSet() {
    if (!st || st.recording || st.stage !== "camera") return;
    st.liveStart = Math.round(performance.now());
    st.lastMoveTs = st.liveStart;
    st.refAngle = NaN; st.frames = []; st.counter = null; st.reps = 0; st.lastCue = null;
    st.recording = true; st.armed = false;
    speak("Go");
    paint();
  }
  function endSet() {
    if (!st) return;
    if (!st.recording) { close(); return; }
    st.recording = false;
    st.stage = "analyzing";
    cancelAnimationFrame(raf); raf = 0;
    stopStream();
    paint();
    setTimeout(() => {
      if (!st) return;
      let r = null;
      try { r = F().Analyzer.analyze(st.exercise, st.frames); } catch (e) { r = null; }
      if (!r) {
        const { Patterns } = F();
        r = { v: 1, exercise: st.exercise, pattern: Patterns.forExercise(st.exercise), reps: 0, perRep: [], flags: [], worstRep: null, score: 100,
          velocityLossPct: null, estRir: null, view: "UNKNOWN", tips: ["No reps counted. Check that your whole body is in the frame."] };
      }
      saveReport(r);
      st.report = r;
      st.hist = history(st.exercise);
      st.stage = "report";
      speak(`${r.reps} rep${r.reps === 1 ? "" : "s"}. Form score ${r.score}.`);
      setupReplay();
      paint();
    }, 150);
  }
  function flip() {
    if (!st || st.recording) return;
    st.front = !st.front;
    startCamera();
  }

  // ---------------- report (FormReportScreen.kt) ----------------
  const scoreColor = (s) => (s >= 85 ? C.good : s >= 65 ? C.ok : C.bad);
  const sevColor = (s) => (s >= 3 ? C.bad : s === 2 ? C.ok : C.dim);
  const secs = (ms) => (ms <= 0 ? "-" : (ms / 1000).toFixed(1) + " s");
  const yn = (b) => (b === true ? "yes" : b === false ? "no" : "-");
  function frameAt(frames, t) {
    if (!frames.length) return null;
    let lo = 0, hi = frames.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (frames[mid].t <= t) lo = mid; else hi = mid - 1; }
    return frames[lo];
  }
  function setupReplay() {
    const fr = st.frames, r = st.report;
    st.rp = { t: fr.length ? fr[0].t : 0, start: fr.length ? fr[0].t : 0, end: fr.length ? fr[fr.length - 1].t : 0, playing: false, picked: null, bottoms: new Map() };
    try {
      const rc = F().RepCounter.forExercise(r.exercise);
      fr.forEach((f) => { const e = rc.push(f); if (e) st.rp.bottoms.set(e.index, e.bottomMs); });
    } catch (e) { /* replay still works without rep times */ }
  }
  const repNo = (idx) => { const i = st.report.perRep.findIndex((p) => p.index === idx); return i >= 0 ? i + 1 : idx; };
  function timeOfRep(idx) {
    const b = st.rp.bottoms;
    if (b.has(idx)) return b.get(idx);
    const sorted = [...b.values()].sort((a, c) => a - c);
    const v = sorted[repNo(idx) - 1];
    if (v != null) return v;
    const pr = st.report.perRep.find((p) => p.index === idx);
    return pr && pr.extra && pr.extra.bottomMs != null ? pr.extra.bottomMs : null;
  }
  function drawReplay() {
    const cv = $(".fc-replay canvas");
    if (!cv || !st.rp) return;
    const { c, w, h } = prep(cv);
    const f = frameAt(st.frames, st.rp.t);
    const pt = figureMap(w, h, st.aspect, false, st.front);
    let ghost = null;
    if (st.rp.picked && f) { try { ghost = F().Analyzer.ghostFor(st.rp.picked, f); } catch (e) { ghost = null; } }
    if (ghost) drawFigure(c, ghost, pt, "rgba(79,195,255,.85)", 6 * 0.8, true);
    if (f) { drawFigure(c, f, pt, C.live, 6, false); drawArc(c, f, pt, st.report.pattern, null, C.arc, 6); }
    const r = st.report;
    const tag = $(".fc-tag");
    if (tag) { const tw = r.worstRep != null ? timeOfRep(r.worstRep) : null; tag.hidden = !(tw != null && Math.abs(tw - st.rp.t) < 400); }
    const tm = $(".fc-time");
    if (tm) tm.textContent = ((st.rp.t - st.rp.start) / 1000).toFixed(1) + " s";
    const cap = $(".fc-cap");
    if (cap) cap.textContent = st.rp.picked ? (ghost ? "Blue: where you want to be" : st.rp.picked.message) : "";
    const sl = $(".fc-scrub input");
    if (sl && document.activeElement !== sl) sl.value = String(st.rp.t);
  }
  function playTick() {
    if (!st || !st.rp || !st.rp.playing) return;
    const now = performance.now(), dt = st.rp.last ? now - st.rp.last : 0;
    st.rp.last = now;
    st.rp.t += dt;
    if (st.rp.t >= st.rp.end) { st.rp.t = st.rp.end; st.rp.playing = false; paint(true); }
    drawReplay();
    if (st.rp.playing) requestAnimationFrame(playTick);
  }
  function jump(t) { if (t == null) return; st.rp.playing = false; st.rp.t = t; paint(true); }

  function reportHtml() {
    const r = st.report, rp = st.rp;
    const flags = r.flags.slice().sort((a, b) => b.severity - a.severity || a.rep - b.rep);
    const hist = st.hist || [];
    const prev = hist.length > 1 ? hist[hist.length - 2].r.flags.reduce((a, f) => (!a || f.severity > a.severity ? f : a), null) : null;
    const tw = r.worstRep != null ? timeOfRep(r.worstRep) : null;
    const perLeg = F().perLeg(r.exercise);
    const useLabel = st.used ? "Reps filled in ✓" : perLeg ? `Use these reps (${Math.max(1, Math.floor(r.reps / 2))} per leg)` : `Use these reps (${r.reps})`;
    const view = { SIDE: "side", FRONT: "front", ANGLED: "angled", UNKNOWN: "unclear" }[r.view] || "unclear";
    return `<div class="fc-report">
      <div class="eye">Form check${st.practice ? " · practice" : ""}</div>
      <h1 style="font-size:24px;margin-top:2px">${esc(r.exercise)}</h1>
      <div class="stats">
        <div class="stat"><b>${r.reps}</b><span>Reps</span></div>
        <div class="stat"><b style="color:${scoreColor(r.score)}">${r.score}</b><span>Form</span></div>
        <div class="stat"><b>${r.estRir == null ? "-" : r.estRir >= 4 ? "4+" : r.estRir}</b><span>Reps left</span></div>
      </div>
      <p class="muted small" style="margin-top:10px">Camera view: ${view}${r.velocityLossPct != null ? `  ·  Slowed ${Math.round(r.velocityLossPct)}% by the last rep` : ""}</p>
      <div class="fc-replay"><canvas></canvas><span class="fc-tag" hidden>Worst rep</span><span class="fc-time"></span><span class="fc-cap"></span></div>
      <div class="fc-scrub">
        <button class="fc-ibtn" data-fc="play" aria-label="${rp.playing ? "Pause" : "Play"}" style="background:var(--raised)">${rp.playing ? ICON.pause : ICON.play}</button>
        <input type="range" min="${rp.start}" max="${Math.max(rp.end, rp.start + 1)}" step="1" value="${rp.t}" aria-label="Replay time">
      </div>
      ${r.worstRep != null && tw != null ? `<button class="obtn" data-fc="worst" style="width:100%;margin-top:8px">Jump to the worst rep (rep ${repNo(r.worstRep)})</button>` : ""}
      ${flags.length ? `<div class="fc-h">What to fix</div>${flags.map((f, i) => `<button class="flag ${rp.picked === f ? "on" : ""}" data-fc="flag" data-i="${i}"><i style="background:${sevColor(f.severity)}"></i><span>${esc(f.message)}</span><small>${f.rep ? "rep " + repNo(f.rep) : "whole set"}</small></button>`).join("")}
        <p class="muted tiny" style="margin-top:6px">Tap a flag to see the fix on the figure.</p>` : `<p style="color:${C.good};margin-top:14px">No form flags on this set.</p>`}
      ${r.tips.length ? `<ul class="tips">${r.tips.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}
      ${r.perRep.length ? `<div class="fc-h">Each rep</div><table class="rtable"><tr><th>Rep</th><th>Range</th><th>Depth</th><th>Lockout</th><th>Down</th><th>Up</th></tr>
        ${r.perRep.map((p, i) => `<tr data-fc="rep" data-i="${p.index}" class="${p.index === r.worstRep ? "worst" : p.flags.some((f) => f.severity >= 3) ? "bad" : ""}"><td>${i + 1}</td><td>${isNaN(p.rom) || p.rom == null ? "-" : Math.round(p.rom) + "°"}</td><td>${yn(p.depthOk)}</td><td>${yn(p.lockoutOk)}</td><td>${secs(p.downMs)}</td><td>${secs(p.upMs)}</td></tr>`).join("")}</table>` : ""}
      ${hist.length ? `<div class="fc-h">Recent form scores</div><div class="hist">${hist.slice(-6).map((h) => `<div><b style="color:${scoreColor(h.r.score)}">${h.r.score}</b><span>${h.r.reps} reps</span></div>`).join("")}</div>
        ${prev ? `<p class="muted tiny" style="margin-top:6px">Last time: ${esc(prev.message)}</p>` : ""}` : ""}
      ${st.usedMsg ? `<p style="color:var(--teal);margin-top:14px">${esc(st.usedMsg)}</p>` : ""}
      ${!st.practice ? `<button class="logbtn" data-fc="use" ${st.used || r.reps <= 0 ? "disabled" : ""} style="${st.used || r.reps <= 0 ? "opacity:.55" : ""}">${r.reps <= 0 ? "No reps counted" : useLabel}</button>` : `<p class="muted small" style="margin-top:14px">Practice check: nothing is logged.</p>`}
      <button class="obtn" data-fc="close" style="width:100%;margin-top:10px">Done</button>
      <p class="muted tiny center" style="margin-top:10px">No video was saved. Only these numbers stay on this phone.</p>
    </div>`;
  }

  // ---------------- overlay ----------------
  function paint(force) {
    if (!st || !root) return;
    const ui = $(".fc-ui");
    if (st.stage === "report") {
      root.querySelector(".fc-dim").style.display = "none";
      canvas.style.display = "none"; video.style.display = "none";
      ui.innerHTML = reportHtml();
      requestAnimationFrame(drawReplay);
      return;
    }
    // rebuild only when something shown in the overlay changes (the figure is drawn every frame)
    const key = [st.stage, st.recording, st.armed, st.framing, st.error, st.reps, st.front].join("|");
    if (!force && key === st.uiKey) return;
    st.uiKey = key;
    const top = `<div class="fc-top"><button class="fc-ibtn" data-fc="close" aria-label="Close">${ICON.close}</button>
      <div class="t"><b>${esc(st.exercise)}</b><span>${st.recording ? "Counting" : "Form check"}</span></div>
      ${!st.recording && st.stage === "camera" ? `<button class="fc-ibtn" data-fc="flip" aria-label="Switch camera">${ICON.flip}</button>` : ""}</div>`;
    const priv = `<div class="fc-priv">No video is saved or uploaded. Only the pose points stay on this phone.</div>`;
    if (st.stage === "loading" || st.stage === "analyzing") {
      ui.innerHTML = top + `<div class="fc-loading"><div class="spin"></div><div>${st.stage === "loading" ? "Loading the pose model.<br>The first time it downloads about 10 MB." : "Checking every rep..."}</div></div>`;
      return;
    }
    if (st.stage === "denied" || st.stage === "error") {
      ui.innerHTML = top + `<div class="fc-fill"></div><div class="fc-setup">
        <b>${st.stage === "denied" ? "BigMike needs the camera to watch your set" : "The form check can't start"}</b>
        <p>${esc(st.stage === "denied" ? "Camera access was blocked. Tap Try again and choose Allow. If it doesn't ask, open the Settings app, then Safari, then Camera, and pick Ask or Allow." : st.error)}</p>
        ${priv}</div>
        <button class="logbtn" data-fc="retry">Try again</button><button class="fc-ghostbtn" data-fc="close">Not now</button>`;
      return;
    }
    const warn = st.framing ? `<div class="fc-warn">${esc(st.framing)}</div>` : "";
    const err = st.error ? `<div class="fc-err">${esc(st.error)}</div>` : "";
    let bottom;
    if (st.recording) {
      bottom = `<div class="fc-count"><div class="fc-reps" aria-live="polite">${st.reps}</div><div class="fc-phase">Start</div>
        <div class="fc-bar"><i style="width:0%"></i></div>
        <button class="fc-white" data-fc="done">Done</button>
        <div class="fc-note">Or just rack it: the set ends after about 6 seconds of no movement.</div></div>`;
    } else {
      bottom = `<div class="fc-setup"><b>Set up the camera</b>
          <p>${esc(st.setup.tip)}</p>
          <p>Best view: ${VIEW_WORD[st.setup.view]}, about 2 to 3 meters away.</p>
          ${st.armed ? `<p class="live">${st.framing ? "Waiting until your whole body is in frame." : "Looks good. Hold still, starting..."}</p>` : ""}
          ${priv}</div>
        ${st.armed ? `<button class="fc-ghostbtn" data-fc="now">Start counting now</button>` : `<button class="logbtn" data-fc="start">Start</button>`}`;
    }
    ui.innerHTML = top + warn + err + `<div class="fc-fill"></div>` + bottom;
  }

  document.addEventListener("click", (e) => {
    const el = e.target.closest("[data-fc]");
    if (!el || !st || !root || !root.contains(el)) return;
    e.preventDefault();
    const a = el.dataset.fc;
    if (a === "close") return close();
    if (a === "flip") return flip();
    if (a === "start") return arm();
    if (a === "now") return beginSet();
    if (a === "done") return endSet();
    if (a === "retry") { st.stage = "loading"; st.error = null; paint(true); return begin(); }
    if (!st.rp) return;
    if (a === "play") {
      if (st.rp.t >= st.rp.end) st.rp.t = st.rp.start;
      st.rp.playing = !st.rp.playing; st.rp.last = 0;
      paint(true);
      if (st.rp.playing) requestAnimationFrame(playTick);
    } else if (a === "worst") jump(timeOfRep(st.report.worstRep));
    else if (a === "flag") {
      const flags = st.report.flags.slice().sort((x, y) => y.severity - x.severity || x.rep - y.rep);
      const f = flags[+el.dataset.i];
      const on = st.rp.picked === f;
      st.rp.picked = on ? null : f;
      st.rp.playing = false;
      if (!on && f.rep) { const t = timeOfRep(f.rep); if (t != null) st.rp.t = t; }
      paint(true);
    } else if (a === "rep") jump(timeOfRep(+el.dataset.i));
    else if (a === "use") {
      if (!st.onUse || st.used || st.report.reps <= 0) return;
      const msg = st.onUse(st.report);
      st.used = true; st.usedMsg = msg || "Reps filled in.";
      paint(true);
    }
  });
  document.addEventListener("input", (e) => {
    if (!st || !st.rp || !root || !root.contains(e.target) || e.target.type !== "range") return;
    st.rp.playing = false; st.rp.t = +e.target.value;
    drawReplay();
  });
  window.addEventListener("resize", () => { if (st && st.stage === "report") drawReplay(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && st) keepAwake(); });

  /** For tests: the report screen for landmarks recorded elsewhere (no camera). */
  function showReport(exercise, frames, aspect) {
    open({ exercise, practice: true, noCamera: true });
    st.stage = "camera"; st.recording = true; st.frames = frames; st.aspect = aspect || 0.75;
    stopStream();
    endSet();
  }

  window.FormCam = {
    open, close, history, showReport,
    /** For tests: what the screen is doing right now. */
    state: () => st && { stage: st.stage, recording: st.recording, armed: st.armed, framing: st.framing, reps: st.reps, frames: st.frames.length,
      seen: !!(st.frame && st.frame.lm.length), idleMs: st.movedAt ? Math.round(performance.now()) - st.movedAt : 0, detMs: Math.round(st.detMs || 0), video: video ? [video.videoWidth, video.videoHeight] : null, stillMs: st.recording ? Math.round(performance.now()) - st.lastMoveTs : 0, report: st.report, error: st.error },
  };
})();
