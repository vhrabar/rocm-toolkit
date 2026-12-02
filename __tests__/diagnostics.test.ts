import { jest } from '@jest/globals'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

const execMock = {
  getExecOutput:
    jest.fn<
      (
        cmd: string,
        args?: string[],
        opts?: unknown
      ) => Promise<{ exitCode: number; stdout: string }>
    >()
}
const ioMock = {
  which: jest.fn<(tool: string, check?: boolean) => Promise<string>>()
}
jest.unstable_mockModule('@actions/exec', () => execMock)
jest.unstable_mockModule('@actions/io', () => ioMock)

const { SYSTEM_LOG_LINES, markSystemLogs, systemLogPaths, systemLogTails } =
  await import('../src/diagnostics.js')

const linux = {
  os: 'linux' as const,
  arch: 'x64',
  distro: 'ubuntu2404',
  packageManager: 'apt' as const
}

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-rocm-diag-'))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('systemLogPaths', () => {
  it('reads term.log for apt, both dnf logs for dnf', () => {
    expect(systemLogPaths(linux)).toEqual(['/var/log/apt/term.log'])
    expect(
      systemLogPaths({ ...linux, distro: 'rhel9', packageManager: 'dnf' })
    ).toEqual(['/var/log/dnf5.log', '/var/log/dnf.log'])
  })

  it('reads nothing for zypper, the tarball and Windows', () => {
    expect(
      systemLogPaths({ ...linux, distro: 'sles15', packageManager: 'zypper' })
    ).toEqual([])
    expect(
      systemLogPaths({
        os: 'linux',
        arch: 'x64',
        distro: '',
        noPackageRepo: 'x'
      })
    ).toEqual([])
    expect(systemLogPaths({ os: 'windows', arch: 'x64', distro: '' })).toEqual(
      []
    )
  })
})

describe('markSystemLogs', () => {
  it('marks every log for the platform, missing ones at 0', () => {
    const marks = markSystemLogs(linux)
    expect(marks).toHaveLength(1)
    expect(marks[0]?.path).toBe('/var/log/apt/term.log')
    expect(marks[0]?.size).toBeGreaterThanOrEqual(0)
  })
})

describe('systemLogTails', () => {
  it('returns only what the log gained since the mark', async () => {
    const file = path.join(dir, 'term.log')
    fs.writeFileSync(file, 'from the image build\n')
    const mark = { path: file, size: fs.statSync(file).size }
    fs.appendFileSync(file, 'Setting up foo\n\ndpkg: error processing bar\n')
    await expect(systemLogTails([mark])).resolves.toEqual([
      { path: file, lines: ['Setting up foo', 'dpkg: error processing bar'] }
    ])
  })

  it(`keeps the last ${SYSTEM_LOG_LINES} lines`, async () => {
    const file = path.join(dir, 'dnf.log')
    fs.writeFileSync(
      file,
      Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n')
    )
    const [tail] = await systemLogTails([{ path: file, size: 0 }])
    expect(tail?.lines).toHaveLength(SYSTEM_LOG_LINES)
    expect(tail?.lines.at(-1)).toBe('line 99')
  })

  it('reads all of a log that shrank (rotated) during the run', async () => {
    const file = path.join(dir, 'dnf.log')
    fs.writeFileSync(file, 'new file\n')
    await expect(
      systemLogTails([{ path: file, size: 1_000_000 }])
    ).resolves.toEqual([{ path: file, lines: ['new file'] }])
  })

  it('leaves out missing and unchanged logs', async () => {
    const file = path.join(dir, 'term.log')
    fs.writeFileSync(file, 'old\n')
    await expect(
      systemLogTails([
        { path: path.join(dir, 'missing.log'), size: 0 },
        { path: file, size: fs.statSync(file).size }
      ])
    ).resolves.toEqual([])
  })

  const notRoot = process.getuid?.() !== 0 ? it : it.skip
  notRoot('reads an unreadable log through sudo -n, quietly', async () => {
    const file = path.join(dir, 'term.log')
    fs.writeFileSync(file, 'old\nnew line\n')
    fs.chmodSync(file, 0o000)
    ioMock.which.mockResolvedValue('/usr/bin/sudo')
    execMock.getExecOutput.mockResolvedValue({
      exitCode: 0,
      stdout: 'new line\n'
    })
    await expect(systemLogTails([{ path: file, size: 4 }])).resolves.toEqual([
      { path: file, lines: ['new line'] }
    ])
    expect(execMock.getExecOutput).toHaveBeenCalledWith(
      'sudo',
      ['-n', 'tail', '-c', '+5', file],
      { silent: true, ignoreReturnCode: true }
    )
  })

  notRoot('leaves out an unreadable log when sudo fails', async () => {
    const file = path.join(dir, 'term.log')
    fs.writeFileSync(file, 'x\n')
    fs.chmodSync(file, 0o000)
    ioMock.which.mockResolvedValue('/usr/bin/sudo')
    execMock.getExecOutput.mockResolvedValue({ exitCode: 1, stdout: '' })
    await expect(systemLogTails([{ path: file, size: 0 }])).resolves.toEqual([])
  })

  notRoot('never throws, even when sudo cannot be looked up', async () => {
    const file = path.join(dir, 'term.log')
    fs.writeFileSync(file, 'x\n')
    fs.chmodSync(file, 0o000)
    ioMock.which.mockRejectedValue(new Error('boom'))
    await expect(systemLogTails([{ path: file, size: 0 }])).resolves.toEqual([])
  })
})
