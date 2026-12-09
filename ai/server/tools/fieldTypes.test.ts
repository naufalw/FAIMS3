// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {FieldSpecList} from '@faims3/forms';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {z} from 'zod';
import {registerFieldTypeTools} from './fieldTypes.ts';

const hiddenTypes = ['faims-custom::Checkbox', 'faims-custom::Select'];

test('lists descriptions and resolves each field type to its configuration details', async t => {
  const server = new McpServer({name: 'test', version: '1'});
  registerFieldTypeTools(server);
  const client = new Client({name: 'test', version: '1'});
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  t.after(async () => {
    await client.close();
    await server.close();
  });
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  const result = await client.callTool({name: 'list_field_types'});
  assert.equal(result.isError, undefined);
  const {fieldTypes} = z
    .object({
      fieldTypes: z.array(
        z.strictObject({
          fieldType: z.string(),
          name: z.string(),
          displayName: z.string().trim().min(1),
          description: z.string().trim().min(1),
        })
      ),
    })
    .parse(result.structuredContent);
  const expectedSpecs = FieldSpecList.filter(
    ({namespace, name}) => !hiddenTypes.includes(`${namespace}::${name}`)
  );
  assert.deepEqual(
    fieldTypes.map(({fieldType}) => fieldType),
    expectedSpecs.map(({namespace, name}) => `${namespace}::${name}`)
  );
  assert.partialDeepStrictEqual(
    fieldTypes.find(({fieldType}) => fieldType === 'faims-custom::RadioGroup'),
    {name: 'RadioGroup', displayName: 'Select single'}
  );

  for (const fieldType of hiddenTypes) {
    const details = await client.callTool({
      name: 'get_field_type',
      arguments: {fieldType},
    });
    assert.equal(details.isError, true);
    assert.ok(details.structuredContent);
    assert.partialDeepStrictEqual(details.structuredContent, {
      code: 'unknown_field_type',
    });
  }

  for (const [index, summary] of fieldTypes.entries()) {
    const details = await client.callTool({
      name: 'get_field_type',
      arguments: {fieldType: summary.fieldType},
    });
    assert.equal(details.isError, undefined);
    const {namespace, name, returns} = expectedSpecs[index];
    assert.equal(summary.name, name);
    assert.ok(details.structuredContent);
    assert.partialDeepStrictEqual(details.structuredContent, {
      ...summary,
      namespace,
      returns,
    });
    assert.ok(Object.hasOwn(details.structuredContent, 'parameters'));
  }
});
