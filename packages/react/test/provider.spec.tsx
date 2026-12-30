import type { EvaluationContext } from '@openfeature/web-sdk';
import { TypedInMemoryProvider, OpenFeature, ProviderEvents, ProviderStatus } from '@openfeature/web-sdk';
import '@testing-library/jest-dom'; // see: https://testing-library.com/docs/react-testing-library/setup
import { render, renderHook, screen, waitFor, fireEvent, act } from '@testing-library/react';
import * as React from 'react';
import {
  OpenFeatureProvider,
  useOpenFeatureClient,
  useWhenProviderReady,
  useContextMutator,
  useFlag,
  useStringFlagValue,
} from '../src';
import { TestingProvider } from './test.utils';

describe('OpenFeatureProvider', () => {
  /**
   * artificial delay for various async operations for our provider,
   * multiples of it are used in assertions as well
   */
  const DELAY = 100;
  const SUSPENSE_ON = 'suspense';
  const SUSPENSE_OFF = 'suspense';
  const SUSPENSE_FLAG_KEY = 'delayed-flag';
  const STATIC_FLAG_VALUE = 'hi';
  const TARGETED_FLAG_VALUE = 'aloha';
  const FALLBACK = 'fallback';

  const suspendingProvider = () => {
    return new TestingProvider(
      {
        [SUSPENSE_FLAG_KEY]: {
          disabled: false,
          variants: {
            greeting: STATIC_FLAG_VALUE,
            parting: 'bye',
            both: TARGETED_FLAG_VALUE,
          },
          defaultVariant: 'greeting',
          contextEvaluator: (context: EvaluationContext) => {
            if (context.user == 'bob@flags.com') {
              return 'both';
            }
            if (context.done === true) {
              return 'parting';
            }
            return 'greeting';
          },
        },
      },
      DELAY,
    ); // delay init by 100ms
  };

  beforeEach(async () => {
    await OpenFeature.clearContexts();
    OpenFeature.clearHooks();
  });

  describe('useOpenFeatureClient', () => {
    const DOMAIN = 'useOpenFeatureClient';

    describe('client specified', () => {
      it('should return a react-aware client from provider', () => {
        const client = OpenFeature.getClient(DOMAIN);

        const wrapper = ({ children }: Parameters<typeof OpenFeatureProvider>[0]) => (
          <OpenFeatureProvider client={client}>{children}</OpenFeatureProvider>
        );

        const { result } = renderHook(() => useOpenFeatureClient(), { wrapper });

        expect(result.current).not.toBe(client);
        expect(result.current.metadata).toMatchObject({
          domain: DOMAIN,
          sdk: 'js-web',
          paradigm: 'client',
          framework: 'react',
        });
      });
    });

    describe('domain specified', () => {
      it('should return client with domain', () => {
        const wrapper = ({ children }: Parameters<typeof OpenFeatureProvider>[0]) => (
          <OpenFeatureProvider domain={DOMAIN}>{children}</OpenFeatureProvider>
        );

        const { result } = renderHook(() => useOpenFeatureClient(), { wrapper });

        expect(result.current.metadata.domain).toEqual(DOMAIN);
        expect(result.current.metadata.sdk).toEqual('js-web');
        expect(result.current.metadata.paradigm).toEqual('client');
        expect(result.current.metadata.framework).toEqual('react');
      });

      it('should return a stable client across renders', () => {
        const wrapper = ({ children }: Parameters<typeof OpenFeatureProvider>[0]) => (
          <OpenFeatureProvider domain={DOMAIN}>{children}</OpenFeatureProvider>
        );

        const { result, rerender } = renderHook(() => useOpenFeatureClient(), { wrapper });

        const firstClient = result.current;
        rerender();
        const secondClient = result.current;

        expect(firstClient).toBe(secondClient);
      });

      it('should surface react metadata in hook contexts', async () => {
        const hook = { before: jest.fn() };

        OpenFeature.setProvider(
          DOMAIN,
          new TypedInMemoryProvider({
            greeting: {
              disabled: false,
              variants: { default: 'hello' },
              defaultVariant: 'default',
            },
          }),
        );

        const wrapper = ({ children }: Parameters<typeof OpenFeatureProvider>[0]) => (
          <OpenFeatureProvider domain={DOMAIN}>{children}</OpenFeatureProvider>
        );

        const { result } = renderHook(
          () =>
            useStringFlagValue('greeting', 'fallback', {
              hooks: [hook],
            }),
          { wrapper },
        );

        await waitFor(() => expect(result.current).toEqual('hello'));
        expect(hook.before).toHaveBeenCalledWith(
          expect.objectContaining({
            clientMetadata: expect.objectContaining({
              domain: DOMAIN,
              sdk: 'js-web',
              paradigm: 'client',
              framework: 'react',
            }),
          }),
          undefined,
        );
      });
    });
  });

  describe('useWhenProviderReady', () => {
    describe('suspendUntilReady=true (default)', () => {
      it('should suspend until ready and then return provider status', async () => {
        OpenFeature.setProvider(SUSPENSE_ON, suspendingProvider());

        let renderedWhileNotReady = false;

        function TestComponent() {
          const isReady = useWhenProviderReady({ suspendUntilReady: true });

          if (!isReady) {
            renderedWhileNotReady = true;
          }

          return (
            <>
              <div>{isReady ? '👍' : '👎'}</div>
            </>
          );
        }

        render(
          <OpenFeatureProvider domain={SUSPENSE_ON}>
            <React.Suspense fallback={<div>{FALLBACK}</div>}>
              <TestComponent></TestComponent>
            </React.Suspense>
          </OpenFeatureProvider>,
        );

        // should see fallback initially
        expect(renderedWhileNotReady).toBe(false);
        expect(screen.queryByText('👎')).not.toBeInTheDocument();
        expect(screen.queryByText(FALLBACK)).toBeInTheDocument();
        // eventually we should the value
        await waitFor(() => expect(screen.queryByText('👍')).toBeVisible(), { timeout: DELAY * 2 });
      });

      it.each([false, true])('resumes Suspense after initialization (provider owns events: %s)', async (ownsEvents) => {
        const domain = ownsEvents ? 'provider-owned-ready' : 'sdk-owned-ready';
        let finishInitialization!: () => void;
        const initialization = new Promise<void>((resolve) => {
          finishInitialization = resolve;
        });

        class DeferredProvider extends TypedInMemoryProvider {
          get emitsLifecycleEvents(): boolean {
            return ownsEvents;
          }

          async initialize(): Promise<void> {
            await initialization;
            if (ownsEvents) {
              this.events.emit(ProviderEvents.Ready);
            }
          }
        }

        function Flag() {
          return <>{useStringFlagValue('greeting', 'default value', { suspendUntilReady: true })}</>;
        }

        const readyHandler = jest.fn();
        const client = OpenFeature.getClient(domain);
        const ready = OpenFeature.setProviderAndWait(
          domain,
          new DeferredProvider({
            greeting: { disabled: false, variants: { enabled: 'hello from provider' }, defaultVariant: 'enabled' },
          }),
        );
        client.addHandler(ProviderEvents.Ready, readyHandler);

        render(
          <OpenFeatureProvider domain={domain}>
            <React.Suspense fallback={<div>loading provider</div>}>
              <Flag />
            </React.Suspense>
          </OpenFeatureProvider>,
        );

        expect(screen.queryByText('loading provider')).not.toBeNull();
        expect(screen.queryByText('default value')).toBeNull();
        expect(client.providerStatus).toBe(ProviderStatus.NOT_READY);
        expect(readyHandler).not.toHaveBeenCalled();

        await act(async () => {
          finishInitialization();
          await ready;
        });

        expect(await screen.findByText('hello from provider')).toBeTruthy();
        expect(screen.queryByText('loading provider')).toBeNull();
        expect(client.providerStatus).toBe(ProviderStatus.READY);
        expect(readyHandler).toHaveBeenCalledTimes(1);
        client.removeHandler(ProviderEvents.Ready, readyHandler);
      });

      it('delivers initialization Ready and resumes Suspense when another domain starts reconciliation during settlement', async () => {
        const domainA = 'legacy-reconcile-settlement-a';
        const domainB = 'legacy-reconcile-settlement-b';
        let finishInitialization!: () => void;
        const initialization = new Promise<void>((resolve) => {
          finishInitialization = resolve;
        });
        let finishReconciliation!: () => void;
        const reconciliation = new Promise<void>((resolve) => {
          finishReconciliation = resolve;
        });

        class DeferredLegacyProvider extends TypedInMemoryProvider {
          get emitsLifecycleEvents(): boolean {
            return false;
          }

          async initialize(): Promise<void> {
            await initialization;
          }

          async onContextChange(): Promise<void> {
            await reconciliation;
          }
        }

        function Flag() {
          return <>{useStringFlagValue('greeting', 'default value', { suspendUntilReady: true })}</>;
        }

        const provider = new DeferredLegacyProvider({
          greeting: { disabled: false, variants: { enabled: 'hello during reconcile' }, defaultVariant: 'enabled' },
        });
        const clientA = OpenFeature.getClient(domainA);
        const clientB = OpenFeature.getClient(domainB);
        const domainAReadyHandler = jest.fn(() => {
          void OpenFeature.setContext(domainB, { triggered: true });
        });
        const domainBReadyHandler = jest.fn();

        const readyA = OpenFeature.setProviderAndWait(domainA, provider);
        const readyB = OpenFeature.setProviderAndWait(domainB, provider);
        clientA.addHandler(ProviderEvents.Ready, domainAReadyHandler);
        clientB.addHandler(ProviderEvents.Ready, domainBReadyHandler);

        render(
          <OpenFeatureProvider domain={domainB}>
            <React.Suspense fallback={<div>loading provider</div>}>
              <Flag />
            </React.Suspense>
          </OpenFeatureProvider>,
        );

        expect(screen.queryByText('loading provider')).not.toBeNull();
        expect(clientB.providerStatus).toBe(ProviderStatus.NOT_READY);

        await act(async () => {
          finishInitialization();
          await Promise.all([readyA, readyB]);
        });

        expect(await screen.findByText('hello during reconcile')).toBeTruthy();
        expect(screen.queryByText('loading provider')).toBeNull();
        expect(domainAReadyHandler).toHaveBeenCalledTimes(1);
        expect(domainBReadyHandler).toHaveBeenCalledTimes(1);
        expect(clientB.providerStatus).toBe(ProviderStatus.RECONCILING);

        await act(async () => {
          finishReconciliation();
          await reconciliation;
        });

        expect(clientB.providerStatus).toBe(ProviderStatus.READY);
        clientA.removeHandler(ProviderEvents.Ready, domainAReadyHandler);
        clientB.removeHandler(ProviderEvents.Ready, domainBReadyHandler);
      });

      it('resumes Suspense when legacy initialization Error triggers synchronous setContext recovery', async () => {
        const domainA = 'legacy-error-sync-recovery-a';
        const domainB = 'legacy-error-sync-recovery-b';
        let rejectInitialization!: (err: Error) => void;
        const initialization = new Promise<void>((_, reject) => {
          rejectInitialization = reject;
        });

        class RecoverableLegacyProvider extends TypedInMemoryProvider {
          get emitsLifecycleEvents(): boolean {
            return false;
          }

          async initialize(): Promise<void> {
            await initialization;
          }

          onContextChange(): void {}
        }

        function Flag() {
          return <>{useStringFlagValue('greeting', 'default value', { suspendUntilReady: true })}</>;
        }

        const provider = new RecoverableLegacyProvider({
          greeting: { disabled: false, variants: { enabled: 'recovered greeting' }, defaultVariant: 'enabled' },
        });
        const clientA = OpenFeature.getClient(domainA);
        const clientB = OpenFeature.getClient(domainB);
        const domainAErrorHandler = jest.fn(() => {
          void OpenFeature.setContext(domainB, { recovered: true });
        });

        const initA = OpenFeature.setProviderAndWait(domainA, provider);
        const initB = OpenFeature.setProviderAndWait(domainB, provider);
        clientA.addHandler(ProviderEvents.Error, domainAErrorHandler);

        render(
          <OpenFeatureProvider domain={domainB}>
            <React.Suspense fallback={<div>loading provider</div>}>
              <Flag />
            </React.Suspense>
          </OpenFeatureProvider>,
        );

        expect(screen.queryByText('loading provider')).not.toBeNull();
        expect(clientB.providerStatus).toBe(ProviderStatus.NOT_READY);

        await act(async () => {
          rejectInitialization(new Error('init failed'));
          await Promise.allSettled([initA, initB]);
        });

        expect(await screen.findByText('recovered greeting')).toBeTruthy();
        expect(screen.queryByText('loading provider')).toBeNull();
        expect(domainAErrorHandler).toHaveBeenCalledTimes(1);
        expect(clientB.providerStatus).toBe(ProviderStatus.READY);
        clientA.removeHandler(ProviderEvents.Error, domainAErrorHandler);
      });

      it('delivers initialization Ready and resumes Suspense when opted-in provider starts reconciliation during settlement', async () => {
        const domainA = 'owned-reconcile-settlement-a';
        const domainB = 'owned-reconcile-settlement-b';
        let finishInitialization!: () => void;
        const initialization = new Promise<void>((resolve) => {
          finishInitialization = resolve;
        });

        class OwnedReconcileProvider extends TypedInMemoryProvider {
          get emitsLifecycleEvents(): boolean {
            return true;
          }

          async initialize(): Promise<void> {
            await initialization;
            this.events.emit(ProviderEvents.Ready);
          }

          onContextChange(): void {
            this.events.emit(ProviderEvents.Reconciling);
          }
        }

        function Flag() {
          return <>{useStringFlagValue('greeting', 'default value', { suspendUntilReady: true })}</>;
        }

        const provider = new OwnedReconcileProvider({
          greeting: { disabled: false, variants: { enabled: 'owned ready greeting' }, defaultVariant: 'enabled' },
        });
        const clientA = OpenFeature.getClient(domainA);
        const clientB = OpenFeature.getClient(domainB);
        const domainAReadyHandler = jest.fn(() => {
          void OpenFeature.setContext(domainB, { triggered: true });
        });
        const domainBReadyHandler = jest.fn();

        const initA = OpenFeature.setProviderAndWait(domainA, provider);
        const initB = OpenFeature.setProviderAndWait(domainB, provider);
        clientA.addHandler(ProviderEvents.Ready, domainAReadyHandler);
        clientB.addHandler(ProviderEvents.Ready, domainBReadyHandler);

        render(
          <OpenFeatureProvider domain={domainB}>
            <React.Suspense fallback={<div>loading provider</div>}>
              <Flag />
            </React.Suspense>
          </OpenFeatureProvider>,
        );

        expect(screen.queryByText('loading provider')).not.toBeNull();
        expect(clientB.providerStatus).toBe(ProviderStatus.NOT_READY);

        await act(async () => {
          finishInitialization();
          await Promise.all([initA, initB]);
        });

        expect(await screen.findByText('owned ready greeting')).toBeTruthy();
        expect(screen.queryByText('loading provider')).toBeNull();
        expect(domainAReadyHandler).toHaveBeenCalledTimes(1);
        expect(domainBReadyHandler).toHaveBeenCalledTimes(1);
        expect(clientB.providerStatus).toBe(ProviderStatus.RECONCILING);
        clientA.removeHandler(ProviderEvents.Ready, domainAReadyHandler);
        clientB.removeHandler(ProviderEvents.Ready, domainBReadyHandler);
      });

      it('resumes Suspense when shared provider transitions to Stale during initialization or reconciliation', async () => {
        const domainA = 'owned-stale-init-a';
        const domainB = 'owned-stale-init-b';
        const domainC = 'owned-stale-reconcile';
        let finishInitialization!: () => void;
        const initialization = new Promise<void>((resolve) => {
          finishInitialization = resolve;
        });
        let finishReconciliation!: () => void;
        const reconciliation = new Promise<void>((resolve) => {
          finishReconciliation = resolve;
        });

        class StaleEmittingProvider extends TypedInMemoryProvider {
          get emitsLifecycleEvents(): boolean {
            return true;
          }

          async initialize(): Promise<void> {
            await initialization;
            this.events.emit(ProviderEvents.Ready);
          }

          async onContextChange(): Promise<void> {
            this.events.emit(ProviderEvents.Reconciling);
            await reconciliation;
            this.events.emit(ProviderEvents.Stale);
          }
        }

        function Flag({ testId }: { testId?: string }) {
          const val = useStringFlagValue('greeting', 'default value', { suspendUntilReady: true });
          return <div data-testid={testId}>{val}</div>;
        }

        function ReconcileFlag() {
          const val = useStringFlagValue('greeting', 'default value', {
            suspendUntilReady: true,
            suspendWhileReconciling: true,
          });
          return <div data-testid="reconcile-flag">{val}</div>;
        }

        const provider = new StaleEmittingProvider({
          greeting: { disabled: false, variants: { enabled: 'stale ready greeting' }, defaultVariant: 'enabled' },
        });
        const clientA = OpenFeature.getClient(domainA);
        const domainAReadyHandler = jest.fn(() => {
          provider.events.emit(ProviderEvents.Stale);
        });

        const initA = OpenFeature.setProviderAndWait(domainA, provider);
        const initB = OpenFeature.setProviderAndWait(domainB, provider);
        clientA.addHandler(ProviderEvents.Ready, domainAReadyHandler);

        render(
          <OpenFeatureProvider domain={domainB}>
            <React.Suspense fallback={<div>loading stale init</div>}>
              <Flag testId="init-flag" />
            </React.Suspense>
          </OpenFeatureProvider>,
        );

        expect(screen.queryByText('loading stale init')).not.toBeNull();

        await act(async () => {
          finishInitialization();
          await Promise.all([initA, initB]);
        });

        expect(await screen.findByTestId('init-flag')).toHaveTextContent('stale ready greeting');
        expect(screen.queryByText('loading stale init')).toBeNull();
        clientA.removeHandler(ProviderEvents.Ready, domainAReadyHandler);

        await OpenFeature.setProviderAndWait(domainC, provider);
        void OpenFeature.setContext(domainC, { trigger: 'stale-reconcile' });

        render(
          <OpenFeatureProvider domain={domainC}>
            <React.Suspense fallback={<div>loading stale reconcile</div>}>
              <ReconcileFlag />
            </React.Suspense>
          </OpenFeatureProvider>,
        );

        expect(screen.queryByText('loading stale reconcile')).not.toBeNull();

        await act(async () => {
          finishReconciliation();
          await reconciliation;
        });

        expect(await screen.findByTestId('reconcile-flag')).toHaveTextContent('stale ready greeting');
        expect(screen.queryByText('loading stale reconcile')).toBeNull();
      });

      it('clears Suspense when binding an already-READY owned provider to a suspended domain without synthesizing Ready', async () => {
        const domainA = 'owned-rebind-ready-a';
        const domainB = 'owned-rebind-ready-b';

        class PendingOwnedProvider extends TypedInMemoryProvider {
          get emitsLifecycleEvents(): boolean {
            return true;
          }

          async initialize(): Promise<void> {
            return new Promise<void>(() => {});
          }
        }

        class ReadyOwnedProvider extends TypedInMemoryProvider {
          get emitsLifecycleEvents(): boolean {
            return true;
          }

          async initialize(): Promise<void> {
            this.events.emit(ProviderEvents.Ready);
          }
        }

        function SuspendedFlag() {
          const val = useStringFlagValue('greeting', 'default value', { suspendUntilReady: true });
          return <div data-testid="rebound-flag">{val}</div>;
        }

        const readyProvider = new ReadyOwnedProvider({
          greeting: { disabled: false, variants: { enabled: 'rebound ready value' }, defaultVariant: 'enabled' },
        });
        await OpenFeature.setProviderAndWait(domainA, readyProvider);

        const pendingProvider = new PendingOwnedProvider();
        void OpenFeature.setProviderAndWait(domainB, pendingProvider);

        const clientB = OpenFeature.getClient(domainB);
        const readySpy = jest.fn();
        clientB.addHandler(ProviderEvents.Ready, readySpy);

        render(
          <OpenFeatureProvider domain={domainB}>
            <React.Suspense fallback={<div>loading rebind</div>}>
              <SuspendedFlag />
            </React.Suspense>
          </OpenFeatureProvider>,
        );

        expect(screen.queryByText('loading rebind')).not.toBeNull();

        await act(async () => {
          await OpenFeature.setProviderAndWait(domainB, readyProvider);
        });

        expect(await screen.findByTestId('rebound-flag')).toHaveTextContent('rebound ready value');
        expect(screen.queryByText('loading rebind')).toBeNull();
        expect(readySpy).not.toHaveBeenCalled();
        clientB.removeHandler(ProviderEvents.Ready, readySpy);
      });

      it('refreshes mounted flags with updateOnContextChanged=false when rebinding an already-READY owned provider', async () => {
        const domainA = 'owned-rebind-optout-a';
        const domainB = 'owned-rebind-optout-b';

        class ReadyOwnedProvider extends TypedInMemoryProvider {
          get emitsLifecycleEvents(): boolean {
            return true;
          }

          async initialize(): Promise<void> {
            this.events.emit(ProviderEvents.Ready);
          }
        }

        const providerQ = new ReadyOwnedProvider({
          greeting: {
            disabled: false,
            variants: { initial: 'from-q', updated: 'from-q-ctx' },
            defaultVariant: 'initial',
            contextEvaluator: (ctx) => (ctx.step === 'ctx' ? 'updated' : 'initial'),
          },
        });
        const providerP = new ReadyOwnedProvider({
          greeting: {
            disabled: false,
            variants: { next: 'from-p', ctx: 'from-p-ctx' },
            defaultVariant: 'next',
            contextEvaluator: (ctx) => (ctx.step === 'ctx2' ? 'ctx' : 'next'),
          },
        });

        await OpenFeature.setProviderAndWait(domainA, providerP);
        await OpenFeature.setProviderAndWait(domainB, providerQ);

        function OptOutFlag() {
          const { value } = useFlag('greeting', 'fallback', { updateOnContextChanged: false });
          return <div data-testid="optout-flag">{value}</div>;
        }

        render(
          <OpenFeatureProvider domain={domainB}>
            <OptOutFlag />
          </OpenFeatureProvider>,
        );

        expect(screen.getByTestId('optout-flag')).toHaveTextContent('from-q');

        // Plain context change should not update when updateOnContextChanged=false.
        await act(async () => {
          await OpenFeature.setContext(domainB, { step: 'ctx' });
        });
        expect(screen.getByTestId('optout-flag')).toHaveTextContent('from-q');

        // Rebinding an already-READY owned provider to domainB must refresh the flag.
        await act(async () => {
          await OpenFeature.setProviderAndWait(domainB, providerP);
        });
        expect(await screen.findByTestId('optout-flag')).toHaveTextContent('from-p');

        // Subsequent plain context changes on the newly bound provider must still be ignored.
        await act(async () => {
          await OpenFeature.setContext(domainB, { step: 'ctx2' });
        });
        expect(screen.getByTestId('optout-flag')).toHaveTextContent('from-p');
      });
    });

    describe('suspendUntilReady=false', () => {
      function TestComponent() {
        const isReady = useWhenProviderReady({ suspendUntilReady: false });
        return (
          <>
            <div>{isReady ? '👍' : '👎'}</div>
          </>
        );
      }

      it('should not suspend, should return provider status', async () => {
        OpenFeature.setProvider(SUSPENSE_OFF, suspendingProvider());

        render(
          <OpenFeatureProvider domain={SUSPENSE_OFF}>
            <React.Suspense fallback={<div>{FALLBACK}</div>}>
              <TestComponent></TestComponent>
            </React.Suspense>
          </OpenFeatureProvider>,
        );

        // should see falsy value initially
        expect(screen.queryByText('👎')).toBeInTheDocument();
        // eventually we should the value
        await waitFor(() => expect(screen.queryByText('👍')).toBeInTheDocument(), { timeout: DELAY * 2 });
      });
    });
  });
  describe('useMutateContext', () => {
    const MutateButton = ({ setter }: { setter?: (prevContext: EvaluationContext) => EvaluationContext }) => {
      const { setContext } = useContextMutator();
      const [loading, setLoading] = React.useState(false);

      return (
        <button
          onClick={() => {
            setLoading(true);
            setContext(setter ?? { user: 'bob@flags.com' }).finally(() => setLoading(false));
          }}
        >
          {loading ? 'Updating context...' : 'Update Context'}
        </button>
      );
    };

    const TestComponent = ({
      name,
      setter,
    }: {
      name: string;
      setter?: (prevContext: EvaluationContext) => EvaluationContext;
    }) => {
      const flagValue = useStringFlagValue<'hi' | 'bye' | 'aloha'>(SUSPENSE_FLAG_KEY, 'hi');

      return (
        <div>
          <MutateButton setter={setter} />
          <div>{`${name} says ${flagValue}`}</div>
        </div>
      );
    };

    it('should update context when a domain is set', async () => {
      const DOMAIN = 'mutate-context-tests';
      OpenFeature.setProvider(DOMAIN, suspendingProvider());

      const changed = jest.fn();
      OpenFeature.getClient(DOMAIN).addHandler(ProviderEvents.ContextChanged, changed);

      render(
        <OpenFeatureProvider domain={DOMAIN}>
          <React.Suspense fallback={<div>{FALLBACK}</div>}>
            <TestComponent name="Will" />
          </React.Suspense>
        </OpenFeatureProvider>,
      );

      await waitFor(() => {
        expect(screen.getByText('Will says hi')).toBeInTheDocument();
      });

      act(() => {
        fireEvent.click(screen.getByText('Update Context'));
      });
      expect(screen.getByText('Updating context...')).toBeInTheDocument();

      await waitFor(
        () => {
          expect(screen.getByText('Update Context')).toBeInTheDocument();
        },
        { timeout: DELAY * 2 },
      );
      expect(changed).toHaveBeenCalledTimes(1);

      expect(screen.getByText('Will says aloha')).toBeInTheDocument();
    });

    it('should update context when a client is set', async () => {
      const DOMAIN = 'mutate-context-client';
      OpenFeature.setProvider(DOMAIN, suspendingProvider(), {});

      const client = OpenFeature.getClient(DOMAIN);

      const changed = jest.fn();
      client.addHandler(ProviderEvents.ContextChanged, changed);

      render(
        <OpenFeatureProvider client={client}>
          <React.Suspense fallback={<div>{FALLBACK}</div>}>
            <TestComponent name="Will" />
          </React.Suspense>
        </OpenFeatureProvider>,
      );

      await waitFor(() => {
        expect(screen.getByText('Will says hi')).toBeInTheDocument();
      });

      act(() => {
        fireEvent.click(screen.getByText('Update Context'));
      });
      expect(screen.getByText('Updating context...')).toBeInTheDocument();

      await waitFor(
        () => {
          expect(screen.getByText('Update Context')).toBeInTheDocument();
        },
        { timeout: DELAY * 2 },
      );
      expect(changed).toHaveBeenCalledTimes(1);

      expect(screen.getByText('Will says aloha')).toBeInTheDocument();
    });

    it('should update nested contexts', async () => {
      const DOMAIN1 = 'Wills Domain';
      const DOMAIN2 = 'Todds Domain';
      OpenFeature.setProvider(DOMAIN1, suspendingProvider());
      OpenFeature.setProvider(DOMAIN2, suspendingProvider());
      render(
        <OpenFeatureProvider domain={DOMAIN1}>
          <React.Suspense fallback={<div>{FALLBACK}</div>}>
            <TestComponent name="Will" />
            <OpenFeatureProvider domain={DOMAIN2}>
              <React.Suspense fallback={<div>{FALLBACK}</div>}>
                <TestComponent name="Todd" />
              </React.Suspense>
            </OpenFeatureProvider>
          </React.Suspense>
        </OpenFeatureProvider>,
      );

      await waitFor(() => {
        expect(screen.getByText('Todd says hi')).toBeInTheDocument();
      });

      act(() => {
        // Click the Update context button in Todds domain
        fireEvent.click(screen.getAllByText('Update Context')[1]);
      });
      expect(screen.getByText('Updating context...')).toBeInTheDocument();

      await waitFor(
        () => {
          expect(screen.getAllByText('Update Context')).toHaveLength(2);
        },
        { timeout: DELAY * 2 },
      );

      expect(screen.getByText('Todd says aloha')).toBeInTheDocument();
      expect(screen.getByText('Will says hi')).toBeInTheDocument();
    });

    it('should update nested global contexts', async () => {
      const DOMAIN1 = 'Wills Domain';
      OpenFeature.setProvider(DOMAIN1, suspendingProvider());
      OpenFeature.setProvider(
        new TypedInMemoryProvider({
          globalFlagsHere: {
            defaultVariant: 'a',
            variants: {
              a: 'Smile',
              b: 'Frown',
            },
            disabled: false,
            contextEvaluator: (ctx: EvaluationContext) => {
              if (ctx.user === 'bob@flags.com') {
                return 'b';
              }

              return 'a';
            },
          },
        }),
      );
      const GlobalComponent = ({ name }: { name: string }) => {
        const flagValue = useStringFlagValue<'b' | 'a'>('globalFlagsHere', 'a');

        return (
          <div>
            <MutateButton />
            <div>{`${name} likes to ${flagValue}`}</div>
          </div>
        );
      };
      render(
        <OpenFeatureProvider domain={DOMAIN1}>
          <React.Suspense fallback={<div>{FALLBACK}</div>}>
            <TestComponent name="Will" />
            <OpenFeatureProvider>
              <React.Suspense fallback={<div>{FALLBACK}</div>}>
                <GlobalComponent name="Todd" />
              </React.Suspense>
            </OpenFeatureProvider>
          </React.Suspense>
        </OpenFeatureProvider>,
      );

      await waitFor(() => {
        expect(screen.getByText('Todd likes to Smile')).toBeInTheDocument();
      });

      act(() => {
        // Click the Update context button in Todds domain
        fireEvent.click(screen.getAllByText('Update Context')[1]);
      });
      expect(screen.getByText('Updating context...')).toBeInTheDocument();

      await waitFor(
        () => {
          expect(screen.getAllByText('Update Context')).toHaveLength(2);
        },
        { timeout: DELAY * 2 },
      );

      expect(screen.getByText('Todd likes to Frown')).toBeInTheDocument();
      expect(screen.getByText('Will says aloha')).toBeInTheDocument();
    });

    it('should accept a method taking the previous context', () => {
      const DOMAIN = 'mutate-context-with-function';
      OpenFeature.setProvider(DOMAIN, suspendingProvider(), { done: false });

      const reconcile = jest.fn();
      OpenFeature.getClient(DOMAIN).addHandler(ProviderEvents.Reconciling, reconcile);

      const setter = jest.fn((prevContext: EvaluationContext) => ({ ...prevContext, user: 'bob@flags.com' }));
      render(
        <OpenFeatureProvider domain={DOMAIN}>
          <MutateButton setter={setter} />
        </OpenFeatureProvider>,
      );

      act(() => {
        fireEvent.click(screen.getByText('Update Context'));
      });
      expect(setter).toHaveBeenCalledTimes(1);
      expect(setter).toHaveBeenCalledWith({ done: false });
      expect(reconcile).toHaveBeenCalledTimes(1);
      expect(OpenFeature.getContext(DOMAIN)).toEqual({ done: false, user: 'bob@flags.com' });
    });

    it('should noop if the previous context is passed in unchanged', () => {
      const DOMAIN = 'mutate-context-noop';
      OpenFeature.setProvider(DOMAIN, suspendingProvider(), { done: false });

      const reconcile = jest.fn();
      OpenFeature.getClient(DOMAIN).addHandler(ProviderEvents.Reconciling, reconcile);

      const setter = jest.fn((prevContext: EvaluationContext) => prevContext);
      render(
        <OpenFeatureProvider domain={DOMAIN}>
          <MutateButton setter={setter} />
        </OpenFeatureProvider>,
      );

      act(() => {
        fireEvent.click(screen.getByText('Update Context'));
      });
      expect(setter).toHaveBeenCalledTimes(1);
      expect(setter).toHaveBeenCalledWith({ done: false });
      expect(reconcile).toHaveBeenCalledTimes(0);
      expect(OpenFeature.getContext(DOMAIN)).toEqual({ done: false });
    });
  });
});
