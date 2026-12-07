// SPDX-License-Identifier: Apache-2.0

import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {z} from 'zod';
import {dataModel} from '../dataModel.ts';
import type {SurveyDraft} from '../surveyDraft.ts';
import {toolResult} from '../utils/_shared.ts';
import {conditionFieldIds} from '../utils/conditionReferences.ts';
import {fieldDependencies} from '../utils/fieldReferences.ts';

export function registerSurveyTools(server: McpServer, draft: SurveyDraft) {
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
              ? conditionFieldIds(section?.condition)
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
}
