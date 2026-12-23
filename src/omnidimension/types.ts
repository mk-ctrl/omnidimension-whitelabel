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
  transfer_ref: string | null;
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

export interface CatalogVoice {
  catalogId: string | null;
  name: string;
  displayName: string;
  provider: string;
  tags: string[];
}

export interface KnowledgeFile {
  id: string;
  name: string;
  sizeBytes: number;
  mimeType: string;
  status: string;
  uploadedAt: string | null;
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
  knowledgeFileIds: string[];
}

export interface TestCallResult {
  status: string;
  durationSeconds: number | null;
  transcript: { speaker: 'caller' | 'agent'; text: string }[];
}

export type NumberRegion = 'IN' | 'US';

export interface NumberSearch {
  region: NumberRegion;
  carrier: string;
  pattern?: string;
  page: number;
  pageSize: number;
}

export interface AvailableNumber {
  phoneNumber: string;
  monthlyRentalUsd: number;
  validityDays: number;
  kycRequired: boolean;
}

export interface NumberPurchase {
  region: NumberRegion;
  carrier: string;
  phoneNumber: string;
}

export interface NumberPurchaseResult {
  orderId: string;
  phoneNumber: string;
  amountUsd: number;
}

export interface OwnedNumber {
  id: string;
  name: string;
  phoneNumber: string;
  region: string | null;
  agentId: string | null;
  source: string | null;
  expiresAt: string | null;
}

export interface VerificationStatus {
  region: NumberRegion;
  carrier: string;
  label: string;
  required: boolean;
  canPurchase: boolean;
  status: string;
  nextStep: string | null;
  reviewStatus: string | null;
}

export interface VerificationStep {
  step: string;
  method: 'submit' | 'otp' | 'redirect' | 'upload';
  required: string[];
  optional: string[];
  choices?: Record<string, unknown>;
  patterns?: Record<string, unknown>;
  requiredIf?: Record<string, unknown>;
  cooldown?: number | boolean;
  document?: Record<string, unknown>;
}

export interface VerificationStepResult {
  success: boolean;
  status: string;
  nextStep: string | null;
  redirectUrl: string | null;
  pollStep: string | null;
  preview: Record<string, unknown> | null;
}

export interface CallSummary {
  id: string;
  agentName: string;
  status: string;
  direction: string | null;
  fromNumber: string | null;
  toNumber: string | null;
  startedAt: string | null;
  durationSeconds: number | null;
}

export interface CallDetail extends CallSummary {
  transcript: TestCallResult['transcript'];
  sentiment: string | null;
}

export interface CampaignInput {
  name: string;
  agentId: string;
  numberId: string;
  concurrency: number;
  contacts: { phoneNumber: string; variables: Record<string, string | number | boolean> }[];
}

export interface Campaign {
  id: string;
  name: string;
  agentId: string;
  status: string;
  concurrency: number;
  totalCalls: number;
  completedCalls: number;
}

export type CampaignAction = 'start' | 'pause' | 'resume';

export interface CampaignProgress {
  status: string;
  totalContacts: number;
  queued: number;
  inProgress: number;
  completed: number;
  failed: number;
  busy: number;
  noAnswer: number;
}

export interface CampaignContactResult {
  id: string;
  phoneNumber: string;
  fromNumber: string | null;
  status: string;
  interactionStatus: string | null;
  dispatchedAt: string | null;
  retryAttempt: number;
  callId: string | null;
  durationSeconds: number | null;
}

export type UsagePeriod = { month?: string; dateFrom?: string; dateTo?: string };

export interface OrganizationUsage {
  dateFrom: string;
  dateTo: string;
  timezone: string;
  currency: 'USD';
  balanceUsd: number | null;
  calls: number;
  voiceMinutes: number | null;
  telephonyMinutes: number | null;
  totalSpendUsd: number | null;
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
  listPhoneNumbers(account: AgentAccount, page: number, pageSize: number): Promise<OwnedNumber[]>;
  searchPhoneNumbers(account: AgentAccount, search: NumberSearch): Promise<{ numbers: AvailableNumber[]; total: number }>;
  purchasePhoneNumber(account: AgentAccount, purchase: NumberPurchase, idempotencyKey: string): Promise<NumberPurchaseResult>;
  attachPhoneNumber(account: AgentAccount, numberId: string, agentId: string): Promise<void>;
  detachPhoneNumber(account: AgentAccount, numberId: string): Promise<void>;
  releasePhoneNumber(account: AgentAccount, numberId: string): Promise<void>;
  getVerificationStatus(account: AgentAccount): Promise<VerificationStatus[]>;
  getVerificationRequirements(region: NumberRegion, carrier: string): Promise<VerificationStep[]>;
  submitVerificationStep(account: AgentAccount, region: NumberRegion, carrier: string, step: string, fields: Record<string, string>): Promise<VerificationStepResult>;
  uploadVerificationDocument(account: AgentAccount, region: NumberRegion, carrier: string, step: string, document: Blob, filename: string): Promise<VerificationStepResult>;
  listCallHistory(account: AgentAccount, page: number, pageSize: number, agentId?: string): Promise<{ calls: CallSummary[]; total: number }>;
  getCallHistoryDetail(account: AgentAccount, callId: string): Promise<CallDetail | null>;
  createCampaign(account: AgentAccount, input: CampaignInput): Promise<{ id: string; status: string }>;
  listCampaigns(account: AgentAccount, page: number, pageSize: number): Promise<{ campaigns: Campaign[]; total: number }>;
  getCampaign(account: AgentAccount, id: string): Promise<Campaign | null>;
  changeCampaign(account: AgentAccount, id: string, action: CampaignAction): Promise<string>;
  getCampaignProgress(account: AgentAccount, id: string): Promise<CampaignProgress>;
  listCampaignContacts(account: AgentAccount, id: string, pageSize: number, cursor?: string): Promise<{ contacts: CampaignContactResult[]; nextCursor: string | null }>;
  getOrganizationUsage(account: AgentAccount, period: UsagePeriod): Promise<OrganizationUsage>;
  listCatalogVoices(page: number, pageSize: number, provider?: string): Promise<{ voices: CatalogVoice[]; total: number }>;
  listKnowledgeFiles(account: AgentAccount): Promise<KnowledgeFile[]>;
  uploadKnowledgeFile(account: AgentAccount, filename: string, content: Buffer): Promise<KnowledgeFile>;
  changeKnowledgeAttachment(account: AgentAccount, agentId: string, fileId: string, action: 'attach' | 'detach', whenToUse?: string): Promise<void>;
  deleteKnowledgeFile(account: AgentAccount, fileId: string): Promise<void>;
}
