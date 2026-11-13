import type { RunFunction } from '@data-fair/lib-common-types/processings.js'
import type { ProcessingConfig } from '#types/processingConfig/index.ts'
import download from './download.ts'
import processXml, { setShouldBeStopped, isStopped } from './process.ts'
import { uploadFile, uploadLines } from './upload.ts'

export const stop = async (): Promise<void> => { setShouldBeStopped(true) }

export const run: RunFunction<ProcessingConfig> = async (context) => {
  const { processingConfig, log } = context
  setShouldBeStopped(false)

  await download(context)
  if (isStopped()) return

  const rows = await processXml(context)

  // a stopped run must never publish a truncated dataset
  if (isStopped()) {
    await log.warning('Processing interrupted, nothing was published')
    return
  }

  if (processingConfig.datasetMode === 'create' || processingConfig.datasetMode === 'update') {
    await uploadFile(context)
  } else if (processingConfig.datasetMode === 'lines') {
    await uploadLines(context, rows ?? [])
  }
}
