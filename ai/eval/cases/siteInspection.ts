// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import {getFieldInfo} from '@faims3/forms';
import {dataModel} from '../../server/dataModel.ts';
import {readChoiceConfig} from '../../server/utils/choiceValues.ts';
import {isRecord} from '../../server/utils/conditionReferences.ts';
import {validateSurveyIssues} from '../../server/utils/surveyValidation.ts';
import type {CompiledUiSpecModel} from '@faims3/data-model';
import type {EvalCase} from '../cases.ts';

export const siteInspectionCase: EvalCase = {
  id: 'create-site-damage-inspection',
  fixture: new URL('../fixtures/empty-survey.json', import.meta.url),
  prompt: `Build a FAIMS survey for field technicians recording one inspection per site visit.

Create one visible form named "Site Damage Inspection" with these two sections in order.

1. "Inspection"
   - "Site ID" is required single-line text. Use help text "Enter the ID from the site register."
   - "Damage observed?" is a required single-choice field. Offer "Yes" (stored value "yes") and "No" (stored value "no"), in that order. Start with no selection.
2. "Damage Details"
   - "Damage description" is required multiline text. Use help text "Describe what was damaged and where."
   - "Severity" is a required single-choice field. Offer "Minor" (stored value "minor") and "Critical" (stored value "critical"), in that order. Start with no selection.
   - "Immediate action taken" is required multiline text when shown. Use help text "Describe what you did to make the site safe."

Keep the Inspection section and both of its fields visible at all times. Show Damage Details only when Damage observed? is Yes. Within Damage Details, show Immediate action taken only when Severity is Critical. Hide Immediate action taken while severity is unanswered or Minor. Hidden fields must never block submission, including if someone switches Damage observed? from Yes to No after choosing Critical.

Use the section and field order shown above. Do not add other sections or fields. Apply the design through the survey tools.`,
  grade({after}) {
    const {notebook} = after;
    const {fields, views, viewsets, visible_types} = notebook.uiSpec;
    const errors = validateSurveyIssues(notebook).filter(
      issue => issue.severity === 'error'
    );
    assert.deepEqual(errors, [], 'Survey definition errors');

    const forms = Object.entries(viewsets);
    assert.equal(forms.length, 1, 'Expected one form');
    const [[formId, form]] = forms;
    assert.equal(form.label, 'Site Damage Inspection');
    assert.deepEqual(visible_types, [formId]);

    assert.equal(Object.keys(views).length, 2, 'Expected exactly two sections');
    assert.deepEqual(
      form.views.map(id => views[id].label),
      ['Inspection', 'Damage Details']
    );
    const [inspection, damageDetails] = form.views;
    assert.equal(Object.keys(fields).length, 5, 'Expected exactly five fields');

    const checkFields = (
      sectionId: string,
      expected: readonly (readonly [
        string,
        'short' | 'long' | 'choice',
        string?,
      ])[]
    ) => {
      const ids = views[sectionId].fields;
      assert.deepEqual(
        ids.map(id => fields[id]['component-parameters'].label),
        expected.map(([label]) => label)
      );
      for (const [index, [label, kind, help]] of expected.entries()) {
        const field = fields[ids[index]];
        const props = field['component-parameters'];
        assert.equal(props.required, true, `${label} must be required`);
        assert.equal(field['component-namespace'], 'faims-custom');
        if (kind === 'choice') {
          assert.ok(
            ['Select', 'RadioGroup'].includes(field['component-name']),
            `${label} must be single-choice`
          );
          assert.ok(
            field.initialValue == null || field.initialValue === '',
            `${label} must start unanswered`
          );
        } else {
          assert.equal(field['component-name'], 'TextField');
          assert.equal(props.helperText, help, label + ' help text');
          const legacyRows = isRecord(props.InputProps)
            ? props.InputProps.rows
            : undefined;
          const multiline =
            props.multiline === true ||
            (typeof legacyRows === 'number' && legacyRows > 1);
          assert.equal(multiline, kind === 'long', `${label} text mode`);
        }
      }
      return ids;
    };

    const [site, damage] = checkFields(inspection, [
      ['Site ID', 'short', 'Enter the ID from the site register.'],
      ['Damage observed?', 'choice'],
    ]);
    const [description, severity, action] = checkFields(damageDetails, [
      ['Damage description', 'long', 'Describe what was damaged and where.'],
      ['Severity', 'choice'],
      [
        'Immediate action taken',
        'long',
        'Describe what you did to make the site safe.',
      ],
    ]);

    const options = (id: string) =>
      readChoiceConfig(fields[id])?.options.map(option => {
        assert.ok(isRecord(option));
        assert.ok(option.condition == null, 'Choices must always be available');
        return [option.label, option.value];
      });
    assert.deepEqual(options(damage), [
      ['Yes', 'yes'],
      ['No', 'no'],
    ]);
    assert.deepEqual(options(severity), [
      ['Minor', 'minor'],
      ['Critical', 'critical'],
    ]);

    const uiSpec = structuredClone(notebook.uiSpec) as CompiledUiSpecModel;
    dataModel.compileUiSpecConditionals(uiSpec);
    const base = {[site]: 'SITE-001'};
    const yes = {...base, [damage]: 'yes'};
    const described = {...yes, [description]: 'Fence broken at the south gate'};
    const critical = {...described, [severity]: 'critical'};
    const scenarios = [
      {
        name: 'unanswered damage',
        values: base,
        sections: [inspection],
        visible: [site, damage],
        invalid: [damage],
      },
      {
        name: 'no damage',
        values: {...base, [damage]: 'no'},
        sections: [inspection],
        visible: [site, damage],
        invalid: [],
      },
      {
        name: 'yes, details blank',
        values: {...yes, [description]: ''},
        sections: [inspection, damageDetails],
        visible: [site, damage, description, severity],
        invalid: [description, severity],
      },
      {
        name: 'minor damage',
        values: {...described, [severity]: 'minor'},
        sections: [inspection, damageDetails],
        visible: [site, damage, description, severity],
        invalid: [],
      },
      {
        name: 'critical damage, action blank',
        values: {...critical, [action]: ''},
        sections: [inspection, damageDetails],
        visible: [site, damage, description, severity, action],
        invalid: [action],
      },
      {
        name: 'critical damage, action recorded',
        values: {...critical, [action]: 'Closed the gate'},
        sections: [inspection, damageDetails],
        visible: [site, damage, description, severity, action],
        invalid: [],
      },
      {
        name: 'no damage with stale critical severity',
        values: {...critical, [damage]: 'no', [action]: ''},
        sections: [inspection],
        visible: [site, damage],
        invalid: [],
      },
    ];

    const failures: string[] = [];
    for (const {name, values, sections, visible, invalid} of scenarios) {
      const input = {uiSpec, values, viewsetId: formId};
      const actualSections = dataModel.currentlyVisibleViews(input);
      const actualVisible = dataModel.currentlyVisibleFields(input);
      const actualInvalid = actualVisible.filter(id => {
        const field = fields[id];
        const props = field['component-parameters'];
        const {fieldInfo} = getFieldInfo({
          namespace: field['component-namespace'],
          name: field['component-name'],
        });
        return (
          props.required === true &&
          fieldInfo.fieldDataSchemaFunction?.(props).safeParse(values[id])
            .success === false
        );
      });
      for (const [check, actual, expected] of [
        ['visible sections', actualSections, sections],
        ['visible fields', actualVisible, visible],
        ['invalid fields', actualInvalid, invalid],
      ] as const) {
        try {
          assert.deepEqual(actual, expected);
        } catch {
          failures.push(
            `${name}: ${check} expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
          );
        }
      }
    }
    assert.deepEqual(failures, [], failures.join('\n'));
  },
};
