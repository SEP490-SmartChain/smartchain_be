export interface SignUploadInput {
  readonly objectKey: string;
  readonly contentType: string;
}

export interface SignedUpload {
  readonly uploadUrl: string;
  readonly expiresInSeconds: number;
}

export abstract class UploadSigner {
  abstract signUpload(input: SignUploadInput): Promise<SignedUpload>;
}
