import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { agentDetailSchema, agentListSchema, agentMutationSchema, agentRequest, callHistorySchema, callLogListSchema, dispatchSchema, mapAgentDetail, mapCallDetail, mapCallResult, mapCallSummary, numericId } from './agent-contracts.js';
import { mapOwnedNumber, mapVerification, numberAttachmentSchema, numberPurchaseSchema, numberSearchSchema, ownedNumbersSchema, verificationStatusSchema } from './number-contracts.js';
import { campaignActionSchema, campaignContactsSchema, campaignCreateSchema, campaignDetailSchema, campaignListSchema, campaignProgressSchema, mapCampaign } from './campaign-contracts.js';
import { mapUsage, usageSchema } from './usage-contracts.js';
import { mapVerificationStep, mapVerificationStepResult, verificationRequirementsSchema, verificationStepResultSchema } from './verification-contracts.js';
import { knowledgeActionSchema, knowledgeListSchema, knowledgeUploadSchema, mapKnowledgeFile, voiceCatalogSchema } from './knowledge-contracts.js';
import type {
  AgentAccount,
  AgentDetail,
  AgentSettings,
  AgentSummary,
  CallDetail,
  Campaign,
  CampaignAction,
  CampaignInput,
  CampaignContactResult,
  OrganizationUsage,
  UsagePeriod,
  CreateChildUserInput,
  CreateChildUserResult,
  OmniDimensionClient,
  SetConcurrencyLimitInput,
  TransferCreditsInput,
  TransferCreditsResult,
  TestCallResult,
  NumberPurchase,
  NumberRegion,
  NumberPurchaseResult,
  NumberSearch,
  OwnedNumber,
  VerificationStep,
  VerificationStepResult,
  KnowledgeFile,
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
    const multipart = body instanceof FormData;
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        ...(multipart ? {} : { 'Content-Type': 'application/json' }),
        ...extraHeaders,
      },
      body: multipart ? body : body !== undefined ? JSON.stringify(body) : undefined,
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
    const response = z.object({ success: z.literal(true), transfer_ref: z.string().optional() }).parse(await this.request('/reseller/credits/transfer', 'POST', {
      to_organization_id: numericId(input.to_organization_id), minutes: input.minutes, cost_per_min: input.cost_per_min,
    }));
    return { transfer_ref: response.transfer_ref ?? null, minutes_credited: input.minutes };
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

  async listPhoneNumbers(account: AgentAccount, page: number, pageSize: number) {
    const result = ownedNumbersSchema.parse(await this.request(
      `/phone_number/list?user_id=${numericId(account.userId)}&pageno=${page}&pagesize=${pageSize}`, 'GET',
    ));
    if (result.phone_numbers.some((number) => number.user_id !== account.userId)) throw new Error('Unexpected phone number ownership');
    return result.phone_numbers.map(mapOwnedNumber);
  }

  async searchPhoneNumbers(account: AgentAccount, search: NumberSearch) {
    const query = new URLSearchParams({ user_id: String(numericId(account.userId)), region: search.region, carrier: search.carrier,
      page: String(search.page), limit: String(search.pageSize) });
    if (search.pattern) query.set('pattern', search.pattern);
    const result = numberSearchSchema.parse(await this.request(`/phone_number/search?${query}`, 'GET'));
    if (result.region !== search.region || result.carrier !== search.carrier) throw new Error('Unexpected number search region or carrier');
    return { numbers: result.numbers.map((number) => ({ phoneNumber: number.phone_number, monthlyRentalUsd: number.monthly_rental_usd,
      validityDays: number.validity_days, kycRequired: number.kyc_required })), total: result.total };
  }

  async purchasePhoneNumber(account: AgentAccount, purchase: NumberPurchase, idempotencyKey: string): Promise<NumberPurchaseResult> {
    const result = numberPurchaseSchema.parse(await this.request('/phone_number/purchase', 'POST', {
      user_id: numericId(account.userId), region: purchase.region, carrier: purchase.carrier, phone_number: purchase.phoneNumber,
    }, { 'Idempotency-Key': idempotencyKey }));
    if (result.phone_number !== purchase.phoneNumber) throw new Error('Unexpected purchased phone number');
    return { orderId: result.order_id, phoneNumber: result.phone_number, amountUsd: result.amount };
  }

  async attachPhoneNumber(account: AgentAccount, numberId: string, agentId: string): Promise<void> {
    const result = numberAttachmentSchema.parse(await this.request('/phone_number/attach', 'POST', {
      user_id: numericId(account.userId), phone_number_id: numericId(numberId), agent_id: numericId(agentId),
    }));
    if (result.phone_number_id !== numberId) throw new Error('Unexpected attached number');
  }

  async detachPhoneNumber(account: AgentAccount, numberId: string): Promise<void> {
    const result = numberAttachmentSchema.parse(await this.request('/phone_number/detach', 'POST', {
      user_id: numericId(account.userId), phone_number_id: numericId(numberId),
    }));
    if (result.phone_number_id !== numberId) throw new Error('Unexpected detached number');
  }

  async releasePhoneNumber(account: AgentAccount, numberId: string): Promise<void> {
    const result = await this.request('/phone_number/release', 'POST', { user_id: numericId(account.userId), phone_number_id: numericId(numberId) });
    z.object({ success: z.literal(true) }).parse(result);
  }

  async getVerificationStatus(account: AgentAccount) {
    const result = verificationStatusSchema.parse(await this.request(`/reseller/kyc/status?user_id=${numericId(account.userId)}`, 'GET'));
    if (result.user_id !== account.userId) throw new Error('Unexpected verification account');
    return result.regions.map(mapVerification);
  }

  async getVerificationRequirements(region: NumberRegion, carrier: string) {
    const query = new URLSearchParams({ region, carrier });
    const result = verificationRequirementsSchema.parse(await this.request(`/reseller/kyc/requirements?${query}`, 'GET'));
    if (result.region !== region) throw new Error('Unexpected verification region');
    return result.steps.map(mapVerificationStep);
  }

  async submitVerificationStep(account: AgentAccount, region: NumberRegion, carrier: string, step: string, fields: Record<string, string>) {
    const result = verificationStepResultSchema.parse(await this.request(`/reseller/kyc/steps/${encodeURIComponent(step)}`, 'POST', {
      ...fields, user_id: numericId(account.userId), region, carrier,
    }));
    return mapVerificationStepResult(result);
  }

  async uploadVerificationDocument(account: AgentAccount, region: NumberRegion, carrier: string, step: string, document: Blob, filename: string) {
    const body = new FormData();
    body.set('user_id', String(numericId(account.userId)));
    body.set('region', region);
    body.set('carrier', carrier);
    body.set('document', document, filename);
    const result = verificationStepResultSchema.parse(await this.request(`/reseller/kyc/steps/${encodeURIComponent(step)}`, 'POST', body));
    return mapVerificationStepResult(result);
  }

  async listCallHistory(account: AgentAccount, page: number, pageSize: number, agentId?: string) {
    const filter = agentId ? `&agentid=${numericId(agentId)}` : '';
    const result = callHistorySchema.parse(await this.request(
      `/calls/logs?user_id=${numericId(account.userId)}&pageno=${page}&pagesize=${pageSize}${filter}`, 'GET',
    ));
    return { calls: result.call_log_data.map(mapCallSummary), total: result.total_records };
  }

  async getCallHistoryDetail(account: AgentAccount, callId: string): Promise<CallDetail | null> {
    try {
      const result = callHistorySchema.parse(await this.request(`/calls/logs/${numericId(callId)}?user_id=${numericId(account.userId)}`, 'GET'));
      const log = result.call_log_data.find((entry) => entry.id === callId);
      return log ? mapCallDetail(log) : null;
    } catch (error) {
      if (error instanceof ProviderRequestError && error.status === 404) return null;
      throw error;
    }
  }

  async createCampaign(account: AgentAccount, input: CampaignInput) {
    const result = campaignCreateSchema.parse(await this.request('/calls/bulk_call/create', 'POST', {
      user_id: numericId(account.userId), name: input.name, bot_id: numericId(input.agentId), phone_number_id: input.numberId,
      concurrent_call_limit: input.concurrency, save_as_draft: true,
      contact_list: input.contacts.map((contact) => ({ ...contact.variables, phone_number: contact.phoneNumber })),
    }));
    if (result.current_status !== 'draft') throw new Error('Unexpected campaign creation status');
    return { id: result.id, status: result.current_status };
  }

  async listCampaigns(account: AgentAccount, page: number, pageSize: number) {
    const result = campaignListSchema.parse(await this.request(
      `/calls/bulk_call?user_id=${numericId(account.userId)}&pageno=${page}&pagesize=${pageSize}`, 'GET',
    ));
    if (result.records.some((campaign) => campaign.user_id !== account.userId)) throw new Error('Unexpected campaign ownership');
    return { campaigns: result.records.map(mapCampaign), total: result.total_records };
  }

  async getCampaign(account: AgentAccount, id: string) {
    try {
      const { details } = campaignDetailSchema.parse(await this.request(
        `/calls/bulk_call/${numericId(id)}?user_id=${numericId(account.userId)}`, 'GET',
      ));
      return details.id === id && details.user_id === account.userId ? mapCampaign(details) : null;
    } catch (error) {
      if (error instanceof ProviderRequestError && error.status === 404) return null;
      throw error;
    }
  }

  async changeCampaign(account: AgentAccount, id: string, action: CampaignAction) {
    const path = `/calls/bulk_call/${numericId(id)}`;
    const user_id = numericId(account.userId);
    const response = action === 'start'
      ? await this.request(`${path}/start`, 'POST', { user_id })
      : await this.request(path, 'PUT', { user_id, action });
    return campaignActionSchema.parse(response).current_status;
  }

  async getCampaignProgress(account: AgentAccount, id: string) {
    const result = campaignProgressSchema.parse(await this.request(
      `/bulk-call/${numericId(id)}/live-status?user_id=${numericId(account.userId)}`, 'GET',
    ));
    if (result.bulk_call_id !== id) throw new Error('Unexpected campaign identifier');
    const summary = result.summary;
    return { status: result.campaign_status, totalContacts: summary.total_contacts, queued: summary.queued,
      inProgress: summary.in_progress, completed: summary.completed, failed: summary.failed, busy: summary.busy, noAnswer: summary.no_answer };
  }

  async listCampaignContacts(account: AgentAccount, id: string, pageSize: number, cursor?: string) {
    const query = new URLSearchParams({ user_id: String(numericId(account.userId)), pagesize: String(pageSize) });
    if (cursor) query.set('cursor', cursor);
    const result = campaignContactsSchema.parse(await this.request(`/calls/bulk_call/${numericId(id)}/lines?${query}`, 'GET'));
    if (result.bulk_call_id !== id) throw new Error('Unexpected campaign identifier');
    if (result.has_more !== (result.next_cursor !== null)) throw new Error('Inconsistent campaign cursor');
    return { contacts: result.records.map((contact) => ({ id: contact.id, phoneNumber: contact.to_number,
      fromNumber: contact.from_number || null, status: contact.call_status, interactionStatus: contact.interaction_status || null,
      dispatchedAt: contact.dispatched_at || null, retryAttempt: contact.retry_attempt, callId: contact.call?.recording_id ?? null,
      durationSeconds: contact.call?.duration_seconds ?? null })), nextCursor: result.next_cursor };
  }

  async getOrganizationUsage(account: AgentAccount, period: UsagePeriod) {
    const query = new URLSearchParams();
    if (period.month) query.set('month', period.month);
    if (period.dateFrom && period.dateTo) { query.set('date_from', period.dateFrom); query.set('date_to', period.dateTo); }
    const result = usageSchema.parse(await this.request(`/reseller/usage/clients/${numericId(account.organizationId)}?${query}`, 'GET'));
    if (result.organization_id !== account.organizationId) throw new Error('Unexpected usage organization');
    return mapUsage(result);
  }

  async listCatalogVoices(page: number, pageSize: number, provider?: string) {
    const query = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
    if (provider) query.set('provider', provider);
    const result = voiceCatalogSchema.parse(await this.request(`/providers/voices?${query}`, 'GET'));
    return { voices: result.voices.map((voice) => ({ catalogId: voice.id ?? null, name: voice.name,
      displayName: voice.display_name ?? voice.name, provider: voice.service, tags: voice.tags ?? [] })), total: result.total };
  }

  async listKnowledgeFiles(account: AgentAccount) {
    const result = knowledgeListSchema.parse(await this.request(`/knowledge_base/list?user_id=${numericId(account.userId)}`, 'GET'));
    if (result.files.some((file) => file.user_id !== account.userId || file.organization_id !== account.organizationId)) throw new Error('Unexpected knowledge file ownership');
    return result.files.map(mapKnowledgeFile);
  }

  async uploadKnowledgeFile(account: AgentAccount, filename: string, content: Buffer) {
    const { file } = knowledgeUploadSchema.parse(await this.request('/knowledge_base/create', 'POST', { user_id: numericId(account.userId),
      filename, file: content.toString('base64') }));
    if (file.user_id !== account.userId || file.organization_id !== account.organizationId) throw new Error('Unexpected knowledge file ownership');
    return mapKnowledgeFile(file);
  }

  async changeKnowledgeAttachment(account: AgentAccount, agentId: string, fileId: string, action: 'attach' | 'detach', whenToUse?: string) {
    knowledgeActionSchema.parse(await this.request(`/knowledge_base/${action}`, 'POST', { user_id: numericId(account.userId),
      agent_id: numericId(agentId), file_ids: [numericId(fileId)], ...(action === 'attach' && whenToUse ? { when_to_use: whenToUse } : {}) }));
  }

  async deleteKnowledgeFile(account: AgentAccount, fileId: string) {
    knowledgeActionSchema.parse(await this.request('/knowledge_base/delete', 'POST', { user_id: numericId(account.userId), file_id: numericId(fileId) }));
  }
}

