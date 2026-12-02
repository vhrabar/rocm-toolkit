import { jest } from '@jest/globals'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { InstallResult } from '../src/cache.js'
import type { Platform } from '../src/platform.js'

const core = {
  debug: jest.fn(),
  isDebug: jest.fn(() => false),
  getInput: jest.fn<(name: string) => string>(),
  info: jest.fn(),
  warning: jest.fn(),
  setFailed: jest.fn(),
  exportVariable: jest.fn(),
  addPath: jest.fn(),
  setOutput: jest.fn()
}
jest.unstable_mockModule('@actions/core', () => core)
jest.unstable_mockModule('../src/windows.js', () => ({
  installWindows: jest.fn()
}))
jest.unstable_mockModule('../src/linux/legacy.js', () => ({
  installLegacy: jest.fn()
}))
const installMultiArch =
  jest.fn<(...args: unknown[]) => Promise<InstallResult>>()
jest.unstable_mockModule('../src/linux/index.js', () => ({ installMultiArch }))
const installLinuxTarball =
  jest.fn<(...args: unknown[]) => Promise<InstallResult>>()
jest.unstable_mockModule('../src/linux/tarball.js', () => ({
  installLinuxTarball
}))
const failureMessage = jest.fn(
  (error: unknown, plan?: unknown) =>
    `${(error as Error).message}${plan ? ' [with context]' : ''}`
)
const describePlan = jest.fn(() => ['ROCm:     10.1.0 (multiarch flow)'])
jest.unstable_mockModule('../src/context.js', () => ({
  LOG_TAIL_LINES: 60,
  describePlan,
  failureMessage
}))
const marks = [{ path: '/var/log/apt/term.log', size: 10 }]
const markSystemLogs = jest.fn(() => marks)
const systemLogTails = jest.fn(async () => [
  { path: '/var/log/apt/term.log', lines: ['dpkg: error processing'] }
])
jest.unstable_mockModule('../src/diagnostics.js', () => ({
  markSystemLogs,
  systemLogTails
}))
jest.unstable_mockModule('../src/cache.js', () => ({
  cacheFor: jest.fn(() => ({ enabled: false })),
  isCacheHit: (source: string): boolean => source !== 'download'
}))
const writeSummary = jest.fn<(data: unknown) => Promise<void>>()
const prefixSize = jest.fn<(dir: string) => number | undefined>(
  () => 3 * 2 ** 30
)
jest.unstable_mockModule('../src/summary.js', () => ({
  prefixSize,
  writeSummary
}))
const detectPlatform = jest.fn()
jest.unstable_mockModule('../src/platform.js', () => ({ detectPlatform }))

const { makePlan, run } = await import('../src/main.js')
const { InstallLog } = await import('../src/log.js')

const raw = {
  version: '10.1.0',
  gfx: 'gfx1200',
  components: 'dev',
  useCache: 'true',
  logFileSuffix: 'log.txt'
}
const linux = {
  os: 'linux' as const,
  arch: 'x64',
  distro: 'ubuntu2404',
  packageManager: 'apt' as const
}

describe('makePlan', () => {
  it('selects multiarch for 10.x', () => {
    expect(makePlan(raw, () => linux).scheme).toBe('multiarch')
  })

  it.each([
    ['10.1.0', 'ROCm 10.1.0 is 10.x or newer: multi-arch packages or tarball'],
    ['7.2.4', "ROCm 7.2.4 is 7.2.x or older: AMD's legacy Ubuntu repos"]
  ])('explains the scheme for %s in the debug log', (version, line) => {
    makePlan({ ...raw, version }, () => linux)
    expect(core.debug).toHaveBeenCalledWith(line)
  })

  it('selects legacy for 7.0.1', () => {
    expect(makePlan({ ...raw, version: '7.0.1' }, () => linux).scheme).toBe(
      'legacy'
    )
  })

  it('fails fast on a bad version before doing anything', () => {
    expect(() =>
      makePlan({ ...raw, version: '10.1.0; id' }, () => linux)
    ).toThrow(/Invalid ROCm version/)
  })

  it('does not detect the platform when inputs are invalid', () => {
    const detect = jest.fn<() => typeof linux>()
    expect(() => makePlan({ ...raw, gfx: 'nope' }, detect)).toThrow(
      /Invalid gfx/
    )
    expect(detect).not.toHaveBeenCalled()
  })
})

