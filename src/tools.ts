// The agent's three tools. All of them are read-only: they only call Graph.get / Graph.getAll.
// Vocabulary follows GLOSSARY.md (Device, Primary User, Fleet, Device Status, Stale Device, ...).

import type { Graph } from "./graph.ts";

/** A Device whose Last Check-in is older than this is a Stale Device. */
export const STALE_AFTER_DAYS = 7;

/** Fleet listings return at most this many Devices so a big tenant can't flood the model. */
export const MAX_LISTED_DEVICES = 50;

const DAY_MS = 24 * 60 * 60 * 1000;
const FAILING_STATES = new Set(["noncompliant", "error", "conflict"]);
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DEVICE_FIELDS = [
  "id",
  "deviceName",
  "operatingSystem",
  "osVersion",
  "complianceState",
  "lastSyncDateTime",
  "userPrincipalName",
  "userDisplayName",
  "isEncrypted",
  "managementState",
  "manufacturer",
  "model",
].join(",");

// ─── Graph shapes (only the fields we use) ──────────────────────────

export interface ManagedDevice {
  id: string;
  deviceName: string;
  operatingSystem: string;
  osVersion: string;
  complianceState: string;
  lastSyncDateTime: string;
  userPrincipalName: string | null;
  userDisplayName: string | null;
  isEncrypted: boolean;
  managementState: string;
  manufacturer?: string | null;
  model?: string | null;
}

export interface CompliancePolicyState {
  id: string;
  displayName: string;
  state: string;
}

export interface SettingStateSummary {
  id: string;
  setting: string;
  settingName: string | null;
  nonCompliantDeviceCount: number;
  errorDeviceCount: number;
  conflictDeviceCount: number;
}

export interface DeviceSettingState {
  deviceId: string;
  setting: string;
  settingName: string | null;
  state: string;
  complianceGracePeriodExpirationDateTime: string | null;
}

interface EntraDevice {
  displayName: string;
  operatingSystem: string | null;
}

// ─── What the tools return ──────────────────────────────────────────

export interface DeviceSummary {
  id: string;
  name: string;
  primaryUser: { name: string | null; email: string } | null;
  os: string;
  complianceState: string;
  lastCheckIn: string;
  daysSinceLastCheckIn: number;
  stale: boolean;
  encrypted: boolean;
  managementState: string;
  hardware: string | null;
}

export interface FailingSetting {
  setting: string;
  state: string;
  gracePeriodEndsAt: string | null;
}

export interface DeviceStatus extends DeviceSummary {
  failingPolicies: { policy: string; state: string }[];
  failingSettings: FailingSetting[];
}

export type FindDevicesResult =
  | { result: "found"; devices: DeviceSummary[] }
  | { result: "not_managed"; message: string; entraDevices: { name: string; os: string | null }[] }
  | { result: "not_found"; message: string };

export interface FleetFilter {
  complianceState?: string;
  operatingSystem?: string;
  staleOnly?: boolean;
}

export interface FleetResult {
  totalDevices: number;
  countsByComplianceState: Record<string, number>;
  staleDevices: number;
  matchingDevices: number;
  devices: DeviceSummary[];
  truncated: boolean;
}

// ─── Pure logic ─────────────────────────────────────────────────────

export function daysSince(timestamp: string, now: Date): number {
  return Math.floor((now.getTime() - new Date(timestamp).getTime()) / DAY_MS);
}

export function isStale(lastCheckIn: string, now: Date): boolean {
  return now.getTime() - new Date(lastCheckIn).getTime() > STALE_AFTER_DAYS * DAY_MS;
}

