import { useEffect, useState } from 'react';
import { useOpenFeatureClient } from './use-open-feature-client';
import type { Client, ProviderStatus } from '@openfeature/web-sdk';
import { ProviderEvents } from '@openfeature/web-sdk';

/**
 * Get the {@link ProviderStatus} for the OpenFeatureClient.
 * Reacts to changes in provider status.
 * @returns {ProviderStatus} status of the client for this scope
 */
export function useOpenFeatureClientStatus(): ProviderStatus {
  const client = useOpenFeatureClient();
  const [snapshot, setSnapshot] = useState<{ client: Client; status: ProviderStatus }>(() => ({
    client,
    status: client.providerStatus,
  }));

  useEffect(() => {
    const controller = new AbortController();
    const updateStatus = () => {
      const status = client.providerStatus;
      setSnapshot((previous) =>
        previous.client === client && previous.status === status ? previous : { client, status },
      );
    };
    client.addHandler(ProviderEvents.ConfigurationChanged, updateStatus, { signal: controller.signal });
    client.addHandler(ProviderEvents.ContextChanged, updateStatus, { signal: controller.signal });
    client.addHandler(ProviderEvents.Error, updateStatus, { signal: controller.signal });
    client.addHandler(ProviderEvents.Ready, updateStatus, { signal: controller.signal });
    client.addHandler(ProviderEvents.Stale, updateStatus, { signal: controller.signal });
    client.addHandler(ProviderEvents.Reconciling, updateStatus, { signal: controller.signal });
    // The provider may have changed status before these handlers were installed.
    updateStatus();
    return () => {
      controller.abort();
    };
  }, [client]);

  // A new client must not inherit the previous client's status before effects run.
  return snapshot.client === client ? snapshot.status : client.providerStatus;
}
