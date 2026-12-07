// SPDX-License-Identifier: Apache-2.0

import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {getFieldInfo, FORCE_IGNORED_FIELDS} from '@faims3/forms';
import {z} from 'zod';
import {dataModel, type NotebookDefinition} from '../dataModel.ts';
import type {SurveyDraft} from '../surveyDraft.ts';
import {toolResult} from '../utils/_shared.ts';
import {readChoiceConfig} from '../utils/choiceValues.ts';
import {parsedChoiceOptions} from '../utils/fieldReferences.ts';
import {
  conditionReferences,
  conditionReferenceScope,
  isRecord,
  literalChoiceOperators,
} from '../utils/conditionReferences.ts';
import {surveyVisibilityCycleIssues} from '../utils/visibilityCycles.ts';

export function registerSurveyValidationTool(
  server: McpServer,
  draft: SurveyDraft
) {
  server.registerTool(
    'validate_survey_schema',
    {
      description:
        'Validate the current draft or a proposed notebook bundle. Returns errors and warnings with paths. Does not edit the draft.',
      inputSchema: {
        notebook: z
          .unknown()
          .optional()
          .describe(
            'Proposed notebook bundle containing uiSpec and metadata. Omit to check the current draft.'
          ),
      },
      annotations: {readOnlyHint: true, openWorldHint: false},
    },
    ({notebook}) => {
      const snapshot = notebook === undefined ? draft.read() : undefined;
      let definition: NotebookDefinition;
      try {
        definition =
          snapshot?.notebook ??
          dataModel.normalizeNotebookUiSpecification(notebook);
      } catch (error) {
        return toolResult({
          valid: false,
          issues: notebookIssues(notebook, error),
        });
      }
      const issues = [
        ...surveyVisibilityCycleIssues(definition.uiSpec),
        ...validateUiSpec(definition),
      ];
      return toolResult({
        valid: !issues.some(issue => issue.severity === 'error'),
        ...(snapshot && {revision: snapshot.revision}),
        issues,
      });
    }
  );
}

type Issue = {
  severity: 'error' | 'warning';
  code: string;
  path: (string | number)[];
  message: string;
};

function notebookIssues(notebook: unknown, error: unknown): Issue[] {
  // The normalizer exposes a message. Recover schema paths only when the
  // submitted bundle is already in the shape that the schema parses.
  const message = dataModel.notebookUiSpecificationValidationMessage(error);
  const input =
    dataModel.NotebookUiSpecificationInputSchema.safeParse(notebook);
  if (
    input.success &&
    !dataModel.notebookUiSpecificationNeedsMigration(input.data)
  ) {
    const parsed = dataModel.NotebookDefinitionSchema.safeParse(input.data);
    if (!parsed.success) {
      return parsed.error.issues.map(({code, path, message}) => ({
        severity: 'error',
        code,
        path: path.map(part =>
          typeof part === 'symbol' ? String(part) : part
        ),
        message,
      }));
    }
    if (
      parsed.data.uiSpec.schemaVersion !==
      dataModel.CURRENT_NOTEBOOK_UI_SCHEMA_VERSION
    ) {
      return [
        {
          severity: 'error',
          code: 'unsupported_schema_version',
          path: ['uiSpec', 'schemaVersion'],
          message,
        },
      ];
    }
  }
  return [{severity: 'error', code: 'invalid_notebook', path: [], message}];
}

