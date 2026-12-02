import * as core from '@actions/core'
import * as fs from 'node:fs'
import * as os from 'node:os'
import { cacheFor, isCacheHit, type InstallResult } from './cache.js'
import { parseInputs, type Inputs } from './inputs.js'
import {
  LOG_TAIL_LINES,
  describePlan,
  failureMessage,
  type Diagnostics
} from './context.js'
import { markSystemLogs, systemLogTails, type LogMark } from './diagnostics.js'
import { applyEnv, buildEnv } from './env.js'
import { installLegacy } from './linux/legacy.js'
import { installMultiArch } from './linux/index.js'
import { packageManagerFor } from './linux/managers.js'
import { installLinuxTarball } from './linux/tarball.js'
import { installWindows } from './windows.js'
import { InstallLog, debug, logPath } from './log.js'
import { prefixSize, writeSummary } from './summary.js'
import { detectPlatform, type Os, type Platform } from './platform.js'
import { parseVersion, selectScheme, type Scheme } from './versions.js'

export interface Plan {
  inputs: Inputs
  platform: Platform
  scheme: Scheme
}

export function readRawInputs(): Parameters<typeof parseInputs>[0] {
  return {
    version: core.getInput('version'),
    gfx: core.getInput('gfx'),
    components: core.getInput('components'),
    useCache: core.getInput('use-cache'),
    logFileSuffix: core.getInput('log-file-suffix')
  }
}

/**
 * Validate inputs first so a bad input is reported even on an unsupported
 * platform, then detect the platform.
 */
export function makePlan(
  raw: Parameters<typeof parseInputs>[0],
  detect: () => Platform
): Plan {
  const inputs = parseInputs(raw)
  const scheme = selectScheme(parseVersion(inputs.version))
  core.debug(
    scheme === 'multiarch'
      ? `ROCm ${inputs.version} is 10.x or newer: multi-arch packages or tarball`
      : `ROCm ${inputs.version} is 7.2.x or older: AMD's legacy Ubuntu repos`
  )
  const platform = detect()
  // AMD publishes Linux ROCm for x86_64 only: amd64-only apt repos, x86_64/
  // RPM repos, x86-64 tarballs (docs/RESEARCH.md). Check before the distro,
  // so an arm64 Fedora does not fall back to an x86-64 tarball.
  if (platform.os === 'linux' && platform.arch !== 'x64') {
    throw new Error(
      `AMD publishes ROCm for Linux on x86_64 only, and this runner is ` +
        `${platform.arch}. Use an x86_64 runner, e.g. ubuntu-24.04 instead ` +
        `of ubuntu-24.04-arm.`
    )
  }
  if (platform.os === 'linux' && platform.noPackageRepo) {
    if (scheme === 'legacy') {
      throw new Error(
        `${platform.noPackageRepo} ROCm ${inputs.version} is only available ` +
          `through AMD's package repos; on other distributions the action ` +
          `installs the ROCm tarball, which exists for 10.0.0 and newer.`
      )
    }
  } else if (platform.os === 'linux') {
    const pm = platform.packageManager ?? 'an unknown package manager'
    if (!packageManagerFor(platform.packageManager)) {
      throw new Error(
        `Detected ${platform.distro}, which uses ${pm}. This version of the ` +
          `action installs ROCm through apt (Ubuntu, Debian), dnf (RHEL ` +
          `family) and zypper (SLES, openSUSE Leap) only.`
      )
    }
    if (scheme === 'legacy' && pm !== 'apt') {
      throw new Error(
        `ROCm ${inputs.version} is not available on ${platform.distro}. ` +
          `Versions 7.2.x and older are installed through AMD's Ubuntu ` +
          `installer package; on ${platform.distro} use ROCm 10.0.0 or newer.`
      )
    }
  }
  return { inputs, platform, scheme }
}

/**
 * Open the install log and set the `log-file` output right away, so a
 * failed install still points to it. Starts with the plan, the same lines
 * a failure message shows.
 */
