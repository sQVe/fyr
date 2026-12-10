import { Predicate } from 'effect';
import type { PlatformError } from 'effect';

// The platform's message names only the operation and the path. The message of the system's error
// also says what went wrong, such as `ENOSPC: no space left on device`.
export const describePlatformError = (error: PlatformError.PlatformError): string =>
  error.cause instanceof Error ? error.cause.message : error.message;

export const isNotFound = (error: PlatformError.PlatformError): boolean =>
  Predicate.isTagged(error.reason, 'NotFound');
