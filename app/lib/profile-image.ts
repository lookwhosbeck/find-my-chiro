const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif']);
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/jpg']);

function extensionOf(name: string): string {
  const part = name.split('.').pop()?.toLowerCase() ?? '';
  return part;
}

/** Returns a user-facing reason, or null when the file can be uploaded. */
export function profileImageRejection(file: { name: string; type: string; size: number }): string | null {
  const type = file.type.toLowerCase().trim();
  const ext = extensionOf(file.name);
  if (type === 'image/heic' || type === 'image/heif' || ext === 'heic' || ext === 'heif') {
    return 'This photo is HEIC. Export it as a JPEG or PNG and try again.';
  }
  if (file.size > MAX_BYTES) {
    return 'Image must be under 5MB.';
  }
  const mimeOk = ALLOWED_MIME.has(type);
  const extOk = ALLOWED_EXT.has(ext);
  // Some mobile browsers leave type empty for camera JPEGs. Trust a known extension then.
  if (mimeOk || (type === '' && extOk) || (type === 'application/octet-stream' && extOk)) {
    return null;
  }
  return 'Use a JPEG or PNG photo.';
}
