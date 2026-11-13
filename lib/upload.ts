import { promisify } from 'node:util'
import path from 'node:path'
import fs from 'fs-extra'
import FormData from 'form-data'
import { baseName, withRetry429, type DatasetRef, type XmlContext } from './utils.ts'

/**
 * Upload the csv file produced by process, to create a new dataset or to replace the file of an existing one.
 */
export const uploadFile = async ({ processingConfig, processingId, tmpDir, axios, log, patchConfig }: XmlContext) => {
  await log.step('Uploading the dataset')
  const name = baseName(processingConfig.url)
  const fileName = name + '.csv'
  const filePath = path.join(tmpDir, fileName)
  if (!fs.existsSync(filePath)) throw new Error(`The csv file to upload was not found (${fileName})`)
  const configDataset = processingConfig.dataset as DatasetRef

  // the form data streams the file, it is rebuilt on each attempt
  const postFile = async (url: string) => {
    const formData = new FormData()
    formData.append('title', configDataset.title || name)
    formData.append('extras', JSON.stringify({ processingId }))
    formData.append('file', fs.createReadStream(filePath), { filename: fileName })
    const contentLength = await promisify(formData.getLength.bind(formData))()
    return (await axios({
      headers: { ...formData.getHeaders(), 'content-length': contentLength },
      method: 'post',
      url,
      data: formData,
      maxContentLength: Infinity,
      maxBodyLength: Infinity
    })).data
  }

  await log.info(`Sending ${fileName}`)
  if (processingConfig.datasetMode === 'create') {
    const dataset = await withRetry429(() => postFile('api/v1/datasets/'), log)
    await log.info(`Dataset created, id="${dataset.id}", title="${dataset.title}"`)
    await patchConfig({ datasetMode: 'update', dataset: { id: dataset.id, title: dataset.title } })
  } else {
    await log.step('Checking the dataset')
    const existing = (await axios.get('api/v1/datasets/' + configDataset.id)).data
    if (!existing) throw new Error(`The dataset to update does not exist, id="${configDataset.id}"`)
    await log.info(`The dataset exists, id="${existing.id}", title="${existing.title}"`)
    const dataset = await withRetry429(() => postFile('api/v1/datasets/' + configDataset.id), log)
    await log.info(`Dataset updated, id="${dataset.id}", title="${dataset.title}"`)
  }
}

/**
 * Send the rows to a REST dataset in a single bulk request.
 */
export const uploadLines = async ({ processingConfig, axios, log }: XmlContext, rows: Record<string, any>[]) => {
  const dataset = processingConfig.dataset as DatasetRef
  await log.info(`Sending ${rows.length} lines to the dataset ${dataset.id}`)
  const resultBulk = (await withRetry429(() => axios({
    method: 'post',
    url: `api/v1/datasets/${dataset.id}/_bulk_lines`,
    data: rows,
    maxContentLength: Infinity,
    maxBodyLength: Infinity
  }), log)).data

  await log.info(`Lines sent: ${resultBulk.nbOk} ok, ${resultBulk.nbNotModified} not modified, ${resultBulk.nbErrors} in error`)
  if (resultBulk.nbErrors) {
    await log.error(`${resultBulk.nbErrors} lines were rejected by data-fair`)
    for (const error of resultBulk.errors) {
      await log.error(JSON.stringify(error))
    }
  }
}
