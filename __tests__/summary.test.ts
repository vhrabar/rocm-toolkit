import { jest } from '@jest/globals'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

interface Summary {
  addRaw: jest.Mock<(text: string) => Summary>
  write: jest.Mock<() => Promise<Summary>>
}
const summary: Summary = {
  addRaw: jest.fn<(text: string) => Summary>(() => summary),
  write: jest.fn<() => Promise<Summary>>(async () => summary)
}
const core = { summary, warning: jest.fn() }
jest.unstable_mockModule('@actions/core', () => core)

const { formatDuration, planRow, prefixSize, renderSummary, writeSummary } =
  await import('../src/summary.js')

const plan = [
  'ROCm:     10.1.0 (multiarch flow)',
  'Platform: linux x64, ubuntu2404 (apt)',
  'Repo:     https://stable.repo.amd.com/rocm/core/packages/ubuntu2404',
  'Packages: amdrocm-core-dev10.1-gfx1200',
  'Cache:    disabled (use-cache: false)'
]

describe('renderSummary', () => {
  it('renders a successful install as one table', () => {
    expect(
      renderSummary({
        version: '10.1.0',
        plan,
        result: {
          root: '/opt/rocm/core-10.1',
          source: 'download',
          diskUsed: 3.5 * 2 ** 30
        },
        durationMs: 83_400,
        logFile: '/runner/_temp/setup-rocm-log.txt'
      })
    ).toBe(
      [
        '### ✅ ROCm 10.1.0 installed',
        '',
        '| | |',
        '|---|---|',
        '| ROCm | 10.1.0 (multiarch flow) |',
        '| Platform | linux x64, ubuntu2404 (apt) |',
        '| Repo | https://stable.repo.amd.com/rocm/core/packages/ubuntu2404 |',
        '| Packages | amdrocm-core-dev10.1-gfx1200 |',
        '| Cache | disabled (use-cache: false) |',
        '| Installed in | <code>/opt/rocm/core-10.1</code> |',
        '| Cache hit | false (downloaded from AMD) |',
        '| Disk used | 3.5 GiB |',
        '| Duration | 1 min 23 s |',
        '| Install log | <code>/runner/_temp/setup-rocm-log.txt</code> |',
        ''
      ].join('\n')
    )
  })

  it.each([
    ['cache' as const, 'true (restored from the Actions cache)'],
    ['reused' as const, 'true (already installed on the runner)']
  ])('says where a %s install came from', (source, text) => {
    expect(
      renderSummary({
        version: '10.1.0',
        plan,
        result: { root: '/opt/rocm/core-10.1', source },
        durationMs: 1000
      })
    ).toContain(`| Cache hit | ${text} |\n| Disk used | unknown |`)
  })

  it('renders a failure with the error and no result rows', () => {
    const text = renderSummary({
      version: '10.1.0',
      plan,
      durationMs: 5_000,
      error: 'apt-get failed\n\nInstall context:\n```nested```'
    })
    expect(text).toMatch(/^### ❌ ROCm 10\.1\.0 install failed\n/)
    expect(text).not.toMatch(/Installed in|Cache hit|Disk used|Install log/)
    expect(text).toContain('| Duration | 5 s |')
    expect(text).toMatch(
      /<details><summary>Error<\/summary>\n\n```\napt-get failed\n\nInstall context:\n'''nested'''\n```\n\n<\/details>\n$/
    )
  })

  it('escapes pipes and HTML in cells', () => {
    const text = renderSummary({
      version: '10.1.0',
      plan: ['Packages: a|b'],
      result: { root: '/opt/<x>&', source: 'download' },
      durationMs: 0
    })
    expect(text).toContain('| Packages | a\\|b |')
    expect(text).toContain('<code>/opt/&lt;x>&amp;</code>')
  })
})

describe('planRow', () => {
  it.each([
    ['Repo:     https://x/y', ['Repo', 'https://x/y']],
    ['Installer from: https://x/', ['Installer from', 'https://x/']],
    ['no colon', ['', 'no colon']]
  ])('%j', (line, row) => {
    expect(planRow(line)).toEqual(row)
  })
})

describe('formatDuration', () => {
  it.each([
    [0, '0 s'],
    [59_400, '59 s'],
    [60_000, '1 min 0 s'],
    [3_725_000, '62 min 5 s']
  ])('%i ms -> %s', (ms, text) => {
    expect(formatDuration(ms)).toBe(text)
  })
})

describe('prefixSize', () => {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-rocm-size-'))
  })
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('adds up files in nested directories without following symlinks', () => {
    fs.mkdirSync(path.join(dir, 'lib', 'llvm'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'bin-hipcc'), Buffer.alloc(100))
    fs.writeFileSync(path.join(dir, 'lib', 'llvm', 'a.so'), Buffer.alloc(1000))
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-rocm-out-'))
    fs.writeFileSync(path.join(outside, 'big'), Buffer.alloc(50_000))
    fs.symlinkSync(outside, path.join(dir, 'link-dir'))
    fs.symlinkSync(path.join(outside, 'big'), path.join(dir, 'link-file'))
    try {
      expect(prefixSize(dir)).toBe(1100)
    } finally {
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })

  it('is undefined when the directory cannot be read', () => {
    expect(prefixSize(path.join(dir, 'missing'))).toBeUndefined()
  })
})

describe('writeSummary', () => {
  const data = {
    version: '10.1.0',
    plan,
    durationMs: 0,
    error: 'boom'
  }

  it('appends the rendered summary and writes it', async () => {
    await writeSummary(data)
    expect(summary.addRaw).toHaveBeenCalledWith(renderSummary(data))
    expect(summary.write).toHaveBeenCalledTimes(1)
    expect(core.warning).not.toHaveBeenCalled()
  })

  it('only warns when the summary cannot be written', async () => {
    summary.write.mockRejectedValueOnce(
      new Error('Unable to find environment variable for $GITHUB_STEP_SUMMARY')
    )
    await expect(writeSummary(data)).resolves.toBeUndefined()
    expect(core.warning).toHaveBeenCalledWith(
      'Could not write the job summary: Unable to find environment variable for $GITHUB_STEP_SUMMARY'
    )
  })
})
