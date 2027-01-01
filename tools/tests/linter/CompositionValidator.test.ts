/*
* Copyright OpenSearch Contributors
* SPDX-License-Identifier: Apache-2.0
*
* The OpenSearch Contributors require contributions made to
* this file be licensed under the Apache-2.0 license or a
* compatible open source license.
*/

import { Logger, LogLevel } from 'Logger'
import CompositionValidator from 'linter/CompositionValidator'
import UnionClassifier from 'merger/UnionClassifier'

const FIXTURE = './tools/tests/linter/fixtures/composition_validator'
const GUIDE = 'CLIENT_GENERATOR_GUIDE.md#schema-composition'

describe('CompositionValidator', () => {
  test('without an allow-list, reports every unclassified union and conflicting allOf properties', () => {
    const validator = new CompositionValidator(FIXTURE, new Logger(LogLevel.error))
    expect(validator.validate()).toEqual([
      {
        file: 'namespaces/_core.yaml',
        location: '#/components/requestBodies/adopt/content/application~1json/schema',
        message: `This oneOf/anyOf can't be classified for client generators. Give every branch a title, or add a discriminator (${GUIDE}).`
      },
      {
        file: 'schemas/animals.yaml',
        location: '#/components/schemas/Pet',
        message: `This oneOf/anyOf can't be classified for client generators. Give every branch a title, or add a discriminator (${GUIDE}).`
      },
      {
        file: 'schemas/animals.yaml',
        location: '#/components/schemas/Sized',
        message: `allOf members declare property 'size' as both number and string. Client generators can't satisfy both (${GUIDE}).`
      }
    ])
  })

  test('skips allow-listed unions, and reports allow-listed unions that are now classified', () => {
    const validator = new CompositionValidator(FIXTURE, new Logger(LogLevel.error), `${FIXTURE}/allowlist.yaml`)
    expect(validator.validate()).toEqual([
      {
        file: 'namespaces/_core.yaml',
        location: '#/components/requestBodies/adopt/content/application~1json/schema',
        message: `This oneOf/anyOf can't be classified for client generators. Give every branch a title, or add a discriminator (${GUIDE}).`
      },
      {
        file: 'schemas/animals.yaml',
        location: '#/components/schemas/NamedPet',
        message: `This union is now classified. Remove it from ${FIXTURE}/allowlist.yaml (${GUIDE}).`
      },
      {
        file: 'schemas/animals.yaml',
        location: '#/components/schemas/Sized',
        message: `allOf members declare property 'size' as both number and string. Client generators can't satisfy both (${GUIDE}).`
      }
    ])
  })

  test('warns, without failing, about properties next to a composition keyword', () => {
    const logger = new Logger(LogLevel.error)
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {})
    new CompositionValidator(FIXTURE, logger, `${FIXTURE}/allowlist.yaml`).validate()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(`schemas/animals.yaml #/components/schemas/Lookup: properties next to a composition keyword. Write them as an allOf member instead (${GUIDE}).`)
  })

  test('reports allOfs, unions and generic instantiations that are not in the canonical form', () => {
    const validator = new CompositionValidator('./tools/tests/linter/fixtures/composition_shapes', new Logger(LogLevel.error))
    expect(validator.validate()).toEqual([
      {
        file: 'schemas/shapes.yaml',
        location: '#/components/schemas/UndeclaredKey/allOf/1',
        message: `This oneOf/anyOf can't be classified for client generators. Give every branch a title, or add a discriminator (${GUIDE}).`
      },
      {
        file: 'schemas/shapes.yaml',
        location: '#/components/schemas/BaseLast',
        message: `A $ref follows an inline allOf member. List the bases ($ref members) first (${GUIDE}).`
      },
      {
        file: 'schemas/shapes.yaml',
        location: '#/components/schemas/ConstraintFirst',
        message: `A constraint precedes the member with own properties. List own properties before constraints (${GUIDE}).`
      },
      {
        file: 'schemas/shapes.yaml',
        location: '#/components/schemas/NestedAllOf',
        message: `An allOf member is itself an allOf. Merge its members into the outer allOf (${GUIDE}).`
      },
      {
        file: 'schemas/shapes.yaml',
        location: '#/components/schemas/TwoOwn',
        message: `Several allOf members declare their own properties. Declare them in one member (${GUIDE}).`
      },
      {
        file: 'schemas/shapes.yaml',
        location: '#/components/schemas/UnionInUnion/oneOf/0',
        message: `This union branch is itself a union. Give it a name, or flatten its branches into the outer union (${GUIDE}).`
      },
      {
        file: 'schemas/shapes.yaml',
        location: '#/components/schemas/MixedPair',
        message: `This instantiation of a generic type gives one type parameter two different schemas (${GUIDE}).`
      }
    ])
  })
})