export class MockOmniDimensionClient implements OmniDimensionClient {
  private readonly children = new Map<string, CreateChildUserResult>();
  private readonly agents = new Map<string, { account: AgentAccount; detail: AgentDetail }>();
  private readonly agentRequests = new Map<string, { fingerprint: string; result: AgentSummary }>();
  private readonly calls = new Map<string, { account: AgentAccount; agentId: string; result: TestCallResult; detail: CallDetail }>();
  private readonly numbers = new Map<string, { account: AgentAccount; number: OwnedNumber }>();
  private readonly numberOrders = new Map<string, NumberPurchaseResult>();
  private readonly campaigns = new Map<string, { account: AgentAccount; campaign: Campaign; contacts: CampaignContactResult[] }>();
  private readonly verification = new Map<string, number>();
  private readonly knowledge = new Map<string, { account: AgentAccount; file: KnowledgeFile; agentIds: Set<string> }>();
  private nextKnowledgeId = 1;
  private nextCampaignId = 1;
  private nextAgentId = 1;
  private nextNumberId = 1;
  private nextCallId = 1;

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
      languages: settings.languages ?? ['English'], voice: settings.voice ?? null, callType: settings.callType ?? 'outgoing', knowledgeFileIds: [],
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
    const agent = this.ownsAgent(account, agentId);
    if (!agent) return null;
    const knowledgeFileIds = [...this.knowledge.values()].filter((entry) => this.ownedKnowledge(account, entry.file.id) && entry.agentIds.has(agentId)).map((entry) => entry.file.id);
    return { ...agent.detail, knowledgeFileIds };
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