describe('run', () => {
  const savedTemp = process.env['RUNNER_TEMP']
  let temp: string
  const logFile = (): string => path.join(temp, 'setup-rocm-log.txt')

  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-rocm-main-'))
    process.env['RUNNER_TEMP'] = temp
    detectPlatform.mockReturnValue(linux)
  })
  afterEach(() => {
    fs.rmSync(temp, { recursive: true, force: true })
    if (savedTemp === undefined) delete process.env['RUNNER_TEMP']
    else process.env['RUNNER_TEMP'] = savedTemp
  })

  it('writes the plan to the log and sets log-file after an install', async () => {
    core.getInput.mockImplementation(
      (name) => (raw as Record<string, string>)[name] ?? ''
    )
    installMultiArch.mockResolvedValueOnce({
      root: '/opt/rocm/core-10.1',
      source: 'download'
    })
    await run()
    expect(core.setFailed).not.toHaveBeenCalled()
    expect(core.setOutput).toHaveBeenCalledWith('log-file', logFile())
    expect(fs.readFileSync(logFile(), 'utf8')).toMatch(
      /^==== Plan \([^)]+\) ====\nROCm: {5}10\.1\.0 \(multiarch flow\)\n\[debug\] Actions cache: off \(use-cache: false\)\n\[debug\] Flow: multi-arch packages from ubuntu2404 via apt\n$/
    )
  })

  it('uses log-file-suffix for the log name', async () => {
    core.getInput.mockImplementation((name) =>
      name === 'log-file-suffix'
        ? 'gfx1200.txt'
        : ((raw as Record<string, string>)[name] ?? '')
    )
    installMultiArch.mockRejectedValueOnce(new Error('stop here'))
    await run()
    expect(core.setOutput).toHaveBeenCalledWith(
      'log-file',
      path.join(temp, 'setup-rocm-gfx1200.txt')
    )
  })

  it('sets log-file and logs the failure when an install fails', async () => {
    core.getInput.mockImplementation(
      (name) => (raw as Record<string, string>)[name] ?? ''
    )
    installMultiArch.mockRejectedValueOnce(new Error('apt-get failed'))
    await run()
    expect(core.setOutput).toHaveBeenCalledWith('log-file', logFile())
    expect(fs.readFileSync(logFile(), 'utf8')).toMatch(
      /==== Failed \([^)]+\) ====\napt-get failed \[with context\]\n$/
    )
  })

  it('opens no log for invalid input', async () => {
    core.getInput.mockImplementation((name) =>
      name === 'version' ? 'nonsense' : ''
    )
    await run()
    expect(core.setOutput).not.toHaveBeenCalledWith(
      'log-file',
      expect.anything()
    )
    expect(fs.readdirSync(temp)).toEqual([])
    expect(writeSummary).not.toHaveBeenCalled()
  })

  it.each([
    ['rhel9', 'dnf' as const],
    ['sles15', 'zypper' as const]
  ])('installs on %s through %s', async (distro, packageManager) => {
    core.getInput.mockImplementation(
      (name) => (raw as Record<string, string>)[name] ?? ''
    )
    detectPlatform.mockReturnValue({ ...linux, distro, packageManager })
    installMultiArch.mockRejectedValueOnce(new Error('stop here'))
    await run()
    expect(installMultiArch).toHaveBeenLastCalledWith(
      expect.objectContaining({ version: '10.1.0' }),
      distro,
      expect.objectContaining({ kind: packageManager }),
      expect.objectContaining({ enabled: false }),
      expect.any(InstallLog)
    )
  })

  it('falls back to the tarball with a warning when there is no AMD repo', async () => {
    core.getInput.mockImplementation(
      (name) => (raw as Record<string, string>)[name] ?? ''
    )
    const reason = 'Unsupported distribution "fedora 43". Supported: ...'
    detectPlatform.mockReturnValue({
      os: 'linux',
      arch: 'x64',
      distro: '',
      noPackageRepo: reason
    })
    installLinuxTarball.mockRejectedValueOnce(new Error('stop here'))
    await run()
    expect(core.warning).toHaveBeenCalledWith(
      `${reason} Installing the ROCm tarball instead.`
    )
    expect(installLinuxTarball).toHaveBeenCalledWith(
      expect.objectContaining({ version: '10.1.0' }),
      undefined,
      expect.objectContaining({ enabled: false }),
      expect.any(InstallLog)
    )
    expect(installMultiArch).not.toHaveBeenCalledWith(
      expect.anything(),
      '',
      expect.anything()
    )
  })

  it.each([
    ['download' as const, false],
    ['cache' as const, true],
    ['reused' as const, true]
  ])(
    'exports the result and, for %s, cache-hit=%s after an install',
    async (source, cacheHit) => {
      core.getInput.mockImplementation(
        (name) => (raw as Record<string, string>)[name] ?? ''
      )
      detectPlatform.mockReturnValue(linux)
      installMultiArch.mockResolvedValueOnce({
        root: '/opt/rocm/core-10.1',
        source
      })
      await run()
      expect(core.setFailed).not.toHaveBeenCalled()
      expect(core.setOutput).toHaveBeenCalledWith(
        'ROCM_PATH',
        '/opt/rocm/core-10.1'
      )
      expect(core.setOutput).toHaveBeenCalledWith('cache-hit', String(cacheHit))
    }
  )

  it('adds the install context when an install fails', async () => {
    core.getInput.mockImplementation(
      (name) => (raw as Record<string, string>)[name] ?? ''
    )
    installMultiArch.mockRejectedValueOnce(new Error('apt-get failed'))
    await run()
    expect(failureMessage).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'apt-get failed' }),
      expect.objectContaining({ platform: linux, scheme: 'multiarch' }),
      expect.anything()
    )
    expect(core.setFailed).toHaveBeenCalledWith('apt-get failed [with context]')
  })

  it('hands the failure message what the install logged after the plan', async () => {
    core.getInput.mockImplementation(
      (name) => (raw as Record<string, string>)[name] ?? ''
    )
    installMultiArch.mockImplementationOnce(async (...args) => {
      const log = args[4] as InstanceType<typeof InstallLog>
      log.line('[command]sudo apt-get install foo')
      log.line('E: Unable to locate package foo')
      throw new Error('apt-get install foo failed with exit code 100')
    })
    await run()
    expect(markSystemLogs).toHaveBeenCalledWith(linux)
    expect(systemLogTails).toHaveBeenCalledWith(marks)
    expect(failureMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      {
        logTail: [
          '[debug] Actions cache: off (use-cache: false)',
          '[debug] Flow: multi-arch packages from ubuntu2404 via apt',
          '[command]sudo apt-get install foo',
          'E: Unable to locate package foo'
        ],
        logFile: logFile(),
        systemLogs: [
          { path: '/var/log/apt/term.log', lines: ['dpkg: error processing'] }
        ]
      }
    )
  })

  it('reads no system logs when the install succeeds', async () => {
    core.getInput.mockImplementation(
      (name) => (raw as Record<string, string>)[name] ?? ''
    )
    installMultiArch.mockResolvedValueOnce({
      root: '/opt/rocm/core-10.1',
      source: 'download'
    })
    await run()
    expect(systemLogTails).not.toHaveBeenCalled()
  })

  it('writes a job summary after an install', async () => {
    core.getInput.mockImplementation(
      (name) => (raw as Record<string, string>)[name] ?? ''
    )
    installMultiArch.mockResolvedValueOnce({
      root: '/opt/rocm/core-10.1',
      source: 'cache'
    })
    await run()
    expect(prefixSize).toHaveBeenCalledWith('/opt/rocm/core-10.1')
    expect(writeSummary).toHaveBeenCalledTimes(1)
    expect(writeSummary).toHaveBeenCalledWith({
      version: '10.1.0',
      plan: ['ROCm:     10.1.0 (multiarch flow)'],
      result: {
        root: '/opt/rocm/core-10.1',
        source: 'cache',
        diskUsed: 3 * 2 ** 30
      },
      durationMs: expect.any(Number),
      logFile: logFile()
    })
  })

  it('writes a job summary with the error when the install fails', async () => {
    core.getInput.mockImplementation(
      (name) => (raw as Record<string, string>)[name] ?? ''
    )
    installMultiArch.mockRejectedValueOnce(new Error('apt-get failed'))
    await run()
    expect(prefixSize).not.toHaveBeenCalled()
    expect(writeSummary).toHaveBeenCalledTimes(1)
    expect(writeSummary).toHaveBeenCalledWith({
      version: '10.1.0',
      plan: ['ROCm:     10.1.0 (multiarch flow)'],
      durationMs: expect.any(Number),
      logFile: logFile(),
      error: 'apt-get failed [with context]'
    })
  })

  it('reports invalid input through setFailed', async () => {
    core.getInput.mockImplementation((name) =>
      name === 'version' ? 'nonsense' : ''
    )
    await run()
    expect(core.setFailed).toHaveBeenCalledWith(
      expect.stringMatching(/Invalid ROCm version|Unsupported/)
    )
  })
})

