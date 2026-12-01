import axios from 'axios';
import { shipmentLabelFormat } from '@orca/shared';
import { bookingError } from '../domain/carrier-booking.errors';

/** Narrow untrusted provider JSON to a plain object, or null. */
export function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Download a carrier/simulator label and accept it only if it is a PDF. Shared by the real
 * and Mock3PL adapters so both apply identical bounds and never leak Axios errors (which
 * carry token headers) to callers or logs.
 */
export async function fetchPdfLabel(
  url: string,
  options: {
    headers: Record<string, string>;
    params?: Record<string, string>;
    maxBytes: number;
    /** GHN serves its A5 label as a printable HTML page; only carriers that do so opt in. */
    acceptHtml?: boolean;
    timeoutMs?: number;
  },
): Promise<Uint8Array> {
  try {
    const response = await axios.get<ArrayBuffer>(url, {
      headers: options.headers,
      params: options.params,
      responseType: 'arraybuffer',
      timeout: options.timeoutMs ?? 8000,
      maxRedirects: 0,
      maxContentLength: options.maxBytes,
      validateStatus: () => true,
    });
    const bytes = Buffer.from(response.data);
    const format = shipmentLabelFormat(bytes);
    if (
      response.status !== 200 ||
      format === null ||
      (format === 'html' && !options.acceptHtml)
    )
      throw bookingError('LABEL_NOT_PDF', 'DEPENDENCY_RESPONSE');
    return bytes;
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      String(error.code).startsWith('DISPATCH.')
    )
      throw error;
    throw bookingError('LABEL_UNAVAILABLE', 'DEPENDENCY_UNAVAILABLE');
  }
}