  async dispatchTestCall(account: AgentAccount, agentId: string, phoneNumber: string, testCallId: string): Promise<string> {
    const agent = this.ownsAgent(account, agentId);
    if (!agent) throw new ProviderRequestError(404, 'Agent not found');
    const requestId = `mock_call_${testCallId}`;
    const result: TestCallResult = {
      status: 'completed', durationSeconds: 10,
      transcript: [{ speaker: 'agent', text: 'This is a simulated test call.' }],
    };
    this.calls.set(requestId, { account, agentId, result, detail: { id: String(this.nextCallId++), agentName: agent.detail.name,
      status: result.status, direction: 'outbound', fromNumber: null, toNumber: phoneNumber, startedAt: new Date().toISOString(),
      durationSeconds: result.durationSeconds, transcript: result.transcript, sentiment: null } });
    return requestId;
  }

  async getTestCallResult(account: AgentAccount, agentId: string, requestId: string): Promise<TestCallResult | null> {
    const call = this.calls.get(requestId);
    return call?.account.userId === account.userId && call.account.organizationId === account.organizationId && call.agentId === agentId
      ? call.result : null;
  }

  async listPhoneNumbers(account: AgentAccount, page: number, pageSize: number) {
    return [...this.numbers.values()].filter((entry) => entry.account.userId === account.userId && entry.account.organizationId === account.organizationId)
      .slice((page - 1) * pageSize, page * pageSize).map(({ number }) => ({ ...number }));
  }

