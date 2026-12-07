// SPDX-License-Identifier: Apache-2.0

import {dataModel, type NotebookDefinition} from '../dataModel.ts';
import {derivedFieldDependencies} from './fieldReferences.ts';
import {
  conditionReferences,
  fieldChoiceOptions,
  isRecord,
} from './conditionReferences.ts';

type UiSpec = NotebookDefinition['uiSpec'];
type Field = UiSpec['fields'][string];

export type ChoiceLocation = {
  formId?: string;
  sectionId?: string;
  fieldId?: string;
  path: string;
};

// Choice reference
// Its either the condition, which adds node
// or (templated string | computed expression): reference inside a template or formula
// or the summary, hrid, parent field display
export type ChoiceReference = ChoiceLocation &
  (
    | {
        type: 'field-condition' | 'section-condition' | 'option-condition';
        node: Record<string, unknown>;
      }
    | {
        type: 'templated-string' | 'computed-expression';
        field: Field;
        source: string;
        qualified?: boolean;
      }
    | {type: 'form-summary' | 'form-hrid' | 'parent-field-display'}
  );

export function buildChoiceReferenceGraph(uiSpec: UiSpec) {
  const graph = new Map<string, ChoiceReference[]>();
  const sectionForms = new Map<string, string>();
  const fieldSections = new Map<string, string>();
  const add = (id: string, reference: ChoiceReference) => {
    const references = graph.get(id);
    if (references) references.push(reference);
    else graph.set(id, [reference]);
  };

  const scanCondition = (
    value: unknown,
    location: ChoiceLocation,
    type: 'field-condition' | 'section-condition' | 'option-condition'
  ) => {
    for (const {fieldId, node, childIndices} of conditionReferences(value)) {
      const suffix = childIndices
        .map(index => `.conditions[${index}]`)
        .join('');
      add(fieldId, {...location, type, node, path: location.path + suffix});
    }
  };

  for (const [formId, form] of Object.entries(uiSpec.viewsets)) {
    for (const sectionId of form.views) {
      if (!sectionForms.has(sectionId)) sectionForms.set(sectionId, formId);
    }
    if (form.hridField)
      add(form.hridField, {type: 'form-hrid', formId, path: 'hridField'});
    form.summary_fields?.forEach((id, index) =>
      add(id, {type: 'form-summary', formId, path: `summary_fields[${index}]`})
    );
  }
  for (const [sectionId, section] of Object.entries(uiSpec.views)) {
    for (const fieldId of section.fields) {
      if (!fieldSections.has(fieldId)) fieldSections.set(fieldId, sectionId);
    }
    scanCondition(
      section.condition,
      {formId: sectionForms.get(sectionId), sectionId, path: 'condition'},
      'section-condition'
    );
  }
  for (const [fieldId, field] of Object.entries(uiSpec.fields)) {
    const sectionId = fieldSections.get(fieldId);
    const formId =
      sectionId === undefined ? undefined : sectionForms.get(sectionId);
    const location = {formId, sectionId, fieldId};
    const params = field['component-parameters'];
    scanCondition(
      field.condition,
      {...location, path: 'condition'},
      'field-condition'
    );
    fieldChoiceOptions(field).forEach((option, index) => {
      if (isRecord(option)) {
        scanCondition(
          option.condition,
          {
            ...location,
            path: `component-parameters.ElementProps.options[${index}].condition`,
          },
          'option-condition'
        );
      }
    });
    if (
      field['component-name'] === 'ParentFieldDisplay' &&
      typeof params.parentFieldId === 'string'
    ) {
      add(params.parentFieldId, {
        ...location,
        type: 'parent-field-display',
        path: 'component-parameters.parentFieldId',
      });
    }
    for (const {type, fieldIds} of derivedFieldDependencies(field)) {
      const key = type === 'computed-expression' ? 'expression' : 'template';
      const source = params[key];
      if (typeof source !== 'string') continue;
      // Mustache block tags can use a choice value as a truthiness test.
      const ids = new Set(fieldIds.map(id => id.replace(/^[#^/]\s*/, '')));
      for (const id of ids) {
        const qualification = dataModel.resolveRefType(id);
        if (qualification === 'PARENT_FIELD') {
          const parentId = dataModel.decodeParentRef(id);
          if (parentId)
            add(parentId, {
              ...location,
              type,
              field,
              source,
              qualified: true,
              path: `component-parameters.${key}`,
            });
        } else if (qualification === 'RELATED_FIELD') {
          const related = dataModel.splitRelatedReference(id);
          if (related) {
            add(related.fieldId, {
              ...location,
              type,
              field,
              source,
              qualified: true,
              path: `component-parameters.${key}`,
            });
          }
        } else if (
          qualification === 'FIELD' ||
          Object.hasOwn(uiSpec.fields, id)
        ) {
          add(id, {
            ...location,
            type,
            field,
            source,
            path: `component-parameters.${key}`,
          });
        }
      }
    }
  }
  return {graph, sectionForms, fieldSections};
}
