import * as core from '@actions/core'
import * as exec from '@actions/exec'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { InstallLog } from '../log.js'
import { repoUrl } from './packages.js'
import { asRoot } from './root.js'
import type { PackageManager } from './types.js'

export const KEYRING_PATH = '/etc/apt/keyrings/amdrocm.gpg'
export const SOURCES_PATH = '/etc/apt/sources.list.d/amdrocm.sources'
export const APT_GET: readonly string[] = [
  'env',
  'DEBIAN_FRONTEND=noninteractive',
  'apt-get'
]

/**
 * Packages the multi-arch flow needs that bare container images lack:
 * `gpg` for the key check and `--dearmor`, `ca-certificates` for apt.
 */
export const APT_PREREQS: readonly string[] = ['ca-certificates', 'gpg']

/** Whether `pkg` is installed according to dpkg. Needs no root. */
export async function isInstalled(pkg: string): Promise<boolean> {
  const { exitCode, stdout } = await exec.getExecOutput(
    'dpkg-query',
    ['-W', '-f=${Status}', pkg],
    { silent: true, ignoreReturnCode: true }
  )
  return exitCode === 0 && stdout.trim() === 'install ok installed'
}

/** "1:10.1.0-3" -> "10.1.0": drop the epoch and the Debian revision. */
export function upstreamVersion(debVersion: string): string {
  const noEpoch = debVersion.replace(/^\d+:/, '')
  const dash = noEpoch.lastIndexOf('-')
  return dash > 0 ? noEpoch.slice(0, dash) : noEpoch
}

/** The installed upstream version of `pkg`, or none. Needs no root. */
export async function debVersions(pkg: string): Promise<string[]> {
  const { exitCode, stdout } = await exec.getExecOutput(
    'dpkg-query',
    ['-W', '-f=${Status}\t${Version}', pkg],
    { silent: true, ignoreReturnCode: true }
  )
  const [status, version] = stdout.trim().split('\t')
  if (exitCode !== 0 || status !== 'install ok installed' || !version) return []
  return [upstreamVersion(version)]
}

/**
 * Install those of `packages` that are missing. Does nothing when all are
 * present (hosted runners), so it only touches apt in bare containers.
 * Without ca-certificates apt silently ignores https repos, so this must run
 * before they are added rather than being inferred from a failure.
 */
export async function ensurePackages(
  packages: readonly string[],
  log?: InstallLog
): Promise<void> {
  const missing: string[] = []
  for (const pkg of packages) if (!(await isInstalled(pkg))) missing.push(pkg)
  if (missing.length === 0) return

  core.info(`Installing missing prerequisites: ${missing.join(' ')}`)
  await asRoot([...APT_GET, 'update'], log)
  await asRoot(
    [...APT_GET, 'install', '-y', '--no-install-recommends', ...missing],
    log
  )
}

/**
 * apt-get options that keep the .debs in `dir`. apt creates `dir/partial`
 * itself, owned by its `_apt` sandbox user. A custom directory is also
 * out of reach of the docker-clean hook in Ubuntu images, which deletes
 * /var/cache/apt/archives/*.deb after every install.
 */
export function keepDebsIn(dir: string): string[] {
  return [
    '-o',
    `Dir::Cache::Archives=${dir}`,
    '-o',
    'APT::Keep-Downloaded-Packages=true'
  ]
}

export function buildSources(distro: string): string {
  return [
    'Types: deb',
    `URIs: ${repoUrl(distro, 'apt')}`,
    'Suites: stable',
    'Components: main',
    'Architectures: amd64',
    `Signed-By: ${KEYRING_PATH}`,
    ''
  ].join('\n')
}

export const apt: PackageManager = {
  kind: 'apt',
  hostPackages: [],
  installedVersions: debVersions,

  async ensurePrereqs(log) {
    await ensurePackages(APT_PREREQS, log)
  },

  async addRepo(distro, keyFile, log) {
    await asRoot(['mkdir', '-p', path.posix.dirname(KEYRING_PATH)], log)
    await asRoot(
      ['gpg', '--batch', '--yes', '--dearmor', '-o', KEYRING_PATH, keyFile],
      log
    )
    await asRoot(['chmod', '0644', KEYRING_PATH], log)

    const tmp = path.join(
      process.env['RUNNER_TEMP'] ?? os.tmpdir(),
      'amdrocm.sources'
    )
    fs.writeFileSync(tmp, buildSources(distro))
    await asRoot(['install', '-m', '0644', tmp, SOURCES_PATH], log)
  },

  async install(packages, { downloadDir, log } = {}) {
    await asRoot([...APT_GET, 'update'], log)
    await asRoot(
      [
        ...APT_GET,
        ...(downloadDir ? keepDebsIn(downloadDir) : []),
        'install',
        '-y',
        '--no-install-recommends',
        ...packages
      ],
      log
    )
  }
}
