import * as core from '@actions/core'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { InstallSource } from './cache.js'
import { formatBytes } from './tarball/download.js'

/** What the job summary shows; the plan rows come from `describePlan`. */
export interface SummaryData {
  version: string
  /** `describePlan` lines, `Label:  value`. */
  plan: readonly string[]
  /** Set on success. */
  result?: {
    root: string
    source: InstallSource
    /** Bytes under `root`, undefined if it could not be measured. */
    diskUsed?: number
  }
  durationMs: number
  logFile?: string
  /** The failure message, set on failure. */
  error?: string
}

const SOURCES: Readonly<Record<InstallSource, string>> = {
  download: 'downloaded from AMD',
  cache: 'restored from the Actions cache',
  reused: 'already installed on the runner'
}

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} s`
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`
}

/** "Packages: a b" -> ["Packages", "a b"]. */
export function planRow(line: string): [string, string] {
  const colon = line.indexOf(':')
  if (colon < 0) return ['', line.trim()]
  return [line.slice(0, colon).trim(), line.slice(colon + 1).trim()]
}

/**
 * A table cell: backslashes, then pipes escaped, newlines flattened.
 * Backslashes first, or `a\|b` would become `a\\|b`, whose pipe ends the
 * cell. A doubled backslash renders as one, so Windows paths still show
 * as written.
 */
function cell(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
}

function code(text: string): string {
  return `<code>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</code>`
}

/** The job summary as markdown: a heading, one table, and the error. */
export function renderSummary(data: SummaryData): string {
  const ok = data.error === undefined
  const rows: [string, string][] = data.plan.map(planRow)
  if (data.result) {
    rows.push(['Installed in', code(data.result.root)])
    rows.push([
      'Cache hit',
      `${data.result.source !== 'download'} (${SOURCES[data.result.source]})`
    ])
    rows.push([
      'Disk used',
      data.result.diskUsed === undefined
        ? 'unknown'
        : formatBytes(data.result.diskUsed)
    ])
  }
  rows.push(['Duration', formatDuration(data.durationMs)])
  if (data.logFile) rows.push(['Install log', code(data.logFile)])

  const lines = [
    ok
      ? `### ✅ ROCm ${data.version} installed`
      : `### ❌ ROCm ${data.version} install failed`,
    '',
    '| | |',
    '|---|---|',
    ...rows.map(([label, value]) => `| ${cell(label)} | ${cell(value)} |`)
  ]
  if (!ok) {
    lines.push(
      '',
      '<details><summary>Error</summary>',
      '',
      '```',
      (data.error ?? '').replace(/```/g, "'''"),
      '```',
      '',
      '</details>'
    )
  }
  return `${lines.join('\n')}\n`
}

/**
 * Bytes in the files under `dir`, without following symlinks (ROCm has
 * many, some pointing outside the prefix). Undefined if it cannot be read.
 */
export function prefixSize(dir: string): number | undefined {
  try {
    let total = 0
    const pending = [dir]
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      for (const entry of fs.readdirSync(next, { withFileTypes: true })) {
        const full = path.join(next, entry.name)
        if (entry.isDirectory()) pending.push(full)
        else if (entry.isFile()) total += fs.lstatSync(full).size
      }
    }
    return total
  } catch {
    return undefined
  }
}

/**
 * Append the summary to the job summary. Only a warning if that fails, e.g.
 * when GITHUB_STEP_SUMMARY is not set outside Actions.
 */
export async function writeSummary(data: SummaryData): Promise<void> {
  try {
    await core.summary.addRaw(renderSummary(data)).write()
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    core.warning(`Could not write the job summary: ${reason}`)
  }
}
