import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {SurveyEditError, type SurveyDraft} from '../surveyDraft.ts';
import {dataModel, type NotebookDefinition} from '../dataModel.ts';
import {
  conditionSchema,
  idSchema,
  sectionLocationSchema,
  responseModeSchema,
} from '../utils/_schema.ts';
import {
  edit,
  getSection,
  surveyToolError,
  toolResult,
  validateFormCondition,
} from '../utils/_shared.ts';
import {changesExistingOptionValues} from '../utils/choiceValues.ts';
import {findFieldReferences} from '../utils/fieldReferences.ts';
import {validateFieldIssues} from '../utils/surveyValidation.ts';
import {rejectVisibilityCycle} from '../utils/visibilityCycles.ts';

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
        'Append a field to an existing section using a FAIMS field definition. Use get_field_type to see the field configuration schema. Field IDs are unique within the survey.',
      inputSchema: {
        responseMode: responseModeSchema,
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
    ({formId, sectionId, fieldId, field, expectedRevision, responseMode}) =>
      edit(
        draft,
        expectedRevision,
        ({uiSpec}) => {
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
          rejectVisibilityCycle(uiSpec, {kind: 'field', id: fieldId});
        },
        responseMode
      )
  );

  server.registerTool(
    'update_field',
    {
      description:
        'Update a field’s component parameters, such as label, required, or helperText. Unspecified parameters are kept. Use update_choice_option_value to change a stored choice value.',
      inputSchema: {
        responseMode: responseModeSchema,
        ...fieldLocation,
        expectedRevision: revisionSchema,
        parameters: BaseFieldParametersSchema.omit({name: true})
          .partial()
          .loose()
          .describe('Component parameter changes, excluding the storage ID'),
      },
      annotations: {openWorldHint: false},
    },
    ({
      formId,
      sectionId,
      fieldId,
      parameters,
      expectedRevision,
      responseMode,
    }) =>
      edit(
        draft,
        expectedRevision,
        ({uiSpec}) => {
          const {field} = locateField(uiSpec, formId, sectionId, fieldId);
          if (changesExistingOptionValues(field, parameters)) {
            throw new SurveyEditError(
              'invalid_edit',
              'Use update_choice_option_value to change stored values in one field, or migration_bulk_update_option_values for a coordinated migration. These tools check and update references.'
            );
          }
          const current = field['component-parameters'];
          field['component-parameters'] = {
            ...current,
            ...parameters,
            name: current.name,
          };
        },
        responseMode
      )
  );

  server.registerTool(
    'update_field_condition',
    {
      description:
        'Replace a field’s visibility condition or clear it with null. A basic condition is {"operator":"equal","field":"other-field-id","value":"yes"}. Supports same-form, parent-record, linked-record, and notebook metadata references.',
      inputSchema: {
        responseMode: responseModeSchema,
        ...fieldLocation,
        expectedRevision: revisionSchema,
        condition: conditionSchema,
      },
      annotations: {destructiveHint: false, openWorldHint: false},
    },
    ({formId, sectionId, fieldId, expectedRevision, condition, responseMode}) =>
      edit(
        draft,
        expectedRevision,
        notebook => {
          const {uiSpec} = notebook;
          const {field} = locateField(uiSpec, formId, sectionId, fieldId);
          validateFormCondition(notebook, formId, condition);
          field.condition = condition;
          rejectVisibilityCycle(uiSpec, {kind: 'field', id: fieldId});
        },
        responseMode
      )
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
        const {field} = locateField(
          notebook.uiSpec,
          formId,
          sectionId,
          fieldId
        );
        return toolResult({formId, sectionId, fieldId, field, revision});
      } catch (error) {
        return surveyToolError(error, revision);
      }
    }
  );

  server.registerTool(
    'validate_field_schema',
    {
      description:
        'Validate an existing field in the current draft after creating or updating it. Returns survey validation issues for its configuration, references, visibility, and computed expression.',
      inputSchema: {fieldId: idSchema.describe('Existing field ID')},
      annotations: {readOnlyHint: true, openWorldHint: false},
    },
    ({fieldId}) => {
      const {notebook, revision} = draft.read();
      const issues = validateFieldIssues(notebook, fieldId);
      return toolResult({
        fieldId,
        revision,
        valid: !issues.some(issue => issue.severity === 'error'),
        issues,
      });
    }
  );

  server.registerTool(
    'get_field_references',
    {
      description:
        'Find where a field is referenced within its form, including visibility conditions, computed expressions, templates, and form display settings.',
      inputSchema: fieldLocation,
      annotations: {readOnlyHint: true, openWorldHint: false},
    },
    ({formId, sectionId, fieldId}) => {
      const {notebook, revision} = draft.read();
      try {
        locateField(notebook.uiSpec, formId, sectionId, fieldId);
        const references = findFieldReferences(
          notebook.uiSpec,
          formId,
          fieldId
        );
        return toolResult({formId, sectionId, fieldId, revision, references});
      } catch (error) {
        return surveyToolError(error, revision);
      }
    }
  );

  server.registerTool(
    'delete_field',
    {
      description:
        'Delete a field from its section and the survey. Rejects fields used by another section or referenced by another field, section, or form setting.',
      inputSchema: {
        responseMode: responseModeSchema,
        ...fieldLocation,
        expectedRevision: revisionSchema,
      },
      annotations: {destructiveHint: true, openWorldHint: false},
    },
    ({formId, sectionId, fieldId, expectedRevision, responseMode}) =>
      edit(
        draft,
        expectedRevision,
        ({uiSpec}) => {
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
          const references = Object.keys(uiSpec.viewsets).flatMap(ownerFormId =>
            findFieldReferences(uiSpec, ownerFormId, fieldId)
              .filter(
                reference =>
                  !('fieldId' in reference) || reference.fieldId !== fieldId
              )
              .map(reference => {
                const owner =
                  'fieldId' in reference
                    ? `field "${reference.fieldId}"`
                    : 'sectionId' in reference
                      ? `section "${reference.sectionId}"`
                      : `form "${ownerFormId}"`;
                return `${owner} (${reference.type})`;
              })
          );
          if (references.length) {
            throw new SurveyEditError(
              'invalid_edit',
              `Field "${fieldId}" is still referenced by ${[...new Set(references)].join(', ')}.`
            );
          }
          section.fields = section.fields.filter(id => id !== fieldId);
          delete uiSpec.fields[fieldId];
        },
        responseMode
      )
  );
}
