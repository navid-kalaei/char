export interface WipeFootprintOpts {
  emailLike?: string;
  ids?: string[];
  publicIds?: string[];
  cardIdLike?: string;
  lineageIdLike?: string;
  avatarHashPrefix?: string;
  keepUsers?: boolean;
}

export function wipeTestFootprint(
  pool: { query(sql: string, params?: unknown[]): Promise<unknown> },
  opts: WipeFootprintOpts,
): Promise<{ failures: string[] }>;
