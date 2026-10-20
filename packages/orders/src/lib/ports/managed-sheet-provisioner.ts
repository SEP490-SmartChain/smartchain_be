export interface ManagedSheetResult {
  spreadsheetId: string;
  sheetId: string;
  name: string;
}
export interface ManagedSheetRequest {
  connectionId: string;
  /** Stable generation identity; a new generation preserves the previous document. */
  documentKey?: string;
  ownerEmail: string;
  templateBase64: string;
  channelKey: string;
}
/** Integration edge: owns Google file creation, sharing and the scoped n8n workflow. */
export abstract class ManagedSheetProvisioner {
  abstract available(): boolean;
  abstract provision(request: ManagedSheetRequest): Promise<ManagedSheetResult>;
}
