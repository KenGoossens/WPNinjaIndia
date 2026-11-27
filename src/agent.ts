// The agent loop: ask the model, run the tools it asks for, feed the results back, repeat.

import type { AzureOpenAI } from "openai";
import type { ChatCompletionMessageParam, ChatCompletionTool } from "openai/resources/chat/completions";
import type { Graph } from "./graph.ts";
import { STALE_AFTER_DAYS, TOOL_DEFINITIONS, runTool } from "./tools.ts";

/** Safety net: stop if the model keeps calling tools without answering. */
const MAX_TOOL_ROUNDS = 8;

export function systemPrompt(now: Date): string {
  return `You are the Intune Device Status Agent. You answer questions about the status of Devices managed by Microsoft Intune.
Today is ${now.toISOString().slice(0, 10)}.

Vocabulary (use these words exactly):
- Device: a device enrolled in and managed by Intune.
- Primary User: the main user Intune records for a Device.
- Fleet: all Devices together.
- Device Status: Compliance State, Last Check-in, OS and version, Primary User, Encryption, and any Failing Policies.
- Stale Device: a Device whose Last Check-in is more than ${STALE_AFTER_DAYS} days ago. Say its other status may be out of date.

How to work:
- Always use the tools. Never guess or invent device data.
- To answer about one Device, use find_devices, then get_device_status with the id.
- If several Devices match: answer for all of them when the question makes sense for each (for example "are Priya's devices compliant?"). Otherwise list the matches and ask which one was meant.
- If a Device is in Entra ID but not in Intune, say exactly that it "exists in Entra ID but isn't managed by Intune".
- When a Device is noncompliant, explain why using the failing settings.
- For questions about many Devices, use list_fleet.

Limits:
- You are read-only. You cannot wipe, retire, sync, restart, or change anything. If asked, say plainly that you only report Device Status and the request must be done in the Intune admin center.
- Politely decline anything that isn't about Intune Device Status.

Output: plain text for a terminal. No markdown: no asterisks, no #, no tables with pipes. Keep it short. Use simple "label: value" lines or a dash list.
Write dates like "24 Nov 2026, 14:47 UTC" and add how long ago it was (for example "3 days ago"). Don't show Device ids unless asked.`;
}

export interface AgentOptions {
  client: AzureOpenAI;
  deployment: string;
  graph: Graph;
  /** Called before each tool runs, so the caller can show what the agent is doing. */
  onToolCall?: (name: string, args: Record<string, unknown>) => void;
}

export function createAgent({ client, deployment, graph, onToolCall }: AgentOptions) {
  // The conversation lives in memory for this session only.
  const messages: ChatCompletionMessageParam[] = [{ role: "system", content: systemPrompt(new Date()) }];
  const tools = TOOL_DEFINITIONS as unknown as ChatCompletionTool[];

  async function ask(question: string): Promise<string> {
    const checkpoint = messages.length;
    messages.push({ role: "user", content: question });

    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        const response = await client.chat.completions.create({ model: deployment, messages, tools });
        const message = response.choices[0]?.message;
        if (!message) throw new Error("The model returned no answer.");
        messages.push(message);

        const toolCalls = message.tool_calls ?? [];
        if (toolCalls.length === 0) return message.content ?? "";

        for (const call of toolCalls) {
          if (call.type !== "function") continue;
          const args = parseArguments(call.function.arguments);
          onToolCall?.(call.function.name, args);

          let result: unknown;
          try {
            result = await runTool(graph, call.function.name, args);
          } catch (error) {
            // Give the error to the model so it can explain or try another way.
            result = { error: error instanceof Error ? error.message : String(error) };
          }
          messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
        }
      }
      return "Sorry, I couldn't finish answering that. Try asking it a different way.";
    } catch (error) {
      // Roll back this turn so a failed question doesn't leave the conversation half-written.
      messages.length = checkpoint;
      throw error;
    }
  }

  return { ask };
}

function parseArguments(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw || "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
