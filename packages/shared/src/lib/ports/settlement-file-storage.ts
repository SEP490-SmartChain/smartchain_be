/**
 * Private object storage for carrier settlement files (SS-1288). Keys are created by the
 * reconciliation module from the batch id; callers authorize the Accountant/worker first.
 */
export abstract class SettlementFileStorage {
  abstract put(key: string, csv: Uint8Array): Promise<void>;
  /** Reads at most `maxBytes` starting at `startByte`; an empty array means end of file. */
  abstract getRange(
    key: string,
    startByte: number,
    maxBytes: number,
  ): Promise<Uint8Array>;
}
