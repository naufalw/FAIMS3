// SPDX-License-Identifier: Apache-2.0

import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {z} from 'zod';
import {SurveyEditError, type SurveyDraft} from '../surveyDraft.ts';
import {
  formLocationSchema,
  idSchema,
  responseModeSchema,
} from '../utils/_schema.ts';
import {edit, getForm, surveyToolError, toolResult} from '../utils/_shared.ts';

const label = z.string().trim().min(1);

export function registerFormTools(server: McpServer, draft: SurveyDraft) {
  server.registerTool(
    'create_form',
    {
      description: 'Create a visible form with no sections.',
      inputSchema: {
        responseMode: responseModeSchema,
        ...formLocationSchema,
        formId: idSchema.describe('New form ID'),
        label,
      },
      annotations: {destructiveHint: false, openWorldHint: false},
    },
    ({formId, label, expectedRevision, responseMode}) =>
      edit(
        draft,
        expectedRevision,
        ({uiSpec}) => {
          if (Object.hasOwn(uiSpec.viewsets, formId)) {
            throw new SurveyEditError(
              'invalid_edit',
              `Form "${formId}" already exists.`
            );
          }
          uiSpec.viewsets[formId] = {label, views: []};
          if (!uiSpec.visible_types.includes(formId)) {
            uiSpec.visible_types.push(formId);
          }
        },
        responseMode
      )
  );

  server.registerTool(
    'read_form',
    {
      description: 'Get a form definition and the current draft revision.',
      inputSchema: {formId: formLocationSchema.formId},
      annotations: {readOnlyHint: true, openWorldHint: false},
    },
    ({formId}) => {
      const {notebook, revision} = draft.read();
      try {
        return toolResult({
          formId,
          form: getForm(notebook.uiSpec, formId),
          revision,
        });
      } catch (error) {
        return surveyToolError(error, revision);
      }
    }
  );

  server.registerTool(
    'update_form',
    {
      description: 'Change the label of an existing form.',
      inputSchema: {
        responseMode: responseModeSchema,
        ...formLocationSchema,
        label,
      },
      annotations: {destructiveHint: false, openWorldHint: false},
    },
    ({formId, label, expectedRevision, responseMode}) =>
      edit(
        draft,
        expectedRevision,
        ({uiSpec}) => {
          getForm(uiSpec, formId).label = label;
        },
        responseMode
      )
  );

  server.registerTool(
    'delete_form',
    {
      description:
        'Delete an empty form and remove it from the visible form list.',
      inputSchema: {...formLocationSchema, responseMode: responseModeSchema},
      annotations: {destructiveHint: true, openWorldHint: false},
    },
    ({formId, expectedRevision, responseMode}) =>
      edit(
        draft,
        expectedRevision,
        ({uiSpec}) => {
          if (getForm(uiSpec, formId).views.length > 0) {
            throw new SurveyEditError(
              'invalid_edit',
              `Form "${formId}" still contains sections.`
            );
          }
          const relatedField = Object.entries(uiSpec.fields).find(
            ([, field]) => field['component-parameters'].related_type === formId
          );
          if (relatedField) {
            throw new SurveyEditError(
              'invalid_edit',
              `Form "${formId}" is referenced by field "${relatedField[0]}".`
            );
          }
          uiSpec.visible_types = uiSpec.visible_types.filter(
            id => id !== formId
          );
          delete uiSpec.viewsets[formId];
        },
        responseMode
      )
  );
}
