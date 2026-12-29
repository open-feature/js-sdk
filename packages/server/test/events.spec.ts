import { v4 as uuid } from 'uuid';
import type { JsonValue, Provider, ProviderMetadata, ResolutionDetails, StaleEvent } from '../src';
import { ErrorCode, NOOP_PROVIDER, OpenFeature, OpenFeatureEventEmitter, ProviderEvents, ProviderStatus } from '../src';

const TIMEOUT = 1000;

class MockProvider implements Provider {
  readonly metadata: ProviderMetadata;
  readonly events?: OpenFeatureEventEmitter;
  readonly runsOn = 'server';
  private hasInitialize: boolean;
  private failOnInit: boolean;
  private initDelay?: number;
  private enableEvents: boolean;
  initialize?: () => Promise<void>;

  constructor(options?: {
    hasInitialize?: boolean;
    initDelay?: number;
    enableEvents?: boolean;
    failOnInit?: boolean;
    name?: string;
  }) {
    this.metadata = { name: options?.name ?? 'mock-provider' };
    this.hasInitialize = options?.hasInitialize ?? true;
    this.initDelay = options?.initDelay ?? 0;
    this.enableEvents = options?.enableEvents ?? true;
    this.failOnInit = options?.failOnInit ?? false;

    if (this.enableEvents) {
      this.events = new OpenFeatureEventEmitter();
    }

    if (this.hasInitialize) {
      this.initialize = jest.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, this.initDelay));
        if (this.failOnInit) {
          throw new Error('Provider initialization failed');
        }
      });
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-empty-function
  async onClose(): Promise<void> {}

  resolveBooleanEvaluation(): Promise<ResolutionDetails<boolean>> {
    throw new Error('Not implemented');
  }

  resolveNumberEvaluation(): Promise<ResolutionDetails<number>> {
    throw new Error('Not implemented');
  }

  resolveObjectEvaluation<T extends JsonValue>(): Promise<ResolutionDetails<T>> {
    throw new Error('Not implemented');
  }

  resolveStringEvaluation(): Promise<ResolutionDetails<string>> {
    throw new Error('Not implemented');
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
        hasInitialize: true,
        initDelay: TIMEOUT / 2,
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
    it('opted-in provider owns READY/ERROR without duplicate synthetic events or status overwrite', async () => {
      const readySpy = jest.fn();
      const errorSpy = jest.fn();

      const provider: Provider = {
        metadata: { name: 'owned-server' },
        runsOn: 'server',
        emitsLifecycleEvents: true,
        events: new OpenFeatureEventEmitter(),
        async initialize() {
          this.events?.emit(ProviderEvents.Ready);
          this.events?.emit(ProviderEvents.Error, { errorCode: 'PROVIDER_FATAL', message: 'fatal' });
        },
        resolveBooleanEvaluation: async () => ({ value: true }),
        resolveStringEvaluation: async () => ({ value: 'a' }),
        resolveNumberEvaluation: async () => ({ value: 1 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      const client = OpenFeature.getClient(domain);
      client.addHandler(ProviderEvents.Ready, readySpy);
      client.addHandler(ProviderEvents.Error, errorSpy);

      await OpenFeature.setProviderAndWait(domain, provider);
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(readySpy).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(client.providerStatus).toEqual(ProviderStatus.FATAL);
    });

    it('opted-in provider that returns without emitting READY remains NOT_READY', async () => {
      const readySpy = jest.fn();
      const provider: Provider = {
        metadata: { name: 'owned-no-ready' },
        runsOn: 'server',
        emitsLifecycleEvents: true,
        events: new OpenFeatureEventEmitter(),
        async initialize() {
          // intentionally omits READY
        },
        resolveBooleanEvaluation: async () => ({ value: true }),
        resolveStringEvaluation: async () => ({ value: 'a' }),
        resolveNumberEvaluation: async () => ({ value: 1 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      const client = OpenFeature.getClient(domain);
      client.addHandler(ProviderEvents.Ready, readySpy);

      await OpenFeature.setProviderAndWait(domain, provider);
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(readySpy).not.toHaveBeenCalled();
      expect(client.providerStatus).toEqual(ProviderStatus.NOT_READY);
    });

    it('opted-in provider throwing after emitting ERROR does not emit a duplicate synthetic ERROR', async () => {
      const errorSpy = jest.fn();
      const provider: Provider = {
        metadata: { name: 'owned-error-reject' },
        runsOn: 'server',
        emitsLifecycleEvents: true,
        events: new OpenFeatureEventEmitter(),
        async initialize() {
          this.events?.emit(ProviderEvents.Error, { errorCode: 'PROVIDER_FATAL', message: 'fatal' });
          throw new Error('boom');
        },
        resolveBooleanEvaluation: async () => ({ value: true }),
        resolveStringEvaluation: async () => ({ value: 'a' }),
        resolveNumberEvaluation: async () => ({ value: 1 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      const client = OpenFeature.getClient(domain);
      client.addHandler(ProviderEvents.Error, errorSpy);

      await expect(OpenFeature.setProviderAndWait(domain, provider)).rejects.toThrow('boom');
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(client.providerStatus).toEqual(ProviderStatus.FATAL);
    });

    it('logs deprecation warning for legacy provider with initialize() but falls back to synthetic READY', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const provider = new MockProvider();
        await OpenFeature.setProviderAndWait(domain, provider);
        const client = OpenFeature.getClient(domain);

        expect(client.providerStatus).toEqual(ProviderStatus.READY);
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('deprecated SDK-synthesized lifecycle events'));
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('InMemoryProvider opts in and subclasses overriding initialize() without opt-in keep legacy synthesis', async () => {
      const { InMemoryProvider } = await import('../src');
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const mem = new InMemoryProvider();
        expect(mem.emitsLifecycleEvents).toBe(true);
        await OpenFeature.setProviderAndWait(domain, mem);
        expect(OpenFeature.getClient(domain).providerStatus).toEqual(ProviderStatus.READY);
        expect(warnSpy).not.toHaveBeenCalled();

        class LegacyInMemorySubclass extends InMemoryProvider {
          override async initialize(): Promise<void> {
            await super.initialize();
          }
        }
        const sub = new LegacyInMemorySubclass();
        const subReadySpy = jest.fn();
        const subClient = OpenFeature.getClient(domain + '-sub');
        subClient.addHandler(ProviderEvents.Ready, subReadySpy);
        expect(sub.emitsLifecycleEvents).toBe(false);
        await OpenFeature.setProviderAndWait(domain + '-sub', sub);
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(subClient.providerStatus).toEqual(ProviderStatus.READY);
        expect(subReadySpy).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('handles synchronous throws from initialize() and closes the replaced provider', async () => {
      const oldOnClose = jest.fn(async () => {});
      const oldProvider = new MockProvider({ hasInitialize: false, name: 'old-provider' });
      oldProvider.onClose = oldOnClose;
      await OpenFeature.setProviderAndWait(domain, oldProvider);

      const errorSpy = jest.fn();
      const client = OpenFeature.getClient(domain);
      client.addHandler(ProviderEvents.Error, errorSpy);

      const syncThrowProvider: Provider = {
        metadata: { name: 'sync-throw-provider' },
        runsOn: 'server',
        events: new OpenFeatureEventEmitter(),
        initialize() {
          throw new Error('sync boom');
        },
        resolveBooleanEvaluation: async () => ({ value: true }),
        resolveStringEvaluation: async () => ({ value: 'a' }),
        resolveNumberEvaluation: async () => ({ value: 1 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        await expect(OpenFeature.setProviderAndWait(domain, syncThrowProvider)).rejects.toThrow('sync boom');
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(client.providerStatus).toEqual(ProviderStatus.ERROR);
        expect(errorSpy).toHaveBeenCalledTimes(1);
        expect(oldOnClose).toHaveBeenCalledTimes(1);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('preserves existing provider-owned FATAL status when adding another domain binding', async () => {
      const provider: Provider = {
        metadata: { name: 'owned-fatal-multi-domain' },
        runsOn: 'server',
        emitsLifecycleEvents: true,
        events: new OpenFeatureEventEmitter(),
        async initialize() {
          this.events?.emit(ProviderEvents.Error, { errorCode: 'PROVIDER_FATAL', message: 'fatal' });
        },
        resolveBooleanEvaluation: async () => ({ value: true }),
        resolveStringEvaluation: async () => ({ value: 'a' }),
        resolveNumberEvaluation: async () => ({ value: 1 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      const readySpy = jest.fn();
      const secondDomain = domain + '-second';
      const secondClient = OpenFeature.getClient(secondDomain);
      secondClient.addHandler(ProviderEvents.Ready, readySpy);

      await OpenFeature.setProviderAndWait(domain, provider);
      await OpenFeature.setProviderAndWait(secondDomain, provider);
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(OpenFeature.getClient(domain).providerStatus).toEqual(ProviderStatus.FATAL);
      expect(secondClient.providerStatus).toEqual(ProviderStatus.FATAL);
      expect(readySpy).not.toHaveBeenCalled();
    });

    it('detaches lazy client emitter forwarders when a provider is replaced and re-registered', async () => {
      const makeOwnedProvider = (name: string): Provider => ({
        metadata: { name },
        runsOn: 'server',
        emitsLifecycleEvents: true,
        events: new OpenFeatureEventEmitter(),
        async initialize() {
          this.events?.emit(ProviderEvents.Ready);
        },
        resolveBooleanEvaluation: async () => ({ value: true }),
        resolveStringEvaluation: async () => ({ value: 'a' }),
        resolveNumberEvaluation: async () => ({ value: 1 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      });

      const provider1 = makeOwnedProvider('re-reg-provider-1');
      const provider2 = makeOwnedProvider('re-reg-provider-2');

      // Register provider1 as default so unbound named client lazily creates its emitter on addHandler.
      await OpenFeature.setProviderAndWait(provider1);

      const readySpy = jest.fn();
      const configSpy = jest.fn();
      const client = OpenFeature.getClient(domain);
      client.addHandler(ProviderEvents.Ready, readySpy);
      client.addHandler(ProviderEvents.ConfigurationChanged, configSpy);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(readySpy).toHaveBeenCalledTimes(1);

      await OpenFeature.setProviderAndWait(provider2);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(readySpy).toHaveBeenCalledTimes(2);

      // Events from the replaced provider must not leak to the unbound client.
      provider1.events?.emit(ProviderEvents.ConfigurationChanged);
      provider1.events?.emit(ProviderEvents.Ready);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(configSpy).not.toHaveBeenCalled();
      expect(readySpy).toHaveBeenCalledTimes(2);

      // Re-registering provider1 should only fire Ready once more (not twice via a leaked forwarder).
      await OpenFeature.setProviderAndWait(provider1);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(readySpy).toHaveBeenCalledTimes(3);
    });

    it('propagates pending legacy initialization completion to domains bound mid-initialization', async () => {
      let resolveInit!: () => void;
      const initPromise = new Promise<void>((resolve) => {
        resolveInit = resolve;
      });
      const provider: Provider = {
        metadata: { name: 'pending-legacy-provider' },
        runsOn: 'server',
        events: new OpenFeatureEventEmitter(),
        initialize: jest.fn(() => initPromise),
        resolveBooleanEvaluation: async () => ({ value: true }),
        resolveStringEvaluation: async () => ({ value: 'a' }),
        resolveNumberEvaluation: async () => ({ value: 1 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const firstReady = jest.fn();
        const secondReady = jest.fn();
        const secondDomain = domain + '-second';
        OpenFeature.getClient(domain).addHandler(ProviderEvents.Ready, firstReady);
        OpenFeature.getClient(secondDomain).addHandler(ProviderEvents.Ready, secondReady);

        const waitFirst = OpenFeature.setProviderAndWait(domain, provider);
        const waitSecond = OpenFeature.setProviderAndWait(secondDomain, provider);

        expect(OpenFeature.getClient(domain).providerStatus).toEqual(ProviderStatus.NOT_READY);
        expect(OpenFeature.getClient(secondDomain).providerStatus).toEqual(ProviderStatus.NOT_READY);

        const waitSecondState = await Promise.race([
          waitSecond.then(() => 'settled'),
          new Promise<string>((resolve) => setTimeout(() => resolve('pending'), 10)),
        ]);
        expect(waitSecondState).toEqual('pending');

        resolveInit();
        await Promise.all([waitFirst, waitSecond]);
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(provider.initialize).toHaveBeenCalledTimes(1);
        expect(OpenFeature.getClient(domain).providerStatus).toEqual(ProviderStatus.READY);
        expect(OpenFeature.getClient(secondDomain).providerStatus).toEqual(ProviderStatus.READY);
        expect(firstReady).toHaveBeenCalledTimes(1);
        expect(secondReady).toHaveBeenCalledTimes(1);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('propagates pending legacy initialization failure to domains bound mid-initialization', async () => {
      let rejectInit!: (err: Error) => void;
      const initPromise = new Promise<void>((_, reject) => {
        rejectInit = reject;
      });
      const provider: Provider = {
        metadata: { name: 'pending-legacy-error-provider' },
        runsOn: 'server',
        events: new OpenFeatureEventEmitter(),
        initialize: jest.fn(() => initPromise),
        resolveBooleanEvaluation: async () => ({ value: true }),
        resolveStringEvaluation: async () => ({ value: 'a' }),
        resolveNumberEvaluation: async () => ({ value: 1 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const firstError = jest.fn();
        const secondError = jest.fn();
        const secondDomain = domain + '-second-err';
        OpenFeature.getClient(domain).addHandler(ProviderEvents.Error, firstError);
        OpenFeature.getClient(secondDomain).addHandler(ProviderEvents.Error, secondError);

        const waitFirst = OpenFeature.setProviderAndWait(domain, provider);
        const waitSecond = OpenFeature.setProviderAndWait(secondDomain, provider);

        rejectInit(new Error('init failed'));
        await expect(waitFirst).rejects.toThrow('init failed');
        await expect(waitSecond).rejects.toThrow('init failed');
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(OpenFeature.getClient(domain).providerStatus).toEqual(ProviderStatus.ERROR);
        expect(OpenFeature.getClient(secondDomain).providerStatus).toEqual(ProviderStatus.ERROR);
        expect(firstError).toHaveBeenCalledTimes(1);
        expect(secondError).toHaveBeenCalledTimes(1);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('awaits pending initialization on repeated registration of the same binding and on READY-during-init bindings', async () => {
      let resolveInit!: () => void;
      const initPromise = new Promise<void>((resolve) => {
        resolveInit = resolve;
      });
      const emitter = new OpenFeatureEventEmitter();
      const provider: Provider = {
        metadata: { name: 'early-ready-owned-provider' },
        runsOn: 'server',
        emitsLifecycleEvents: true,
        events: emitter,
        initialize: jest.fn(() => {
          emitter.emit(ProviderEvents.Ready);
          return initPromise;
        }),
        resolveBooleanEvaluation: async () => ({ value: true }),
        resolveStringEvaluation: async () => ({ value: 'a' }),
        resolveNumberEvaluation: async () => ({ value: 1 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      const secondDomain = domain + '-early-ready-second';
      let nestedSameWait: Promise<void> | undefined;
      OpenFeature.getClient(domain).addHandler(ProviderEvents.Ready, () => {
        nestedSameWait = OpenFeature.setProviderAndWait(domain, provider);
      });

      const firstWait = OpenFeature.setProviderAndWait(domain, provider);
      const repeatedSameWait = OpenFeature.setProviderAndWait(domain, provider);
      const secondWait = OpenFeature.setProviderAndWait(secondDomain, provider);

      const racePending = (promise: Promise<void>) =>
        Promise.race([
          promise.then(() => 'settled'),
          new Promise<string>((resolve) => setTimeout(() => resolve('pending'), 10)),
        ]);

      expect(nestedSameWait).toBeDefined();
      const statesBeforeResolve = await Promise.all([
        racePending(firstWait),
        racePending(repeatedSameWait),
        racePending(secondWait),
        racePending(nestedSameWait!),
      ]);
      expect(statesBeforeResolve).toEqual(['pending', 'pending', 'pending', 'pending']);

      resolveInit();
      await Promise.all([firstWait, repeatedSameWait, secondWait, nestedSameWait]);
      expect(OpenFeature.getClient(domain).providerStatus).toEqual(ProviderStatus.READY);
      expect(OpenFeature.getClient(secondDomain).providerStatus).toEqual(ProviderStatus.READY);
    });

    it('does not synthesize Ready for event-owning providers without initialize or on second binding', async () => {
      const apiReadySpy = jest.fn();
      const noInitReadySpy = jest.fn();
      const noInitProvider: Provider = {
        metadata: { name: 'owned-no-init' },
        runsOn: 'server',
        emitsLifecycleEvents: true,
        events: new OpenFeatureEventEmitter(),
        resolveBooleanEvaluation: async () => ({ value: true }),
        resolveStringEvaluation: async () => ({ value: 'a' }),
        resolveNumberEvaluation: async () => ({ value: 1 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      const ownedInitEmitter = new OpenFeatureEventEmitter();
      const ownedInitProvider: Provider = {
        metadata: { name: 'owned-second-binding' },
        runsOn: 'server',
        emitsLifecycleEvents: true,
        events: ownedInitEmitter,
        async initialize() {
          ownedInitEmitter.emit(ProviderEvents.Ready);
        },
        resolveBooleanEvaluation: async () => ({ value: true }),
        resolveStringEvaluation: async () => ({ value: 'a' }),
        resolveNumberEvaluation: async () => ({ value: 1 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      const domainNoInit = domain + '-owned-no-init';
      const domainOwnedA = domain + '-owned-a';
      const domainOwnedB = domain + '-owned-b';
      OpenFeature.addHandler(ProviderEvents.Ready, apiReadySpy);
      OpenFeature.getClient(domainNoInit).addHandler(ProviderEvents.Ready, noInitReadySpy);

      await OpenFeature.setProviderAndWait(domainNoInit, noInitProvider);
      expect(OpenFeature.getClient(domainNoInit).providerStatus).toEqual(ProviderStatus.NOT_READY);
      expect(noInitReadySpy).not.toHaveBeenCalled();

      await OpenFeature.setProviderAndWait(domainOwnedA, ownedInitProvider);
      const readyCountAfterFirst = apiReadySpy.mock.calls.length;
      await OpenFeature.setProviderAndWait(domainOwnedB, ownedInitProvider);
      expect(OpenFeature.getClient(domainOwnedB).providerStatus).toEqual(ProviderStatus.READY);
      expect(apiReadySpy).toHaveBeenCalledTimes(readyCountAfterFirst);
    });

    it('stops forwarding default-provider events when a domain binds its own provider and detaches handlers on clearProviders', async () => {
      const defaultEmitter = new OpenFeatureEventEmitter();
      const defaultProvider: Provider = {
        metadata: { name: 'default-detaching-provider' },
        runsOn: 'server',
        emitsLifecycleEvents: true,
        events: defaultEmitter,
        resolveBooleanEvaluation: async () => ({ value: true }),
        resolveStringEvaluation: async () => ({ value: 'a' }),
        resolveNumberEvaluation: async () => ({ value: 1 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };
      const scopedEmitter = new OpenFeatureEventEmitter();
      const scopedProvider: Provider = {
        metadata: { name: 'scoped-provider' },
        runsOn: 'server',
        emitsLifecycleEvents: true,
        events: scopedEmitter,
        resolveBooleanEvaluation: async () => ({ value: false }),
        resolveStringEvaluation: async () => ({ value: 'b' }),
        resolveNumberEvaluation: async () => ({ value: 2 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      const targetDomain = domain + '-rebound';
      const domainClientHandler = jest.fn();
      const apiHandler = jest.fn();
      const domainClient = OpenFeature.getClient(targetDomain);
      domainClient.addHandler(ProviderEvents.ConfigurationChanged, domainClientHandler);
      OpenFeature.addHandler(ProviderEvents.ConfigurationChanged, apiHandler);

      await OpenFeature.setProviderAndWait(defaultProvider);
      defaultEmitter.emit(ProviderEvents.ConfigurationChanged);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(domainClientHandler).toHaveBeenCalledTimes(1);
      expect(apiHandler).toHaveBeenCalledTimes(1);

      await OpenFeature.setProviderAndWait(targetDomain, scopedProvider);
      defaultEmitter.emit(ProviderEvents.ConfigurationChanged);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(domainClientHandler).toHaveBeenCalledTimes(1);
      expect(apiHandler).toHaveBeenCalledTimes(2);

      await OpenFeature.clearProviders();
      defaultEmitter.emit(ProviderEvents.ConfigurationChanged);
      scopedEmitter.emit(ProviderEvents.ConfigurationChanged);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(domainClientHandler).toHaveBeenCalledTimes(1);
      expect(apiHandler).toHaveBeenCalledTimes(2);
    });

    it('preserves newer fatal status across legacy bindings and skips detached bindings during Ready settlement', async () => {
      let resolveInit!: () => void;
      const initPromise = new Promise<void>((resolve) => {
        resolveInit = resolve;
      });
      const emitter = new OpenFeatureEventEmitter();
      const provider: Provider = {
        metadata: { name: 'legacy-handler-mutation-provider' },
        runsOn: 'server',
        events: emitter,
        initialize: jest.fn(() => initPromise),
        resolveBooleanEvaluation: async () => ({ value: true }),
        resolveStringEvaluation: async () => ({ value: 'a' }),
        resolveNumberEvaluation: async () => ({ value: 1 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };
      const replacementEmitter = new OpenFeatureEventEmitter();
      const replacementProvider: Provider = {
        metadata: { name: 'pending-replacement-provider' },
        runsOn: 'server',
        emitsLifecycleEvents: true,
        events: replacementEmitter,
        initialize: jest.fn(() => new Promise<void>(() => {})),
        resolveBooleanEvaluation: async () => ({ value: false }),
        resolveStringEvaluation: async () => ({ value: 'b' }),
        resolveNumberEvaluation: async () => ({ value: 2 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const secondDomain = domain + '-fatal-check';
        const thirdDomain = domain + '-replaced-check';
        const thirdReady = jest.fn();

        OpenFeature.getClient(thirdDomain).addHandler(ProviderEvents.Ready, thirdReady);
        OpenFeature.getClient(domain).addHandler(ProviderEvents.Ready, () => {
          emitter.emit(ProviderEvents.Error, { errorCode: ErrorCode.PROVIDER_FATAL, message: 'fatal during callback' });
          OpenFeature.setProvider(thirdDomain, replacementProvider);
        });

        const w1 = OpenFeature.setProviderAndWait(domain, provider);
        const w2 = OpenFeature.setProviderAndWait(secondDomain, provider);
        const w3 = OpenFeature.setProviderAndWait(thirdDomain, provider);

        resolveInit();
        await Promise.all([w1, w2, w3]);
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(OpenFeature.getClient(domain).providerStatus).toEqual(ProviderStatus.FATAL);
        expect(OpenFeature.getClient(secondDomain).providerStatus).toEqual(ProviderStatus.FATAL);
        expect(OpenFeature.getClient(thirdDomain).providerStatus).toEqual(ProviderStatus.NOT_READY);
        expect(thirdReady).not.toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('suppresses remaining client and API Ready/Error settlement notifications after a handler transitions the domain', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const replacementProvider = new MockProvider({
          name: 'replacement-provider',
          hasInitialize: true,
          initDelay: 50,
        });
        replacementProvider.initialize = jest.fn(() => new Promise<void>(() => {}));

        // 1. Ready settlement: unbound client handler replaces default provider -> later unbound client & API handlers must not fire
        let resolveReadyInit!: () => void;
        const legacyReadyProvider: Provider = {
          metadata: { name: 'legacy-ready-transition' },
          runsOn: 'server',
          events: new OpenFeatureEventEmitter(),
          initialize: jest.fn(
            () =>
              new Promise<void>((resolve) => {
                resolveReadyInit = resolve;
              }),
          ),
          resolveBooleanEvaluation: async () => ({ value: true }),
          resolveStringEvaluation: async () => ({ value: 'a' }),
          resolveNumberEvaluation: async () => ({ value: 1 }),
          resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
        };

        const unboundA = OpenFeature.getClient(domain + '-unbound-a');
        const unboundB = OpenFeature.getClient(domain + '-unbound-b');
        const secondReadySpy = jest.fn();
        const apiReadySpy = jest.fn();

        unboundA.addHandler(ProviderEvents.Ready, () => {
          OpenFeature.setProvider(replacementProvider);
        });
        unboundB.addHandler(ProviderEvents.Ready, secondReadySpy);
        OpenFeature.addHandler(ProviderEvents.Ready, apiReadySpy);

        const readyWait = OpenFeature.setProviderAndWait(legacyReadyProvider);
        resolveReadyInit();
        await readyWait;
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(secondReadySpy).not.toHaveBeenCalled();
        expect(apiReadySpy).not.toHaveBeenCalled();

        await OpenFeature.clearProviders();
        OpenFeature.clearHandlers();

        // 2. Error settlement: domain client handler replaces domain provider -> API error handler must not fire for superseded provider
        let rejectErrorInit!: (err: Error) => void;
        const legacyErrorProvider: Provider = {
          metadata: { name: 'legacy-error-transition' },
          runsOn: 'server',
          events: new OpenFeatureEventEmitter(),
          initialize: jest.fn(
            () =>
              new Promise<void>((_, reject) => {
                rejectErrorInit = reject;
              }),
          ),
          resolveBooleanEvaluation: async () => ({ value: true }),
          resolveStringEvaluation: async () => ({ value: 'a' }),
          resolveNumberEvaluation: async () => ({ value: 1 }),
          resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
        };

        const errDomain = domain + '-err-transition';
        const apiErrorSpy = jest.fn();
        OpenFeature.getClient(errDomain).addHandler(ProviderEvents.Error, () => {
          OpenFeature.setProvider(errDomain, replacementProvider);
        });
        OpenFeature.addHandler(ProviderEvents.Error, apiErrorSpy);

        const errWait = OpenFeature.setProviderAndWait(errDomain, legacyErrorProvider);
        rejectErrorInit(new Error('init failed'));
        await expect(errWait).rejects.toThrow('init failed');
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(apiErrorSpy).not.toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('skips unbound clients that become domain-scoped mid-loop during default provider settlement', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const clientADomain = domain + '-default-rebind-a';
        const clientBDomain = domain + '-default-rebind-b';
        let resolveDefaultInit!: () => void;
        const defaultProvider: Provider = {
          metadata: { name: 'default-rebind-provider' },
          runsOn: 'server',
          events: new OpenFeatureEventEmitter(),
          initialize: () =>
            new Promise<void>((resolve) => {
              resolveDefaultInit = resolve;
            }),
          resolveBooleanEvaluation: async () => ({ value: true }),
          resolveStringEvaluation: async () => ({ value: 'default' }),
          resolveNumberEvaluation: async () => ({ value: 0 }),
          resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
        };
        let resolvePendingDomainInit: (() => void) | undefined;
        const pendingDomainProvider: Provider = {
          metadata: { name: 'pending-domain-provider' },
          runsOn: 'server',
          events: new OpenFeatureEventEmitter(),
          initialize: () =>
            new Promise<void>((resolve) => {
              resolvePendingDomainInit = resolve;
            }),
          resolveBooleanEvaluation: async () => ({ value: false }),
          resolveStringEvaluation: async () => ({ value: 'pending' }),
          resolveNumberEvaluation: async () => ({ value: 1 }),
          resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
        };

        const clientAReadySpy = jest.fn(() => {
          OpenFeature.setProvider(clientBDomain, pendingDomainProvider);
        });
        const clientBReadySpy = jest.fn();
        const defaultReadySpy = jest.fn();
        const apiReadySpy = jest.fn();
        OpenFeature.getClient(clientADomain).addHandler(ProviderEvents.Ready, clientAReadySpy);
        OpenFeature.getClient(clientBDomain).addHandler(ProviderEvents.Ready, clientBReadySpy);
        OpenFeature.getClient().addHandler(ProviderEvents.Ready, defaultReadySpy);
        OpenFeature.addHandler(ProviderEvents.Ready, apiReadySpy);

        try {
          const defaultWait = OpenFeature.setProviderAndWait(defaultProvider);
          resolveDefaultInit();
          await defaultWait;
          await new Promise((resolve) => setTimeout(resolve, 10));

          expect(clientAReadySpy).toHaveBeenCalledTimes(1);
          expect(clientBReadySpy).not.toHaveBeenCalled();
          expect(defaultReadySpy).toHaveBeenCalledTimes(1);
          expect(apiReadySpy).toHaveBeenCalledTimes(1);

          resolvePendingDomainInit?.();
          await new Promise((resolve) => setTimeout(resolve, 10));
        } finally {
          OpenFeature.removeHandler(ProviderEvents.Ready, apiReadySpy);
        }
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('stops remaining Ready settlement notifications if an earlier handler transitions bindings to FATAL', async () => {
      const domainA = 'legacy-fatal-settlement-a';
      const domainB = 'legacy-fatal-settlement-b';
      const events = new OpenFeatureEventEmitter();
      let resolveInit!: () => void;
      const provider: Provider = {
        metadata: { name: 'legacy-fatal-settlement-provider' },
        runsOn: 'server',
        events,
        initialize: () =>
          new Promise<void>((resolve) => {
            resolveInit = resolve;
          }),
        resolveBooleanEvaluation: async () => ({ value: true }),
        resolveStringEvaluation: async () => ({ value: 'ok' }),
        resolveNumberEvaluation: async () => ({ value: 0 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      const clientAReadySpy = jest.fn(() => {
        events.emit(ProviderEvents.Error, {
          message: 'fatal during ready settlement',
          errorCode: ErrorCode.PROVIDER_FATAL,
        });
      });
      const clientBReadySpy = jest.fn();
      const apiReadySpy = jest.fn();
      const clientBErrorSpy = jest.fn();
      OpenFeature.getClient(domainA).addHandler(ProviderEvents.Ready, clientAReadySpy);
      OpenFeature.getClient(domainB).addHandler(ProviderEvents.Ready, clientBReadySpy);
      OpenFeature.getClient(domainB).addHandler(ProviderEvents.Error, clientBErrorSpy);
      OpenFeature.addHandler(ProviderEvents.Ready, apiReadySpy);

      try {
        const waitA = OpenFeature.setProviderAndWait(domainA, provider);
        const waitB = OpenFeature.setProviderAndWait(domainB, provider);
        resolveInit();
        await Promise.all([waitA, waitB]);
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(clientAReadySpy).toHaveBeenCalledTimes(1);
        expect(clientBReadySpy).not.toHaveBeenCalled();
        expect(apiReadySpy).not.toHaveBeenCalled();
        expect(clientBErrorSpy).toHaveBeenCalledTimes(1);
        expect(OpenFeature.getClient(domainA).providerStatus).toBe(ProviderStatus.FATAL);
        expect(OpenFeature.getClient(domainB).providerStatus).toBe(ProviderStatus.FATAL);
      } finally {
        OpenFeature.removeHandler(ProviderEvents.Ready, apiReadySpy);
      }
    });

    it('suppresses duplicate Ready settlement when an earlier handler emits Error then Ready', async () => {
      const domainA = 'legacy-roundtrip-a';
      const domainB = 'legacy-roundtrip-b';
      const events = new OpenFeatureEventEmitter();
      let resolveInit!: () => void;
      const provider: Provider = {
        metadata: { name: 'legacy-roundtrip-provider' },
        runsOn: 'server',
        events,
        initialize: () =>
          new Promise<void>((resolve) => {
            resolveInit = resolve;
          }),
        resolveBooleanEvaluation: async () => ({ value: true }),
        resolveStringEvaluation: async () => ({ value: 'ok' }),
        resolveNumberEvaluation: async () => ({ value: 0 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      const clientAReadySpy = jest.fn();
      clientAReadySpy.mockImplementationOnce(() => {
        events.emit(ProviderEvents.Error, { message: 'transient error' });
        events.emit(ProviderEvents.Ready);
      });
      const clientBReadySpy = jest.fn();
      OpenFeature.getClient(domainA).addHandler(ProviderEvents.Ready, clientAReadySpy);
      OpenFeature.getClient(domainB).addHandler(ProviderEvents.Ready, clientBReadySpy);

      const waitA = OpenFeature.setProviderAndWait(domainA, provider);
      const waitB = OpenFeature.setProviderAndWait(domainB, provider);
      resolveInit();
      await Promise.all([waitA, waitB]);
      await new Promise((resolve) => setTimeout(resolve, 10));

      // Once from the provider's own Ready event; settlement must not emit a duplicate Ready to domainB.
      expect(clientBReadySpy).toHaveBeenCalledTimes(1);
    });

    it('does not forward default-provider events to a client rebound during dispatch', async () => {
      const domainA = 'default-forward-rebind-a';
      const domainB = 'default-forward-rebind-b';
      const events = new OpenFeatureEventEmitter();
      const defaultProvider: Provider = {
        metadata: { name: 'default-forward-provider' },
        runsOn: 'server',
        events,
        resolveBooleanEvaluation: async () => ({ value: true }),
        resolveStringEvaluation: async () => ({ value: 'default' }),
        resolveNumberEvaluation: async () => ({ value: 0 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };
      const replacementProvider: Provider = {
        metadata: { name: 'replacement-forward-provider' },
        runsOn: 'server',
        events: new OpenFeatureEventEmitter(),
        initialize: () => new Promise<void>(() => {}),
        resolveBooleanEvaluation: async () => ({ value: false }),
        resolveStringEvaluation: async () => ({ value: 'replacement' }),
        resolveNumberEvaluation: async () => ({ value: 1 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      let shouldRebind = false;
      const clientAReadySpy = jest.fn(() => {
        if (shouldRebind) {
          OpenFeature.setProvider(domainB, replacementProvider);
        }
      });
      const clientBReadySpy = jest.fn();
      OpenFeature.getClient(domainA).addHandler(ProviderEvents.Ready, clientAReadySpy);
      OpenFeature.getClient(domainB).addHandler(ProviderEvents.Ready, clientBReadySpy);

      await OpenFeature.setProviderAndWait(defaultProvider);
      expect(OpenFeature.getClient(domainB).metadata.providerMetadata.name).toBe(defaultProvider.metadata.name);
      shouldRebind = true;
      clientAReadySpy.mockClear();
      clientBReadySpy.mockClear();

      events.emit(ProviderEvents.Ready);
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(clientAReadySpy).toHaveBeenCalledTimes(1);
      expect(clientBReadySpy).not.toHaveBeenCalled();
    });

    it('prevents a shared provider Ready dispatch from overwriting a newer fatal Error', async () => {
      const domainA = 'shared-ready-fatal-a';
      const domainB = 'shared-ready-fatal-b';
      const events = new OpenFeatureEventEmitter();
      const provider: Provider = {
        metadata: { name: 'shared-ready-fatal-provider' },
        runsOn: 'server',
        emitsLifecycleEvents: true,
        events,
        initialize: async () => {},
        resolveBooleanEvaluation: async () => ({ value: true }),
        resolveStringEvaluation: async () => ({ value: 'ok' }),
        resolveNumberEvaluation: async () => ({ value: 0 }),
        resolveObjectEvaluation: async <T extends JsonValue>(_: string, defaultValue: T) => ({ value: defaultValue }),
      };

      await OpenFeature.setProviderAndWait(domainA, provider);
      await OpenFeature.setProviderAndWait(domainB, provider);

      const clientBNotified: ProviderEvents[] = [];
      const apiNotified: ProviderEvents[] = [];
      const clientAReadySpy = jest.fn(() => {
        events.emit(ProviderEvents.Error, {
          message: 'fatal during shared ready',
          errorCode: ErrorCode.PROVIDER_FATAL,
        });
      });
      OpenFeature.getClient(domainA).addHandler(ProviderEvents.Ready, clientAReadySpy);
      OpenFeature.getClient(domainB).addHandler(ProviderEvents.Ready, () => {
        clientBNotified.push(ProviderEvents.Ready);
      });
      OpenFeature.getClient(domainB).addHandler(ProviderEvents.Error, () => {
        clientBNotified.push(ProviderEvents.Error);
      });
      const apiReadySpy = () => {
        apiNotified.push(ProviderEvents.Ready);
      };
      const apiErrorSpy = () => {
        apiNotified.push(ProviderEvents.Error);
      };
      OpenFeature.addHandler(ProviderEvents.Ready, apiReadySpy);
      OpenFeature.addHandler(ProviderEvents.Error, apiErrorSpy);

      try {
        events.emit(ProviderEvents.Ready);
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(clientAReadySpy).toHaveBeenCalledTimes(1);
        expect(OpenFeature.getClient(domainA).providerStatus).toBe(ProviderStatus.FATAL);
        expect(OpenFeature.getClient(domainB).providerStatus).toBe(ProviderStatus.FATAL);
        expect(clientBNotified).toEqual([ProviderEvents.Error]);
        expect(apiNotified[apiNotified.length - 1]).toBe(ProviderEvents.Error);
        expect(apiNotified).not.toContain(ProviderEvents.Ready);
      } finally {
        OpenFeature.removeHandler(ProviderEvents.Ready, apiReadySpy);
        OpenFeature.removeHandler(ProviderEvents.Error, apiErrorSpy);
      }
    });
  });
});
