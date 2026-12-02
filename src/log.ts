import * as core from '@actions/core'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

/** Lines kept in memory for the failure message. */
export const TAIL_LINES = 200

/** Where the install log goes: RUNNER_TEMP, so the runner cleans it up. */
export function logPath(suffix: string): string {
  return path.join(
    process.env['RUNNER_TEMP'] ?? os.tmpdir(),
    `setup-rocm-${suffix}`
  )
}

/**
 * The full output of an install: commands, package manager and download
 * output. Written to a file for the `log-file` output, with the last lines
 * kept in memory so a failure message never re-reads a large file.
 *
 * The log must never fail the install: if the file cannot be written, it
 * warns once and keeps only the in-memory tail.
 */
export class InstallLog {
  private fd: number | undefined
  private file: string | undefined
  private readonly lines: string[] = []
  private count = 0
  /** The last line of the previous chunk, until its newline arrives. */
  private partial = ''

  constructor(private readonly keep = TAIL_LINES) {}

  /** The log file, or undefined when it could not be opened. */
  get path(): string | undefined {
    return this.file
  }

  /** Create (or truncate) `file` and log to it from now on. */
  open(file: string): this {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      this.fd = fs.openSync(file, 'w')
      this.file = file
    } catch (error) {
      this.fail(`open ${file}`, error)
    }
    return this
  }

  /** Raw command output; may end in the middle of a line. */
  chunk(data: Buffer | string): void {
    const text = data.toString()
    this.write(text)
    const parts = (this.partial + text).split(/\r?\n/)
    this.partial = parts.pop() ?? ''
    for (const line of parts) this.remember(line)
  }

  /** One complete line. */
  line(text: string): void {
    this.chunk(`${this.flushPartial()}${text}\n`)
  }

  /** A header that separates the steps of the install. */
  section(title: string): void {
    this.line(`==== ${title} (${new Date().toISOString()}) ====`)
  }

  /** Complete lines logged so far, including those no longer in the tail. */
  get lineCount(): number {
    return this.count
  }

  /**
   * The lines logged after the first `mark` lines (a past `lineCount`),
   * at most the last `n` of them.
   */
  linesSince(mark: number, n = this.keep): string[] {
    const after = this.count - mark + (this.partial ? 1 : 0)
    return after <= 0 ? [] : this.tail(Math.min(n, after))
  }

  /** The last `n` lines logged, oldest first. */
  tail(n = this.keep): string[] {
    const all = this.partial ? [...this.lines, this.partial] : this.lines
    return all.slice(-n)
  }

  close(): void {
    if (this.fd === undefined) return
    try {
      fs.closeSync(this.fd)
    } catch {
      // Nothing left to write; the runner removes RUNNER_TEMP anyway.
    }
    this.fd = undefined
  }

  /** Start a new line if the last chunk did not end with one. */
  private flushPartial(): string {
    return this.partial ? '\n' : ''
  }

  private remember(line: string): void {
    this.lines.push(line)
    this.count++
    if (this.lines.length > this.keep) this.lines.shift()
  }

  private write(text: string): void {
    if (this.fd === undefined) return
    try {
      fs.writeSync(this.fd, text)
    } catch (error) {
      this.fail(`write ${this.file}`, error)
    }
  }

  private fail(what: string, error: unknown): void {
    const reason = error instanceof Error ? error.message : String(error)
    core.warning(
      `Could not ${what} for the install log (${reason}); ` +
        `continuing without a log file.`
    )
    if (this.fd !== undefined) {
      try {
        fs.closeSync(this.fd)
      } catch {
        // Already failing; the warning above says so.
      }
    }
    this.fd = undefined
    this.file = undefined
  }
}

/** A log that is never opened: keeps a tail, writes no file. */
export const noLog = (): InstallLog => new InstallLog()

/**
 * Start a step-log group and the matching section in the install log, so
 * the two line up when reading the log next to the step output.
 */
export function startGroup(title: string, log?: InstallLog): void {
  core.startGroup(title)
  log?.section(title)
}

/**
 * Explain a decision: in the step log with step debug logging on, and
 * always in the install log.
 */
export function debug(message: string, log?: InstallLog): void {
  core.debug(message)
  log?.line(`[debug] ${message}`)
}
