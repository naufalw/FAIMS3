// SPDX-License-Identifier: Apache-2.0

import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {z} from 'zod';
import {SurveyEditError, type SurveyDraft} from '../surveyDraft.ts';
import {formLocationSchema, idSchema} from '../utils/_schema.ts';
import {getForm, surveyToolError, toolResult} from '../utils/_shared.ts';
import {buildChoiceReferenceGraph} from '../utils/choiceReferences.ts';
import {isRecord} from '../utils/conditionReferences.ts';
import {
  choiceFieldChangeSchema,
  planOptionValueUpdate,
  readChoiceConfig,
} from '../utils/choiceValues.ts';

const optionUpdateSchema = {
  expectedRevision: formLocationSchema.expectedRevision,
  mode: z.enum(['preview', 'apply']),
  referencePolicy: z.enum(['propagate', 'reject']),
  planDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional()
    .describe('Optional digest returned by preview, checked when applying.'),
  cleanupDanglingValues: z
    .boolean()
    .optional()
    .describe(
      'Remove pre-existing invalid defaults and exclusive choices. Defaults to false.'
    ),
  includeChanges: z
    .boolean()
    .optional()
    .describe('Include individual edits with before and after values.'),
};

const optionUpdateInput = z.object({
  ...optionUpdateSchema,
  fields: z.array(choiceFieldChangeSchema).min(1),
});

function runOptionUpdate(
  draft: SurveyDraft,
  {
    expectedRevision,
    mode,
    referencePolicy,
    fields,
    planDigest,
    cleanupDanglingValues = false,
    includeChanges,
  }: z.infer<typeof optionUpdateInput>
) {
  try {
    const {notebook, revision} = draft.read();
    if (revision !== expectedRevision) {
      throw new SurveyEditError(
        'revision_conflict',
        'The draft has changed. Read list_choice_fields before retrying.'
      );
    }
    const {changes, ...plan} = planOptionValueUpdate(notebook, revision, {
      fields,
      referencePolicy,
      cleanupDanglingValues,
    });
    const report = {...plan, ...(includeChanges ? {changes} : {})};
    if (mode === 'preview') {
      return toolResult({
        revision,
        canApply: !plan.blockers.length,
        ...report,
      });
    }
    if (planDigest && planDigest !== plan.planDigest) {
      return toolResult(
        {
          ...report,
          code: 'plan_digest_mismatch',
          message:
            'The plan differs from the supplied digest. Preview it again before applying.',
          revision,
        },
        true
      );
    }
    if (plan.blockers.length) {
      return toolResult({revision, code: 'blocked_plan', ...report}, true);
    }
    const applied = draft.edit(
      expectedRevision,
      candidate => Object.assign(candidate, notebook),
      'summary'
    );
    return toolResult({...report, revision: applied.revision});
  } catch (error) {
    return surveyToolError(error, draft.getRevision());
  }
}

export function registerChoiceTools(server: McpServer, draft: SurveyDraft) {
  server.registerTool(
    'list_choice_fields',
    {
      description:
        'Read all flat choice configurations and their reference counts at one draft revision. Optionally filter by form ID.',
      inputSchema: {formId: idSchema.optional()},
      annotations: {readOnlyHint: true, openWorldHint: false},
    },
    ({formId}) => {
      const {notebook, revision} = draft.read();
      const {uiSpec} = notebook;
      try {
        const forms = formId
          ? [[formId, getForm(uiSpec, formId)] as const]
          : Object.entries(uiSpec.viewsets);
        const {graph} = buildChoiceReferenceGraph(uiSpec);
        const fields = forms.flatMap(([formId, form]) =>
          form.views.flatMap(sectionId =>
            (uiSpec.views[sectionId]?.fields ?? []).flatMap(fieldId => {
              if (!Object.hasOwn(uiSpec.fields, fieldId)) return [];
              const field = uiSpec.fields[fieldId];
              const config = readChoiceConfig(field);
              if (!config) return [];
              const referenceCounts: Record<string, number> = {};
              for (const {type} of graph.get(fieldId) ?? []) {
                referenceCounts[type] = (referenceCounts[type] ?? 0) + 1;
              }
              return [
                {
                  formId,
                  sectionId,
                  fieldId,
                  label: field['component-parameters'].label ?? fieldId,
                  options: config.options
                    .filter(isRecord)
                    .map(({label, value}) => ({label, value})),
                  exclusiveOptions: config.exclusiveOptions,
                  initialValue: field.initialValue,
                  defaultValue: field['component-parameters'].defaultValue,
                  referenceCounts,
                },
              ];
            })
          )
        );
        return toolResult({revision, fields});
      } catch (error) {
        return surveyToolError(error, revision);
      }
    }
  );

  server.registerTool(
    'update_choice_option_value',
    {
      description:
        'Rename stored option values on one existing choice field, such as changing the value Car to car. Applies by default and safely updates affected references in the same edit. Use update_field for labels and other settings.',
      inputSchema: {
        ...choiceFieldChangeSchema.shape,
        ...optionUpdateSchema,
        mode: optionUpdateSchema.mode.default('apply'),
        referencePolicy:
          optionUpdateSchema.referencePolicy.default('propagate'),
      },
      annotations: {destructiveHint: true, openWorldHint: false},
    },
    ({formId, sectionId, fieldId, valueChanges, ...options}) =>
      runOptionUpdate(draft, {
        ...options,
        fields: [{formId, sectionId, fieldId, valueChanges}],
      })
  );

  server.registerTool(
    'migration_bulk_update_option_values',
    {
      description:
        'Preview or apply a coordinated migration of stored option values across multiple choice fields. Start with mode preview, then apply the same mappings with the plan digest. For one field, use update_choice_option_value.',
      inputSchema: optionUpdateInput.shape,
      annotations: {destructiveHint: true, openWorldHint: false},
    },
    options => runOptionUpdate(draft, options)
  );
}