export function summarizeDevice(device: ManagedDevice, now: Date): DeviceSummary {
  const hardware = [device.manufacturer, device.model].filter(Boolean).join(" ");
  return {
    id: device.id,
    name: device.deviceName,
    primaryUser: device.userPrincipalName
      ? { name: device.userDisplayName, email: device.userPrincipalName }
      : null,
    os: `${device.operatingSystem} ${device.osVersion}`.trim(),
    complianceState: device.complianceState,
    lastCheckIn: device.lastSyncDateTime,
    daysSinceLastCheckIn: daysSince(device.lastSyncDateTime, now),
    stale: isStale(device.lastSyncDateTime, now),
    encrypted: device.isEncrypted,
    managementState: device.managementState,
    hardware: hardware || null,
  };
}

/** Case-insensitive match on device name, Primary User email, or Primary User display name. */
export function matchesQuery(device: ManagedDevice, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return false;
  return [device.deviceName, device.userPrincipalName, device.userDisplayName].some((field) =>
    field?.toLowerCase().includes(q),
  );
}

function isFailing(state: string): boolean {
  return FAILING_STATES.has(state.toLowerCase());
}

function escapeODataString(value: string): string {
  return value.replace(/'/g, "''");
}

// ─── Graph reads ────────────────────────────────────────────────────

function fetchFleet(graph: Graph): Promise<ManagedDevice[]> {
  return graph.getAll<ManagedDevice>(`/deviceManagement/managedDevices?$select=${DEVICE_FIELDS}`);
}

/**
 * Find Devices by name, Primary User email, or Primary User name.
 * If no Intune Device matches a name, look in Entra ID so the agent can say
 * "exists in Entra ID but isn't managed by Intune".
 */
export async function findDevices(graph: Graph, query: string, now: Date): Promise<FindDevicesResult> {
  const fleet = await fetchFleet(graph);
  const matches = fleet.filter((device) => matchesQuery(device, query));
  if (matches.length > 0) {
    return { result: "found", devices: matches.map((device) => summarizeDevice(device, now)) };
  }

  const trimmed = query.trim();
  if (!trimmed || trimmed.includes("@")) {
    return { result: "not_found", message: `No Intune Device matches "${query}".` };
  }

  const filter = encodeURIComponent(`startswith(displayName,'${escapeODataString(trimmed)}')`);
  const entra = await graph.getAll<EntraDevice>(
    `/devices?$filter=${filter}&$select=displayName,operatingSystem`,
  );
  if (entra.length > 0) {
    return {
      result: "not_managed",
      message: `"${query}" exists in Entra ID but is not managed by Intune.`,
      entraDevices: entra.map((device) => ({ name: device.displayName, os: device.operatingSystem })),
    };
  }
  return { result: "not_found", message: `No Device named "${query}" exists in Intune or Entra ID.` };
}

/** Settings this Device is failing, down to the individual compliance setting. */
export async function findFailingSettings(graph: Graph, deviceId: string): Promise<FailingSetting[]> {
  const summaries = await graph.getAll<SettingStateSummary>(
    "/deviceManagement/deviceCompliancePolicySettingStateSummaries",
  );
  // Only settings that at least one device fails are worth drilling into.
  const suspects = summaries.filter(
    (summary) => summary.nonCompliantDeviceCount + summary.errorDeviceCount + summary.conflictDeviceCount > 0,
  );

  const perSetting = await Promise.all(
    suspects.map((summary) =>
      graph.getAll<DeviceSettingState>(
        `/deviceManagement/deviceCompliancePolicySettingStateSummaries/${summary.id}/deviceComplianceSettingStates`,
      ),
    ),
  );

  return perSetting
    .flat()
    .filter((state) => state.deviceId === deviceId && isFailing(state.state))
    .map((state) => ({
      setting: state.settingName ?? state.setting,
      state: state.state,
      gracePeriodEndsAt: state.complianceGracePeriodExpirationDateTime,
    }));
}

export async function getDeviceStatus(graph: Graph, deviceId: string, now: Date): Promise<DeviceStatus> {
  if (!GUID.test(deviceId)) {
    throw new Error(`"${deviceId}" is not a Device id. Use find_devices first to get the id.`);
  }

  const [device, policyStates, failingSettings] = await Promise.all([
    graph.get<ManagedDevice>(`/deviceManagement/managedDevices/${deviceId}?$select=${DEVICE_FIELDS}`),
    graph.getAll<CompliancePolicyState>(`/deviceManagement/managedDevices/${deviceId}/deviceCompliancePolicyStates`),
    findFailingSettings(graph, deviceId),
  ]);

  return {
    ...summarizeDevice(device, now),
    failingPolicies: policyStates
      .filter((policy) => isFailing(policy.state))
      .map((policy) => ({ policy: policy.displayName, state: policy.state })),
    failingSettings,
  };
}

export async function listFleet(graph: Graph, filter: FleetFilter, now: Date): Promise<FleetResult> {
  const fleet = (await fetchFleet(graph)).map((device) => summarizeDevice(device, now));

  const countsByComplianceState: Record<string, number> = {};
  for (const device of fleet) {
    countsByComplianceState[device.complianceState] = (countsByComplianceState[device.complianceState] ?? 0) + 1;
  }

  const matching = fleet.filter(
    (device) =>
      (!filter.complianceState || device.complianceState.toLowerCase() === filter.complianceState.toLowerCase()) &&
      (!filter.operatingSystem || device.os.toLowerCase().startsWith(filter.operatingSystem.toLowerCase())) &&
      (!filter.staleOnly || device.stale),
  );

  return {
    totalDevices: fleet.length,
    countsByComplianceState,
    staleDevices: fleet.filter((device) => device.stale).length,
    matchingDevices: matching.length,
    devices: matching.slice(0, MAX_LISTED_DEVICES),
    truncated: matching.length > MAX_LISTED_DEVICES,
  };
}

// ─── Tool wiring for the model ──────────────────────────────────────

export const TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "find_devices",
      description:
        "Find Intune Devices by device name (or part of it), Primary User email, or Primary User display name. " +
        "Returns a short summary and the id of every match. If nothing in Intune matches a name, says whether it exists in Entra ID.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Device name, Primary User email, or Primary User name." },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_device_status",
      description:
        "Full Device Status for one Device: Compliance State, Last Check-in, OS, Primary User, Encryption, " +
        "and the Failing Policies and individual failing settings. Needs the id from find_devices or list_fleet.",
      parameters: {
        type: "object",
        properties: {
          deviceId: { type: "string", description: "The Intune Device id (a GUID)." },
        },
        required: ["deviceId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_fleet",
      description:
        "Overview of the whole Fleet with counts per Compliance State and number of Stale Devices, " +
        "plus the Devices that match an optional filter.",
      parameters: {
        type: "object",
        properties: {
          complianceState: {
            type: "string",
            enum: ["compliant", "noncompliant", "inGracePeriod", "conflict", "error", "unknown"],
            description: "Only Devices in this Compliance State.",
          },
          operatingSystem: { type: "string", description: 'Only Devices whose OS starts with this, e.g. "Windows".' },
          staleOnly: { type: "boolean", description: "Only Stale Devices." },
        },
        additionalProperties: false,
      },
    },
  },
] as const;

export type ToolName = (typeof TOOL_DEFINITIONS)[number]["function"]["name"];

/** Run a tool the model asked for. Unknown tools are an error: the model can't reach anything else. */
export async function runTool(
  graph: Graph,
  name: string,
  args: Record<string, unknown>,
  now: Date = new Date(),
): Promise<unknown> {
  switch (name) {
    case "find_devices":
      return findDevices(graph, String(args.query ?? ""), now);
    case "get_device_status":
      return getDeviceStatus(graph, String(args.deviceId ?? ""), now);
    case "list_fleet":
      return listFleet(
        graph,
        {
          complianceState: typeof args.complianceState === "string" ? args.complianceState : undefined,
          operatingSystem: typeof args.operatingSystem === "string" ? args.operatingSystem : undefined,
          staleOnly: args.staleOnly === true,
        },
        now,
      );
    default:
      throw new Error(`Unknown tool "${name}".`);
  }
}
