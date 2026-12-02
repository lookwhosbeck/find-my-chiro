import { supabase } from './supabase';
import { SUPABASE_AVATAR_BUCKET } from './avatar-storage';
import { profileImageRejection } from './profile-image';

export type UploadedProfileImage = { ok: true; url: string } | { ok: false; error: string };

function storageErrorMessage(error: { message?: string }): string {
  const msg = error.message || 'Upload failed';
  if (/row-level security|unauthorized|not allowed|403/i.test(msg)) {
    return 'You do not have permission to upload yet. Confirm your email, sign in again, and retry.';
  }
  if (/bucket/i.test(msg) && /not found/i.test(msg)) {
    return 'Photo storage is not set up. Contact Movyn support.';
  }
  if (/mime|content type|invalid/i.test(msg)) {
    return 'This file type was rejected. Use a JPEG or PNG.';
  }
  if (/size|too large|payload/i.test(msg)) {
    return 'Image must be under 5MB.';
  }
  return msg;
}

/**
 * Upload a profile image to Supabase Storage (see {@link SUPABASE_AVATAR_BUCKET}).
 * Path is `${userId}/...` so the existing avatar RLS policies apply.
 */
export async function uploadProfileImage(
  file: File,
  userId: string,
  namePrefix = 'avatar',
): Promise<UploadedProfileImage> {
  const rejected = profileImageRejection(file);
  if (rejected) return { ok: false, error: rejected };

  try {
    const fileExt = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
    const fileName = `${userId}/${namePrefix}-${Date.now()}.${fileExt}`;
    const contentType = file.type && file.type !== 'application/octet-stream' ? file.type : undefined;

    const { data, error } = await supabase.storage.from(SUPABASE_AVATAR_BUCKET).upload(fileName, file, {
      cacheControl: '3600',
      upsert: false,
      contentType,
    });

    if (error) {
      console.error(`Error uploading profile image (bucket: "${SUPABASE_AVATAR_BUCKET}"): `, error);
      return { ok: false, error: storageErrorMessage(error) };
    }

    const { data: urlData } = supabase.storage.from(SUPABASE_AVATAR_BUCKET).getPublicUrl(data.path);
    if (!urlData.publicUrl) return { ok: false, error: 'Upload finished but no public URL was returned.' };
    return { ok: true, url: urlData.publicUrl };
  } catch (error) {
    console.error('Error in uploadProfileImage:', error);
    const message = error instanceof Error ? error.message : 'Upload failed';
    return { ok: false, error: message };
  }
}

/**
 * Upload an avatar image to Supabase Storage.
 * @returns The public URL, or null if upload failed (prefer {@link uploadProfileImage} for the reason).
 */
export async function uploadAvatar(file: File, userId: string): Promise<string | null> {
  const result = await uploadProfileImage(file, userId, 'avatar');
  return result.ok ? result.url : null;
}

/**
 * Delete an avatar from Supabase Storage
 * @param userId - The user ID
 * @returns true if deletion was successful, false otherwise
 */
export async function deleteAvatar(userId: string): Promise<boolean> {
  try {
    // List all files in the user's folder
    const { data: files, error: listError } = await supabase.storage
      .from(SUPABASE_AVATAR_BUCKET)
      .list(userId);

    if (listError) {
      console.error('Error listing avatar files:', listError);
      return false;
    }

    // Delete all files in the user's folder
    if (files && files.length > 0) {
      const filePaths = files
        .filter((file) => !file.name.startsWith('family-'))
        .map((file) => `${userId}/${file.name}`);
      if (filePaths.length === 0) return true;
      const { error: deleteError } = await supabase.storage
        .from(SUPABASE_AVATAR_BUCKET)
        .remove(filePaths);

      if (deleteError) {
        console.error('Error deleting avatar files:', deleteError);
        return false;
      }
    }

    return true;
  } catch (error) {
    console.error('Error in deleteAvatar:', error);
    return false;
  }
}

/**
 * Update the avatar_url in the profiles table
 * @param userId - The user ID
 * @param avatarUrl - The URL of the avatar (or null to remove)
 */
export async function updateProfileAvatarUrl(userId: string, avatarUrl: string | null): Promise<boolean> {
  try {
    const { error } = await supabase
      .from('profiles')
      .update({ 
        avatar_url: avatarUrl,
        updated_at: new Date().toISOString()
      })
      .eq('id', userId);

    if (error) {
      console.error('Error updating profile avatar_url:', error);
      return false;
    }

    return true;
  } catch (error) {
    console.error('Error in updateProfileAvatarUrl:', error);
    return false;
  }
}