describe('CompositionValidator.validate_shapes', () => {
  const validator = new CompositionValidator(FIXTURE, new Logger(LogLevel.error))
  const presence = (inner: Record<string, any>): Record<string, any> => ({
    components: { schemas: { shapes___Lookup: { oneOf: [{ required: ['id'] }, { required: ['query'], ...inner }], 'x-union-kind': 'presence' } } }
  })

  test('allows only presence constraints inside a presence constraint (C2)', () => {
    expect(validator.validate_shapes(presence({ anyOf: [{ required: ['a'] }, { required: ['b'] }], 'x-union-kind': 'presence' }))).toEqual([])
    expect(validator.validate_shapes(presence({ allOf: [{ anyOf: [{ required: ['a'] }, { required: ['b'] }], 'x-union-kind': 'presence' }] }))).toEqual([])
    expect(validator.validate_shapes(presence({ oneOf: [{ type: 'string' }, { type: 'number' }], 'x-union-kind': 'scalar' })).map((error) => error.location))
      .toEqual(['#/components/schemas/Lookup/oneOf/1'])
    expect(validator.validate_shapes(presence({ allOf: [{ oneOf: [{ $ref: '#/a' }, { $ref: '#/b' }], 'x-union-kind': 'tagged' }] })).map((error) => error.location))
      .toEqual(['#/components/schemas/Lookup/oneOf/1'])
  })
})

describe('CompositionValidator.find_vacuous_union', () => {
  const validator = new CompositionValidator(FIXTURE, new Logger(LogLevel.error))
  const classifier = new UnionClassifier({ Field: { type: 'string' } })
  const optional = (name: string): Record<string, any> => ({ type: 'object', properties: { [name]: { $ref: '#/components/schemas/Field' } } })

  test('reports an anyOf whose branches require nothing', () => {
    expect(validator.find_vacuous_union(classifier, { anyOf: [optional('field'), optional('script')] }))
      .toBe(`No branch of this anyOf requires anything, so it is a weaker form of optional properties. Declare 'field', 'script' as optional properties of the object instead (${GUIDE}).`)
  })

  test('leaves unions that constrain something', () => {
    // a presence constraint: each branch requires a key
    expect(validator.find_vacuous_union(classifier, { anyOf: [{ required: ['a'] }, { required: ['b'] }] })).toBeUndefined()
    // a branch that requires something
    expect(validator.find_vacuous_union(classifier, { anyOf: [optional('field'), { ...optional('script'), required: ['script'] }] })).toBeUndefined()
    // a oneOf: exactly one branch must match, which is a constraint
    expect(validator.find_vacuous_union(classifier, { oneOf: [optional('field'), optional('script')] })).toBeUndefined()
    // scalar branches
    expect(validator.find_vacuous_union(classifier, { anyOf: [{ type: 'string' }, { type: 'number' }] })).toBeUndefined()
    // branches with other keywords: not both, at least one property, not a property
    expect(validator.find_vacuous_union(classifier, { anyOf: [{ ...optional('a'), additionalProperties: false }, { ...optional('b'), additionalProperties: false }] })).toBeUndefined()
    expect(validator.find_vacuous_union(classifier, { anyOf: [{ ...optional('a'), minProperties: 1 }, optional('b')] })).toBeUndefined()
    expect(validator.find_vacuous_union(classifier, { anyOf: [{ ...optional('a'), not: { required: ['b'] } }, optional('b')] })).toBeUndefined()
    // branches that give one property different values: an enum
    expect(validator.find_vacuous_union(classifier, { anyOf: [{ properties: { kind: { const: 'x' } } }, { properties: { kind: { const: 'y' } } }] })).toBeUndefined()
  })
})