describe('makePlan on a non-x86_64 runner', () => {
  it.each(['arm64', 'arm', 'ppc64', 's390x'])(
    'rejects Linux on %s, naming x86_64',
    (arch) => {
      expect(() => makePlan(raw, () => ({ ...linux, arch }))).toThrow(
        new RegExp(
          `x86_64 only, and this runner is ${arch}\\..*ubuntu-24\\.04-arm`
        )
      )
    }
  )

  it('rejects arm64 before falling back to the tarball', () => {
    expect(() =>
      makePlan(raw, () => ({
        os: 'linux',
        arch: 'arm64',
        distro: '',
        noPackageRepo: 'Unsupported distribution "fedora 43".'
      }))
    ).toThrow(/x86_64 only/)
  })

  it('still reports a bad input first', () => {
    expect(() =>
      makePlan({ ...raw, version: 'nonsense' }, () => ({
        ...linux,
        arch: 'arm64'
      }))
    ).toThrow(/Invalid ROCm version/)
  })

  it('leaves Windows alone', () => {
    expect(
      makePlan(raw, () => ({ os: 'windows', arch: 'arm64', distro: '' }))
        .platform.os
    ).toBe('windows')
  })
})

describe('makePlan per package manager', () => {
  const on =
    (distro: string, packageManager: 'apt' | 'dnf' | 'zypper') =>
    (): Platform => ({ os: 'linux', arch: 'x64', distro, packageManager })

  it('accepts ROCm 10.x on a dnf distro', () => {
    const plan = makePlan(raw, on('rhel9', 'dnf'))
    expect(plan.scheme).toBe('multiarch')
    expect(plan.platform.packageManager).toBe('dnf')
  })

  it('accepts ROCm 10.x on a zypper distro', () => {
    const plan = makePlan(raw, on('sles15', 'zypper'))
    expect(plan.scheme).toBe('multiarch')
    expect(plan.platform.packageManager).toBe('zypper')
  })

  it('rejects legacy versions on a zypper distro before doing anything', () => {
    expect(() =>
      makePlan({ ...raw, version: '7.2.4' }, on('sles16', 'zypper'))
    ).toThrow(
      /ROCm 7\.2\.4 is not available on sles16\..*use ROCm 10\.0\.0 or newer/
    )
  })

  it('rejects a Linux platform without a package manager', () => {
    expect(() =>
      makePlan(raw, () => ({ os: 'linux', arch: 'x64', distro: 'x' }))
    ).toThrow(
      /which uses an unknown package manager\..*apt .*, dnf .* and zypper .* only\./
    )
  })

  it('rejects legacy versions on a dnf distro before doing anything', () => {
    expect(() =>
      makePlan({ ...raw, version: '7.2.4' }, on('rhel8', 'dnf'))
    ).toThrow(
      /ROCm 7\.2\.4 is not available on rhel8\..*use ROCm 10\.0\.0 or newer/
    )
  })

  it('accepts ROCm 10.x on a distro without an AMD repo', () => {
    const plan = makePlan(raw, () => ({
      os: 'linux',
      arch: 'x64',
      distro: '',
      noPackageRepo: 'Unsupported distribution "arch".'
    }))
    expect(plan.scheme).toBe('multiarch')
  })

  it('rejects legacy versions on a distro without an AMD repo', () => {
    expect(() =>
      makePlan({ ...raw, version: '7.2.4' }, () => ({
        os: 'linux',
        arch: 'x64',
        distro: '',
        noPackageRepo: 'Unsupported distribution "fedora 43".'
      }))
    ).toThrow(
      /Unsupported distribution "fedora 43"\. ROCm 7\.2\.4 is only available through AMD's package repos.*10\.0\.0 and newer/
    )
  })

  it('keeps legacy versions on apt', () => {
    expect(
      makePlan({ ...raw, version: '7.2.4' }, on('ubuntu2404', 'apt')).scheme
    ).toBe('legacy')
  })
})
