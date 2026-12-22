import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { agentDetailSchema, agentListSchema, agentMutationSchema, agentRequest, callLogListSchema, dispatchSchema, mapAgentDetail, mapCallResult, numericId } from './agent-contracts.js';
import type {
  AgentAccount,
  AgentDetail,
  AgentSettings,
  AgentSummary,
  CreateChildUserInput,
  CreateChildUserResult,
  OmniDimensionClient,
  SetConcurrencyLimitInput,
  TransferCreditsInput,
  TransferCreditsResult,
  TestCallResult,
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

export class ProviderRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export class HttpOmniDimensionClient implements OmniDimensionClient {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
  ) {}

  private async request<T>(path: string, method: string, body?: unknown, extraHeaders?: Record<string, string>): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        ...extraHeaders,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });

    if (!res.ok) {
      throw new ProviderRequestError(res.status, `OmniDimension API ${method} ${path} failed (${res.status})`);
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
    const response = await this.request('/reseller/concurrency', 'POST', {
      child_organization_id: numericId(input.organization_id), new_limit: input.concurrent_call_limit,
    });
    z.object({ success: z.literal(true) }).parse(response);
  }

  async createAgent(account: AgentAccount, settings: AgentSettings, idempotencyKey: string): Promise<AgentSummary> {
    return agentMutationSchema.parse(await this.request('/agents/create', 'POST', {
      ...agentRequest(settings), user_id: numericId(account.userId),
    }, { 'Idempotency-Key': idempotencyKey }));
  }

  async listAgents(account: AgentAccount, page: number, pageSize: number) {
    const result = agentListSchema.parse(await this.request(
      `/agents?user_id=${numericId(account.userId)}&pageno=${page}&pagesize=${pageSize}`, 'GET',
    ));
    if (result.bots.some((agent) => agent.user_id !== account.userId)) throw new Error('Provider agent list has unexpected ownership');
    return {
      agents: result.bots.map((agent) => ({ id: agent.id, name: agent.name, status: agent.status_of_building_flow || 'unknown' })),
      total: result.total_records,
    };
  }

  async getAgent(account: AgentAccount, agentId: string): Promise<AgentDetail | null> {
    try {
      const data = agentDetailSchema.parse(await this.request(
        `/agents/${numericId(agentId)}?user_id=${numericId(account.userId)}`, 'GET',
      ));
      if (data.id !== agentId || data.organization_id !== account.organizationId) return null;
      return mapAgentDetail(data);
    } catch (error) {
      if (error instanceof ProviderRequestError && error.status === 404) return null;
      throw error;
    }
  }

  async updateAgent(account: AgentAccount, agentId: string, settings: Partial<AgentSettings>): Promise<AgentSummary> {
    const updated = agentMutationSchema.parse(await this.request(`/agents/${numericId(agentId)}`, 'PUT', {
      ...agentRequest(settings), user_id: numericId(account.userId),
    }));
    if (updated.id !== agentId) throw new Error('Unexpected updated agent identifier');
    return updated;
  }

  async deleteAgent(account: AgentAccount, agentId: string): Promise<void> {
    const response = await this.request(`/agents/${numericId(agentId)}?user_id=${numericId(account.userId)}`, 'DELETE');
    if (response !== undefined) z.object({ success: z.literal(true) }).parse(response);
  }

  async dispatchTestCall(account: AgentAccount, agentId: string, phoneNumber: string, testCallId: string): Promise<string> {
    const response = await this.request('/calls/dispatch', 'POST', {
      user_id: numericId(account.userId), agent_id: numericId(agentId), to_number: phoneNumber,
      metadata: { tringflow_test_call_id: testCallId },
    });
    return dispatchSchema.parse(response).requestId;
  }

  async getTestCallResult(account: AgentAccount, agentId: string, requestId: string): Promise<TestCallResult | null> {
    const result = callLogListSchema.parse(await this.request(
      `/calls/logs?user_id=${numericId(account.userId)}&agentid=${numericId(agentId)}&pageno=1&pagesize=150`, 'GET',
    ));
    const log = result.call_log_data.find((entry) => {
      const request = entry.call_request_id;
      return (typeof request === 'object' && request !== null ? request.id : request) === requestId;
    });
    return log ? mapCallResult(log) : null;
  }
}

