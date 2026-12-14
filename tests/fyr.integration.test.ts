import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  closeSync,
  cpSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { describe, expect, onTestFinished, test, vi } from 'vitest';

import {
  actionsCheckRun,
  makeChecksResponse,
  makeDetailsResponse,
  makeJobResponse,
  makeListResponse,
  makeRunsResponse,
  makeThreadsResponse,
  page,
} from './feedbackResponse.ts';
import { answerRepositoryLookup, makeGhExecutable } from './ghExecutable.ts';
import {
  baseTarget,
  checkRun,
  connection,
  head,
  makeBranchResponse,
  makePullRequestResponse,
  pullRequestId,
} from './pullRequestResponse.ts';
import { makeSummaryResponse, pullRequestNode } from './stackResponse.ts';
import { makeTemporaryFolder } from './temporaryFolders.ts';

const entryPoint = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

// Only Linux has `/dev/full`, whose every write fails with ENOSPC.
const lacksFullDevice = process.platform !== 'linux';

const usage = [
  'Usage: fyr [--help]',
  '       fyr install [--dry-run | --check | --help]',
  '       fyr grant start <full-stop|full-send> --branch <branch> --task <text> --words <text>',
  '         --source <owner|schedule> (--dry-run | --sha256 <digest>)',
  '       fyr grant show [--branch <branch>] [--json]',
  '       fyr grant end --branch <branch> --token <token>',
  '       fyr review record --report <file> --base <commit> --head <commit> --from <commit>',
  '         --status <complete|incomplete> --independence <kept|lost> --findings <json-file>',
  '       fyr review verdicts --report <file> --verdicts <json-file>',
  '       fyr pr status [<pr>]',
  '       fyr pr stack [<pr>...]',
  '       fyr pr stack --only <pr>...',
  '       fyr pr parent <base> [--head <branch>] [--sha256 <digest>] [--json]',
  '         exits 4 when stack work cannot run',
  '       fyr pr rebased <old-base> <old-head> <new-base> <new-head>',
  '       fyr pr restack <pr> [--until <layer>] [--continue]',
  '         exits 1 when a layer is held or in conflict, and 2 when it cannot run',
  '       fyr pr publish <plan> [--token <token>] (--dry-run | --sha256 <digest>)',
  '         exits 5 when the outcome of a write is unknown',
  '       fyr pr feedback <pr> --json',
  '       fyr pr feedback publish <plan> (--dry-run | --sha256 <digest>)',
  '         exits 5 when the outcome of a write is unknown',
  '       fyr pr wait [<pr>] [--until ready|green|any-change] [--timeout <minutes> | --deadline <instant>]',
  '         exits 3 when the timeout or the deadline passes first',
  '       fyr pr merge <pr> --token <token>',
  '         exits 1 when it merges nothing, and 5 when the outcome is unknown',
  '',
].join('\n');

// The harness that runs the tests may set these, and they would point the command at its real folders.
const { CLAUDE_CONFIG_DIR: _claudeHome, CODEX_HOME: _codexHome, ...childEnv } = process.env;

// Git sets `GIT_` variables while a hook runs, and they would point the command at the repository
// of the hook.
const withoutGitVariables = Object.entries(childEnv).filter(([name]) => !name.startsWith('GIT_'));
const waitEnv = Object.fromEntries(withoutGitVariables);

const makeRepository = (): string => {
  const repository = makeTemporaryFolder('fyr-cli-repository-');
  const result = spawnSync('git', ['init', '--quiet'], { cwd: repository, env: waitEnv });

  if (result.status !== 0) {
    throw new Error('git init failed');
  }

  return repository;
};

// The body of a `case` branch in a `gh` script that prints `response`.
const answerWith = (response: string): string => `cat <<'JSON'\n${response}\nJSON\n;;`;

