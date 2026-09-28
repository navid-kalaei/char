export function totp(secretB32: string, opts?: { digits?: number; period?: number; t?: number }): string;
export function parseTotpUri(uri: string): { secret: string | null; digits: number; period: number };
