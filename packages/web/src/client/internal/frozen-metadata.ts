/**
 * Copies and freezes metadata, including nested metadata such as the entries of a multi-provider.
 * Hooks get the copy, so they can't change the metadata of the client or the provider.
 * @param {object} metadata the metadata to copy
 * @returns {object} the frozen copy
 */
export function frozenMetadata<T extends object>(metadata: T): T {
  const copy = { ...metadata } as Record<string, unknown>;
  if ('name' in metadata) {
    // a class can define the name as a getter, the spread leaves that out
    copy['name'] = metadata.name;
  }
  for (const [key, value] of Object.entries(copy)) {
    if (typeof value === 'object' && value !== null) {
      copy[key] = frozenMetadata(value);
    }
  }
  return Object.freeze(copy) as T;
}
