// SPDX-License-Identifier: Apache-2.0

import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {z} from 'zod';
import {
  FieldSpecList,
  fieldTypeDescriptions,
  fieldTypeDisplayNames,
} from '@faims3/forms';
import {toolResult} from '../utils/_shared.ts';

// These legacy components remain registered for existing notebooks.
export const legacyChoiceFieldTypes: ReadonlySet<string> = new Set([
  'faims-custom::Checkbox',
  'faims-custom::Select',
]);

const computedExpressionSyntax = [
  'Set component-parameters.expression to a single expression.',
  'Use single braces around field storage IDs, such as {f_a1b2c3}. Use the exact IDs from the form.',
  'Use {_PARENT.field-id} for a parent field, {link-field-id.target-field-id} for a single-link Related Records field, and {_METADATA.key} for custom notebook metadata (text).',
  'Use {_CONSTANT.PI} or {_CONSTANT.E} for numeric constants.',
  "Use + - * / % ^ for arithmetic (^ raises to a power), parentheses for grouping, and & to join text. Quote text literals, for example 'plot'.",
  'Use < > <= >= for two numbers or two text values, == and != for matching types, and && || ! for booleans.',
  'Use condition ? ifTrue : ifFalse with a boolean condition and two branches of the same type. Expression types are strict.',
  'Other computed fields in the same form can be referenced when the dependencies are acyclic.',
].join('\n');

const advancedSelectSyntax = [
  'Set component-parameters.ElementProps.optiontree to an array of option nodes.',
  'For compatibility with the Designer, include name and children on each node. Use an empty children array for a leaf. The type and label properties are optional.',
  'In this two-level example, the first branch stops at Level 1. The second branch contains Level 2 and its child, Level 2.1.',
  JSON.stringify(
    [
      {name: 'Level 1', label: 'example', type: 'image', children: []},
      {name: 'Level 2', children: [{name: 'Level 2.1', children: []}]},
    ],
    null,
    2
  ),
].join('\n');

const syntaxByFieldType = new Map([
  [
    'faims-custom::ComputedNumber',
    `${computedExpressionSyntax}\nThe result must be a number. Examples: {width-id} * {length-id} and {depth-id} > 0 ? {depth-id} * 12 : 0.`,
  ],
  [
    'faims-custom::ComputedText',
    `${computedExpressionSyntax}\nThe result must be text. Examples: {site-code-id} & '-A' and {depth-id} > 0 ? 'Deep' : 'Shallow'.`,
  ],
  ['faims-custom::AdvancedSelect', advancedSelectSyntax],
]);

// Match the Designer's settings for new relationship fields in an unlinked form.
const defaultParametersByFieldType = new Map<string, Record<string, unknown>>([
  [
    'faims-custom::RelatedRecordSelector',
    {
      related_type: '',
      relation_type: 'faims-core::Child',
      multiple: false,
      allowLinkToExisting: false,
      hideCreateAnotherButton: true,
    },
  ],
  ['faims-custom::ParentFieldDisplay', {parentFieldId: ''}],
]);

const fieldTypes = new Map(
  FieldSpecList.filter(
    ({namespace, name}) => !legacyChoiceFieldTypes.has(`${namespace}::${name}`)
  ).map(({namespace, name, returns, fieldPropsSchema}) => {
    const fieldType = `${namespace}::${name}`;
    const syntax = syntaxByFieldType.get(fieldType);
    return [
      fieldType,
      {
        summary: {
          fieldType,
          name,
          displayName: fieldTypeDisplayNames[fieldType],
          description: fieldTypeDescriptions[fieldType],
        },
        namespace,
        returns,
        fieldPropsSchema,
        defaultParameters: defaultParametersByFieldType.get(fieldType),
        syntax,
      },
    ];
  })
);

export function getCreatableFieldType(fieldType: string) {
  return fieldTypes.get(fieldType);
}

export function registerFieldTypeTools(server: McpServer) {
  server.registerTool(
    'list_field_types',
    {
      description:
        'List canonical FAIMS field type IDs, their display names, and short descriptions. Use get_field_type for the component namespace, stored return type, and configuration schema.',
      inputSchema: {},
      annotations: {readOnlyHint: true, openWorldHint: false},
    },
    () =>
      toolResult({
        fieldTypes: Array.from(fieldTypes.values(), ({summary}) => summary),
      })
  );

  server.registerTool(
    'get_field_type',
    {
      description:
        'Get the component identity, display name, return type, and JSON Schema for configuring a FAIMS field, plus syntax guidance for computed fields and AdvancedSelect. Pass fieldType and the desired configuration to create_field. Any listed defaultParameters are applied automatically for omitted settings.',
      inputSchema: {
        fieldType: z
          .string()
          .trim()
          .min(1)
          .describe('Field type from list_field_types'),
      },
      annotations: {readOnlyHint: true, openWorldHint: false},
    },
    ({fieldType}) => {
      const entry = getCreatableFieldType(fieldType);
      if (!entry) {
        return toolResult(
          {
            code: 'unknown_field_type',
            message: `Unknown field type "${fieldType}". Use list_field_types to find supported types.`,
          },
          true
        );
      }
      return toolResult({
        ...entry.summary,
        namespace: entry.namespace,
        returns: entry.returns,
        ...(entry.defaultParameters && {
          defaultParameters: entry.defaultParameters,
        }),
        ...(entry.syntax ? {syntax: entry.syntax} : {}),
        parameters: entry.fieldPropsSchema
          ? z.toJSONSchema(entry.fieldPropsSchema, {
              io: 'input',
              unrepresentable: 'any',
            })
          : null,
      });
    }
  );
}
