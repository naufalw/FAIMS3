// SPDX-License-Identifier: Apache-2.0

import type {ToolCall} from './cases.ts';

type ToolCallDetail = {
  server: string;
  tool: string;
  status?: string;
  input?: ToolCall['arguments'];
  error?: string;
};

type Event = {
  type: string;
  item?: ToolCall & {
    type: string;
    server?: string;
    status?: string;
    text?: string;
    error?: {message?: string};
  };
  error?: {message?: string};
  usage?: Record<string, number>;
};

/** Read the JSONL emitted by Codex exec. Keep the original stream as an artifact. */
export function events(jsonl: string, serverAlias: string) {
  const calls: ToolCall[] = [];
  const toolCalls: ToolCallDetail[] = [];
  let reply = '';
  let completed = false;
  let turnError: string | undefined;
  let usage: Event['usage'];

  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue;
    const event = JSON.parse(line) as Event;
    if (event.type === 'turn.failed') {
      turnError = event.error?.message ?? 'Codex turn failed';
    }
    if (event.type === 'turn.completed') {
      completed = true;
      usage = event.usage;
    }
    if (event.type !== 'item.completed' || !event.item) continue;
    const {item} = event;
    if (item.type === 'agent_message') reply = item.text ?? '';
    if (item.type === 'mcp_tool_call' && item.server === serverAlias) {
      toolCalls.push({
        server: serverAlias,
        tool: item.tool,
        status: item.status,
        input: item.arguments,
        error: item.error?.message,
      });
      if (item.status === 'completed') calls.push(item);
    }
  }
  if (!completed) turnError ??= 'Codex JSONL did not contain a completed turn.';
  return {calls, toolCalls, reply, usage, turnError};
}
