// SPDX-License-Identifier: Apache-2.0

import express from 'express';
import sampleNotebook from './sample-notebook.json' with {type: 'json'};
import {createSurveyDraft} from './surveyDraft.ts';
import {serveSurveyMcp} from './surveyMcp.ts';

const host = '127.0.0.1';
const port = 3003;
const app = express();
const draft = createSurveyDraft(sampleNotebook);

// The MCP transport reads its own request body.
app.all('/api/mcp', serveSurveyMcp(draft));
app.get('/api/survey', (_request, response) => {
  response.set('Cache-Control', 'no-store').json(draft.read().notebook);
});
app.all('/api/survey', (_request, response) => {
  response.set('Allow', 'GET, HEAD').status(405).end();
});

app.listen(port, host, () => {
  console.log(`FAIMS AI API listening on http://${host}:${port}`);
});
