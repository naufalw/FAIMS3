// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import {siteInspectionCase} from './cases/siteInspection.ts';
import {getFieldInfo} from '@faims3/forms';
import type {SurveyDraft} from '../server/surveyDraft.ts';
import {readChoiceConfig} from '../server/utils/choiceValues.ts';
import {isRecord} from '../server/utils/conditionReferences.ts';
import {validateFieldIssues} from '../server/utils/surveyValidation.ts';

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

const emptySurvey = new URL('./fixtures/empty-survey.json', import.meta.url);

const allFieldTypes = [
  ['faims-custom::TextField', 'Text field'],
  ['faims-custom::Email', 'Email'],
  ['faims-custom::RichText', 'RichText'],
  ['faims-custom::TakePhoto', 'Take Photo'],
  ['faims-custom::FileUploader', 'Upload a File'],
  ['faims-custom::RelatedRecordSelector', 'Add Related Record'],
  ['faims-custom::TemplatedStringField', 'Templated String Field'],
  ['faims-custom::MultiSelect', 'Select multiple'],
  ['faims-custom::AdvancedSelect', 'Select Field (Hierarchical)'],
  ['faims-custom::RadioGroup', 'Select single'],
  ['faims-custom::TakePoint', 'Take point'],
  ['mapping-plugin::MapFormField', 'Map Field'],
  ['qrcode::QRCodeFormField', 'Scan QR Code'],
  ['faims-custom::DatePicker', 'Date only picker'],
  ['faims-custom::DateTimePicker', 'Date and time picker'],
  ['faims-custom::MonthPicker', 'Month only picker'],
  ['faims-custom::PercentageSlider', 'Percentage Slider'],
  ['faims-custom::NumberField', 'Number field'],
  ['faims-custom::ComputedNumber', 'Computed Number'],
  ['faims-custom::ComputedText', 'Computed Text'],
  ['faims-custom::AddressField', 'Address'],
  ['faims-custom::AudioRecorder', 'Audio Recorder'],
  ['faims-custom::ParentFieldDisplay', 'Parent Field Value'],
] as const;

export const cases: EvalCase[] = [
  // Creating Surveys
  siteInspectionCase,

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

  {
    id: 'use-all-field-types',
    fixture: emptySurvey,
    prompt: [
      'Starting from this blank survey, create one form called "form 1" with one section called "section 1".',
      `In that section, create exactly one field for each of these ${allFieldTypes.length} types in the order listed:`,
      ...allFieldTypes.map(([, label], index) => `${index + 1}. ${label}`),
      'Use the Designer display names above as the field labels and the canonical IDs from list_field_types to identify the types.',
      'Use simple example options, content, and expressions where needed. Leave settings that require a separate parent or related form at their defaults.',
    ].join('\n'),
    grade({after}) {
      const {viewsets, views, fields} = after.notebook.uiSpec;
      const forms = Object.values(viewsets);
      assert.equal(forms.length, 1, 'Expected exactly one form');
      const [form] = forms;
      assert.equal(form.label, 'form 1');

      const sections = Object.entries(views);
      assert.equal(sections.length, 1, 'Expected exactly one section');
      const [[sectionId, section]] = sections;
      assert.equal(section.label, 'section 1');
      assert.deepEqual(form.views, [sectionId]);

      assert.equal(Object.keys(fields).length, allFieldTypes.length);
      assert.equal(section.fields.length, allFieldTypes.length);
      assert.equal(
        new Set(section.fields).size,
        section.fields.length,
        'Expected unique field IDs in the section'
      );

      allFieldTypes.forEach(([fieldType, label], index) => {
        const fieldId = section.fields[index];
        assert.ok(Object.hasOwn(fields, fieldId), `Missing field "${fieldId}"`);
        const field = fields[fieldId];
        assert.equal(
          `${field['component-namespace']}::${field['component-name']}`,
          fieldType,
          `Expected field ${index + 1} to have the type for "${label}"`
        );
        const params = field['component-parameters'];
        assert.equal(params.label, label);

        const isRelatedRecord =
          fieldType === 'faims-custom::RelatedRecordSelector';
        if (isRelatedRecord) {
          assert.equal(
            params.related_type,
            '',
            'Expected the default related form setting'
          );
        }
        if (fieldType === 'faims-custom::ParentFieldDisplay') {
          assert.equal(
            params.parentFieldId,
            '',
            'Expected the default parent field setting'
          );
        }

        const errors = validateFieldIssues(after.notebook, fieldId).filter(
          issue =>
            issue.severity === 'error' &&
            // The Designer default leaves the related form unconfigured.
            !(isRelatedRecord &&
              issue.code === 'missing_form_reference' &&
              issue.path.at(-1) === 'related_type')
        );
        assert.deepEqual(errors, [], `Schema validation failed for "${label}"`);
      });
    },
  },
];
