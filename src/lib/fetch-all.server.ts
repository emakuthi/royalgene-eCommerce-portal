import 'server-only';

/**
 * Every row of a query, a page at a time. PostgREST stops at its max-rows
 * setting (1000 here), so a plain select of a year of sales silently drops the
 * rest. `page` builds the query for one range; give it a stable order (by id)
 * so pages don't overlap or skip.
 */
export async function fetchAllRows<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  pageSize = 1000,
): Promise<{ data: T[]; error: { message: string } | null }> {
  const rows: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await page(from, from + pageSize - 1);
    if (error) return { data: rows, error };
    rows.push(...(data ?? []));
    if (!data || data.length < pageSize) return { data: rows, error: null };
  }
}