  async searchPhoneNumbers(_account: AgentAccount, search: NumberSearch) {
    const source = search.region === 'US' ? ['+15550100101', '+15550100102'] : ['+911155500101', '+911155500102'];
    const available = source.filter((phoneNumber) => ![...this.numbers.values()].some((entry) => entry.number.phoneNumber === phoneNumber))
      .filter((phoneNumber) => !search.pattern || phoneNumber.includes(search.pattern));
    return { numbers: available.slice((search.page - 1) * search.pageSize, search.page * search.pageSize)
      .map((phoneNumber) => ({ phoneNumber, monthlyRentalUsd: 5, validityDays: 30, kycRequired: true })), total: available.length };
  }

  async purchasePhoneNumber(account: AgentAccount, purchase: NumberPurchase, idempotencyKey: string): Promise<NumberPurchaseResult> {
    const key = `${account.userId}:${idempotencyKey}`;
    const existing = this.numberOrders.get(key);
    if (existing) return existing;
    if (purchase.carrier === 'carrier-2-new' && !(await this.getVerificationStatus(account)).some((status) => status.carrier === purchase.carrier && status.canPurchase)) {
      throw new ProviderRequestError(409, 'Verification incomplete');
    }
    const available = await this.searchPhoneNumbers(account, { ...purchase, page: 1, pageSize: 150 });
    if (!available.numbers.some((number) => number.phoneNumber === purchase.phoneNumber) ||
        [...this.numbers.values()].some((entry) => entry.number.phoneNumber === purchase.phoneNumber)) throw new ProviderRequestError(409, 'Number unavailable');
    const numberId = String(this.nextNumberId++);
    this.numbers.set(numberId, { account, number: { id: numberId, name: purchase.phoneNumber, phoneNumber: purchase.phoneNumber,
      region: purchase.region, agentId: null, source: 'purchased', expiresAt: null } });
    const result = { orderId: numberId, phoneNumber: purchase.phoneNumber, amountUsd: 5 };
    this.numberOrders.set(key, result);
    return result;
  }

