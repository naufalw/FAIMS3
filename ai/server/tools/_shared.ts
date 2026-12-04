import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';
import {dataModel, type NotebookDefinition} from '../dataModel.ts';
import {SurveyEditError, type SurveyDraft} from '../surveyDraft.ts';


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
  apply: (notebook: NotebookDefinition) => void
) {
  try {
    return toolResult(draft.edit(expectedRevision, apply));
  } catch (error) {
    return surveyToolError(error, draft.read().revision);
  }
}

export function surveyToolError(error: unknown, revision: number) {
  return toolResult(
    {
      code: error instanceof SurveyEditError ? error.code : 'invalid_edit',
      message: dataModel.notebookUiSpecificationValidationMessage(error),
      revision,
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
