// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {dataModel} from '../dataModel.ts';
import {createSurveyDraft} from '../surveyDraft.ts';
import {registerFieldTools} from './fields.ts';
import {registerSectionTools} from './sections.ts';
import {registerSurveyValidationTool} from './surveyValidation.ts';

function notebook() {
  return {
    uiSpec: {
      schemaVersion: dataModel.CURRENT_NOTEBOOK_UI_SCHEMA_VERSION,
      fields: {
        notes: {
          'component-namespace': 'faims-custom',
          'component-name': 'TextField',
          'type-returned': 'faims-core::String',
          'component-parameters': {name: 'notes', label: 'Notes'},
          exportName: 'notes',
        },
      },
      views: {main: {fields: ['notes']}},
      viewsets: {survey: {views: ['main']}},
      visible_types: ['survey'],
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
  };
}

test('validates drafts and proposals with structured results without editing', async () => {
  const draft = createSurveyDraft(notebook());
  const initial = draft.read();
  const server = new McpServer({name: 'test', version: '1'});
  registerSurveyValidationTool(server, draft);
  const client = new Client({name: 'test', version: '1'});
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  async function validate(args: Record<string, unknown> = {}) {
    const result = await client.callTool({
      name: 'validate_survey_schema',
      arguments: args,
    });
    assert.ok(!result.isError);
    return result.structuredContent as {
      valid: boolean;
      issues: {path: (string | number)[]; code: string}[];
    };
  }

  try {
    assert.deepEqual(await validate(), {valid: true, revision: 0, issues: []});
    assert.deepEqual(await validate({notebook: notebook()}), {
      valid: true,
      issues: [],
    });

    const legacy = notebook();
    legacy.uiSpec.schemaVersion = '1.0.0';
    Reflect.deleteProperty(legacy.uiSpec.fields.notes, 'exportName');
    assert.deepEqual(await validate({notebook: legacy}), {
      valid: true,
      issues: [],
    });

    const future = notebook();
    future.uiSpec.schemaVersion = '99.0.0';
    const unsupported = await validate({notebook: future});
    assert.equal(unsupported.valid, false);
    assert.equal(unsupported.issues[0].code, 'unsupported_schema_version');

    const broken = notebook();
    broken.uiSpec.views.main.fields.push('missing');
    broken.uiSpec.viewsets.survey.views.push('absent');
    Object.assign(broken.uiSpec.fields.notes, {
      'component-name': 'MultiSelect',
      'component-parameters': {
        name: 'notes',
        label: 'Notes',
        ElementProps: {options: false},
      },
      condition: {operator: 'equal', field: 'elsewhere', value: 'yes'},
    });
    const result = await validate({notebook: broken});
    assert.equal(result?.valid, false);
    assert.deepEqual(
      result.issues.map(issue => issue.path),
      [
        ['uiSpec', 'views', 'main', 'fields', 1],
        [
          'uiSpec',
          'fields',
          'notes',
          'component-parameters',
          'ElementProps',
          'options',
        ],
        ['uiSpec', 'viewsets', 'survey', 'views', 1],
        ['uiSpec', 'fields', 'notes', 'condition'],
      ]
    );

    const staleChoices = dataModel.normalizeNotebookUiSpecification(notebook());
    const {fields, views} = staleChoices.uiSpec;
    fields.status = {
      ...fields.notes,
      'component-name': 'RadioGroup',
      'component-parameters': {
        name: 'status',
        label: 'Status',
        ElementProps: {options: [{label: 'Open', value: 'open'}]},
      },
      exportName: 'status',
    };
    fields.notes.condition = {
      operator: 'or',
      conditions: [
        {operator: 'is-one-of', field: 'status', value: ['open', 'closed']},
        {operator: 'regex', field: 'status', value: '^op'},
      ],
    };
    views.statusDetails = {fields: ['status']};
    staleChoices.uiSpec.viewsets.survey.views.push('statusDetails');
    views.main.condition = {
      operator: 'equal',
      field: 'status',
      value: 'archived',
    };

    const stale = await validate({notebook: staleChoices});
    assert.equal(stale.valid, true);
    assert.deepEqual(
      stale.issues.map(({code, path}) => ({code, path})),
      [
        {
          code: 'missing_choice_value',
          path: ['uiSpec', 'views', 'main', 'condition', 'value'],
        },
        {
          code: 'missing_choice_value',
          path: [
            'uiSpec',
            'fields',
            'notes',
            'condition',
            'conditions',
            0,
            'value',
          ],
        },
      ]
    );

    const circular = dataModel.normalizeNotebookUiSpecification(notebook());
    const cycleFields = circular.uiSpec.fields;
    for (const [id, dependency] of [
      ['a', 'b'],
      ['b', 'c'],
      ['c', 'a'],
    ]) {
      cycleFields[id] = {
        ...cycleFields.notes,
        exportName: id,
        'component-parameters': {name: id, label: id},
        condition: {operator: 'equal', field: dependency, value: 'yes'},
      };
      circular.uiSpec.views.main.fields.push(id);
    }
    cycleFields.a.condition = {
      operator: 'and',
      conditions: [
        {
          operator: 'or',
          conditions: [
            {operator: 'equal', field: 'notes', value: 'yes'},
            {operator: 'equal', field: 'b', value: 'yes'},
          ],
        },
      ],
    };
    const invalidCycle = await validate({notebook: circular});
    assert.equal(invalidCycle.valid, false);
    assert.deepEqual(invalidCycle.issues, [
      {
        severity: 'error',
        code: 'circular_visibility_dependency',
        formId: 'survey',
        path: [
          'uiSpec',
          'fields',
          'a',
          'condition',
          'conditions',
          0,
          'conditions',
          1,
        ],
        conditionPaths: [
          [
            'uiSpec',
            'fields',
            'a',
            'condition',
            'conditions',
            0,
            'conditions',
            1,
          ],
          ['uiSpec', 'fields', 'b', 'condition'],
          ['uiSpec', 'fields', 'c', 'condition'],
        ],
        cycle: ['a', 'b', 'c', 'a'].map(id => ({kind: 'field', id})),
        message:
          'Circular visibility dependency in form "survey": field "a" → field "b" → field "c" → field "a".',
      },
    ]);

    const invalid = await validate({notebook: {...notebook(), metadata: null}});
    assert.equal(invalid?.valid, false);
    assert.deepEqual(invalid.issues[0].path, ['metadata']);
    const nullInput = await validate({notebook: null});
    assert.equal(nullInput?.valid, false);
    assert.deepEqual(draft.read(), initial);
  } finally {
    await client.close();
    await server.close();
  }
});

test('condition edits and survey validation agree on qualified references', async () => {
  const definition = dataModel.normalizeNotebookUiSpecification(notebook());
  const {uiSpec, metadata} = definition;
  metadata.custom = {region: 'north'};
  uiSpec.fields.siteName = {
    ...uiSpec.fields.notes,
    exportName: 'siteName',
    'component-parameters': {name: 'siteName', label: 'Site name'},
  };

  function relation(name: string, target: string, kind: 'Child' | 'Linked') {
    return {
      'component-namespace': 'faims-custom',
      'component-name': 'RelatedRecordSelector',
      'type-returned': 'faims-core::Relationship',
      'component-parameters': {
        name,
        label: name,
        related_type: target,
        relation_type: `faims-core::${kind}`,
      },
      exportName: name,
    };
  }

  uiSpec.fields.inspections = relation('inspections', 'survey', 'Child');
  uiSpec.fields.linkedSite = relation('linkedSite', 'sites', 'Linked');
  uiSpec.views.siteDetails = {fields: ['siteName', 'inspections']};
  uiSpec.viewsets.sites = {views: ['siteDetails']};
  uiSpec.views.main.fields.push('linkedSite');

  const draft = createSurveyDraft(definition);
  const server = new McpServer({name: 'test', version: '1'});
  registerSurveyValidationTool(server, draft);
  registerFieldTools(server, draft);
  registerSectionTools(server, draft);
  const client = new Client({name: 'test', version: '1'});
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  const rule = (field: string) => ({operator: 'equal', field, value: 'north'});
  const condition = {
    operator: 'and',
    conditions: [
      rule('_PARENT.siteName'),
      rule('linkedSite.siteName'),
      rule('_METADATA.region'),
    ],
  };
  const location = {formId: 'survey', sectionId: 'main'};
  try {
    const {tools} = await client.listTools();
    assert.ok(!tools.some(tool => tool.name === 'update_section_condition'));
    assert.ok(
      !(
        await client.callTool({
          name: 'update_field',
          arguments: {
            ...location,
            fieldId: 'notes',
            expectedRevision: 0,
            parameters: {label: 'Survey notes'},
            condition,
          },
        })
      ).isError
    );

    assert.ok(
      !(
        await client.callTool({
          name: 'update_section',
          arguments: {
            ...location,
            expectedRevision: 1,
            label: 'Survey details',
            condition: rule('_METADATA.region'),
          },
        })
      ).isError
    );

    const updated = draft.read().notebook.uiSpec;
    assert.equal(
      updated.fields.notes['component-parameters'].label,
      'Survey notes'
    );
    assert.deepEqual(updated.fields.notes.condition, condition);
    assert.equal(updated.views.main.label, 'Survey details');
    assert.deepEqual(updated.views.main.condition, rule('_METADATA.region'));

    const valid = await client.callTool({name: 'validate_survey_schema'});
    assert.deepEqual(valid.structuredContent, {
      valid: true,
      revision: 2,
      issues: [],
    });

    for (const [tool, target] of [
      ['update_field', {fieldId: 'notes', parameters: {label: 'Rejected'}}],
      ['update_section', {label: 'Rejected'}],
    ] as const) {
      const result = await client.callTool({
        name: tool,
        arguments: {
          ...location,
          ...target,
          expectedRevision: 2,
          condition: rule('notes'),
        },
      });
      assert.equal(result.isError, true);
      const payload = result.structuredContent as {
        issues: {code: string; cycle: unknown; conditionPaths: unknown}[];
      };
      const onField = tool === 'update_field';
      assert.deepEqual(
        payload.issues[0].cycle,
        onField
          ? [
              {kind: 'field', id: 'notes'},
              {kind: 'field', id: 'notes'},
            ]
          : [
              {kind: 'section', id: 'main'},
              {kind: 'field', id: 'notes'},
              {kind: 'section', id: 'main'},
            ]
      );
      assert.equal(payload.issues[0].code, 'circular_visibility_dependency');
      assert.deepEqual(payload.issues[0].conditionPaths, [
        [
          'uiSpec',
          onField ? 'fields' : 'views',
          onField ? 'notes' : 'main',
          'condition',
        ],
      ]);
      assert.equal(draft.getRevision(), 2);
    }

    assert.deepEqual(draft.read().notebook.uiSpec, updated);

    const rejected = await client.callTool({
      name: 'update_field',
      arguments: {
        ...location,
        fieldId: 'notes',
        expectedRevision: 2,
        condition: rule('_METADATA.missing'),
      },
    });
    assert.equal(rejected.isError, true);
    assert.equal(draft.getRevision(), 2);

    const proposal = draft.read().notebook;
    proposal.metadata.custom = {};
    const invalid = await client.callTool({
      name: 'validate_survey_schema',
      arguments: {notebook: proposal},
    });
    assert.ok(!invalid.isError);
    const payload = invalid.structuredContent as {
      valid: boolean;
      issues: {path: unknown}[];
    };
    assert.equal(payload.valid, false);
    assert.deepEqual(
      payload.issues.map(issue => issue.path),
      [
        ['uiSpec', 'views', 'main', 'condition'],
        ['uiSpec', 'fields', 'notes', 'condition', 'conditions', 2],
      ]
    );

    for (const [tool, target] of [
      ['update_field', {fieldId: 'notes'}],
      ['update_section', {}],
    ] as const) {
      const expectedRevision = draft.getRevision();
      const empty = await client.callTool({
        name: tool,
        arguments: {...location, ...target, expectedRevision},
      });
      assert.equal(empty.isError, true);
      assert.equal(draft.getRevision(), expectedRevision);

      const cleared = await client.callTool({
        name: tool,
        arguments: {...location, ...target, expectedRevision, condition: null},
      });
      assert.ok(!cleared.isError);
    }
    const cleared = draft.read().notebook.uiSpec;
    assert.deepEqual(cleared.fields.notes, {
      ...updated.fields.notes,
      condition: null,
    });
    const {condition: _condition, ...sectionWithoutCondition} =
      updated.views.main;
    assert.deepEqual(cleared.views.main, sectionWithoutCondition);
  } finally {
    await client.close();
    await server.close();
  }
});
