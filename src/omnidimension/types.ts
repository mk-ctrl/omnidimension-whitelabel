export interface CreateChildUserInput {
  name: string;
  email: string;
  phone: string;
  password: string;
  cost_per_min: number;
  concurrent_call_limit: number;
  user_currency: 'INR' | 'USD';
  telephony_markup_percent?: number;
  welcome_minutes_to_credit?: number;
  expiry_date?: string;
}

export interface CreateChildUserResult {
  user_id: number;
  organization_id: number;
}

export interface TransferCreditsInput {
  to_organization_id: number;
  minutes: number;
  cost_per_min: number;
}

export interface TransferCreditsResult {
  new_from_balance: number;
  new_to_balance: number;
}

export interface SetConcurrencyLimitInput {
  child_organization_id: number;
  new_limit: number;
}

export interface OmniDimensionClient {
  createChildUser(input: CreateChildUserInput): Promise<CreateChildUserResult>;
  disableDashboardMenus(userId: number): Promise<void>;
  transferCredits(input: TransferCreditsInput): Promise<TransferCreditsResult>;
  setChildConcurrencyLimit(input: SetConcurrencyLimitInput): Promise<void>;
}
