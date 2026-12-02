import { jest } from '@jest/globals'
import { actionsCacheModule, fakeCache } from '../helpers/fake-cache.js'

const core = {
  debug: jest.fn(),
  isDebug: jest.fn(() => false),
  startGroup: jest.fn(),
  endGroup: jest.fn(),
  info: jest.fn(),
  warning: jest.fn()
}
interface ExecOptions {
  listeners?: { stdout?: (data: Buffer) => void }
}
const execMock = {
  exec: jest.fn<
    (cmd: string, args?: string[], opts?: ExecOptions) => Promise<number>
  >(),
  getExecOutput:
    jest.fn<
      (
        cmd: string,
        args?: string[],
        opts?: unknown
      ) => Promise<{ exitCode: number; stdout: string }>
    >()
}
const tc = { downloadTool: jest.fn<(url: string) => Promise<string>>() }
const fsMock = {
  writeFileSync: jest.fn(),
  existsSync: jest.fn<(p: string) => boolean>(),
  mkdirSync: jest.fn(),
  readdirSync: jest.fn<(p: string, o?: unknown) => string[]>(() => []),
  rmSync: jest.fn()
}
process.env['RUNNER_TEMP'] = '/tmp'
jest.unstable_mockModule('@actions/core', () => core)
jest.unstable_mockModule('@actions/exec', () => execMock)
jest.unstable_mockModule('@actions/cache', actionsCacheModule)
// Hosted-runner path: not root, sudo available.
jest.unstable_mockModule('@actions/io', () => ({
  which: jest.fn(async () => '/usr/bin/sudo')
}))
jest.spyOn(process, 'getuid').mockReturnValue(1001)
jest.spyOn(process, 'getgid').mockReturnValue(1001)
jest.unstable_mockModule('@actions/tool-cache', () => tc)
jest.unstable_mockModule('node:fs', () => ({ ...fsMock, default: fsMock }))

const { installMultiArch } = await import('../../src/linux/index.js')
const { InstallLog } = await import('../../src/log.js')
const { apt, buildSources, isInstalled, keepDebsIn, upstreamVersion } =
  await import('../../src/linux/apt.js')
const { downloadDir } = await import('../../src/linux/downloads.js')
const { packageKey } = await import('../../src/cache.js')
const { KEY_FINGERPRINT, parseFingerprints } =
  await import('../../src/linux/key.js')
const { packageNames } = await import('../../src/linux/packages.js')
const { installPrefix, majorMinor } = await import('../../src/linux/prefix.js')

const GOOD_KEY = `pub:-:4096:1:0701EAC4D5E02107:::::scESC:::::::
fpr:::::::::${KEY_FINGERPRINT}:
sub:-:4096:1:FA296B056C5BB456::::::s:::::::
fpr:::::::::C367239A86C9B62AF49C921EFA296B056C5BB456:
`

describe('installPrefix / majorMinor', () => {
  it('uses MAJOR.MINOR only', () => {
    expect(majorMinor('10.1.0')).toBe('10.1')
    expect(installPrefix('10.1.0')).toBe('/opt/rocm/core-10.1')
    expect(installPrefix('10.2.0')).toBe('/opt/rocm/core-10.2')
    expect(installPrefix('10.0.0')).toBe('/opt/rocm/core-10.0')
  })
})

describe('upstreamVersion', () => {
  it.each([
    ['10.1.0-3', '10.1.0'],
    ['1:10.1.0-3', '10.1.0'],
    ['2.40-1ubuntu1-2', '2.40-1ubuntu1'],
    ['10.1.0', '10.1.0']
  ])('%s -> %s', (deb, upstream) => {
    expect(upstreamVersion(deb)).toBe(upstream)
  })
})

describe('buildSources', () => {
  it('writes a deb822 stanza for the distro', () => {
    expect(buildSources('ubuntu2404')).toBe(
      [
        'Types: deb',
        'URIs: https://stable.repo.amd.com/rocm/core/packages/ubuntu2404',
        'Suites: stable',
        'Components: main',
        'Architectures: amd64',
        'Signed-By: /etc/apt/keyrings/amdrocm.gpg',
        ''
      ].join('\n')
    )
  })
})

