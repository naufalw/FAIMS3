// SPDX-License-Identifier: Apache-2.0

import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type {RequestHandler} from 'express';
import type {SurveyDraft} from './surveyDraft.ts';
import {registerChoiceTools} from './tools/choiceTools.ts';
import {registerFieldTypeTools} from './tools/fieldTypes.ts';
import {registerFieldTools} from './tools/fields.ts';
import {registerFormTools} from './tools/forms.ts';
import {registerSectionTools} from './tools/sections.ts';
import {registerSurveyTools} from './tools/survey.ts';
import {registerSurveyValidationTool} from './tools/surveyValidation.ts';

/** Register the survey tools against the shared draft for one MCP connection. */
function createSurveyMcp(draft: SurveyDraft) {
  const server = new McpServer(
    {name: 'faims-survey-designer', version: '0.1.0'},
    {
      instructions:
        'Use field, section, and form CRUD tools for ordinary survey edits. Use update_field or update_section to change settings and visibility in one edit. Use migrate_choice_option_values for stored option value changes on one or more fields. Call list_choice_fields as needed, then preview the migration and apply the same plan with its digest. Use validate_survey_schema to check the draft or preflight a notebook bundle. Pass fieldId to check one field in its survey context. The advanced help text supports a full featured markdown, thus use headings and other formattings.',
    }
  );

  registerSurveyTools(server, draft);
  registerFormTools(server, draft);
  registerSectionTools(server, draft);
  registerFieldTypeTools(server);
  registerChoiceTools(server, draft);
  registerFieldTools(server, draft);
  registerSurveyValidationTool(server, draft);
  return server;
}

/**
 * Create a stateless HTTP handler for the survey MCP server.
 * Each request gets its own server and transport while sharing the draft;
 * localhost host and origin checks protect the endpoint from DNS rebinding.
 */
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
