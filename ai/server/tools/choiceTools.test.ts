// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {dataModel, type NotebookDefinition} from '../dataModel.ts';
import {createSurveyDraft} from '../surveyDraft.ts';
import {registerChoiceTools} from './choiceTools.ts';
import {registerFieldTools} from './fields.ts';
import {registerSurveyValidationTool} from './surveyValidation.ts';

const location = {formId: 'survey', sectionId: 'main'};
const condition = (
  field: string,
  operator = 'equal',
  value: unknown = 'Yes'
) => ({
  field,
  operator,
  value,
});
const valueChanges = [
  {from: 'Yes', to: 'yes'},
  {from: 'None', to: 'none'},
];
const optionList = [
  {value: 'Yes', label: 'Yes label'},
  {value: 'None', label: 'None label'},
];

function field(
  name: string,
  componentName: string,
  parameters: Record<string, unknown> = {},
  extra: Partial<NotebookDefinition['uiSpec']['fields'][string]> = {}
): NotebookDefinition['uiSpec']['fields'][string] {
  return {
    'component-namespace': 'faims-custom',
    'component-name': componentName,
    'type-returned': 'faims-core::String',
    'component-parameters': {name, label: name, ...parameters},
    exportName: name,
    ...extra,
  };
}

function choice(
  name: string,
  extra: Partial<NotebookDefinition['uiSpec']['fields'][string]> = {}
) {
  return field(
    name,
    'MultiSelect',
    {
      ElementProps: {
        options: structuredClone(optionList),
        exclusiveOptions: ['None'],
        enableOtherOption: true,
      },
    },
    {...extra, 'type-returned': 'faims-core::Array'}
  );
}

function notebook(
  fields: NotebookDefinition['uiSpec']['fields']
): NotebookDefinition {
  return dataModel.normalizeNotebookUiSpecification({
    uiSpec: {
      schemaVersion: dataModel.CURRENT_NOTEBOOK_UI_SCHEMA_VERSION,
      fields,
      views: {[location.sectionId]: {fields: Object.keys(fields)}},
      viewsets: {[location.formId]: {views: [location.sectionId]}},
      visible_types: [location.formId],
      settings: {showQrCodeButton: false},
    },
    metadata: {
      information: {
        notebookVersion: '',
        purposeMarkdown: '',
        projectLeadLabel: '',
        leadInstitution: '',
      },
    },
  });
}

type TestCall = (request: Parameters<Client['callTool']>[0]) => Promise<{
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}>;

async function withTools(
  initial: NotebookDefinition,
  run: (
    call: TestCall,
    draft: ReturnType<typeof createSurveyDraft>,
    client: Client
  ) => Promise<void>
) {
  const draft = createSurveyDraft(initial);
  const server = new McpServer({name: 'test', version: '1'});
  registerChoiceTools(server, draft);
  registerFieldTools(server, draft);
  registerSurveyValidationTool(server, draft);
  const client = new Client({name: 'test', version: '1'});
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    await run(
      async request => {
        const result = await client.callTool(request);
        return {
          ...result,
          structuredContent: result.structuredContent as
            | Record<string, unknown>
            | undefined,
        };
      },
      draft,
      client
    );
  } finally {
    await client.close();
    await server.close();
  }
}

function migrate(
  call: TestCall,
  fields: Array<
    typeof location & {fieldId: string; valueChanges: typeof valueChanges}
  >,
  overrides: Record<string, unknown> = {}
) {
  return call({
    name: 'migrate_choice_option_values',
    arguments: {
      mode: 'preview',
      expectedRevision: 0,
      fields,
      ...overrides,
    },
  });
}

