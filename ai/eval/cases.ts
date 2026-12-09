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

const siteSurvey = new URL('./fixtures/site-survey.json', import.meta.url);
const emptySurvey = new URL('./fixtures/empty-survey.json', import.meta.url);
export const cases: EvalCase[] = [
  // Creating Surveys

  {
    id: 'create-one-form-section-field',
    fixture: emptySurvey,
    prompt:
      'Create a new form called "form 1", create a new section called "section 1", and create a single-line text field in that section labelled "field 1"',
    grade({before, after}) {
      const {viewsets, views, fields} = after.notebook.uiSpec;
      const formEntry = Object.entries(viewsets).find(
        ([, form]) => form.label === 'form 1'
      );
      assert.ok(formEntry, 'Expected a form labelled "form 1"');
      const [formId, form] = formEntry;

      const sectionEntry = Object.entries(views).find(
        ([, section]) => section.label === 'section 1'
      );
      assert.ok(sectionEntry, 'Expected a section labelled "section 1"');
      const [sectionId, section] = sectionEntry;

      const fieldEntry = Object.entries(fields).find(
        ([, field]) => field['component-parameters'].label === 'field 1'
      );
      assert.ok(fieldEntry, 'Expected a field labelled "field 1"');
      const [fieldId, field] = fieldEntry;
      const {fieldInfo, fallback} = getFieldInfo({
        namespace: field['component-namespace'],
        name: field['component-name'],
      });
      assert.ok(
        !fallback && fieldInfo.name === 'TextField',
        'Expected a text field'
      );
      assert.equal(field['type-returned'], 'faims-core::String');
      const {name, multiline, InputProps} = field['component-parameters'];
      assert.equal(name, fieldId);
      assert.notEqual(multiline, true, 'Expected a single-line field');
      if (isRecord(InputProps) && typeof InputProps.rows === 'number') {
        assert.ok(InputProps.rows <= 1, 'Expected a single-line field');
      }

      const expected = structuredClone(before.notebook);
      expected.uiSpec.viewsets[formId] = {...form, views: [sectionId]};
      expected.uiSpec.visible_types.push(formId);
      expected.uiSpec.views[sectionId] = {...section, fields: [fieldId]};
      expected.uiSpec.fields[fieldId] = field;
      assert.deepEqual(
        after.notebook,
        expected,
        'Expected only the new visible form, its section, and its field'
      );
    },
  },

];