export class MockOmniDimensionClient implements OmniDimensionClient {
  private readonly children = new Map<string, CreateChildUserResult>();
  private readonly agents = new Map<string, { account: AgentAccount; detail: AgentDetail }>();
  private readonly agentRequests = new Map<string, { fingerprint: string; result: AgentSummary }>();
  private readonly calls = new Map<string, { account: AgentAccount; agentId: string; result: TestCallResult }>();
  private nextAgentId = 1;

  private ownsAgent(account: AgentAccount, agentId: string) {
    const agent = this.agents.get(agentId);
    return agent?.account.userId === account.userId && agent.account.organizationId === account.organizationId ? agent : undefined;
  }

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

  async createAgent(account: AgentAccount, settings: AgentSettings, idempotencyKey: string): Promise<AgentSummary> {
    const key = `${account.userId}:${idempotencyKey}`;
    const fingerprint = JSON.stringify(settings);
    const previous = this.agentRequests.get(key);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new ProviderRequestError(409, 'Idempotency key already used');
      return previous.result;
    }

    const summary = { id: String(this.nextAgentId++), name: settings.name, status: 'Completed' };
    this.agents.set(summary.id, { account, detail: {
      ...summary, instructions: settings.instructions, welcomeMessage: settings.welcomeMessage ?? '',
      languages: settings.languages ?? ['English'], voice: settings.voice ?? null, callType: settings.callType ?? 'outgoing',
    } });
    this.agentRequests.set(key, { fingerprint, result: summary });
    return summary;
  }

  async listAgents(account: AgentAccount, page: number, pageSize: number) {
    const agents = [...this.agents.values()]
      .filter((agent) => agent.account.userId === account.userId && agent.account.organizationId === account.organizationId)
      .map(({ detail }) => ({ id: detail.id, name: detail.name, status: detail.status }));
    return { agents: agents.slice((page - 1) * pageSize, page * pageSize), total: agents.length };
  }

  async getAgent(account: AgentAccount, agentId: string): Promise<AgentDetail | null> {
    return this.ownsAgent(account, agentId)?.detail ?? null;
  }

  async updateAgent(account: AgentAccount, agentId: string, settings: Partial<AgentSettings>): Promise<AgentSummary> {
    const agent = this.ownsAgent(account, agentId);
    if (!agent) throw new ProviderRequestError(404, 'Agent not found');
    agent.detail = { ...agent.detail, ...settings };
    return { id: agent.detail.id, name: agent.detail.name, status: agent.detail.status };
  }

  async deleteAgent(account: AgentAccount, agentId: string): Promise<void> {
    if (!this.ownsAgent(account, agentId)) throw new ProviderRequestError(404, 'Agent not found');
    this.agents.delete(agentId);
  }

  async dispatchTestCall(account: AgentAccount, agentId: string, _phoneNumber: string, testCallId: string): Promise<string> {
    if (!this.ownsAgent(account, agentId)) throw new ProviderRequestError(404, 'Agent not found');
    const requestId = `mock_call_${testCallId}`;
    this.calls.set(requestId, { account, agentId, result: {
      status: 'completed', durationSeconds: 10,
      transcript: [{ speaker: 'agent', text: 'This is a simulated test call.' }],
    } });
    return requestId;
  }

  async getTestCallResult(account: AgentAccount, agentId: string, requestId: string): Promise<TestCallResult | null> {
    const call = this.calls.get(requestId);
    return call?.account.userId === account.userId && call.account.organizationId === account.organizationId && call.agentId === agentId
      ? call.result : null;
  }
}
