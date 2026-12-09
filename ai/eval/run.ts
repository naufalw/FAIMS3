import { parseArgs } from "node:util";
import { cases, type EvalCase } from './cases.ts'
import { mkdtemp, readFile, rm, mkdir, writeFile } from "node:fs/promises";
import { createSurveyDraft } from "../server/surveyDraft.ts";
import express from 'express';
import { serveSurveyMcp } from "../server/surveyMcp.ts";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { events } from "./trace.ts";

type AttemptDetails = Partial<
  Pick<ReturnType<typeof events>, 'toolCalls' | 'reply' | 'usage'>
>;

const { values } = parseArgs({
  options: {
    model: { type: 'string', multiple: true, default:['gpt-6.1-terra'] },
    case: { type: 'string', multiple: true },
    'reasoning-effort': { type: 'string', default: 'medium' },
    help: {type: 'boolean'}
  }
})

if (values.help) {
  console.log('Usage: pnpm --filter @faims3/ai eval --model MODEL [--model MODEL ...] [--case ID] [--reasoning-effort EFFORT]');
  console.log('Cases', cases.map(({id}) => id).join(', '));
} else {

  const models = [...new Set(values.model ?? [])];
  if (!models.length) throw new Error('pass a model with --model');
  const reasoningEffort = values['reasoning-effort'];

  const selectedCases = values.case ?
    [...new Set(values.case)].map(id => {
      const evalCase = cases.find(candidate => candidate.id === id);
      if (!evalCase) throw new Error(`unknown case: ${id}`);
      return evalCase;
    }) : cases;

  const resultsRoot = fileURLToPath(new URL("./results/", import.meta.url));
  await mkdir(resultsRoot, { recursive: true });

  const runDir = await mkdtemp(join(resultsRoot, 'run-'));

  const results: Array<{
    model: string;
    caseId: string;
    status: string;
    error?: string;
    artifactDir: string;
    toolCallCount?: number;
  }> = [];

  for (const model of models) {
    for (const evalCase of selectedCases) {
      const outputDir = await mkdtemp(join(runDir, `${model}_${evalCase.id}-`));
      const workdir = await mkdtemp(join(tmpdir(), 'faims-eval-'));

      const result = {
        model,
        reasoningEffort,
        caseId: evalCase.id,
        status: 'passed',
        error: undefined as string | undefined,
      }
      const details: AttemptDetails = {};
      let duration;
      try {
        const start = Date.now()
        await runCase(evalCase, model, workdir, outputDir, details, reasoningEffort);
        duration = Date.now() - start;
      } catch (error) {
        result.status = 'failed';
        result.error = error instanceof Error ? error.message : String(error);
        console.error(`FAIL [${model}] ${evalCase.id}`, error);
        process.exitCode = 1;
      } finally {
        await rm(workdir, { recursive: true, force: true });
      }

      await writeFile(
        join(outputDir, 'result.json'),
        JSON.stringify({...result, ...details, elapsed: duration}, null, 2) + '\n'
      );
      results.push({
        ...result,
        artifactDir: relative(runDir, outputDir),
        toolCallCount: details.toolCalls?.length,
      });
    }
  }

  const summaryPath = join(runDir, 'summary.json');

  await writeFile(summaryPath, JSON.stringify({ models, results }, null, 2) + '\n');

  console.log(`summary: ${summaryPath}`)
}


async function runCase(
  evalCase: EvalCase,
  model: string,
  workdir: string,
  outputDir: string,
  details: AttemptDetails,
  reasoningEffort?: string
) {
  const fixture = await readFile(evalCase.fixture, 'utf-8');
  const draft = createSurveyDraft(JSON.parse(fixture));
  const before = draft.read();

  const app = express();
  app.all('/api/mcp', serveSurveyMcp(draft));

  const server = app.listen(0, '127.0.0.1');


  try {
    await once(server, 'listening');

    const address = server.address();

    if (!address || typeof address === 'string') {
      throw new Error('Could not determine the MCP port');
    }

    const mcpUrl = `http://127.0.0.1:${address.port}/api/mcp`;

    const {jsonl, code, signal} = await runCodex(model, mcpUrl, workdir, evalCase.prompt, reasoningEffort);
    const after = draft.read();
    await Promise.all([
      writeFile(join(outputDir, 'before.json'), JSON.stringify(before.notebook, null, 2)),
      writeFile(join(outputDir, 'after.json'), JSON.stringify(after.notebook, null, 2)),
      writeFile(join(outputDir, 'events.jsonl'), jsonl)
    ])
    const {calls, toolCalls, reply, usage, turnError} = events(jsonl, 'faims');
    Object.assign(details, {toolCalls, numberOfToolCalls:toolCalls.length, reply, usage});
    if (code !== 0) {
      throw new Error(`Codex exited with ${signal ?? code}${turnError ? `. ${turnError}` : ''}`);
    }
    if (turnError) throw new Error(turnError);

    evalCase.grade({ before, after, calls, reply });
    console.log(`[${model}] PASS ${evalCase.id}`)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}

async function runCodex(
  model: string,
  mcpUrl: string,
  workdir: string,
  prompt: string,
  reasoningEffort?: string
) {
  const codexArgs = [
    '-a', 'never', 'exec',
    '--json', '--ephemeral', '--ignore-user-config',
    '--cd', workdir, '--skip-git-repo-check', '--sandbox', 'read-only',
    '-c', `mcp_servers.faims.url="${mcpUrl}"`,
    '-c', 'mcp_servers.faims.required=true',
    '-c', 'mcp_servers.faims.tools.migrate_choice_option_values.approval_mode="approve"',
    ...(reasoningEffort === undefined
      ? []
      : ['-c', `model_reasoning_effort=${JSON.stringify(reasoningEffort)}`]),
    '-m', model, '-',
  ]

  const child = spawn('codex', codexArgs, {
    stdio: ['pipe', 'pipe', 'inherit'],
  });

  let jsonl = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    jsonl+= chunk;
  })

  const exit = once(child, 'close');
  child.stdin.on('error', error => console.error(error.message));
  child.stdin.end(prompt);

  const [code, signal] = await exit;
  return {jsonl, code, signal};
}
