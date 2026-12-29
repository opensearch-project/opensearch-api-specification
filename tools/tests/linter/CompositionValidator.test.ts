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

describe('CompositionValidator.find_undeclared_presence_keys', () => {
  const validator = new CompositionValidator(FIXTURE, new Logger(LogLevel.error))
  const classifier = new UnionClassifier({ Base: { type: 'object', properties: { id: { type: 'string' } } } })
  const object = { type: 'object', properties: { index: { type: 'string' }, id: { type: 'string' }, query: { type: 'object' } } }
  const presence = (...branches: any[]): Record<string, any> => ({ oneOf: branches, 'x-union-kind': 'presence' })

  test('reports properties declared only inside the constraint', () => {
    // TermsLookup on main before #1413
    const members = [{ type: 'object', properties: { index: { type: 'string' } } },
      presence({ type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, { type: 'object', properties: { query: { type: 'object' } }, required: ['query'] })]
    expect(validator.find_undeclared_presence_keys(classifier, members, 1))
      .toBe(`This presence constraint requires 'id', 'query', which the object declares only inside the constraint. Declare them as properties of the object, next to its other properties (${GUIDE}).`)
  })

  test('leaves constraints on properties the object declares', () => {
    // WorkloadGroupResourceLimits: the branches only require
    expect(validator.find_undeclared_presence_keys(classifier, [object, presence({ required: ['id'] }, { required: ['query'] })], 1)).toBeUndefined()
    // SemanticProperty: the branches repeat properties the object declares
    expect(validator.find_undeclared_presence_keys(classifier, [object, presence({ properties: { id: { type: 'string' } }, required: ['id'] }, { required: ['query'] })], 1)).toBeUndefined()
    // a property declared by a base
    expect(validator.find_undeclared_presence_keys(classifier, [{ $ref: '#/components/schemas/Base' }, presence({ required: ['id'] })], 1)).toBeUndefined()
    // a constraint nested in a branch of another one: its allOf declares no properties
    expect(validator.find_undeclared_presence_keys(classifier, [{ required: ['source'] }, presence({ required: ['lang'] }, { required: ['params'] })], 1)).toBeUndefined()
    // other unions and other members
    expect(validator.find_undeclared_presence_keys(classifier, [object, { oneOf: [{ required: ['x'] }], 'x-union-kind': 'titled' }], 1)).toBeUndefined()
    expect(validator.find_undeclared_presence_keys(classifier, [object, presence({ required: ['id'] })], 0)).toBeUndefined()
  })
})
