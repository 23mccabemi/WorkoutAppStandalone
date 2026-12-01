// Checks form.js against the Kotlin form core (Clyde, adhd-buddy) on the same landmark clips.
//
// node tests/form_parity.mjs [FIXTURE_DIR] [LABELS_JSON]
//   FIXTURE_DIR: the clips as .json or .json.gz (default: ../adhd-buddy/app/src/test/resources/form)
//   LABELS_JSON: hand-counted reps per clip (default: labels.json in FIXTURE_DIR)
//
// tests/form_kotlin_ref.tsv holds the Kotlin results (made with the Kotlin core and its Run.kt runner:
// id, exercise, pattern, view, after-set reps, live reps, score, est. reps left, flags, framing).
// Clips with padMs in labels.json get the same still hold as Run.kt (PAD_MS).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const Form = require(path.join(here, "..", "form.js"));

const dir = process.argv[2] || path.resolve(here, "../../adhd-buddy/app/src/test/resources/form");
const labelsPath = process.argv[3] || path.join(dir, "labels.json");
const labels = JSON.parse(fs.readFileSync(labelsPath, "utf8"));
const ref = new Map(fs.readFileSync(path.join(here, "form_kotlin_ref.tsv"), "utf8").trim().split("\n").map((l) => {
  const c = l.split("\t");
  return [c[0], c];
}));

function load(id) {
  const p = path.join(dir, id + ".json");
  const txt = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : zlib.gunzipSync(fs.readFileSync(p + ".gz")).toString("utf8");
  return Form.framesFromFixture(JSON.parse(txt));
}

/** Run.kt's PAD_MS: a still hold of the first and last pose before and after. */
function pad(raw, ms) {
  if (ms <= 0) return raw;
  const ok = raw.filter((f) => f.lm.length);
  const dt = Math.trunc(1000 / 15), n = Math.trunc(ms / dt);
  const head = Array.from({ length: n }, (_, i) => ({ t: i * dt, lm: ok[0].lm }));
  const body = raw.map((f) => ({ t: f.t + ms, lm: f.lm }));
  const end = body[body.length - 1].t;
  return head.concat(body, Array.from({ length: n }, (_, i) => ({ t: end + (i + 1) * dt, lm: ok[ok.length - 1].lm })));
}

function run(c) {
  const fr = pad(load(c.id), c.padMs || 0);
  const r = Form.Analyzer.analyze(c.exercise, fr);
  const rc = Form.RepCounter.forExercise(c.exercise);
  fr.forEach((f) => rc.push(f));
  const ok = fr.filter((f) => f.lm.length);
  const framing = ok.length ? Form.Analyzer.framingProblem(r.pattern, ok[ok.length >> 1]) : null;
  const groups = new Map();
  for (const f of r.flags) { if (!groups.has(f.code)) groups.set(f.code, []); groups.get(f.code).push(f); }
  const flags = [...groups].map(([code, l]) => `${code}×${l.length}(s${Math.max(...l.map((f) => f.severity))})`).join(",");
  return [c.id, c.exercise, r.pattern, r.view, String(r.reps), String(rc.reps), String(r.score), r.estRir == null ? "-" : String(r.estRir), flags || "-", framing || "-"];
}

const COLS = ["id", "exercise", "pattern", "view", "reps", "live", "score", "estRir", "flags", "framing"];
let n = 0, same = 0;
const colSame = Object.fromEntries(COLS.slice(2).map((k) => [k, 0]));
const diffs = [];
const truth = { all: [0, 0], live: [0, 0] };
for (const c of labels.clips) {
  const k = ref.get(c.id);
  if (!k) { diffs.push(`${c.id}: no Kotlin result`); continue; }
  const j = run(c);
  n++;
  let all = true;
  COLS.slice(2).forEach((name, i) => { if (j[i + 2] === k[i + 2]) colSame[name]++; else all = false; });
  if (all) same++;
  else diffs.push(`${c.id}\n  kotlin: ${k.slice(2).join(" | ")}\n  js:     ${j.slice(2).join(" | ")}`);
  if (!(c.knownMiss || []).includes("count")) {
    truth.all[1]++; if (+j[4] === c.reps) truth.all[0]++;
    truth.live[1]++; if (Math.abs(+j[5] - +j[4]) <= 1) truth.live[0]++;
  }
}

console.log(`Clips: ${n}. Identical to Kotlin on every column: ${same} of ${n}.`);
for (const [k, v] of Object.entries(colSame)) console.log(`  ${k.padEnd(8)} ${v}/${n}`);
console.log(`After-set count equals the hand count: ${truth.all[0]}/${truth.all[1]} (clips not marked knownMiss count).`);
console.log(`Live count within 1 of the after-set count: ${truth.live[0]}/${truth.live[1]}.`);
if (diffs.length) console.log("\nDifferences:\n" + diffs.join("\n"));
// Reps (after-set and live) must match the Kotlin core exactly; flags and score must match too.
const must = ["reps", "live", "flags", "score", "pattern", "view"];
const bad = must.filter((k) => colSame[k] !== n);
if (bad.length) { console.log(`\nFAIL: ${bad.join(", ")} differ from Kotlin`); process.exit(1); }
console.log("\nPASS");
