#!/usr/bin/env node
// The fleet's harness helpers. No dependencies, no network, no keys.
//   node scripts/fleet.js context              what a new agent session needs first (SessionStart hook)
//   node scripts/fleet.js guard                checks a tool call before it runs (PreToolUse hook, reads JSON on stdin)
//   node scripts/fleet.js run start <agent> <goal> | step <text> | fail <text> | done <text>
//                                              the run log in runs/<branch>.md, so a crashed or new session resumes
//   node scripts/fleet.js lessons              rebuilds lessons.md from logbook.md
//   node scripts/fleet.js retest               re-runs only the test files that failed last time (all of them if none did)
//   node scripts/fleet.js replay <proof dir>   re-runs proof/<dir>/run.js into a temp folder; retries only crashes, never a FAIL
const fs = require('fs'), path = require('path'), { spawnSync, execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..'), RUNS = path.join(ROOT, 'runs'), LAST_FAILED = path.join(RUNS, '.last-failed');
const rel = (...p) => path.join(ROOT, ...p), read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const now = () => new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

function branch() {
  try { return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return 'no-git'; }
}
const runFile = (b = branch()) => path.join(RUNS, b.replace(/[^\w.-]+/g, '-') + '.md');

// ---- Step 5: yesterday's logbook becomes today's memory --------------------------------------------------------
// logbook.md lines look like "- 2026-12-19 builder+tester: what shipped. Lesson: the lesson."
function parseLogbook(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const m = line.match(/^-\s*(\d{4}-\d{2}-\d{2})\s+([\w+ -]+?):\s*(.*)$/); if (!m) continue;
    const l = m[3].match(/\bLesson:\s*(.+)$/i); if (!l) continue;
    out.push({ date: m[1], agents: m[2].split('+').map(s => s.trim().toLowerCase()), lesson: l[1].trim().replace(/\s+/g, ' ') });
  }
  return out;
}
function buildLessons(logbook, fails = []) {
  const seen = new Set(), byAgent = {};
  const items = parseLogbook(logbook).concat(fails).map((x, i) => ({ ...x, i })).sort((a, b) => b.date.localeCompare(a.date) || b.i - a.i);
  for (const it of items) {
    const key = it.lesson.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    for (const a of it.agents) { if (seen.has(a + key)) continue; seen.add(a + key); (byAgent[a] ||= []).push(`- ${it.date}: ${it.lesson}`); }
  }
  const agents = Object.keys(byAgent).sort();
  return ['# Lessons', '', 'Built by `npm run lessons` from logbook.md and failed run steps in runs/. Do not edit by hand: fix the logbook line instead.',
    'Newest first. Read your own section before you start, and the builder and tester sections before touching money code.', '',
    ...agents.flatMap(a => [`## ${a}`, '', ...byAgent[a], ''])].join('\n');
}
// Failed steps in run logs teach as much as the logbook, so they go in too.
function runFailures() {
  const out = []; let files = []; try { files = fs.readdirSync(RUNS).filter(f => f.endsWith('.md')); } catch {}
  for (const f of files) {
    const text = read(path.join(RUNS, f)), agent = (text.match(/^agent:\s*(\S+)/m) || [])[1] || 'builder';
    for (const m of text.matchAll(/^- (\d{4}-\d{2}-\d{2}) \S+ UTC FAIL: (.+)$/gm)) out.push({ date: m[1], agents: [agent], lesson: m[2].trim() });
  }
  return out;
}
function lessons() {
  fs.writeFileSync(rel('lessons.md'), buildLessons(read(rel('logbook.md')), runFailures()));
  console.log('lessons.md rebuilt');
}

// ---- Step 3: a run log on disk, committed with the branch, so work resumes after a crash ------------------------
function run(cmd, args) {
  fs.mkdirSync(RUNS, { recursive: true }); const f = runFile(), text = args.join(' ').trim();
  if (cmd === 'start') {
    const [agent, ...goal] = args; if (!agent || !goal.length) throw new Error('usage: run start <agent> <goal>');
    const prev = read(f); const open = prev && !/^status: done/m.test(prev);
    if (open) { console.log(`An open run already exists in ${path.relative(ROOT, f)}. Resume it, or finish it with "run done".`); return; }
    fs.writeFileSync(f, `# Run: ${goal.join(' ')}\n\nagent: ${agent}\nbranch: ${branch()}\nstarted: ${now()}\nstatus: open\n\n## Steps\n\n`);
  } else if (['step', 'fail', 'done'].includes(cmd)) {
    if (!text) throw new Error(`usage: run ${cmd} <text>`); if (!read(f)) throw new Error('no run started on this branch: use run start');
    fs.appendFileSync(f, `- ${now()} ${cmd === 'step' ? '' : cmd.toUpperCase() + ': '}${text}\n`);
    if (cmd === 'done') fs.writeFileSync(f, read(f).replace(/^status: open$/m, 'status: done'));
  } else throw new Error('usage: run start|step|fail|done');
  console.log(path.relative(ROOT, f) + ' updated');
}

