import * as core from '@actions/core'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { Cache, PackageFlow } from '../cache.js'
import type { InstallLog } from '../log.js'
import { reclaim } from './root.js'

/**
 * Where the package manager puts the packages it downloads. It is under
 * RUNNER_TEMP, so the runner removes it even if this action cannot.
 */
export function downloadDir(): string {
  return path.join(process.env['RUNNER_TEMP'] ?? os.tmpdir(), 'setup-rocm-pkgs')
}

/**
 * The downloaded packages in `dir`, as cache paths. Only the packages:
 * not apt's lock and partial/, and not dnf's repo metadata, which would
 * otherwise let a stale repomd.xml skip the metadata refresh.
 */
export function packageGlobs(flow: PackageFlow, dir: string): string[] {
  switch (flow) {
    case 'apt':
    case 'legacy':
      return [path.posix.join(dir, '*.deb')]
    case 'dnf': // <repo id>-<hash>/packages/
      return [path.posix.join(dir, '*', 'packages', '*.rpm')]
    // <repo alias>/, then the package's path in the repo: none for AMD's
    // repo, <arch>/ for openSUSE's. zypper keeps only AMD's packages here.
    case 'zypper':
      return [path.posix.join(dir, '**', '*.rpm')]
  }
}

/** Whether anything under `dir` is a downloaded package. */
function hasPackages(dir: string): boolean {
  return fs
    .readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .some((name) => name.endsWith('.deb') || name.endsWith('.rpm'))
}

const remove = (dir: string): void =>
  fs.rmSync(dir, { recursive: true, force: true })

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** The cache for one flow's downloads, under one key. */
export interface DownloadCache {
  readonly cache: Cache
  readonly flow: PackageFlow
  readonly key: string
}

/**
 * Run `install` with a download directory, then hand the directory back to
 * the runner user and remove it. The package manager runs as root, so what
 * it leaves there is root's until `reclaim` changes that.
 *
 * With an enabled `cached`, the directory starts with the packages of an
 * earlier run, and on a miss its packages are saved once `install` has
 * succeeded. The package manager still checks every package against the
 * signed metadata, so the cache only saves downloading them. Returns true
 * on a cache hit.
 */
export async function withDownloadDir(
  install: (dir: string) => Promise<void>,
  cached?: DownloadCache,
  log?: InstallLog
): Promise<boolean> {
  const dir = downloadDir()
  try {
    remove(dir)
  } catch {
    // Left behind as root's by a run that was cancelled mid-install.
    await reclaim(dir, log)
    remove(dir)
  }
  fs.mkdirSync(dir, { recursive: true })

  const caching = cached?.cache.enabled === true
  const paths = cached ? packageGlobs(cached.flow, dir) : []
  let hit = false
  let installed = false
  try {
    if (cached && caching) hit = await cached.cache.restore(paths, cached.key)
    await install(dir)
    installed = true
  } finally {
    let owned = false
    try {
      await reclaim(dir, log)
      owned = true
    } catch (error) {
      core.warning(
        `Could not take back the downloaded packages in ${dir}: ${describe(error)}`
      )
    }
    if (cached && caching && installed && !hit && owned) {
      if (hasPackages(dir)) await cached.cache.save(paths, cached.key)
      else core.info('No packages were downloaded; nothing to cache.')
    }
    try {
      remove(dir)
    } catch (error) {
      core.warning(
        `Could not remove the downloaded packages in ${dir}: ${describe(error)}`
      )
    }
  }
  return hit
}