  private ownedPhoneNumber(account: AgentAccount, numberId: string) {
    const entry = this.numbers.get(numberId);
    if (entry?.account.userId !== account.userId || entry.account.organizationId !== account.organizationId) {
      throw new ProviderRequestError(404, 'Phone number not found');
    }
    return entry.number;
  }

  async attachPhoneNumber(account: AgentAccount, numberId: string, agentId: string): Promise<void> {
    const number = this.ownedPhoneNumber(account, numberId);
    if (!this.ownsAgent(account, agentId)) throw new ProviderRequestError(404, 'Agent not found');
    number.agentId = agentId;
  }

  async detachPhoneNumber(account: AgentAccount, numberId: string): Promise<void> {
    this.ownedPhoneNumber(account, numberId).agentId = null;
  }

  async releasePhoneNumber(account: AgentAccount, numberId: string): Promise<void> {
    this.ownedPhoneNumber(account, numberId);
    this.numbers.delete(numberId);
  }

  async getVerificationStatus(account: AgentAccount) {
    const next = this.verification.get(account.userId) ?? 0;
    const steps = await this.getVerificationRequirements('IN', 'carrier-2-new');
    return [...([['IN', 'carrier-1'], ['US', 'carrier-us']] as const).map(([region, carrier]) => ({ region, carrier, label: carrier,
      required: true, canPurchase: true, status: 'completed', nextStep: null, reviewStatus: null })),
      { region: 'IN' as const, carrier: 'carrier-2-new', label: 'carrier-2-new', required: true, canPurchase: next >= steps.length,
        status: next === 0 ? 'not_started' : next >= steps.length ? 'completed' : 'in_progress', nextStep: steps[next]?.step ?? null, reviewStatus: null }];
  }

