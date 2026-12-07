// SPDX-License-Identifier: Apache-2.0

import {FORCE_IGNORED_FIELDS, getFieldInfo} from '@faims3/forms';
import type {NotebookDefinition} from '../dataModel.ts';

type UiSpec = NotebookDefinition['uiSpec'];

type Issue = {
  severity: 'error' | 'warning';
  code: string;
  path: (string | number)[];
  message: string;
};

/** Validate a field's component after its notebook has passed base schema validation. */
export function fieldSchemaIssues(uiSpec: UiSpec, fieldId: string): Issue[] {
  const path = ['uiSpec', 'fields', fieldId];
  if (!Object.hasOwn(uiSpec.fields, fieldId)) {
    return [
      {
        severity: 'error',
        code: 'unknown_field',
        path,
        message: `Unknown field "${fieldId}".`,
      },
    ];
  }

  const field = uiSpec.fields[fieldId];
  const namespace = field['component-namespace'];
  const name = field['component-name'];
  const params = field['component-parameters'];
  const {fieldInfo, fallback} = getFieldInfo({namespace, name});
  if (fallback) {
    const ignored = FORCE_IGNORED_FIELDS.some(
      entry => entry.namespace === namespace && entry.name === name
    );
    return [
      {
        severity: ignored ? 'warning' : 'error',
        code: 'unknown_field_type',
        path: [...path, 'component-name'],
        message: `Field "${fieldId}" uses unregistered component "${namespace}::${name}".`,
      },
    ];
  }

  const issues: Issue[] = [];
  const parsed = fieldInfo.fieldPropsSchema?.safeParse(params);
  if (parsed && !parsed.success) {
    for (const issue of parsed.error.issues) {
      issues.push({
        severity: 'error',
        code: issue.code,
        path: [
          ...path,
          'component-parameters',
          ...issue.path.map(part =>
            typeof part === 'symbol' ? String(part) : part
          ),
        ],
        message: issue.message,
      });
    }
  }

  if (
    namespace === 'faims-custom' &&
    name === 'RelatedRecordSelector' &&
    typeof params.related_type === 'string' &&
    !Object.hasOwn(uiSpec.viewsets, params.related_type)
  ) {
    issues.push({
      severity: 'error',
      code: 'missing_form_reference',
      path: [...path, 'component-parameters', 'related_type'],
      message: `Related-record field "${fieldId}" references unknown form "${params.related_type}".`,
    });
  }

  return issues;
}
