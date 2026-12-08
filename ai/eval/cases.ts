// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import {getFieldInfo} from '@faims3/forms';
import type {SurveyDraft} from '../server/surveyDraft.ts';
import {readChoiceConfig} from '../server/utils/choiceValues.ts';
import {isRecord} from '../server/utils/conditionReferences.ts';

type Snapshot = ReturnType<SurveyDraft['read']>;

export type ToolCall = {
  tool: string;
  arguments?: Record<string, unknown>;
  result?: {structured_content?: Record<string, unknown>};
};

export type EvalCase = {
  id: string;
  fixture: URL;
  prompt: string;
  grade: (result: {
    before: Snapshot;
    after: Snapshot;
    calls: ToolCall[];
    reply: string;
  }) => void;
};

const sampleNotebook = new URL(
  '../server/sample-notebook.json',
  import.meta.url
);

export const cases: EvalCase[] = [
  {
    id: 'create-field',
    fixture: sampleNotebook,
    prompt:
      'In the Site details section, append a required single-line text field labeled "Surveyor name" with the stored field ID "surveyor-name". Keep the existing survey as it is.',
    grade({before, after, calls}) {
      const fieldId = 'surveyor-name';
      const field = after.notebook.uiSpec.fields[fieldId];
      assert.ok(field, 'Surveyor name field was not created');
      const {fieldInfo, fallback} = getFieldInfo({
        namespace: field['component-namespace'],
        name: field['component-name'],
      });
      assert.ok(
        !fallback && fieldInfo.name === 'TextField',
        'Expected a text field'
      );
      assert.equal(field['type-returned'], 'faims-core::String');
      const {label, name, required, multiline, InputProps} =
        field['component-parameters'];
      assert.equal(label, 'Surveyor name');
      assert.equal(name, fieldId);
      assert.equal(required, true);
      assert.notEqual(multiline, true, 'Expected a single-line field');
      if (isRecord(InputProps) && typeof InputProps.rows === 'number') {
        assert.ok(InputProps.rows <= 1, 'Expected a single-line field');
      }
      assert.ok(
        calls.some(call => call.tool === 'create_field'),
        'No successful create_field call'
      );

      const expected = structuredClone(before.notebook);
      expected.uiSpec.fields[fieldId] = field;
      expected.uiSpec.views['site-details'].fields.push(fieldId);
      assert.deepEqual(
        after.notebook,
        expected,
        'Unexpected changes outside the new field'
      );
    },
  },
  {
    id: 'migrate-choice-value',
    fixture: new URL('./fixtures/site-condition.json', import.meta.url),
    prompt:
      'Change the stored value of the "Needs attention" option in Site condition from "NeedsAttention" to "needs_attention". Keep its display label and make sure Condition notes still appears for the same selection.',
    grade({before, after, calls}) {
      const expected = structuredClone(before.notebook);
      const option = readChoiceConfig(
        expected.uiSpec.fields['site-condition']
      )?.options.find(
        (option): option is {value: string} =>
          !!option &&
          typeof option === 'object' &&
          'value' in option &&
          option.value === 'NeedsAttention'
      );
      assert.ok(option, 'Fixture is missing the choice to migrate');
      option.value = 'needs_attention';
      expected.uiSpec.fields['condition-notes'].condition = {
        operator: 'equal',
        field: 'site-condition',
        value: 'needs_attention',
      };
      assert.deepEqual(
        after.notebook,
        expected,
        'Choice migration or visibility updates differ from the expected edit'
      );

      const previewDigests = new Set<unknown>();
      const appliedPreview = calls
        .filter(call => call.tool === 'migrate_choice_option_values')
        .some(call => {
          const digest = call.result?.structured_content?.planDigest;
          if (
            call.arguments?.mode === 'preview' &&
            typeof digest === 'string'
          ) {
            previewDigests.add(digest);
          }
          return (
            call.arguments?.mode === 'apply' &&
            previewDigests.has(call.arguments.planDigest)
          );
        });
      assert.ok(
        appliedPreview,
        'Expected a successful preview followed by an apply with its digest'
      );
    },
  },
  {
    id: 'summarize-survey',
    fixture: sampleNotebook,
    prompt:
      'Summarize the current survey by naming its forms, sections, and fields. Please leave the survey unchanged.',
    grade({before, after, calls, reply}) {
      assert.equal(
        after.revision,
        before.revision,
        'A read-only task committed an edit'
      );
      assert.deepEqual(after.notebook, before.notebook);
      assert.ok(
        calls.some(call => call.tool === 'get_survey_structure'),
        'No successful survey structure call'
      );
      for (const label of [
        'Site survey',
        'Site details',
        'Site name',
        'Field notes',
      ]) {
        assert.ok(
          reply.toLowerCase().includes(label.toLowerCase()),
          `Summary is missing "${label}"`
        );
      }
    },
  },
];
