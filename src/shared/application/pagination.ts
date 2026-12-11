export const DEFAULT_PAGE_LIMIT = 20;
export const MIN_PAGE_LIMIT = 1;
export const MAX_PAGE_LIMIT = 100;

export interface CursorPageRequest {
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}

export interface CursorPageInfo {
  readonly nextCursor: string | null;
  readonly hasNextPage: boolean;
}

export interface CursorPageResponse<T> {
  readonly data: readonly T[];
  readonly pageInfo: CursorPageInfo;
}

export function normalizePageLimit(limit?: number): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return DEFAULT_PAGE_LIMIT;
  }

  const truncated = Math.trunc(limit);
  if (truncated < MIN_PAGE_LIMIT) {
    return MIN_PAGE_LIMIT;
  }
  if (truncated > MAX_PAGE_LIMIT) {
    return MAX_PAGE_LIMIT;
  }
  return truncated;
}
