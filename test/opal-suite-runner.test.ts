import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runOpalSuite } from '../src/runner/opal-suite-runner';

vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }));
vi.mock('../src/browser/browser-support', () => ({
  normalizeBrowser: (browser: string) => browser,
  requireInstalledBrowser: (browser: string) => browser,
}));
vi.mock('../src/utils/resolve-package-bin', () => ({
  resolvePackageBin: (_cwd: string, _package: string, bin: string) => bin,
}));

describe('component suite reporting', () => {
  const spawn = vi.mocked(spawnSync, { partial: true });
  const run = (...args: string[]) =>
    runOpalSuite(['component', '--browser=chrome', '--no-reset', ...args], '/consumer', {});

  afterEach(() => {
    spawn.mockReset();
    vi.restoreAllMocks();
  });

  it.each([
    { cypress: 0, report: 0, expected: 0 },
    { cypress: 0, report: 3, expected: 3 },
    { cypress: 2, report: 0, expected: 2 },
    { cypress: 2, report: 3, expected: 2 },
  ])('runs both commands and returns $expected for Cypress $cypress and report $report', ({ cypress, report, expected }) => {
    spawn.mockReturnValueOnce({ status: cypress }).mockReturnValueOnce({ status: report });

    expect(run()).toBe(expected);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(spawn).toHaveBeenNthCalledWith(1, 'cypress', expect.arrayContaining(['--component']), expect.anything());
    expect(spawn).toHaveBeenNthCalledWith(
      2,
      process.execPath,
      [expect.stringContaining('build-component-report.js'), '--browser=chrome'],
      expect.anything(),
    );
  });

  it.each([0, 2])('skips reporting with --no-reports and returns Cypress status %i', (status) => {
    spawn.mockReturnValueOnce({ status });

    expect(run('--no-reports')).toBe(status);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]?.[0]).toBe('cypress');
  });

  it('prints both commands without launching them with --dry-run', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    expect(run('--dry-run')).toBe(0);
    expect(spawn).not.toHaveBeenCalled();
    expect(log).toHaveBeenNthCalledWith(1, expect.stringContaining('cypress run'));
    expect(log).toHaveBeenNthCalledWith(2, expect.stringContaining('build-component-report.js --browser=chrome'));
  });
});

describe('parallel E2E with preselected features', () => {
  const spawn = vi.mocked(spawnSync, { partial: true });
  const selection = {
    specs: ['cypress/e2e/first.feature', 'cypress/e2e/second.feature'],
    weightsFile: 'cypress/parallel/weights/selected-weights.json',
  };
  const functionalWeights = 'cypress/parallel/weights/functional-parallel-weights.json';
  const reportDir = 'functional-output/prod/chrome';
  const args = ['functional', '--browser=chrome', '--parallel'];
  let cwd: string;

  function write(relative: string, contents: string): void {
    const file = path.join(cwd, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  }

  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'opal-e2e-selection-'));
  });

  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
    spawn.mockReset();
    vi.restoreAllMocks();
  });

  it.each([
    { missing: '', status: 0, expected: 0 },
    { missing: 'cucumber', status: 0, expected: 1 },
    { missing: 'junit', status: 0, expected: 1 },
    { missing: '', status: 7, expected: 7 },
    { missing: '', status: null, expected: 1 },
  ])('runs, validates and merges reports with scheduler status $status and missing $missing', ({
    missing, status, expected,
  }) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    write('multi-reporter-config.json', 'consumer reporter configuration');
    write(functionalWeights, 'default functional timings');
    write(selection.weightsFile, 'selected timings');
    write(`${reportDir}/cucumber/old.ndjson`, 'stale Cucumber report');
    write('runner-results/old.json', 'stale scheduler result');
    write('smoke-output/keep.txt', 'separate suite report');
    let reporterConfig = '';

    spawn.mockImplementation((command, commandArgs) => {
      const options = commandArgs as string[];
      if (command === 'cypress-parallel') {
        reporterConfig = options[options.indexOf('-p') + 1]!;
        expect(options).toEqual([
          '-s', 'test:functional:leaf', '-m', 'true', '-t', '2',
          '--spec', ...selection.specs, '-w', selection.weightsFile, '-p', reporterConfig,
        ]);
        expect(JSON.parse(fs.readFileSync(reporterConfig, 'utf8'))).toEqual({
          reporterEnabled: 'cypress-parallel/json-stream.reporter.js,mocha-junit-reporter',
          mochaJunitReporterReporterOptions: { mochaFile: `${reportDir}/opal-mode-test-output-[hash].xml` },
        });
        expect(fs.readFileSync(path.join(cwd, selection.weightsFile), 'utf8')).toBe('selected timings');
        expect(fs.existsSync(path.join(cwd, 'runner-results/old.json'))).toBe(false);
        expect(fs.existsSync(path.join(cwd, reportDir, 'cucumber/old.ndjson'))).toBe(false);
        write(`${reportDir}/first.xml`, 'first JUnit report');
        if (missing !== 'junit') write(`${reportDir}/second.xml`, 'second JUnit report');
        write(`${reportDir}/cucumber/worker-1.ndjson`, 'first Cucumber shard');
        if (missing !== 'cucumber') write(`${reportDir}/cucumber/worker-2.ndjson`, 'second Cucumber shard');
        return { status } as ReturnType<typeof spawnSync>;
      }
      if (command === 'jrm') {
        expect(options).toHaveLength(missing === 'junit' ? 2 : 3);
        write(options[0]!, 'combined JUnit report');
      } else {
        expect(command).toBe(process.execPath);
        expect(options).toEqual([
          expect.stringContaining('build-cucumber-report.js'), 'functional', '--browser=chrome', '--mode=opal',
        ]);
      }
      return { status: 0 } as ReturnType<typeof spawnSync>;
    });

    expect(runOpalSuite(args, cwd, { TAGS: '@selected' }, selection)).toBe(expected);
    expect(spawn).toHaveBeenCalledTimes(3);
    expect(error).toHaveBeenCalledTimes(missing ? 1 : 0);
    expect(fs.existsSync(reporterConfig)).toBe(false);
    expect(fs.readFileSync(path.join(cwd, 'multi-reporter-config.json'), 'utf8')).toBe('consumer reporter configuration');
    expect(fs.readFileSync(path.join(cwd, functionalWeights), 'utf8')).toBe('default functional timings');
    expect(fs.readFileSync(path.join(cwd, 'smoke-output/keep.txt'), 'utf8')).toBe('separate suite report');
    expect(fs.readFileSync(path.join(cwd, 'functional-output/prod/test-result.xml'), 'utf8')).toBe('combined JUnit report');
  });

  it('fails when the scheduler exits successfully without producing any reports', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    spawn.mockReturnValueOnce({ status: 0 });

    expect(runOpalSuite(args, cwd, { TAGS: '@selected' }, selection)).toBe(1);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('rejects an empty or conflicting selection before clearing previous reports', () => {
    write(`${reportDir}/keep.xml`, 'previous report');
    expect(() => runOpalSuite(args, cwd, {}, { ...selection, specs: [] })).toThrow('unique paths');
    expect(() => runOpalSuite([...args, '--spec=another.feature'], cwd, {}, selection)).toThrow('--spec');
    expect(() => runOpalSuite(args, cwd, {}, { ...selection, weightsFile: 'functional-output/weights.json' })).toThrow(
      'outside the suite output',
    );
    expect(fs.existsSync(path.join(cwd, reportDir, 'keep.xml'))).toBe(true);
    expect(spawn).not.toHaveBeenCalled();
  });
});
