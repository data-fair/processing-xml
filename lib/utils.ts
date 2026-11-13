import type { ProcessingContext } from '@data-fair/lib-common-types/processings.js'
import type { ProcessingConfig } from '#types/processingConfig/index.ts'
import path from 'node:path'

export type XmlContext = ProcessingContext<ProcessingConfig>

/** The dataset reference stored in the config (only a title in create mode). */
export type DatasetRef = { id?: string, title?: string }

/**
 * Name of the downloaded file, without extension, taken from the last segment of the url path.
 * The url path is not decoded, so the name can not contain a directory separator.
 */
export const baseName = (url: string) => path.basename(path.parse(new URL(url).pathname).name)

/**
 * The worker does not retry POST requests to data-fair: retry them on HTTP 429 (rate limiting),
 * the request was then not processed. `fn` is a thunk so that the body (a stream) is rebuilt on each attempt.
 */
export const withRetry429 = async <T>(fn: () => Promise<T>, log: XmlContext['log'], retries = 3, delayMs = 10000): Promise<T> => {
  let attempt = 0
  while (true) {
    try {
      return await fn()
    } catch (err: any) {
      const status = err?.status ?? err?.response?.status
      if (status !== 429 || attempt >= retries) throw err
      attempt++
      await log.warning(`429 reçu de data-fair, pause de ${delayMs / 1000}s avant nouvelle tentative (${attempt}/${retries})`)
      await new Promise(resolve => setTimeout(resolve, delayMs))
    }
  }
}
