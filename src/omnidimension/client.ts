import { randomUUID } from 'node:crypto';
import type {
  CreateChildUserInput,
  CreateChildUserResult,
  OmniDimensionClient,
  SetConcurrencyLimitInput,
  TransferCreditsInput,
  TransferCreditsResult,
} from './types.js';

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

    return (await res.json()) as T;
  }

  async createChildUser(input: CreateChildUserInput): Promise<CreateChildUserResult> {
    return this.request<CreateChildUserResult>('/reseller/users/add', 'POST', input);
  }

  async disableDashboardMenus(userId: string): Promise<void> {
    await this.request<void>('/reseller/access-control', 'POST', {
      user_id: userId,
      disable_all_menus: true,
    });
  }

  async transferCredits(input: TransferCreditsInput): Promise<TransferCreditsResult> {
    return this.request<TransferCreditsResult>('/reseller/credits/transfer', 'POST', input);
  }

  async setChildConcurrencyLimit(input: SetConcurrencyLimitInput): Promise<void> {
    await this.request<void>('/reseller/users/concurrency', 'POST', input);
  }
}

export class MockOmniDimensionClient implements OmniDimensionClient {
  async createChildUser(_input: CreateChildUserInput): Promise<CreateChildUserResult> {
    return {
      user_id: `omni_usr_${randomUUID().slice(0, 8)}`,
      organization_id: `omni_org_${randomUUID().slice(0, 8)}`,
    };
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