// ---- Step 1: the harness loads context before the first turn ---------------------------------------------------
function context() {
  const lines = [`Howfar fleet context (branch ${branch()}). Rules: AGENTS.md. Start from complaints.md.`];
  const f = runFile(), r = read(f);
  if (r && !/^status: done/m.test(r)) {
    const steps = r.split('\n').filter(l => l.startsWith('- ')), goal = (r.match(/^# Run: (.+)$/m) || [])[1];
    lines.push('', `OPEN RUN, resume it before starting anything new: ${goal} (${path.relative(ROOT, f)})`, ...steps.slice(-5).map(s => '  ' + s));
  } else lines.push('', 'No open run on this branch. Start one with: node scripts/fleet.js run start <agent> <goal>');
  const failed = read(LAST_FAILED).trim(); if (failed) lines.push('', 'Test files that failed last run (npm run retest re-runs only these): ' + failed.split('\n').join(', '));
  const titles = [...read(rel('complaints.md')).matchAll(/^##\s+(.+)$/gm)].map(m => m[1]).slice(0, 5);
  if (titles.length) lines.push('', 'Top complaints: ' + titles.join(' | '));
  const ls = read(rel('lessons.md')).split('\n').filter(l => l.startsWith('- ')), recent = [...new Set(ls)].slice(0, 8);
  if (recent.length) lines.push('', 'Recent lessons (full list in lessons.md):', ...recent.map(l => '  ' + l));
  console.log(lines.join('\n'));
}

// ---- Step 1: tools run inside limits the harness enforces, not ones the model remembers ---------------------------
// Returns { decision: 'allow' | 'ask' | 'deny', reason }.
const LIVE_KEY = /\b(sk|pk|rk)_live_[A-Za-z0-9]{20,}|\bFLW(SECK|PUBK)-(?!TEST)[A-Za-z0-9]{16,}|\bFLWSECK_(?!TEST)[A-Za-z0-9]{8,}/;
const VPS_HOST = /89\.117\.36\.73|(^|[@\s/])api\.howfar\.com\.ng\b/;
function check(tool, input = {}) {
  const text = [input.command, input.content, input.new_string, ...(input.edits || []).map(e => e.new_string)].filter(Boolean).join('\n');
  if (LIVE_KEY.test(text)) return { decision: 'deny', reason: 'This looks like a live payment key. Agents use only Paystack sk_test_ and Flutterwave test keys, and never write a key into a file or command. If a live key is in the repo, a log or a chat, stop and tell T so it can be rotated.' };
  if (tool === 'Bash') {
    const c = input.command || '';
    if (/\bgit\s+push\b[^|;&\n]*\s(\S*:)?\+?(refs\/heads\/)?(main|master)(\s|$)/.test(c)) return { decision: 'deny', reason: 'Agents never push to main. Push your claude/ branch and open a PR for T.' };
    if (/\bgh\s+api\b[^|;&\n]*pulls\/\d+\/(merge\b|ccr\/auto_merge)|\bgh\s+pr\s+merge\b/.test(c)) return { decision: 'ask', reason: 'Merging needs T\'s yes in their own words.' };
    if (/\b(ssh|scp|sftp|rsync)\b/.test(c) && VPS_HOST.test(c)) return { decision: 'ask', reason: 'This reaches the live VPS. Agents never touch it without T\'s yes for this exact step.' };
    if (/(^|[\s;&|])(cat|less|more|head|tail|grep|sed|awk|source|\.)\s+([^|;&\n]*[\s/])?\.env\b/.test(c)) return { decision: 'deny', reason: 'Never print an env file: it holds keys.' };
  }
  if (/^mcp__Hostinger_Connector__(multi-)?execute-(write|destructive)$/.test(tool)) return { decision: 'ask', reason: 'This changes the live VPS or DNS. Agents never touch it without T\'s yes for this exact step.' };
  if (/^mcp__Netlify__netlify-(deploy|project)-services-updater$/.test(tool)) return { decision: 'ask', reason: 'This changes the live Netlify site. Needs T\'s yes for this exact step.' };
  return { decision: 'allow' };
}
function guard() {
  let raw = ''; try { raw = fs.readFileSync(0, 'utf8'); } catch {}
  let ev = {}; try { ev = JSON.parse(raw || '{}'); } catch { return; }
  const r = check(ev.tool_name || '', ev.tool_input || {});
  if (r.decision === 'deny') { process.stderr.write(r.reason + '\n'); process.exit(2); }
  if (r.decision === 'ask') process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: r.reason } }));
}

