import * as core from '@actions/core'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { InstallLog } from '../log.js'
import { repoUrl } from './packages.js'
import { asRoot } from './root.js'
import { HIPCC_HOST_PACKAGES, missingRpms, rpmVersions } from './rpm.js'
import type { PackageManager } from './types.js'

export const KEY_PATH = '/etc/pki/rpm-gpg/RPM-GPG-KEY-amdrocm'
export const REPO_FILE_PATH = '/etc/yum.repos.d/amdrocm.repo'
export const REPO_ID = 'amdrocm'

/**
 * Every dnf call mus pas -y
 */
export const DNF: readonly string[] = ['dnf', '-y']
const NO_WEAK_DEPS = '--setopt=install_weak_deps=False'

/**
 * `gnupg2` provides the `gpg` the key check needs and is missing on
 * almalinux:10; `ca-certificates` was present everywhere but is cheap to check.
 */
export const DNF_PREREQS: readonly string[] = ['ca-certificates', 'gnupg2']

/** Install those of `packages` that are missing; no dnf call otherwise. */
export async function ensureRpmPackages(
  packages: readonly string[],
  log?: InstallLog
): Promise<void> {
  const missing = await missingRpms(packages)
  if (missing.length === 0) return

  core.info(`Installing missing prerequisites: ${missing.join(' ')}`)
  await asRoot([...DNF, 'install', NO_WEAK_DEPS, ...missing], log)
}

/**
 * dnf options that keep the .rpms in `dir`, under
 * `<repo id>-<hash>/packages/`. Repo metadata goes there too, so makecache
 * and install must both get them. dnf 4 and dnf 5 both take these names.
 */
export function keepRpmsIn(dir: string): string[] {
  return ['--setopt=keepcache=True', `--setopt=cachedir=${dir}`]
}

/** The .repo file for `distro` (e.g. rhel9), with both signature checks on. */
export function buildRepoFile(distro: string): string {
  return [
    `[${REPO_ID}]`,
    'name=AMD ROCm',
    `baseurl=${repoUrl(distro, 'dnf')}`,
    'enabled=1',
    'gpgcheck=1',
    'repo_gpgcheck=1',
    `gpgkey=file://${KEY_PATH}`,
    ''
  ].join('\n')
}

export const dnf: PackageManager = {
  kind: 'dnf',
  hostPackages: HIPCC_HOST_PACKAGES,
  installedVersions: rpmVersions,

  async ensurePrereqs(log) {
    await ensureRpmPackages(DNF_PREREQS, log)
  },

  async addRepo(distro, keyFile, log) {
    await asRoot(['install', '-D', '-m', '0644', keyFile, KEY_PATH], log)
    await asRoot(['rpm', '--import', KEY_PATH], log)

    const tmp = path.join(
      process.env['RUNNER_TEMP'] ?? os.tmpdir(),
      'amdrocm.repo'
    )
    fs.writeFileSync(tmp, buildRepoFile(distro))
    await asRoot(['install', '-m', '0644', tmp, REPO_FILE_PATH], log)
  },

  async install(packages, { downloadDir, log } = {}) {
    const keep = downloadDir ? keepRpmsIn(downloadDir) : []
    // Fetch and verify the AMD metadata first -> chech signature
    await asRoot([...DNF, ...keep, 'makecache', '--repo', REPO_ID], log)
    await asRoot(
      [
        ...DNF,
        ...keep,
        'install',
        NO_WEAK_DEPS,
        ...packages,
        ...HIPCC_HOST_PACKAGES
      ],
      log
    )
  }
}
