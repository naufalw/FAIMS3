// SPDX-License-Identifier: Apache-2.0

import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type {RequestHandler} from 'express';
import {z} from 'zod';
import {dataModel} from './dataModel.ts';
import type {SurveyDraft} from './surveyDraft.ts';
import {toolResult} from './tools/_shared.ts';
import {registerChoiceTools} from './tools/choiceTools.ts';
import {fieldDependencies} from './tools/fieldReferences.ts';
import {registerFieldTypeTools} from './tools/fieldTypes.ts';
import {registerFieldTools} from './tools/fields.ts';
import {registerFormTools} from './tools/forms.ts';
import {registerSectionTools} from './tools/sections.ts';
import {registerSurveyValidationTool} from './tools/surveyValidation.ts';

function createSurveyMcp(draft: SurveyDraft) {
  const server = new McpServer(
    {name: 'faims-survey-designer', version: '0.1.0'},
    {
      instructions:
        'Use field, section, and form CRUD tools for ordinary survey edits. Use update_field_condition or update_section_condition for visibility. Use update_choice_option_value for stored option value changes on one field. For coordinated option migrations across multiple fields, call list_choice_fields as needed, then preview with migration_bulk_update_option_values before applying the same plan. Use validate_survey_schema to check the draft or preflight a notebook bundle.',
    }
  );

  server.registerTool(
    'get_survey_structure',
    {
      description:
        'Get the current draft revision and a nested outline of forms, sections, and fields with their IDs, labels, and field types.',
      inputSchema: {
        includeDependencies: z
          .boolean()
          .optional()
          .describe(
            'Include referenced field IDs for fields with dependencies in the same form'
          ),
      },
      annotations: {readOnlyHint: true, openWorldHint: false},
    },
    ({includeDependencies}) => {
      const {notebook, revision} = draft.read();
      const {viewsets, views, fields} = notebook.uiSpec;
      const forms = Object.entries(viewsets).map(([formId, form]) => {
        const formFields = includeDependencies
          ? new Set(dataModel.fieldIdsForViewset(notebook.uiSpec, formId))
          : undefined;
        return {
          formId,
          label: form.label ?? formId,
          sections: form.views.map(sectionId => {
            const section = Object.hasOwn(views, sectionId)
              ? views[sectionId]
              : undefined;
            const sectionDependencies = formFields
              ? dataModel.getDependantFields(section?.condition)
              : [];
            return {
              sectionId,
              label: section?.label ?? sectionId,
              fields: (section?.fields ?? []).map(fieldId => {
                const field = Object.hasOwn(fields, fieldId)
                  ? fields[fieldId]
                  : undefined;
                const dependencies =
                  field && formFields
                    ? [
                        ...new Set([
                          ...sectionDependencies,
                          ...fieldDependencies(field).flatMap(
                            reference => reference.fieldIds
                          ),
                        ]),
                      ].filter(
                        id => formFields.has(id) && Object.hasOwn(fields, id)
                      )
                    : [];
                return {
                  fieldId,
                  label: field?.['component-parameters'].label ?? fieldId,
                  fieldType: field
                    ? `${field['component-namespace']}::${field['component-name']}`
                    : null,
                  ...(dependencies.length ? {dependencies} : {}),
                };
              }),
            };
          }),
        };
      });
      return toolResult({revision, forms});
    }
  );

  registerFormTools(server, draft);
  registerSectionTools(server, draft);
  registerFieldTypeTools(server);
  registerChoiceTools(server, draft);
  registerFieldTools(server, draft);
  registerSurveyValidationTool(server, draft);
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
