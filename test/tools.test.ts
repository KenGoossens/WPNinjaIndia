import { describe, expect, it } from "vitest";
import type { Graph } from "../src/graph.ts";
import {
  type DeviceSettingState,
  type ManagedDevice,
  type SettingStateSummary,
  MAX_LISTED_DEVICES,
  findDevices,
  getDeviceStatus,
  isStale,
  listFleet,
  runTool,
} from "../src/tools.ts";

const NOW = new Date("2026-11-27T12:00:00Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

const PRIYA_LAPTOP = "11111111-1111-1111-1111-111111111111";
const PRIYA_DESKTOP = "22222222-2222-2222-2222-222222222222";
const KIOSK = "33333333-3333-3333-3333-333333333333";

function device(overrides: Partial<ManagedDevice> & Pick<ManagedDevice, "id" | "deviceName">): ManagedDevice {
  return {
    operatingSystem: "Windows",
    osVersion: "10.0.26100.1",
    complianceState: "compliant",
    lastSyncDateTime: daysAgo(1),
    userPrincipalName: null,
    userDisplayName: null,
    isEncrypted: true,
    managementState: "managed",
    manufacturer: "Contoso",
    model: "Book 5",
    ...overrides,
  };
}

const FLEET: ManagedDevice[] = [
  device({
    id: PRIYA_LAPTOP,
    deviceName: "LAPTOP-PRIYA",
    userPrincipalName: "priya@contoso.com",
    userDisplayName: "Priya Sharma",
    complianceState: "noncompliant",
    isEncrypted: false,
  }),
  device({
    id: PRIYA_DESKTOP,
    deviceName: "DESKTOP-PRIYA",
    userPrincipalName: "priya@contoso.com",
    userDisplayName: "Priya Sharma",
  }),
  device({ id: KIOSK, deviceName: "KIOSK-01", lastSyncDateTime: daysAgo(12) }),
];

const SUMMARIES: SettingStateSummary[] = [
  { id: "bitlocker", setting: "Windows10CompliancePolicy.BitLockerEnabled", settingName: "BitLockerEnabled", nonCompliantDeviceCount: 1, errorDeviceCount: 0, conflictDeviceCount: 0 },
  { id: "os-version", setting: "Windows10CompliancePolicy.OsMinimumVersion", settingName: "OsMinimumVersion", nonCompliantDeviceCount: 0, errorDeviceCount: 0, conflictDeviceCount: 0 },
];

const SETTING_STATES: Record<string, DeviceSettingState[]> = {
  bitlocker: [
    { deviceId: PRIYA_LAPTOP, setting: "Windows10CompliancePolicy.BitLockerEnabled", settingName: "BitLockerEnabled", state: "nonCompliant", complianceGracePeriodExpirationDateTime: "2026-11-30T00:00:00Z" },
    { deviceId: PRIYA_DESKTOP, setting: "Windows10CompliancePolicy.BitLockerEnabled", settingName: "BitLockerEnabled", state: "compliant", complianceGracePeriodExpirationDateTime: null },
  ],
};

/** A fake Graph that answers from in-memory data and records every path it was asked for. */
function fakeGraph(options: { fleet?: ManagedDevice[]; entra?: { displayName: string; operatingSystem: string }[] } = {}) {
  const fleet = options.fleet ?? FLEET;
  const requested: string[] = [];

  function route(path: string): unknown {
    requested.push(path);
    const [base] = path.split("?");
    if (base === "/deviceManagement/managedDevices") return fleet;
    if (base === "/devices") return options.entra ?? [];
    if (base === "/deviceManagement/deviceCompliancePolicySettingStateSummaries") return SUMMARIES;

    const settingStates = base.match(/deviceCompliancePolicySettingStateSummaries\/([^/]+)\/deviceComplianceSettingStates$/);
    if (settingStates) return SETTING_STATES[settingStates[1]] ?? [];

    const policyStates = base.match(/managedDevices\/([^/]+)\/deviceCompliancePolicyStates$/);
    if (policyStates) {
      return policyStates[1] === PRIYA_LAPTOP
        ? [
            { id: "p1", displayName: "Win11 Baseline", state: "nonCompliant" },
            { id: "p2", displayName: "Default Device Compliance Policy", state: "compliant" },
          ]
        : [{ id: "p2", displayName: "Default Device Compliance Policy", state: "compliant" }];
    }

    const single = base.match(/managedDevices\/([^/]+)$/);
    if (single) {
      const found = fleet.find((d) => d.id === single[1]);
      if (!found) throw new Error("Graph 404 Not Found");
      return found;
    }
    throw new Error(`Unexpected Graph path: ${path}`);
  }

  const graph: Graph = {
    get: async <T>(path: string) => route(path) as T,
    getAll: async <T>(path: string) => route(path) as T[],
  };
  return { graph, requested };
}

describe("Stale Device", () => {
  it("is stale only after more than 7 days without a Last Check-in", () => {
    expect(isStale(daysAgo(6), NOW)).toBe(false);
    expect(isStale(daysAgo(7), NOW)).toBe(false);
    expect(isStale(daysAgo(7.01), NOW)).toBe(true);
    expect(isStale(daysAgo(30), NOW)).toBe(true);
  });
});

describe("find_devices", () => {
  it("finds a Device by part of its name, case-insensitively", async () => {
    const { graph } = fakeGraph();
    const result = await findDevices(graph, "kiosk", NOW);
    expect(result.result).toBe("found");
    if (result.result !== "found") return;
    expect(result.devices.map((d) => d.name)).toEqual(["KIOSK-01"]);
    expect(result.devices[0].stale).toBe(true);
    expect(result.devices[0].daysSinceLastCheckIn).toBe(12);
  });

  it("returns every Device of a Primary User when looked up by email", async () => {
    const { graph } = fakeGraph();
    const result = await findDevices(graph, "PRIYA@contoso.com", NOW);
    expect(result.result).toBe("found");
    if (result.result !== "found") return;
    expect(result.devices.map((d) => d.name)).toEqual(["LAPTOP-PRIYA", "DESKTOP-PRIYA"]);
    expect(result.devices[0].primaryUser).toEqual({ name: "Priya Sharma", email: "priya@contoso.com" });
  });

  it("matches on the Primary User's display name", async () => {
    const { graph } = fakeGraph();
    const result = await findDevices(graph, "priya sharma", NOW);
    expect(result.result === "found" && result.devices.length).toBe(2);
  });

  it("falls back to Entra ID when no Intune Device matches a name", async () => {
    const { graph, requested } = fakeGraph({ entra: [{ displayName: "LAPTOP-XYZ", operatingSystem: "Windows" }] });
    const result = await findDevices(graph, "LAPTOP-XYZ", NOW);
    expect(result).toMatchObject({
      result: "not_managed",
      message: '"LAPTOP-XYZ" exists in Entra ID but is not managed by Intune.',
      entraDevices: [{ name: "LAPTOP-XYZ", os: "Windows" }],
    });
    expect(requested.some((p) => p.startsWith("/devices?"))).toBe(true);
  });

  it("escapes quotes in the Entra ID filter", async () => {
    const { graph, requested } = fakeGraph();
    await findDevices(graph, "O'Brien-PC", NOW);
    const entraPath = requested.find((p) => p.startsWith("/devices?"))!;
    expect(decodeURIComponent(entraPath)).toContain("startswith(displayName,'O''Brien-PC')");
  });

  it("does not search Entra ID for an email and reports not found", async () => {
    const { graph, requested } = fakeGraph();
    const result = await findDevices(graph, "nobody@contoso.com", NOW);
    expect(result.result).toBe("not_found");
    expect(requested.some((p) => p.startsWith("/devices"))).toBe(false);
  });

  it("reports not found when the name is in neither Intune nor Entra ID", async () => {
    const { graph } = fakeGraph();
    const result = await findDevices(graph, "GHOST-PC", NOW);
    expect(result).toEqual({ result: "not_found", message: 'No Device named "GHOST-PC" exists in Intune or Entra ID.' });
  });
});

describe("get_device_status", () => {
  it("explains noncompliance down to the failing setting", async () => {
    const { graph } = fakeGraph();
    const status = await getDeviceStatus(graph, PRIYA_LAPTOP, NOW);
    expect(status.complianceState).toBe("noncompliant");
    expect(status.encrypted).toBe(false);
    expect(status.failingPolicies).toEqual([{ policy: "Win11 Baseline", state: "nonCompliant" }]);
    expect(status.failingSettings).toEqual([
      { setting: "BitLockerEnabled", state: "nonCompliant", gracePeriodEndsAt: "2026-11-30T00:00:00Z" },
    ]);
  });

  it("only drills into settings that some Device is failing", async () => {
    const { graph, requested } = fakeGraph();
    await getDeviceStatus(graph, PRIYA_DESKTOP, NOW);
    expect(requested.some((p) => p.includes("/bitlocker/"))).toBe(true);
    expect(requested.some((p) => p.includes("/os-version/"))).toBe(false);
  });

  it("has no failing policies or settings for a compliant Device", async () => {
    const { graph } = fakeGraph();
    const status = await getDeviceStatus(graph, PRIYA_DESKTOP, NOW);
    expect(status.failingPolicies).toEqual([]);
    expect(status.failingSettings).toEqual([]);
  });

  it("rejects an id that is not a GUID before calling Graph", async () => {
    const { graph, requested } = fakeGraph();
    await expect(getDeviceStatus(graph, "LAPTOP-PRIYA", NOW)).rejects.toThrow(/not a Device id/);
    await expect(getDeviceStatus(graph, "../../users", NOW)).rejects.toThrow(/not a Device id/);
    expect(requested).toEqual([]);
  });
});

describe("list_fleet", () => {
  it("counts the Fleet by Compliance State and Stale Devices", async () => {
    const { graph } = fakeGraph();
    const fleet = await listFleet(graph, {}, NOW);
    expect(fleet.totalDevices).toBe(3);
    expect(fleet.countsByComplianceState).toEqual({ compliant: 2, noncompliant: 1 });
    expect(fleet.staleDevices).toBe(1);
    expect(fleet.matchingDevices).toBe(3);
  });

  it("filters by Compliance State, OS and staleness", async () => {
    const { graph } = fakeGraph();
    expect((await listFleet(graph, { complianceState: "NonCompliant" }, NOW)).devices.map((d) => d.name)).toEqual(["LAPTOP-PRIYA"]);
    expect((await listFleet(graph, { staleOnly: true }, NOW)).devices.map((d) => d.name)).toEqual(["KIOSK-01"]);
    expect((await listFleet(graph, { operatingSystem: "macOS" }, NOW)).matchingDevices).toBe(0);
  });

  it("caps the listed Devices on a large Fleet but keeps the full counts", async () => {
    const big = Array.from({ length: MAX_LISTED_DEVICES + 5 }, (_, i) =>
      device({ id: `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`, deviceName: `PC-${i}` }),
    );
    const { graph } = fakeGraph({ fleet: big });
    const fleet = await listFleet(graph, {}, NOW);
    expect(fleet.totalDevices).toBe(MAX_LISTED_DEVICES + 5);
    expect(fleet.devices).toHaveLength(MAX_LISTED_DEVICES);
    expect(fleet.truncated).toBe(true);
  });
});

describe("runTool", () => {
  it("refuses tools that don't exist, so the model can't reach anything else", async () => {
    const { graph } = fakeGraph();
    await expect(runTool(graph, "wipe_device", { deviceId: PRIYA_LAPTOP }, NOW)).rejects.toThrow(/Unknown tool/);
  });

  it("passes the model's arguments through to the right tool", async () => {
    const { graph } = fakeGraph();
    const result = (await runTool(graph, "list_fleet", { staleOnly: true }, NOW)) as { matchingDevices: number };
    expect(result.matchingDevices).toBe(1);
  });
});
