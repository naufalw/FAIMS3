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

const optionUpdateInput = z.object({
  expectedRevision: formLocationSchema.expectedRevision,
  mode: z.enum(['preview', 'apply']),
  fields: z
    .array(choiceFieldChangeSchema)
    .min(1)
    .describe('Value mappings for one or more existing choice fields.'),
  referencePolicy: z
    .enum(['propagate', 'reject'])
    .default('propagate')
    .describe(
      'Update supported references by default, or reject referenced changes.'
    ),
  planDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional()
    .describe('Digest returned by preview. Required for apply.'),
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
    if (mode === 'apply' && planDigest === undefined) {
      return toolResult(
        {
          code: 'plan_digest_required',
          message: 'Preview the migration and supply its planDigest to apply.',
          revision,
        },
        true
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
    if (planDigest !== plan.planDigest) {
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
    'migrate_choice_option_values',
    {
      description:
        'Migrate stored option values on one or more choice fields in the survey draft, including supported references. Start with mode preview, then use mode apply with the same revision, mappings, migration settings, and the returned planDigest. Use update_field for display labels.',
      inputSchema: optionUpdateInput.shape,
      annotations: {destructiveHint: true, openWorldHint: false},
    },
    options => runOptionUpdate(draft, options)
  );
}
