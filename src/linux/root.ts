import * as core from '@actions/core'
import * as exec from '@actions/exec'
import * as io from '@actions/io'
import type { InstallLog } from '../log.js'

/** How privileged commands are run: as-is (already root) or through sudo. */
export type Elevation = 'direct' | 'sudo'

/**
 * Decide how to run privileged commands. Job containers usually run as root
 * and ship no sudo, so run directly there; otherwise go through sudo.
 */
export async function resolveElevation(): Promise<Elevation> {
  if (process.getuid?.() === 0) return 'direct'
  if (await io.which('sudo', false)) return 'sudo'
  throw new Error(
    'Installing ROCm needs root privileges: run the job as root ' +
      '(e.g. in a container) or make sudo available on the runner'
  )
}

/**
 * The command as a person would name it: without the `env VAR=value`
 * prefix, which only sets up the environment.
 */
export function commandName(args: readonly string[]): string {
  let start = 0
  if (args[0] === 'env') {
    start = 1
    while (args[start]?.includes('=')) start++
  }
  return args.slice(start).join(' ')
}

/**
 * Run a command that needs root privileges. Its output goes to `log`, not
 * the step log, which only shows the command line; with step debug logging
 * on, the output is shown there too. A failure names the command that
 * failed, not sudo.
 */
export async function asRoot(args: string[], log?: InstallLog): Promise<void> {
  const [cmd, ...rest] = args
  if (cmd === undefined) throw new Error('asRoot: no command given')
  const run =
    (await resolveElevation()) === 'direct' ? [cmd, ...rest] : ['sudo', ...args]
  const [program = cmd, ...programArgs] = run

  const line = `[command]${run.join(' ')}`
  core.info(line)
  log?.line(line)
  const echo = core.isDebug()
  const output = (data: Buffer): void => {
    log?.chunk(data)
    if (echo) process.stdout.write(data)
  }

  const code = await exec.exec(program, programArgs, {
    silent: true,
    ignoreReturnCode: true,
    listeners: { stdout: output, stderr: output }
  })
  if (code !== 0) {
    log?.line(`[exit code ${code}]`)
    throw new Error(`${commandName(args)} failed with exit code ${code}`)
  }
}

/**
 * Give `dir` and everything in it to the user this action runs as, after a
 * package manager running as root wrote there. Nothing to do as root.
 */
export async function reclaim(dir: string, log?: InstallLog): Promise<void> {
  const uid = process.getuid?.()
  const gid = process.getgid?.()
  if (uid === undefined || gid === undefined || uid === 0) return
  await asRoot(['chown', '-R', `${uid}:${gid}`, dir], log)
}
