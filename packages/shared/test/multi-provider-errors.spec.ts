import {
  constructAggregateError,
  throwAggregateErrorFromPromiseResults,
  AggregateError,
  ErrorWithCode,
} from '../src/provider/multi-provider/errors';
import { ErrorCode } from '../src/evaluation';
import type { RegisteredProvider } from '../src/provider/multi-provider/types';

describe('Multi-Provider Errors', () => {
  describe('constructAggregateError', () => {
    it('should create an AggregateError with provider errors', () => {
      const providerErrors = [
        { error: new Error('Provider 1 failed'), providerName: 'provider1' },
        { error: new Error('Provider 2 failed'), providerName: 'provider2' },
      ];

      const error = constructAggregateError(providerErrors);

      expect(error).toBeInstanceOf(AggregateError);
      expect(error.message).toContain('provider1');
      expect(error.message).toContain('Provider 1 failed');
      expect(error.originalErrors).toHaveLength(2);
      expect(error.originalErrors[0].source).toBe('provider1');
      expect(error.originalErrors[1].source).toBe('provider2');
    });

    it('should handle single error', () => {
      const providerErrors = [{ error: new Error('Single error'), providerName: 'single-provider' }];

      const error = constructAggregateError(providerErrors);

      expect(error).toBeInstanceOf(AggregateError);
      expect(error.message).toContain('single-provider');
      expect(error.originalErrors).toHaveLength(1);
    });

    it('should handle empty error array gracefully', () => {
      const providerErrors: { error: unknown; providerName: string }[] = [];

      const error = constructAggregateError(providerErrors);

      expect(error).toBeInstanceOf(AggregateError);
      expect(error.message).toBe('Provider errors occurred');
      expect(error.originalErrors).toHaveLength(0);
    });

    it('should handle non-Error objects as errors', () => {
      const providerErrors = [
        { error: 'string error', providerName: 'provider1' },
        { error: { code: 'ERR_001' }, providerName: 'provider2' },
        { error: null, providerName: 'provider3' },
      ];

      const error = constructAggregateError(providerErrors);

      expect(error).toBeInstanceOf(AggregateError);
      expect(error.originalErrors).toHaveLength(3);
      expect(error.code).toBe(ErrorCode.GENERAL);
    });

    it('should preserve error code when a single OpenFeatureError is provided', () => {
      const providerErrors = [
        { error: new ErrorWithCode(ErrorCode.TYPE_MISMATCH, 'type mismatch'), providerName: 'provider1' },
      ];

      const error = constructAggregateError(providerErrors);

      expect(error).toBeInstanceOf(AggregateError);
      expect(error.code).toBe(ErrorCode.TYPE_MISMATCH);
    });

    it('should preserve error code when all provider errors share the same OpenFeatureError code', () => {
      const providerErrors = [
        { error: new ErrorWithCode(ErrorCode.FLAG_NOT_FOUND, 'not found 1'), providerName: 'provider1' },
        { error: new ErrorWithCode(ErrorCode.FLAG_NOT_FOUND, 'not found 2'), providerName: 'provider2' },
      ];

      const error = constructAggregateError(providerErrors);

      expect(error).toBeInstanceOf(AggregateError);
      expect(error.code).toBe(ErrorCode.FLAG_NOT_FOUND);
    });

    it('should ignore FLAG_NOT_FOUND when another ErrorCode is present', () => {
      const providerErrors = [
        { error: new ErrorWithCode(ErrorCode.FLAG_NOT_FOUND, 'not found'), providerName: 'provider1' },
        { error: new ErrorWithCode(ErrorCode.TYPE_MISMATCH, 'type mismatch'), providerName: 'provider2' },
      ];

      const error = constructAggregateError(providerErrors);

      expect(error).toBeInstanceOf(AggregateError);
      expect(error.code).toBe(ErrorCode.TYPE_MISMATCH);
    });

    it('should fall back to GENERAL when non-FLAG_NOT_FOUND provider errors have different codes', () => {
      const providerErrors = [
        { error: new ErrorWithCode(ErrorCode.TYPE_MISMATCH, 'type mismatch'), providerName: 'provider1' },
        { error: new ErrorWithCode(ErrorCode.INVALID_CONTEXT, 'invalid context'), providerName: 'provider2' },
      ];

      const error = constructAggregateError(providerErrors);

      expect(error).toBeInstanceOf(AggregateError);
      expect(error.code).toBe(ErrorCode.GENERAL);
    });

    it('should fall back to GENERAL for non-ErrorCode error.code values like ECONNRESET', () => {
      const connResetError = Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
      const customOpenFeatureError = new ErrorWithCode('ECONNRESET' as ErrorCode, 'connection reset');

      expect(constructAggregateError([{ error: connResetError, providerName: 'provider1' }]).code).toBe(
        ErrorCode.GENERAL,
      );
      expect(constructAggregateError([{ error: customOpenFeatureError, providerName: 'provider1' }]).code).toBe(
        ErrorCode.GENERAL,
      );
    });

    it('should fall back to GENERAL when OpenFeatureError is mixed with a plain Error', () => {
      const providerErrors = [
        { error: new ErrorWithCode(ErrorCode.FLAG_NOT_FOUND, 'not found'), providerName: 'provider1' },
        { error: new Error('plain error'), providerName: 'provider2' },
      ];

      const error = constructAggregateError(providerErrors);

      expect(error).toBeInstanceOf(AggregateError);
      expect(error.code).toBe(ErrorCode.GENERAL);
    });
  });

  describe('throwAggregateErrorFromPromiseResults', () => {
    type MockProvider = { name: string };

    it('should throw when there are rejected promises', () => {
      const results: PromiseSettledResult<unknown>[] = [
        { status: 'fulfilled', value: 'success' },
        { status: 'rejected', reason: new Error('Failed') },
      ];
      const providerEntries: RegisteredProvider<MockProvider>[] = [
        { name: 'provider1', provider: { name: 'provider1' } },
        { name: 'provider2', provider: { name: 'provider2' } },
      ];

      expect(() => throwAggregateErrorFromPromiseResults(results, providerEntries)).toThrow();
    });

    it('should not throw when all promises are fulfilled', () => {
      const results: PromiseSettledResult<unknown>[] = [
        { status: 'fulfilled', value: 'success1' },
        { status: 'fulfilled', value: 'success2' },
      ];
      const providerEntries: RegisteredProvider<MockProvider>[] = [
        { name: 'provider1', provider: { name: 'provider1' } },
        { name: 'provider2', provider: { name: 'provider2' } },
      ];

      expect(() => throwAggregateErrorFromPromiseResults(results, providerEntries)).not.toThrow();
    });

    it('should include all rejected promise errors in thrown error', () => {
      const results: PromiseSettledResult<unknown>[] = [
        { status: 'rejected', reason: new Error('Error 1') },
        { status: 'fulfilled', value: 'success' },
        { status: 'rejected', reason: new Error('Error 3') },
      ];
      const providerEntries: RegisteredProvider<MockProvider>[] = [
        { name: 'provider1', provider: { name: 'provider1' } },
        { name: 'provider2', provider: { name: 'provider2' } },
        { name: 'provider3', provider: { name: 'provider3' } },
      ];

      try {
        throwAggregateErrorFromPromiseResults(results, providerEntries);
        fail('Expected to throw');
      } catch (error) {
        const aggregateError = error as AggregateError;
        expect(aggregateError.originalErrors).toHaveLength(2);
        expect(aggregateError.originalErrors[0].source).toBe('provider1');
        expect(aggregateError.originalErrors[1].source).toBe('provider3');
      }
    });
  });
});
