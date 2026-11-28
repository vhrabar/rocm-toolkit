import * as cache from '@actions/cache'
import * as core from '@actions/core'
import { createHash } from 'node:crypto'
import type { Inputs } from './inputs.js'
import type { Os, PackageManagerKind } from './platform.js'

/**
 * Part of every key, in case cashing mecahnism changes
 */
export const CACHE_VERSION = 'v1'

/**
 * For CI only: SETUP_ROCM_CACHE_SALT (e.g. the run id) gives a run its own
 * keys, so a test of a cold cache never finds another run's entry.
 */
export const SALT_VARIABLE = 'SETUP_ROCM_CACHE_SALT'

function keyPrefix(): string {
  const salt = (process.env[SALT_VARIABLE] ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]/g, '-')
  return salt
    ? `setup-rocm-${CACHE_VERSION}-${salt}`
    : `setup-rocm-${CACHE_VERSION}`
}

/** The install flows that download packages: one per manager, plus legacy apt. */
export type PackageFlow = PackageManagerKind | 'legacy'

/**
 * Which package flows cache their downloads. Unpacking dominates a package
 * install, so caching only pays where it measured faster than downloading.
 */
export const PACKAGE_CACHE: Record<PackageFlow, boolean> = {
  apt: true,
  dnf: true,
  zypper: true,
  legacy: true
}

/** `cache`, or `noCache` for a flow that does not cache its downloads. */
export function packageCache(flow: PackageFlow, cache: Cache): Cache {
  return PACKAGE_CACHE[flow] ? cache : noCache
}

/**
 * Which tarball flows cache the tarball. Off on both: a hit downloads the
 * cached copy, unpacks the cache archive and then extracts the tarball,
 * which measured slower on hosted runners than extracting AMD's download
 * as it streams in.
 */
export const TARBALL_CACHE: Record<Os, boolean> = {
  linux: false,
  windows: false
}

/** `cache`, or `noCache` for a tarball flow that does not cache. */
export function tarballCache(os: Os, cache: Cache): Cache {
  return TARBALL_CACHE[os] ? cache : noCache
}

/** Key for a ROCm tarball, e.g. setup-rocm-v1-linux-gfx120X-all-10.1.0. */
export function tarballKey(os: Os, family: string, version: string): string {
  return `${keyPrefix()}-${os}-${family}-${version}`
}

/**
 * Key for a package manager's download directory. The package list is
 * hashed because it can be long (gfx=all), and sorted and de-duplicated so
 * the order of inputs does not change the key.
 */
export function packageKey(
  distro: string,
  pm: PackageFlow,
  version: string,
  packages: readonly string[]
): string {
  const list = [...new Set(packages)].sort().join('\n')
  const hash = createHash('sha256').update(list).digest('hex').slice(0, 12)
  return `${keyPrefix()}-${distro}-${pm}-${version}-${hash}`
}

/** What every install flow returns. */
export interface InstallResult {
  /** The ROCm root. */
  root: string
  /** True if ROCm came from the Actions cache or an existing install. */
  cacheHit: boolean
}

/**
 * What the install flows use to talk to the Actions cache. Neither method
 * throws: a cache problem must never fail the step.
 */
export interface Cache {
  /**
   * Whether restore and save can do anything. False with `use-cache: false`
   * or without a cache service, so callers can skip preparing what they
   * would save.
   */
  readonly enabled: boolean
  /** Restore `paths` from `key`. True on an exact hit. */
  restore(paths: string[], key: string): Promise<boolean>
  /** Save `paths` under `key`. */
  save(paths: string[], key: string): Promise<void>
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The GitHub Actions cache, with every failure turned into a warning. */
export const actionsCache: Cache = {
  get enabled() {
    return cache.isFeatureAvailable()
  },

  async restore(paths, key) {
    if (!cache.isFeatureAvailable()) {
      core.info('The Actions cache is not available on this runner.')
      return false
    }
    try {
      const hit = await cache.restoreCache(paths, key)
      core.info(hit ? `Cache hit: ${key}` : `Cache miss: ${key}`)
      return hit === key
    } catch (error) {
      core.warning(`Could not restore the cache ${key}: ${describe(error)}`)
      return false
    }
  },

  async save(paths, key) {
    if (!cache.isFeatureAvailable()) return
    try {
      await cache.saveCache(paths, key)
      core.info(`Saved the cache ${key}`)
    } catch (error) {
      // Another job saved the same key first, or this run may not write.
      if (error instanceof cache.ReserveCacheError) {
        core.info(`Did not save the cache ${key}: ${describe(error)}`)
        return
      }
      core.warning(`Could not save the cache ${key}: ${describe(error)}`)
    }
  }
}

/** Used with `use-cache: false`: never reads or writes the cache. */
export const noCache: Cache = {
  enabled: false,
  async restore() {
    return false
  },
  async save() {}
}

export function cacheFor(inputs: Pick<Inputs, 'useCache'>): Cache {
  return inputs.useCache ? actionsCache : noCache
}
