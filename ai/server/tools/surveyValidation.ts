// SPDX-License-Identifier: Apache-2.0

import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {z} from 'zod';
import {dataModel, type NotebookDefinition} from '../dataModel.ts';
import type {SurveyDraft} from '../surveyDraft.ts';
import {toolResult} from '../utils/_shared.ts';
import {validateSurveyIssues} from '../utils/surveyValidation.ts';

export function registerSurveyValidationTool(
  server: McpServer,
  draft: SurveyDraft
) {
  server.registerTool(
    'validate_survey_schema',
    {
      description:
        'Validate the current draft or a proposed notebook bundle. Returns errors and warnings with paths. Does not edit the draft.',
      inputSchema: {
        notebook: z
          .unknown()
          .optional()
          .describe(
            'Proposed notebook bundle containing uiSpec and metadata. Omit to check the current draft.'
          ),
      },
      annotations: {readOnlyHint: true, openWorldHint: false},
    },
    ({notebook}) => {
      const snapshot = notebook === undefined ? draft.read() : undefined;
      let definition: NotebookDefinition;
      try {
        definition =
          snapshot?.notebook ??
          dataModel.normalizeNotebookUiSpecification(notebook);
      } catch (error) {
        return toolResult({
          valid: false,
          issues: notebookIssues(notebook, error),
        });
      }
      const issues = validateSurveyIssues(definition);
      return toolResult({
        valid: !issues.some(issue => issue.severity === 'error'),
        ...(snapshot && {revision: snapshot.revision}),
        issues,
      });
    }
  );
}

type Issue = {
  severity: 'error' | 'warning';
  code: string;
  path: (string | number)[];
  message: string;
};

function notebookIssues(notebook: unknown, error: unknown): Issue[] {
  // The normalizer exposes a message. Recover schema paths only when the
  // submitted bundle is already in the shape that the schema parses.
  const message = dataModel.notebookUiSpecificationValidationMessage(error);
  const input =
    dataModel.NotebookUiSpecificationInputSchema.safeParse(notebook);
  if (
    input.success &&
    !dataModel.notebookUiSpecificationNeedsMigration(input.data)
  ) {
    const parsed = dataModel.NotebookDefinitionSchema.safeParse(input.data);
    if (!parsed.success) {
      return parsed.error.issues.map(({code, path, message}) => ({
        severity: 'error',
        code,
        path: path.map(part =>
          typeof part === 'symbol' ? String(part) : part
        ),
        message,
      }));
    }
    if (
      parsed.data.uiSpec.schemaVersion !==
      dataModel.CURRENT_NOTEBOOK_UI_SCHEMA_VERSION
    ) {
      return [
        {
          severity: 'error',
          code: 'unsupported_schema_version',
          path: ['uiSpec', 'schemaVersion'],
          message,
        },
      ];
    }
  }
  return [{severity: 'error', code: 'invalid_notebook', path: [], message}];
}
