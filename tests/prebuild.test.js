'use strict';
// Construction préalable des Applications : une fusion qui ne se construit pas ne part jamais sur GitHub.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), cp = require('node:child_process');
const prebuild = require('../prebuild.cjs');
const { recipe } = require('../scripts/applicationctl.cjs');
const { setup, git } = require('./helpers/direct-setup.js');

const gitAsync = args => new Promise((resolve, reject) => cp.execFile('git', args, { encoding: 'utf8' }, (error, out) => error ? reject(error) : resolve(out)));
const DEPLOY_CMD = recipe('alpha-app', { compose: 'compose.yaml', healthUrl: 'http://192.168.1.236:3310/' }).deploy.deploy_cmd;
const wait = ms => new Promise(r => setTimeout(r, ms));

test('only the Compose recipe command written by applicationctl is prebuilt; COCKPIT_PREBUILD=0 turns it off', () => {
  assert.deepEqual(prebuild.planFor({ config: { deploy_cmd: DEPLOY_CMD } }), { app: 'alpha-app', recipe: 'deploy/application.json' });
  assert.equal(prebuild.planFor({ config: { deploy_cmd: 'ssh host deploy "$DEPLOY_COMMIT"' } }), null, 'Cockpit itself (ssh) is not prebuilt');
  assert.equal(prebuild.planFor({ config: { deploy_cmd: '/usr/local/bin/application-deploy x . ../etc/passwd "$DEPLOY_COMMIT"' } }), null);
  assert.equal(prebuild.planFor({ config: { deploy_cmd: DEPLOY_CMD + '; rm -rf /' } }), null);
  assert.equal(prebuild.planFor(null), null);
  const before = process.env.COCKPIT_PREBUILD;
  try { process.env.COCKPIT_PREBUILD = '0'; assert.equal(prebuild.planFor({ config: { deploy_cmd: DEPLOY_CMD } }), null); }
  finally { if (before === undefined) delete process.env.COCKPIT_PREBUILD; else process.env.COCKPIT_PREBUILD = before; }
});

test('the build log summary drops Docker layer noise and keeps the real error first', () => {
  const lines = ['Step 9/22 : RUN npm run build', ' ---> Running in a6617b6ead5a', '\u001b[91mFailed to type check.\u001b[0m',
    'src/components/admin/Accueil.tsx(112,50): error TS2345: Argument of type \'number\' is not assignable to parameter of type \'Tarif\'.',
    ...Array.from({ length: 60 }, (_, i) => 'compiling ' + i), 'Removing intermediate container 1234', ' ---> Using cache',
    "The command '/bin/sh -c npm run build' returned a non-zero code: 1"];
  const out = prebuild.summarize(lines);
  assert.ok(out.length <= 40);
  assert.match(out[0] + out[1], /TS2345|type check/);
  assert.ok(out.includes("The command '/bin/sh -c npm run build' returned a non-zero code: 1"));
  assert.ok(!out.some(l => /^\s*--->|Removing intermediate/.test(l)));
  assert.ok(!out.some(l => /\u001b/.test(l)));
});

