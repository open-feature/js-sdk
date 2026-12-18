import { ErrorCode } from '../../evaluation';
import { GeneralError, OpenFeatureError } from '../../errors';
import type { RegisteredProvider } from './types';

export class ErrorWithCode extends OpenFeatureError {
  constructor(
    public code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export class AggregateError extends GeneralError {
  constructor(
    message: string,
    public originalErrors: { source: string; error: unknown }[],
    code?: ErrorCode,
  ) {
    super(message);
    Object.setPrototypeOf(this, AggregateError.prototype);
    this.name = 'AggregateError';
    if (code) {
      this.code = code;
    }
  }
}

const VALID_ERROR_CODES = new Set<string>(Object.values(ErrorCode));

const isValidErrorCode = (code: unknown): code is ErrorCode =>
  typeof code === 'string' && VALID_ERROR_CODES.has(code);

const getCommonErrorCode = (errors: { error: unknown }[]): ErrorCode | undefined => {
  if (errors.length === 0) {
    return undefined;
  }
  const codes = errors.map(({ error }) =>
    error instanceof OpenFeatureError && isValidErrorCode(error.code) ? error.code : undefined,
  );
  // Ignore FLAG_NOT_FOUND when another error is present (e.g. FirstMatchStrategy
  // falling through a missing flag to a provider that fails with TYPE_MISMATCH).
  const nonNotFoundCodes = codes.filter((code) => code !== ErrorCode.FLAG_NOT_FOUND);
  const candidateCodes = nonNotFoundCodes.length > 0 ? nonNotFoundCodes : codes;
  const firstCode = candidateCodes[0];
  if (firstCode !== undefined && candidateCodes.every((code) => code === firstCode)) {
    return firstCode;
  }
  return undefined;
};

export const constructAggregateError = (providerErrors: { error: unknown; providerName: string }[]) => {
  const errorsWithSource = providerErrors
    .map(({ providerName, error }) => {
      return { source: providerName, error };
    })
    .flat();

  // log first error in the message for convenience, but include all errors in the error object for completeness
  const firstError = errorsWithSource[0];
  const message = firstError
    ? `Provider errors occurred: ${firstError.source}: ${firstError.error}`
    : 'Provider errors occurred';

  return new AggregateError(message, errorsWithSource, getCommonErrorCode(errorsWithSource));
};

export const throwAggregateErrorFromPromiseResults = <TProvider>(
  result: PromiseSettledResult<unknown>[],
  providerEntries: RegisteredProvider<TProvider>[],
) => {
  const errors = result
    .map((r, i) => {
      if (r.status === 'rejected') {
        return { error: r.reason, providerName: providerEntries[i].name };
      }
      return null;
    })
    .filter((val): val is { error: unknown; providerName: string } => Boolean(val));

  if (errors.length) {
    throw constructAggregateError(errors);
  }
};
