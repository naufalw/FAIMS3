// SPDX-License-Identifier: Apache-2.0

import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type {RequestHandler} from 'express';
import type {SurveyDraft} from './surveyDraft.ts';
import {toolResult} from './tools/_shared.ts';
import {registerFieldTypeTools} from './tools/fieldTypes.ts';
import {registerFieldTools} from './tools/fields.ts';
import {registerFormTools} from './tools/forms.ts';
import {registerSectionTools} from './tools/sections.ts';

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

  registerFormTools(server, draft);
  registerSectionTools(server, draft);
  registerFieldTypeTools(server);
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
