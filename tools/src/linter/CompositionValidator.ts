/*
* Copyright OpenSearch Contributors
* SPDX-License-Identifier: Apache-2.0
*
* The OpenSearch Contributors require contributions made to
* this file be licensed under the Apache-2.0 license or a
* compatible open source license.
*/

import fs from 'fs'
import _ from 'lodash'
import OpenApiMerger from '../merger/OpenApiMerger'
import UnionClassifier from '../merger/UnionClassifier'
import UnionLabeler from '../merger/UnionLabeler'
import { read_yaml } from '../helpers'
import { type ValidationError } from '../types'
import { Logger, LogLevel } from '../Logger'

const GUIDE = 'CLIENT_GENERATOR_GUIDE.md#schema-composition'
const VACUOUS_BRANCH_KEYS = new Set(['type', 'properties', 'required', 'title', 'description'])
const PRIMITIVE_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'null'])

// Checks schema composition in the bundled spec, so that shapes client generators can't handle are caught on the
// spec pull request instead of in a client release. See the Schema Composition section of CLIENT_GENERATOR_GUIDE.md.
// - error: a oneOf/anyOf that can't be classified (no x-union-kind), unless it is on the allow-list of known ones
// - error: an allow-listed union that is now classified, so the allow-list only shrinks
// - error: allOf members that declare the same property with different primitive types (rule M3)
// - error: an anyOf allOf member none of whose branches requires anything: it is a weaker form of optional
//   properties, so its properties are optional properties of the object (written as such, nothing is left for a generator to drop)
// - error: a presence constraint that requires a property the object declares only inside the constraint; a generator
//   that reads the union as variants loses the property from the object (opensearch-java's TermsLookup)
// - warning: properties next to allOf/oneOf/anyOf (rule N1); the bundled spec rewrites them, but allOf is clearer
export default class CompositionValidator {
  logger: Logger
  root_folder: string
  allowlist_file: string | undefined

  constructor (root_folder: string, logger: Logger, allowlist_file?: string) {
    this.logger = logger
    this.root_folder = root_folder
    this.allowlist_file = allowlist_file
  }

  validate (): ValidationError[] {
    const merger = new OpenApiMerger(this.root_folder, new Logger(LogLevel.error))
    const spec = merger.spec() as Record<string, any>
    for (const location of merger.normalized_compositions) {
      const { file, location: source_location } = this.source_of(location.replaceAll(':', '___'))
      this.logger.warn(`${file} ${source_location}: properties next to a composition keyword. Write them as an allOf member instead (${GUIDE}).`)
    }
    return [
      ...this.validate_unions(spec),
      ...this.validate_conflicts(spec)
    ]
  }

  validate_unions (spec: Record<string, any>): ValidationError[] {
    const { unclassified } = new UnionLabeler().label(spec)
    const allowed = new Set(this.allowlist())
    const errors = unclassified
      .filter((location) => !allowed.has(location))
      .map((location) => this.error(location, `This oneOf/anyOf can't be classified for client generators. Give every branch a title, or add a discriminator (${GUIDE}).`))
    const still_unclassified = new Set(unclassified)
    const fixed = [...allowed].filter((location) => !still_unclassified.has(location))
      .map((location) => this.error(location, `This union is now classified. Remove it from ${this.allowlist_file} (${GUIDE}).`))
    return [...errors, ...fixed]
  }

  validate_conflicts (spec: Record<string, any>): ValidationError[] {
    const classifier = new UnionClassifier((spec.components?.schemas ?? {}) as Record<string, any>)
    const errors: ValidationError[] = []
    const visit = (node: any, location: string): void => {
      if (Array.isArray(node)) { node.forEach((item, index) => { visit(item, `${location}/${index}`) }); return }
      if (!_.isPlainObject(node)) return
      if (Array.isArray(node.allOf)) {
        const conflict = this.find_conflict(classifier, node.allOf as any[])
        if (conflict !== undefined) errors.push(this.error(location, conflict))
        ;(node.allOf as any[]).forEach((member, index) => {
          const vacuous = this.find_vacuous_union(classifier, member)
          if (vacuous !== undefined) errors.push(this.error(`${location}/allOf/${index}`, vacuous))
          const undeclared = this.find_undeclared_presence_keys(classifier, node.allOf as any[], index)
          if (undeclared !== undefined) errors.push(this.error(`${location}/allOf/${index}`, undeclared))
        })
      }
      for (const [key, value] of Object.entries(node as Record<string, any>)) {
        visit(value, `${location}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`)
      }
    }
    visit(spec.components, '#/components')
    visit(spec.paths, '#/paths')
    return errors
  }

