// SPDX-License-Identifier: Apache-2.0

import {createRequire} from 'node:module';

export type {NotebookDefinition} from '@faims3/data-model';

export const dataModel: typeof import('@faims3/data-model') = createRequire(
  import.meta.url
)('@faims3/data-model');
