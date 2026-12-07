// SPDX-License-Identifier: Apache-2.0

import {dataModel, type NotebookDefinition} from '../dataModel.ts';
import {
  conditionReferences,
  fieldChoiceOptions,
} from './conditionReferences.ts';

const {CompiledChoiceOptionSchema, extractExpressionReferences} = dataModel;

type FieldReference =
  | {type: 'section-condition'; sectionId: string}
  | {
      type: 'field-condition' | 'computed-expression' | 'templated-string';
      sectionId: string;
      fieldId: string;
    }
  | {
      type: 'option-condition';
      sectionId: string;
      fieldId: string;
      optionIndex: number;
      optionValue: string;
    }
  | {type: 'form-summary' | 'form-hrid'};

export function findFieldReferences(
  uiSpec: NotebookDefinition['uiSpec'],
  formId: string,
  targetId: string
): FieldReference[] {
  const references: FieldReference[] = [];
  const form = uiSpec.viewsets[formId];
  if (form.summary_fields?.includes(targetId))
    references.push({type: 'form-summary'});
  if (form.hridField === targetId) references.push({type: 'form-hrid'});

  for (const sectionId of new Set(form.views)) {
    const section = uiSpec.views[sectionId];
    if (!section) continue;
    if (conditionFieldIds(section.condition).has(targetId)) {
      references.push({type: 'section-condition', sectionId});
    }

    for (const fieldId of new Set(section.fields)) {
      if (!Object.hasOwn(uiSpec.fields, fieldId)) continue;
      for (const {fieldIds, ...reference} of fieldDependencies(
        uiSpec.fields[fieldId]
      )) {
        if (fieldIds.includes(targetId)) {
          references.push({...reference, sectionId, fieldId});
        }
      }
    }
  }
  return references;
}

type FieldDependency = (
  | {type: 'field-condition' | 'computed-expression' | 'templated-string'}
  | {type: 'option-condition'; optionIndex: number; optionValue: string}
) & {fieldIds: string[]};

/** Direct references made by a field's configuration. */
export function fieldDependencies(
  field: NotebookDefinition['uiSpec']['fields'][string]
): FieldDependency[] {
  const dependencies: FieldDependency[] = [];
  const conditionFields = conditionFieldIds(field.condition);
  if (conditionFields.size) {
    dependencies.push({
      type: 'field-condition',
      fieldIds: [...conditionFields],
    });
  }

  for (const {option, index} of parsedChoiceOptions(field)) {
    const fieldIds = [...conditionFieldIds(option.condition)];
    if (fieldIds.length) {
      dependencies.push({
        type: 'option-condition',
        optionIndex: index,
        optionValue: option.value,
        fieldIds,
      });
    }
  }
  return [...dependencies, ...derivedFieldDependencies(field)];
}

function conditionFieldIds(condition: unknown): Set<string> {
  return new Set(
    Array.from(conditionReferences(condition), ref => ref.fieldId)
  );
}

export function* parsedChoiceOptions(
  field: NotebookDefinition['uiSpec']['fields'][string]
) {
  for (const [index, option] of fieldChoiceOptions(field).entries()) {
    const parsed = CompiledChoiceOptionSchema.safeParse(option);
    if (parsed.success) yield {option: parsed.data, index};
  }
}

export function derivedFieldDependencies(
  field: NotebookDefinition['uiSpec']['fields'][string]
) {
  const dependencies: {
    type: 'computed-expression' | 'templated-string';
    fieldIds: string[];
  }[] = [];
  const params = field['component-parameters'];
  const component = field['component-name'];
  if (
    (component === 'ComputedNumber' || component === 'ComputedText') &&
    typeof params.expression === 'string'
  ) {
    dependencies.push({
      type: 'computed-expression',
      fieldIds: extractExpressionReferences(params.expression),
    });
  }
  if (
    component === 'TemplatedStringField' &&
    typeof params.template === 'string'
  ) {
    const fieldIds = Array.from(
      params.template.matchAll(/\{\{\{?\s*&?\s*([^{}]+?)\s*\}\}\}?/g),
      ([, token]) => token
    );
    dependencies.push({type: 'templated-string', fieldIds});
  }
  return dependencies;
}
