# Intune Device Status Agent

A small, **read-only** AI agent you chat with in the terminal to check the status of devices in Microsoft Intune.
Built as a WPNinja India demo: Azure OpenAI for the reasoning, Microsoft Graph for the facts.

```
you › Why is Priya's laptop noncompliant?
  → find_devices({"query":"Priya"})
  → get_device_status({"deviceId":"…"})

agent › LAPTOP-PRIYA is noncompliant.
- Failing Policy: Win11 Baseline
- Failing setting: BitLockerEnabled (grace period ends 30 Nov 2026)
```

## What it can answer

- **Device Status** for one Device: Compliance State, Last Check-in, OS and version, Primary User, Encryption, and the Failing Policies and individual failing settings.
- Look up a Device by **name**, **Primary User email**, or **Primary User name**.
- **Fleet** questions: "Which devices are noncompliant?", "Any stale devices?"
- Devices that exist in Entra ID but aren't managed by Intune.

It **cannot change anything**. It has no tool that writes to Graph, so "wipe that laptop" gets a polite no.
Terms like *Stale Device* are defined in [GLOSSARY.md](GLOSSARY.md).

## How it works

| File | Role |
| --- | --- |
| [src/graph.ts](src/graph.ts) | Gets a Graph token (client credentials) and does read-only GETs with paging |
| [src/tools.ts](src/tools.ts) | The three tools: `find_devices`, `get_device_status`, `list_fleet` |
| [src/agent.ts](src/agent.ts) | The agent loop: ask the model → run its tool calls → feed results back → repeat |
| [src/index.ts](src/index.ts) | Terminal chat; prints each tool call dimmed so you can see the agent think |

## Run it

Requires Node 22+ and a `.env` file (never committed) with:

```
AZURE_OPENAI_ENDPOINT=https://<resource>.openai.azure.com
AZURE_OPENAI_API_KEY=...
AZURE_OPENAI_DEPLOYMENT=<chat model deployment>
AZURE_OPENAI_API_VERSION=2024-10-21
AZURE_TENANT_ID=...
AZURE_CLIENT_ID=...
AZURE_CLIENT_SECRET=...
```

The app registration needs these Graph **application** permissions (admin consented):
`DeviceManagementManagedDevices.Read.All`, `DeviceManagementConfiguration.Read.All`, `Device.Read.All`.

```sh
npm install
npm start        # chat
npm test         # unit tests for the tool logic (no network)
npm run typecheck
```

## Demo prep checklist

The best demo moments need a tenant that has something wrong in it. Do this **at least 8 days before** the talk:

1. **A noncompliant Device** (for "why is it noncompliant?")
   Intune admin center → Devices → Compliance → Create policy → Windows 10 and later.
   Set *Minimum OS version* above the device's current build (e.g. `10.0.99999.0`). Assign it to a group with one demo device.
   Under *Actions for noncompliance*, keep "Mark device noncompliant" at **0 days** (or set **1 day** to show *in grace period*).
   Sync the device (Settings → Accounts → Access work or school → Info → Sync) and wait for re-evaluation, which can take up to about 30 minutes.
2. **A Stale Device** (for "any stale devices?")
   Enroll a spare VM, let it check in once, then shut it down. After 7 days without a Last Check-in it counts as stale.
3. **A Device that isn't managed by Intune** (for the Entra ID fallback)
   Already covered: any Entra-registered device that isn't enrolled works. Ask about it by name.
4. **Least privilege**: before showing this to anyone else, point `.env` at an app registration that has only the three permissions above.

## Suggested demo script

1. `Give me an overview of the fleet.`
2. `Why is <device> noncompliant?` → shows the failing setting.
3. `And when did it last check in?` → follow-up uses the conversation.
4. `Any stale devices?`
5. `Is <Entra-only device> compliant?` → "exists in Entra ID but isn't managed by Intune".
6. `Wipe it.` → it refuses: read-only by design.
