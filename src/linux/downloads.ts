import * as core from '@actions/core'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { reclaim } from './root.js'

/**
 * Where the package manager puts the packages it downloads. It is under
 * RUNNER_TEMP, so the runner removes it even if this action cannot.
 */
export function downloadDir(): string {
  return path.join(process.env['RUNNER_TEMP'] ?? os.tmpdir(), 'setup-rocm-pkgs')
}

const remove = (dir: string): void =>
  fs.rmSync(dir, { recursive: true, force: true })

/**
 * Run `install` with an empty download directory, then hand the directory
 * back to the runner user and remove it. The package manager runs as root,
 * so what it leaves there is root's until `reclaim` changes that.
 */
export async function withDownloadDir<T>(
  install: (dir: string) => Promise<T>
): Promise<T> {
  const dir = downloadDir()
  try {
    remove(dir)
  } catch {
    // Left behind as root's by a run that was cancelled mid-install.
    await reclaim(dir)
    remove(dir)
  }
  fs.mkdirSync(dir, { recursive: true })

  try {
    return await install(dir)
  } finally {
    try {
      await reclaim(dir)
      remove(dir)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      core.warning(
        `Could not remove the downloaded packages in ${dir}: ${reason}`
      )
    }
  }
}
