import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { execFile as execFileCb } from 'node:child_process'
import path from 'node:path'
import fs from 'fs-extra'
import { baseName, type XmlContext } from './utils.ts'

const execFile = promisify(execFileCb)

/**
 * Download the XML file (or a zip archive containing it) into tmpDir as `<name>.xml`.
 */
export default async ({ processingConfig, tmpDir, axios, log }: XmlContext) => {
  await log.step('Downloading the file')

  let res
  try {
    // the worker's axios follows no redirect by default, a remote source often redirects (http -> https, CDN)
    res = await axios.get(processingConfig.url, { responseType: 'stream', maxRedirects: 5, timeout: 60000 })
  } catch (err: any) {
    if ((err.status ?? err.response?.status) === 404) throw new Error(`File not found (HTTP 404): ${processingConfig.url}`)
    throw err
  }

  let extension = String(res.headers['content-type'] ?? '').split('/')[1]?.split(';')[0] ?? ''
  if (!['xml', 'zip'].includes(extension)) extension = 'xml'
  const fileName = baseName(processingConfig.url) + '.' + extension
  const file = path.join(tmpDir, fileName)

  // creating empty file before streaming seems to fix some weird bugs with NFS
  await fs.ensureFile(file)
  await log.info(`Downloading ${processingConfig.url} to ${fileName}`)
  await pipeline(res.data, fs.createWriteStream(file))
  await log.info(`Downloaded ${fileName} (${(await fs.stat(file)).size} bytes)`)

  if (extension === 'zip') {
    // Try to prevent weird bug with NFS by forcing syncing file before reading it
    const fd = await fs.open(file, 'r')
    await fs.fsync(fd)
    await fs.close(fd)

    await log.info(`Extracting the archive ${fileName}`)
    try {
      await execFile('unzip', ['-o', file, '-d', tmpDir])
      const files: string[] = []
      for (const f of await fs.readdir(tmpDir)) {
        // unzip restores symbolic links, reading one would expose a file of the worker
        if ((await fs.lstat(path.join(tmpDir, f))).isSymbolicLink()) await fs.remove(path.join(tmpDir, f))
        else files.push(f)
      }
      const xmlFiles = files.filter(f => f.endsWith('.xml'))
      const targetName = `${path.parse(fileName).name}.xml`
      for (const xmlFile of xmlFiles) {
        if (xmlFile !== targetName) {
          await fs.move(path.join(tmpDir, xmlFile), path.join(tmpDir, targetName), { overwrite: true })
          break
        }
      }
    } catch (err: any) {
      await log.warning(`Could not extract the archive ${fileName}`, err.stderr || err.message)
    }
    // remove the zip file
    await fs.remove(file)
  }
}
