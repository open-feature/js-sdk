import type { EventDetails } from '@openfeature/core';
import { v4 as uuid } from 'uuid';
import type { JsonValue, Provider, ProviderMetadata, ResolutionDetails, StaleEvent } from '../src';
import { ErrorCode, NOOP_PROVIDER, OpenFeature, OpenFeatureEventEmitter, ProviderEvents, ProviderStatus } from '../src';

const TIMEOUT = 1000;
const ERR_MESSAGE = 'fake err';

class MockProvider implements Provider {
  readonly metadata: ProviderMetadata;
  readonly events?: OpenFeatureEventEmitter;
  readonly runsOn = 'client';
  private hasInitialize: boolean;
  private hasContextChanged: boolean;
  private asyncContextChangedHandler: boolean;
  private failOnInit: boolean;
  private failOnContextChange: boolean;
  private asyncDelay?: number;
  private enableEvents: boolean;
  onContextChange?: () => Promise<void> | void;
  initialize?: () => Promise<void>;

  constructor(options?: {
    hasInitialize?: boolean;
    asyncDelay?: number;
    enableEvents?: boolean;
    failOnInit?: boolean;
    hasContextChanged?: boolean;
    asyncContextChangedHandler?: boolean;
    failOnContextChange?: boolean;
    name?: string;
  }) {
    this.metadata = { name: options?.name ?? 'mock-provider' };
    this.hasInitialize = options?.hasInitialize ?? true;
    this.hasContextChanged = options?.hasContextChanged ?? true;
    this.asyncDelay = options?.asyncDelay ?? 0;
    this.enableEvents = options?.enableEvents ?? true;
    this.failOnInit = options?.failOnInit ?? false;
    this.failOnContextChange = options?.failOnContextChange ?? false;
    this.asyncContextChangedHandler = options?.asyncContextChangedHandler ?? true;
    if (this.hasContextChanged) {
      this.onContextChange = this.changeHandler;
    }

    if (this.enableEvents) {
      this.events = new OpenFeatureEventEmitter();
    }

    if (this.hasInitialize) {
      this.initialize = jest.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, this.asyncDelay));
        if (this.failOnInit) {
          throw new Error(ERR_MESSAGE);
        }
      });
    }
  }

  resolveBooleanEvaluation(): ResolutionDetails<boolean> {
    throw new Error('Not implemented');
  }

  resolveNumberEvaluation(): ResolutionDetails<number> {
    throw new Error('Not implemented');
  }

  resolveObjectEvaluation<T extends JsonValue>(): ResolutionDetails<T> {
    throw new Error('Not implemented');
  }

  resolveStringEvaluation(): ResolutionDetails<string> {
    throw new Error('Not implemented');
  }

  private changeHandler() {
    if (this.asyncContextChangedHandler) {
      return new Promise<void>((resolve, reject) =>
        setTimeout(() => {
          if (this.failOnContextChange) {
            reject(new Error(ERR_MESSAGE));
          } else {
            resolve();
          }
        }, this.asyncDelay),
      );
    } else if (this.failOnContextChange) {
      throw new Error(ERR_MESSAGE);
    }
  }
}