describe('isInstalled', () => {
  it.each([
    [0, 'install ok installed', true],
    [0, 'deinstall ok config-files', false],
    [1, '', false]
  ])('exit %i, status %j -> %s', async (exitCode, stdout, expected) => {
    execMock.getExecOutput.mockResolvedValueOnce({ exitCode, stdout })
    await expect(isInstalled('gpg')).resolves.toBe(expected)
  })
})

describe('packageNames', () => {
  it('builds per-gfx names for dev', () => {
    expect(packageNames('10.1.0', ['gfx1200'], ['dev'], 'apt')).toEqual([
      'amdrocm-core-dev10.1-gfx1200'
    ])
  })

  it('expands components x gfx', () => {
    expect(
      packageNames('10.1.0', ['gfx1200', 'gfx90a'], ['runtime', 'sdk'], 'apt')
    ).toEqual([
      'amdrocm10.1-gfx1200',
      'amdrocm10.1-gfx90a',
      'amdrocm-core-sdk10.1-gfx1200',
      'amdrocm-core-sdk10.1-gfx90a'
    ])
  })

  it('uses version-only names for all architectures', () => {
    expect(packageNames('10.1.0', [], ['dev'], 'apt')).toEqual([
      'amdrocm-core-dev10.1'
    ])
  })

  it('adds arch-independent extras once', () => {
    expect(
      packageNames(
        '10.1.0',
        ['gfx1200', 'gfx1201'],
        ['developer-tools', 'opencl'],
        'apt'
      )
    ).toEqual(['amdrocm-developer-tools10.1', 'amdrocm-opencl10.1'])
  })

  it('follows the same pattern for 10.2', () => {
    expect(packageNames('10.2.0', ['gfx1200'], ['dev'], 'apt')).toEqual([
      'amdrocm-core-dev10.2-gfx1200'
    ])
    expect(packageNames('10.2.0', ['gfx1200'], ['dev'], 'dnf')).toEqual([
      'amdrocm-core-devel10.2-gfx1200'
    ])
  })

  // Names as listed under rocm/core/packages/{rhel9,sles16}/x86_64/.
  it.each(['dnf' as const, 'zypper' as const])(
    'uses RPM names (-devel) for %s',
    (kind) => {
      expect(
        packageNames(
          '10.1.0',
          ['gfx1200'],
          ['runtime', 'dev', 'sdk', 'developer-tools', 'opencl'],
          kind
        )
      ).toEqual([
        'amdrocm10.1-gfx1200',
        'amdrocm-core-devel10.1-gfx1200',
        'amdrocm-core-sdk10.1-gfx1200',
        'amdrocm-developer-tools10.1',
        'amdrocm-opencl10.1'
      ])
      expect(packageNames('10.1.0', [], ['dev'], kind)).toEqual([
        'amdrocm-core-devel10.1'
      ])
    }
  )
})

describe('parseFingerprints', () => {
  it('reads every fpr record', () => {
    expect(parseFingerprints(GOOD_KEY)).toEqual([
      KEY_FINGERPRINT,
      'C367239A86C9B62AF49C921EFA296B056C5BB456'
    ])
  })
})

describe('keepDebsIn', () => {
  it('points the archive cache at the directory and keeps the .debs', () => {
    expect(keepDebsIn('/runner/_temp/pkgs')).toEqual([
      '-o',
      'Dir::Cache::Archives=/runner/_temp/pkgs',
      '-o',
      'APT::Keep-Downloaded-Packages=true'
    ])
  })
})

