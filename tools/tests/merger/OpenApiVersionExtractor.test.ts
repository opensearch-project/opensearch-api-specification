/*
* Copyright OpenSearch Contributors
* SPDX-License-Identifier: Apache-2.0
*
* The OpenSearch Contributors require contributions made to
* this file be licensed under the Apache-2.0 license or a
* compatible open source license.
*/

import _ from 'lodash'
import OpenApiMerger from 'merger/OpenApiMerger'
import OpenApiVersionExtractor from 'merger/OpenApiVersionExtractor'
import fs from 'fs'
import tmp from 'tmp'
import { Logger, LogLevel } from 'Logger'
import { type OpenAPIV3_1 } from 'openapi-types'

describe('extract() from a merged API spec', () => {
  const merger = new OpenApiMerger('tools/tests/merger/fixtures/specs/opensearch')

  describe('1.3', () => {
    const extractor = new OpenApiVersionExtractor(merger.spec(), '1.3')

    describe('write_to', () => {
      let temp: tmp.DirResult;
      let filename: string;

      beforeEach(() => {
        temp = tmp.dirSync()
        filename = `${temp.name}/opensearch-openapi.yaml`
      })

      afterEach(() => {
        fs.unlinkSync(filename)
        temp.removeCallback()
      })

      test('writes a spec', () => {
        extractor.write_to(filename)
        expect(fs.readFileSync('./tools/tests/merger/fixtures/extractor/opensearch/expected_1.3.yaml', 'utf8'))
          .toEqual(fs.readFileSync(filename, 'utf8'))
      })
    })

    test('has matching responses', () => {
      const spec = extractor.extract()
      expect(_.keys(spec.paths?.['/index']?.get?.responses)).toEqual([
        '200', '201', '404', '500', '503', 'removed-2.0', 'removed-2.0-refs', 'added-1.3-removed-2.0'
      ])
    })
  })

  describe('2.0', () => {
    const extractor = new OpenApiVersionExtractor(merger.spec(), '2.0')

    test('has matching responses', () => {
      const spec = extractor.extract()
      expect(_.keys(spec.paths?.['/index']?.get?.responses)).toEqual([
        '200', '201', '404', '500', '503', 'added-2.0', 'removed-2.0-refs'
      ])
    })

    describe('write_to()', () => {
      let temp: tmp.DirResult;
      let filename: string;

      beforeEach(() => {
        temp = tmp.dirSync()
        filename = `${temp.name}/opensearch-openapi.yaml`
      })

      afterEach(() => {
        fs.unlinkSync(filename)
        temp.removeCallback()
      })

      test('writes a spec', () => {
        extractor.write_to(filename)
        expect(fs.readFileSync('./tools/tests/merger/fixtures/extractor/opensearch/expected_2.0.yaml', 'utf8'))
          .toEqual(fs.readFileSync(filename, 'utf8'))
      })
    })
  })

  describe('2.1', () => {
    const extractor = new OpenApiVersionExtractor(merger.spec(), '2.1')

    test('has matching responses', () => {
      const spec = extractor.extract()
      expect(_.keys(spec.paths?.['/index']?.get?.responses)).toEqual([
        '200', '201', '404', '500', '503', 'added-2.0', 'removed-2.0-refs', 'added-2.1'
      ])
    })
  })
})

describe('extract() relabels generic instantiations', () => {
  const ref = (name: string): Record<string, string> => ({ $ref: `#/components/schemas/${name}` })
  // StringTermsAggregate instantiates MultiBucketAggregate<StringTermsBucket> only through a property added in 2.0.
  const spec = (): any => ({
    openapi: '3.1.0',
    info: { title: 'test', version: '1.0.0' },
    paths: {
      '/agg': { get: { responses: { 200: { description: 'ok', content: { 'application/json': { schema: ref('StringTermsAggregate') } } } } } }
    },
    components: {
      schemas: {
        TBucket: { 'x-is-generic-type-parameter': true },
        MultiBucketAggregate: { type: 'object', properties: { buckets: { type: 'array', items: ref('TBucket') } } },
        StringTermsBucket: { type: 'object', properties: { key: { type: 'string' } } },
        StringTermsAggregate: {
          allOf: [
            ref('MultiBucketAggregate'),
            { type: 'object', properties: { buckets: { type: 'array', items: ref('StringTermsBucket'), 'x-version-added': '2.0' } } }
          ],
          'x-type-arguments': { TBucket: ref('StringTermsBucket') }
        }
      }
    }
  })

  test('keeps the label when the instantiating property is in the version', () => {
    const extracted: any = new OpenApiVersionExtractor(spec() as OpenAPIV3_1.Document, '2.0').extract()
    expect(extracted.components.schemas.StringTermsAggregate['x-type-arguments']).toEqual({ TBucket: ref('StringTermsBucket') })
  })

  test('replaces a stale label when the instantiating property is excluded', () => {
    const extracted: any = new OpenApiVersionExtractor(spec() as OpenAPIV3_1.Document, '1.3').extract()
    expect(extracted.components.schemas.StringTermsAggregate.allOf[1].properties).toEqual({})
    // Nothing binds TBucket any more, so the parameter is passed on (as in SearchResponse<TDocument>), and the 2.0
    // argument is gone.
    expect(extracted.components.schemas.StringTermsAggregate['x-type-arguments']).toEqual({ TBucket: ref('TBucket') })
  })

  test('warns about instantiations that can\'t be labeled in the version', () => {
    const source: any = spec()
    // in 2.0, buckets is StringTermsBucket[] in one branch and string[] in the other
    source.components.schemas.StringTermsAggregate.allOf[1] = {
      oneOf: [{ type: 'object', properties: { buckets: { type: 'array', items: ref('StringTermsBucket') } } },
        { type: 'object', properties: { buckets: { type: 'array', items: { type: 'string' } } } }]
    }
    const logger = new Logger(LogLevel.error)
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {})
    new OpenApiVersionExtractor(source as OpenAPIV3_1.Document, '2.0', logger).extract()
    expect(warn).toHaveBeenCalledWith('1 generic instantiations could not be labeled in the 2.0.0 spec; run with --verbose to list them.')
  })

  test('removes a stale label when the instantiation itself is excluded', () => {
    const source: any = spec()
    source.components.schemas.StringTermsAggregate.allOf[1]['x-version-added'] = '2.0'
    const extracted: any = new OpenApiVersionExtractor(source as OpenAPIV3_1.Document, '1.3').extract()
    expect(extracted.components.schemas.StringTermsAggregate.allOf).toEqual([ref('MultiBucketAggregate')])
    expect(extracted.components.schemas.StringTermsAggregate['x-type-arguments']).toBeUndefined()
  })
})
