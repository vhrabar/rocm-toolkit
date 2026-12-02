import { jest } from '@jest/globals'

interface ExecOptions {
  silent?: boolean
  ignoreReturnCode?: boolean
  listeners?: {
    stdout?: (data: Buffer) => void
    stderr?: (data: Buffer) => void
  }
}
const execMock = {
  exec: jest.fn<
    (cmd: string, args?: string[], opts?: ExecOptions) => Promise<number>
  >()
}
const ioMock = {
  which: jest.fn<(tool: string, check?: boolean) => Promise<string>>()
}
const core = { info: jest.fn(), isDebug: jest.fn(() => false) }
jest.unstable_mockModule('@actions/exec', () => execMock)
jest.unstable_mockModule('@actions/io', () => ioMock)
jest.unstable_mockModule('@actions/core', () => core)

const { asRoot, commandName, reclaim, resolveElevation } =
  await import('../../src/linux/root.js')
const { InstallLog } = await import('../../src/log.js')

const getuid = jest.spyOn(process, 'getuid')
const getgid = jest.spyOn(process, 'getgid')
afterAll(() => {
  getuid.mockRestore()
  getgid.mockRestore()
})

describe('resolveElevation / asRoot', () => {
  beforeEach(() => {
    execMock.exec.mockResolvedValue(0)
  })

  it('runs directly when already root, without looking for sudo', async () => {
    getuid.mockReturnValue(0)
    ioMock.which.mockResolvedValue('')
    await expect(resolveElevation()).resolves.toBe('direct')
    await asRoot(['apt-get', 'update'])
    expect(execMock.exec).toHaveBeenCalledWith(
      'apt-get',
      ['update'],
      expect.objectContaining({ silent: true })
    )
    expect(ioMock.which).not.toHaveBeenCalled()
  })

  it('uses sudo when not root and sudo is available', async () => {
    getuid.mockReturnValue(1001)
    ioMock.which.mockResolvedValue('/usr/bin/sudo')
    await expect(resolveElevation()).resolves.toBe('sudo')
    await asRoot(['apt-get', 'update'])
    expect(execMock.exec).toHaveBeenCalledWith(
      'sudo',
      ['apt-get', 'update'],
      expect.objectContaining({ silent: true })
    )
  })

  it('fails clearly when not root and sudo is missing', async () => {
    getuid.mockReturnValue(1001)
    ioMock.which.mockResolvedValue('')
    await expect(asRoot(['apt-get', 'update'])).rejects.toThrow(
      /needs root privileges.*sudo/
    )
    expect(execMock.exec).not.toHaveBeenCalled()
  })
})

describe('asRoot output', () => {
  const write = jest
    .spyOn(process.stdout, 'write')
    .mockImplementation(() => true)
  afterAll(() => write.mockRestore())

  beforeEach(() => {
    getuid.mockReturnValue(1001)
    ioMock.which.mockResolvedValue('/usr/bin/sudo')
    execMock.exec.mockImplementation(async (_cmd, _args, opts) => {
      opts?.listeners?.stdout?.(Buffer.from('Reading package lists...\n'))
      opts?.listeners?.stderr?.(Buffer.from('E: Unable to locate package x\n'))
      return 0
    })
  })

  it('shows the command in the step log and sends the output to the log', async () => {
    const log = new InstallLog()
    await asRoot(['apt-get', 'update'], log)
    expect(core.info).toHaveBeenCalledTimes(1)
    expect(core.info).toHaveBeenCalledWith('[command]sudo apt-get update')
    expect(log.tail()).toEqual([
      '[command]sudo apt-get update',
      'Reading package lists...',
      'E: Unable to locate package x'
    ])
    expect(write).not.toHaveBeenCalled()
  })

  it('also shows the output with step debug logging on', async () => {
    core.isDebug.mockReturnValueOnce(true)
    await asRoot(['apt-get', 'update'], new InstallLog())
    expect(write).toHaveBeenCalledWith(
      Buffer.from('Reading package lists...\n')
    )
    expect(write).toHaveBeenCalledWith(
      Buffer.from('E: Unable to locate package x\n')
    )
  })

  it('names the command, not sudo, when it fails', async () => {
    execMock.exec.mockResolvedValueOnce(100)
    const log = new InstallLog()
    await expect(
      asRoot(
        ['env', 'DEBIAN_FRONTEND=noninteractive', 'apt-get', 'install', 'x'],
        log
      )
    ).rejects.toThrow(/^apt-get install x failed with exit code 100$/)
    expect(log.tail().at(-1)).toBe('[exit code 100]')
  })

  it('runs without a log', async () => {
    await expect(asRoot(['true'])).resolves.toBeUndefined()
  })
})

describe('commandName', () => {
  it.each([
    [['apt-get', 'update'], 'apt-get update'],
    [['env', 'A=1', 'B=2', 'apt-get', 'install'], 'apt-get install'],
    [['dnf', '-y', '--setopt=x=y', 'install'], 'dnf -y --setopt=x=y install']
  ])('%j -> %s', (args, name) => {
    expect(commandName(args)).toBe(name)
  })
})

describe('reclaim', () => {
  beforeEach(() => {
    execMock.exec.mockResolvedValue(0)
    ioMock.which.mockResolvedValue('/usr/bin/sudo')
  })

  it('chowns the directory back to the runner user, logging it', async () => {
    getuid.mockReturnValue(1001)
    getgid.mockReturnValue(127)
    const log = new InstallLog()
    await reclaim('/tmp/pkgs', log)
    expect(execMock.exec).toHaveBeenCalledWith(
      'sudo',
      ['chown', '-R', '1001:127', '/tmp/pkgs'],
      expect.anything()
    )
    expect(log.tail()).toEqual(['[command]sudo chown -R 1001:127 /tmp/pkgs'])
  })

  it('does nothing as root', async () => {
    getuid.mockReturnValue(0)
    await reclaim('/tmp/pkgs')
    expect(execMock.exec).not.toHaveBeenCalled()
  })
})
