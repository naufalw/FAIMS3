// SPDX-License-Identifier: Apache-2.0

import type {NotebookDefinition} from '@faims3/data-model';
import {dataModel} from './dataModel.ts';

/** An edit rejected because its revision is stale or its contents are invalid. */
export class SurveyEditError extends Error {
  readonly code: 'revision_conflict' | 'invalid_edit';

  constructor(code: SurveyEditError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Create an in-memory, normalized survey draft with optimistic concurrency.
 * Reads return copies; edits apply to a copy and commit only after normalization
 * succeeds. Each successful edit increments the revision.
 * @param initialNotebook Notebook data to normalize into the initial draft.
 */
export function createSurveyDraft(initialNotebook: unknown) {
  let notebook = dataModel.normalizeNotebookUiSpecification(initialNotebook);
  let revision = 0;

  function read() {
    return {revision, notebook: structuredClone(notebook)};
  }

  /** Apply an edit against the expected revision and return the updated draft. */
  function edit(
    expectedRevision: number,
    apply: (notebook: NotebookDefinition) => void
  ): ReturnType<typeof read>;
  function edit(
    expectedRevision: number,
    apply: (notebook: NotebookDefinition) => void,
    responseMode: 'summary'
  ): ReturnType<typeof summarizeEdit> & {revision: number};
  function edit(
    expectedRevision: number,
    apply: (notebook: NotebookDefinition) => void,
    responseMode?: 'summary'
  ) {
    if (expectedRevision !== revision) {
      throw new SurveyEditError(
        'revision_conflict',
        'The draft has changed. Read it with get_survey_structure before retrying.'
      );
    }

    const candidate = structuredClone(notebook);
    apply(candidate);
    const next = dataModel.normalizeNotebookUiSpecification(candidate);
    const summary =
      responseMode === 'summary' ? summarizeEdit(notebook, next) : undefined;
    notebook = next;
    revision += 1;
    return summary ? {revision, ...summary} : read();
  }

  return {read, edit, getRevision: () => revision};
}

function summarizeEdit(before: NotebookDefinition, after: NotebookDefinition) {
  const counts: Record<string, number> = {};
  const changedIds = (
    kind: string,
    previous: Record<string, unknown>,
    current: Record<string, unknown>
  ) => {
    return [
      ...new Set([...Object.keys(previous), ...Object.keys(current)]),
    ].filter(id => {
      if (JSON.stringify(previous[id]) === JSON.stringify(current[id]))
        return false;
      const change = !Object.hasOwn(previous, id)
        ? 'Created'
        : !Object.hasOwn(current, id)
          ? 'Deleted'
          : 'Updated';
      const key = `${kind}${change}`;
      counts[key] = (counts[key] ?? 0) + 1;
      return true;
    });
  };
  const changedFieldIds = changedIds(
    'fields',
    before.uiSpec.fields,
    after.uiSpec.fields
  );
  const changedSectionIds = changedIds(
    'sections',
    before.uiSpec.views,
    after.uiSpec.views
  );
  const changedFormIds = changedIds(
    'forms',
    before.uiSpec.viewsets,
    after.uiSpec.viewsets
  );
  return {
    counts,
    changedFieldIds,
    changedSectionIds,
    changedFormIds,
    blockers: [],
    warnings: [],
  };
}

export type SurveyDraft = ReturnType<typeof createSurveyDraft>;
