/** Public map and directory only list chiropractors after manual license approval. */
export const PUBLIC_DIRECTORY_LICENSE_STATUS = 'approved' as const;

export function isListedOnPublicMap(status: string | null | undefined): boolean {
  return status === PUBLIC_DIRECTORY_LICENSE_STATUS;
}
