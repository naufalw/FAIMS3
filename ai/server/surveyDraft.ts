// SPDX-License-Identifier: Apache-2.0

import type {NotebookDefinition} from '@faims3/data-model';
import {dataModel} from './dataModel.ts';

export class SurveyEditError extends Error {
  readonly code: 'revision_conflict' | 'invalid_edit';

  constructor(code: SurveyEditError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

export function createSurveyDraft(initialNotebook: unknown) {
  let notebook = dataModel.normalizeNotebookUiSpecification(initialNotebook);
  let revision = 0;

  function read() {
    return {revision, notebook: structuredClone(notebook)};
  }

  function edit(
    expectedRevision: number,
    apply: (notebook: NotebookDefinition) => void
  ) {
    if (expectedRevision !== revision) {
      throw new SurveyEditError(
        'revision_conflict',
        'The draft has changed. Read it with get_survey before retrying.'
      );
    }


    const candidate = structuredClone(notebook);
    apply(candidate);
    notebook = dataModel.normalizeNotebookUiSpecification(candidate);
    revision += 1;
    return read();
  }

  return {read, edit};
}

export type SurveyDraft = ReturnType<typeof createSurveyDraft>;