  // Returns a message if an allOf member is an anyOf whose branches each only declare optional properties: an object
  // only has to match one branch, so the anyOf is a weaker form of optional properties (it checks the other branches'
  // properties only when that one fails), and the properties are optional properties of the object.
  find_vacuous_union (classifier: UnionClassifier, member: any): string | undefined {
    if (!_.isPlainObject(member) || !Array.isArray(member.anyOf) || member.anyOf.length < 2) return undefined
    // A branch with another keyword (additionalProperties: false, minProperties, not, …) constrains something.
    const plain = (member.anyOf as any[]).every((branch) => {
      const schema = classifier.dereference(branch)
      return _.isPlainObject(schema) && Object.keys(schema as object).every((k) => VACUOUS_BRANCH_KEYS.has(k) || k.startsWith('x-'))
    })
    if (!plain) return undefined
    const branches = (member.anyOf as any[]).map((branch) => classifier.resolve(branch))
    const vacuous = branches.every((branch) => !branch.is_scalar && !branch.has_composition && branch.required.length === 0 &&
      Object.keys(branch.properties).length > 0)
    if (!vacuous) return undefined
    // Branches that declare the same property (kind: const a | kind: const b) constrain its value.
    const names = branches.flatMap((branch) => Object.keys(branch.properties))
    if (_.uniq(names).length !== names.length) return undefined
    return `No branch of this anyOf requires anything, so it is a weaker form of optional properties. Declare ${names.map((n) => `'${n}'`).join(', ')} as optional properties of the object instead (${GUIDE}).`
  }

  // Returns a message if the allOf member at `index` is a presence constraint that requires a property the other
  // members don't declare, i.e. a property declared only in the constraint's branches. A presence constraint only
  // restricts which of the object's properties are set, so generators that ignore it, or read it as variants, keep
  // every property only if the object declares them. A constraint nested in a branch of another one (whose allOf has no
  // properties of its own) is left alone: the properties are those of the enclosing object.
  find_undeclared_presence_keys (classifier: UnionClassifier, members: any[], index: number): string | undefined {
    const member = members[index]
    if (!_.isPlainObject(member) || member['x-union-kind'] !== 'presence') return undefined
    const branches = (member.oneOf ?? member.anyOf) as any[] | undefined
    if (!Array.isArray(branches)) return undefined
    const declared = new Set(members.flatMap((other, i) => i === index ? [] : Object.keys(classifier.resolve(other).properties)))
    if (declared.size === 0) return undefined
    const missing = _.uniq(branches.flatMap((branch) => classifier.resolve(branch).required.filter((key) => !declared.has(key))))
    if (missing.length === 0) return undefined
    return `This presence constraint requires ${missing.map((n) => `'${n}'`).join(', ')}, which the object declares only inside the constraint. Declare ${missing.length === 1 ? 'it' : 'them'} as properties of the object, next to its other properties (${GUIDE}).`
  }

  // Returns a message if two allOf members declare a property with different primitive types.
  find_conflict (classifier: UnionClassifier, members: any[]): string | undefined {
    const seen = new Map<string, string>()
    for (const member of members) {
      for (const [name, property] of Object.entries(classifier.resolve(member).properties)) {
        const type = this.primitive_type(classifier.dereference(property))
        if (type === undefined) continue
        const existing = seen.get(name)
        if (existing !== undefined && existing !== type) {
          return `allOf members declare property '${name}' as both ${existing} and ${type}. Client generators can't satisfy both (${GUIDE}).`
        }
        seen.set(name, type)
      }
    }
    return undefined
  }

  primitive_type (schema: any): string | undefined {
    if (typeof schema?.type !== 'string' || !PRIMITIVE_TYPES.has(schema.type as string)) return undefined
    return schema.type === 'integer' ? 'number' : schema.type
  }

  allowlist (): string[] {
    if (this.allowlist_file === undefined || !fs.existsSync(this.allowlist_file)) return []
    const allowlist: { unclassified_unions?: string[] } = read_yaml(this.allowlist_file)
    return allowlist.unclassified_unions ?? []
  }

  // Maps a location in the bundled spec to the source file and location, like SchemasValidator does.
  source_of (location: string): { file: string, location: string } {
    const [, , section, key, ...rest] = location.split('/')
    const tail = rest.length > 0 ? `/${rest.join('/')}` : ''
    if (section === 'schemas') {
      const [category, name] = key.split('___')
      return { file: `schemas/${category}.yaml`, location: `#/components/schemas/${name}${tail}` }
    }
    if (section === 'requestBodies' || section === 'responses' || section === 'parameters') {
      const namespace = this.group_to_namespace(key.split('___')[0])
      const separator = section === 'responses' ? '@' : section === 'parameters' ? '::' : '___'
      return { file: `namespaces/${namespace}.yaml`, location: `#/components/${section}/${key.replace('___', separator)}${tail}` }
    }
    return { file: 'namespaces', location }
  }

  group_to_namespace (group: string): string {
    if (group === '_global') return '_global'
    const [, namespace] = group.split('.').reverse()
    return namespace ?? '_core'
  }

  error (location: string, message: string): ValidationError {
    return { ...this.source_of(location), message }
  }
}
