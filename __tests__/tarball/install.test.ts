import { jest } from '@jest/globals'
import * as path from 'node:path'
import { actionsCacheModule, fakeCache } from '../helpers/fake-cache.js'
import { fakeFetcher } from '../helpers/fake-fetcher.js'

const core = {
  debug: jest.fn(),
  isDebug: jest.fn(() => false),
  startGroup: jest.fn(),
  endGroup: jest.fn(),
  info: jest.fn(),
  warning: jest.fn()
}
const fsMock = {
  existsSync: jest.fn<(p: string) => boolean>(),
  readFileSync: jest.fn<(p: string, enc: string) => string>(),
  writeFileSync: jest.fn(),
  mkdirSync: jest.fn(),
  rmSync: jest.fn()
}
const downloadAndExtract =
  jest.fn<
    (
      url: string,
      dest: string,
      fetcher: unknown,
      archive?: string
    ) => Promise<boolean>
  >()
const extractFile =
  jest.fn<(archive: string, dest: string, fetcher: unknown) => Promise<void>>()
jest.unstable_mockModule('@actions/core', () => core)
jest.unstable_mockModule('@actions/cache', actionsCacheModule)
jest.unstable_mockModule('node:fs', () => ({ ...fsMock, default: fsMock }))
jest.unstable_mockModule('../../src/tarball/download.js', () => ({
  MARKER_FILE: '.setup-rocm',
  downloadAndExtract,
  extractFile
}))

const { archivePath, installTarball } =
  await import('../../src/tarball/install.js')
const { InstallLog } = await import('../../src/log.js')

// The Windows tests cover the same logic with path.win32; this pins POSIX.
const PREFIX = '/opt/rocm/core-10.1'
const TEMP = '/runner/_temp'
const ARCHIVE = `${TEMP}/therock-dist-linux-gfx120X-all-10.1.0.tar.gz`
const KEY = 'setup-rocm-v1-linux-gfx120X-all-10.1.0'
const target = {
  url: 'https://example.test/therock-dist-linux-gfx120X-all-10.1.0.tar.gz',
  prefix: PREFIX,
  hipcc: `${PREFIX}/bin/hipcc`,
  stamp: 'gfx120X-all 10.1.0',
  cacheKey: KEY,
  join: path.posix.join
}

/** hipcc appears once something has been extracted into the prefix. */
function extractionCreatesHipcc(): void {
  let extracted = false
  fsMock.existsSync.mockImplementation((p) => extracted && p === target.hipcc)
  downloadAndExtract.mockImplementation(async (...args) => {
    extracted = true
    return args[3] !== undefined
  })
  extractFile.mockImplementation(async () => {
    extracted = true
  })
}

beforeEach(() => {
  process.env['RUNNER_TEMP'] = TEMP
  fsMock.existsSync.mockReset()
  fsMock.readFileSync.mockReset()
  downloadAndExtract.mockReset()
  extractFile.mockReset()
})

describe('archivePath', () => {
  it('keeps the tarball in RUNNER_TEMP under its own name', () => {
    expect(archivePath(target)).toBe(ARCHIVE)
  })

  it('uses the platform join', () => {
    process.env['RUNNER_TEMP'] = 'D:\\a\\_temp'
    expect(
      archivePath({
        url: 'https://x/therock-dist-windows-gfx1151-10.1.0.tar.gz',
        join: path.win32.join
      })
    ).toBe('D:\\a\\_temp\\therock-dist-windows-gfx1151-10.1.0.tar.gz')
  })
})

