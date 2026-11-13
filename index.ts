import type { PrepareFunction, RunFunction } from '@data-fair/lib-common-types/processings.js'
import type { ProcessingConfig } from './types/processingConfig/index.ts'

/**
 * Called when the processing config is saved: extra validation and secrets extraction.
 */
export const prepare: PrepareFunction<ProcessingConfig> = async (context) => {
  const prepare = (await import('./lib/prepare.ts')).default
  return prepare(context)
}

/**
 * Called when the processing is started: download the XML file, flatten it and upload the result.
 */
export const run: RunFunction<ProcessingConfig> = async (context) => {
  const { run } = await import('./lib/execute.ts')
  return run(context)
}

/**
 * Called when the processing is interrupted, run finishes shortly after without publishing anything.
 */
export const stop = async () => {
  const { stop } = await import('./lib/execute.ts')
  return stop()
}
