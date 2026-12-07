import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';
import {dataModel, type NotebookDefinition} from '../dataModel.ts';
import {SurveyEditError, type SurveyDraft} from '../surveyDraft.ts';
import {
  conditionReferences,
  conditionReferenceScope,
} from './conditionReferences.ts';
import {VisibilityCycleError} from './visibilityCycles.ts';

export function getForm(spec: NotebookDefinition['uiSpec'], formId: string) {
  if (!Object.hasOwn(spec.viewsets, formId)) {
    throw new SurveyEditError('invalid_edit', `Unknown form "${formId}".`);
  }
  return spec.viewsets[formId];
}

export function getSection(
  spec: NotebookDefinition['uiSpec'],
  formId: string,
  sectionId: string
) {
  if (
    !getForm(spec, formId).views.includes(sectionId) ||
    !Object.hasOwn(spec.views, sectionId)
  ) {
    throw new SurveyEditError(
      'invalid_edit',
      `Section "${sectionId}" is not in form "${formId}".`
    );
  }
  return spec.views[sectionId];
}

export function edit(
  draft: SurveyDraft,
  expectedRevision: number,
  apply: (notebook: NotebookDefinition) => void,
  responseMode?: 'notebook' | 'summary'
) {
  try {
    return toolResult(
      responseMode === 'notebook'
        ? draft.edit(expectedRevision, apply)
        : draft.edit(expectedRevision, apply, 'summary')
    );
  } catch (error) {
    return surveyToolError(error, draft.getRevision());
  }
}

export function surveyToolError(error: unknown, revision: number) {
  return toolResult(
    {
      code: error instanceof SurveyEditError ? error.code : 'invalid_edit',
      message: dataModel.notebookUiSpecificationValidationMessage(error),
      revision,
      ...(error instanceof VisibilityCycleError && {issues: [error.issue]}),
    },
    true
  );
}

export function toolResult(
  data: Record<string, unknown>,
  isError = false
): CallToolResult {
  return {
    content: [{type: 'text', text: JSON.stringify(data)}],
    structuredContent: data,
    ...(isError ? {isError} : {}),
  };
}

export function validateFormCondition(
  notebook: NotebookDefinition,
  formId: string,
  condition: NonNullable<
    NotebookDefinition['uiSpec']['views'][string]['condition']
  > | null
) {
  const canReference = conditionReferenceScope(notebook, formId);
  for (const {fieldId} of conditionReferences(condition)) {
    if (!canReference(fieldId)) {
      throw new SurveyEditError(
        'invalid_edit',
        `Condition references unavailable field "${fieldId}" in form "${formId}".`
      );
    }
  }
  dataModel.compileExpression(condition);
}
