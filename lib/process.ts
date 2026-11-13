import path from 'node:path'
import fs from 'fs-extra'
import xml2js from 'xml2js'
import dot from 'dot-object'
import { json2csv } from 'json-2-csv'
import { baseName, type DatasetRef, type XmlContext } from './utils.ts'

const parser = new xml2js.Parser({ explicitRoot: false, explicitArray: false, attrkey: 'Val', mergeAttrs: false })

type Row = Record<string, any>

let shouldBeStopped = false
export const setShouldBeStopped = (v: boolean) => { shouldBeStopped = v }
export const isStopped = () => shouldBeStopped

/**
 * Flatten the nested objects of a record, except the deepest ones (objects with no object child are kept as is).
 */
const flatten = function (obj: any, separateur: string) {
  const flatObj: Row = {}

  // Recursive function to process each property of the object
  function flattenRecursive (obj: any, prefix = '') {
    // Loop through all properties of the object
    for (const prop in obj) {
      let test = false
      // Check if the object contains an object, if not, we keep the property
      for (const prop2 in obj[prop]) {
        if (typeof (obj[prop][prop2]) === 'object') {
          test = true
        }
      }
      if (typeof obj[prop] === 'object' && obj[prop] !== null && test) {
        // Recursive call to process the object
        flattenRecursive(obj[prop], prefix + prop + separateur)
      } else {
        // Process simple properties
        flatObj[prefix + prop] = obj[prop]
      }
    }
  }

  flattenRecursive(obj)

  return flatObj
}

/**
 * Flatten all the nested objects of a record (arrays are kept as is).
 */
const flattenObject = function (obj: Row, prefix = '', separateur: string): Row {
  return Object.keys(obj).reduce((acc: Row, k) => {
    const pre = prefix.length ? prefix + separateur : ''
    if (typeof obj[k] === 'object' && obj[k] !== null && !Array.isArray(obj[k])) {
      Object.assign(acc, flattenObject(obj[k], pre + k, separateur))
    } else {
      acc[pre + k] = obj[k]
    }
    return acc
  }, {})
}

/**
 * Parse the downloaded XML file and turn its records into flat rows.
 * In create/update mode the rows are written to `<name>.csv` in tmpDir, in lines mode they are returned, typed after the dataset schema.
 */
export default async ({ processingConfig, tmpDir, axios, log }: XmlContext): Promise<Row[] | undefined> => {
  await log.step('Processing the file')
  const separateur = processingConfig.separateur || '/'
  const tab: Row[] = []
  const fileName = baseName(processingConfig.url)
  const data = await fs.readFile(path.join(tmpDir, fileName + '.xml'))
  await log.info(`Read ${fileName}.xml (${data.length} bytes)`)
  const result = await parser.parseStringPromise(data)
  await log.info('XML parsed')
  const obj = dot.dot(result)
  dot.object(obj)
  const nb = Object.keys(obj).length
  for (const key in obj) {
    if (key !== 'Val' || nb === 1) {
      for (const key2 in obj[key]) {
        if (shouldBeStopped) return
        obj[key][key2] = flatten(obj[key][key2], separateur)
        tab.push(obj[key][key2])
      }
    }
  }
  await log.info(`${tab.length} records found`)
  if (processingConfig.datasetMode === 'create' || processingConfig.datasetMode === 'update') {
    const csv = json2csv(tab)
    await log.info('Records converted to csv')
    // only the header line uses the separator, avoid splitting and joining every line of a large csv
    const headerEnd = csv.indexOf('\n') === -1 ? csv.length : csv.indexOf('\n')
    const newCsv = csv.slice(0, headerEnd).replace(/\./g, separateur) + csv.slice(headerEnd)
    const fileNameCSV = fileName + '.csv'
    await fs.writeFile(path.join(tmpDir, fileNameCSV), newCsv)
    await log.info(`Csv file created (${fileNameCSV})`)
    await fs.remove(path.join(tmpDir, fileName + '.xml'))
  } else if (processingConfig.datasetMode === 'lines') {
    await log.step('Preparing the lines of the dataset (incremental update)')
    for (let i = 0; i < tab.length; i++) {
      tab[i] = flattenObject(tab[i], '', separateur)
    }
    const dataset = processingConfig.dataset as DatasetRef
    const datasetSchema = await axios.get(`api/v1/datasets/${dataset.id}/schema`, {
      params: {
        mimeType: 'application/json',
        enum: false,
        calculated: false
      }
    })
    // when a key appears several times in the schema, the last occurrence wins
    const expectedTypes = new Map<string, string | undefined>()
    // the values of a key whose column type is not supported are skipped, warn once per key
    const unsupported = new Map<string, string | undefined>()
    for (const field of datasetSchema.data) expectedTypes.set(field.key, field.type)

    for (let i = 0; i < tab.length; i++) {
      if (shouldBeStopped) return
      const lines = tab[i]
      const newLines: Row = {}

      for (const [key, value] of Object.entries(lines)) {
        const expectedType = expectedTypes.has(key) ? expectedTypes.get(key) : 'string'

        let validatedValue
        if (expectedType !== String(typeof (value))) {
          switch (expectedType) {
            case 'string':
              validatedValue = String(value)
              break
            case 'number':
              validatedValue = Number(value)
              break
            case 'boolean':
              validatedValue = Boolean(value)
              break
            case 'array':
              validatedValue = Array.isArray(value) ? value : [value]
              break
            case 'integer':
              validatedValue = parseInt(value)
              break
            default:
              // unknown type, the value is skipped
              unsupported.set(key, expectedType)
              continue
          }
        } else {
          validatedValue = value
        }
        newLines[key] = validatedValue
      }
      tab[i] = newLines
    }
    for (const [key, type] of unsupported) {
      await log.warning(`The type "${type}" of the column "${key}" is not supported, its values are ignored`)
    }
    return tab
  }
}
