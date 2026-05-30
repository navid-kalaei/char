/**
 * Request and response types for the `/api/nanogpt` endpoints (nanogpt.js).
 * Declaration-only.
 */

/** POST `/api/nanogpt/credits` response. */
export interface NanoGptCreditsResponse {
    usd_balance: number;
    nano_balance: number;
    subscription?: {
        active: boolean;
        state: string;
        allowOverage: boolean;
        period: Record<string, any>;
        limits: Record<string, any>;
        weekly_tokens: Record<string, any>;
        daily_tokens: Record<string, any>;
        daily_images: Record<string, any>;
    };
}

/** POST `/api/nanogpt/models/providers` */
export interface NanoGptModelProvidersRequest {
    model: string;
}

/** POST `/api/nanogpt/models/providers` response. */
export interface NanoGptModelProvidersResponse {
    supportsProviderSelection: boolean;
    providers: string[];
}
