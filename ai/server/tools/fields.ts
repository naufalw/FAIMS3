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
import {rejectVisibilityCycle} from '../utils/visibilityCycles.ts';
import {getCreatableFieldType, legacyChoiceFieldTypes} from './fieldTypes.ts';

const {FieldDefinitionSchema, BaseFieldParametersSchema} = dataModel;

const {expectedRevision: revisionSchema, ...sectionLocation} =
  sectionLocationSchema;
const fieldLocation = {
  ...sectionLocation,
  fieldId: idSchema.describe('Existing field ID'),
};


const advancedHelperTextPrompt =
  'Help shown when the person filling out the field opens its info dialog. ' +
  'For short help, use brief Markdown paragraphs separated by blank lines, ' +
  'with bold lead-ins such as **What to enter.** and **Example.** ' +
  'For long or illustrated help, group related content into clearly spaced sections. ' +
  'Use HTML headings with explicit inline font size, weight, and margins because ' +
  'the preview may render Markdown headings, lists, and blockquotes with little visual distinction. ' +
  'Keep each photo with its caption and explanation. When two photos illustrate the same stage, ' +
  'use a wrapping flex row so they appear side by side when space allows and stack on narrow screens. ' +
  'Use responsive images with descriptive alt text. FAIMS supports embedded base64 image URLs ' +
  'and lets readers tap an image to enlarge it. ' +
  'Preserve user-supplied wording and formatting unless the user requests changes.';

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
        'Append a field of the selected fieldType to an existing section. Use get_field_type to see its configuration schema. Field IDs are unique within the survey.',
      inputSchema: {
        responseMode: responseModeSchema,
        ...sectionLocationSchema,
        fieldId: idSchema.describe('New field ID'),
        fieldType: idSchema.describe(
          'Use the canonical ID from list_field_types, such as faims-custom::NumberField.'
        ),
        field: FieldDefinitionSchema.omit({
          'component-namespace': true,
          'component-name': true,
          'type-returned': true,
        })
          .extend({
            condition: conditionSchema,
            'component-parameters': BaseFieldParametersSchema.omit({name: true})
              .extend({
                advancedHelperText:
                  BaseFieldParametersSchema.shape.advancedHelperText.describe(
                    advancedHelperTextPrompt
                  ),
              })
              .loose(),
          })
          .describe(
            'Field configuration. The server derives the component identity and return type from fieldType and sets component-parameters.name from fieldId.'
          ),
      },
      annotations: {destructiveHint: false, openWorldHint: false},
    },
    ({
      formId,
      sectionId,
      fieldId,
      fieldType,
      field,
      expectedRevision,
      responseMode,
    }) =>
      edit(
        draft,
        expectedRevision,
        ({uiSpec}) => {
          if (legacyChoiceFieldTypes.has(fieldType)) {
            throw new SurveyEditError(
              'invalid_edit',
              `Field type "${fieldType}" is deprecated. Use faims-custom::RadioGroup (Select single) instead.`
            );
          }
          const entry = getCreatableFieldType(fieldType);
          if (!entry) {
            throw new SurveyEditError(
              'invalid_edit',
              `Unknown field type "${fieldType}". Use list_field_types to find supported types.`
            );
          }
          const section = getSection(uiSpec, formId, sectionId);
          if (Object.hasOwn(uiSpec.fields, fieldId)) {
            throw new SurveyEditError(
              'invalid_edit',
              `Field "${fieldId}" already exists.`
            );
          }
          uiSpec.fields[fieldId] = {
            ...field,
            'component-namespace': entry.namespace,
            'component-name': entry.summary.name,
            // RichText has no return value. Match the Designer's stored definition.
            'type-returned': entry.returns ?? 'faims-core::String',
            'component-parameters': {
              ...entry.defaultParameters,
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
        'Update a field’s component parameters, visibility condition, or both. Use migrate_choice_option_values to change stored choice values.',
      inputSchema: {
        responseMode: responseModeSchema,
        ...fieldLocation,
        expectedRevision: revisionSchema,
        parameters: BaseFieldParametersSchema.omit({name: true}).extend({
          // TODO: it might be more scalable if we put this to the shared schema.
          advancedHelperText: BaseFieldParametersSchema.shape.advancedHelperText.describe(
            advancedHelperTextPrompt
             ),
        })
          .partial()
          .loose()
          .optional()
          .describe('Component parameter changes, excluding the storage ID'),
        condition: conditionSchema,
      },
      annotations: {openWorldHint: false},
    },
    ({
      formId,
      sectionId,
      fieldId,
      parameters,
      condition,
      expectedRevision,
      responseMode,
    }) =>
      edit(
        draft,
        expectedRevision,
        notebook => {
          const {uiSpec} = notebook;
          const {field} = locateField(uiSpec, formId, sectionId, fieldId);
          if (parameters === undefined && condition === undefined) {
            throw new SurveyEditError(
              'invalid_edit',
              'Provide component parameters or a visibility condition to update the field.'
            );
          }
          if (parameters !== undefined) {
            if (changesExistingOptionValues(field, parameters)) {
              throw new SurveyEditError(
                'invalid_edit',
                'Use migrate_choice_option_values to preview and apply stored choice value changes with reference updates.'
              );
            }
            const current = field['component-parameters'];
            field['component-parameters'] = {
              ...current,
              ...parameters,
              name: current.name,
            };
          }
          if (condition !== undefined) {
            validateFormCondition(notebook, formId, condition);
            field.condition = condition;
            rejectVisibilityCycle(uiSpec, {kind: 'field', id: fieldId});
          }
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
    'get_field_references',
    {
      description:
        'Find references to a field across the survey, including other sections using it, visibility conditions, computed expressions, templates, and form display settings. Each reference includes its owning form and path in the notebook.',
      inputSchema: fieldLocation,
      annotations: {readOnlyHint: true, openWorldHint: false},
    },
    ({formId, sectionId, fieldId}) => {
      const {notebook, revision} = draft.read();
      try {
        locateField(notebook.uiSpec, formId, sectionId, fieldId);
        const references = findFieldReferences(
          notebook.uiSpec,
          fieldId,
          sectionId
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
          const references = findFieldReferences(
            uiSpec,
            fieldId,
            sectionId
          ).filter(
            reference =>
              !('fieldId' in reference) || reference.fieldId !== fieldId
          );
          if (references.length) {
            const owners = references.map(reference => {
              const owner =
                'fieldId' in reference
                  ? `field "${reference.fieldId}"`
                  : 'sectionId' in reference
                    ? `section "${reference.sectionId}"`
                    : `form "${reference.formId}"`;
              return `${owner} (${reference.type})`;
            });
            throw new SurveyEditError(
              'invalid_edit',
              `Field "${fieldId}" is still referenced by ${[...new Set(owners)].join(', ')}. Use get_field_references for owning forms and paths.`
            );
          }
          section.fields = section.fields.filter(id => id !== fieldId);
          delete uiSpec.fields[fieldId];
        },
        responseMode
      )
  );
}