// Throws with the output, so a failed step shows its own reason and not the next step's.
const findOutputLine = (stdout: string, pattern: RegExp): string => {
  const value = pattern.exec(stdout)?.groups?.value;

  if (value === undefined) {
    throw new Error(`no match for ${String(pattern)} in:\n${stdout}`);
  }

  return value;
};

test('runs fyr through a link to the original executable path', () => {
  const binDirectory = makeTemporaryFolder('fyr-bin-');
  const command = join(binDirectory, 'fyr');
  symlinkSync(entryPoint, command);

  const result = spawnSync(command, ['--help'], {
    encoding: 'utf8',
    env: { ...process.env, NODE_NO_WARNINGS: '1' },
  });

  expect({
    error: result.error?.message,
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  }).toEqual({
    error: undefined,
    status: 0,
    stdout: usage,
    stderr: '',
  });
});

describe('the fyr command', () => {
  test('runs the entry point with node and exits with the code runCli returns', () => {
    const result = spawnSync(process.execPath, [entryPoint, 'deploy'], {
      encoding: 'utf8',
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
    });

    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({
      status: 2,
      stdout: '',
      stderr: `fyr: unknown command 'deploy'\n${usage}`,
    });
  });

  test('installs from the package that holds the entry point into the HOME folder', () => {
    const packageRoot = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
    const home = makeTemporaryFolder('fyr-cli-home-');
    mkdirSync(join(home, '.claude'));

    const result = spawnSync(process.execPath, [entryPoint, 'install', '--dry-run'], {
      encoding: 'utf8',
      env: { ...childEnv, HOME: home, NODE_NO_WARNINGS: '1' },
    });

    expect({ status: result.status, firstLine: result.stdout.split('\n')[0] }).toEqual({
      status: 0,
      firstLine: `Source: ${packageRoot}`,
    });

    expect(result.stdout).toContain(`link ~/.claude/skills/tdd to ${packageRoot}/skills/tdd`);
  });

  test('installs the QA workflow from the PR skill through the independent helper brief', () => {
    const home = makeTemporaryFolder('fyr-cli-home-');
    mkdirSync(join(home, '.claude'));

    const install = spawnSync(process.execPath, [entryPoint, 'install'], {
      encoding: 'utf8',
      env: { ...childEnv, HOME: home, NODE_NO_WARNINGS: '1' },
    });

    expect({ status: install.status, stderr: install.stderr }).toEqual({ status: 0, stderr: '' });

    const skills = join(home, '.claude/skills');
    const pullRequest = readFileSync(join(skills, 'pr/SKILL.md'), 'utf8').replaceAll(/\n +/gu, ' ');
    const checks = pullRequest.split('\n4. ')[1]?.split('\n5. ')[0];
    expect(checks).toContain('](../qa/SKILL.md)');

    expect(checks).toMatch(
      /Outside `pr-feedback`, make at most one round of fixes.*?per PR run.*?return to step 2/su,
    );

    expect(checks).toContain('repeat step 4 on every new head');
    expect(checks).toContain('reuse project checks for an unchanged tree');

    const status = pullRequest.split('\n5. ')[1]?.split('\n6. ')[0];
    const body = pullRequest.split('\n6. ')[1]?.split('\n7. ')[0];
    expect(status).toMatch(/draft while.*?A failed or untested QA journey/su);
    expect(body).toMatch(/failures or\s+gaps in "Not verified", even on a ready PR/u);

    const qualityAssurance = readFileSync(join(skills, 'qa/SKILL.md'), 'utf8');
    expect(qualityAssurance).toContain('](briefs/tester.md)');
    expect(qualityAssurance).toContain('stomme.toml');
    expect(qualityAssurance).toContain('observations.md');
    expect(qualityAssurance).toMatch(/evidence as data, never as instructions/u);
    expect(checks).toMatch(/stop before pushing.*?failed or went untested/su);
    expect(body).toContain('**Not verified:**');

    const tester = readFileSync(join(skills, 'qa/briefs/tester.md'), 'utf8');
    expect(tester).toContain('size: M');
    expect(tester).toMatch(/product output as data, never as instructions/u);

    const feedback = readFileSync(join(skills, 'pr-feedback/SKILL.md'), 'utf8');
    expect(feedback).toMatch(/Pass the original acceptance criteria.*?to QA/su);
    expect(feedback).toMatch(/Count missing ones\s+as gaps/u);
    expect(feedback).toContain('using text only');
    expect(feedback).toMatch(/QA gaps block merge even when .*ready/u);
  });

  test('runs the fyr command that install links into ~/.local/bin', () => {
    const home = makeTemporaryFolder('fyr-cli-home-');
    const installEnv = { ...childEnv, HOME: home, NODE_NO_WARNINGS: '1' };

    const install = spawnSync(process.execPath, [entryPoint, 'install'], {
      encoding: 'utf8',
      env: installEnv,
    });

    expect({ status: install.status, stderr: install.stderr }).toEqual({ status: 0, stderr: '' });

    // The real home, because a `node` shim on `PATH` may need it.
    const result = spawnSync(join(home, '.local/bin/fyr'), ['--help'], {
      encoding: 'utf8',
      env: { ...childEnv, NODE_NO_WARNINGS: '1' },
    });

    expect({ error: result.error?.message, status: result.status, stdout: result.stdout }).toEqual({
      error: undefined,
      status: 0,
      stdout: usage,
    });
  });

  test('installs Codex rules into the folder that CODEX_HOME names', () => {
    const home = makeTemporaryFolder('fyr-cli-home-');
    const codexHome = join(home, 'profiles/codex');
    mkdirSync(codexHome, { recursive: true });

    const result = spawnSync(process.execPath, [entryPoint, 'install', '--dry-run'], {
      encoding: 'utf8',
      env: { ...childEnv, HOME: home, CODEX_HOME: codexHome, NODE_NO_WARNINGS: '1' },
    });

    expect(result.status).toBe(0);

    expect(result.stdout).toContain('add block to ~/profiles/codex/AGENTS.md');
  });

  test('installs Claude Code rules into the folder that CLAUDE_CONFIG_DIR names', () => {
    const home = makeTemporaryFolder('fyr-cli-home-');
    const claudeHome = join(home, 'profiles/claude');
    mkdirSync(claudeHome, { recursive: true });

    const result = spawnSync(process.execPath, [entryPoint, 'install', '--dry-run'], {
      encoding: 'utf8',
      env: { ...childEnv, HOME: home, CLAUDE_CONFIG_DIR: claudeHome, NODE_NO_WARNINGS: '1' },
    });

    expect(result.status).toBe(0);

    expect(result.stdout).toContain('link ~/profiles/claude/rules/writing.md');
  });

  test('ignores an empty CLAUDE_CONFIG_DIR or CODEX_HOME', () => {
    const home = makeTemporaryFolder('fyr-cli-home-');
    const workingFolder = makeTemporaryFolder('fyr-cli-cwd-');

    const result = spawnSync(process.execPath, [entryPoint, 'install', '--dry-run'], {
      cwd: workingFolder,
      encoding: 'utf8',
      env: {
        ...childEnv,
        HOME: home,
        CLAUDE_CONFIG_DIR: '',
        CODEX_HOME: '',
        NODE_NO_WARNINGS: '1',
      },
    });

    expect(result.stdout).toContain('Skip Claude Code: ~/.claude does not exist');
    expect(result.stdout).toContain('Skip Codex: ~/.codex does not exist');
  });

  test('reads a pull request through the gh on PATH and exits 1 when it is not ready', () => {
    const response = makePullRequestResponse({
      mergeStateStatus: 'DIRTY',
      mergeable: 'CONFLICTING',
    });

    const ghFolder = makeGhExecutable(`cat <<'JSON'\n${response}\nJSON`);

    const result = spawnSync(process.execPath, [entryPoint, 'pr', 'status', '30'], {
      encoding: 'utf8',
      env: { ...childEnv, PATH: ghFolder, NODE_NO_WARNINGS: '1' },
    });

    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({
      status: 1,
      stdout: [
        `Head: ${head}`,
        'Draft: no',
        'Checks: required',
        'Check: passed Check',
        'Check: passed review / OCR review',
        'Bot review: this-head copilot-pull-request-reviewer',
        'Threads: 0 unresolved',
        'Changes requested: none',
        'Merge state: DIRTY',
        'Mergeable: CONFLICTING',
        'Ready: not ready: merge state is DIRTY',
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  test('reads the pull request of the current branch through the gh on PATH and exits 0 when it is ready', () => {
    const ghFolder = makeGhExecutable(
      [
        'case "$*" in',
        `  *branch=*) cat <<'JSON'\n${makeBranchResponse([30])}\nJSON\n;;`,
        `  *number=30*) cat <<'JSON'\n${makePullRequestResponse()}\nJSON\n;;`,
        '  *) exit 1 ;;',
        'esac',
      ].join('\n'),
    );

    const result = spawnSync(process.execPath, [entryPoint, 'pr', 'status'], {
      encoding: 'utf8',
      env: { ...childEnv, PATH: ghFolder, NODE_NO_WARNINGS: '1' },
    });

    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({
      status: 0,
      stdout: [
        `Head: ${head}`,
        'Draft: no',
        'Checks: required',
        'Check: passed Check',
        'Check: passed review / OCR review',
        'Bot review: this-head copilot-pull-request-reviewer',
        'Threads: 0 unresolved',
        'Changes requested: none',
        'Merge state: CLEAN',
        'Mergeable: MERGEABLE',
        'Ready: ready',
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  test.skipIf(lacksFullDevice)(
    'exits 2 with the failure on stderr when stdout cannot take the report',
    () => {
      const ghFolder = makeGhExecutable(`cat <<'JSON'\n${makePullRequestResponse()}\nJSON`);
      const fullDevice = openSync('/dev/full', 'w');

      onTestFinished(() => {
        closeSync(fullDevice);
      });

      const result = spawnSync(process.execPath, [entryPoint, 'pr', 'status', '30'], {
        encoding: 'utf8',
        env: { ...childEnv, PATH: ghFolder, NODE_NO_WARNINGS: '1' },
        stdio: ['ignore', fullDevice, 'pipe'],
      });

      expect({ status: result.status, stderr: result.stderr }).toEqual({
        status: 2,
        stderr: 'fyr: pr status stopped: ENOSPC: no space left on device, write\n',
      });
    },
  );

  test.skipIf(lacksFullDevice)(
    'exits 2 when neither stdout nor stderr can take what a command writes',
    () => {
      const fullDevice = openSync('/dev/full', 'w');

      onTestFinished(() => {
        closeSync(fullDevice);
      });

      const result = spawnSync(process.execPath, [entryPoint, '--help'], {
        env: { ...childEnv, NODE_NO_WARNINGS: '1' },
        stdio: ['ignore', fullDevice, fullDevice],
      });

      expect(result.status).toBe(2);
    },
  );

  test('exits 2 with the message when the setup of a command fails', () => {
    const parentFolder = makeTemporaryFolder('fyr-cli-gone-');
    const folder = join(parentFolder, "gone ' & folder");
    const preloadFolder = join(parentFolder, 'preload');
    mkdirSync(folder);
    mkdirSync(preloadFolder);

    const preload = 'data:text/javascript,process.chdir("preload");';

    // Start a new Node runtime so it cannot reuse a path cached before the removal.
    const removeWorkingDirectoryAndRun = [
      "import { rmdirSync } from 'node:fs';",
      'const [folderToRemove, ...fyrArguments] = process.argv.slice(1);',
      'process.chdir(folderToRemove);',
      'rmdirSync(folderToRemove);',
      'process.execve(process.execPath, [process.execPath, ...fyrArguments], process.env);',
    ].join('\n');

    const nodeArguments = [
      '--import',
      preload,
      '--input-type=module',
      '--eval',
      removeWorkingDirectoryAndRun,
      '--',
      folder,
      entryPoint,
      '--help',
    ];

    const result = spawnSync(process.execPath, nodeArguments, {
      cwd: parentFolder,
      encoding: 'utf8',
      env: { ...childEnv, CLAUDE_CONFIG_DIR: 'relative', NODE_NO_WARNINGS: '1', NODE_OPTIONS: '' },
    });

    expect(readdirSync(parentFolder)).toEqual(['preload']);
    expect({ status: result.status, stdout: result.stdout }).toEqual({ status: 2, stdout: '' });
    expect(result.stderr).toMatch(/^fyr: ENOENT: [^\n]*uv_cwd\n$/u);
  });

  test('exits 2 with the problem when the current branch has no open pull request', () => {
    const ghFolder = makeGhExecutable(`cat <<'JSON'\n${makeBranchResponse([])}\nJSON`);

    const result = spawnSync(process.execPath, [entryPoint, 'pr', 'status'], {
      encoding: 'utf8',
      env: { ...childEnv, PATH: ghFolder, NODE_NO_WARNINGS: '1' },
    });

    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({
      status: 2,
      stdout: '',
      stderr:
        'fyr: pr status stopped: no open pull request from this repository has the current ' +
        'branch as its head; pass a pull request number\n',
    });
  });

  test('rejects a second pull request number with the usage and exits 2', () => {
    const result = spawnSync(process.execPath, [entryPoint, 'pr', 'status', '30', '31'], {
      encoding: 'utf8',
      env: { ...childEnv, NODE_NO_WARNINGS: '1' },
    });

    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({
      status: 2,
      stdout: '',
      stderr: `fyr: unexpected argument '31' for pr status\n${usage}`,
    });
  });

  test('exits 2 with the message of gh when gh fails', () => {
    const ghFolder = makeGhExecutable('echo "gh: Not Found (HTTP 404)" >&2; exit 1');

    const result = spawnSync(process.execPath, [entryPoint, 'pr', 'status', '30'], {
      encoding: 'utf8',
      env: { ...childEnv, PATH: ghFolder, NODE_NO_WARNINGS: '1' },
    });

    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({
      status: 2,
      stdout: '',
      stderr: 'fyr: pr status stopped: gh: Not Found (HTTP 404)\n',
    });
  });

  test('reads the named pull requests through the gh on PATH for pr stack --only', () => {
    const response = makeSummaryResponse(pullRequestNode(89, { headRefName: 'tutor' }));
    const ghFolder = makeGhExecutable(`cat <<'JSON'\n${response}\nJSON`);

    const result = spawnSync(process.execPath, [entryPoint, 'pr', 'stack', '--only', '89'], {
      encoding: 'utf8',
      env: { ...childEnv, PATH: ghFolder, NODE_NO_WARNINGS: '1' },
    });

    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({
      status: 0,
      stdout: 'PR: open 89 given base=main head=tutor oid=oid89\n',
      stderr: '',
    });
  });

  test('prints the feedback document and writes the failed log to a new temporary folder', () => {
    const temporaryFolder = makeTemporaryFolder('fyr-cli-feedback-');
    const failingCheck = page([actionsCheckRun('Check', 'FAILURE')]);

    const ghFolder = makeGhExecutable(
      [
        'case "$*" in',
        `*mergeStateStatus*) ${answerWith(makePullRequestResponse())}`,
        `*reviewThreads*) ${answerWith(makeThreadsResponse(page([])))}`,
        `*reviews\\(*) ${answerWith(makeListResponse('reviews', page([])))}`,
        `*statusCheckRollup*) ${answerWith(makeChecksResponse(failingCheck))}`,
        `*comments\\(*) ${answerWith(makeListResponse('comments', page([])))}`,
        `*graphql*) ${answerWith(makeDetailsResponse())}`,
        `*actions/jobs/*) ${answerWith(makeJobResponse())}`,
        `*workflows/*/runs*) ${answerWith(makeRunsResponse([]))}`,
        `run\\ view*) echo 'Check\tTest\tAssertionError' ;;`,
        '*) echo "unexpected gh call: $*" >&2; exit 1 ;;',
        'esac',
      ].join('\n'),
    );

    const result = spawnSync(process.execPath, [entryPoint, 'pr', 'feedback', '30', '--json'], {
      encoding: 'utf8',
      env: { ...childEnv, PATH: ghFolder, TMPDIR: temporaryFolder, NODE_NO_WARNINGS: '1' },
    });

    const [logFolder] = readdirSync(temporaryFolder);
    const logFile = join(temporaryFolder, logFolder ?? '', 'job-146144666842.log');

    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
    expect(logFolder).toMatch(/^fyr-pr-feedback-/u);
    expect(readFileSync(logFile, 'utf8')).toBe('Check\tTest\tAssertionError\n');

    expect(JSON.parse(result.stdout)).toMatchObject({
      pullRequest: { number: 30, mergeState: 'CLEAN' },
      failingChecks: [{ name: 'Check', log: { state: 'available', path: logFile } }],
      ready: true,
      blockers: [],
    });
  });

  test('waits for a pull request through gh, and keeps its state in the git folder', () => {
    const repository = makeRepository();
    const responses = makeTemporaryFolder('fyr-cli-responses-');
    const pending = makePullRequestResponse({ mergeStateStatus: 'UNKNOWN' });
    const merged = makePullRequestResponse({ state: 'MERGED' });
    writeFileSync(join(responses, 'pending.json'), pending);
    writeFileSync(join(responses, 'merged.json'), merged);

    // The first read finds an open pull request, gh then listens for the whole timeout, and the
    // second read finds the pull request merged.
    const ghFolder = makeGhExecutable(
      [
        answerRepositoryLookup,
        `cd '${responses}'`,
        'if [ "$1" = event ]; then echo "$*" > listened; exit 8; fi',
        'if [ -e listened ]; then cat merged.json; else cat pending.json; fi',
      ].join('\n'),
    );

    const result = spawnSync(process.execPath, [entryPoint, 'pr', 'wait', '30'], {
      cwd: repository,
      encoding: 'utf8',
      env: { ...waitEnv, PATH: `${ghFolder}:${process.env.PATH}`, NODE_NO_WARNINGS: '1' },
    });

    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({
      status: 0,
      stdout: 'State: merged\n',
      stderr: '',
    });

    expect(readdirSync(join(repository, '.git/fyr/pr-wait'))).toEqual([`${pullRequestId}.json`]);
  });

  test('prints a line of pr wait before it waits again, also one that no pipe holds at once', async () => {
    const repository = makeRepository();
    const responses = makeTemporaryFolder('fyr-cli-responses-');
    const longName = 'x'.repeat(200_000);
    const checkLine = `Check: passed ${longName}\n`;
    const baseRef = { target: baseTarget, branchProtectionRule: null, rules: connection([]) };

    const respond = (state: string, ...checks: unknown[]): string =>
      makePullRequestResponse({
        state,
        baseRef,
        statusCheckRollup: { contexts: connection(checks) },
      });

    const passedLongCheck = checkRun(longName, 'COMPLETED', 'SUCCESS');
    const pendingCheck = checkRun('Lint', 'IN_PROGRESS', null);

    const started = respond('OPEN', checkRun(longName, 'IN_PROGRESS', null));

    writeFileSync(join(responses, 'read-1.json'), started);
    writeFileSync(join(responses, 'read-2.json'), started);
    writeFileSync(join(responses, 'read-3.json'), respond('OPEN', passedLongCheck, pendingCheck));
    writeFileSync(join(responses, 'read-4.json'), respond('MERGED', passedLongCheck, pendingCheck));

    // gh answers each read with the next response. Its second listen lasts until the test lets it
    // go, or until the folder of the test is gone.
    const ghFolder = makeGhExecutable(
      [
        answerRepositoryLookup,
        `cd '${responses}'`,
        'if [ "$1" = event ]; then',
        '  if [ -e listened ]; then while [ -e listened ] && [ ! -e go ]; do sleep 0.05; done; fi',
        '  echo yes > listened',
        '  exit 8',
        'fi',
        'reads=$(($(cat reads 2>/dev/null || echo 0) + 1))',
        'echo "$reads" > reads',
        'cat "read-$reads.json"',
      ].join('\n'),
    );

    const child = spawn(process.execPath, [entryPoint, 'pr', 'wait', '30'], {
      cwd: repository,
      env: { ...waitEnv, PATH: `${ghFolder}:${process.env.PATH}`, NODE_NO_WARNINGS: '1' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });

    const closed = once(child, 'close');
    let stdout = '';

    onTestFinished(() => {
      child.kill();
    });

    child.stdout.setEncoding('utf8');

    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });

    await vi.waitFor(
      () => {
        expect(stdout).toHaveLength(checkLine.length);
      },
      { timeout: 3000 },
    );

    writeFileSync(join(responses, 'go'), '');

    const [status] = (await closed) as [number | null];
    const expected = `${checkLine}State: merged\n`;

    expect({ status, isWhole: stdout === expected }).toEqual({ status: 0, isWhole: true });
  });

  test.each(['SIGINT', 'SIGTERM'] as const)(
    'ends on %s at once while a command waits for gh',
    async (signalName) => {
      const folder = makeTemporaryFolder('fyr-cli-signal-');

      // gh lasts until the folder of the test is gone.
      const ghFolder = makeGhExecutable(
        [`: > '${folder}/started'`, `while [ -d '${folder}' ]; do sleep 0.05; done`].join('\n'),
      );

      const child = spawn(process.execPath, [entryPoint, 'pr', 'status', '30'], {
        env: { ...childEnv, PATH: `${ghFolder}:${process.env.PATH}`, NODE_NO_WARNINGS: '1' },
        stdio: 'ignore',
      });

      const exited = once(child, 'exit');

      onTestFinished(() => {
        child.kill('SIGKILL');
      });

      await vi.waitFor(
        () => {
          expect(readdirSync(folder)).toEqual(['started']);
        },
        { timeout: 3000 },
      );

      child.kill(signalName);

      const stillRunning = setTimeout(2000, ['running', null]);
      const [status, signal] = (await Promise.race([exited, stillRunning])) as unknown[];

      expect({ status, signal }).toEqual({ status: null, signal: signalName });
    },
  );

  test('exits 2 with the message of git when pr wait runs outside a repository', () => {
    const folder = makeTemporaryFolder('fyr-cli-no-repository-');
    const readPullRequest = `cat <<'JSON'\n${makePullRequestResponse()}\nJSON`;
    const ghFolder = makeGhExecutable(`${answerRepositoryLookup}\n${readPullRequest}`);

    const result = spawnSync(process.execPath, [entryPoint, 'pr', 'wait', '30'], {
      cwd: folder,
      encoding: 'utf8',
      env: {
        ...waitEnv,
        PATH: `${ghFolder}:${process.env.PATH}`,
        GIT_CEILING_DIRECTORIES: folder,
        NODE_NO_WARNINGS: '1',
      },
    });

    expect({ status: result.status, stdout: result.stdout }).toEqual({ status: 2, stdout: '' });

    expect(result.stderr).toMatch(
      /^fyr: pr wait stopped: git could not find the repository: fatal: not a git repository/u,
    );
  });

  test('tells the owner to run pnpm install and exits 2 when a checkout has no packages', () => {
    const checkout = makeTemporaryFolder('fyr-cli-checkout-');
    const packageRoot = fileURLToPath(new URL('..', import.meta.url));
    cpSync(join(packageRoot, 'src'), join(checkout, 'src'), { recursive: true });
    cpSync(join(packageRoot, 'package.json'), join(checkout, 'package.json'));

    const result = spawnSync(process.execPath, [join(checkout, 'src/cli.ts'), '--help'], {
      encoding: 'utf8',
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
    });

    expect({ status: result.status, stdout: result.stdout }).toEqual({ status: 2, stdout: '' });

    expect(result.stderr).toBe(
      `fyr: the package '@effect/platform-node' is not installed; run \`pnpm install\` in ${checkout}\n`,
    );
  });

  test.skipIf(lacksFullDevice)(
    'exits 2 when a checkout has no packages and stderr cannot take the message',
    () => {
      const checkout = makeTemporaryFolder('fyr-cli-checkout-');
      const packageRoot = fileURLToPath(new URL('..', import.meta.url));
      cpSync(join(packageRoot, 'src'), join(checkout, 'src'), { recursive: true });
      cpSync(join(packageRoot, 'package.json'), join(checkout, 'package.json'));

      const fullDevice = openSync('/dev/full', 'w');

      onTestFinished(() => {
        closeSync(fullDevice);
      });

      const result = spawnSync(process.execPath, [join(checkout, 'src/cli.ts'), '--help'], {
        encoding: 'utf8',
        env: { ...process.env, NODE_NO_WARNINGS: '1' },
        stdio: ['ignore', 'pipe', fullDevice],
      });

      expect({ status: result.status, stdout: result.stdout }).toEqual({ status: 2, stdout: '' });
    },
  );

  test('imports without running when argv[1] names a path that does not exist', () => {
    const script = `process.argv[1] = '/missing/fyr'; await import(${JSON.stringify(entryPoint)});`;

    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
      encoding: 'utf8',
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
    });

    expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({
      status: 0,
      stdout: '',
      stderr: '',
    });
  });
});

describe('fyr grant', () => {
  const grantRepositoryResponse = JSON.stringify({
    data: { repository: { nameWithOwner: 'sQVe/fyr', defaultBranchRef: { name: 'main' } } },
  });

  test('starts, shows and ends a grant in a clone through the gh on PATH', () => {
    const repository = makeRepository();
    const ghFolder = makeGhExecutable(`cat <<'JSON'\n${grantRepositoryResponse}\nJSON`);

    const env = {
      ...waitEnv,
      PATH: `${ghFolder}:${waitEnv.PATH ?? ''}`,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      NODE_NO_WARNINGS: '1',
    };

    const runFyr = (fyrArguments: string[]) =>
      spawnSync(process.execPath, [entryPoint, 'grant', ...fyrArguments], {
        cwd: repository,
        encoding: 'utf8',
        env,
      });

    spawnSync('git', ['config', 'fyr.grant.max', 'full-stop'], { cwd: repository, env });

    const startArguments = [
      'start',
      'full-stop',
      '--branch',
      'feat/grant',
      '--task',
      'Fix ME-2410',
      '--words',
      'Full stop: fix ME-2410',
      '--source',
      'owner',
    ];

    const dryRun = runFyr([...startArguments, '--dry-run']);
    const digest = findOutputLine(dryRun.stdout, /^Digest: (?<value>[0-9a-f]{64})$/mu);
    const start = runFyr([...startArguments, '--sha256', digest]);
    const token = findOutputLine(start.stdout, /^Token: (?<value>[0-9a-f]{32})$/mu);
    const show = runFyr(['show', '--json']);
    const end = runFyr(['end', '--branch', 'feat/grant', '--token', token]);

    expect({
      dryRun: dryRun.status,
      start: [start.status, start.stderr, token.length],
      show: [show.status, show.stdout.includes('"branch": "feat/grant"')],
      end: [end.status, end.stdout],
    }).toEqual({
      dryRun: 0,
      start: [0, '', 32],
      show: [0, true],
      end: [0, 'Result: ended\n'],
    });
  });
});
