export const ORCA_ADMIN_SIGNING_ROLE = 'ORCA Admin';

export interface SigningDocument {
  readonly id: string;
  readonly name: string;
  readonly originDocumentId: string | null;
  readonly ownerEmail: string;
  readonly pageCount: number;
  readonly texts: Readonly<
    Record<string, { value: string; locked: boolean; renderedValue?: string }>
  >;
  readonly roleId: string;
  readonly roleName: string;
  /** Provider audit field_ids for the required signature fields, not template IDs. */
  readonly requiredSignatureFieldIds: readonly string[];
  readonly adminRole?: {
    id: string;
    requiredSignatureFieldIds: readonly string[];
  };
  readonly fieldNames: readonly string[];
  readonly invites: readonly {
    id: string;
    email: string;
    roleId: string;
    status: string;
  }[];
}
export interface SigningHistoryEvent {
  readonly id: string;
  readonly documentId: string;
  readonly event: string;
  readonly created: number;
  readonly email: string | null;
  readonly ip: string | null;
  readonly fieldId: string | null;
}

export abstract class SignNowPort {
  abstract adminSignerEmail(): string | undefined;
  abstract environment(): string;
  abstract isConfigured(): boolean;
  abstract getDocument(
    documentId: string,
    roleName: string,
    requiresAdmin?: boolean,
    staticTemplateId?: string,
  ): Promise<SigningDocument>;
  abstract copyTemplate(templateId: string, name: string): Promise<string>;
  abstract prefill(
    documentId: string,
    values: Readonly<Record<string, string>>,
    mode: string,
    roleName: string,
    requiresAdmin?: boolean,
    useStaticText?: boolean,
  ): Promise<void>;
  abstract createInvite(
    documentId: string,
    roleId: string,
    signerEmail: string,
    admin?: { roleId: string; email: string },
  ): Promise<string>;
  abstract signingLink(documentId: string, inviteId: string): Promise<string>;
  abstract download(
    documentId: string,
    withHistory: boolean,
    original?: boolean,
  ): Promise<Uint8Array>;
  abstract history(documentId: string): Promise<readonly SigningHistoryEvent[]>;
}
