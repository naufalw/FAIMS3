// SPDX-License-Identifier: Apache-2.0

import {dataModel, type NotebookDefinition} from '../dataModel.ts';
import {
  conditionFieldIds,
  conditionReferences,
  fieldChoiceOptions,
} from './conditionReferences.ts';

const {CompiledChoiceOptionSchema, extractExpressionReferences} = dataModel;

type ReferencePath = (string | number)[];

type FieldReference = {formId: string | null; path: ReferencePath} & (
  | {type: 'section-membership'; sectionId: string}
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
  | {type: 'form-summary' | 'form-hrid'}
);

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

function* matchingConditionPaths(
  condition: unknown,
  targetId: string,
  path: ReferencePath
) {
  for (const {fieldId, childIndices} of conditionReferences(condition)) {
    if (refersToField(fieldId, targetId)) {
      yield [
        ...path,
        ...childIndices.flatMap(index => ['conditions', index]),
        'field',
      ];
    }
  }
}

export function findFieldReferences(
  uiSpec: NotebookDefinition['uiSpec'],
  targetId: string,
  targetSectionId: string
): FieldReference[] {
  const references: FieldReference[] = [];
  const sectionOwners = new Map<string, string[]>();

  for (const [formId, form] of Object.entries(uiSpec.viewsets)) {
    form.summary_fields?.forEach((fieldId, index) => {
      if (fieldId === targetId) {
        references.push({
          type: 'form-summary',
          formId,
          path: ['uiSpec', 'viewsets', formId, 'summary_fields', index],
        });
      }
    });
    if (form.hridField === targetId) {
      references.push({
        type: 'form-hrid',
        formId,
        path: ['uiSpec', 'viewsets', formId, 'hridField'],
      });
    }
    for (const sectionId of new Set(form.views)) {
      const owners = sectionOwners.get(sectionId);
      if (owners) owners.push(formId);
      else sectionOwners.set(sectionId, [formId]);
    }
  }

  for (const [sectionId, section] of Object.entries(uiSpec.views)) {
    const sectionPath = ['uiSpec', 'views', sectionId];
    for (const formId of sectionOwners.get(sectionId) ?? [null]) {
      if (sectionId !== targetSectionId) {
        section.fields.forEach((fieldId, index) => {
          if (fieldId === targetId) {
            references.push({
              type: 'section-membership',
              formId,
              sectionId,
              path: [...sectionPath, 'fields', index],
            });
          }
        });
      }

      if (formId === null) continue;
      for (const path of matchingConditionPaths(section.condition, targetId, [
        ...sectionPath,
        'condition',
      ])) {
        references.push({type: 'section-condition', formId, sectionId, path});
      }

      for (const fieldId of new Set(section.fields)) {
        if (!Object.hasOwn(uiSpec.fields, fieldId)) continue;
        const field = uiSpec.fields[fieldId];
        const location = {formId, sectionId, fieldId};
        const fieldPath = ['uiSpec', 'fields', fieldId];
        const parametersPath = [...fieldPath, 'component-parameters'];
        if (
          field['component-name'] === 'ParentFieldDisplay' &&
          field['component-parameters'].parentFieldId === targetId
        ) {
          references.push({
            type: 'parent-field-display',
            ...location,
            path: [...parametersPath, 'parentFieldId'],
          });
        }

        for (const path of matchingConditionPaths(field.condition, targetId, [
          ...fieldPath,
          'condition',
        ])) {
          references.push({type: 'field-condition', ...location, path});
        }

        for (const {option, index} of parsedChoiceOptions(field)) {
          for (const path of matchingConditionPaths(
            option.condition,
            targetId,
            [...parametersPath, 'ElementProps', 'options', index, 'condition']
          )) {
            references.push({
              type: 'option-condition',
              ...location,
              optionIndex: index,
              optionValue: option.value,
              path,
            });
          }
        }

        for (const {type, fieldIds} of derivedFieldDependencies(field)) {
          if (
            fieldIds.some(id =>
              refersToField(
                type === 'templated-string' ? id.replace(/^[#^/]\s*/, '') : id,
                targetId
              )
            )
          ) {
            references.push({
              type,
              ...location,
              path: [
                ...parametersPath,
                type === 'templated-string' ? 'template' : 'expression',
              ],
            });
          }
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
