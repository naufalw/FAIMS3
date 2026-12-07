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

export const conditionSchema =
  dataModel.ConditionalExpressionSchema.nullable().describe(
    'The complete visibility condition, or null to clear it'
  );

export const responseModeSchema = z
  .enum(['notebook', 'summary'])
  .optional()
  .describe(
    'Defaults to a summary with the new revision and affected IDs. Use notebook to return the full updated notebook.'
  );
