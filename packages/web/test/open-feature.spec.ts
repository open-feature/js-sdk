import type { Paradigm } from '@openfeature/core';
import type { Provider } from '../src';
import { OpenFeature, OpenFeatureAPI, ProviderStatus } from '../src';
import { OpenFeatureClient } from '../src/client/internal/open-feature-client';
import { legacyInitializeProvider } from '../../shared/test/legacy-initialize-provider';

const mockProvider = (config?: { initialStatus?: ProviderStatus; runsOn?: Paradigm }) => {
  return {
    metadata: {
      name: 'mock-events-success',
    },
    runsOn: config?.runsOn || 'client',
    status: config?.initialStatus || ProviderStatus.NOT_READY,
    initialize: jest.fn(() => {
      return Promise.resolve('started');
    }),
    onClose: jest.fn(() => {
      return Promise.resolve('closed');
    }),
  } as unknown as Provider;
};

describe('OpenFeature', () => {
  afterEach(async () => {
    await OpenFeature.clearProviders();
    jest.clearAllMocks();
  });

  it('notifies only clients affected by a provider binding and stops after unsubscribe', async () => {
    const scoped = OpenFeature.getClient('scoped');
    const unbound = OpenFeature.getClient('unbound');
    const root = OpenFeature.getClient();
    const scopedChange = jest.fn(() => scoped.providerStatus);
    const unboundChange = jest.fn();
    const rootChange = jest.fn();
    const removeScoped = scoped.onProviderChange?.(scopedChange);
    const removeUnbound = unbound.onProviderChange?.(unboundChange);
    const removeRoot = root.onProviderChange?.(rootChange);
    try {
      const provider = mockProvider();
      await OpenFeature.setProviderAndWait('scoped', provider);
      expect(scopedChange).toHaveReturnedWith(ProviderStatus.NOT_READY);
      expect(unboundChange).not.toHaveBeenCalled();
      expect(rootChange).not.toHaveBeenCalled();

      OpenFeature.setProvider('scoped', provider);
      await OpenFeature.setProviderAndWait(mockProvider());
      expect(scopedChange).toHaveBeenCalledTimes(1);
      expect(unboundChange).toHaveBeenCalledTimes(1);
      expect(rootChange).toHaveBeenCalledTimes(1);

      removeScoped?.();
      OpenFeature.setProvider('scoped', mockProvider());
      expect(scopedChange).toHaveBeenCalledTimes(1);
    } finally {
      removeScoped?.();
      removeUnbound?.();
      removeRoot?.();
    }
  });

  it('notifies clients when closing the previous provider throws synchronously', async () => {
    const domain = 'throwing-close';
    const previous = mockProvider();
    previous.onClose = () => {
      throw new Error('cleanup failed');
    };
    await OpenFeature.setProviderAndWait(domain, previous);
    const client = OpenFeature.getClient(domain);
    const changed = jest.fn(() => client.providerStatus);
    const unsubscribe = client.onProviderChange?.(changed);
    try {
      const next = mockProvider();
      expect(() => OpenFeature.setProvider(domain, next)).toThrow('cleanup failed');
      expect(OpenFeature.getProvider(domain)).toBe(next);
      expect(changed).toHaveReturnedWith(ProviderStatus.NOT_READY);
    } finally {
      unsubscribe?.();
    }
  });

  describe('Requirement 1.1.1', () => {
    it('OpenFeatureAPI should be a singleton', () => {
      expect(OpenFeature === OpenFeatureAPI.getInstance()).toBeTruthy();
    });
  });

  describe('Requirement 1.1.2', () => {
    it('should equal previously set provider', () => {
      const fakeProvider = { metadata: { name: 'test' } } as unknown as Provider;
      OpenFeature.setProvider(fakeProvider);
      expect(OpenFeature.providerMetadata === fakeProvider.metadata).toBeTruthy();
    });

    describe('Requirement 1.1.2.1', () => {
      it('should throw because the provider is not intended for the client', () => {
        const provider = mockProvider({ runsOn: 'server' });
        expect(() => OpenFeature.setProvider(provider)).toThrow(
          "Provider 'mock-events-success' is intended for use on the server.",
        );
      });
      it('should succeed because the provider is intended for the client', () => {
        const provider = mockProvider({ runsOn: 'client' });
        expect(() => OpenFeature.setProvider(provider)).not.toThrow();
      });
    });

    describe('Requirement 1.1.2.2', () => {
      it('MUST invoke the `initialize` function on the newly registered provider before using it to resolve flag values', () => {
        const provider = mockProvider();
        OpenFeature.setProvider(provider);
        expect(OpenFeature.providerMetadata.name).toBe('mock-events-success');
        expect(provider.initialize).toHaveBeenCalled();
      });

      it('MUST supply the bound domain to initialize when registering a domain-scoped provider', () => {
        const domain = 'my-domain';
        const provider = { ...mockProvider(), domainScoped: true } as Provider;
        const spy = jest.spyOn(provider, 'initialize');
        OpenFeature.setProvider(domain, provider);
        expect(spy).toHaveBeenCalledWith({}, domain);
      });

      it('MUST not supply a domain to initialize for the default provider', () => {
        const provider = mockProvider();
        const spy = jest.spyOn(provider, 'initialize');
        OpenFeature.setProvider(provider);
        expect(spy).toHaveBeenCalledWith({}, undefined);
      });

      it('initializes legacy single-argument providers when bound to a domain', async () => {
        const domain = 'my-domain';
        const context = { targetingKey: 'user' };
        const legacyProvider = legacyInitializeProvider({ runsOn: 'client' });

        await expect(
          OpenFeature.setProviderAndWait(domain, legacyProvider as unknown as Provider, context),
        ).resolves.toBeUndefined();
        expect(legacyProvider.lastContext).toEqual(context);
        expect(OpenFeature.getClient(domain).providerStatus).toEqual(ProviderStatus.READY);
      });

      it('initializes legacy single-argument providers as the default provider', async () => {
        const legacyProvider = legacyInitializeProvider({ runsOn: 'client' });

        await expect(OpenFeature.setProviderAndWait(legacyProvider as unknown as Provider)).resolves.toBeUndefined();
        expect(OpenFeature.getClient().providerStatus).toEqual(ProviderStatus.READY);
      });
    });

    describe('Requirement 1.1.2.3', () => {
      it("MUST invoke the `shutdown` function on the previously registered provider once it's no longer being used to resolve flag values.", () => {
        const fakeProvider = { metadata: { name: 'test' } } as unknown as Provider;
        const provider = mockProvider();
        OpenFeature.setProvider(provider);
        OpenFeature.setProvider(fakeProvider);
        expect(provider.onClose).toHaveBeenCalled();
      });
    });

    describe('Condition 1.1.8', () => {
      it('MUST NOT bind a domain-scoped provider instance to more than one domain', () => {
        const provider = { ...mockProvider(), domainScoped: true } as Provider;

        OpenFeature.setProvider('domain-a', provider);
        expect(() => OpenFeature.setProvider('domain-b', provider)).toThrow(
          "Cannot bind domain-scoped provider 'mock-events-success' to more than one domain.",
        );
        expect(OpenFeature.getProvider('domain-a')).toBe(provider);
        expect(OpenFeature.getProvider('domain-b').metadata.name).not.toBe(provider.metadata.name);
      });

      it('MUST NOT bind a domain-scoped default provider to a named domain', () => {
        const provider = { ...mockProvider(), domainScoped: true } as Provider;
        const spy = jest.spyOn(provider, 'initialize');

        OpenFeature.setProvider(provider);
        expect(() => OpenFeature.setProvider('domain-a', provider)).toThrow(
          "Cannot bind domain-scoped provider 'mock-events-success' to more than one domain.",
        );
        expect(OpenFeature.getProvider()).toBe(provider);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy).toHaveBeenCalledWith(expect.anything(), undefined);
      });

      it('MUST NOT bind a domain-scoped provider as default when already bound to a domain', () => {
        const provider = { ...mockProvider(), domainScoped: true } as Provider;
        const spy = jest.spyOn(provider, 'initialize');

        OpenFeature.setProvider('domain-a', provider);
        expect(() => OpenFeature.setProvider(provider)).toThrow(
          "Cannot bind domain-scoped provider 'mock-events-success' to more than one domain.",
        );
        expect(OpenFeature.getProvider('domain-a')).toBe(provider);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy).toHaveBeenCalledWith(expect.anything(), 'domain-a');
      });

      it('allows a non-domain-scoped provider to back multiple domains', async () => {
        const provider = { ...mockProvider(), onClose: jest.fn() };

        await OpenFeature.setProviderAndWait('domain1', provider);
        await OpenFeature.setProviderAndWait('domain2', provider);

        expect(OpenFeature.getProvider('domain1')).toBe(provider);
        expect(OpenFeature.getProvider('domain2')).toBe(provider);
        expect(provider.initialize).toHaveBeenCalledTimes(1);
      });

      it('allows re-binding a domain-scoped provider to its own domain as a no-op', async () => {
        const provider = { ...mockProvider(), domainScoped: true } as Provider;
        const spy = jest.spyOn(provider, 'initialize');

        await OpenFeature.setProviderAndWait('domain-a', provider);
        expect(() => OpenFeature.setProvider('domain-a', provider)).not.toThrow();

        expect(OpenFeature.getProvider('domain-a')).toBe(provider);
        expect(spy).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('Requirement 1.1.3', () => {
    it('should set the default provider if no domain is provided', () => {
      const provider = mockProvider();
      OpenFeature.setProvider(provider);
      const registeredProvider = OpenFeature.getProvider();
      expect(registeredProvider).toEqual(provider);
    });

    it('should not change providers associated with a domain when setting a new default provider', () => {
      const domain = 'my-domain';
      const fakeProvider = { metadata: { name: 'test' } } as unknown as Provider;
      const provider = mockProvider();
      OpenFeature.setProvider(provider);
      OpenFeature.setProvider(domain, fakeProvider);

      const defaultProvider = OpenFeature.getProvider();
      const domainSpecificProvider = OpenFeature.getProvider(domain);

      expect(defaultProvider).toEqual(provider);
      expect(domainSpecificProvider).toEqual(fakeProvider);
    });

    it('should bind a new provider to existing clients in a matching domain', () => {
      const domain = 'my-domain';
      const fakeProvider = { metadata: { name: 'test' } } as unknown as Provider;

      const provider = mockProvider();
      OpenFeature.setProvider(provider);
      const domainSpecificClient = OpenFeature.getClient(domain);
      OpenFeature.setProvider(domain, fakeProvider);

      expect(domainSpecificClient.metadata.providerMetadata.name).toEqual(fakeProvider.metadata.name);
    });

    it('should close a provider if it is replaced and no other client uses it', async () => {
      const provider1 = { ...mockProvider(), onClose: jest.fn() };
      const provider2 = { ...mockProvider(), onClose: jest.fn() };

      OpenFeature.setProvider('domain1', provider1);
      expect(provider1.onClose).not.toHaveBeenCalled();
      OpenFeature.setProvider('domain1', provider2);
      expect(provider1.onClose).toHaveBeenCalledTimes(1);
    });

    it('should not close provider if it is used by another client', async () => {
      const provider1 = { ...mockProvider(), onClose: jest.fn() };

      await OpenFeature.setProviderAndWait('domain1', provider1);
      await OpenFeature.setProviderAndWait('domain2', provider1);

      await OpenFeature.setProviderAndWait('domain1', { ...provider1 });
      expect(provider1.onClose).not.toHaveBeenCalled();

      await OpenFeature.setProviderAndWait('domain2', { ...provider1 });
      expect(provider1.onClose).toHaveBeenCalledTimes(1);
    });

    it('should return the default provider metadata when passing an unregistered domain', async () => {
      const mockProvider = { metadata: { name: 'test' } } as unknown as Provider;
      OpenFeature.setProvider(mockProvider);
      const metadata = OpenFeature.getProviderMetadata('unused');
      expect(metadata.name === mockProvider.metadata.name).toBeTruthy();
    });

    it('should return domain specific provider metadata when passing a registered domain', async () => {
      const mockProvider = { metadata: { name: 'mock' } } as unknown as Provider;
      const mockDomainProvider = { metadata: { name: 'named-mock' } } as unknown as Provider;
      OpenFeature.setProvider(mockProvider);
      OpenFeature.setProvider('mocked', mockDomainProvider);
      const metadata = OpenFeature.getProviderMetadata('mocked');
      expect(metadata.name === mockDomainProvider.metadata.name).toBeTruthy();
    });
  });

  describe('Requirement 1.1.4', () => {
    it('should allow addition of hooks', () => {
      expect(OpenFeature.addHooks).toBeDefined();
    });
  });

  describe('Requirement 1.1.5', () => {
    it('should implement a provider metadata accessor and mutator', () => {
      expect(OpenFeature.providerMetadata).toBeDefined();
    });
  });

  describe('Requirement 1.1.6', () => {
    it('should implement a client factory', () => {
      expect(OpenFeature.getClient).toBeDefined();
      expect(OpenFeature.getClient()).toBeInstanceOf(OpenFeatureClient);

      const domain = 'my-domain';
      const domainSpecificClient = OpenFeature.getClient(domain);

      // check that using a named configuration also works as expected.
      expect(domainSpecificClient).toBeInstanceOf(OpenFeatureClient);
      // Alias for domain, left for backwards compatibility
      expect(domainSpecificClient.metadata.name).toEqual(domain);
      expect(domainSpecificClient.metadata.domain).toEqual(domain);
    });

    it('should return a client with the default provider if no provider has been bound to the domain', () => {
      const domainSpecificClient = OpenFeature.getClient('unbound');
      expect(domainSpecificClient.metadata.providerMetadata.name).toEqual(OpenFeature.providerMetadata.name);
    });

    it('should return a client with the provider bound to the domain', () => {
      const domain = 'my-domain';
      const fakeProvider = { metadata: { name: 'test' } } as unknown as Provider;
      OpenFeature.setProvider(domain, fakeProvider);

      const domainSpecificClient = OpenFeature.getClient(domain);

      expect(domainSpecificClient.metadata.providerMetadata.name).toEqual(fakeProvider.metadata.name);
    });

    it('should be chainable', () => {
      const client = OpenFeature.addHooks().clearHooks().setLogger(console).getClient();
      expect(client).toBeDefined();
    });
  });

  describe('Requirement 1.6.1', () => {
    it('MUST define a `shutdown` function, which, when called, must call the respective `shutdown` function on the active provider', async () => {
      const provider = mockProvider();
      OpenFeature.setProvider(provider);
      expect(OpenFeature.providerMetadata.name).toBe('mock-events-success');
      await OpenFeature.close();
      expect(provider.onClose).toHaveBeenCalled();
    });

    it('runs the shutdown function on all providers for all clients', async () => {
      const provider = mockProvider();
      OpenFeature.setProvider(provider);
      OpenFeature.setProvider('domain1', { ...provider });
      OpenFeature.setProvider('domain2', { ...provider });

      expect(OpenFeature.providerMetadata.name).toBe(provider.metadata.name);
      await OpenFeature.close();
      expect(provider.onClose).toHaveBeenCalledTimes(3);
    });

    it('runs the shutdown function on all providers for all clients even if some fail', async () => {
      const failingClose = jest.fn(() => {
        throw Error();
      });

      const provider1 = { ...mockProvider(), onClose: failingClose };
      const provider2 = { ...mockProvider(), onClose: failingClose };
      const provider3 = mockProvider();

      OpenFeature.setProvider(provider1);
      OpenFeature.setProvider('domain1', provider2);
      OpenFeature.setProvider('domain2', provider3);

      expect(OpenFeature.providerMetadata.name).toBe(provider1.metadata.name);
      await OpenFeature.close();
      expect(provider3.onClose).toHaveBeenCalled();
    });

    describe('context during initialization', () => {
      it('should use the context set in the domain', async () => {
        const domain = 'test';
        await OpenFeature.setContext(domain, { user: 'mike' });

        const provider = mockProvider();
        const spy = jest.spyOn(provider, 'initialize');
        OpenFeature.setProvider(domain, provider);

        expect(spy).toHaveBeenCalledWith({ user: 'mike' }, domain);
      });

      it('should use the default context', async () => {
        const domain = 'test';
        await OpenFeature.setContext(domain, { user: 'mike' });
        await OpenFeature.setContext({ name: 'todd' });

        const provider = mockProvider();
        const spy = jest.spyOn(provider, 'initialize');
        OpenFeature.setProvider(provider);

        expect(spy).toHaveBeenCalledWith({ name: 'todd' }, undefined);
      });
    });
  });
});
