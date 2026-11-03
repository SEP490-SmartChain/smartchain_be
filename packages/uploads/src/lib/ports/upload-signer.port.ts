export interface SignUploadInput {
  readonly objectKey: string;
  readonly contentType: string;
}

export interface SignedUpload {
  readonly uploadUrl: string;
  readonly expiresInSeconds: number;
}

export interface SignedDownload {
  readonly downloadUrl: string;
  readonly expiresInSeconds: number;
}

export abstract class UploadSigner {
  abstract signUpload(input: SignUploadInput): Promise<SignedUpload>;
  abstract signDownload(objectKey: string): Promise<SignedDownload>;
}
