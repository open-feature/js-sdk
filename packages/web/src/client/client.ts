import type { EvaluationLifeCycle, Eventing, ManageLogger, MetadataClient } from '@openfeature/core';
import type { Features } from '../evaluation';
import type { ProviderStatus } from '../provider';
import type { ProviderEvents } from '../events';
import type { Tracking } from '../tracking';

export interface Client
  extends
    EvaluationLifeCycle<Client>,
    Features,
    ManageLogger<Client>,
    Eventing<ProviderEvents>,
    Tracking,
    MetadataClient {
  /**
   * Returns the status of the associated provider.
   */
  readonly providerStatus: ProviderStatus;

  /**
   * Observe a new binding from setProvider or setProviderAndWait before asynchronous initialization
   * settles. Read providerStatus in the callback to see the new binding's current state.
   * @param handler Called when the effective provider changes.
   * @returns A function that removes the subscription.
   */
  onProviderChange?(handler: () => void): () => void;
}
