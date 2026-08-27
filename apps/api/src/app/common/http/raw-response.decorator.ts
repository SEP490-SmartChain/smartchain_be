import { SetMetadata } from '@nestjs/common';

export const RAW_RESPONSE_METADATA = 'smartchain:raw-response';

/** Opt out of the JSON envelope for streams, files, and third-party callbacks. */
export const RawResponse = () => SetMetadata(RAW_RESPONSE_METADATA, true);
