// SPDX-License-Identifier: Apache-2.0
import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {z} from 'zod';
import {SurveyEditError, type SurveyDraft} from '../surveyDraft.ts';
import {
  conditionSchema,
  formLocationSchema,
  idSchema,
  sectionLocationSchema,
  responseModeSchema,
} from '../utils/_schema.ts';
import {
  edit,
  getForm,
  getSection,
  surveyToolError,
  toolResult,
  validateFormCondition,
} from '../utils/_shared.ts';
import {rejectVisibilityCycle} from '../utils/visibilityCycles.ts';

const {expectedRevision, ...sectionLocation} = sectionLocationSchema;
const labelSchema = z.string().trim().min(1);

export function registerSectionTools(server: McpServer, draft: SurveyDraft) {
  server.registerTool(
    'create_section',
    {
      description:
        'Append a new section to an existing form. Section IDs are unique within the survey.',
      inputSchema: {
        responseMode: responseModeSchema,
        ...formLocationSchema,
        sectionId: idSchema.describe('New section ID'),
        label: labelSchema,
      },
      annotations: {destructiveHint: false, openWorldHint: false},
    },
    ({formId, sectionId, label, expectedRevision, responseMode}) =>
      edit(
        draft,
        expectedRevision,
        ({uiSpec}) => {
          const form = getForm(uiSpec, formId);
          if (Object.hasOwn(uiSpec.views, sectionId)) {
            throw new SurveyEditError(
              'invalid_edit',
              `Section "${sectionId}" already exists.`
            );
          }
          uiSpec.views[sectionId] = {label, fields: []};
          form.views.push(sectionId);
        },
        responseMode
      )
  );

  server.registerTool(
    'read_section',
    {
      description: 'Get a section definition and the current draft revision.',
      inputSchema: sectionLocation,
      annotations: {readOnlyHint: true, openWorldHint: false},
    },
    ({formId, sectionId}) => {
      const {notebook, revision} = draft.read();
      try {
        const section = getSection(notebook.uiSpec, formId, sectionId);
        return toolResult({formId, sectionId, section, revision});
      } catch (error) {
        return surveyToolError(error, revision);
      }
    }
  );

  server.registerTool(
    'update_section',
    {
      description: 'Change the label of an existing section.',
      inputSchema: {
        responseMode: responseModeSchema,
        ...sectionLocationSchema,
        label: labelSchema,
      },
      annotations: {destructiveHint: false, openWorldHint: false},
    },
    ({formId, sectionId, label, expectedRevision, responseMode}) =>
      edit(
        draft,
        expectedRevision,
        ({uiSpec}) => {
          getSection(uiSpec, formId, sectionId).label = label;
        },
        responseMode
      )
  );

  server.registerTool(
    'update_section_condition',
    {
      description:
        'Replace a section’s visibility condition or clear it with null. Supports same-form, parent-record, linked-record, and notebook metadata references.',
      inputSchema: {
        responseMode: responseModeSchema,
        ...sectionLocationSchema,
        condition: conditionSchema,
      },
      annotations: {destructiveHint: false, openWorldHint: false},
    },
    ({formId, sectionId, expectedRevision, condition, responseMode}) =>
      edit(
        draft,
        expectedRevision,
        notebook => {
          const {uiSpec} = notebook;
          const section = getSection(uiSpec, formId, sectionId);
          validateFormCondition(notebook, formId, condition);
          if (condition === null) {
            delete section.condition;
          } else {
            section.condition = condition;
          }
          rejectVisibilityCycle(uiSpec, {kind: 'section', id: sectionId});
        },
        responseMode
      )
  );

  server.registerTool(
    'delete_section',
    {
      description: 'Delete an empty section that belongs to only one form.',
      inputSchema: {
        responseMode: responseModeSchema,
        ...sectionLocation,
        expectedRevision,
      },
      annotations: {destructiveHint: true, openWorldHint: false},
    },
    ({formId, sectionId, expectedRevision, responseMode}) =>
      edit(
        draft,
        expectedRevision,
        ({uiSpec}) => {
          const section = getSection(uiSpec, formId, sectionId);
          if (section.fields.length > 0) {
            throw new SurveyEditError(
              'invalid_edit',
              `Section "${sectionId}" still contains fields.`
            );
          }
          const otherForm = Object.entries(uiSpec.viewsets).find(
            ([id, form]) => id !== formId && form.views.includes(sectionId)
          );
          if (otherForm) {
            throw new SurveyEditError(
              'invalid_edit',
              `Section "${sectionId}" is also used in form "${otherForm[0]}".`
            );
          }
          const form = getForm(uiSpec, formId);
          form.views = form.views.filter(id => id !== sectionId);
          delete uiSpec.views[sectionId];
        },
        responseMode
      )
  );
}
