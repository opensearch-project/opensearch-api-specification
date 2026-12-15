/*
* Copyright OpenSearch Contributors
* SPDX-License-Identifier: Apache-2.0
*
* The OpenSearch Contributors require contributions made to
* this file be licensed under the Apache-2.0 license or a
* compatible open source license.
*/

import fs from 'fs'
import os from 'os'
import path from 'path'
import CoverageCalculator from '../../src/coverage/CoverageCalculator'

describe('CoverageCalculator', () => {
  let dir: string

  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-')) })
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

  const write = (name: string, paths: Record<string, any>): string => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, JSON.stringify({ openapi: '3.1.0', info: { title: 't', version: '1' }, paths }))
    return file
  }

  test('matches cluster routes registered without a leading slash', () => {
    const cluster = write('cluster.yaml', {
      '_rules/{featureType}/': { get: {}, put: {} },
      '/_cat/health': { get: {} }
    })
    const spec = write('spec.yaml', {
      '/_rules/{feature_type}/': { get: {}, put: {} }
    })
    const output = path.join(dir, 'coverage.json')

    new CoverageCalculator(cluster, spec, output).calculate()

    const { counts, endpoints } = JSON.parse(fs.readFileSync(output, 'utf8')) as { counts: Record<string, number>, endpoints: Record<string, Record<string, string[]>> }
    expect(counts.covered).toBe(2)
    expect(counts.uncovered).toBe(1)
    expect(counts.specified_but_not_provided).toBe(0)
    expect(Object.keys(endpoints.covered)).toEqual(['/_rules/{}/'])
    expect(Object.keys(endpoints.uncovered)).toEqual(['/_cat/health'])
  })
})
