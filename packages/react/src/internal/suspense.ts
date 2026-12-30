import type { Client, Provider } from '@openfeature/web-sdk';
import { NOOP_PROVIDER, ProviderEvents, ProviderStatus } from '@openfeature/web-sdk';
import { use } from './use';

// Clients on the same domain share an event emitter. Cache pending waits outside
// React so retries can reuse them even if the client wrapper is recreated.
const pendingByProvider = new WeakMap<Provider, Map<string | undefined, Promise<unknown>>>();
const noopReady = Promise.resolve();

/**
 * Suspends until the client is ready to evaluate feature flags.
 *
 * **DO NOT EXPORT PUBLICLY**
 * @internal
 * @param {Provider} provider the provider to suspend for
 * @param {Client} client the client to check for readiness
 */
export function suspendUntilInitialized(provider: Provider, client: Client) {
  // A render can see status from the previous client until its effects commit.
  if (client.providerStatus !== ProviderStatus.NOT_READY) {
    return;
  }

  // The noop provider never becomes ready. Reuse one resolved promise across renders.
  if (provider === NOOP_PROVIDER) {
    use(noopReady);
    return;
  }

  const { domain } = client.metadata;
  const pending = pendingByProvider.get(provider) ?? new Map<string | undefined, Promise<unknown>>();
  let promise = pending.get(domain);
  if (!promise) {
    // A later binding of this provider must wait for its own initialization.
    promise = isProviderReady(client).finally(() => pending.delete(domain));
    pending.set(domain, promise);
    pendingByProvider.set(provider, pending);
  }
  use(promise);
}

/**
 * Suspends until the provider has finished reconciling.
 *
 * **DO NOT EXPORT PUBLICLY**
 * @internal
 * @param {Client} client the client to check for readiness
 */
export function suspendUntilReconciled(client: Client) {
  use(isProviderReady(client));
}

async function isProviderReady(client: Client) {
  const controller = new AbortController();
  try {
    return await new Promise((resolve, reject) => {
      client.addHandler(ProviderEvents.Ready, resolve, { signal: controller.signal });
      client.addHandler(ProviderEvents.Error, reject, { signal: controller.signal });
    });
  } finally {
    controller.abort();
  }
}