test('previews and atomically swaps values, nested rules, option conditions and defaults by field ID', async () => {
  const initial = notebook({
    a: choice('a', {initialValue: ['Yes', 'None', 'stale']}),
    b: choice('b'),
    affected: field(
      'affected',
      'TextField',
      {},
      {
        condition: {
          operator: 'and',
          conditions: [
            {
              operator: 'or',
              conditions: [
                condition('a', 'contains-one-of', ['Yes', 'None']),
                condition('b'),
              ],
            },
            condition('a', 'does-not-contain', 'None'),
          ],
        },
      }
    ),
    picker: field('picker', 'RadioGroup', {
      ElementProps: {
        options: [
          {label: 'Visible', value: 'visible', condition: condition('a')},
        ],
      },
    }),
    template: field('template', 'TemplatedStringField', {
      template: 'Vehicle {{ a }}',
    }),
    computed: field('computed', 'ComputedText', {
      expression: '{b} == "Yes" ? "selected" : "other"',
    }),
  });
  initial.uiSpec.views.main.condition = condition('a', 'contains', 'Yes');
  await withTools(initial, async (call, draft) => {
    const requests = [
      {
        ...location,
        fieldId: 'a',
        valueChanges: [
          {from: 'Yes', to: 'None'},
          {from: 'None', to: 'Yes'},
        ],
      },
    ];
    const before = draft.read();
    const preview = (
      await migrate(call, requests, {
        includeChanges: true,
        cleanupDanglingValues: true,
      })
    ).structuredContent!;
    assert.equal(preview.canApply, true, JSON.stringify(preview));
    assert.equal(preview.revision, 0);
    assert.deepEqual(draft.read(), before);
    assert.ok(
      (preview.warnings as {type: string}[]).some(
        warning => warning.type === 'templated-string'
      )
    );
    assert.ok(
      (preview.warnings as {type: string}[]).some(
        warning => warning.type === 'dangling-choice-value'
      )
    );

    const mismatch = await migrate(call, requests, {
      mode: 'apply',
      planDigest: '0'.repeat(64),
      cleanupDanglingValues: true,
    });
    assert.equal(mismatch.structuredContent?.code, 'plan_digest_mismatch');
    assert.deepEqual(draft.read(), before);

    const applied = await migrate(call, requests, {
      mode: 'apply',
      planDigest: preview.planDigest,
      cleanupDanglingValues: true,
    });
    assert.equal(applied.isError, undefined, JSON.stringify(applied));
    assert.equal(applied.structuredContent?.revision, 1);
    assert.equal(Object.hasOwn(applied.structuredContent!, 'notebook'), false);
    assert.equal(Object.hasOwn(applied.structuredContent!, 'changes'), false);
    const {uiSpec} = draft.read().notebook;
    assert.deepEqual(uiSpec.fields.a['component-parameters'].ElementProps, {
      options: [
        {value: 'None', label: 'Yes label'},
        {value: 'Yes', label: 'None label'},
      ],
      exclusiveOptions: ['Yes'],
      enableOtherOption: true,
    });
    assert.deepEqual(uiSpec.fields.a.initialValue, ['None', 'Yes']);
    assert.deepEqual(uiSpec.fields.b, before.notebook.uiSpec.fields.b);
    assert.deepEqual(uiSpec.fields.affected.condition?.conditions, [
      {
        operator: 'or',
        conditions: [
          condition('a', 'contains-one-of', ['None', 'Yes']),
          condition('b'),
        ],
      },
      condition('a', 'does-not-contain', 'Yes'),
    ]);
    assert.deepEqual(
      uiSpec.views.main.condition,
      condition('a', 'contains', 'None')
    );
    assert.deepEqual(
      uiSpec.fields.picker['component-parameters'].ElementProps,
      {
        options: [
          {
            label: 'Visible',
            value: 'visible',
            condition: condition('a', 'equal', 'None'),
          },
        ],
      }
    );
    assert.equal(
      (
        await migrate(call, requests, {
          mode: 'apply',
          planDigest: preview.planDigest,
          cleanupDanglingValues: true,
        })
      ).structuredContent?.code,
      'revision_conflict'
    );
    assert.equal(draft.getRevision(), 1);
  });
});