test('the prebuilder builds a clean copy of the merged commit with the recipe Compose file, then removes it', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-prebuild-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, 'deploy'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'deploy/application.json'), JSON.stringify({ compose: 'compose.yaml', healthUrl: 'http://192.168.1.236:3310/' }));
  fs.writeFileSync(path.join(repo, 'compose.yaml'), 'services: {}\n');
  git(repo, 'init', '-q', '-b', 'main'); git(repo, 'add', '-A'); git(repo, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qm', 'init');
  fs.writeFileSync(path.join(repo, 'untracked.txt'), 'pas dans la copie');
  const commit = git(repo, 'rev-parse', 'HEAD').trim();
  const calls = [];
  let answer = { code: 0, lines: [] };
  const run = async (command, args, options) => {
    calls.push({ command, args, cwd: options.cwd, image: options.env.APP_IMAGE, commit: options.env.DEPLOY_COMMIT,
      files: fs.readdirSync(options.cwd).sort(), composeExists: fs.existsSync(args[args.indexOf('-f') + 1]) });
    return answer;
  };
  const builder = prebuild.createPrebuilder({ git: gitAsync, run, tmpRoot: dir });
  const ok = await builder.build({ repoDir: repo, commit, app: 'alpha-app', recipe: 'deploy/application.json' });
  assert.equal(ok.ok, true);
  assert.equal(calls[0].command, 'docker-compose');
  assert.deepEqual(calls[0].args.slice(0, 2), ['-p', 'application-alpha-app'], 'same Compose project name as application-deploy: shared build cache');
  assert.equal(calls[0].args.at(-1), 'build');
  assert.equal(calls[0].image, 'application-alpha-app:' + commit); assert.equal(calls[0].commit, commit);
  assert.ok(calls[0].composeExists); assert.ok(!calls[0].files.includes('untracked.txt'), 'only committed files, like Deployer’s clone');
  assert.notEqual(calls[0].cwd, repo);
  assert.ok(!fs.existsSync(calls[0].cwd), 'temporary copy removed');
  assert.equal(git(repo, 'worktree', 'list').trim().split('\n').length, 1, 'worktree unregistered');

  answer = { code: 1, lines: ['Step 9/22 : RUN npm run build', 'src/a.ts(1,1): error TS2345: boom', "The command '/bin/sh -c npm run build' returned a non-zero code: 1"] };
  const failed = await builder.build({ repoDir: repo, commit, app: 'alpha-app', recipe: 'deploy/application.json' });
  assert.equal(failed.ok, false); assert.ok(failed.lines.some(l => l.includes('error TS2345')));
  answer = { code: 137, lines: [], timedOut: true };
  assert.match((await builder.build({ repoDir: repo, commit, app: 'alpha-app', recipe: 'deploy/application.json' })).lines.join('\n'), /interrompue/);

  // Recette illisible dans la version fusionnée, ou image construite depuis un autre dépôt.
  assert.match((await builder.build({ repoDir: repo, commit, app: 'alpha-app', recipe: 'deploy/absente.json' })).lines[0], /illisible/);
  fs.writeFileSync(path.join(repo, 'deploy/application.json'), JSON.stringify({ compose: 'compose.yaml', healthUrl: 'http://192.168.1.236:3310/', source: { repository: 'https://github.com/a/b', commit: 'a'.repeat(40) } }));
  git(repo, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qam', 'source');
  const before = calls.length;
  const skipped = await builder.build({ repoDir: repo, commit: git(repo, 'rev-parse', 'HEAD').trim(), app: 'alpha-app', recipe: 'deploy/application.json' });
  assert.equal(skipped.ok, true); assert.equal(skipped.skipped, 'source'); assert.equal(calls.length, before);
  assert.equal((await builder.build({ repoDir: repo, commit: 'not-a-sha', app: 'alpha-app', recipe: 'deploy/application.json' })).ok, false);
});

test('the real runner reports exit code and output lines', async () => {
  const out = await prebuild.runCommand(process.execPath, ['-e', 'console.log("un"); console.error("deux"); process.exit(3)'], { cwd: os.tmpdir(), env: process.env, timeoutMs: 10000 });
  assert.equal(out.code, 3); assert.deepEqual(out.lines.sort(), ['deux', 'un']);
  const slow = await prebuild.runCommand(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { cwd: os.tmpdir(), env: process.env, timeoutMs: 100 });
  assert.equal(slow.timedOut, true);
});

// Dépôt de test avec origine, projet Application (recette Compose), tâche terminée par l'agent.
async function applicationTask(t, prebuilder, publishWait = 8000) {
  const s = await setup(t, { projectsOptions: { prebuilder, publishWait } });
  const local = path.join(s.root, 'alpha'), origin = path.join(s.dir, 'origin.git');
  cp.execFileSync('git', ['clone', '-q', '--bare', local, origin]);
  git(local, 'remote', 'add', 'origin', origin); git(local, 'fetch', '-q', 'origin');
  const project = await s.project('alpha', { deployment: { url: 'https://alpha.ggz.ovh', auto: false, branch: 'main', type: 'custom', config: { deploy_cmd: DEPLOY_CMD, rollback_cmd: DEPLOY_CMD } } });
  const task = await s.create(project.id); await s.launch(task.id); await s.lastDone(task.id);
  return { ...s, local, origin, project, task };
}

test('« Déployer » builds the merged version first: a failing build publishes nothing, resets local main and shows the error', async t => {
  const builds = [];
  let outcome = { ok: false, seconds: 3, lines: ['src/components/admin/Accueil.tsx(112,50): error TS2345: Argument of type \'number\' is not assignable to parameter of type \'Tarif\'.'] };
  const prebuilder = { build: async job => { builds.push(job); return outcome; } };
  const s = await applicationTask(t, prebuilder);
  const head = git(s.origin, 'rev-parse', 'main').trim(), localHead = git(s.local, 'rev-parse', 'main').trim();

  const refused = await s.ui('tasks/' + s.task.id + '/deploy', 'POST', {});
  assert.equal(refused.status, 422, JSON.stringify(refused.body)); assert.equal(refused.body.code, 'build-failed');
  assert.match(refused.body.error, /rien n’a été publié/);
  assert.equal(builds.length, 1); assert.equal(builds[0].app, 'alpha-app'); assert.equal(builds[0].repoDir, s.local);
  assert.notEqual(builds[0].commit, localHead, 'the merged commit is built, not the old main');
  assert.equal(git(s.origin, 'rev-parse', 'main').trim(), head, 'nothing pushed to GitHub');
  assert.equal(git(s.local, 'rev-parse', 'main').trim(), localHead, 'local main back to its state before the merge');
  let saved = (await s.ui('state')).body.tasks.find(x => x.id === s.task.id);
  assert.match(saved.buildFailure.lines[0], /TS2345/); assert.equal(saved.buildFailure.branch, 'main');
  assert.equal(saved.publishing, undefined); assert.equal(saved.published, undefined);

  // Corrigé : la construction passe, la fusion part sur GitHub et l'échec précédent disparaît.
  outcome = { ok: true, seconds: 2, lines: [] };
  const sent = await s.ui('tasks/' + s.task.id + '/deploy', 'POST', {});
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(git(s.origin, 'rev-parse', 'main').trim(), sent.body.published.commit);
  assert.equal(builds.at(-1).commit, sent.body.published.commit, 'the built commit is exactly the one sent to Deployer');
  assert.equal(sent.body.buildFailure, undefined);
  // Déjà publié : rien à reconstruire.
  saved = (await s.ui('tasks/' + s.task.id + '/deploy', 'POST', {})).body;
  assert.equal(builds.length, 2);
});

