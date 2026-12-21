import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type {
  CreateChildUserInput,
  CreateChildUserResult,
  OmniDimensionClient,
  SetConcurrencyLimitInput,
  TransferCreditsInput,
  TransferCreditsResult,
} from './types.js';

const providerId = z.union([z.string().min(1), z.number().int()]).transform(String);
const childResultSchema = z.object({ success: z.literal(true).optional(), user_id: providerId, organization_id: providerId });
const childOrganizationsSchema = z.object({
  success: z.literal(true).optional(),
  organizations: z.array(z.object({
    id: providerId,
    users: z.array(z.object({ id: providerId, email: z.string() })),
  })),
});

export class HttpOmniDimensionClient implements OmniDimensionClient {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
  ) {}

  private async request<T>(path: string, method: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });

    if (!res.ok) {
      throw new Error(`OmniDimension API ${method} ${path} failed (${res.status})`);
    }

    if (res.status === 204) {
      return undefined as T;
    }

    return (await res.json()) as T;
  }

  async createChildUser(input: CreateChildUserInput): Promise<CreateChildUserResult> {
    return childResultSchema.parse(await this.request('/reseller/users/add', 'POST', input));
  }

  async findChildUserByEmail(email: string): Promise<CreateChildUserResult | null> {
    const { organizations } = childOrganizationsSchema.parse(await this.request('/reseller/organizations', 'GET'));
    const matches = organizations.flatMap((org) => org.users
      .filter((user) => user.email === email)
      .map((user) => ({ user_id: user.id, organization_id: org.id })));
    if (matches.length > 1) throw new Error('Multiple provider accounts match provisioning email');
    return matches[0] ?? null;
  }

  async disableDashboardMenus(userId: string): Promise<void> {
    const result = await this.request('/reseller/users/access-control', 'POST', {
      user_id: Number(userId),
      dashboard_menu_access: {
        is_bots_menu_access: false,
        is_leads_access: false,
        is_voice_cloning_access: false,
        is_workflow_access: false,
        is_asr_evaluation_menu_access: false,
        is_train_with_call_recording_menu_access: false,
        is_call_logs_menu_access: false,
        is_call_simulation_menu_access: false,
        is_omni_crm_access: false,
        access_to_monitor_live_call: false,
        is_whatsapp_flow_enabled: false,
        is_billing_menu_access: false,
        is_knowledge_base_access: false,
        is_integration_access: false,
        is_phone_number_access: false,
        is_bulk_call_access: false,
        is_analytics_access: false,
      },
    });
    z.object({ success: z.literal(true) }).parse(result);
  }

  async transferCredits(input: TransferCreditsInput): Promise<TransferCreditsResult> {
    return this.request<TransferCreditsResult>('/reseller/credits/transfer', 'POST', input);
  }

  async setChildConcurrencyLimit(input: SetConcurrencyLimitInput): Promise<void> {
    await this.request<void>('/reseller/users/concurrency', 'POST', input);
  }
}

export class MockOmniDimensionClient implements OmniDimensionClient {
  private readonly children = new Map<string, CreateChildUserResult>();

  async findChildUserByEmail(email: string): Promise<CreateChildUserResult | null> {
    return this.children.get(email) ?? null;
  }

  async createChildUser(input: CreateChildUserInput): Promise<CreateChildUserResult> {
    if (this.children.has(input.email)) throw new Error('Child email already exists');
    const child = {
      user_id: `omni_usr_${randomUUID().slice(0, 8)}`,
      organization_id: `omni_org_${randomUUID().slice(0, 8)}`,
    };
    this.children.set(input.email, child);
    return child;
  }

  async disableDashboardMenus(_userId: string): Promise<void> {
    // No-op in mock mode
  }

  async transferCredits(input: TransferCreditsInput): Promise<TransferCreditsResult> {
    return {
      transfer_ref: `omni_tx_${randomUUID().slice(0, 8)}`,
      minutes_credited: input.minutes,
    };
  }

  async setChildConcurrencyLimit(_input: SetConcurrencyLimitInput): Promise<void> {
    // No-op in mock mode
  }
}
