import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {SurveyEditError, type SurveyDraft} from '../surveyDraft.ts';
import {dataModel, type NotebookDefinition} from '../dataModel.ts';
import {idSchema, sectionLocationSchema} from './_schema.ts';
import {edit, getSection, surveyToolError, toolResult} from './_shared.ts';

const {FieldDefinitionSchema, BaseFieldParametersSchema} = dataModel;

const {expectedRevision: revisionSchema, ...sectionLocation} =
  sectionLocationSchema;
const fieldLocation = {
  ...sectionLocation,
  fieldId: idSchema.describe('Existing field ID'),
};

function locateField(
  uiSpec: NotebookDefinition['uiSpec'],
  formId: string,
  sectionId: string,
  fieldId: string
) {
  const section = getSection(uiSpec, formId, sectionId);
  if (
    !section.fields.includes(fieldId) ||
    !Object.hasOwn(uiSpec.fields, fieldId)
  ) {
    throw new SurveyEditError(
      'invalid_edit',
      `Field "${fieldId}" is not in section "${sectionId}".`
    );
  }
  return {section, field: uiSpec.fields[fieldId]};
}

export function registerFieldTools(server: McpServer, draft: SurveyDraft) {
  server.registerTool(
    'create_field',
    {
      description:
        'Append a field to an existing section using a FAIMS field definition. Use get_survey to see examples. Field IDs are unique within the survey.',
      inputSchema: {
        ...sectionLocationSchema,
        fieldId: idSchema.describe('New field ID'),
        field: FieldDefinitionSchema.extend({
          'component-parameters': BaseFieldParametersSchema.partial({
            name: true,
          }).loose(),
        }).describe(
          'FAIMS field definition. The server sets component-parameters.name to the field ID.'
        ),
      },
      annotations: {destructiveHint: false, openWorldHint: false},
    },
    ({formId, sectionId, fieldId, field, expectedRevision}) =>
      edit(draft, expectedRevision, ({uiSpec}) => {
        const section = getSection(uiSpec, formId, sectionId);
        if (Object.hasOwn(uiSpec.fields, fieldId)) {
          throw new SurveyEditError(
            'invalid_edit',
            `Field "${fieldId}" already exists.`
          );
        }
        uiSpec.fields[fieldId] = {
          ...field,
          'component-parameters': {
            ...field['component-parameters'],
            name: fieldId,
          },
        };
        section.fields.push(fieldId);
      })
  );

  server.registerTool(
    'update_field',
    {
      description:
        'Update a field’s component parameters, such as label, required, or helperText. Unspecified parameters are kept.',
      inputSchema: {
        ...fieldLocation,
        expectedRevision: revisionSchema,
        parameters: BaseFieldParametersSchema.omit({name: true})
          .partial()
          .loose()
          .describe('Component parameter changes, excluding the storage ID'),
      },
      annotations: {openWorldHint: false},
    },
    ({formId, sectionId, fieldId, parameters, expectedRevision}) =>
      edit(draft, expectedRevision, ({uiSpec}) => {
        const {field} = locateField(uiSpec, formId, sectionId, fieldId);
        const current = field['component-parameters'];
        field['component-parameters'] = {
          ...current,
          ...parameters,
          name: current.name,
        };
      })
  );

  server.registerTool(
    'read_field',
    {
      description: 'Get a field definition and the current draft revision.',
      inputSchema: fieldLocation,
      annotations: {readOnlyHint: true, openWorldHint: false},
    },
    ({formId, sectionId, fieldId}) => {
      const {notebook, revision} = draft.read();
      try {
        const {field} = locateField(notebook.uiSpec, formId, sectionId, fieldId);
        return toolResult({formId, sectionId, fieldId, field, revision});
      } catch (error) {
        return surveyToolError(error, revision);
      }
    }
  );

  server.registerTool(
    'delete_field',
    {
      description:
        'Delete a field from its section and the survey. Rejects fields shared with another section.',
      inputSchema: {...fieldLocation, expectedRevision: revisionSchema},
      annotations: {destructiveHint: true, openWorldHint: false},
    },
    ({formId, sectionId, fieldId, expectedRevision}) =>
      edit(draft, expectedRevision, ({uiSpec}) => {
        const {section} = locateField(uiSpec, formId, sectionId, fieldId);
        const otherSection = Object.entries(uiSpec.views).find(
          ([id, view]) => id !== sectionId && view.fields.includes(fieldId)
        );
        if (otherSection) {
          throw new SurveyEditError(
            'invalid_edit',
            `Field "${fieldId}" is also used in section "${otherSection[0]}".`
          );
        }
        section.fields = section.fields.filter(id => id !== fieldId);
        delete uiSpec.fields[fieldId];
      })
  );
}
