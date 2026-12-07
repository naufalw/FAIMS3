// SPDX-License-Identifier: Apache-2.0

import {dataModel, type NotebookDefinition} from '../dataModel.ts';
import {conditionFieldIds, fieldChoiceOptions} from './conditionReferences.ts';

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
  | {type: 'parent-field-display'; sectionId: string; fieldId: string}
  | {type: 'form-summary' | 'form-hrid'};

function refersToField(reference: string, targetId: string): boolean {
  if (reference === targetId) return true;
  switch (dataModel.resolveRefType(reference)) {
    case 'PARENT_FIELD':
      return dataModel.decodeParentRef(reference) === targetId;
    case 'RELATED_FIELD': {
      const related = dataModel.splitRelatedReference(reference);
      return related?.fieldId === targetId || related?.relFieldId === targetId;
    }
    default:
      return false;
  }
}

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
    if (!Object.hasOwn(uiSpec.views, sectionId)) continue;
    const section = uiSpec.views[sectionId];
    if (
      [...conditionFieldIds(section.condition)].some(id =>
        refersToField(id, targetId)
      )
    ) {
      references.push({type: 'section-condition', sectionId});
    }

    for (const fieldId of new Set(section.fields)) {
      if (!Object.hasOwn(uiSpec.fields, fieldId)) continue;
      const field = uiSpec.fields[fieldId];
      if (
        field['component-name'] === 'ParentFieldDisplay' &&
        field['component-parameters'].parentFieldId === targetId
      ) {
        references.push({type: 'parent-field-display', sectionId, fieldId});
      }
      for (const {fieldIds, ...reference} of fieldDependencies(field)) {
        if (
          fieldIds.some(id =>
            refersToField(
              reference.type === 'templated-string'
                ? id.replace(/^[#^/]\s*/, '')
                : id,
              targetId
            )
          )
        ) {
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

/** Yield schema-valid choice options with their original indices for issue paths. */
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