export function openLog(plan: Plan): InstallLog {
  const log = new InstallLog().open(logPath(plan.inputs.logFileSuffix))
  if (log.path) core.setOutput('log-file', log.path)
  log.section('Plan')
  for (const line of describePlan(plan)) log.line(line)
  return log
}

/** What the install printed since the plan, for the failure message. */
async function diagnose(
  log: InstallLog,
  planLines: number,
  marks: readonly LogMark[]
): Promise<Diagnostics> {
  return {
    logTail: log.linesSince(planLines, LOG_TAIL_LINES),
    logFile: log.path,
    systemLogs: await systemLogTails(marks)
  }
}

/** Run the install flow for `plan`. */
async function install(
  plan: Plan,
  log: InstallLog
): Promise<{ result: InstallResult; os: Os }> {
  const { inputs, platform, scheme } = plan
  const cache = cacheFor(inputs)
  debug(
    cache.enabled
      ? 'Actions cache: enabled'
      : `Actions cache: off (${inputs.useCache ? 'not available on this runner' : 'use-cache: false'})`,
    log
  )
  if (platform.os === 'linux' && platform.noPackageRepo) {
    debug('Flow: Linux tarball (no AMD package repo for this distro)', log)
    core.warning(
      `${platform.noPackageRepo} Installing the ROCm tarball instead.`
    )
    return {
      result: await installLinuxTarball(inputs, undefined, cache, log),
      os: 'linux'
    }
  }
  if (platform.os === 'linux' && scheme === 'multiarch') {
    const pm = packageManagerFor(platform.packageManager)
    if (!pm) throw new Error('No package manager for this distro.') // makePlan checked
    debug(
      `Flow: multi-arch packages from ${platform.distro} via ${pm.kind}`,
      log
    )
    return {
      result: await installMultiArch(inputs, platform.distro, pm, cache, log),
      os: 'linux'
    }
  }
  if (platform.os === 'linux' && scheme === 'legacy') {
    debug(`Flow: legacy amdgpu-install packages for ${platform.distro}`, log)
    return {
      result: await installLegacy(inputs, platform.distro, cache, log),
      os: 'linux'
    }
  }
  if (platform.os === 'windows') {
    if (scheme !== 'multiarch') {
      throw new Error(
        `ROCm ${inputs.version} is not available on Windows through ` +
          `this action. Windows supports ROCm 10.x only.`
      )
    }
    debug('Flow: Windows tarball', log)
    return {
      result: await installWindows(inputs, undefined, cache, log),
      os: 'windows'
    }
  }
  throw new Error(`No install flow for ${platform.os} / ${scheme}.`)
}

export async function run(): Promise<void> {
  const started = Date.now()
  let plan: Plan | undefined
  let log: InstallLog | undefined
  let planLines = 0
  let marks: LogMark[] = []
  try {
    plan = makePlan(readRawInputs(), () =>
      detectPlatform(process.platform, os.arch(), () =>
        fs.readFileSync('/etc/os-release', 'utf8')
      )
    )
    log = openLog(plan)
    planLines = log.lineCount
    marks = markSystemLogs(plan.platform)
    core.info(
      `Plan: ROCm ${plan.inputs.version} on ${plan.platform.os} ` +
        `(${plan.scheme}, gfx: ${plan.inputs.gfx.join(',') || 'all'})`
    )
    const { result, os: target } = await install(plan, log)
    applyEnv(
      buildEnv(result.root, target),
      target,
      plan.inputs.version,
      isCacheHit(result.source)
    )
    await writeSummary({
      version: plan.inputs.version,
      plan: describePlan(plan),
      result: { ...result, diskUsed: prefixSize(result.root) },
      durationMs: Date.now() - started,
      logFile: log.path
    })
  } catch (error) {
    const diagnostics = log ? await diagnose(log, planLines, marks) : undefined
    const message = failureMessage(error, plan, diagnostics)
    log?.section('Failed')
    log?.line(message)
    core.setFailed(message)
    if (plan) {
      await writeSummary({
        version: plan.inputs.version,
        plan: describePlan(plan),
        durationMs: Date.now() - started,
        logFile: log?.path,
        error: message
      })
    }
  } finally {
    log?.close()
  }
}