test('rejects collisions, opaque comparisons, reject-policy references, and generic edits without saving', async () => {
  const initial = notebook({
    a: choice('a'),
    dependent: field(
      'dependent',
      'TextField',
      {},
      {condition: condition('a', 'regex', '^Yes')}
    ),
  });
  await withTools(initial, async (call, draft) => {
    const before = draft.read();
    const requests = [{...location, fieldId: 'a', valueChanges}];
    const preview = await migrate(call, requests);
    assert.equal(preview.structuredContent?.canApply, false);
    const blocked = await migrate(call, requests, {
      mode: 'apply',
      planDigest: preview.structuredContent?.planDigest,
    });
    assert.equal(blocked.structuredContent?.code, 'blocked_plan');
    assert.deepEqual(
      (blocked.structuredContent?.blockers as unknown[] | undefined)?.[0],
      {
        ...location,
        fieldId: 'dependent',
        path: 'condition',
        type: 'field-condition',
        message: 'Cannot safely rewrite the "regex" comparison against "a".',
      }
    );
    const collision = await migrate(call, [
      {...requests[0], valueChanges: [{from: 'Yes', to: 'None'}]},
    ]);
    assert.equal(collision.structuredContent?.canApply, false);
    const reject = await migrate(call, requests, {referencePolicy: 'reject'});
    assert.equal(reject.structuredContent?.canApply, false);
    const bypass = await call({
      name: 'update_field',
      arguments: {
        ...location,
        fieldId: 'a',
        expectedRevision: 0,
        parameters: {
          ElementProps: {
            options: [{label: 'Yes', value: 'yes'}, optionList[1]],
          },
        },
      },
    });
    assert.match(
      String(bypass.structuredContent?.message),
      /migrate_choice_option_values/
    );
    assert.deepEqual(draft.read(), before);

    const summary = await call({
      name: 'update_field',
      arguments: {
        ...location,
        fieldId: 'a',
        expectedRevision: 0,
        parameters: {label: 'Updated label'},
      },
    });
    assert.equal(summary.structuredContent?.revision, 1);
    assert.deepEqual(summary.structuredContent?.changedFieldIds, ['a']);
    assert.deepEqual(summary.structuredContent?.counts, {fieldsUpdated: 1});
    assert.equal(Object.hasOwn(summary.structuredContent!, 'notebook'), false);
    const full = await call({
      name: 'update_field',
      arguments: {
        ...location,
        fieldId: 'a',
        expectedRevision: 1,
        responseMode: 'notebook',
        parameters: {label: 'Full response'},
      },
    });
    assert.deepEqual(full.structuredContent, draft.read());
  });
});

test('rewrites supported computed literal comparisons and rejects opaque expressions', async () => {
  const initial = notebook({
    a: field('a', 'RadioGroup', {
      ElementProps: {options: structuredClone(optionList)},
    }),
    safe: field('safe', 'ComputedText', {
      expression: '{a} == "Yes" ? "chosen" : "other"',
    }),
    unsafe: field('unsafe', 'ComputedText', {
      expression: '({a} == "Yes" || {a} == "None") ? "chosen" : "other"',
    }),
  });
  const requests = [{...location, fieldId: 'a', valueChanges}];
  await withTools(initial, async (call, draft) => {
    const preview = await migrate(call, requests);
    assert.equal(preview.structuredContent?.canApply, false);
    const blocked = await migrate(call, requests, {
      mode: 'apply',
      planDigest: preview.structuredContent?.planDigest,
    });
    assert.equal(blocked.structuredContent?.code, 'blocked_plan');
    assert.equal(draft.getRevision(), 0);
  });
  initial.uiSpec.fields.unsafe['component-parameters'].expression =
    '"Vehicle " & {a}';
  await withTools(initial, async (call, draft) => {
    const preview = await migrate(call, requests);
    assert.equal(preview.structuredContent?.canApply, true);
    const result = await migrate(call, requests, {
      mode: 'apply',
      planDigest: preview.structuredContent?.planDigest,
      includeChanges: true,
    });
    assert.equal(result.isError, undefined, JSON.stringify(result));
    const {fields} = draft.read().notebook.uiSpec;
    assert.equal(
      fields.safe['component-parameters'].expression,
      '{a} == "yes" ? "chosen" : "other"'
    );
    assert.equal(
      fields.unsafe['component-parameters'].expression,
      '"Vehicle " & {a}'
    );
  });
});

