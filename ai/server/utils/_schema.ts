import z from 'zod';
import {dataModel} from '../dataModel.ts';

export const idSchema = z
  .string()
  .trim()
  .min(1)
  .refine(
    value => !Object.hasOwn(Object.prototype, value) && value !== 'prototype',
    {
      message: 'Reserved ID',
    }
  );

export const formLocationSchema = {
  formId: idSchema.describe('Form ID from notebook.uiSpec.viewsets'),
  expectedRevision: z
    .int()
    .nonnegative()
    .describe(
      'Revision returned by get_survey_structure or the last successful edit'
    ),
};

export const sectionLocationSchema = {
  ...formLocationSchema,
  sectionId: idSchema.describe('Section ID in the selected form'),
};

export const conditionSchema = dataModel.ConditionalExpressionSchema.nullable()
  .optional()
  .describe(
    'Show the field or section when this condition evaluates to true. ' +
      'For a same-form field, use its field ID. For a choice, use the stored option value. ' +
      'For example, {"operator":"equal","field":"has-damage","value":"yes"}. ' +
      'Use "and" for all rules or "or" for any rule, with child rules in "conditions". Groups can nest. ' +
      'For example, {"operator":"and","conditions":[{"operator":"equal","field":"has-damage","value":"yes"},' +
      '{"operator":"or","conditions":[{"operator":"equal","field":"severity","value":"high"},' +
      '{"operator":"equal","field":"severity","value":"critical"}]}]}. ' +
      'In "field", use "_PARENT.siteName" for a parent field, "linkedSite.siteName" for a linked field ' +
      '(relationship field ID followed by target field ID), or "_METADATA.region" for a custom notebook metadata key. ' +
      'Supply the complete rule to set or replace it, or pass null to clear it. On updates, omit condition to keep the current rule.'
  );

export const responseModeSchema = z
  .enum(['notebook', 'summary'])
  .optional()
  .describe(
    'Defaults to a summary with the new revision and affected IDs. Use notebook to return the full updated notebook.'
  );
