import * as core from '@actions/core'
import {
  cacheFor,
  packageKey,
  type Cache,
  type InstallResult
} from '../cache.js'
import type { Inputs } from '../inputs.js'
import { startGroup, type InstallLog } from '../log.js'
import { withDownloadDir } from './downloads.js'
import { fetchCheckedKey } from './key.js'
import { packageNames } from './packages.js'
import { hasHipcc, installPrefix, requireHipcc } from './prefix.js'
import type { PackageManager } from './types.js'

/**
 * Whether `version` is already installed with all of `packages`, as on a
 * self-hosted runner that ran the action before. Package names carry
 * MAJOR.MINOR only, so the installed version must match exactly.
 */
export async function isAlreadyInstalled(
  pm: PackageManager,
  packages: readonly string[],
  version: string,
  prefix: string
): Promise<boolean> {
  if (!hasHipcc(prefix)) return false
  for (const pkg of packages) {
    if (!(await pm.installedVersions(pkg)).includes(version)) return false
  }
  for (const pkg of pm.hostPackages) {
    if ((await pm.installedVersions(pkg)).length === 0) return false
  }
  return true
}

/**
 * Install ROCm 10.x from the multi-arch package repo. The steps are the same
 * on every distro; only the package manager differs.
 */
export async function installMultiArch(
  inputs: Inputs,
  distro: string,
  pm: PackageManager,
  cache: Cache = cacheFor(inputs),
  log?: InstallLog
): Promise<InstallResult> {
  const packages = packageNames(
    inputs.version,
    inputs.gfx,
    inputs.components,
    pm.kind
  )
  const prefix = installPrefix(inputs.version)
  if (await isAlreadyInstalled(pm, packages, inputs.version, prefix)) {
    core.info(
      `ROCm ${inputs.version} is already installed in ${prefix} ` +
        `(${packages.join(' ')}); nothing to do.`
    )
    return { root: prefix, source: 'reused' }
  }

  startGroup(`Configure the AMD ROCm ${pm.kind} repository`, log)
  await pm.ensurePrereqs(log)
  await pm.addRepo(distro, await fetchCheckedKey(log), log)
  core.endGroup()

  startGroup(`Install ${packages.join(' ')}`, log)
  const hit = await withDownloadDir(
    async (downloadDir) => {
      await pm.install(packages, { downloadDir, log })
      requireHipcc(prefix)
    },
    {
      cache,
      flow: pm.kind,
      key: packageKey(distro, pm.kind, inputs.version, packages)
    },
    log
  )
  core.endGroup()

  return { root: prefix, source: hit ? 'cache' : 'download' }
}
