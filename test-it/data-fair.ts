import { strict as assert } from 'node:assert'
import { it, describe, before, after } from 'node:test'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import testUtils from '@data-fair/lib-processing-dev/tests-utils.js'
import * as xmlPlugin from '../index.ts'

const fixturesDir = path.join(import.meta.dirname, 'fixtures')

// these tests need a real data-fair instance, configured in config/local-test.mjs (gitignored)
const hasConfig = fs.existsSync(path.join(import.meta.dirname, '../config/local-test.mjs'))

describe('XML processing on a data-fair instance', { skip: !hasConfig && 'no config/local-test.mjs' }, () => {
  // serves the fixtures, the plugin downloads them from the test process
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/xml' })
    fs.createReadStream(path.join(fixturesDir, 'records.xml')).pipe(res)
  })
  let baseUrl: string
  let config: any
  let axios: any
  const createdIds: string[] = []

  const tmpDirs: string[] = []
  const context = (processingConfig: Record<string, any>) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'processing-xml-'))
    tmpDirs.push(tmpDir)
    return testUtils.context({ processingConfig, processingId: 'test-processing-xml', tmpDir }, config, false)
  }

  before(async () => {
    config = (await import('#config')).default
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  after(async () => {
    server.close()
    for (const id of createdIds) await axios.delete(`api/v1/datasets/${id}`)
    for (const tmpDir of tmpDirs) fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('should create then update a file dataset', async () => {
    const ctx = context({ datasetMode: 'create', dataset: { title: 'Test processing-xml' }, url: `${baseUrl}/records.xml`, separateur: '-' })
    axios = ctx.axios
    await xmlPlugin.run(ctx)
    assert.equal(ctx.processingConfig.datasetMode, 'update')
    createdIds.push(ctx.processingConfig.dataset.id)
    await ctx.ws.waitForJournal(ctx.processingConfig.dataset.id, 'finalize-end')

    const updateCtx = context({ ...ctx.processingConfig })
    await xmlPlugin.run(updateCtx)
    await updateCtx.ws.waitForJournal(ctx.processingConfig.dataset.id, 'finalize-end')
    ctx.ws.close()
    updateCtx.ws.close()
  })

  it('should send lines to a REST dataset', async () => {
    const ctx = context({})
    axios = ctx.axios
    const dataset = (await axios.post('api/v1/datasets', {
      isRest: true,
      title: 'Test processing-xml lines',
      schema: [{ key: 'id', type: 'string' }, { key: 'montant', type: 'number' }, { key: 'dureeMois', type: 'integer' }]
    })).data
    createdIds.push(dataset.id)
    Object.assign(ctx.processingConfig, { datasetMode: 'lines', dataset: { id: dataset.id, title: dataset.title }, url: `${baseUrl}/records.xml`, separateur: '_' })
    await xmlPlugin.run(ctx)
    ctx.ws.close()
  })
})
