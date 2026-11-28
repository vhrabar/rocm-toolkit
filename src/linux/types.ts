import type { PackageManagerKind } from '../platform.js'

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
  ensurePrereqs(): Promise<void>
  /** Trust the checked key file and register the repo for `distro`. */
  addRepo(distro: string, keyFile: string): Promise<void>
  /** Refresh metadata and install `packages`. */
  install(packages: readonly string[]): Promise<void>
}