  async getVerificationRequirements(region: NumberRegion, carrier: string): Promise<VerificationStep[]> {
    const entry = (step: string, method: VerificationStep['method'], required: string[]): VerificationStep => ({ step, method, required, optional: [] });
    if (region === 'IN' && carrier === 'carrier-2-new') return [entry('register', 'submit', ['name', 'email', 'phone', 'state', 'district', 'pincode']),
      entry('verify-pan', 'submit', ['pan', 'pan_holder_name']), entry('upload-pan', 'upload', []), entry('verify-aadhaar', 'redirect', ['return_url']),
      entry('aadhaar-status', 'submit', []), entry('upload-aadhaar', 'upload', []), entry('confirm', 'submit', [])];
    if (region === 'IN' && carrier === 'carrier-1' || region === 'US' && carrier === 'carrier-us') return [];
    throw new ProviderRequestError(404, 'Carrier not found');
  }

  private async advanceVerification(account: AgentAccount, region: NumberRegion, carrier: string, step: string): Promise<VerificationStepResult> {
    const steps = await this.getVerificationRequirements(region, carrier);
    const current = this.verification.get(account.userId) ?? 0;
    if (steps[current]?.step !== step) throw new ProviderRequestError(409, 'Invalid verification step');
    const next = current + 1;
    this.verification.set(account.userId, next);
    return { success: true, status: next === steps.length ? 'completed' : 'in_progress', nextStep: steps[next]?.step ?? null,
      redirectUrl: step === 'verify-aadhaar' ? 'https://example.test/mock-verification' : null,
      pollStep: step === 'verify-aadhaar' ? 'aadhaar-status' : null, preview: null };
  }

  async submitVerificationStep(account: AgentAccount, region: NumberRegion, carrier: string, step: string, _fields: Record<string, string>) {
    return this.advanceVerification(account, region, carrier, step);
  }

  async uploadVerificationDocument(account: AgentAccount, region: NumberRegion, carrier: string, step: string, _document: Blob, _filename: string) {
    return this.advanceVerification(account, region, carrier, step);
  }

  async listCallHistory(account: AgentAccount, page: number, pageSize: number, agentId?: string) {
    const calls = [...this.calls.values()].filter((call) => call.account.userId === account.userId && call.account.organizationId === account.organizationId
      && (!agentId || call.agentId === agentId)).reverse().map(({ detail: { transcript: _transcript, sentiment: _sentiment, ...summary } }) => summary);
    return { calls: calls.slice((page - 1) * pageSize, page * pageSize), total: calls.length };
  }

  async getCallHistoryDetail(account: AgentAccount, callId: string) {
    return [...this.calls.values()].find((call) => call.detail.id === callId && call.account.userId === account.userId
      && call.account.organizationId === account.organizationId)?.detail ?? null;
  }

  async createCampaign(account: AgentAccount, input: CampaignInput) {
    if (!this.ownsAgent(account, input.agentId)) throw new ProviderRequestError(404, 'Agent not found');
    const number = this.ownedPhoneNumber(account, input.numberId);
    if (number.agentId && number.agentId !== input.agentId) throw new ProviderRequestError(409, 'Number is assigned to another agent');
    const id = String(this.nextCampaignId++);
    this.campaigns.set(id, { account, campaign: { id, name: input.name, agentId: input.agentId, status: 'draft',
      concurrency: input.concurrency, totalCalls: input.contacts.length, completedCalls: 0 },
      contacts: input.contacts.map((contact, index) => ({ id: String(index + 1), phoneNumber: contact.phoneNumber, fromNumber: null,
        status: 'Pending', interactionStatus: null, dispatchedAt: null, retryAttempt: 0, callId: null, durationSeconds: null })) });
    return { id, status: 'draft' };
  }

  async listCampaigns(account: AgentAccount, page: number, pageSize: number) {
    const campaigns = [...this.campaigns.values()].filter((entry) => entry.account.userId === account.userId &&
      entry.account.organizationId === account.organizationId).map(({ campaign }) => ({ ...campaign }));
    return { campaigns: campaigns.slice((page - 1) * pageSize, page * pageSize), total: campaigns.length };
  }

  private ownedCampaign(account: AgentAccount, id: string) {
    const entry = this.campaigns.get(id);
    return entry?.account.userId === account.userId && entry.account.organizationId === account.organizationId ? entry.campaign : null;
  }

  async getCampaign(account: AgentAccount, id: string) {
    const campaign = this.ownedCampaign(account, id);
    return campaign ? { ...campaign } : null;
  }

