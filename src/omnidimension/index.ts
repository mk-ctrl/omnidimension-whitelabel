import type { AppConfig } from '../config.js';
import { HttpOmniDimensionClient, MockOmniDimensionClient } from './client.js';
import type { OmniDimensionClient } from './types.js';

export type { OmniDimensionClient } from './types.js';

export function createOmniDimensionClient(config: AppConfig): OmniDimensionClient {
  if (config.OMNIDIMENSION_MOCK || !config.OMNIDIMENSION_API_KEY) {
    return new MockOmniDimensionClient();
  }
  return new HttpOmniDimensionClient(config.OMNIDIMENSION_BASE_URL, config.OMNIDIMENSION_API_KEY);
}
