/**
 * Compare the cache round-trip jobs in CI.yml: for each flow, how long the
 * "Install ROCm" step took without the cache, cold and warm.
 */
import { appendFileSync, readFileSync } from 'node:fs'

type Run = 'uncached' | 'cold' | 'warm'

interface Step {
  name: string
  conclusion: string | null
  started_at: string | null
  completed_at: string | null
}
interface Job {
  name: string
  steps?: Step[]
}

const JOB_NAME = /^Cache, (uncached|cold|warm) run on (.+)$/

/** Seconds the step took, 'failed', or undefined if it did not run. */
function took(step: Step | undefined): number | 'failed' | undefined {
  if (!step) return undefined
  if (step.conclusion === 'failure') return 'failed'
  if (step.conclusion !== 'success' || !step.started_at || !step.completed_at)
    return undefined
  return (Date.parse(step.completed_at) - Date.parse(step.started_at)) / 1000
}

type Row = Partial<Record<Run, number | 'failed'>>

const timings = new Map<string, Row>()
for (const line of readFileSync(0, 'utf8').split('\n')) {
  if (!line.trim()) continue
  const job = JSON.parse(line) as Job
  const match = JOB_NAME.exec(job.name)
  if (!match) continue
  const [, run, flow] = match as unknown as [string, Run, string]
  const step = job.steps?.find((s) => s.name === 'Install ROCm')
  const row = timings.get(flow) ?? {}
  const result = took(step)
  if (result !== undefined) row[run] = result
  timings.set(flow, row)
}

const cell = (s: number | 'failed' | undefined): string =>
  s === undefined ? '–' : s === 'failed' ? 'failed' : `${Math.round(s)} s`

const signed = (s: number): string =>
  `${s < 0 ? '−' : '+'}${Math.abs(Math.round(s))} s`

/** Warm against uncached decides commit 10; cold shows what saving costs. */
function verdict(row: Row): string {
  const { uncached, cold, warm } = row
  if (typeof uncached !== 'number' || typeof warm !== 'number')
    return 'no result'
  const parts = [
    warm < uncached ? 'warm faster' : 'warm not faster',
    `warm ${signed(warm - uncached)}`
  ]
  if (typeof cold === 'number') parts.push(`cold ${signed(cold - uncached)}`)
  return parts.join(', ')
}

const lines = [
  '### Install step: uncached vs cold vs warm',
  '',
  '| Flow | Uncached | Cold (download + save) | Warm (restore) | Result |',
  '| --- | --- | --- | --- | --- |',
  ...[...timings]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([flow, row]) =>
        `| ${flow} | ${cell(row.uncached)} | ${cell(row.cold)} | ` +
        `${cell(row.warm)} | ${verdict(row)} |`
    ),
  ''
]
const report = lines.join('\n')
console.log(report)
const summary = process.env['GITHUB_STEP_SUMMARY']
if (summary) appendFileSync(summary, report + '\n')