  async changeCampaign(account: AgentAccount, id: string, action: CampaignAction) {
    const campaign = this.ownedCampaign(account, id);
    if (!campaign) throw new ProviderRequestError(404, 'Campaign not found');
    const expected = { start: 'draft', pause: 'in_progress', resume: 'paused' }[action];
    if (campaign.status !== expected) throw new ProviderRequestError(409, 'Invalid campaign transition');
    campaign.status = action === 'pause' ? 'paused' : 'in_progress';
    return campaign.status;
  }

  async getCampaignProgress(account: AgentAccount, id: string) {
    const campaign = this.ownedCampaign(account, id);
    if (!campaign) throw new ProviderRequestError(404, 'Campaign not found');
    return { status: campaign.status, totalContacts: campaign.totalCalls, queued: campaign.totalCalls,
      inProgress: 0, completed: 0, failed: 0, busy: 0, noAnswer: 0 };
  }

  async listCampaignContacts(account: AgentAccount, id: string, pageSize: number, cursor?: string) {
    if (!this.ownedCampaign(account, id)) throw new ProviderRequestError(404, 'Campaign not found');
    const contacts = this.campaigns.get(id)!.contacts;
    const offset = cursor ? Number(cursor) : 0;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > contacts.length) throw new ProviderRequestError(400, 'Invalid cursor');
    return { contacts: contacts.slice(offset, offset + pageSize), nextCursor: offset + pageSize < contacts.length ? String(offset + pageSize) : null };
  }

  async getOrganizationUsage(account: AgentAccount, period: UsagePeriod): Promise<OrganizationUsage> {
    const month = period.month ?? new Date().toISOString().slice(0, 7);
    const dateFrom = period.dateFrom ?? `${month}-01`;
    const [year, monthNumber] = month.split('-').map(Number);
    const dateTo = period.dateTo ?? new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
    const calls = [...this.calls.values()].filter((call) => call.account.userId === account.userId &&
      call.account.organizationId === account.organizationId && call.detail.startedAt &&
      call.detail.startedAt.slice(0, 10) >= dateFrom && call.detail.startedAt.slice(0, 10) <= dateTo);
    return { dateFrom, dateTo, timezone: 'UTC', currency: 'USD', balanceUsd: null, calls: calls.length,
      voiceMinutes: calls.reduce((total, call) => total + (call.detail.durationSeconds ?? 0), 0) / 60,
      telephonyMinutes: null, totalSpendUsd: null };
  }

  async listCatalogVoices(page: number, pageSize: number, provider?: string) {
    const voices = [{ catalogId: '1', name: 'mock-voice', displayName: 'Demo voice', provider: 'deepgram', tags: ['English'] }]
      .filter((voice) => !provider || voice.provider === provider);
    return { voices: voices.slice((page - 1) * pageSize, page * pageSize), total: voices.length };
  }

  private ownedKnowledge(account: AgentAccount, fileId: string) {
    const entry = this.knowledge.get(fileId);
    return entry?.account.userId === account.userId && entry.account.organizationId === account.organizationId ? entry : null;
  }

  async listKnowledgeFiles(account: AgentAccount) {
    return [...this.knowledge.values()].filter((entry) => this.ownedKnowledge(account, entry.file.id)).map(({ file }) => ({ ...file }));
  }

  async uploadKnowledgeFile(account: AgentAccount, filename: string, content: Buffer) {
    const id = String(this.nextKnowledgeId++);
    const file = { id, name: filename, sizeBytes: content.length, mimeType: 'application/pdf', status: 'uploaded', uploadedAt: new Date().toISOString() };
    this.knowledge.set(id, { account, file, agentIds: new Set() });
    return file;
  }

  async changeKnowledgeAttachment(account: AgentAccount, agentId: string, fileId: string, action: 'attach' | 'detach', _whenToUse?: string) {
    const entry = this.ownedKnowledge(account, fileId);
    if (!entry || !this.ownsAgent(account, agentId)) throw new ProviderRequestError(404, 'File or agent not found');
    if (action === 'attach') entry.agentIds.add(agentId);
    else entry.agentIds.delete(agentId);
  }

  async deleteKnowledgeFile(account: AgentAccount, fileId: string) {
    if (!this.ownedKnowledge(account, fileId)) throw new ProviderRequestError(404, 'Knowledge file not found');
    this.knowledge.delete(fileId);
  }
}