describe('installTarball', () => {
  it('passes the log to the download, under its own section', async () => {
    extractionCreatesHipcc()
    const { fetcher } = fakeFetcher({})
    const log = new InstallLog()
    await installTarball(target, fetcher, undefined, log)
    expect(downloadAndExtract).toHaveBeenCalledWith(
      target.url,
      PREFIX,
      fetcher,
      undefined,
      log
    )
    expect(core.startGroup).toHaveBeenCalledWith(
      `Download and extract ${target.url}`
    )
    expect(log.tail()).toEqual([
      `[debug] Not reusing: ${PREFIX}/bin/hipcc does not exist`,
      expect.stringMatching(
        /^==== Download and extract https:\/\/example\.test\/.*\.tar\.gz \(/
      )
    ])
  })

  it('logs a reused install', async () => {
    fsMock.existsSync.mockReturnValue(true)
    fsMock.readFileSync.mockReturnValue('gfx120X-all 10.1.0\n')
    const log = new InstallLog()
    const { fetcher } = fakeFetcher({})
    await expect(installTarball(target, fetcher, undefined, log)).resolves.toBe(
      'reused'
    )
    expect(log.tail()).toEqual([
      `ROCm gfx120X-all 10.1.0 is already installed in ${PREFIX}`
    ])
  })

  it('downloads into the prefix and writes the marker next to it', async () => {
    extractionCreatesHipcc()
    const { fetcher } = fakeFetcher({})
    await expect(installTarball(target, fetcher)).resolves.toBe('download')
    expect(downloadAndExtract).toHaveBeenCalledWith(
      target.url,
      PREFIX,
      fetcher,
      undefined,
      undefined
    )
    expect(fsMock.mkdirSync).toHaveBeenCalledWith(PREFIX, { recursive: true })
    expect(fsMock.writeFileSync).toHaveBeenCalledWith(
      `${PREFIX}/.setup-rocm`,
      'gfx120X-all 10.1.0\n'
    )
    // Without a cache there is no archive to clean up.
    expect(fsMock.rmSync).not.toHaveBeenCalled()
  })

  it('keeps an install with the same stamp and reports it as a hit', async () => {
    fsMock.existsSync.mockReturnValue(true)
    fsMock.readFileSync.mockReturnValue('gfx120X-all 10.1.0\n')
    const cache = fakeCache({ hit: true })
    const { fetcher } = fakeFetcher({})
    await expect(installTarball(target, fetcher, cache)).resolves.toBe('reused')
    expect(downloadAndExtract).not.toHaveBeenCalled()
    expect(cache.restore).not.toHaveBeenCalled()
    expect(fsMock.rmSync).not.toHaveBeenCalled()
  })

  it('replaces an install with a different stamp', async () => {
    fsMock.existsSync.mockReturnValue(true)
    fsMock.readFileSync.mockReturnValue('gfx110X-all 10.1.0\n')
    downloadAndExtract.mockResolvedValue(false)
    const { fetcher } = fakeFetcher({})
    await installTarball(target, fetcher)
    expect(fsMock.rmSync).toHaveBeenCalledWith(PREFIX, {
      recursive: true,
      force: true
    })
    expect(downloadAndExtract).toHaveBeenCalledTimes(1)
  })

  it('fails when hipcc is missing after extraction', async () => {
    fsMock.existsSync.mockReturnValue(false)
    downloadAndExtract.mockResolvedValue(false)
    const { fetcher } = fakeFetcher({})
    await expect(installTarball(target, fetcher)).rejects.toThrow(
      /\/opt\/rocm\/core-10\.1\/bin\/hipcc does not exist/
    )
    expect(fsMock.writeFileSync).not.toHaveBeenCalled()
  })

  describe('with a cache', () => {
    it('extracts a cached tarball and never downloads', async () => {
      extractionCreatesHipcc()
      const cache = fakeCache({ hit: true })
      const { fetcher } = fakeFetcher({})
      await expect(installTarball(target, fetcher, cache)).resolves.toBe(
        'cache'
      )
      expect(cache.restore).toHaveBeenCalledWith([ARCHIVE], KEY)
      expect(extractFile).toHaveBeenCalledWith(
        ARCHIVE,
        PREFIX,
        fetcher,
        undefined
      )
      expect(downloadAndExtract).not.toHaveBeenCalled()
      expect(cache.save).not.toHaveBeenCalled()
      expect(fsMock.writeFileSync).toHaveBeenCalledWith(
        `${PREFIX}/.setup-rocm`,
        'gfx120X-all 10.1.0\n'
      )
      expect(fsMock.rmSync).toHaveBeenCalledWith(ARCHIVE, { force: true })
    })

    it('on a miss, downloads with a copy, saves it, then removes it', async () => {
      extractionCreatesHipcc()
      const cache = fakeCache()
      const { fetcher } = fakeFetcher({})
      await expect(installTarball(target, fetcher, cache)).resolves.toBe(
        'download'
      )
      expect(downloadAndExtract).toHaveBeenCalledWith(
        target.url,
        PREFIX,
        fetcher,
        ARCHIVE,
        undefined
      )
      expect(cache.save).toHaveBeenCalledWith([ARCHIVE], KEY)
      expect(fsMock.rmSync).toHaveBeenLastCalledWith(ARCHIVE, { force: true })
    })

    it('saves only after the install is verified', async () => {
      fsMock.existsSync.mockReturnValue(false)
      downloadAndExtract.mockResolvedValue(true)
      const cache = fakeCache()
      const { fetcher } = fakeFetcher({})
      await expect(installTarball(target, fetcher, cache)).rejects.toThrow(
        /does not exist/
      )
      expect(cache.save).not.toHaveBeenCalled()
      expect(fsMock.rmSync).toHaveBeenCalledWith(ARCHIVE, { force: true })
    })

    it('does not save when the copy could not be written', async () => {
      fsMock.existsSync.mockImplementation((p) => p === target.hipcc)
      downloadAndExtract.mockResolvedValue(false)
      const cache = fakeCache()
      const { fetcher } = fakeFetcher({})
      await expect(installTarball(target, fetcher, cache)).resolves.toBe(
        'download'
      )
      expect(cache.save).not.toHaveBeenCalled()
    })

    it('downloads instead when the cached tarball does not extract', async () => {
      extractionCreatesHipcc()
      extractFile.mockRejectedValueOnce(new Error('tar exited with code 2'))
      const cache = fakeCache({ hit: true })
      const { fetcher } = fakeFetcher({})
      await expect(installTarball(target, fetcher, cache)).resolves.toBe(
        'download'
      )
      expect(core.warning).toHaveBeenCalledWith(
        expect.stringContaining('tar exited with code 2')
      )
      expect(downloadAndExtract).toHaveBeenCalledWith(
        target.url,
        PREFIX,
        fetcher,
        ARCHIVE,
        undefined
      )
      expect(cache.save).toHaveBeenCalledWith([ARCHIVE], KEY)
    })

    it('does not touch a disabled cache', async () => {
      extractionCreatesHipcc()
      const cache = { ...fakeCache({ hit: true }), enabled: false }
      const { fetcher } = fakeFetcher({})
      await expect(installTarball(target, fetcher, cache)).resolves.toBe(
        'download'
      )
      expect(cache.restore).not.toHaveBeenCalled()
      expect(cache.save).not.toHaveBeenCalled()
      expect(downloadAndExtract).toHaveBeenCalledWith(
        target.url,
        PREFIX,
        fetcher,
        undefined,
        undefined
      )
    })
  })
})
