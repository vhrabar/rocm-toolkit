import type { InstallLog } from '../log.js'
import type { PackageManagerKind } from '../platform.js'

export interface InstallOptions {
  /**
   * Keep the downloaded packages in this directory instead of the system
   * cache. It must exist; it is left owned by root.
   */
  readonly downloadDir?: string
  /** Where the package manager's output goes. */
  readonly log?: InstallLog
}

/**
 * What differs between distros when installing from the AMD package repo.
 * Everything else (key check, package names, prefix) is shared.
 */
export interface PackageManager {
  readonly kind: PackageManagerKind
  /** Host packages `install` adds next to ROCm's, e.g. gcc-c++ on RPM distros. */
  readonly hostPackages: readonly string[]
  /**
   * Upstream versions of `pkg` that are installed (e.g. "10.1.0" for
   * 10.1.0-3), empty if it is not installed. Needs no root.
   */
  installedVersions(pkg: string): Promise<string[]>
  /** Install the tools the key check and repo setup need, if missing. */
  ensurePrereqs(log?: InstallLog): Promise<void>
  /** Trust the checked key file and register the repo for `distro`. */
  addRepo(distro: string, keyFile: string, log?: InstallLog): Promise<void>
  /** Refresh metadata and install `packages`. */
  install(packages: readonly string[], options?: InstallOptions): Promise<void>
}
