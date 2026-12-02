import * as core from '@actions/core'
import * as fs from 'node:fs'
import * as os from 'node:os'
import { noCache, type Cache } from '../cache.js'
import { startGroup, type InstallLog } from '../log.js'
import {
  MARKER_FILE,
  downloadAndExtract,
  extractFile,
  type Fetcher
} from './download.js'

export interface TarballTarget {
  /** Tarball to download. */
  url: string
  /** Directory the tarball is extracted into; it becomes the ROCm root. */
  prefix: string
  /** The compiler driver that must exist after extraction. */
  hipcc: string
  /**
   * Identifies what is installed (e.g. "gfx120X-all 10.1.0").
   */
  stamp: string
  /** Actions cache key for the tarball. */
  cacheKey: string
  /** The platform's `path.join` (win32 or posix), for the marker path. */
  join: (...parts: string[]) => string
}

/** Where the tarball is kept for the cache: RUNNER_TEMP, named as in the URL. */
export function archivePath(
  target: Pick<TarballTarget, 'url' | 'join'>
): string {
  const name = target.url.slice(target.url.lastIndexOf('/') + 1)
  return target.join(process.env['RUNNER_TEMP'] ?? os.tmpdir(), name)
}

function emptyPrefix(prefix: string, log?: InstallLog): void {
  if (fs.existsSync(prefix)) {
    core.info(`Removing the previous install in ${prefix}`)
    log?.line(`Removing the previous install in ${prefix}`)
    fs.rmSync(prefix, { recursive: true, force: true })
  }
  fs.mkdirSync(prefix, { recursive: true })
}

/**
 * Extract a tarball restored from the cache. A broken cache entry must not
 * fail the step, so on failure it empties the prefix again and returns
 * false, and the caller downloads instead.
 */
async function extractCached(
  archive: string,
  prefix: string,
  fetcher: Fetcher,
  log?: InstallLog
): Promise<boolean> {
  startGroup(`Extract the cached ${archive}`, log)
  try {
    const started = Date.now()
    await extractFile(archive, prefix, fetcher, log)
    core.info(`Done in ${Math.round((Date.now() - started) / 1000)} s`)
    return true
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    const message = `Could not extract the cached tarball (${reason}); downloading it instead.`
    core.warning(message)
    log?.line(message)
    emptyPrefix(prefix, log)
    return false
  } finally {
    core.endGroup()
  }
}

/**
 * Install a ROCm tarball into `prefix`, idempotently: an install with the
 * same stamp is kept, anything else in `prefix` is replaced. The tarball
 * comes from `cache` when it has it, otherwise from `url`, and is then
 * saved to `cache`. Returns true if nothing was downloaded: the install was
 * already there or came from the cache.
 */
export async function installTarball(
  target: TarballTarget,
  fetcher: Fetcher,
  cache: Cache = noCache,
  log?: InstallLog
): Promise<boolean> {
  const { url, prefix, hipcc, stamp, cacheKey } = target
  const marker = target.join(prefix, MARKER_FILE)

  const upToDate =
    fs.existsSync(hipcc) &&
    fs.existsSync(marker) &&
    fs.readFileSync(marker, 'utf8').trim() === stamp
  if (upToDate) {
    core.info(`ROCm ${stamp} is already installed in ${prefix}`)
    log?.line(`ROCm ${stamp} is already installed in ${prefix}`)
    return true
  }

  emptyPrefix(prefix, log)

  const caching = cache.enabled
  const archive = archivePath(target)
  try {
    const fromCache =
      caching &&
      (await cache.restore([archive], cacheKey)) &&
      (await extractCached(archive, prefix, fetcher, log))

    let archived = false
    if (!fromCache) {
      startGroup(`Download and extract ${url}`, log)
      const started = Date.now()
      archived = await downloadAndExtract(
        url,
        prefix,
        fetcher,
        caching ? archive : undefined,
        log
      )
      core.info(`Done in ${Math.round((Date.now() - started) / 1000)} s`)
      core.endGroup()
    }

    if (!fs.existsSync(hipcc)) {
      throw new Error(
        `Extraction finished but ${hipcc} does not exist. ` +
          `The tarball layout may have changed.`
      )
    }
    fs.writeFileSync(marker, `${stamp}\n`)

    if (archived) await cache.save([archive], cacheKey)
    return fromCache
  } finally {
    // The tarball can be several GB; it is not needed once extracted.
    if (caching) fs.rmSync(archive, { force: true })
  }
}
