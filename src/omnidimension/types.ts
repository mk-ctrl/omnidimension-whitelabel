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
  user_id: string;
  concurrent_call_limit: number;
}

export interface OmniDimensionClient {
  findChildUserByEmail(email: string): Promise<CreateChildUserResult | null>;
  createChildUser(input: CreateChildUserInput): Promise<CreateChildUserResult>;
  disableDashboardMenus(userId: string): Promise<void>;
  transferCredits(input: TransferCreditsInput): Promise<TransferCreditsResult>;
  setChildConcurrencyLimit(input: SetConcurrencyLimitInput): Promise<void>;
}
