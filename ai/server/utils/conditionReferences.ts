// SPDX-License-Identifier: Apache-2.0

import {dataModel, type NotebookDefinition} from '../dataModel.ts';

type Field = NotebookDefinition['uiSpec']['fields'][string];
type ConditionReference = {
  fieldId: string;
  node: Record<string, unknown>;
  childIndices: number[];
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function elementProps(field: Field) {
  const props = field['component-parameters'].ElementProps;
  return isRecord(props) ? props : undefined;
}

export function fieldChoiceOptions(field: Field): unknown[] {
  const options = elementProps(field)?.options;
  return Array.isArray(options) ? options : [];
}

export const literalChoiceOperators = new Set([
  'equal',
  'not-equal',
  'is-one-of',
  'is-not-one-of',
  'contains',
  'does-not-contain',
  'contains-one-of',
  'does-not-contain-any-of',
  'contains-all-of',
  'does-not-contain-all-of',
]);

/** Walk the original nodes so a migration can edit the reference in place. */
export function* conditionReferences(
  node: unknown,
  childIndices: number[] = []
): Generator<ConditionReference> {
  if (!isRecord(node)) return;
  if (typeof node.field === 'string') {
    yield {fieldId: node.field, node, childIndices};
  }
  if (Array.isArray(node.conditions)) {
    for (const [index, child] of node.conditions.entries()) {
      yield* conditionReferences(child, [...childIndices, index]);
    }
  }
}

export function conditionFieldIds(condition: unknown): Set<string> {
  return new Set(
    Array.from(conditionReferences(condition), ref => ref.fieldId)
  );
}

export function conditionReferenceScope(
  {uiSpec, metadata}: NotebookDefinition,
  formId: string
) {
  const formFields = new Set(dataModel.fieldIdsForViewset(uiSpec, formId));
  let parentTypes:
    | ReturnType<typeof dataModel.buildParentFieldTypes>['types']
    | undefined;
  let relatedTypes:
    | ReturnType<typeof dataModel.buildRelatedFieldTypes>['types']
    | undefined;

  return (ref: string): boolean => {
    if (formFields.has(ref) && Object.hasOwn(uiSpec.fields, ref)) return true;

    const context = {uiSpecification: uiSpec, formId};
    switch (dataModel.resolveRefType(ref)) {
      case 'PARENT_FIELD':
        parentTypes ??= dataModel.buildParentFieldTypes(context).types;
        return parentTypes.has(ref);
      case 'RELATED_FIELD':
        relatedTypes ??= dataModel.buildRelatedFieldTypes(context).types;
        return relatedTypes.has(ref);
      case 'METADATA': {
        const key = dataModel.decodeMetadataRef(ref);
        return (
          key !== null &&
          dataModel.isReferenceableMetadataKey(key) &&
          Object.hasOwn(metadata.custom ?? {}, key)
        );
      }
      default:
        return false;
    }
  };
}
