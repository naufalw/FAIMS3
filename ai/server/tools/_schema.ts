import z from "zod";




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
    .describe('Revision returned by get_survey or the last successful edit'),
};

export const sectionLocationSchema = {
  ...formLocationSchema,
  sectionId: idSchema.describe('Section ID in the selected form'),
};