function validateUiSpec(notebook: NotebookDefinition): Issue[] {
  const {uiSpec} = notebook;
  const {fields, views, viewsets, visible_types} = uiSpec;
  const issues: Issue[] = [];
  const add = (
    code: string,
    path: Issue['path'],
    message: string,
    severity: Issue['severity'] = 'error'
  ) => {
    issues.push({severity, code, path: ['uiSpec', ...path], message});
  };

  type LocatedReference = {fieldId: string; path: Issue['path']};

  const choiceValuesByField = new Map<string, string[]>();

  // Duplicates the stale-choice check in findInvalidConditionReferences
  // (web/src/lib/conditionUtils.ts)
  function checkChoiceValue(
    fieldId: string,
    {operator, value}: Record<string, unknown>,
    path: Issue['path']
  ) {
    if (typeof operator !== 'string' || !literalChoiceOperators.has(operator))
      return;

    if (!Object.hasOwn(fields, fieldId)) return;
    let options = choiceValuesByField.get(fieldId);
    if (!options) {
      const config = readChoiceConfig(fields[fieldId]);
      if (!config) return;
      options = config.options.flatMap(option =>
        isRecord(option) && typeof option.value === 'string'
          ? [option.value]
          : []
      );
      choiceValuesByField.set(fieldId, options);
    }

    const normalize = (value: string) =>
      operator.includes('contains') ? value.trim() : value;
    const allowed = new Set(options.map(normalize));
    const expected = Array.isArray(value) ? value : [value];
    const missing = expected.filter(
      item => typeof item === 'string' && !allowed.has(normalize(item))
    );
    if (missing.length) {
      add(
        'missing_choice_value',
        [...path, 'value'],
        `Condition references undefined choice values on "${fieldId}": ${missing.map(item => JSON.stringify(item)).join(', ')}.`,
        'warning'
      );
    }
  }

  function checkCondition(
    condition: NotebookDefinition['uiSpec']['fields'][string]['condition'],
    path: Issue['path']
  ) {
    try {
      dataModel.compileExpression(condition);
    } catch (error) {
      add('invalid_condition', path, String(error));
    }
    return Array.from(
      conditionReferences(condition),
      ({fieldId, node, childIndices}) => {
        const rulePath = [
          ...path,
          ...childIndices.flatMap(index => ['conditions', index]),
        ];
        checkChoiceValue(fieldId, node, rulePath);
        return {fieldId, path: rulePath};
      }
    );
  }

  // for every entry in visible_types must match a form ID in viewset
  // visible_types: list of form ID to display, viewset: form definition
  visible_types.forEach((formId, index) => {
    if (!Object.hasOwn(viewsets, formId)) {
      add(
        'missing_form_reference',
        ['visible_types', index],
        `Unknown visible form "${formId}".`
      );
    }
  });

  const sectionReferences = new Map<string, LocatedReference[]>();

  // Check condition for every section.
  for (const [sectionId, section] of Object.entries(views)) {
    // ensure that the condition is valid (checkCondition will raise error by itself)
    sectionReferences.set(
      sectionId,
      checkCondition(section.condition, ['views', sectionId, 'condition'])
    );

    // every section must contain valid field reference.
    section.fields.forEach((fieldId, index) => {
      if (!Object.hasOwn(fields, fieldId)) {
        add(
          'missing_field_reference',
          ['views', sectionId, 'fields', index],
          `Section "${sectionId}" references unknown field "${fieldId}".`
        );
      }
    });
  }

  const fieldReferences = new Map<string, LocatedReference[]>();

  // check everyfield
  for (const [fieldId, field] of Object.entries(fields)) {
    const path = ['fields', fieldId];
    const namespace = field['component-namespace'];
    const name = field['component-name'];
    const params = field['component-parameters'];

    const {fieldInfo, fallback} = getFieldInfo({namespace, name});

    // check visibility condition
    const references = checkCondition(field.condition, [...path, 'condition']);
    for (const {option, index} of parsedChoiceOptions(field)) {
      references.push(
        ...checkCondition(option.condition, [
          ...path,
          'component-parameters',
          'ElementProps',
          'options',
          index,
          'condition',
        ])
      );
    }
    fieldReferences.set(fieldId, references);

    if (fallback) {
      const ignored = FORCE_IGNORED_FIELDS.some(
        entry => entry.namespace === namespace && entry.name === name
      );
      add(
        'unknown_field_type',
        [...path, 'component-name'],
        `Field "${fieldId}" uses unregistered component "${namespace}::${name}".`,
        ignored ? 'warning' : 'error'
      );
      continue;
    }

    const parsed = fieldInfo.fieldPropsSchema?.safeParse(params);
    if (parsed && !parsed.success) {
      for (const issue of parsed.error.issues) {
        add(
          issue.code,
          [
            ...path,
            'component-parameters',
            ...issue.path.map(part =>
              typeof part === 'symbol' ? String(part) : part
            ),
          ],
          issue.message
        );
      }
    }

    if (
      namespace === 'faims-custom' &&
      name === 'RelatedRecordSelector' &&
      typeof params.related_type === 'string' &&
      !Object.hasOwn(viewsets, params.related_type)
    ) {
      add(
        'missing_form_reference',
        [...path, 'component-parameters', 'related_type'],
        `Related-record field "${fieldId}" references unknown form "${params.related_type}".`
      );
    }
  }

  for (const [formId, form] of Object.entries(viewsets)) {
    const sectionIds = new Set<string>();
    const formFields = new Set<string>();
    form.views.forEach((sectionId, index) => {
      if (!Object.hasOwn(views, sectionId)) {
        add(
          'missing_section_reference',
          ['viewsets', formId, 'views', index],
          `Form "${formId}" references unknown section "${sectionId}".`
        );
        return;
      }
      sectionIds.add(sectionId);
      for (const fieldId of views[sectionId].fields) {
        if (Object.hasOwn(fields, fieldId)) formFields.add(fieldId);
      }
    });

    const checkLocalReference = (fieldId: string, path: Issue['path']) => {
      if (!formFields.has(fieldId)) {
        add(
          'missing_field_reference',
          path,
          `Field "${fieldId}" is not in form "${formId}".`
        );
      }
    };

    form.summary_fields?.forEach((fieldId, index) =>
      checkLocalReference(fieldId, [
        'viewsets',
        formId,
        'summary_fields',
        index,
      ])
    );
    if (form.hridField) {
      checkLocalReference(form.hridField, ['viewsets', formId, 'hridField']);
    }

    const canReference = conditionReferenceScope(notebook, formId);
    const checkConditionReferences = (references: LocatedReference[] = []) => {
      for (const {fieldId, path} of references) {
        if (!canReference(fieldId)) {
          add(
            'missing_field_reference',
            path,
            `Field "${fieldId}" is unavailable to conditions in form "${formId}".`
          );
        }
      }
    };

    for (const sectionId of sectionIds) {
      checkConditionReferences(sectionReferences.get(sectionId));
    }

    for (const fieldId of formFields) {
      const field = fields[fieldId];
      const path = ['fields', fieldId];
      checkConditionReferences(fieldReferences.get(fieldId));

      const name = field['component-name'];
      const source = field['component-parameters'].expression;
      if (
        (name === 'ComputedNumber' || name === 'ComputedText') &&
        typeof source === 'string' &&
        source.trim()
      ) {
        const expressionPath = [...path, 'component-parameters', 'expression'];
        try {
          const compiled = dataModel.compileComputedExpressionForForm({
            source,
            uiSpecification: uiSpec,
            formId,
            requiredType: name === 'ComputedNumber' ? 'number' : 'string',
          });
          for (const ref of compiled.references) {
            if (dataModel.resolveRefType(ref) === 'FIELD') {
              checkLocalReference(ref, expressionPath);
            }
          }
        } catch (error) {
          add(
            'invalid_computed_expression',
            expressionPath,
            `Form "${formId}": ${String(error)}`
          );
        }
      }
    }
  }
  return issues;
}