describe('installMultiArch', () => {
  const inputs = {
    version: '10.1.0',
    gfx: ['gfx1200'],
    components: ['dev' as const],
    useCache: true,
    logFileSuffix: 'log.txt'
  }

  /** Packages dpkg-query reports as not installed. */
  let notInstalled: string[]
  let keyListing: string

  beforeEach(() => {
    notInstalled = []
    keyListing = GOOD_KEY
    tc.downloadTool.mockResolvedValue('/tmp/key.gpg')
    execMock.getExecOutput.mockImplementation(async (cmd, args = []) => {
      if (cmd !== 'dpkg-query') return { exitCode: 0, stdout: keyListing }
      const pkg = args[args.length - 1] ?? ''
      return notInstalled.includes(pkg)
        ? { exitCode: 1, stdout: '' }
        : { exitCode: 0, stdout: 'install ok installed' }
    })
    execMock.exec.mockResolvedValue(0)
    fsMock.existsSync.mockReturnValue(true)
  })

  it('configures apt, installs packages and returns the prefix', async () => {
    const result = await installMultiArch(inputs, 'ubuntu2404', apt)
    expect(result).toEqual({ root: '/opt/rocm/core-10.1', source: 'download' })
    const calls = execMock.exec.mock.calls.map(([cmd, args]) => [
      cmd,
      ...(args ?? [])
    ])
    expect(calls).toContainEqual([
      'sudo',
      'gpg',
      '--batch',
      '--yes',
      '--dearmor',
      '-o',
      '/etc/apt/keyrings/amdrocm.gpg',
      '/tmp/key.gpg'
    ])
    const downloads = downloadDir()
    expect(calls).toContainEqual([
      'sudo',
      'env',
      'DEBIAN_FRONTEND=noninteractive',
      'apt-get',
      ...keepDebsIn(downloads),
      'install',
      '-y',
      '--no-install-recommends',
      'amdrocm-core-dev10.1-gfx1200'
    ])
    expect(calls.at(-1)).toEqual([
      'sudo',
      'chown',
      '-R',
      '1001:1001',
      downloads
    ])
    expect(fsMock.writeFileSync).toHaveBeenCalledWith(
      expect.stringContaining('amdrocm.sources'),
      expect.stringContaining('ubuntu2404')
    )
  })

  it('makes no prerequisite apt calls when everything is installed', async () => {
    await installMultiArch(inputs, 'ubuntu2404', apt)
    const calls = execMock.exec.mock.calls.map(([cmd, args]) => [
      cmd,
      ...(args ?? [])
    ])
    expect(calls.filter((c) => c.includes('update'))).toHaveLength(1)
    expect(calls.flat()).not.toContain('ca-certificates')
  })

  it('installs only the missing prerequisites before checking the key', async () => {
    notInstalled = ['gpg']
    await installMultiArch(inputs, 'ubuntu2404', apt)
    const aptGet = ['sudo', 'env', 'DEBIAN_FRONTEND=noninteractive', 'apt-get']
    const calls = execMock.exec.mock.calls.map(([cmd, args]) => [
      cmd,
      ...(args ?? [])
    ])
    expect(calls.slice(0, 2)).toEqual([
      [...aptGet, 'update'],
      [...aptGet, 'install', '-y', '--no-install-recommends', 'gpg']
    ])
    const prereqInstall = execMock.exec.mock.invocationCallOrder[1] ?? 0
    const keyCheck = execMock.getExecOutput.mock.calls.findIndex(
      ([cmd]) => cmd === 'gpg'
    )
    expect(
      execMock.getExecOutput.mock.invocationCallOrder[keyCheck]
    ).toBeGreaterThan(prereqInstall)
  })

  it('refuses a key with an unexpected fingerprint', async () => {
    keyListing = 'fpr:::::::::AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA:\n'
    await expect(installMultiArch(inputs, 'ubuntu2404', apt)).rejects.toThrow(
      /does not match the expected fingerprint/
    )
    expect(execMock.exec).not.toHaveBeenCalled()
  })

  it('fails when hipcc is missing after install', async () => {
    fsMock.existsSync.mockReturnValue(false)
    await expect(installMultiArch(inputs, 'ubuntu2404', apt)).rejects.toThrow(
      /bin\/hipcc does not exist/
    )
  })

  describe('with a cache', () => {
    const downloads = downloadDir()
    const paths = [`${downloads}/*.deb`]
    const key = packageKey('ubuntu2404', 'apt', '10.1.0', [
      'amdrocm-core-dev10.1-gfx1200'
    ])
    const order = (mock: { mock: { invocationCallOrder: number[] } }): number =>
      mock.mock.invocationCallOrder[0] ?? 0
    const execOrder = (match: (args: string[]) => boolean): number[] =>
      execMock.exec.mock.calls.flatMap(([, args], i) =>
        match(args ?? [])
          ? [execMock.exec.mock.invocationCallOrder[i] ?? 0]
          : []
      )
    const isInstall = (args: string[]): boolean =>
      args.some((a) => a.startsWith('Dir::Cache::Archives='))
    const isChown = (args: string[]): boolean => args[0] === 'chown'

    beforeEach(() => {
      fsMock.rmSync.mockReset()
      fsMock.readdirSync.mockReturnValue(['amdrocm-core_10.1.0-3_amd64.deb'])
    })

    it('on a miss, restores, installs, then saves the .debs', async () => {
      const cache = fakeCache()
      const result = await installMultiArch(inputs, 'ubuntu2404', apt, cache)
      expect(result).toEqual({
        root: '/opt/rocm/core-10.1',
        source: 'download'
      })
      expect(cache.restore).toHaveBeenCalledWith(paths, key)
      expect(cache.save).toHaveBeenCalledWith(paths, key)

      const [install] = execOrder(isInstall)
      const [chown] = execOrder(isChown).slice(-1)
      const lastRm = fsMock.rmSync.mock.invocationCallOrder.at(-1) ?? 0
      expect(order(cache.restore)).toBeLessThan(install ?? 0)
      // Saved once the runner user owns the files, before they are removed.
      expect(order(cache.save)).toBeGreaterThan(chown ?? 0)
      expect(order(cache.save)).toBeLessThan(lastRm)
    })

    it('on a hit, still installs, from the restored .debs, and does not save', async () => {
      const cache = fakeCache({ hit: true })
      const result = await installMultiArch(inputs, 'ubuntu2404', apt, cache)
      expect(result).toEqual({ root: '/opt/rocm/core-10.1', source: 'cache' })
      expect(execOrder(isInstall)).toHaveLength(1)
      expect(cache.save).not.toHaveBeenCalled()
    })

    it('saves nothing when nothing was downloaded', async () => {
      fsMock.readdirSync.mockReturnValue(['lock', 'partial'])
      const cache = fakeCache()
      await installMultiArch(inputs, 'ubuntu2404', apt, cache)
      expect(cache.save).not.toHaveBeenCalled()
    })

    it('saves nothing when the install fails', async () => {
      execMock.exec.mockImplementation(async (_cmd, args = []) => {
        if (isInstall(args)) throw new Error('apt-get failed')
        return 0
      })
      const cache = fakeCache()
      await expect(
        installMultiArch(inputs, 'ubuntu2404', apt, cache)
      ).rejects.toThrow('apt-get failed')
      expect(cache.save).not.toHaveBeenCalled()
    })

    it('saves nothing when hipcc is missing afterwards', async () => {
      fsMock.existsSync.mockReturnValue(false)
      const cache = fakeCache()
      await expect(
        installMultiArch(inputs, 'ubuntu2404', apt, cache)
      ).rejects.toThrow(/hipcc does not exist/)
      expect(cache.save).not.toHaveBeenCalled()
    })

    it('saves nothing when the files cannot be taken back', async () => {
      execMock.exec.mockImplementation(async (_cmd, args = []) => {
        if (isChown(args)) throw new Error('chown failed')
        return 0
      })
      const cache = fakeCache()
      await installMultiArch(inputs, 'ubuntu2404', apt, cache)
      expect(cache.save).not.toHaveBeenCalled()
      expect(core.warning).toHaveBeenCalledWith(
        expect.stringContaining('chown failed')
      )
    })

    it('never touches a disabled cache', async () => {
      const cache = { ...fakeCache({ hit: true }), enabled: false }
      await installMultiArch(inputs, 'ubuntu2404', apt, cache)
      expect(cache.restore).not.toHaveBeenCalled()
      expect(cache.save).not.toHaveBeenCalled()
    })

    it('keys on the resolved package list', async () => {
      const cache = fakeCache()
      await installMultiArch(
        { ...inputs, gfx: ['gfx1200', 'gfx1100'] },
        'ubuntu2404',
        apt,
        cache
      )
      const used = cache.restore.mock.calls[0]?.[1]
      expect(used).not.toBe(key)
      expect(used).toBe(
        packageKey(
          'ubuntu2404',
          'apt',
          '10.1.0',
          packageNames('10.1.0', ['gfx1200', 'gfx1100'], ['dev'], 'apt')
        )
      )
    })
  })

  describe('the download directory', () => {
    const downloads = downloadDir()
    const execCalls = (): string[][] =>
      execMock.exec.mock.calls.map(([cmd, args]) => [cmd, ...(args ?? [])])
    const chown = ['sudo', 'chown', '-R', '1001:1001', downloads]

    beforeEach(() => {
      fsMock.rmSync.mockReset()
    })

    it('starts empty and is removed afterwards', async () => {
      await installMultiArch(inputs, 'ubuntu2404', apt)
      expect(fsMock.rmSync).toHaveBeenCalledTimes(2)
      expect(fsMock.rmSync).toHaveBeenCalledWith(downloads, {
        recursive: true,
        force: true
      })
      const [firstRm] = fsMock.rmSync.mock.invocationCallOrder
      const [mkdir] = fsMock.mkdirSync.mock.invocationCallOrder.slice(-1)
      expect(firstRm).toBeLessThan(mkdir ?? 0)
    })

    it('is handed back and removed when the install fails', async () => {
      execMock.exec.mockImplementation(async (_cmd, args = []) => {
        if (args.some((a) => a.startsWith('Dir::Cache::Archives=')))
          throw new Error('apt-get failed')
        return 0
      })
      await expect(installMultiArch(inputs, 'ubuntu2404', apt)).rejects.toThrow(
        'apt-get failed'
      )
      expect(execCalls().at(-1)).toEqual(chown)
      expect(fsMock.rmSync).toHaveBeenCalledTimes(2)
    })

    it('takes back a directory root left behind before emptying it', async () => {
      fsMock.rmSync.mockImplementationOnce(() => {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      })
      await installMultiArch(inputs, 'ubuntu2404', apt)
      const calls = execCalls()
      const install = calls.findIndex((c) =>
        c.some((a) => a.startsWith('Dir::Cache::Archives='))
      )
      const chowns = calls.flatMap((c, i) =>
        JSON.stringify(c) === JSON.stringify(chown) ? [i] : []
      )
      // Once before the install so the old directory can go, once after.
      expect(chowns).toHaveLength(2)
      expect(chowns[0]).toBeLessThan(install)
      expect(chowns[1]).toBeGreaterThan(install)
      expect(fsMock.rmSync).toHaveBeenCalledTimes(3)
    })

    it('only warns when it cannot be removed', async () => {
      execMock.exec.mockImplementation(async (cmd, args = []) => {
        if (cmd === 'sudo' && args[0] === 'chown')
          throw new Error('chown failed')
        return 0
      })
      const result = await installMultiArch(inputs, 'ubuntu2404', apt)
      expect(result.source).toBe('download')
      expect(core.warning).toHaveBeenCalledWith(
        expect.stringContaining('chown failed')
      )
    })
  })

  describe('on a runner where ROCm is already installed', () => {
    /** What dpkg-query reports for ${Status}\t${Version}, per package. */
    let installed: Record<string, string>

    beforeEach(() => {
      installed = { 'amdrocm-core-dev10.1-gfx1200': '10.1.0-3' }
      execMock.getExecOutput.mockImplementation(async (cmd, args = []) => {
        if (cmd !== 'dpkg-query') return { exitCode: 0, stdout: keyListing }
        const pkg = args[args.length - 1] ?? ''
        const version = installed[pkg]
        return version
          ? { exitCode: 0, stdout: `install ok installed\t${version}` }
          : { exitCode: 1, stdout: '' }
      })
    })

    it('reuses it without touching apt, the key or the repo', async () => {
      await expect(
        installMultiArch(inputs, 'ubuntu2404', apt)
      ).resolves.toEqual({ root: '/opt/rocm/core-10.1', source: 'reused' })
      expect(execMock.exec).not.toHaveBeenCalled()
      expect(tc.downloadTool).not.toHaveBeenCalled()
      expect(fsMock.writeFileSync).not.toHaveBeenCalled()
    })

    it('ignores the epoch in the installed version', async () => {
      installed['amdrocm-core-dev10.1-gfx1200'] = '1:10.1.0-3'
      const result = await installMultiArch(inputs, 'ubuntu2404', apt)
      expect(result.source).toBe('reused')
    })

    it('installs when the installed patch version differs', async () => {
      // Same package name (MAJOR.MINOR only), different release.
      installed['amdrocm-core-dev10.1-gfx1200'] = '10.1.1-1'
      const result = await installMultiArch(inputs, 'ubuntu2404', apt)
      expect(result.source).toBe('download')
      expect(execMock.exec).toHaveBeenCalled()
    })

    it('logs why it does not reuse an install', async () => {
      installed['amdrocm-core-dev10.1-gfx1200'] = '10.1.1-1'
      const log = new InstallLog()
      await installMultiArch(inputs, 'ubuntu2404', apt, fakeCache(), log)
      const reason =
        'Not reusing: amdrocm-core-dev10.1-gfx1200 is at 10.1.1, need 10.1.0'
      expect(core.debug).toHaveBeenCalledWith(reason)
      expect(log.tail()).toContain(`[debug] ${reason}`)
    })

    it('installs when a requested package is missing', async () => {
      const result = await installMultiArch(
        { ...inputs, gfx: ['gfx1100', 'gfx1200'] },
        'ubuntu2404',
        apt
      )
      expect(result.source).toBe('download')
      expect(execMock.exec).toHaveBeenCalledWith(
        'sudo',
        expect.arrayContaining(['amdrocm-core-dev10.1-gfx1100']),
        expect.anything()
      )
    })

    it('installs when hipcc is gone', async () => {
      fsMock.existsSync.mockImplementation(
        (p) => p !== '/opt/rocm/core-10.1/bin/hipcc'
      )
      await expect(installMultiArch(inputs, 'ubuntu2404', apt)).rejects.toThrow(
        /hipcc does not exist/
      )
      expect(execMock.exec).toHaveBeenCalled()
    })
  })

  it('stops on a failing apt command', async () => {
    execMock.exec.mockRejectedValueOnce(new Error('sudo failed'))
    await expect(installMultiArch(inputs, 'ubuntu2404', apt)).rejects.toThrow(
      /sudo failed/
    )
  })

  it('writes groups, commands, output and the key check to the log', async () => {
    execMock.exec.mockImplementation(async (_cmd, args = [], opts) => {
      opts?.listeners?.stdout?.(Buffer.from(`output of ${args.at(-1)}\n`))
      return 0
    })
    const log = new InstallLog(1000)
    await installMultiArch(inputs, 'ubuntu2404', apt, fakeCache(), log)
    const lines = log.tail()

    const at = (pattern: RegExp): number => {
      const i = lines.findIndex((l) => pattern.test(l))
      expect(i).toBeGreaterThanOrEqual(0)
      return i
    }
    const repo = at(/^==== Configure the AMD ROCm apt repository \(/)
    const key = at(/^Key fingerprints: D0F004A0.* expected D0F004A0/)
    const install = at(/^==== Install amdrocm-core-dev10\.1-gfx1200 \(/)
    const command = at(
      /^\[command\]sudo env DEBIAN_FRONTEND=noninteractive apt-get .*install .*amdrocm-core-dev10\.1-gfx1200$/
    )
    expect(lines[command + 1]).toBe('output of amdrocm-core-dev10.1-gfx1200')
    expect(repo).toBeLessThan(key)
    expect(key).toBeLessThan(install)
    expect(install).toBeLessThan(command)
    // The step log shows the command, not its output.
    expect(core.info).toHaveBeenCalledWith(lines[command])
    expect(core.info).not.toHaveBeenCalledWith(lines[command + 1])
  })

  it('names the apt-get command, not sudo, when it fails', async () => {
    execMock.exec.mockImplementation(async (_cmd, args = []) =>
      args.includes('install') && args.includes('-y') ? 100 : 0
    )
    const log = new InstallLog()
    await expect(
      installMultiArch(inputs, 'ubuntu2404', apt, fakeCache(), log)
    ).rejects.toThrow(
      /^apt-get .*install -y --no-install-recommends amdrocm-core-dev10\.1-gfx1200 failed with exit code 100$/
    )
    expect(log.tail()).toContain('[exit code 100]')
  })
})