test('migrates 173 choices and 125 visibility rules in one read, preview and apply', async () => {
  const choices = Array.from({length: 173}, (_, i) => {
    const id = `choice-${i}`;
    return [id, choice(id)] as const;
  });
  const dependants = Array.from({length: 125}, (_, i) => {
    const id = `dependent-${i}`;
    return [
      id,
      field(
        id,
        'TextField',
        {},
        {condition: condition(`choice-${i}`, 'contains')}
      ),
    ] as const;
  });
  await withTools(
    notebook(Object.fromEntries([...choices, ...dependants])),
    async (call, draft) => {
      const read = await call({
        name: 'list_choice_fields',
        arguments: {formId: location.formId},
      });
      const rows = read.structuredContent?.fields as {
        fieldId: string;
        referenceCounts: Record<string, number>;
      }[];
      assert.equal(rows.length, 173);
      assert.equal(
        rows.filter(row => row.referenceCounts['field-condition'] === 1).length,
        125
      );
      const requests = rows.map(({fieldId}) => ({
        ...location,
        fieldId,
        valueChanges,
      }));
      const preview = await migrate(call, requests);
      assert.equal(
        preview.structuredContent?.canApply,
        true,
        JSON.stringify(preview)
      );
      assert.equal(draft.getRevision(), 0);
      const apply = await migrate(call, requests, {
        mode: 'apply',
        planDigest: preview.structuredContent?.planDigest,
      });
      assert.equal(apply.isError, undefined, JSON.stringify(apply));
      assert.equal(draft.getRevision(), 1);
      assert.equal(
        (
          apply.structuredContent?.counts as Record<string, number> | undefined
        )?.['field-condition'],
        125
      );
      for (const response of [read, preview, apply]) {
        assert.equal(
          Object.hasOwn(response.structuredContent!, 'notebook'),
          false
        );
        assert.equal(
          Object.hasOwn(response.structuredContent!, 'changes'),
          false
        );
      }
      assert.ok(
        JSON.stringify(apply.structuredContent).length <
          JSON.stringify(draft.read().notebook).length / 10
      );
    }
  );
});

test('ordinary field edits and single-field option renames use separate tools', async () => {
  const initial = notebook({
    a: field('a', 'RadioGroup', {
      ElementProps: {options: structuredClone(optionList)},
    }),
    b: field('b', 'RadioGroup', {
      ElementProps: {options: structuredClone(optionList)},
    }),
    dependent: field('dependent', 'TextField', {}, {condition: condition('a')}),
  });
  await withTools(initial, async (call, draft, client) => {
    const {tools} = await client.listTools();
    const names = tools.map(tool => tool.name);
    for (const name of [
      'update_field',
      'list_choice_fields',
      'migrate_choice_option_values',
    ]) {
      assert.ok(names.includes(name), name);
    }
    assert.equal(names.includes('update_field_condition'), false);
    assert.equal(names.includes('validate_field_schema'), false);
    assert.equal(names.includes('bulk_update_option_values'), false);
    assert.equal(names.includes('update_choice_option_value'), false);
    assert.equal(names.includes('migration_bulk_update_option_values'), false);
    const fieldLocation = {...location, fieldId: 'a'};
    const update = await call({
      name: 'update_field',
      arguments: {
        ...fieldLocation,
        expectedRevision: 0,
        parameters: {label: 'Renamed question'},
        responseMode: 'summary',
      },
    });
    assert.equal(update.structuredContent?.revision, 1);
    assert.deepEqual(
      draft.read().notebook.uiSpec.fields.dependent.condition,
      condition('a')
    );

    const fieldsToMigrate = [{...fieldLocation, valueChanges}];
    const beforeMigration = draft.read();
    const missingDigest = await migrate(call, fieldsToMigrate, {
      expectedRevision: 1,
      mode: 'apply',
    });
    assert.equal(missingDigest.isError, true);
    assert.equal(missingDigest.structuredContent?.code, 'plan_digest_required');
    assert.deepEqual(draft.read(), beforeMigration);

    const preview = await migrate(call, fieldsToMigrate, {expectedRevision: 1});
    assert.equal(preview.structuredContent?.canApply, true);
    assert.deepEqual(draft.read(), beforeMigration);
    const applied = await migrate(call, fieldsToMigrate, {
      expectedRevision: 1,
      mode: 'apply',
      planDigest: preview.structuredContent?.planDigest,
    });
    assert.equal(applied.isError, undefined, JSON.stringify(applied));
    assert.equal(applied.structuredContent?.revision, 2);
    assert.equal(Object.hasOwn(applied.structuredContent!, 'notebook'), false);
    const fields = draft.read().notebook.uiSpec.fields;
    assert.equal(fields.a['component-parameters'].label, 'Renamed question');
    assert.deepEqual(fields.b, initial.uiSpec.fields.b);
    assert.deepEqual(
      fields.dependent.condition,
      condition('a', 'equal', 'yes')
    );
  });
});

