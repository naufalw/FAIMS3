import { parseArgs } from "node:util";
import { cases, type EvalCase } from './cases.ts'
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createSurveyDraft } from "../server/surveyDraft.ts";
import express from 'express';
import { serveSurveyMcp } from "../server/surveyMcp.ts";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { events } from "./trace.ts";


const { values } = parseArgs({
  options: {
    model: { type: 'string', multiple: true, default:['gpt-6.1-terra'] },
    case: { type: 'string', multiple: true },
    jobs: { type: 'string', default: '1' },
    help: {type: 'boolean'}
  }
})

if (values.help) {
  console.log('Usage: pnpm --filter @faims3/ai eval --model MODEL --model MODEL2... [--case ID] [--jobs N]');
  console.log('Cases', cases.map(({id}) => id).join(', '));
} else {

  const models = [...new Set(values.model ?? [])];
  if (!models.length) throw new Error('pass a model with --model');

  const selectedCases = values.case ?
    [...new Set(values.case)].map(id => {
      const evalCase = cases.find(candidate => candidate.id === id);
      if (!evalCase) throw new Error(`unknown case: ${id}`);
      return evalCase;
    }) : cases;

  for (const model of models) {
    for (const evalCase of selectedCases) {
      const workdir = await mkdtemp(join(tmpdir(), 'faims-eval-'));

      try {
        await runCase(evalCase, model, workdir);
      } catch (error) {
        console.error(`FAIL [${model}] ${evalCase.id}`, error);
        process.exitCode = 1;
      } finally {
        await rm(workdir, { recursive: true, force: true });
      }
    }
  }
}


async function runCase(evalCase: EvalCase, model: string, workdir: string) {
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

    const jsonl = await runCodex(model, mcpUrl, workdir, evalCase.prompt);
    const after = draft.read();
    const { calls, reply } = events(jsonl, 'faims');

    evalCase.grade({ before, after, calls, reply });
    console.log(`PASS ${evalCase.id}`)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}

async function runCodex(model: string, mcpUrl: string, workdir: string, prompt: string) {
  const codexArgs = [
    '-a', 'never', 'exec',
    '--json', '--ephemeral', '--ignore-user-config',
    '--cd', workdir, '--skip-git-repo-check', '--sandbox', 'read-only',
    '-c', `mcp_servers.faims.url="${mcpUrl}"`,
    '-c', 'mcp_servers.faims.required=true',
    '-c', 'mcp_servers.faims.tools.migrate_choice_option_values.approval_mode="approve"',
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
  if (code !== 0) {
    throw new Error(`Codex exited with ${signal ?? code}`);
  }

  return jsonl
}


async function main() {
}
