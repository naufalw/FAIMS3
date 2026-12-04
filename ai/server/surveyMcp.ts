// SPDX-License-Identifier: Apache-2.0

import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type {RequestHandler} from 'express';
import {z} from 'zod';
import {SurveyEditError, type SurveyDraft} from './surveyDraft.ts';
import {formLocationSchema, idSchema} from './tools/_schema.ts';
import {edit, getForm, toolResult} from './tools/_shared.ts';
import {registerFieldTools} from './tools/fields.ts';

function createSurveyMcp(draft: SurveyDraft) {
  const server = new McpServer({
    name: 'faims-survey-designer',
    version: '0.1.0',
  });

  server.registerTool(
    'get_survey',
    {
      description: 'Get the full survey draft and its current revision.',
      inputSchema: {},
      annotations: {readOnlyHint: true, openWorldHint: false},
    },
    () => toolResult(draft.read())
  );

  server.registerTool(
    'add_section',
    {
      description:
        'Append a new section to an existing form. Section IDs are unique within the survey.',
      inputSchema: {
        ...formLocationSchema,
        sectionId: idSchema.describe('New section ID'),
        label: z.string().trim().min(1),
      },
      annotations: {destructiveHint: false, openWorldHint: false},
    },
    ({formId, sectionId, label, expectedRevision}) =>
      edit(draft, expectedRevision, ({uiSpec}) => {
        const form = getForm(uiSpec, formId);
        if (Object.hasOwn(uiSpec.views, sectionId)) {
          throw new SurveyEditError(
            'invalid_edit',
            `Section "${sectionId}" already exists.`
          );
        }
        uiSpec.views[sectionId] = {label, fields: []};
        form.views.push(sectionId);
      })
  );

  registerFieldTools(server, draft);
  return server;
}

export function serveSurveyMcp(draft: SurveyDraft): RequestHandler {
  return (request, response, next) => {
    const server = createSurveyMcp(draft);
    const hosts = ['127.0.0.1', 'localhost'].map(
      host => `${host}:${request.socket.localPort}`
    );
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      enableDnsRebindingProtection: true,
      allowedHosts: hosts,
      allowedOrigins: hosts.map(host => `http://${host}`),
    });

    response.once('close', () => {
      void server
        .close()
        .catch(error => console.error('Failed to close MCP server', error));
    });
    void server
      .connect(transport)
      .then(() => transport.handleRequest(request, response))
      .catch(next);
  };
}
