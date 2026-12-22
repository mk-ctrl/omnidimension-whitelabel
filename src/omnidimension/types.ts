export interface CreateChildUserInput {
  name: string;
  email: string;
  phone?: string;
  password: string;
  cost_per_min: number;
  concurrent_call_limit: number;
  user_currency: 'INR' | 'USD';
  telephony_markup_percent?: number;
  welcome_minutes_to_credit?: number;
}

export interface CreateChildUserResult {
  user_id: string;
  organization_id: string;
}

export interface TransferCreditsInput {
  to_organization_id: string;
  minutes: number;
  cost_per_min: number;
}

export interface TransferCreditsResult {
  transfer_ref: string;
  minutes_credited: number;
}

export interface SetConcurrencyLimitInput {
  organization_id: string;
  concurrent_call_limit: number;
}

export interface AgentAccount {
  userId: string;
  organizationId: string;
}

export interface AgentInstruction {
  title: string;
  body: string;
  enabled: boolean;
}

export interface AgentVoice {
  provider: string;
  voiceId: string;
  speechSpeed?: number;
}

export interface AgentSettings {
  name: string;
  instructions: AgentInstruction[];
  welcomeMessage?: string;
  languages?: string[];
  voice?: AgentVoice;
  callType?: 'incoming' | 'outgoing';
}

export interface AgentSummary {
  id: string;
  name: string;
  status: string;
}

export interface AgentDetail extends AgentSummary {
  instructions: AgentInstruction[];
  welcomeMessage: string;
  languages: string[];
  voice: AgentVoice | null;
  callType: 'incoming' | 'outgoing' | null;
}

export interface TestCallResult {
  status: string;
  durationSeconds: number | null;
  transcript: { speaker: 'caller' | 'agent'; text: string }[];
}

export interface OmniDimensionClient {
  findChildUserByEmail(email: string): Promise<CreateChildUserResult | null>;
  createChildUser(input: CreateChildUserInput): Promise<CreateChildUserResult>;
  disableDashboardMenus(userId: string): Promise<void>;
  transferCredits(input: TransferCreditsInput): Promise<TransferCreditsResult>;
  setChildConcurrencyLimit(input: SetConcurrencyLimitInput): Promise<void>;
  createAgent(account: AgentAccount, settings: AgentSettings, idempotencyKey: string): Promise<AgentSummary>;
  listAgents(account: AgentAccount, page: number, pageSize: number): Promise<{ agents: AgentSummary[]; total: number }>;
  getAgent(account: AgentAccount, agentId: string): Promise<AgentDetail | null>;
  updateAgent(account: AgentAccount, agentId: string, settings: Partial<AgentSettings>): Promise<AgentSummary>;
  deleteAgent(account: AgentAccount, agentId: string): Promise<void>;
  dispatchTestCall(account: AgentAccount, agentId: string, phoneNumber: string, testCallId: string): Promise<string>;
  getTestCallResult(account: AgentAccount, agentId: string, requestId: string): Promise<TestCallResult | null>;
}
