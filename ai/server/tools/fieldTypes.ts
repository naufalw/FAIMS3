// SPDX-License-Identifier: Apache-2.0

import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {z} from 'zod';
import {FieldSpecList} from '@faims3/forms';
import {toolResult} from '../utils/_shared.ts';

const fieldTypes = new Map(
  FieldSpecList.map(({namespace, name, returns, fieldPropsSchema}) => {
    const fieldType = `${namespace}::${name}`;
    return [
      fieldType,
      {summary: {fieldType, namespace, name, returns}, fieldPropsSchema},
    ];
  })
);

export function registerFieldTypeTools(server: McpServer) {
  server.registerTool(
    'list_field_types',
    {
      description:
        'List canonical FAIMS field types and their stored return types.',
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
        'Get the component identity, stored return type, and JSON Schema for configuring a FAIMS field. create_field fills in component-parameters.name from fieldId.',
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
      const entry = fieldTypes.get(fieldType);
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