test('rejects creation of legacy Checkbox and Select fields', async () => {
  await withTools(notebook({}), async (call, draft) => {
    const before = draft.read();
    for (const [componentName, returnType] of [
      ['Checkbox', 'faims-core::Bool'],
      ['Select', 'faims-core::String'],
    ] as const) {
      const result = await call({
        name: 'create_field',
        arguments: {
          ...location,
          fieldId: 'status',
          expectedRevision: before.revision,
          field: field('status', componentName, {}, {
            'type-returned': returnType,
          }),
        },
      });
      assert.equal(result.isError, true);
      assert.equal(result.structuredContent?.code, 'invalid_edit');
      assert.match(String(result.structuredContent?.message), /RadioGroup/);
      assert.deepEqual(draft.read(), before);
    }
  });
});

test('validates the selected field after creation and update without changing the draft', async () => {
  await withTools(notebook({}), async (call, draft) => {
    const fieldId = 'status';
    const created = await call({
      name: 'create_field',
      arguments: {
        ...location,
        fieldId,
        expectedRevision: 0,
        field: field(fieldId, 'MultiSelect', {ElementProps: {options: false}}),
      },
    });
    assert.ok(!created.isError, JSON.stringify(created));
    const validate = () =>
      call({name: 'validate_survey_schema', arguments: {fieldId}});
    const invalid = await validate();
    assert.ok(!invalid.isError);
    assert.equal(invalid.structuredContent?.valid, false);
    assert.equal(invalid.structuredContent?.revision, 1);
    assert.deepEqual(
      (invalid.structuredContent?.issues as {path: unknown}[]).map(
        issue => issue.path
      ),
      [
        [
          'uiSpec',
          'fields',
          fieldId,
          'component-parameters',
          'ElementProps',
          'options',
        ],
      ]
    );

    const updated = await call({
      name: 'update_field',
      arguments: {
        ...location,
        fieldId,
        expectedRevision: 1,
        parameters: {ElementProps: {options: optionList}},
      },
    });
    assert.ok(!updated.isError, JSON.stringify(updated));
    const beforeValidation = draft.read();
    assert.deepEqual((await validate()).structuredContent, {
      fieldId,
      revision: 2,
      valid: true,
      issues: [],
    });
    assert.deepEqual(draft.read(), beforeValidation);

    draft.edit(2, ({uiSpec}) => {
      uiSpec.fields[fieldId].condition = condition('missing');
      uiSpec.visible_types.push('unrelated-form');
    });

    const fieldResult = await validate();
    const surveyResult = await call({name: 'validate_survey_schema'});
    const fieldIssues = fieldResult.structuredContent?.issues as {
      code: string;
      path: (string | number)[];
    }[];
    const surveyIssues = surveyResult.structuredContent
      ?.issues as typeof fieldIssues;
    assert.equal(fieldResult.structuredContent?.revision, 3);
    assert.equal(fieldResult.structuredContent?.valid, false);
    assert.deepEqual(
      fieldIssues.map(issue => issue.code),
      ['missing_field_reference']
    );
    assert.ok(
      surveyIssues.some(issue => issue.code === 'missing_form_reference')
    );
    assert.deepEqual(
      fieldIssues,
      surveyIssues.filter(issue => issue.path[2] === fieldId)
    );

    const beforePreflight = draft.read();
    const proposal = structuredClone(beforePreflight.notebook);
    proposal.uiSpec.fields[fieldId].condition = null;
    const preflight = await call({
      name: 'validate_survey_schema',
      arguments: {fieldId, notebook: proposal},
    });
    assert.deepEqual(preflight.structuredContent, {
      fieldId,
      valid: true,
      issues: [],
    });

    const missing = await call({
      name: 'validate_survey_schema',
      arguments: {fieldId: 'unknown'},
    });
    assert.equal(missing.structuredContent?.valid, false);
    assert.equal(
      (missing.structuredContent?.issues as typeof fieldIssues)[0].code,
      'unknown_field'
    );
    assert.deepEqual(draft.read(), beforePreflight);
  });
});

