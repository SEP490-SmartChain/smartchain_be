export const UPLOAD_PURPOSES = [
  'AVATAR',
  'WORKSPACE_LOGO',
  'RECONCILIATION',
] as const;
export type UploadPurpose = (typeof UPLOAD_PURPOSES)[number];

export const UPLOAD_CONTENT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/csv',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
] as const;
export type UploadContentType = (typeof UPLOAD_CONTENT_TYPES)[number];

export const AVATAR_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
export const WORKSPACE_LOGO_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
export const RECONCILIATION_UPLOAD_MAX_BYTES = 50 * 1024 * 1024;
export const UPLOAD_MAX_BYTES = RECONCILIATION_UPLOAD_MAX_BYTES;

export interface CreateUploadCommand {
  readonly tenantId: string | null;
  readonly actorUserId: string;
  readonly actorRoles: readonly string[];
  readonly purpose: UploadPurpose;
  readonly fileName: string;
  readonly contentType: UploadContentType;
  readonly fileSizeBytes: number;
}

export interface UploadResult {
  readonly method: 'PUT';
  readonly uploadUrl: string;
  readonly objectKey: string;
  readonly expiresInSeconds: number;
  readonly headers: Readonly<Record<'Content-Type', string>>;
}

export interface CreateWorkspaceLogoDownloadCommand {
  readonly tenantId: string | null;
  readonly actorRoles: readonly string[];
  readonly objectKey: string;
}

export interface WorkspaceLogoDownloadResult {
  readonly downloadUrl: string;
  readonly expiresInSeconds: number;
}

export interface CreateAvatarDownloadCommand {
  readonly tenantId: string | null;
  readonly objectKey: string;
}

export interface AvatarDownloadResult {
  readonly downloadUrl: string;
  readonly expiresInSeconds: number;
}
