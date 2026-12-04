// SPDX-License-Identifier: Apache-2.0

import {
  compileUiSpecConditionals,
  normalizeNotebookUiSpecification,
  type NotebookDefinition,
} from '@faims3/data-model';
import {PreviewFormManager, type MapConfig} from '@faims3/forms';
import {createTheme, ThemeProvider} from '@mui/material/styles';
import {StrictMode, useEffect, useMemo, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Card} from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import './index.css';

const previewTheme = createTheme({
  palette: {primary: {main: 'hsl(83, 80%, 22%)'}},
});

function mapConfig(): MapConfig {
  return {mapSource: 'osm', mapSourceKey: '', mapStyle: 'basic'};
}

function SurveyPreview({notebook}: {notebook: NotebookDefinition}) {
  const uiSpec = useMemo(() => {
    const spec = structuredClone(notebook.uiSpec);
    compileUiSpecConditionals(spec);
    return spec;
  }, [notebook]);
  const formIds = Object.keys(uiSpec.viewsets);
  const [selectedForm, setSelectedForm] = useState(formIds[0]);
  const form = uiSpec.viewsets[selectedForm];

  if (!form) return <p>This survey has no forms.</p>;

  const emptySections = form.views.filter(
    id => uiSpec.views[id]?.fields.length === 0
  );

  return (
    <>
      <div className="flex items-center gap-3">
        <label htmlFor="survey-form" className="text-sm font-medium">
          Form
        </label>
        <Select value={selectedForm} onValueChange={setSelectedForm}>
          <SelectTrigger id="survey-form">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {formIds.map(id => (
              <SelectItem key={id} value={id}>
                {uiSpec.viewsets[id].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {emptySections.length > 0 && (
        <ul className="space-y-1 text-sm" aria-label="Empty sections">
          {emptySections.map(id => (
            <li key={id} className="rounded-md border px-3 py-2">
              {uiSpec.views[id].label ?? id}
              <span className="ml-2 text-muted-foreground">No fields yet</span>
            </li>
          ))}
        </ul>
      )}
      <ThemeProvider theme={previewTheme}>
        <PreviewFormManager
          key={selectedForm}
          formName={selectedForm}
          uiSpec={uiSpec}
          layout={form.layout ?? 'tabs'}
          metadataValues={notebook.metadata.custom}
          mapConfig={mapConfig}
        />
      </ThemeProvider>
    </>
  );
}

function App() {
  const [notebook, setNotebook] = useState<NotebookDefinition>();
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let lastResponse: string | undefined;
    let timer: number | undefined;

    async function loadSurvey() {
      try {
        const response = await fetch('/api/survey', {
          signal: controller.signal,
        });
        if (!response.ok)
          throw new Error(`Survey request failed (${response.status})`);
        const body = await response.text();
        if (controller.signal.aborted) return;
        if (body !== lastResponse) {
          setNotebook(normalizeNotebookUiSpecification(JSON.parse(body)));
          lastResponse = body;
        }
        setError(false);
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        if (!controller.signal.aborted) {
          timer = window.setTimeout(loadSurvey, 1500);
        }
      }
    }
    void loadSurvey();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);

  return (
    <main className="mx-auto max-w-screen-2xl px-4 py-6 sm:px-6 lg:px-8">
      <div className="grid gap-4 md:min-h-[calc(100dvh)] md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Card
          role="region"
          aria-labelledby="preview-title"
          className="flex min-w-0 flex-col gap-4"
        >
          <h2
            id="preview-title"
            className="text-lg font-semibold tracking-tight"
          >
            Survey preview
          </h2>
          {notebook ? (
            <>
              {error && <p role="status">Reconnecting to the survey draft…</p>}
              <SurveyPreview notebook={notebook} />
            </>
          ) : error ? (
            <p role="alert">The sample survey could not be loaded.</p>
          ) : (
            <p role="status">Loading survey…</p>
          )}
        </Card>
      </div>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
