import type { Client, Provider } from '@openfeature/web-sdk';
import { NOOP_PROVIDER, ProviderEvents, ProviderStatus } from '@openfeature/web-sdk';
import { use, type UsePromise } from './use';

/**
 * A weak map is used to store the global suspense status for each provider. It's
 * important for this to be global to avoid rerender loops. Using useRef won't
 * work because the value isn't preserved when a promise is thrown in a component,
 * which is how suspense operates.
 */
const globalProviderSuspenseStatus = new WeakMap<Provider, UsePromise<unknown>>();

/**
 * Suspends until the client is ready to evaluate feature flags.
 *
 * **DO NOT EXPORT PUBLICLY**
 * @internal
 * @param {Provider} provider the provider to suspend for
 * @param {Client} client the client to check for readiness
 */
export function suspendUntilInitialized(provider: Provider, client: Client) {
  const statusPromiseRef = globalProviderSuspenseStatus.get(provider);
  // A provider instance can be bound again after its previous initialization settled.
  const settled = statusPromiseRef?.status === 'fulfilled' || statusPromiseRef?.status === 'rejected';
  if (
    !statusPromiseRef ||
    (settled && provider !== NOOP_PROVIDER && client.providerStatus === ProviderStatus.NOT_READY)
  ) {
    // Noop provider is never ready, so we resolve immediately
    const statusPromise = provider !== NOOP_PROVIDER ? isProviderReady(client) : Promise.resolve();
    globalProviderSuspenseStatus.set(provider, statusPromise);
    // Use will throw the promise and React will trigger a rerender when it's resolved
    use(statusPromise);
  } else {
    // Reuse the existing promise, use won't rethrow if the promise has settled.
    use(statusPromiseRef);
  }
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