describe('Events', () => {
  // set timeouts short for this suite.
  jest.setTimeout(TIMEOUT);
  let domain = uuid();

  afterEach(async () => {
    await OpenFeature.clearProviders();
    OpenFeature.clearHandlers();
    jest.clearAllMocks();
    domain = uuid();
    // hacky, but it's helpful to clear the handlers between tests
    /* eslint-disable @typescript-eslint/no-explicit-any */
    (OpenFeature as any)._clientEventHandlers = new Map();
    /* eslint-disable @typescript-eslint/no-explicit-any */
    (OpenFeature as any)._clientEvents = new Map();
  });

  beforeEach(() => {
    OpenFeature.setProvider(NOOP_PROVIDER);
  });

  describe('Requirement 5.1.1', () => {
    describe('provider implements events', () => {
      it('The provider defines a mechanism for signalling the occurrence of an event`PROVIDER_READY`', (done) => {
        const provider = new MockProvider();
        const client = OpenFeature.getClient(domain);
        client.addHandler(ProviderEvents.Ready, () => {
          try {
            expect(client.metadata.providerMetadata.name).toBe(provider.metadata.name);
            expect(provider.initialize).toHaveBeenCalled();
            done();
          } catch (err) {
            done(err);
          }
        });
        OpenFeature.setProvider(domain, provider);
      });

      it('It defines a mechanism for signalling `PROVIDER_ERROR`', (done) => {
        //make sure an error event is fired when initialize promise reject
        const provider = new MockProvider({ failOnInit: true });
        const client = OpenFeature.getClient(domain);

        client.addHandler(ProviderEvents.Error, () => {
          try {
            expect(client.metadata.providerMetadata.name).toBe(provider.metadata.name);
            expect(provider.initialize).toHaveBeenCalled();
            done();
          } catch (err) {
            done(err);
          }
        });

        OpenFeature.setProvider(domain, provider);
      });
    });

    describe('provider does not implement events', () => {
      it('The provider defines a mechanism for signalling the occurrence of an event`PROVIDER_READY`', (done) => {
        const provider = new MockProvider({ enableEvents: false });
        const client = OpenFeature.getClient(domain);

        client.addHandler(ProviderEvents.Ready, () => {
          try {
            expect(client.metadata.providerMetadata.name).toBe(provider.metadata.name);
            done();
          } catch (err) {
            done(err);
          }
        });

        OpenFeature.setProvider(domain, provider);
      });

      it('It defines a mechanism for signalling `PROVIDER_ERROR`', (done) => {
        const provider = new MockProvider({ enableEvents: false, failOnInit: true });
        const client = OpenFeature.getClient(domain);

        client.addHandler(ProviderEvents.Error, () => {
          try {
            expect(client.metadata.providerMetadata.name).toBe(provider.metadata.name);
            expect(provider.initialize).toHaveBeenCalled();
            done();
          } catch (err) {
            done(err);
          }
        });

        OpenFeature.setProvider(domain, provider);
      });
    });
  });

  describe('Requirement 5.1.2', () => {
    it('When a provider signals the occurrence of a particular event, the associated client and API event handlers run', (done) => {
      const provider = new MockProvider();
      const client = OpenFeature.getClient(domain);

      Promise.all([
        new Promise<void>((resolve) => {
          client.addHandler(ProviderEvents.Error, () => {
            resolve();
          });
        }),
        new Promise<void>((resolve) => {
          OpenFeature.addHandler(ProviderEvents.Error, () => {
            resolve();
          });
        }),
      ]).then(() => {
        done();
      });

      OpenFeature.setProvider(domain, provider);
      provider.events?.emit(ProviderEvents.Error);
    });
  });

  describe('Requirement 5.1.3', () => {
    it('When a provider signals the occurrence of a particular event, event handlers on clients which are not associated with that provider do not run', (done) => {
      const provider = new MockProvider();
      const client0 = OpenFeature.getClient(domain);
      const client1 = OpenFeature.getClient(domain + '1');

      const client1Handler = jest.fn();
      const client0Handler = () => {
        expect(client1Handler).not.toHaveBeenCalled();
        done();
      };

      client0.addHandler(ProviderEvents.Ready, client0Handler);
      client1.addHandler(ProviderEvents.Ready, client1Handler);

      OpenFeature.setProvider(domain, provider);
    });

    it('anonymous provider with anonymous client should run non-init events', (done) => {
      const defaultProvider = new MockProvider({
        failOnInit: false,
        name: 'default',
      });

      // get a anon client
      const anonClient = OpenFeature.getClient();
      anonClient.addHandler(ProviderEvents.ConfigurationChanged, () => {
        done();
      });

      // set the default provider
      OpenFeature.setProvider(defaultProvider);

      // fire events
      defaultProvider.events?.emit(ProviderEvents.ConfigurationChanged);
    });

    it('anonymous provider with anonymous client should run init events', (done) => {
      const defaultProvider = new MockProvider({
        failOnInit: false,
        name: 'default',
      });

      // get a anon client
      const anonClient = OpenFeature.getClient();
      anonClient.addHandler(ProviderEvents.Ready, () => {
        done();
      });

      // set the default provider
      OpenFeature.setProvider(defaultProvider);
    });

    it('anonymous provider with named client should run non-init events', (done) => {
      const defaultProvider = new MockProvider({
        failOnInit: false,
        name: 'default',
      });
      const unboundName = 'some-new-unbound-name';

      // get a client using the default because it has not other mapping
      const unBoundClient = OpenFeature.getClient(unboundName);
      unBoundClient.addHandler(ProviderEvents.ConfigurationChanged, () => {
        done();
      });

      // set the default provider
      OpenFeature.setProvider(defaultProvider);

      // fire events
      defaultProvider.events?.emit(ProviderEvents.ConfigurationChanged);
    });

    it('anonymous provider with named client should run init events', (done) => {
      const defaultProvider = new MockProvider({
        failOnInit: false,
        name: 'default',
      });
      const unboundName = 'some-other-unbound-name';

      // get a client using the default because it has not other mapping
      const unBoundClient = OpenFeature.getClient(unboundName);
      unBoundClient.addHandler(ProviderEvents.Ready, () => {
        done();
      });

      // set the default provider
      OpenFeature.setProvider(defaultProvider);
    });

    it('un-bound client event handlers still run after new provider set', (done) => {
      const defaultProvider = new MockProvider({ name: 'default' });
      const namedProvider = new MockProvider();
      const unboundName = 'unboundName';
      const boundName = 'boundName';

      // set the default provider
      OpenFeature.setProvider(defaultProvider);

      // get a client using the default because it has not other mapping
      const unBoundClient = OpenFeature.getClient(unboundName);
      unBoundClient.addHandler(ProviderEvents.ConfigurationChanged, () => {
        done();
      });

      // get a client and assign a provider to it
      OpenFeature.setProvider(boundName, namedProvider);
      OpenFeature.getClient(boundName);

      // fire events
      defaultProvider.events?.emit(ProviderEvents.ConfigurationChanged);
    });

    it('handler added while while provider initializing runs', (done) => {
      const provider = new MockProvider({
        name: 'race',
        asyncDelay: TIMEOUT / 2,
      });

      // set the default provider
      OpenFeature.setProvider(provider);
      const client = OpenFeature.getClient();

      // add a handler while the provider is starting
      client.addHandler(ProviderEvents.Ready, () => {
        done();
      });
    });

    it('PROVIDER_ERROR events populates the message field', (done) => {
      const provider = new MockProvider({ failOnInit: true });
      const client = OpenFeature.getClient(domain);

      client.addHandler(ProviderEvents.Error, (details) => {
        expect(details?.message).toBeDefined();
        done();
      });

      OpenFeature.setProvider(domain, provider);
    });
  });

  describe('Requirement 5.2.1,', () => {
    it('The client provides a function for associating handler functions with a particular provider event type', () => {
      const client = OpenFeature.getClient(domain);
      expect(client.addHandler).toBeDefined();
    });
  });

  describe('Requirement 5.2.2,', () => {
    it('The API provides a function for associating handler functions with a particular provider event type', () => {
      expect(OpenFeature.addHandler).toBeDefined();
    });
  });

  describe('Requirement 5.2.3,', () => {
    it('The event details MUST contain the provider name associated with the event.', (done) => {
      const providerName = '5.2.3';
      const provider = new MockProvider({ name: providerName });
      const client = OpenFeature.getClient(domain);

      client.addHandler(ProviderEvents.Ready, (details) => {
        expect(details?.providerName).toEqual(providerName);
        expect(details?.clientName).toEqual(domain);
        expect(details?.domain).toEqual(domain);
        done();
      });

      OpenFeature.setProvider(domain, provider);
    });

    it('The event details contain the client name associated with the event in the client', (done) => {
      const provider = new MockProvider();
      const client = OpenFeature.getClient(domain);

      client.addHandler(ProviderEvents.Ready, (details) => {
        expect(details?.clientName).toEqual(domain);
        expect(details?.domain).toEqual(domain);
        done();
      });

      OpenFeature.setProvider(domain, provider);
    });
  });

  describe('Requirement 5.2.4', () => {
    it('The handler function accepts a event details parameter.', (done) => {
      const details: StaleEvent = { message: 'message' };
      const provider = new MockProvider();
      const client = OpenFeature.getClient(domain);

      client.addHandler(ProviderEvents.Stale, (givenDetails) => {
        expect(givenDetails?.message).toEqual(details.message);
        done();
      });

      OpenFeature.setProvider(domain, provider);
      provider.events?.emit(ProviderEvents.Stale, details);
    });
  });

  describe('Requirement 5.2.5', () => {
    it('If a handler function terminates abnormally, other handler functions run', (done) => {
      const provider = new MockProvider();
      const client = OpenFeature.getClient(domain);

      const handler0 = jest.fn(() => {
        throw new Error('Error during initialization');
      });

      const handler1 = () => {
        expect(handler0).toHaveBeenCalled();
        done();
      };

      client.addHandler(ProviderEvents.Ready, handler0);
      client.addHandler(ProviderEvents.Ready, handler1);

      OpenFeature.setProvider(domain, provider);
    });
  });

  describe('Requirement 5.2.6 ', () => {
    it('Event handlers MUST persist across `provider` changes.', (done) => {
      const provider1 = new MockProvider({ name: 'provider-1' });
      const provider2 = new MockProvider({ name: 'provider-2' });
      const client = OpenFeature.getClient(domain);

      let counter = 0;
      client.addHandler(ProviderEvents.Ready, () => {
        if (client.metadata.providerMetadata.name === provider1.metadata.name) {
          OpenFeature.setProvider(domain, provider2);
          counter++;
        } else {
          expect(counter).toBeGreaterThan(0);
          expect(client.metadata.providerMetadata.name).toBe(provider2.metadata.name);
          if (counter == 1) {
            done();
          }
        }
      });

      OpenFeature.setProvider(domain, provider1);
    });
  });

  describe('Requirement 5.2.7 ', () => {
    it('The API provides a function allowing the removal of event handlers', () => {
      const handler = jest.fn();
      const eventType = ProviderEvents.Stale;

      OpenFeature.addHandler(eventType, handler);
      expect(OpenFeature.getHandlers(eventType)).toHaveLength(1);
      OpenFeature.removeHandler(eventType, handler);
      expect(OpenFeature.getHandlers(eventType)).toHaveLength(0);
    });

    it('The event handler can be removed using an abort signal', () => {
      const abortController = new AbortController();
      const handler1 = jest.fn();
      const handler2 = jest.fn();
      const eventType = ProviderEvents.Stale;

      OpenFeature.addHandler(eventType, handler1, { signal: abortController.signal });
      OpenFeature.addHandler(eventType, handler2);
      expect(OpenFeature.getHandlers(eventType)).toHaveLength(2);

      abortController.abort();
      expect(OpenFeature.getHandlers(eventType)).toHaveLength(1);
    });

    it('The API provides a function allowing the removal of event handlers from client', () => {
      const client = OpenFeature.getClient(domain);
      const handler = jest.fn();
      const eventType = ProviderEvents.Stale;

      client.addHandler(eventType, handler);
      expect(client.getHandlers(eventType)).toHaveLength(1);
      client.removeHandler(eventType, handler);
      expect(client.getHandlers(eventType)).toHaveLength(0);
    });

    it('The event handler on the client can be removed using an abort signal', () => {
      const abortController = new AbortController();
      const client = OpenFeature.getClient(domain);
      const handler1 = jest.fn();
      const handler2 = jest.fn();
      const eventType = ProviderEvents.Stale;

      client.addHandler(eventType, handler1, { signal: abortController.signal });
      client.addHandler(eventType, handler2);
      expect(client.getHandlers(eventType)).toHaveLength(2);

      abortController.abort();
      expect(client.getHandlers(eventType)).toHaveLength(1);
    });
  });

  describe('Requirement 5.3.1', () => {
    it('If the provider `initialize` function terminates normally, `PROVIDER_READY` handlers MUST run', (done) => {
      const provider = new MockProvider();
      const client = OpenFeature.getClient(domain);

      client.addHandler(ProviderEvents.Ready, () => {
        done();
      });

      OpenFeature.setProvider(domain, provider);
    });
  });

  describe('Requirement 5.3.2', () => {
    it('If the provider `initialize` function terminates abnormally, `PROVIDER_ERROR` handlers MUST run.', (done) => {
      const provider = new MockProvider({ failOnInit: true });
      const client = OpenFeature.getClient(domain);

      client.addHandler(ProviderEvents.Error, () => {
        done();
      });

      OpenFeature.setProvider(domain, provider);
    });

    it('It defines a mechanism for signalling `PROVIDER_CONFIGURATION_CHANGED`', (done) => {
      const provider = new MockProvider();
      const client = OpenFeature.getClient(domain);
      const changedFlag = 'fake-flag';

      client.addHandler(ProviderEvents.ConfigurationChanged, (details) => {
        expect(details?.flagsChanged?.length).toEqual(1);
        expect(details?.flagsChanged).toEqual([changedFlag]);
        done();
      });

      OpenFeature.setProvider(domain, provider);
      // emit a change event from the mock provider
      provider.events?.emit(ProviderEvents.ConfigurationChanged, { flagsChanged: [changedFlag] });
    });

    it('It allows iteration over all event types', () => {
      // just a typings test; it should be possible to iterate over a collection of ProviderEvents,
      const client = OpenFeature.getClient(domain);
      const providerEvents: ProviderEvents[] = [];

      providerEvents.forEach((e) => {
        client.addHandler(e, () => {});
      });
    });
  });

  describe('Requirement 5.3.3', () => {
    describe('API', () => {
      describe('Handlers attached after the provider is already in the associated state, MUST run immediately.', () => {
        it('Ready', (done) => {
          const provider = new MockProvider({ hasInitialize: false });

          OpenFeature.setProviderAndWait(domain, provider).then(() => {
            OpenFeature.addHandler(ProviderEvents.Ready, () => {
              done();
            });
          });
        });

        it('Error', (done) => {
          const provider = new MockProvider({ failOnInit: true });

          OpenFeature.setProviderAndWait(domain, provider).catch(() => {
            OpenFeature.addHandler(ProviderEvents.Error, () => {
              done();
            });
          });
        });
      });
    });

    describe('client', () => {
      describe('Handlers attached after the provider is already in the associated state, MUST run immediately.', () => {
        it('Ready', (done) => {
          const provider = new MockProvider({ hasInitialize: false });
          const client = OpenFeature.getClient(domain);

          OpenFeature.setProviderAndWait(domain, provider).then(() => {
            client.addHandler(ProviderEvents.Ready, () => {
              done();
            });
          });
        });

        it('Error', (done) => {
          const provider = new MockProvider({ failOnInit: true });
          const client = OpenFeature.getClient(domain);

          OpenFeature.setProviderAndWait(domain, provider).catch(() => {
            client.addHandler(ProviderEvents.Error, () => {
              done();
            });
          });
        });
      });
    });
  });

  describe('Requirement 5.3.4.1', () => {
    describe('API', () => {
      describe('provider has context changed handler', () => {
        it('Reconciling and ContextChanged are emitted', async () => {
          const provider = new MockProvider({ hasInitialize: false, hasContextChanged: true });

          const handler = jest.fn(() => {});

          await OpenFeature.setProviderAndWait(domain, provider);
          OpenFeature.addHandler(ProviderEvents.Reconciling, handler);
          OpenFeature.addHandler(ProviderEvents.ContextChanged, handler);
          await OpenFeature.setContext(domain, {});

          expect(handler).toHaveBeenCalledTimes(2);
        });

        it('Reconciling events are not emitted for synchronous onContextChange operations', async () => {
          const provider = new MockProvider({
            hasInitialize: false,
            hasContextChanged: true,
            asyncContextChangedHandler: false,
          });

          const reconcileHandler = jest.fn(() => {});
          const changedEventHandler = jest.fn(() => {});

          await OpenFeature.setProviderAndWait(domain, provider);
          OpenFeature.addHandler(ProviderEvents.Reconciling, reconcileHandler);
          OpenFeature.addHandler(ProviderEvents.ContextChanged, changedEventHandler);
          await OpenFeature.setContext(domain, {});

          expect(reconcileHandler).not.toHaveBeenCalled();
          expect(changedEventHandler).toHaveBeenCalledTimes(1);
        });
      });

      describe('provider has no context changed handler', () => {
        it('only ContextChanged is emitted', async () => {
          const provider = new MockProvider({ hasInitialize: false, hasContextChanged: false });

          const handler = jest.fn(() => {});

          await OpenFeature.setProviderAndWait(domain, provider);
          OpenFeature.addHandler(ProviderEvents.Reconciling, handler); // this should not be called
          OpenFeature.addHandler(ProviderEvents.ContextChanged, handler);
          await OpenFeature.setContext(domain, {});

          expect(handler).toHaveBeenCalledTimes(1);
        });
      });
    });

    describe('client', () => {
      describe('provider has context changed handler', () => {
        it('Stale and ContextChanged are emitted', async () => {
          const provider = new MockProvider({ hasInitialize: false, hasContextChanged: true });

          const handler = jest.fn(() => {});
          const client = OpenFeature.getClient(domain);

          await OpenFeature.setProviderAndWait(domain, provider);
          client.addHandler(ProviderEvents.Reconciling, handler);
          client.addHandler(ProviderEvents.ContextChanged, handler);
          await OpenFeature.setContext(domain, {});

          expect(handler).toHaveBeenCalledTimes(2);
        });
      });

      describe('provider has no context changed handler', () => {
        it('only ContextChanged is emitted', async () => {
          const provider = new MockProvider({ hasInitialize: false, hasContextChanged: false });

          const handler = jest.fn(() => {});
          const client = OpenFeature.getClient(domain);

          await OpenFeature.setProviderAndWait(domain, provider);
          client.addHandler(ProviderEvents.Reconciling, handler); // this should not be called
          client.addHandler(ProviderEvents.ContextChanged, handler);
          await OpenFeature.setContext(domain, {});

          expect(handler).toHaveBeenCalledTimes(1);
        });
      });
    });
  });

  describe('Requirement 5.3.4.2, 5.3.4.3', () => {
    describe('API', () => {
      describe('context set for same client', () => {
        it("If the provider's `on context changed` function terminates normally, associated `PROVIDER_CONTEXT_CHANGED` handlers MUST run.", (done) => {
          const provider = new MockProvider({ hasInitialize: false });

          OpenFeature.setProvider(domain, provider);
          OpenFeature.setContext(domain, {});

          const handler = (details?: EventDetails) => {
            try {
              expect(details?.clientName).toEqual(domain);
              expect(details?.domain).toEqual(domain);
              expect(details?.providerName).toEqual(provider.metadata.name);
              done();
            } catch (e) {
              done(e);
            }
          };

          OpenFeature.addHandler(ProviderEvents.ContextChanged, handler);
        });

        it("If the provider's `on context changed` function terminates abnormally, associated `PROVIDER_ERROR` handlers MUST run.", (done) => {
          const provider = new MockProvider({ hasInitialize: false, failOnContextChange: true });

          OpenFeature.setProvider(domain, provider);
          OpenFeature.setContext(domain, {});

          const handler = (details?: EventDetails) => {
            try {
              expect(details?.clientName).toEqual(domain);
              expect(details?.domain).toEqual(domain);
              expect(details?.providerName).toEqual(provider.metadata.name);
              done();
            } catch (e) {
              done(e);
            }
          };

          OpenFeature.addHandler(ProviderEvents.Error, handler);
        });
      });

      describe('context set for different client', () => {
        it("If the provider's `on context changed` function terminates normally, associated `PROVIDER_CONTEXT_CHANGED` handlers MUST run.", (done) => {
          const provider = new MockProvider({ hasInitialize: false });
          let runCount = 0;

          OpenFeature.setProvider(domain, provider);

          // expect 2 runs, since 2 providers are impacted by this context change (global)
          const handler = (details?: EventDetails) => {
            try {
              runCount++;
              // one run should be global
              if (details?.domain === undefined) {
                expect(details?.providerName).toEqual(OpenFeature.getProviderMetadata().name);
              } else if (details?.domain === domain) {
                // one run should be for client
                expect(details?.clientName).toEqual(domain);
                expect(details?.domain).toEqual(domain);
                expect(details?.providerName).toEqual(provider.metadata.name);
              }
              if (runCount == 2) {
                done();
              }
            } catch (e) {
              done(e);
            }
          };

          OpenFeature.addHandler(ProviderEvents.ContextChanged, handler);
          OpenFeature.setContext({});
        });

        it("If the provider's `on context changed` function terminates abnormally, associated `PROVIDER_ERROR` handlers MUST run.", (done) => {
          const provider = new MockProvider({ hasInitialize: false, failOnContextChange: true });

          OpenFeature.setProvider(domain, provider);

          const handler = (details?: EventDetails) => {
            try {
              // expect only one error run, because only one provider throws
              expect(details?.clientName).toEqual(domain);
              expect(details?.domain).toEqual(domain);
              expect(details?.providerName).toEqual(provider.metadata.name);
              expect(details?.message).toBeTruthy();
              done();
            } catch (e) {
              done(e);
            }
          };

          OpenFeature.addHandler(ProviderEvents.Error, handler);
          OpenFeature.setContext({});
        });
      });
    });

    describe('client', () => {
      it("If the provider's `on context changed` function terminates normally, associated `PROVIDER_CONTEXT_CHANGED` handlers MUST run.", (done) => {
        const provider = new MockProvider({ hasInitialize: false });
        const client = OpenFeature.getClient(domain);

        OpenFeature.setProvider(domain, provider);

        const handler = (details?: EventDetails) => {
          try {
            expect(details?.clientName).toEqual(domain);
            expect(details?.domain).toEqual(domain);
            expect(details?.providerName).toEqual(provider.metadata.name);
            done();
          } catch (e) {
            done(e);
          }
        };

        client.addHandler(ProviderEvents.ContextChanged, handler);
        OpenFeature.setContext(domain, {});
      });

      it("If the provider's `on context changed` function terminates abnormally, associated `PROVIDER_ERROR` handlers MUST run.", (done) => {
        const provider = new MockProvider({ hasInitialize: false, failOnContextChange: true });
        const client = OpenFeature.getClient(domain);

        OpenFeature.setProvider(domain, provider);

        const handler = (details?: EventDetails) => {
          try {
            expect(details?.clientName).toEqual(domain);
            expect(details?.domain).toEqual(domain);
            expect(details?.providerName).toEqual(provider.metadata.name);
            expect(details?.message).toBeTruthy();
            done();
          } catch (e) {
            done(e);
          }
        };

        client.addHandler(ProviderEvents.Error, handler);
        OpenFeature.setContext(domain, {});
      });
    });

    describe('reentrant invocations', () => {
      it('only fire one terminal event', async () => {
        // provider context change will take 100ms
        const provider = new MockProvider({ hasInitialize: false, asyncDelay: 100 });
        const client = OpenFeature.getClient(domain);
        let runs = 0;

        OpenFeature.setProvider(domain, provider);

        const handler = () => {
          runs++;
        };

        client.addHandler(ProviderEvents.ContextChanged, handler);

        // update context change twice
        await Promise.all([OpenFeature.setContext(domain, {}), OpenFeature.setContext(domain, {})]);

        // should only have run once
        expect(runs).toEqual(1);
      });
    });
  });

  describe('Requirement 5.3.5', () => {
    it('provider events update status', async () => {
      // provider context change will take 100ms
      const provider = new MockProvider({ hasInitialize: false });
      OpenFeature.setProviderAndWait(domain, provider);
      const client = OpenFeature.getClient(domain);
      provider.events?.emit(ProviderEvents.Stale);
      expect(client.providerStatus).toEqual(ProviderStatus.STALE);

      provider.events?.emit(ProviderEvents.Ready);
      expect(client.providerStatus).toEqual(ProviderStatus.READY);

      provider.events?.emit(ProviderEvents.Error);
      expect(client.providerStatus).toEqual(ProviderStatus.ERROR);
    });
  });

  describe('Provider lifecycle event ownership', () => {
    it('opted-in web provider owns READY, RECONCILING, CONTEXT_CHANGED, and ERROR events', async () => {
      const readySpy = jest.fn();
      const reconcilingSpy = jest.fn();
      const contextChangedSpy = jest.fn();
      const errorSpy = jest.fn();

      const provider: Provider = {
        metadata: { name: 'owned-web' },
        runsOn: 'client',
        emitsLifecycleEvents: true,
        events: new OpenFeatureEventEmitter(),
        async initialize() {
          this.events?.emit(ProviderEvents.Ready);
        },
        async onContextChange() {
          this.events?.emit(ProviderEvents.Reconciling);
          expect(OpenFeature.getClient(domain).providerStatus).toEqual(ProviderStatus.RECONCILING);
          this.events?.emit(ProviderEvents.ContextChanged);
        },
        resolveBooleanEvaluation: () => ({ value: true }),
        resolveStringEvaluation: () => ({ value: 'a' }),
        resolveNumberEvaluation: () => ({ value: 1 }),
        resolveObjectEvaluation: <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      const client = OpenFeature.getClient(domain);
      client.addHandler(ProviderEvents.Ready, readySpy);
      client.addHandler(ProviderEvents.Reconciling, reconcilingSpy);
      client.addHandler(ProviderEvents.ContextChanged, contextChangedSpy);
      client.addHandler(ProviderEvents.Error, errorSpy);

      await OpenFeature.setProviderAndWait(domain, provider);
      await OpenFeature.setContext(domain, { targetingKey: 'user-1' });
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(readySpy).toHaveBeenCalledTimes(1);
      expect(reconcilingSpy).toHaveBeenCalledTimes(1);
      expect(contextChangedSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy).not.toHaveBeenCalled();
      expect(client.providerStatus).toEqual(ProviderStatus.READY);
    });

    it('opted-in web provider emitting ERROR during onContextChange does not synthesize ContextChanged', async () => {
      const contextChangedSpy = jest.fn();
      const errorSpy = jest.fn();

      const provider: Provider = {
        metadata: { name: 'owned-web-ctx-error' },
        runsOn: 'client',
        emitsLifecycleEvents: true,
        events: new OpenFeatureEventEmitter(),
        async initialize() {
          this.events?.emit(ProviderEvents.Ready);
        },
        async onContextChange() {
          this.events?.emit(ProviderEvents.Reconciling);
          this.events?.emit(ProviderEvents.Error, { message: 'reconcile failed' });
        },
        resolveBooleanEvaluation: () => ({ value: true }),
        resolveStringEvaluation: () => ({ value: 'a' }),
        resolveNumberEvaluation: () => ({ value: 1 }),
        resolveObjectEvaluation: <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      const client = OpenFeature.getClient(domain);
      client.addHandler(ProviderEvents.ContextChanged, contextChangedSpy);
      client.addHandler(ProviderEvents.Error, errorSpy);

      await OpenFeature.setProviderAndWait(domain, provider);
      await OpenFeature.setContext(domain, { targetingKey: 'user-2' });
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(contextChangedSpy).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(client.providerStatus).toEqual(ProviderStatus.ERROR);
    });

    it('InMemoryProvider subclass adding only onContextChange preserves legacy context events and avoids duplicate Ready', async () => {
      const { InMemoryProvider } = await import('../src');
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        class LegacyContextSubclass extends InMemoryProvider {
          async onContextChange(): Promise<void> {
            await new Promise((resolve) => setTimeout(resolve, 5));
          }
        }

        const provider = new LegacyContextSubclass();
        expect(provider.emitsLifecycleEvents).toBe(false);

        const readySpy = jest.fn();
        const reconcilingSpy = jest.fn();
        const contextChangedSpy = jest.fn();
        const client = OpenFeature.getClient(domain);
        client.addHandler(ProviderEvents.Ready, readySpy);
        client.addHandler(ProviderEvents.Reconciling, reconcilingSpy);
        client.addHandler(ProviderEvents.ContextChanged, contextChangedSpy);

        await OpenFeature.setProviderAndWait(domain, provider);
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(readySpy).toHaveBeenCalledTimes(1);

        await OpenFeature.setContext(domain, { targetingKey: 'user-3' });
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(reconcilingSpy).toHaveBeenCalledTimes(1);
        expect(contextChangedSpy).toHaveBeenCalledTimes(1);
        expect(client.providerStatus).toEqual(ProviderStatus.READY);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('suppresses superseded legacy initialization Error when a handler runs sync setContext to READY', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const domainA = domain + '-sync-ctx-ready-a';
        const domainB = domain + '-sync-ctx-ready-b';
        let rejectInit!: (err: Error) => void;
        const provider: Provider = {
          metadata: { name: 'legacy-sync-ctx-ready' },
          runsOn: 'client',
          events: new OpenFeatureEventEmitter(),
          initialize: () =>
            new Promise<void>((_, reject) => {
              rejectInit = reject;
            }),
          onContextChange: () => {},
          resolveBooleanEvaluation: () => ({ value: true }),
          resolveStringEvaluation: () => ({ value: 'a' }),
          resolveNumberEvaluation: () => ({ value: 1 }),
          resolveObjectEvaluation: <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
        };

        const clientBErrorSpy = jest.fn();
        const clientBContextChangedSpy = jest.fn();
        const apiErrorSpy = jest.fn();
        OpenFeature.getClient(domainA).addHandler(ProviderEvents.Error, () => {
          void OpenFeature.setContext(domainB, { targetingKey: 'recovered' });
        });
        OpenFeature.getClient(domainB).addHandler(ProviderEvents.Error, clientBErrorSpy);
        OpenFeature.getClient(domainB).addHandler(ProviderEvents.ContextChanged, clientBContextChangedSpy);
        OpenFeature.addHandler(ProviderEvents.Error, apiErrorSpy);

        try {
          const waitA = OpenFeature.setProviderAndWait(domainA, provider);
          const waitB = OpenFeature.setProviderAndWait(domainB, provider);
          rejectInit(new Error('init failed'));
          await expect(Promise.all([waitA, waitB])).rejects.toThrow('init failed');
          await new Promise((resolve) => setTimeout(resolve, 10));

          expect(OpenFeature.getClient(domainB).providerStatus).toEqual(ProviderStatus.READY);
          expect(clientBContextChangedSpy).toHaveBeenCalledTimes(1);
          expect(clientBErrorSpy).not.toHaveBeenCalled();
          expect(apiErrorSpy).toHaveBeenCalledTimes(1);
        } finally {
          OpenFeature.removeHandler(ProviderEvents.Error, apiErrorSpy);
        }
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('suppresses superseded legacy initialization Ready when a handler runs sync setContext that throws', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const domainA = domain + '-sync-ctx-err-a';
        const domainB = domain + '-sync-ctx-err-b';
        let resolveInit!: () => void;
        let shouldThrowOnContextChange = false;
        const provider: Provider = {
          metadata: { name: 'legacy-sync-ctx-err' },
          runsOn: 'client',
          events: new OpenFeatureEventEmitter(),
          initialize: () =>
            new Promise<void>((resolve) => {
              resolveInit = resolve;
            }),
          onContextChange: () => {
            if (shouldThrowOnContextChange) {
              throw new Error('sync context failure');
            }
          },
          resolveBooleanEvaluation: () => ({ value: true }),
          resolveStringEvaluation: () => ({ value: 'a' }),
          resolveNumberEvaluation: () => ({ value: 1 }),
          resolveObjectEvaluation: <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
        };

        const clientBReadySpy = jest.fn();
        const clientBErrorSpy = jest.fn();
        const clientBContextChangedSpy = jest.fn();
        const apiReadySpy = jest.fn();
        OpenFeature.getClient(domainA).addHandler(ProviderEvents.Ready, () => {
          shouldThrowOnContextChange = true;
          void OpenFeature.setContext(domainB, { targetingKey: 'broken' });
        });
        OpenFeature.getClient(domainB).addHandler(ProviderEvents.Ready, clientBReadySpy);
        OpenFeature.getClient(domainB).addHandler(ProviderEvents.Error, clientBErrorSpy);
        OpenFeature.getClient(domainB).addHandler(ProviderEvents.ContextChanged, clientBContextChangedSpy);
        OpenFeature.addHandler(ProviderEvents.Ready, apiReadySpy);

        try {
          const waitA = OpenFeature.setProviderAndWait(domainA, provider);
          const waitB = OpenFeature.setProviderAndWait(domainB, provider);
          resolveInit();
          await Promise.all([waitA, waitB]);
          await new Promise((resolve) => setTimeout(resolve, 10));

          expect(OpenFeature.getClient(domainB).providerStatus).toEqual(ProviderStatus.ERROR);
          expect(clientBErrorSpy).toHaveBeenCalledTimes(1);
          expect(clientBReadySpy).not.toHaveBeenCalled();
          expect(apiReadySpy).toHaveBeenCalledTimes(1);

          shouldThrowOnContextChange = false;
          await OpenFeature.setContext(domainB, { targetingKey: 'recovered' });
          await new Promise((resolve) => setTimeout(resolve, 10));
          expect(clientBContextChangedSpy).toHaveBeenCalledTimes(1);
          expect(OpenFeature.getClient(domainB).providerStatus).toEqual(ProviderStatus.READY);
        } finally {
          OpenFeature.removeHandler(ProviderEvents.Ready, apiReadySpy);
        }
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('preserves each unbound named client domain when default provider emits an event', async () => {
      const provider = new MockProvider({ hasInitialize: false });
      const namedDomain = domain + '-unbound-named';
      await OpenFeature.setProviderAndWait(provider);

      const defaultDetails: (EventDetails | undefined)[] = [];
      const namedDetails: (EventDetails | undefined)[] = [];
      const apiDetails: (EventDetails | undefined)[] = [];
      const defaultClient = OpenFeature.getClient();
      const namedClient = OpenFeature.getClient(namedDomain);

      const defaultHandler = (details?: EventDetails) => defaultDetails.push(details);
      const namedHandler = (details?: EventDetails) => namedDetails.push(details);
      const apiHandler = (details?: EventDetails) => apiDetails.push(details);

      defaultClient.addHandler(ProviderEvents.Stale, defaultHandler);
      namedClient.addHandler(ProviderEvents.Stale, namedHandler);
      OpenFeature.addHandler(ProviderEvents.Stale, apiHandler);

      try {
        provider.events?.emit(ProviderEvents.Stale);
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(namedDetails).toHaveLength(1);
        expect(namedDetails[0]?.clientName).toEqual(namedDomain);
        expect(namedDetails[0]?.domain).toEqual(namedDomain);
        expect(defaultDetails).toHaveLength(1);
        expect(defaultDetails[0]?.clientName).toBeUndefined();
        expect(defaultDetails[0]?.domain).toBeUndefined();
        expect(apiDetails).toHaveLength(1);
        expect(apiDetails[0]?.clientName).toBeUndefined();
        expect(apiDetails[0]?.domain).toBeUndefined();
      } finally {
        defaultClient.removeHandler(ProviderEvents.Stale, defaultHandler);
        namedClient.removeHandler(ProviderEvents.Stale, namedHandler);
        OpenFeature.removeHandler(ProviderEvents.Stale, apiHandler);
      }
    });

    it('does not cancel remaining ConfigurationChanged deliveries when a handler emits a lifecycle event', async () => {
      const domainA = domain + '-cfg-a';
      const domainB = domain + '-cfg-b';
      const provider = new MockProvider({ hasInitialize: false });
      await OpenFeature.setProviderAndWait(domainA, provider);
      await OpenFeature.setProviderAndWait(domainB, provider);

      const clientAConfigSpy = jest.fn(() => {
        provider.events?.emit(ProviderEvents.Ready);
      });
      const clientBConfigSpy = jest.fn();
      const apiConfigSpy = jest.fn();

      const clientA = OpenFeature.getClient(domainA);
      const clientB = OpenFeature.getClient(domainB);
      clientA.addHandler(ProviderEvents.ConfigurationChanged, clientAConfigSpy);
      clientB.addHandler(ProviderEvents.ConfigurationChanged, clientBConfigSpy);
      OpenFeature.addHandler(ProviderEvents.ConfigurationChanged, apiConfigSpy);

      try {
        provider.events?.emit(ProviderEvents.ConfigurationChanged, { flagsChanged: ['flag-a'] });
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(clientAConfigSpy).toHaveBeenCalledTimes(1);
        expect(clientBConfigSpy).toHaveBeenCalledTimes(1);
        expect(apiConfigSpy).toHaveBeenCalledTimes(2);
      } finally {
        clientA.removeHandler(ProviderEvents.ConfigurationChanged, clientAConfigSpy);
        clientB.removeHandler(ProviderEvents.ConfigurationChanged, clientBConfigSpy);
        OpenFeature.removeHandler(ProviderEvents.ConfigurationChanged, apiConfigSpy);
      }
    });

    it('emits Error for a synchronous context-change throw while an earlier async context change is pending', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const testDomain = domain + '-sync-throw-while-pending';
        let resolveFirstChange!: () => void;
        let callCount = 0;
        const provider: Provider = {
          metadata: { name: 'overlap-sync-throw' },
          runsOn: 'client',
          events: new OpenFeatureEventEmitter(),
          onContextChange: () => {
            callCount++;
            if (callCount === 1) {
              return new Promise<void>((resolve) => {
                resolveFirstChange = resolve;
              });
            }
            throw new Error('sync context error');
          },
          resolveBooleanEvaluation: () => ({ value: true }),
          resolveStringEvaluation: () => ({ value: 'a' }),
          resolveNumberEvaluation: () => ({ value: 1 }),
          resolveObjectEvaluation: <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
        };

        await OpenFeature.setProviderAndWait(testDomain, provider);
        const client = OpenFeature.getClient(testDomain);
        const errorSpy = jest.fn();
        const contextChangedSpy = jest.fn();
        client.addHandler(ProviderEvents.Error, errorSpy);
        client.addHandler(ProviderEvents.ContextChanged, contextChangedSpy);

        const firstPromise = OpenFeature.setContext(testDomain, { step: 1 });
        await OpenFeature.setContext(testDomain, { step: 2 });

        expect(client.providerStatus).toEqual(ProviderStatus.ERROR);
        expect(errorSpy).toHaveBeenCalledTimes(1);

        resolveFirstChange();
        await firstPromise;
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(client.providerStatus).toEqual(ProviderStatus.ERROR);
        expect(contextChangedSpy).not.toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('emits ContextChanged once when a newer overlapping context change succeeds before an earlier pending one settles', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const testDomain = domain + '-overlap-second-finishes-first';
        let resolveFirstChange!: () => void;
        let callCount = 0;
        const provider: Provider = {
          metadata: { name: 'overlap-out-of-order-success' },
          runsOn: 'client',
          events: new OpenFeatureEventEmitter(),
          onContextChange: () => {
            callCount++;
            if (callCount === 1) {
              return new Promise<void>((resolve) => {
                resolveFirstChange = resolve;
              });
            }
            return Promise.resolve();
          },
          resolveBooleanEvaluation: () => ({ value: true }),
          resolveStringEvaluation: () => ({ value: 'a' }),
          resolveNumberEvaluation: () => ({ value: 1 }),
          resolveObjectEvaluation: <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
        };

        await OpenFeature.setProviderAndWait(testDomain, provider);
        const client = OpenFeature.getClient(testDomain);
        const errorSpy = jest.fn();
        const contextChangedSpy = jest.fn();
        client.addHandler(ProviderEvents.Error, errorSpy);
        client.addHandler(ProviderEvents.ContextChanged, contextChangedSpy);

        const firstPromise = OpenFeature.setContext(testDomain, { step: 1 });
        await OpenFeature.setContext(testDomain, { step: 2 });

        expect(client.providerStatus).toEqual(ProviderStatus.READY);
        expect(contextChangedSpy).not.toHaveBeenCalled();

        resolveFirstChange();
        await firstPromise;
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(client.providerStatus).toEqual(ProviderStatus.READY);
        expect(contextChangedSpy).toHaveBeenCalledTimes(1);
        expect(errorSpy).not.toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('emits deferred ContextChanged and ignores stale error when an earlier pending context change rejects after a newer one succeeded', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const testDomain = domain + '-overlap-first-rejects-after-second';
        let rejectFirstChange!: (err: Error) => void;
        let callCount = 0;
        const provider: Provider = {
          metadata: { name: 'overlap-stale-reject' },
          runsOn: 'client',
          events: new OpenFeatureEventEmitter(),
          onContextChange: () => {
            callCount++;
            if (callCount === 1) {
              return new Promise<void>((_, reject) => {
                rejectFirstChange = reject;
              });
            }
            return Promise.resolve();
          },
          resolveBooleanEvaluation: () => ({ value: true }),
          resolveStringEvaluation: () => ({ value: 'a' }),
          resolveNumberEvaluation: () => ({ value: 1 }),
          resolveObjectEvaluation: <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
        };

        await OpenFeature.setProviderAndWait(testDomain, provider);
        const client = OpenFeature.getClient(testDomain);
        const errorSpy = jest.fn();
        const contextChangedSpy = jest.fn();
        client.addHandler(ProviderEvents.Error, errorSpy);
        client.addHandler(ProviderEvents.ContextChanged, contextChangedSpy);

        const firstPromise = OpenFeature.setContext(testDomain, { step: 1 });
        await OpenFeature.setContext(testDomain, { step: 2 });

        expect(client.providerStatus).toEqual(ProviderStatus.READY);

        rejectFirstChange(new Error('stale failure'));
        await firstPromise;
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(client.providerStatus).toEqual(ProviderStatus.READY);
        expect(contextChangedSpy).toHaveBeenCalledTimes(1);
        expect(errorSpy).not.toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('does not leave a legacy provider in RECONCILING when onContextChange triggers a nested setContext before returning', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const testDomain = domain + '-nested-reconcile';
        let outerResolve!: () => void;
        let calls = 0;
        const provider: Provider = {
          metadata: { name: 'nested-legacy-reconcile' },
          runsOn: 'client',
          events: new OpenFeatureEventEmitter(),
          onContextChange: () => {
            calls++;
            if (calls === 1) {
              // Trigger a nested setContext synchronously before returning the outer promise.
              void OpenFeature.setContext(testDomain, { step: 'inner' });
              return new Promise<void>((resolve) => {
                outerResolve = resolve;
              });
            }
            return undefined;
          },
          resolveBooleanEvaluation: () => ({ value: true }),
          resolveStringEvaluation: () => ({ value: 'a' }),
          resolveNumberEvaluation: () => ({ value: 1 }),
          resolveObjectEvaluation: <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
        };

        await OpenFeature.setProviderAndWait(testDomain, provider);
        const client = OpenFeature.getClient(testDomain);
        const reconcilingSpy = jest.fn();
        client.addHandler(ProviderEvents.Reconciling, reconcilingSpy);

        const outerPromise = OpenFeature.setContext(testDomain, { step: 'outer' });
        expect(reconcilingSpy).not.toHaveBeenCalled();
        expect(client.providerStatus).toEqual(ProviderStatus.READY);

        outerResolve();
        await outerPromise;
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(client.providerStatus).toEqual(ProviderStatus.READY);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('preserves status for an owned provider without onContextChange across setContext while still emitting ContextChanged', async () => {
      const testDomain = domain + '-owned-no-handler';
      const events = new OpenFeatureEventEmitter();
      const provider: Provider = {
        metadata: { name: 'owned-no-handler' },
        runsOn: 'client',
        emitsLifecycleEvents: true,
        events,
        initialize: async () => {
          events.emit(ProviderEvents.Ready);
        },
        resolveBooleanEvaluation: () => ({ value: true }),
        resolveStringEvaluation: () => ({ value: 'a' }),
        resolveNumberEvaluation: () => ({ value: 1 }),
        resolveObjectEvaluation: <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      await OpenFeature.setProviderAndWait(testDomain, provider);
      events.emit(ProviderEvents.Error, {
        message: 'fatal runtime error',
        errorCode: ErrorCode.PROVIDER_FATAL,
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      const client = OpenFeature.getClient(testDomain);
      expect(client.providerStatus).toEqual(ProviderStatus.FATAL);

      const contextChangedSpy = jest.fn();
      client.addHandler(ProviderEvents.ContextChanged, contextChangedSpy);

      await OpenFeature.setContext(testDomain, { user: 'alice' });

      expect(client.providerStatus).toEqual(ProviderStatus.FATAL);
      expect(contextChangedSpy).toHaveBeenCalledTimes(1);
    });

    it('preserves deferred ContextChanged without overwriting STALE status when Stale intervenes during overlapping legacy changes', async () => {
      const testDomain = domain + '-stale-deferred';
      const events = new OpenFeatureEventEmitter();
      const resolvers: Array<() => void> = [];
      const provider: Provider = {
        metadata: { name: 'stale-deferred-provider' },
        runsOn: 'client',
        events,
        onContextChange: () =>
          new Promise<void>((resolve) => {
            resolvers.push(resolve);
          }),
        resolveBooleanEvaluation: () => ({ value: true }),
        resolveStringEvaluation: () => ({ value: 'a' }),
        resolveNumberEvaluation: () => ({ value: 1 }),
        resolveObjectEvaluation: <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        await OpenFeature.setProviderAndWait(testDomain, provider);
        const client = OpenFeature.getClient(testDomain);
        const contextChangedSpy = jest.fn();
        client.addHandler(ProviderEvents.ContextChanged, contextChangedSpy);

        const changeA = OpenFeature.setContext(testDomain, { step: 'a' });
        const changeB = OpenFeature.setContext(testDomain, { step: 'b' });

        // B completes first while A is still pending, deferring ContextChanged.
        resolvers[1]();
        await changeB;
        expect(contextChangedSpy).not.toHaveBeenCalled();

        // Provider emits Stale before A settles.
        events.emit(ProviderEvents.Stale);
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(client.providerStatus).toEqual(ProviderStatus.STALE);

        // Now A settles: deferred ContextChanged must fire once while keeping STALE status.
        resolvers[0]();
        await changeA;
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(contextChangedSpy).toHaveBeenCalledTimes(1);
        expect(client.providerStatus).toEqual(ProviderStatus.STALE);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('still suppresses deferred ContextChanged when Error intervenes during overlapping legacy changes', async () => {
      const testDomain = domain + '-error-deferred';
      const events = new OpenFeatureEventEmitter();
      const resolvers: Array<() => void> = [];
      const provider: Provider = {
        metadata: { name: 'error-deferred-provider' },
        runsOn: 'client',
        events,
        onContextChange: () =>
          new Promise<void>((resolve) => {
            resolvers.push(resolve);
          }),
        resolveBooleanEvaluation: () => ({ value: true }),
        resolveStringEvaluation: () => ({ value: 'a' }),
        resolveNumberEvaluation: () => ({ value: 1 }),
        resolveObjectEvaluation: <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        await OpenFeature.setProviderAndWait(testDomain, provider);
        const client = OpenFeature.getClient(testDomain);
        const contextChangedSpy = jest.fn();
        client.addHandler(ProviderEvents.ContextChanged, contextChangedSpy);

        const changeA = OpenFeature.setContext(testDomain, { step: 'a' });
        const changeB = OpenFeature.setContext(testDomain, { step: 'b' });

        resolvers[1]();
        await changeB;
        expect(contextChangedSpy).not.toHaveBeenCalled();

        events.emit(ProviderEvents.Error, { message: 'later failure' });
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(client.providerStatus).toEqual(ProviderStatus.ERROR);

        resolvers[0]();
        await changeA;
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(contextChangedSpy).not.toHaveBeenCalled();
        expect(client.providerStatus).toEqual(ProviderStatus.ERROR);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('completes legacy onContextChange when the provider emits Reconciling during the operation', async () => {
      const testDomain = domain + '-legacy-emits-reconciling';
      const events = new OpenFeatureEventEmitter();
      let shouldReject = false;
      const provider: Provider = {
        metadata: { name: 'legacy-reconciling-provider' },
        runsOn: 'client',
        events,
        onContextChange: async () => {
          events.emit(ProviderEvents.Reconciling);
          await Promise.resolve();
          if (shouldReject) {
            throw new Error('reconcile boom');
          }
        },
        resolveBooleanEvaluation: () => ({ value: true }),
        resolveStringEvaluation: () => ({ value: 'a' }),
        resolveNumberEvaluation: () => ({ value: 1 }),
        resolveObjectEvaluation: <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await OpenFeature.setProviderAndWait(testDomain, provider);
        const client = OpenFeature.getClient(testDomain);
        const contextChangedSpy = jest.fn();
        const errorHandlerSpy = jest.fn();
        client.addHandler(ProviderEvents.ContextChanged, contextChangedSpy);
        client.addHandler(ProviderEvents.Error, errorHandlerSpy);

        await OpenFeature.setContext(testDomain, { phase: 'ok' });
        expect(client.providerStatus).toEqual(ProviderStatus.READY);
        expect(contextChangedSpy).toHaveBeenCalledTimes(1);

        shouldReject = true;
        await OpenFeature.setContext(testDomain, { phase: 'fail' });
        expect(client.providerStatus).toEqual(ProviderStatus.ERROR);
        expect(errorHandlerSpy).toHaveBeenCalledTimes(1);
      } finally {
        warnSpy.mockRestore();
        errorSpy.mockRestore();
      }
    });

    it('scopes and guards ContextChanged deliveries when rebinding an already-READY owned provider as default', async () => {
      const sourceDomain = domain + '-owned-default-rebind-src';
      const namedA = domain + '-owned-default-rebind-a';
      const namedB = domain + '-owned-default-rebind-b';
      const otherDomain = domain + '-owned-default-rebind-other';
      const events = new OpenFeatureEventEmitter();
      const ownedProvider: Provider = {
        metadata: { name: 'owned-default-rebind' },
        runsOn: 'client',
        emitsLifecycleEvents: true,
        events,
        initialize: async () => {
          events.emit(ProviderEvents.Ready);
        },
        resolveBooleanEvaluation: () => ({ value: true }),
        resolveStringEvaluation: () => ({ value: 'a' }),
        resolveNumberEvaluation: () => ({ value: 1 }),
        resolveObjectEvaluation: <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };
      const altProvider: Provider = {
        metadata: { name: 'alt-provider' },
        runsOn: 'client',
        resolveBooleanEvaluation: () => ({ value: false }),
        resolveStringEvaluation: () => ({ value: 'b' }),
        resolveNumberEvaluation: () => ({ value: 2 }),
        resolveObjectEvaluation: <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      try {
        await OpenFeature.setProviderAndWait(sourceDomain, ownedProvider);
        await OpenFeature.setProviderAndWait(otherDomain, altProvider);

        const clientA = OpenFeature.getClient(namedA);
        const clientB = OpenFeature.getClient(namedB);
        const seenA: Array<EventDetails | undefined> = [];
        const seenB: Array<EventDetails | undefined> = [];
        clientA.addHandler(ProviderEvents.ContextChanged, (details) => {
          seenA.push(details);
          // Rebind clientB away during clientA's handler; clientB should not receive the stale default notification.
          OpenFeature.setProvider(namedB, altProvider);
        });
        clientB.addHandler(ProviderEvents.ContextChanged, (details) => {
          seenB.push(details);
        });

        await OpenFeature.setProviderAndWait(ownedProvider);

        expect(seenA).toHaveLength(1);
        expect(seenA[0]?.domain).toEqual(namedA);
        expect(seenA[0]?.clientName).toEqual(namedA);
        expect(seenB).toHaveLength(0);
      } finally {
        await OpenFeature.setProviderAndWait(NOOP_PROVIDER);
      }
    });
  });
});