test('rejects deleting a field with references and allows deletion once they are cleared', async () => {
  const initial = notebook({
    status: choice('status'),
    dependent: field(
      'dependent',
      'TextField',
      {},
      {
        condition: {
          operator: 'and',
          conditions: [
            condition('_PARENT.status'),
            condition('_PARENT.status'),
          ],
        },
      }
    ),
    child: field('child', 'RelatedRecordSelector', {
      related_type: 'details',
      relation_type: 'faims-core::Child',
    }),
  });
  initial.uiSpec.views.main.fields = ['status', 'child'];
  initial.uiSpec.views.details = {fields: ['dependent']};
  initial.uiSpec.viewsets.details = {views: ['details']};
  initial.uiSpec.views.extra = {fields: ['status']};
  initial.uiSpec.viewsets.survey.summary_fields = ['status'];

  await withTools(initial, async (call, draft) => {
    const args = {...location, fieldId: 'status'};
    const references = await call({
      name: 'get_field_references',
      arguments: args,
    });
    assert.deepEqual(references.structuredContent?.references, [
      {
        type: 'form-summary',
        formId: 'survey',
        path: ['uiSpec', 'viewsets', 'survey', 'summary_fields', 0],
      },
      ...[0, 1].map(index => ({
        type: 'field-condition',
        formId: 'details',
        sectionId: 'details',
        fieldId: 'dependent',
        path: [
          'uiSpec',
          'fields',
          'dependent',
          'condition',
          'conditions',
          index,
          'field',
        ],
      })),
      {
        type: 'section-membership',
        formId: null,
        sectionId: 'extra',
        path: ['uiSpec', 'views', 'extra', 'fields', 0],
      },
    ]);

    const rejected = await call({
      name: 'delete_field',
      arguments: {...args, expectedRevision: 0},
    });
    assert.equal(rejected.isError, true);
    assert.match(
      String(rejected.structuredContent?.message),
      /form "survey" \(form-summary\).*field "dependent" \(field-condition\).*section "extra" \(section-membership\)/
    );
    assert.deepEqual(draft.read(), {revision: 0, notebook: initial});

    draft.edit(0, ({uiSpec}) => {
      delete uiSpec.viewsets.survey.summary_fields;
      uiSpec.views.extra.fields = [];
    });
    const crossFormBlocker = await call({
      name: 'delete_field',
      arguments: {...args, expectedRevision: 1},
    });
    assert.equal(crossFormBlocker.isError, true);
    assert.match(
      String(crossFormBlocker.structuredContent?.message),
      /field "dependent" \(field-condition\)/
    );
    assert.equal(draft.getRevision(), 1);

    draft.edit(1, ({uiSpec}) => {
      delete uiSpec.fields.dependent.condition;
    });
    const removed = await call({
      name: 'delete_field',
      arguments: {...args, expectedRevision: 2},
    });
    assert.ok(!removed.isError, JSON.stringify(removed));
    const {notebook: result, revision} = draft.read();
    assert.equal(revision, 3);
    assert.equal(Object.hasOwn(result.uiSpec.fields, 'status'), false);
    assert.deepEqual(result.uiSpec.views.main.fields, ['child']);
  });
});
