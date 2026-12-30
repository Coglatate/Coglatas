export interface ItemsResponseDto<T> {
  readonly items?: readonly T[];
}

export interface PageNumberResponseDto<T> extends ItemsResponseDto<T> {
  readonly page?: unknown;
  readonly pageSize?: unknown;
  readonly totalCount?: unknown;
  readonly hasMore?: unknown;
}
