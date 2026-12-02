import * as exec from '@actions/exec'
import * as io from '@actions/io'
import * as fs from 'node:fs'
import type { Platform } from './platform.js'

/** Lines of each system log shown in a failure message. */
export const SYSTEM_LOG_LINES = 40

/** At most this much of a system log is read, from its end. */
const MAX_READ = 256 * 1024

/**
 * The package manager's own logs. term.log has dpkg's maintainer-script
 * output, which apt-get prints only in part. dnf 5 (Fedora 41+, EL 10)
 * writes dnf5.log instead of dnf.log.
 */
export function systemLogPaths(platform: Platform): string[] {
  if (platform.os !== 'linux' || platform.noPackageRepo) return []
  switch (platform.packageManager) {
    case 'apt':
      return ['/var/log/apt/term.log']
    case 'dnf':
      return ['/var/log/dnf5.log', '/var/log/dnf.log']
    default:
      return []
  }
}

/** A system log and its size when the run started. */
export interface LogMark {
  readonly path: string
  readonly size: number
}

/**
 * Note how long each system log is before the install, so a failure shows
 * only what this run added, not what the image build left there. stat needs
 * no read permission, so this works for root-only term.log too.
 */
export function markSystemLogs(platform: Platform): LogMark[] {
  return systemLogPaths(platform).map((path) => {
    try {
      return { path, size: fs.statSync(path).size }
    } catch {
      return { path, size: 0 }
    }
  })
}

export interface SystemLogTail {
  readonly path: string
  readonly lines: string[]
}

/** Read `path` from byte `start`, keeping at most the last MAX_READ bytes. */
function readFrom(path: string, start: number): string {
  const fd = fs.openSync(path, 'r')
  try {
    const size = fs.fstatSync(fd).size
    const from = Math.max(start, size - MAX_READ)
    const buffer = Buffer.alloc(Math.max(0, size - from))
    fs.readSync(fd, buffer, 0, buffer.length, from)
    return buffer.toString('utf8')
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * Read a root-only log (term.log is root:adm 0640) through sudo, without
 * echoing anything to the step log. `-n`: never wait for a password.
 */
async function readAsRoot(
  path: string,
  start: number
): Promise<string | undefined> {
  if (process.getuid?.() === 0) return undefined // A direct read failed as root.
  if (!(await io.which('sudo', false))) return undefined
  const { exitCode, stdout } = await exec.getExecOutput(
    'sudo',
    ['-n', 'tail', '-c', `+${start + 1}`, path],
    { silent: true, ignoreReturnCode: true }
  )
  return exitCode === 0 ? stdout.slice(-MAX_READ) : undefined
}

async function addedSince(mark: LogMark): Promise<string | undefined> {
  let size: number
  try {
    size = fs.statSync(mark.path).size
  } catch {
    return undefined
  }
  // Smaller than before: rotated during the run, so all of it is new.
  const start = size < mark.size ? 0 : mark.size
  if (size === start) return undefined
  try {
    return readFrom(mark.path, start)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'EACCES' && code !== 'EPERM') return undefined
    return readAsRoot(mark.path, start)
  }
}

/**
 * The last lines each system log gained since `marks` were taken. Best
 * effort: a missing, unchanged or unreadable log is left out, and this
 * never throws, since it runs while reporting another failure.
 */
export async function systemLogTails(
  marks: readonly LogMark[],
  lines = SYSTEM_LOG_LINES
): Promise<SystemLogTail[]> {
  const tails: SystemLogTail[] = []
  for (const mark of marks) {
    try {
      const text = await addedSince(mark)
      const kept = (text ?? '')
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0)
        .slice(-lines)
      if (kept.length > 0) tails.push({ path: mark.path, lines: kept })
    } catch {
      // Diagnostics only; the original error is what matters.
    }
  }
  return tails
}
