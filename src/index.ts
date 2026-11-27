// Terminal chat for the Intune Device Status Agent.
// Run with: npm start   (reads settings from .env)

import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { styleText } from "node:util";
import { AzureOpenAI } from "openai";
import { createAgent } from "./agent.ts";
import { createGraph } from "./graph.ts";

const REQUIRED = [
  "AZURE_OPENAI_ENDPOINT",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_DEPLOYMENT",
  "AZURE_OPENAI_API_VERSION",
  "AZURE_TENANT_ID",
  "AZURE_CLIENT_ID",
  "AZURE_CLIENT_SECRET",
] as const;

function readSettings(): Record<(typeof REQUIRED)[number], string> {
  const missing = REQUIRED.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    console.error(`Missing settings in .env: ${missing.join(", ")}`);
    process.exit(1);
  }
  return Object.fromEntries(REQUIRED.map((name) => [name, process.env[name]!])) as Record<
    (typeof REQUIRED)[number],
    string
  >;
}

const settings = readSettings();

const agent = createAgent({
  client: new AzureOpenAI({
    endpoint: settings.AZURE_OPENAI_ENDPOINT,
    apiKey: settings.AZURE_OPENAI_API_KEY,
    apiVersion: settings.AZURE_OPENAI_API_VERSION,
    deployment: settings.AZURE_OPENAI_DEPLOYMENT,
  }),
  deployment: settings.AZURE_OPENAI_DEPLOYMENT,
  graph: createGraph(settings.AZURE_TENANT_ID, settings.AZURE_CLIENT_ID, settings.AZURE_CLIENT_SECRET),
  onToolCall: (name, args) => console.log(styleText("dim", `  → ${name}(${JSON.stringify(args)})`)),
});

const rl = createInterface({ input, output });
rl.on("SIGINT", () => {
  rl.close();
  process.exit(0);
});

console.log(styleText("bold", "Intune Device Status Agent") + styleText("dim", "  (read-only · type 'exit' to quit)\n"));

while (true) {
  const question = (await rl.question(styleText("cyan", "you › "))).trim();
  if (!question) continue;
  if (["exit", "quit"].includes(question.toLowerCase())) break;

  try {
    const answer = await agent.ask(question);
    console.log(`\n${styleText("green", "agent ›")} ${answer}\n`);
  } catch (error) {
    // Keep the demo running: show a short error and wait for the next question.
    const message = error instanceof Error ? error.message : String(error);
    console.log(styleText("red", `\n  Something went wrong: ${message.slice(0, 200)}\n`));
  }
}

rl.close();
