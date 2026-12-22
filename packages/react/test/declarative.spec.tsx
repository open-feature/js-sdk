import React, { Suspense } from 'react';
import '@testing-library/jest-dom'; // see: https://testing-library.com/docs/react-testing-library/setup
import { render, screen } from '@testing-library/react';
import { FeatureFlag } from '../src/declarative/FeatureFlag'; // Assuming Feature.tsx is in the same directory or adjust path
import type { Provider } from '../src';
import { TypedInMemoryProvider, OpenFeature, OpenFeatureProvider, ProviderStatus } from '../src';
import type { EvaluationDetails } from '@openfeature/core';

describe('Feature Component', () => {
  const EVALUATION = 'evaluation';
  const MISSING_FLAG_KEY = 'missing-flag';
  const BOOL_FLAG_KEY = 'boolean-flag';
  const BOOL_FLAG_NEGATE_KEY = 'boolean-flag-negate';
  const BOOL_FLAG_VARIANT = 'on';
  const BOOL_FLAG_VALUE = true;
  const STRING_FLAG_KEY = 'string-flag';
  const STRING_FLAG_VARIANT = 'greeting';
  const STRING_FLAG_VALUE = 'hi';

  const FLAG_CONFIG = {
    [BOOL_FLAG_KEY]: {
      disabled: false,
      variants: {
        [BOOL_FLAG_VARIANT]: BOOL_FLAG_VALUE,
        off: false,
      },
      defaultVariant: BOOL_FLAG_VARIANT,
    },
    [BOOL_FLAG_NEGATE_KEY]: {
      disabled: false,
      variants: {
        [BOOL_FLAG_VARIANT]: BOOL_FLAG_VALUE,
        off: false,
      },
      defaultVariant: 'off',
    },
    [STRING_FLAG_KEY]: {
      disabled: false,
      variants: {
        [STRING_FLAG_VARIANT]: STRING_FLAG_VALUE,
        parting: 'bye',
      },
      defaultVariant: STRING_FLAG_VARIANT,
    },
  } as const;

  const makeProvider = () => {
    return new TypedInMemoryProvider(FLAG_CONFIG);
  };

  const makeAsyncProvider = () => {
    class MockAsyncProvider {
      metadata = {
        name: 'mock-async',
      };
      status = ProviderStatus.NOT_READY;

      async initialize(): Promise<void> {}
    }

    return new MockAsyncProvider() as Provider;
  };

  const childText = 'Feature is active';
  const ChildComponent = () => <div>{childText}</div>;

  beforeEach(() => {
    jest.clearAllMocks();
    OpenFeature.setProvider(EVALUATION, makeProvider());
  });

  describe('<FeatureFlag />', () => {
    it('should not show the feature component if the flag is not enabled', () => {
      render(
        <OpenFeatureProvider domain={EVALUATION}>
          <FeatureFlag flagKey={BOOL_FLAG_KEY} defaultValue={false}>
            <ChildComponent />
          </FeatureFlag>
        </OpenFeatureProvider>,
      );

      expect(screen.queryByText(childText)).toBeInTheDocument();
    });
    it('should render children when flag is missing and defaultValue is true', () => {
      render(
        <OpenFeatureProvider domain={EVALUATION}>
          <FeatureFlag flagKey={MISSING_FLAG_KEY} defaultValue={true}>
            <ChildComponent />
          </FeatureFlag>
        </OpenFeatureProvider>,
      );

      expect(screen.queryByText(childText)).toBeInTheDocument();
    });

    it('should not show a non-boolean feature flag without match', () => {
      render(
        <OpenFeatureProvider domain={EVALUATION}>
          {/* @ts-expect-error-next-line /* Intentional to test missing match prop */}
          <FeatureFlag flagKey={STRING_FLAG_KEY} defaultValue={'hi'}>
            <ChildComponent />
          </FeatureFlag>
        </OpenFeatureProvider>,
      );

      expect(screen.queryByText(childText)).not.toBeInTheDocument();
    });

    it('should fallback when provided', () => {
      render(
        <OpenFeatureProvider domain={EVALUATION}>
          <FeatureFlag flagKey={MISSING_FLAG_KEY} defaultValue={false} fallback={<div>Fallback</div>}>
            <ChildComponent />
          </FeatureFlag>
        </OpenFeatureProvider>,
      );

      expect(screen.queryByText('Fallback')).toBeInTheDocument();

      screen.debug();
    });

    it('should handle showing multivariate flags with string match', () => {
      render(
        <OpenFeatureProvider domain={EVALUATION}>
          <FeatureFlag flagKey={STRING_FLAG_KEY} matchValue={'hi'} defaultValue={'default'}>
            <ChildComponent />
          </FeatureFlag>
        </OpenFeatureProvider>,
      );

      expect(screen.queryByText(childText)).toBeInTheDocument();
    });

    it('should render the fallback if suspended and flag is unresolved', () => {
      OpenFeature.setProvider(EVALUATION, makeAsyncProvider());

      render(
        <OpenFeatureProvider domain={EVALUATION}>
          <Suspense fallback={<div>Suspense</div>}>
            <FeatureFlag flagKey={BOOL_FLAG_KEY} defaultValue={false} evaluationOptions={{ suspend: true }}>
              <ChildComponent />
            </FeatureFlag>
          </Suspense>
        </OpenFeatureProvider>,
      );

      expect(screen.queryByText('Suspense')).toBeInTheDocument();
    });

    it('should render child if provider is ready', () => {
      render(
        <OpenFeatureProvider domain={EVALUATION}>
          <Suspense fallback={<div>Suspense</div>}>
            <FeatureFlag flagKey={BOOL_FLAG_KEY} defaultValue={false} evaluationOptions={{ suspend: true }}>
              <ChildComponent />
            </FeatureFlag>
          </Suspense>
        </OpenFeatureProvider>,
      );

      expect(screen.queryByText(childText)).toBeInTheDocument();
    });

    it('should support custom predicate function', () => {
      const customPredicate = (expected: boolean | undefined, actual: { value: boolean }) => {
        // Custom logic: render if flag is NOT the expected value (negation)
        return expected !== undefined ? actual.value !== expected : !actual.value;
      };

      render(
        <OpenFeatureProvider domain={EVALUATION}>
          <FeatureFlag
            flagKey={BOOL_FLAG_NEGATE_KEY}
            matchValue={true}
            predicate={customPredicate}
            defaultValue={false}
          >
            <ChildComponent />
          </FeatureFlag>
        </OpenFeatureProvider>,
      );

      expect(screen.queryByText(childText)).toBeInTheDocument();
    });

    it('should render children when no match is provided and flag is truthy', () => {
      render(
        <OpenFeatureProvider domain={EVALUATION}>
          <FeatureFlag flagKey={BOOL_FLAG_KEY} defaultValue={false}>
            <ChildComponent />
          </FeatureFlag>
        </OpenFeatureProvider>,
      );

      expect(screen.queryByText(childText)).toBeInTheDocument();
    });

    it('should not render children when no match is provided and flag is falsy', () => {
      render(
        <OpenFeatureProvider domain={EVALUATION}>
          <FeatureFlag flagKey={BOOL_FLAG_NEGATE_KEY} defaultValue={false}>
            <ChildComponent />
          </FeatureFlag>
        </OpenFeatureProvider>,
      );

      expect(screen.queryByText(childText)).not.toBeInTheDocument();
    });

    it('should support function-based fallback with EvaluationDetails', () => {
      const fallbackFunction = jest.fn((details: EvaluationDetails<boolean>) => <div>Fallback: {details.flagKey}</div>);

      render(
        <OpenFeatureProvider domain={EVALUATION}>
          <FeatureFlag flagKey={MISSING_FLAG_KEY} defaultValue={false} fallback={fallbackFunction}>
            <ChildComponent />
          </FeatureFlag>
        </OpenFeatureProvider>,
      );

      expect(fallbackFunction).toHaveBeenCalled();
      expect(fallbackFunction).toHaveBeenCalledWith(
        expect.objectContaining({
          flagKey: MISSING_FLAG_KEY,
        }),
      );
      expect(screen.queryByText(`Fallback: ${MISSING_FLAG_KEY}`)).toBeInTheDocument();
    });

    it('should pass correct EvaluationDetails to function-based fallback', () => {
      const fallbackFunction = jest.fn((details: EvaluationDetails<boolean>) => {
        return (
          <div>
            Flag: {details.flagKey}, Value: {String(details.value)}, Reason: {details.reason}
          </div>
        );
      });

      render(
        <OpenFeatureProvider domain={EVALUATION}>
          <FeatureFlag flagKey={MISSING_FLAG_KEY} defaultValue={false} fallback={fallbackFunction}>
            <ChildComponent />
          </FeatureFlag>
        </OpenFeatureProvider>,
      );

      expect(fallbackFunction).toHaveBeenCalledWith(
        expect.objectContaining({
          flagKey: MISSING_FLAG_KEY,
          value: false,
          reason: expect.any(String),
        }),
      );
    });

    it('should support function-based fallback for error conditions', () => {
      // Create a provider that will cause an error
      const errorProvider = new TypedInMemoryProvider({});
      OpenFeature.setProvider('error-test', errorProvider);

      const fallbackFunction = jest.fn((details: EvaluationDetails<boolean>) => (
        <div>Error fallback: {details.reason}</div>
      ));

      render(
        <OpenFeatureProvider domain="error-test">
          <FeatureFlag flagKey={MISSING_FLAG_KEY} defaultValue={false} fallback={fallbackFunction}>
            <ChildComponent />
          </FeatureFlag>
        </OpenFeatureProvider>,
      );

      expect(fallbackFunction).toHaveBeenCalled();
      expect(screen.queryByText(childText)).not.toBeInTheDocument();
    });

    it('should render static fallback when fallback is not a function', () => {
      render(
        <OpenFeatureProvider domain={EVALUATION}>
          <FeatureFlag flagKey={MISSING_FLAG_KEY} defaultValue={false} fallback={<div>Static fallback</div>}>
            <ChildComponent />
          </FeatureFlag>
        </OpenFeatureProvider>,
      );

      expect(screen.queryByText('Static fallback')).toBeInTheDocument();
      expect(screen.queryByText(childText)).not.toBeInTheDocument();
    });

    it('should render fallback for a provider error with a true default', () => {
      const errorProvider = makeProvider();
      jest.spyOn(errorProvider, 'resolveBooleanEvaluation').mockImplementation(() => {
        throw new Error('provider unavailable');
      });
      OpenFeature.setProvider('error-test', errorProvider);

      const fallback = jest.fn(() => <div>Provider error</div>);

      render(
        <OpenFeatureProvider domain="error-test">
          <FeatureFlag flagKey={BOOL_FLAG_KEY} defaultValue={true} fallback={fallback}>
            <ChildComponent />
          </FeatureFlag>
        </OpenFeatureProvider>,
      );

      expect(fallback).toHaveBeenCalledWith(expect.objectContaining({ errorCode: 'GENERAL' }));
      expect(screen.getByText('Provider error')).toBeInTheDocument();
      expect(screen.queryByText(childText)).not.toBeInTheDocument();
    });
  });
});
