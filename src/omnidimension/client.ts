import { randomInt } from 'node:crypto';
import type {
  CreateChildUserInput,
  CreateChildUserResult,
  OmniDimensionClient,
  SetConcurrencyLimitInput,
  TransferCreditsInput,
  TransferCreditsResult,
} from './types.js';

const DASHBOARD_MENU_FLAGS = [
  'is_bots_menu_access',
  'is_leads_access',
  'is_voice_cloning_access',
  'is_workflow_access',
  'is_asr_evaluation_menu_access',
  'is_train_with_call_recording_menu_access',
  'is_call_logs_menu_access',
  'is_call_simulation_menu_access',
  'is_omni_crm_access',
  'access_to_monitor_live_call',
  'is_whatsapp_flow_enabled',
  'is_billing_menu_access',
  'is_knowledge_base_access',
  'is_integration_access',
  'is_phone_number_access',
  'is_bulk_call_access',
  'is_analytics_access',
] as const;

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
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`OmniDimension API ${method} ${path} failed (${res.status}): ${text}`);
    }

    if (res.status === 204) {
      return undefined as T;
    }

    const json = (await res.json()) as { success?: boolean };
    if (json.success === false) {
      throw new Error(`OmniDimension API ${method} ${path} failed: ${JSON.stringify(json)}`);
    }
    return json as T;
  }

  async createChildUser(input: CreateChildUserInput): Promise<CreateChildUserResult> {
    return this.request<CreateChildUserResult>('/reseller/users/add', 'POST', input);
  }

  async disableDashboardMenus(userId: number): Promise<void> {
    await this.request<void>('/reseller/users/access-control', 'POST', {
      user_id: userId,
      dashboard_menu_access: Object.fromEntries(DASHBOARD_MENU_FLAGS.map((flag) => [flag, false])),
    });
  }

  async transferCredits(input: TransferCreditsInput): Promise<TransferCreditsResult> {
    return this.request<TransferCreditsResult>('/reseller/credits/transfer', 'POST', input);
  }

  async setChildConcurrencyLimit(input: SetConcurrencyLimitInput): Promise<void> {
    await this.request<void>('/reseller/concurrency', 'POST', input);
  }
}

const mockId = () => randomInt(1, 2 ** 31 - 1);

export class MockOmniDimensionClient implements OmniDimensionClient {
  async createChildUser(_input: CreateChildUserInput): Promise<CreateChildUserResult> {
    return {
      user_id: mockId(),
      organization_id: mockId(),
    };
  }

  async disableDashboardMenus(_userId: number): Promise<void> {
    // No-op in mock mode
  }

  async transferCredits(input: TransferCreditsInput): Promise<TransferCreditsResult> {
    return {
      new_from_balance: 0,
      new_to_balance: input.minutes,
    };
  }

  async setChildConcurrencyLimit(_input: SetConcurrencyLimitInput): Promise<void> {
    // No-op in mock mode
  }
}
