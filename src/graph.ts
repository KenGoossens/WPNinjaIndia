// Read-only access to Microsoft Graph v1.0.
// The client only exposes GET. It is the single place the agent touches Graph.

import { ClientSecretCredential } from "@azure/identity";

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";

export interface Graph {
  /** GET a single resource. `path` starts with "/", e.g. "/deviceManagement/managedDevices/{id}". */
  get<T>(path: string): Promise<T>;
  /** GET a collection, following @odata.nextLink until every page is read. */
  getAll<T>(path: string): Promise<T[]>;
}

interface Page<T> {
  value: T[];
  "@odata.nextLink"?: string;
}

export function createGraph(tenantId: string, clientId: string, clientSecret: string): Graph {
  // ClientSecretCredential caches the token and refreshes it before it expires.
  const credential = new ClientSecretCredential(tenantId, clientId, clientSecret);

  async function request<T>(url: string): Promise<T> {
    const { token } = await credential.getToken("https://graph.microsoft.com/.default");
    const response = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300);
      throw new Error(`Graph ${response.status} ${response.statusText}: ${detail}`);
    }
    return (await response.json()) as T;
  }

  return {
    get: <T>(path: string) => request<T>(GRAPH_BASE + path),

    async getAll<T>(path: string): Promise<T[]> {
      const items: T[] = [];
      let url: string | undefined = GRAPH_BASE + path;
      while (url) {
        const page: Page<T> = await request<Page<T>>(url);
        items.push(...page.value);
        url = page["@odata.nextLink"];
      }
      return items;
    },
  };
}