test('a long build answers at once; the task shows the build, then is sent when it succeeds', async t => {
  let release;
  const gate = new Promise(r => { release = r; });
  const prebuilder = { build: async () => { await gate; return { ok: true, seconds: 120, lines: [] }; } };
  const s = await applicationTask(t, prebuilder, 50);
  const head = git(s.origin, 'rev-parse', 'main').trim();
  const answer = await s.ui('tasks/' + s.task.id + '/deploy', 'POST', {});
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.ok(answer.body.publishing, 'answered before the end of the build'); assert.equal(answer.body.published, undefined);
  for (let i = 0; i < 400 && (await s.ui('state')).body.tasks.find(x => x.id === s.task.id).publishing?.step !== 'build'; i++) await wait(20);
  assert.equal(git(s.origin, 'rev-parse', 'main').trim(), head, 'nothing sent while building');
  assert.equal((await s.ui('tasks/' + s.task.id + '/deploy', 'POST', {})).status, 409, 'no second publication while building');
  release();
  let saved;
  for (let i = 0; i < 400; i++) { saved = (await s.ui('state')).body.tasks.find(x => x.id === s.task.id); if (saved.published) break; await wait(20); }
  assert.equal(saved.publishing, undefined);
  assert.equal(git(s.origin, 'rev-parse', 'main').trim(), saved.published.commit);
  assert.equal(saved.deploys.at(-1).status, 'sent');
});

test('a long build that fails in the background leaves the error on the task, nothing published', async t => {
  let release;
  const gate = new Promise(r => { release = r; });
  const prebuilder = { build: async () => { await gate; return { ok: false, seconds: 90, lines: ['error TS2345'] }; } };
  const s = await applicationTask(t, prebuilder, 50);
  const head = git(s.origin, 'rev-parse', 'main').trim(), localHead = git(s.local, 'rev-parse', 'main').trim();
  assert.ok((await s.ui('tasks/' + s.task.id + '/deploy', 'POST', {})).body.publishing);
  release();
  let saved;
  for (let i = 0; i < 400; i++) { saved = (await s.ui('state')).body.tasks.find(x => x.id === s.task.id); if (!saved.publishing) break; await wait(20); }
  assert.deepEqual(saved.buildFailure.lines, ['error TS2345']);
  assert.equal(saved.published, undefined); assert.equal(saved.deployError, undefined, 'the build error is shown once, in the conversation');
  assert.equal(git(s.origin, 'rev-parse', 'main').trim(), head);
  assert.equal(git(s.local, 'rev-parse', 'main').trim(), localHead);
});

test('a restart during the build removes the unverified local merge and tells the task', async t => {
  const prebuilder = { build: () => new Promise(() => {}) };
  const s = await applicationTask(t, prebuilder, 50);
  const localHead = git(s.local, 'rev-parse', 'main').trim();
  assert.ok((await s.ui('tasks/' + s.task.id + '/deploy', 'POST', {})).body.publishing);
  for (let i = 0; i < 400 && (await s.ui('state')).body.tasks.find(x => x.id === s.task.id).publishing?.step !== 'build'; i++) await wait(20);
  assert.notEqual(git(s.local, 'rev-parse', 'main').trim(), localHead, 'merged locally, being built');
  s.services.at(-1).close(); s.services.push(s.make());
  for (let i = 0; i < 400 && git(s.local, 'rev-parse', 'main').trim() !== localHead; i++) await wait(20);
  assert.equal(git(s.local, 'rev-parse', 'main').trim(), localHead);
  const saved = (await s.ui('state')).body.tasks.find(x => x.id === s.task.id);
  assert.equal(saved.publishing, undefined); assert.match(saved.deployError.message, /redémarré/);
});