// ---- Step 4: failures stay cheap: re-run only what failed, replay proof without redoing the work -----------------
async function retest() {
  const { run: testRun } = require('node:test'), { spec } = require('node:test/reporters');
  const all = fs.readdirSync(rel('test')).filter(f => f.endsWith('.test.js')).map(f => rel('test', f));
  const prev = read(LAST_FAILED).split('\n').map(s => s.trim()).filter(Boolean).map(f => rel(f)).filter(f => fs.existsSync(f));
  const files = prev.length ? prev : all, failed = new Set();
  console.log(prev.length ? `Re-running ${files.length} file(s) that failed last time` : `Running all ${files.length} test files`);
  const stream = testRun({ files, concurrency: true });
  stream.on('test:fail', (e) => { if (e.file) failed.add(path.relative(ROOT, e.file)); });
  stream.compose(spec).pipe(process.stdout);
  await new Promise(r => stream.on('end', r));
  fs.mkdirSync(RUNS, { recursive: true }); fs.writeFileSync(LAST_FAILED, [...failed].join('\n'));
  if (failed.size) { console.log(`\n${failed.size} file(s) failed. "npm run retest" re-runs only those.`); process.exitCode = 1; }
  else if (prev.length) { fs.writeFileSync(LAST_FAILED, ''); console.log('\nThe failed files pass now. Run "npm test" once before the PR.'); }
}
function countChecks(out) { return { pass: (out.match(/^PASS /gm) || []).length, fail: (out.match(/^FAIL /gm) || []).length }; }
function replay(dir, { tries = 3, spawn = spawnSync } = {}) {
  const script = rel('proof', dir || '', 'run.js'); if (!dir || !fs.existsSync(script)) throw new Error('usage: replay <folder in proof/ that has run.js>');
  const out = fs.mkdtempSync(path.join(require('os').tmpdir(), `replay-${dir}-`));
  // Most proof scripts take the output folder first; weak-network takes the app folder first, then the output folder.
  const args = /const ROOT = path\.resolve\(process\.argv\[2\]/.test(read(script)) ? [script, ROOT, out] : [script, out];
  for (let i = 1; i <= tries; i++) {
    const r = spawn(process.execPath, args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, NODE_PATH: process.env.NODE_PATH || globalNodePath() }, timeout: 15 * 60 * 1000 });
    const text = (r.stdout || '') + (r.stderr || ''), c = countChecks(text);
    process.stdout.write(text);
    // A FAIL is a finding: retrying until it passes would hide it. Only a crash before any check ran is retried.
    if (c.fail) return { ok: false, ...c, tries: i, out, why: 'checks failed' };
    // Older proof scripts print no PASS/FAIL lines; for those a clean exit is the only signal.
    if (r.status === 0) return { ok: true, ...c, tries: i, out };
    console.log(`Attempt ${i} crashed before finishing (exit ${r.status}${r.signal ? ', ' + r.signal : ''}). ${i < tries ? 'Retrying.' : 'Giving up.'}`);
  }
  return { ok: false, pass: 0, fail: 0, tries, out, why: 'crashed every time' };
}
function globalNodePath() { try { return execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(); } catch { return ''; } }

module.exports = { parseLogbook, buildLessons, check, countChecks, replay };

if (require.main === module) {
  const [cmd, ...args] = process.argv.slice(2);
  Promise.resolve().then(() => {
    if (cmd === 'context') return context();
    if (cmd === 'guard') return guard();
    if (cmd === 'run') return run(args[0], args.slice(1));
    if (cmd === 'lessons') return lessons();
    if (cmd === 'retest') return retest();
    if (cmd === 'replay') { const r = replay(args[0]); console.log(`\nReplay ${args[0]}: ${r.ok ? 'PASS' : 'FAIL'} (${r.pass} passed, ${r.fail} failed, ${r.tries} attempt(s)). Output in ${r.out}`); process.exitCode = r.ok ? 0 : 1; return; }
    console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 10).join('\n'));
  }).catch(e => { console.error(e.message); process.exitCode = 1; });
}
