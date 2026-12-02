import { jest } from '@jest/globals'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

const core = { warning: jest.fn() }
jest.unstable_mockModule('@actions/core', () => core)

const { InstallLog, TAIL_LINES, logPath, noLog } = await import('../src/log.js')

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-rocm-log-'))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('logPath', () => {
  const saved = process.env['RUNNER_TEMP']
  afterEach(() => {
    if (saved === undefined) delete process.env['RUNNER_TEMP']
    else process.env['RUNNER_TEMP'] = saved
  })

  it('puts the log in RUNNER_TEMP, named by the suffix', () => {
    process.env['RUNNER_TEMP'] = '/runner/_temp'
    expect(logPath('log.txt')).toBe(
      path.join('/runner/_temp', 'setup-rocm-log.txt')
    )
  })

  it('falls back to the system temp directory', () => {
    delete process.env['RUNNER_TEMP']
    expect(logPath('x.txt')).toBe(path.join(os.tmpdir(), 'setup-rocm-x.txt'))
  })
})

describe('InstallLog', () => {
  it('writes chunks, lines and sections to the file in order', () => {
    const file = path.join(dir, 'log.txt')
    const log = new InstallLog().open(file)
    log.section('Install')
    log.line('[command] apt-get install -y foo')
    log.chunk('Reading package')
    log.chunk(' lists...\nDone\n')
    log.close()

    const text = fs.readFileSync(file, 'utf8')
    expect(text).toMatch(
      /^==== Install \(\d{4}-\d\d-\d\dT[^)]+\) ====\n\[command\] apt-get install -y foo\nReading package lists\.\.\.\nDone\n$/
    )
    expect(log.path).toBe(file)
  })

  it('truncates an existing log', () => {
    const file = path.join(dir, 'log.txt')
    fs.writeFileSync(file, 'old run\n')
    const log = new InstallLog().open(file)
    log.line('new run')
    log.close()
    expect(fs.readFileSync(file, 'utf8')).toBe('new run\n')
  })

  it('joins lines split across chunks and handles CRLF in the tail', () => {
    const log = noLog()
    log.chunk('first li')
    log.chunk('ne\r\nsecond\r')
    log.chunk('\nthird')
    expect(log.tail()).toEqual(['first line', 'second', 'third'])
  })

  it('starts a new line when a line follows an unfinished chunk', () => {
    const file = path.join(dir, 'log.txt')
    const log = new InstallLog().open(file)
    log.chunk('no newline')
    log.line('next')
    log.close()
    expect(fs.readFileSync(file, 'utf8')).toBe('no newline\nnext\n')
    expect(log.tail()).toEqual(['no newline', 'next'])
  })

  it('keeps only the last lines in memory', () => {
    const log = new InstallLog(3)
    for (let i = 1; i <= 5; i++) log.line(`line ${i}`)
    expect(log.tail()).toEqual(['line 3', 'line 4', 'line 5'])
    expect(log.tail(2)).toEqual(['line 4', 'line 5'])
  })

  it(`keeps ${TAIL_LINES} lines by default`, () => {
    const log = noLog()
    for (let i = 0; i < TAIL_LINES + 10; i++) log.line(String(i))
    expect(log.tail()).toHaveLength(TAIL_LINES)
    expect(log.tail()[0]).toBe('10')
  })

  it('warns once and keeps the tail when the file cannot be opened', () => {
    const blocker = path.join(dir, 'a-file')
    fs.writeFileSync(blocker, '')
    const log = new InstallLog().open(path.join(blocker, 'log.txt'))
    log.line('still kept')
    log.close()

    expect(log.path).toBeUndefined()
    expect(log.tail()).toEqual(['still kept'])
    expect(core.warning).toHaveBeenCalledTimes(1)
    expect(core.warning).toHaveBeenCalledWith(
      expect.stringMatching(/^Could not open .*log\.txt for the install log/)
    )
  })

  it('counts lines and returns those logged after a mark', () => {
    const log = new InstallLog(3)
    log.line('plan 1')
    log.line('plan 2')
    const mark = log.lineCount
    expect(log.linesSince(mark)).toEqual([])
    for (let i = 1; i <= 4; i++) log.line(`step ${i}`)
    log.chunk('unfinished')
    expect(log.lineCount).toBe(6)
    expect(log.linesSince(mark)).toEqual(['step 3', 'step 4', 'unfinished'])
    expect(log.linesSince(mark, 2)).toEqual(['step 4', 'unfinished'])
    expect(log.linesSince(5)).toEqual(['step 4', 'unfinished'])
  })

  it('writes nothing and keeps a tail when never opened', () => {
    const log = noLog()
    log.line('x')
    log.close()
    expect(log.path).toBeUndefined()
    expect(log.tail()).toEqual(['x'])
    expect(core.warning).not.toHaveBeenCalled()
  })
})
