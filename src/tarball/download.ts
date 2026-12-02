import * as core from '@actions/core'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import * as fs from 'node:fs'
import * as https from 'node:https'
import type { IncomingMessage } from 'node:http'
import * as path from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { finished, pipeline } from 'node:stream/promises'
import type { InstallLog } from '../log.js'

export const TARBALL_BASE = 'https://stable.repo.amd.com/rocm/core/tarball'
export const MARKER_FILE = '.setup-rocm'

export interface Fetcher {
  get(url: string, log?: InstallLog): Promise<Readable>
  spawnTar(
    args: string[],
    log?: InstallLog
  ): { stdin: Writable; done: Promise<void> }
}

export function httpGet(
  url: string,
  log?: InstallLog,
  redirects = 3
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = https.get(url, (res) => {
      const status = res.statusCode ?? 0
      log?.line(`GET ${url}: HTTP ${status}`)
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume()
        if (redirects === 0) {
          reject(new Error(`Too many redirects downloading ${url}`))
          return
        }
        resolve(
          httpGet(
            new URL(res.headers.location, url).toString(),
            log,
            redirects - 1
          )
        )
        return
      }
      if (status !== 200) {
        res.resume()
        reject(new Error(`Download failed: HTTP ${status} for ${url}`))
        return
      }
      res.setTimeout(120_000, () =>
        res.destroy(new Error(`Download stalled: no data for 120 s (${url})`))
      )
      resolve(res)
    })
    request.on('error', reject)
  })
}

/**
 * Start `tar` at an absolute path with its stdin open for the archive. Its
 * error output goes to `log` (and the step log with step debug logging on),
 * and its last line into the error when tar fails.
 */
export function spawnTar(
  tar: string,
  args: string[],
  log?: InstallLog
): { stdin: Writable; done: Promise<void> } {
  log?.line(`[command]${[tar, ...args].join(' ')}`)
  const child = spawn(tar, args, { stdio: ['pipe', 'inherit', 'pipe'] })
  const echo = core.isDebug()
  let lastLine = ''
  child.stderr?.on('data', (data: Buffer) => {
    log?.chunk(data)
    if (echo) process.stderr.write(data)
    const lines = data
      .toString()
      .split(/\r?\n/)
      .filter((l) => l.trim())
    lastLine = lines.at(-1) ?? lastLine
  })
  const done = new Promise<void>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) {
        resolve()
        return
      }
      log?.line(`[exit code ${code}]`)
      const detail = lastLine ? `: ${lastLine.trim()}` : ''
      reject(new Error(`tar exited with code ${code}${detail}`))
    })
  })
  return { stdin: child.stdin, done }
}

/** Pipeline stage that counts the bytes passing through. */
function counter(): {
  stage: (source: AsyncIterable<Buffer>) => AsyncGenerator<Buffer>
  bytes: () => number
} {
  let total = 0
  return {
    async *stage(source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
      for await (const chunk of source) {
        total += chunk.length
        yield chunk
      }
    },
    bytes: () => total
  }
}

export function formatBytes(bytes: number): string {
  const mib = bytes / (1024 * 1024)
  return mib >= 1024
    ? `${(mib / 1024).toFixed(1)} GiB`
    : `${mib.toFixed(1)} MiB`
}

interface ArchiveCopy {
  /** Pipeline stage: writes each chunk to the file and passes it on. */
  tee(source: AsyncIterable<Buffer>): AsyncGenerator<Buffer>
  /** Close the file; true if it holds the whole download. */
  finish(): Promise<boolean>
  /** Drop the file after the download or tar failed. */
  discard(): Promise<void>
}

/**
 * A copy of the download written to `file` as it passes through. Writing
 * the copy is only for the cache, so a write error is a warning: the
 * download still goes on into tar, and the partial file is removed.
 */
function copyToFile(file: string): ArchiveCopy {
  let error: unknown
  let out: fs.WriteStream | undefined
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.rmSync(file, { force: true })
    out = fs.createWriteStream(file)
    out.on('error', (e) => (error ??= e))
  } catch (e) {
    error = e
  }

  /**
   * createWriteStream opens the file asynchronously, and destroy() does not
   * cancel a pending open: removing the file before 'close' lets the open
   * create it again afterwards. So wait for 'close', then remove.
   */
  const remove = async (): Promise<void> => {
    if (out && !out.closed) {
      const closed = once(out, 'close').catch(() => {})
      out.destroy()
      await closed
    }
    try {
      fs.rmSync(file, { force: true })
    } catch {
      // Best effort; nothing restores a file that was never saved.
    }
  }

  return {
    async *tee(source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
      for await (const chunk of source) {
        if (out && error === undefined && !out.write(chunk)) {
          // Rejects on 'error'; the listener above has recorded it.
          await once(out, 'drain').catch(() => {})
        }
        yield chunk
      }
    },

    async finish(): Promise<boolean> {
      if (out && error === undefined) {
        out.end()
        await finished(out).catch((e: unknown) => (error ??= e))
      }
      if (error === undefined) return true
      const reason = error instanceof Error ? error.message : String(error)
      core.warning(
        `Could not keep a copy of the download for the cache: ${reason}`
      )
      await remove()
      return false
    },

    discard: remove
  }
}

/**
 * Stream the download straight into tar. With `archive`, also write a copy
 * of the download there, for the cache. Returns true if `archive` now holds
 * the whole download.
 */
export async function downloadAndExtract(
  url: string,
  dest: string,
  fetcher: Fetcher,
  archive?: string,
  log?: InstallLog
): Promise<boolean> {
  const started = Date.now()
  const body = await fetcher.get(url, log)
  const tar = fetcher.spawnTar(['-xzf', '-', '-C', dest], log)
  const count = counter()
  const logged = (): void =>
    log?.line(
      `Downloaded ${formatBytes(count.bytes())} in ` +
        `${Math.round((Date.now() - started) / 1000)} s`
    )
  if (!archive) {
    try {
      await Promise.all([pipeline(body, count.stage, tar.stdin), tar.done])
    } finally {
      logged()
    }
    return false
  }

  const copy = copyToFile(archive)
  try {
    await Promise.all([
      pipeline(body, count.stage, copy.tee, tar.stdin),
      tar.done
    ])
  } catch (error) {
    await copy.discard()
    throw error
  } finally {
    logged()
  }
  return copy.finish()
}

/** Extract a tarball already on disk, e.g. one restored from the cache. */
export async function extractFile(
  archive: string,
  dest: string,
  fetcher: Fetcher,
  log?: InstallLog
): Promise<void> {
  log?.line(`Extracting ${archive}`)
  const tar = fetcher.spawnTar(['-xzf', '-', '-C', dest], log)
  await Promise.all([
    pipeline(fs.createReadStream(archive), tar.stdin),
    tar.done
  ])
}
