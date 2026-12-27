// The fleet's harness: context on start, guarded tools, a run log, cheap retries, lessons from the logbook.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..'), fleet = require('../scripts/fleet.js');

test('guard: blocks live keys, allows test keys and fixtures', () => {
  const live = 'sk_live_' + 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
  assert.equal(fleet.check('Write', { file_path: 'x.js', content: `const k = '${live}'` }).decision, 'deny');
  assert.equal(fleet.check('Bash', { command: `curl -H "Authorization: Bearer ${live}" https://api.paystack.co/bank` }).decision, 'deny');
  assert.equal(fleet.check('Edit', { new_string: 'FLWSECK-' + 'abcdef0123456789abcdef-X' }).decision, 'deny');
  assert.equal(fleet.check('Write', { content: "PAYSTACK_SECRET_KEY: 'sk_test_x', other: 'sk_live_x'" }).decision, 'allow');
  assert.equal(fleet.check('Edit', { new_string: 'FLWSECK_TEST-abcdef0123456789abcdef-X' }).decision, 'allow');
});

test('guard: never pushes to main, asks before a merge, the VPS or the live site', () => {
  assert.equal(fleet.check('Bash', { command: 'git push origin main' }).decision, 'deny');
  assert.equal(fleet.check('Bash', { command: 'git push -f origin HEAD:main' }).decision, 'deny');
  assert.equal(fleet.check('Bash', { command: 'git push -u origin claude/project-thread-x' }).decision, 'allow');
  assert.equal(fleet.check('Bash', { command: 'gh api -X PUT repos/mrtumii/howfar-app/pulls/21/merge' }).decision, 'ask');
  assert.equal(fleet.check('Bash', { command: 'ssh root@89.117.36.73 docker ps' }).decision, 'ask');
  assert.equal(fleet.check('Bash', { command: 'curl -s https://api.howfar.com.ng/v1/health' }).decision, 'allow');
  assert.equal(fleet.check('Bash', { command: 'cat .env' }).decision, 'deny');
  assert.equal(fleet.check('mcp__Hostinger_Connector__execute-write', { operation: 'vps_docker_create' }).decision, 'ask');
  assert.equal(fleet.check('mcp__Hostinger_Connector__execute-read', { operation: 'vps_docker_logs' }).decision, 'allow');
  assert.equal(fleet.check('mcp__Netlify__netlify-deploy-services-updater', {}).decision, 'ask');
});

test('guard hook: exit 2 with a reason on deny, ask JSON on ask, silent on allow', () => {
  const hook = (ev) => { try { return { code: 0, out: execFileSync(process.execPath, ['scripts/fleet.js', 'guard'], { cwd: ROOT, input: JSON.stringify(ev), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }) }; } catch (e) { return { code: e.status, err: String(e.stderr) }; } };
  const d = hook({ tool_name: 'Bash', tool_input: { command: 'git push origin main' } });
  assert.equal(d.code, 2); assert.match(d.err, /never push to main/);
  const a = hook({ tool_name: 'mcp__Hostinger_Connector__execute-destructive', tool_input: {} });
  assert.equal(JSON.parse(a.out).hookSpecificOutput.permissionDecision, 'ask');
  assert.equal(hook({ tool_name: 'Bash', tool_input: { command: 'npm test' } }).out, '');
});

test('lessons: grouped by agent, newest first, duplicates dropped', () => {
  const md = fleet.buildLessons([
    '- 2026-12-01 builder+tester: x. Lesson: check the deploy artifact.',
    '- 2026-12-03 researcher: y. Lesson: Count reviews, never guess.',
    '- 2026-12-02 builder: z. Lesson: Check the deploy artifact!',
    '- 2026-12-04 builder: no lesson on this line'
  ].join('\n'), [{ date: '2026-12-05', agents: ['tester'], lesson: 'selector timed out on 3G' }]);
  assert.match(md, /## builder\n\n- 2026-12-02: Check the deploy artifact!\n\n/);
  assert.match(md, /## tester\n\n- 2026-12-05: selector timed out on 3G\n- 2026-12-01: check the deploy artifact\./);
  assert.match(md, /## researcher\n\n- 2026-12-03: Count reviews, never guess\./);
  assert.doesNotMatch(md, /no lesson/);
});

test('lessons.md is up to date with logbook.md (run npm run lessons)', () => {
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'lessons-'));
  const before = fs.readFileSync(path.join(ROOT, 'lessons.md'), 'utf8');
  execFileSync(process.execPath, ['scripts/fleet.js', 'lessons'], { cwd: ROOT });
  const after = fs.readFileSync(path.join(ROOT, 'lessons.md'), 'utf8');
  fs.rmSync(tmp, { recursive: true });
  assert.equal(before, after, 'lessons.md was stale: it has now been rebuilt, commit it');
});

test('replay: retries a crash, never retries a failed check', () => {
  const fake = (outs) => { let i = 0; return () => outs[Math.min(i++, outs.length - 1)]; };
  const crashThenPass = fleet.replay('weak-network', { spawn: fake([{ status: 1, stdout: '', stderr: 'ECONNRESET' }, { status: 0, stdout: 'PASS a\nPASS b\n' }]) });
  assert.deepEqual([crashThenPass.ok, crashThenPass.tries, crashThenPass.pass], [true, 2, 2]);
  const failed = fleet.replay('weak-network', { spawn: fake([{ status: 1, stdout: 'PASS a\nFAIL b\n' }, { status: 0, stdout: 'PASS a\nPASS b\n' }]) });
  assert.deepEqual([failed.ok, failed.tries, failed.fail], [false, 1, 1]);
  const dead = fleet.replay('weak-network', { tries: 2, spawn: fake([{ status: null, signal: 'SIGKILL', stdout: '' }]) });
  assert.deepEqual([dead.ok, dead.tries, dead.why], [false, 2, 'crashed every time']);
});

test('context hook and settings: the harness loads the brief and guards the tools', () => {
  const s = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude/settings.json'), 'utf8'));
  assert.match(s.hooks.SessionStart[0].hooks[0].command, /scripts\/fleet\.js" context$/);
  const pre = s.hooks.PreToolUse[0]; assert.match(pre.hooks[0].command, /scripts\/fleet\.js" guard$/);
  for (const t of ['Bash', 'Write', 'Edit', 'mcp__Hostinger_Connector__execute-write']) assert.ok(new RegExp('^(' + pre.matcher + ')$').test(t), t);
  const out = execFileSync(process.execPath, ['scripts/fleet.js', 'context'], { cwd: ROOT, encoding: 'utf8' });
  assert.match(out, /Rules: AGENTS\.md/); assert.match(out, /Top complaints: 1\./); assert.match(out, /Recent lessons/);
});
