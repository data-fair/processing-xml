import { strict as assert } from 'node:assert'
import { it, describe, before, after, beforeEach, afterEach } from 'node:test'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import testUtils from '@data-fair/lib-processing-dev/tests-utils.js'
import * as xmlPlugin from '../index.ts'

import processingConfigSchema from '../processing-config-schema.json' with { type: 'json' }

const fixturesDir = path.join(import.meta.dirname, 'fixtures')

type Received = { method: string, url: string, body: string }

/**
 * Runs the plugin against a local server that serves the fixtures and mimics the few data-fair routes used,
 * so that the whole run (download, flattening, upload) is checked without a data-fair instance.
 */
describe('XML processing', () => {
  const received: Received[] = []
  let onDownload: () => void = () => {}
  const server = http.createServer((req, res) => {
    const url = req.url!
    if (url.startsWith('/files/')) {
      onDownload()
      if (url === '/files/archive') {
        res.writeHead(200, { 'content-type': 'application/zip' })
        return fs.createReadStream(path.join(fixturesDir, 'archive.zip')).pipe(res)
      }
      if (url === '/files/records.xml') {
        res.writeHead(200, { 'content-type': 'text/xml; charset=utf-8' })
        return fs.createReadStream(path.join(fixturesDir, 'records.xml')).pipe(res)
      }
      if (url === '/files/redirect.xml') return res.writeHead(302, { location: '/files/records.xml' }).end()
      return res.writeHead(404).end()
    }
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      const pathname = url.split('?')[0]
      received.push({ method: req.method!, url, body: Buffer.concat(chunks).toString() })
      res.setHeader('content-type', 'application/json')
      if (pathname.endsWith('/schema')) {
        return res.end(JSON.stringify([
          { key: 'montant', type: 'number' },
          { key: 'dureeMois', type: 'integer' },
          { key: 'acheteur_id', type: 'string' }
        ]))
      }
      if (pathname.endsWith('/_bulk_lines')) {
        const lines = JSON.parse(Buffer.concat(chunks).toString())
        return res.end(JSON.stringify({ nbOk: lines.length, nbNotModified: 0, nbErrors: 0, errors: [] }))
      }
      if (pathname.startsWith('/api/v1/datasets/')) return res.end(JSON.stringify({ id: 'dataset-id', title: 'Dataset title' }))
      res.writeHead(404).end()
    })
  })
  let baseUrl: string
  let tmpDir: string

  const context = (processingConfig: Record<string, any>) => testUtils.context({
    processingConfig,
    processingId: 'processing-id',
    tmpDir
  }, { dataFairUrl: baseUrl, dataFairAPIKey: 'test' }, false)

  before(async () => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  beforeEach(() => {
    received.length = 0
    onDownload = () => {}
    // the worker gives each run a fresh tmpDir
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'processing-xml-'))
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  after(() => {
    server.close()
  })

  it('should expose a processing config schema for users', async () => {
    assert.equal(processingConfigSchema.type, 'object')
  })

  it('should create a dataset from an XML file', async () => {
    const ctx = context({ datasetMode: 'create', dataset: {}, url: `${baseUrl}/files/records.xml`, separateur: '-' })
    await xmlPlugin.run(ctx)

    assert.equal(received.length, 1)
    assert.equal(received[0].method, 'POST')
    assert.equal(received[0].url, '/api/v1/datasets/')
    const body = received[0].body
    assert.match(body, /name="title"\r\n\r\nrecords\r\n/)
    assert.match(body, /name="extras"\r\n\r\n\{"processingId":"processing-id"\}\r\n/)
    assert.match(body, /filename="records\.csv"/)
    assert.ok(body.includes('id,acheteur-id,acheteur-nom,montant,dureeMois,lieu-Val-typeCode,lieu-code\n'))
    assert.ok(body.includes('m1,22220001600327,Département des Côtes d\'Armor,12000.5,12,dep,22\n'))
    assert.deepEqual(ctx.processingConfig.dataset, { id: 'dataset-id', title: 'Dataset title' })
    assert.equal(ctx.processingConfig.datasetMode, 'update')
  })

  it('should follow a redirect of the source', async () => {
    const ctx = context({ datasetMode: 'create', dataset: { title: 'My title' }, url: `${baseUrl}/files/redirect.xml`, separateur: '/' })
    await xmlPlugin.run(ctx)
    assert.match(received[0].body, /name="title"\r\n\r\nMy title\r\n/)
    assert.ok(received[0].body.includes('id,acheteur/id,acheteur/nom,montant,dureeMois,lieu/Val/typeCode,lieu/code\n'))
  })

  it('should update the file of a dataset from a zip archive, ignoring symbolic links', async () => {
    const ctx = context({ datasetMode: 'update', dataset: { id: 'dataset-id', title: 'Existing' }, url: `${baseUrl}/files/archive`, separateur: '/' })
    await xmlPlugin.run(ctx)

    assert.deepEqual(received.map(r => `${r.method} ${r.url}`), ['GET /api/v1/datasets/dataset-id', 'POST /api/v1/datasets/dataset-id'])
    const body = received[1].body
    assert.match(body, /name="title"\r\n\r\nExisting\r\n/)
    assert.match(body, /filename="archive\.csv"/)
    // the archive.xml entry is a link to a file of the worker, the content of records.xml is used instead
    assert.ok(body.includes('m2,22220001600327'))
    assert.deepEqual(fs.readdirSync(tmpDir).filter(f => f.endsWith('.zip') || f.endsWith('.xml')), [])
  })

  it('should send typed lines to a REST dataset', async () => {
    const ctx = context({ datasetMode: 'lines', dataset: { id: 'rest-id', title: 'Rest' }, url: `${baseUrl}/files/records.xml`, separateur: '_' })
    await xmlPlugin.run(ctx)

    assert.deepEqual(received.map(r => `${r.method} ${r.url.split('?')[0]}`), ['GET /api/v1/datasets/rest-id/schema', 'POST /api/v1/datasets/rest-id/_bulk_lines'])
    const lines = JSON.parse(received[1].body)
    assert.equal(lines.length, 2)
    assert.deepEqual(lines[0], {
      id: 'm1',
      acheteur_id: '22220001600327',
      acheteur_nom: 'Département des Côtes d\'Armor',
      montant: 12000.5,
      dureeMois: 12,
      lieu_Val_typeCode: 'dep',
      lieu_code: '22'
    })
  })

  it('should fail clearly when the file does not exist', async () => {
    const ctx = context({ datasetMode: 'create', dataset: {}, url: `${baseUrl}/files/missing.xml`, separateur: '/' })
    await assert.rejects(xmlPlugin.run(ctx), /missing\.xml/)
    assert.equal(received.length, 0)
  })

  it('should not publish anything when stopped', async () => {
    onDownload = () => { xmlPlugin.stop() }
    const ctx = context({ datasetMode: 'create', dataset: {}, url: `${baseUrl}/files/records.xml`, separateur: '/' })
    await xmlPlugin.run(ctx)
    assert.equal(received.length, 0)
    assert.equal(ctx.processingConfig.datasetMode, 'create')
  })
})
