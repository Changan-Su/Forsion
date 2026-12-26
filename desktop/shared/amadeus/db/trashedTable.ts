/** The id of a table in the trash. A file at the same old path may be another table, so only the id says which one it is. */
export async function trashedTable(name: string, read: () => Promise<string>): Promise<{ tableId?: string }> {
  if (!/\.db$/i.test(name)) return {}
  try {
    const id = (JSON.parse(await read()) as { tableId?: unknown } | null)?.tableId
    return typeof id === 'string' && id ? { tableId: id } : {}
  } catch { return {} }
}
