// SPDX-License-Identifier: Apache-2.0

import {createHash} from 'node:crypto';
import {ChoiceElementPropsSchema, getFieldInfo} from '@faims3/forms';
import {z} from 'zod';
import {dataModel, type NotebookDefinition} from '../dataModel.ts';
import {idSchema, sectionLocationSchema} from './_schema.ts';
import {getSection} from './_shared.ts';
import {
  buildChoiceReferenceGraph,
  elementProps,
  isRecord,
  type ChoiceLocation,
  type ChoiceReference,
} from './choiceReferences.ts';

type Field = NotebookDefinition['uiSpec']['fields'][string];
const optionPath = 'component-parameters.ElementProps.options';
const exclusivePath = 'component-parameters.ElementProps.exclusiveOptions';
const {expectedRevision: _expectedRevision, ...sectionLocation} =
  sectionLocationSchema;

export const choiceFieldChangeSchema = z.object({
  ...sectionLocation,
  fieldId: idSchema,
  valueChanges: z.array(z.object({from: z.string(), to: z.string()})).min(1),
});

type PlanOptions = {
  fields: z.infer<typeof choiceFieldChangeSchema>[];
  referencePolicy: 'propagate' | 'reject';
  cleanupDanglingValues: boolean;
};

type Issue = ChoiceLocation & {type: string; message: string};
type Change = ChoiceLocation & {type: string; before: unknown; after: unknown};
type ChoiceConfig = {options: unknown[]; exclusiveOptions: unknown};

export function readChoiceConfig(field: Field): ChoiceConfig | undefined {
  const element = elementProps(field);
  if (!Array.isArray(element?.options)) return undefined;
  const {fieldInfo, fallback} = getFieldInfo({
    namespace: field['component-namespace'],
    name: field['component-name'],
  });
  if (
    fallback ||
    !['Select', 'RadioGroup', 'MultiSelect'].includes(fieldInfo.name)
  )
    return undefined;
  return {options: element.options, exclusiveOptions: element.exclusiveOptions};
}

export function changesExistingOptionValues(
  field: Field,
  parameters: Record<string, unknown>
) {
  if (!Object.hasOwn(parameters, 'ElementProps')) return false;
  const oldOptions = readChoiceConfig(field)?.options;
  if (!oldOptions?.length) return false;
  const next = parameters.ElementProps;
  if (!isRecord(next) || !Array.isArray(next.options)) return true;
  const remaining = new Set(
    next.options.map(option => (isRecord(option) ? option.value : undefined))
  );
  // Moving a value to a different stable option key must also use the bulk tool.
  const keyed = new Map(
    next.options
      .filter(isRecord)
      .filter(option => typeof option.key === 'string')
      .map(option => [option.key, option.value])
  );
  const currentValues = oldOptions.map(option =>
    isRecord(option) ? option.value : undefined
  );
  const oldValues = new Set(currentValues);
  const nextValues = next.options.map(option =>
    isRecord(option) ? option.value : undefined
  );
  const retained = nextValues.filter(value => oldValues.has(value));
  return (
    oldOptions.some(
      option =>
        !isRecord(option) ||
        !remaining.has(option.value) ||
        (typeof option.key === 'string' &&
          keyed.has(option.key) &&
          keyed.get(option.key) !== option.value)
    ) ||
    remaining.size !== nextValues.length ||
    retained.length !== currentValues.length ||
    currentValues.some((value, index) => value !== retained[index])
  );
}

const exactOperators = new Set([
  'equal',
  'not-equal',
  'is-one-of',
  'is-not-one-of',
  'contains',
  'does-not-contain',
  'contains-one-of',
  'does-not-contain-any-of',
  'contains-all-of',
  'does-not-contain-all-of',
]);

// A comparison with a literal string can be rewritten without touching other literals.
// Optional literal ternary branches cover common computed label/ID expressions.
const quoted = String.raw`(?:"(?:[^"\\{}]|\\["\\/bfnrt])*"|'[^'\\{}]*')`;
const computedTerm = `(?:\\{[^{}]+\\}|${quoted})`;
const interpolation = new RegExp(
  `^\\s*${computedTerm}(?:\\s*&\\s*${computedTerm})*\\s*$`
);
const scalar = `(?:${quoted}|-?\\d+(?:\\.\\d+)?|true|false)`;
const comparison = new RegExp(
  `^(\\s*)(\\{[^{}]+\\}|${quoted})(\\s*(?:==|!=)\\s*)(\\{[^{}]+\\}|${quoted})(\\s*(?:\\?\\s*${scalar}\\s*:\\s*${scalar})?\\s*)$`
);

