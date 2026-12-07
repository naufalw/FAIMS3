// SPDX-License-Identifier: Apache-2.0

import {dataModel, type NotebookDefinition} from '../dataModel.ts';
import {readChoiceConfig} from './choiceValues.ts';
import {parsedChoiceOptions} from './fieldReferences.ts';
import {fieldSchemaIssues} from './fieldValidation.ts';
import {
  conditionReferences,
  conditionReferenceScope,
  isRecord,
  literalChoiceOperators,
} from './conditionReferences.ts';
import {surveyVisibilityCycleIssues} from './visibilityCycles.ts';

type Issue = {
  severity: 'error' | 'warning';
  code: string;
  path: (string | number)[];
  message: string;
};

/** Validate survey structure, field references, conditions and visibility cycles. */
export function validateSurveyIssues(
  notebook: NotebookDefinition
): (Issue | ReturnType<typeof surveyVisibilityCycleIssues>[number])[] {
  return [
    ...surveyVisibilityCycleIssues(notebook.uiSpec),
    ...validateUiSpec(notebook),
  ];
}

/**
 * Validate a field in its survey context, including cycles involving the field.
 * Issues are restricted to the field's paths and cycles containing it.
 */
export function validateFieldIssues(
  notebook: NotebookDefinition,
  fieldId: string
) {
  if (!Object.hasOwn(notebook.uiSpec.fields, fieldId)) {
    return fieldSchemaIssues(notebook.uiSpec, fieldId);
  }

  // Keep the survey context available for references and visibility cycles.
  return validateSurveyIssues(notebook).filter(
    issue =>
      (issue.path[0] === 'uiSpec' &&
        issue.path[1] === 'fields' &&
        issue.path[2] === fieldId) ||
      ('cycle' in issue &&
        issue.cycle.some(node => node.kind === 'field' && node.id === fieldId))
  );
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

  /** Compile a condition and collect references with paths to their rule nodes. */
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

    issues.push(...fieldSchemaIssues(uiSpec, fieldId));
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

    // A field can exist in the survey but still be unavailable in this form.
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
