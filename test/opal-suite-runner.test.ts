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