function rewriteComparison(
  source: string,
  id: string,
  mapping: Map<string, string>,
  original: Set<string>
) {
  const match = comparison.exec(source);
  if (!match) return undefined;
  const [, leading, left, operator, right, trailing] = match;
  const reference = `{${id}}`;
  const literal =
    left === reference ? right : right === reference ? left : undefined;
  if (!literal || literal.startsWith('{')) return undefined;
  let value: string;
  try {
    value = literal.startsWith("'")
      ? literal.slice(1, -1)
      : JSON.parse(literal);
  } catch {
    return undefined;
  }
  const target = mapping.get(value);
  if (target === undefined) {
    if (!original.has(value) && [...mapping.values()].includes(value)) {
      throw new Error(
        'This comparison would begin matching a previously unused value.'
      );
    }
    return source;
  }
  const replacement = JSON.stringify(target);
  if (!new RegExp(`^${quoted}$`).test(replacement)) {
    throw new Error(
      'The target cannot be represented safely as a computed string literal.'
    );
  }
  return left === reference
    ? leading + left + operator + replacement + trailing
    : leading + replacement + operator + right + trailing;
}

export function planOptionValueUpdate(
  notebook: NotebookDefinition,
  baseRevision: number,
  options: PlanOptions
) {
  const {uiSpec} = notebook;
  const blockers: Issue[] = [];
  const warnings: Issue[] = [];
  const changes: Change[] = [];
  const counts: Record<string, number> = {};
  const changedFieldIds = new Set<string>();
  const graph = buildChoiceReferenceGraph(uiSpec).graph;
  const seen = new Set<string>();

  const record = (
    location: ChoiceLocation,
    type: string,
    before: unknown,
    after: unknown
  ) => {
    changes.push({...location, type, before, after});
    counts[type] = (counts[type] ?? 0) + 1;
    if (location.fieldId) changedFieldIds.add(location.fieldId);
  };

  function rewriteReference(
    id: string,
    ref: ChoiceReference,
    mapping: Map<string, string>,
    original: Set<string>
  ) {
    // Keep only identifying fields in the report. Reference nodes can contain the
    // whole condition tree or field definition and are deliberately not returned.
    const location = {
      formId: ref.formId,
      sectionId: ref.sectionId,
      fieldId: ref.fieldId,
      path: ref.path,
    };
    const block = (message: string) =>
      blockers.push({...location, type: ref.type, message});
    const warn = (message: string) =>
      warnings.push({...location, type: ref.type, message});
    const replace = (before: unknown, after: unknown, apply: () => void) => {
      if (options.referencePolicy === 'reject') {
        block(`Reference uses an option value being changed on "${id}".`);
      } else {
        record(location, ref.type, before, after);
        apply();
      }
    };

    if ('node' in ref) {
      const {operator, value} = ref.node;
      if (
        typeof operator !== 'string' ||
        !exactOperators.has(operator) ||
        Array.isArray(ref.node.conditions)
      ) {
        block(
          `Cannot safely rewrite the "${String(operator)}" comparison against "${id}".`
        );
        return;
      }
      if (
        typeof value !== 'string' &&
        !(Array.isArray(value) && value.every(item => typeof item === 'string'))
      ) {
        block(
          `Cannot interpret the operand for "${id}" as a string or array of strings.`
        );
        return;
      }
      const normalize = (item: string) =>
        operator.includes('contains') ? item.trim() : item;
      const operands = typeof value === 'string' ? [value] : value;
      const proposals = new Map<string, string>();
      for (const item of operands) {
        const matching = [...original].filter(
          old => normalize(old) === normalize(item)
        );
        const targets = new Set(
          matching.map(old => normalize(mapping.get(old) ?? old))
        );
        if (targets.size > 1) {
          block(
            `The operand ${JSON.stringify(item)} matches multiple options that will no longer compare equally.`
          );
          return;
        }
        const changed = matching.find(old => mapping.has(old));
        proposals.set(
          item,
          changed !== undefined &&
            normalize(mapping.get(changed)!) !== normalize(item)
            ? mapping.get(changed)!
            : (mapping.get(item) ?? item)
        );
      }
      const afterOperands = operands.map(item => proposals.get(item)!);
      const beforeMatches = new Set(operands.map(normalize));
      const afterMatches = new Set(afterOperands.map(normalize));
      if (
        [...original].some(
          old =>
            beforeMatches.has(normalize(old)) !==
            afterMatches.has(normalize(mapping.get(old) ?? old))
        )
      ) {
        block(
          'Rewriting this operand would change which options match the comparison.'
        );
        return;
      }
      const after =
        typeof value === 'string' ? afterOperands[0] : afterOperands;
      if (JSON.stringify(value) !== JSON.stringify(after)) {
        replace(value, after, () => {
          ref.node.value = after;
        });
      }
      return;
    }

    if (ref.type === 'computed-expression') {
      const params = ref.field['component-parameters'];
      const source = params.expression;
      if (typeof source !== 'string') return;
      if (!ref.qualified) {
        let rewritten: string | undefined;
        try {
          rewritten = rewriteComparison(source, id, mapping, original);
        } catch (error) {
          block(dataModel.notebookUiSpecificationValidationMessage(error));
          return;
        }
        if (rewritten !== undefined) {
          if (rewritten !== source) {
            try {
              if (!ref.formId) throw new Error('Owning form is unknown.');
              dataModel.compileComputedExpressionForForm({
                source: rewritten,
                uiSpecification: uiSpec,
                formId: ref.formId,
                requiredType:
                  ref.field['component-name'] === 'ComputedNumber'
                    ? 'number'
                    : 'string',
              });
            } catch (error) {
              block(dataModel.notebookUiSpecificationValidationMessage(error));
              return;
            }
            replace(source, rewritten, () => {
              params.expression = rewritten;
            });
          }
          return;
        }
        if (!interpolation.test(source)) {
          block(
            `Computed expression uses "${id}" in a comparison or operation that needs manual review.`
          );
          return;
        }
      } else {
        block(
          `Computed expression uses a qualified reference to "${id}" that needs manual review.`
        );
        return;
      }
    }
    if (ref.type === 'templated-string' && /\{\{\s*[#^]/.test(ref.source)) {
      // A section tag that names a different variable does not make a simple
      // interpolation opaque. Check the actual tag's reference.
      const blockTags = Array.from(
        ref.source.matchAll(/\{\{\s*[#^]\s*([^{}]+?)\s*\}\}/g),
        ([, name]) => name
      );
      if (blockTags.some(name => name === id || name.endsWith(`.${id}`))) {
        block(`Template branches on "${id}" and needs manual review.`);
        return;
      }
    }
    const message = `This reference reads "${id}" directly and may display or generate a different value.`;
    if (options.referencePolicy === 'reject') block(message);
    else warn(message);
  }

  for (const request of options.fields) {
    const {formId, sectionId, fieldId, valueChanges} = request;
    const location = {formId, sectionId, fieldId, path: optionPath};
    const invalid = (message: string, path = optionPath) =>
      blockers.push({...location, path, type: 'invalid-option-edit', message});
    if (seen.has(fieldId)) {
      invalid('Supply all mappings for this field in one entry.');
      continue;
    }
    seen.add(fieldId);

    let section;
    try {
      section = getSection(uiSpec, formId, sectionId);
    } catch (error) {
      invalid(dataModel.notebookUiSpecificationValidationMessage(error));
      continue;
    }
    if (
      !section.fields.includes(fieldId) ||
      !Object.hasOwn(uiSpec.fields, fieldId)
    ) {
      invalid('Field does not belong to this section.');
      continue;
    }

    const field = uiSpec.fields[fieldId];
    const config = readChoiceConfig(field);
    const element = elementProps(field);
    if (!config || !element) {
      invalid('Field does not have a supported flat choice list.');
      continue;
    }
    const parsed = ChoiceElementPropsSchema.safeParse(element);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        invalid(
          issue.message,
          ['component-parameters.ElementProps', ...issue.path].join('.')
        );
      }
      continue;
    }
    const startBlockers = blockers.length;
    const original = new Set(parsed.data.options.map(option => option.value));
    const mapping = new Map<string, string>();
    for (const {from, to} of valueChanges) {
      if (mapping.has(from))
        invalid(`Duplicate mapping for ${JSON.stringify(from)}.`);
      if (!original.has(from))
        invalid(`Source value ${JSON.stringify(from)} does not exist.`);
      mapping.set(from, to);
    }
    const finalValues = parsed.data.options.map(
      ({value}) => mapping.get(value) ?? value
    );
    const seenValues = new Set<string>();
    finalValues.forEach((value, index) => {
      if (seenValues.has(value))
        invalid(
          `Final option value ${JSON.stringify(value)} collides with another option.`,
          `${optionPath}[${index}].value`
        );
      seenValues.add(value);
    });
    if (blockers.length > startBlockers) continue;
    for (const [from, to] of mapping) {
      if (from === to) mapping.delete(from);
    }

    const nextOptions = config.options.map((option, index) => {
      const before = parsed.data.options[index].value;
      const value = finalValues[index];
      if (before === value || !isRecord(option)) return option;
      record(
        {...location, path: `${optionPath}[${index}].value`},
        'option-value',
        before,
        value
      );
      // Mutate the existing object so graph references to its condition remain live.
      option.value = value;
      return option;
    });
    element.options = nextOptions;

    const rewriteSetting = (
      before: unknown,
      path: string,
      type: 'exclusive-choice' | 'default-value',
      save: (value: unknown) => void
    ) => {
      if (
        before === undefined ||
        before === null ||
        (before === '' && !original.has(''))
      )
        return;
      const values = Array.isArray(before) ? before : [before];
      if (!values.every(value => typeof value === 'string')) {
        invalid('Expected a string or an array of strings.', path);
        return;
      }
      const dangling = values.filter(value => !original.has(value));
      if (dangling.length) {
        warnings.push({
          ...location,
          path,
          type: 'dangling-choice-value',
          message: `Configured values have no option: ${JSON.stringify(dangling)}.`,
        });
      }
      if (
        options.referencePolicy === 'reject' &&
        values.some(value => mapping.has(value))
      ) {
        blockers.push({
          ...location,
          path,
          type,
          message: 'Configuration references an option value being changed.',
        });
        return;
      }
      const next = values
        .filter(value => !options.cleanupDanglingValues || original.has(value))
        .map(value => mapping.get(value) ?? value);
      const after = Array.isArray(before) ? next : (next[0] ?? null);
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        record({...location, path}, type, before, after);
        save(after);
      }
    };
    rewriteSetting(
      config.exclusiveOptions,
      exclusivePath,
      'exclusive-choice',
      value => {
        element.exclusiveOptions = value;
      }
    );
    rewriteSetting(
      field.initialValue,
      'initialValue',
      'default-value',
      value => {
        field.initialValue = value;
      }
    );
    const params = field['component-parameters'];
    rewriteSetting(
      params.defaultValue,
      'component-parameters.defaultValue',
      'default-value',
      value => {
        params.defaultValue = value;
      }
    );
    const {fieldInfo} = getFieldInfo({
      namespace: field['component-namespace'],
      name: field['component-name'],
    });
    const validation = fieldInfo.fieldPropsSchema?.safeParse(
      field['component-parameters']
    );
    if (validation && !validation.success) {
      for (const issue of validation.error.issues) {
        invalid(
          issue.message,
          ['component-parameters', ...issue.path].join('.')
        );
      }
    }
    if (mapping.size) {
      for (const ref of graph.get(fieldId) ?? [])
        rewriteReference(fieldId, ref, mapping, original);
    }
  }

  if (counts['option-value']) {
    warnings.push({
      type: 'historical-values',
      path: 'responses',
      message:
        'Previously stored responses and exports may contain legacy values.',
    });
  }

  if (!blockers.length) {
    try {
      dataModel.normalizeNotebookUiSpecification(notebook);
    } catch (error) {
      blockers.push({
        type: 'invalid-notebook',
        path: 'notebook',
        message: dataModel.notebookUiSpecificationValidationMessage(error),
      });
    }
  }

  const report = {
    baseRevision,
    counts,
    changedFieldIds: [...changedFieldIds],
    blockers,
    warnings,
  };
  const digestInput = [
    report,
    options.referencePolicy,
    options.cleanupDanglingValues,
    options.fields,
    changes,
  ];
  const planDigest = createHash('sha256')
    .update(JSON.stringify(digestInput))
    .digest('hex');
  return {...report, planDigest, changes};
}
