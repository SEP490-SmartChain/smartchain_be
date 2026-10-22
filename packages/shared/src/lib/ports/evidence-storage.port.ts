/** Object storage only; receipt ownership and live assignment stay with inbound. */
export interface EvidenceObject {
  readonly objectKey: string;
  readonly contentType:
    | 'image/jpeg'
    | 'image/png'
    | 'image/webp'
    | 'video/mp4'
    | 'video/webm';
  readonly fileSizeBytes: number;
  readonly sha256: string;
}

export interface EvidenceUploadUrl {
  readonly method: 'PUT';
  readonly uploadUrl: string;
  readonly expiresInSeconds: number;
  readonly headers: Readonly<Record<string, string>>;
}

export abstract class EvidenceStorage {
  /** Server-only bounded bytes for optional packaging OCR; never signs a URL.
   * Caller must authorize the current receipt/line/evidence before and after I/O.
   */
  readVerifiedImage?(
    input: EvidenceObject,
    maximumBytes: number,
  ): Promise<Uint8Array>;
  /** The signature binds the checksum, so a still-valid URL cannot change evidence. */
  abstract signUpload(input: EvidenceObject): Promise<EvidenceUploadUrl>;
  /** Verify stored bytes, type and size before the caller records confirmation. */
  abstract verify(input: EvidenceObject): Promise<void>;
  abstract signDownload(objectKey: string): Promise<{
    readonly downloadUrl: string;
    readonly expiresInSeconds: number;
  }>;
  /** Optional during rolling deployments; idempotently remove a private object when supported. */
  deleteObject?(objectKey: string): Promise<void>;
}
