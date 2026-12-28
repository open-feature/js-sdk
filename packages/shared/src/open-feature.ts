import type { OpenFeatureError } from './errors';
import { GeneralError } from './errors';
import type { EvaluationContext } from './evaluation';
import { ErrorCode } from './evaluation';
import type {
  AnyProviderEvent,
  EventDetails,
  EventHandler,
  Eventing,
  EventOptions,
  GenericEventEmitter,
} from './events';
import { AllProviderEvents, statusMatchesEvent } from './events';
import { isDefined } from './filter';
import type { BaseHook, EvaluationLifeCycle } from './hooks';
import type { Logger, ManageLogger } from './logger';
import { DefaultLogger, SafeLogger } from './logger';
import type { ClientProviderStatus, CommonProvider, ProviderMetadata, ServerProviderStatus } from './provider';
import { objectOrUndefined, stringOrUndefined } from './type-guards';
import type { Paradigm } from './types';

type AnyProviderStatus = ClientProviderStatus | ServerProviderStatus;

/**
 * A provider and its current status.
 * For internal use only.
 */
export class ProviderWrapper<P extends CommonProvider<AnyProviderStatus>, S extends AnyProviderStatus> {
  private _pendingContextChanges = 0;
  private _settlementEpoch = 0;
  private readonly _statusListeners: [AllProviderEvents, EventHandler][] = [];

  constructor(
    private _provider: P,
    private _status: S,
    _statusEnumType: typeof ClientProviderStatus | typeof ServerProviderStatus,
  ) {
    const addStatusListener = (event: AllProviderEvents, handler: EventHandler) => {
      this._statusListeners.push([event, handler]);
      _provider.events?.addHandler(event, handler);
    };

    // update the providers status with events
    addStatusListener(AllProviderEvents.Ready, () => {
      // These casts are due to the face we don't "know" what status enum we are dealing with here (client or server).
      // We could abstract this an implement it in the client/server libs to fix this, but the value is low.
      this._status = _statusEnumType.READY as S;
      this._settlementEpoch++;
    });
    addStatusListener(AllProviderEvents.Stale, () => {
      this._status = _statusEnumType.STALE as S;
    });
    addStatusListener(AllProviderEvents.Error, (details) => {
      if (details?.errorCode === ErrorCode.PROVIDER_FATAL) {
        this._status = _statusEnumType.FATAL as S;
      } else {
        this._status = _statusEnumType.ERROR as S;
      }
      this._settlementEpoch++;
    });
    addStatusListener(AllProviderEvents.ContextChanged, () => {
      this._status = _statusEnumType.READY as S;
    });
    if ('RECONCILING' in _statusEnumType) {
      addStatusListener(AllProviderEvents.Reconciling, () => {
        this._status = _statusEnumType.RECONCILING as S;
      });
    }
  }

  detachStatusListeners(): void {
    this._statusListeners.forEach(([event, handler]) => {
      this._provider.events?.removeHandler(event, handler);
    });
  }

  get provider(): P {
    return this._provider;
  }

  set provider(provider: P) {
    this._provider = provider;
  }

  get status(): S {
    return this._status;
  }

  set status(status: S) {
    this._status = status;
  }

  get settlementEpoch(): number {
    return this._settlementEpoch;
  }

  advanceSettlementEpoch(): number {
    this._settlementEpoch++;
    return this._settlementEpoch;
  }

  get allContextChangesSettled() {
    return this._pendingContextChanges === 0;
  }

  incrementPendingContextChanges() {
    this._pendingContextChanges++;
  }

  decrementPendingContextChanges() {
    this._pendingContextChanges--;
  }
}

export abstract class OpenFeatureCommonAPI<
  S extends AnyProviderStatus,
  P extends CommonProvider<S> = CommonProvider<S>,
  H extends BaseHook = BaseHook,
>
  implements
    Eventing<AnyProviderEvent>,
    EvaluationLifeCycle<OpenFeatureCommonAPI<S, P>>,
    ManageLogger<OpenFeatureCommonAPI<S, P>>
{
  // accessor for the type of the ProviderStatus enum (client or server)
  protected abstract readonly _statusEnumType: typeof ClientProviderStatus | typeof ServerProviderStatus;
  protected abstract _createEventEmitter(): GenericEventEmitter<AnyProviderEvent>;
  protected abstract _defaultProvider: ProviderWrapper<P, AnyProviderStatus>;
  protected abstract readonly _domainScopedProviders: Map<string, ProviderWrapper<P, AnyProviderStatus>>;
  protected abstract readonly _apiEmitter: GenericEventEmitter<AnyProviderEvent>;

  protected _hooks: H[] = [];
  protected _context: EvaluationContext = {};
  protected _logger: Logger = new DefaultLogger();

  private readonly _clientEventHandlers: Map<string | undefined, [AnyProviderEvent, EventHandler, P][]> = new Map();
  private readonly _pendingInitializations: Map<P, Promise<void>> = new Map();
  protected _domainScopedContext: Map<string, EvaluationContext> = new Map();
  protected _clientEvents: Map<string | undefined, GenericEventEmitter<AnyProviderEvent>> = new Map();
  protected _runsOn: Paradigm;

  constructor(category: Paradigm) {
    this._runsOn = category;
  }

  addHooks(...hooks: H[]): this {
    this._hooks = [...this._hooks, ...hooks];
    return this;
  }

  getHooks(): H[] {
    return this._hooks;
  }

  clearHooks(): this {
    this._hooks = [];
    return this;
  }

  setLogger(logger: Logger): this {
    this._logger = new SafeLogger(logger);
    return this;
  }

  /**
   * Get metadata about the default provider.
   * @returns {ProviderMetadata} Provider Metadata
   */
  get providerMetadata(): ProviderMetadata {
    return this.getProviderMetadata();
  }

  /**
   * Get metadata about a registered provider using the client name.
   * An unbound or empty client name will return metadata from the default provider.
   * @param {string} domain An identifier which logically binds clients with providers
   * @returns {ProviderMetadata} Provider Metadata
   */
  getProviderMetadata(domain?: string): ProviderMetadata {
    return this.getProviderForClient(domain).metadata;
  }

  /**
   * Adds a handler for the given provider event type.
   * The handlers are called in the order they have been added.
   * API (global) events run for all providers.
   * @param {AnyProviderEvent} eventType The provider event type to listen to
   * @param {EventHandler} handler The handler to run on occurrence of the event type
   * @param {EventOptions} options Optional options such as signal for aborting
   */
  addHandler<T extends AnyProviderEvent>(eventType: T, handler: EventHandler, options?: EventOptions): void {
    [...new Map([[undefined, this._defaultProvider]]), ...this._domainScopedProviders].forEach((keyProviderTuple) => {
      const domain = keyProviderTuple[0];
      const provider = keyProviderTuple[1].provider;
      const status = keyProviderTuple[1].status;
      const shouldRunNow = statusMatchesEvent(eventType, status);

      if (shouldRunNow) {
        // run immediately, we're in the matching state
        try {
          handler({ domain, providerName: provider.metadata.name });
        } catch (err) {
          this._logger?.error('Error running event handler:', err);
        }
      }
    });

    this._apiEmitter.addHandler(eventType, handler);
    if (options?.signal && typeof options.signal.addEventListener === 'function') {
      options.signal.addEventListener('abort', () => {
        this.removeHandler(eventType, handler);
      });
    }
  }

  /**
   * Removes a handler for the given provider event type.
   * @param {AnyProviderEvent} eventType The provider event type to remove the listener for
   * @param {EventHandler} handler The handler to remove for the provider event type
   */
  removeHandler<T extends AnyProviderEvent>(eventType: T, handler: EventHandler): void {
    this._apiEmitter.removeHandler(eventType, handler);
  }

  /**
   * Removes all event handlers.
   */
  clearHandlers(): void {
    this._apiEmitter.removeAllHandlers();
  }

  /**
   * Gets the current handlers for the given provider event type.
   * @param {AnyProviderEvent} eventType The provider event type to get the current handlers for
   * @returns {EventHandler[]} The handlers currently attached to the given provider event type
   */
  getHandlers<T extends AnyProviderEvent>(eventType: T): EventHandler[] {
    return this._apiEmitter.getHandlers(eventType);
  }

  abstract setProviderAndWait(
    clientOrProvider?: string | P,
    providerContextOrUndefined?: P | EvaluationContext,
    contextOrUndefined?: EvaluationContext,
  ): Promise<void>;

  abstract setProvider(
    clientOrProvider?: string | P,
    providerContextOrUndefined?: P | EvaluationContext,
    contextOrUndefined?: EvaluationContext,
  ): this;

  protected ownsLifecycleEvents(provider: P): boolean {
    return provider.emitsLifecycleEvents === true;
  }

  private getActiveBindingsForProvider(provider: P): [string | undefined, ProviderWrapper<P, AnyProviderStatus>][] {
    const bindings: [string | undefined, ProviderWrapper<P, AnyProviderStatus>][] = [];
    if (this._defaultProvider.provider === provider) {
      bindings.push([undefined, this._defaultProvider]);
    }

    for (const [boundDomain, wrapper] of this._domainScopedProviders) {
      if (wrapper.provider === provider) {
        bindings.push([boundDomain, wrapper]);
      }
    }

    return bindings;
  }

  private getExistingWrapper(provider: P): ProviderWrapper<P, AnyProviderStatus> | undefined {
    return this.getActiveBindingsForProvider(provider)[0]?.[1];
  }

  private isActiveWrapper(domain: string | undefined, wrapper: ProviderWrapper<P, AnyProviderStatus>): boolean {
    const currentWrapper = domain === undefined ? this._defaultProvider : this._domainScopedProviders.get(domain);
    return currentWrapper === wrapper;
  }

  private settleLegacyBindings(
    provider: P,
    status: AnyProviderStatus,
    eventType: AllProviderEvents.Ready | AllProviderEvents.Error,
    providerName: string,
    message?: string,
  ): void {
    const activeBindings = this.getActiveBindingsForProvider(provider);
    const expectedEpochs = new Map<ProviderWrapper<P, AnyProviderStatus>, number>();
    // Apply statuses across all active bindings first so newer events emitted by handlers are preserved.
    for (const [, activeWrapper] of activeBindings) {
      activeWrapper.status = status;
      expectedEpochs.set(activeWrapper, activeWrapper.advanceSettlementEpoch());
    }
    const extraDetails = eventType === AllProviderEvents.Error ? { message } : {};
    for (const [boundDomain, activeWrapper] of activeBindings) {
      const expectedEpoch = expectedEpochs.get(activeWrapper);
      const isCurrentSettlement = () =>
        this.isActiveWrapper(boundDomain, activeWrapper) && activeWrapper.settlementEpoch === expectedEpoch;
      if (!isCurrentSettlement()) {
        continue;
      }
      // fetch the most recent event emitters, some may have been added during init
      const emitterEntries: Array<[string | undefined, GenericEventEmitter<AnyProviderEvent> | undefined]> =
        boundDomain === undefined
          ? [
              ...[...this._clientEvents.keys()]
                .filter(isDefined)
                .filter((name) => !this._domainScopedProviders.has(name))
                .map<[string, GenericEventEmitter<AnyProviderEvent> | undefined]>((name) => [
                  name,
                  this._clientEvents.get(name),
                ]),
              [undefined, this._clientEvents.get(undefined)],
            ]
          : [[boundDomain, this.buildAndCacheEventEmitterForClient(boundDomain)]];
      for (const [emitterDomain, emitter] of emitterEntries) {
        if (!isCurrentSettlement()) {
          break;
        }
        if (
          boundDomain === undefined &&
          emitterDomain !== undefined &&
          this._domainScopedProviders.has(emitterDomain)
        ) {
          continue;
        }
        emitter?.emit(eventType, { clientName: boundDomain, domain: boundDomain, providerName, ...extraDetails });
      }
      if (!isCurrentSettlement()) {
        continue;
      }
      this._apiEmitter?.emit(eventType, {
        clientName: boundDomain,
        domain: boundDomain,
        providerName,
        ...extraDetails,
      });
    }
  }

  protected setAwaitableProvider(domainOrProvider?: string | P, providerOrUndefined?: P): Promise<void> | void {
    const domain = stringOrUndefined(domainOrProvider);
    const provider = objectOrUndefined<P>(domainOrProvider) ?? objectOrUndefined<P>(providerOrUndefined);

    if (!provider) {
      this._logger.debug('No provider defined, ignoring setProvider call');
      return;
    }

    const oldProvider = this.getProviderForClient(domain);
    const providerName = provider.metadata.name;

    this.assertDomainScopedBindingAllowed(provider, domain);

    // ignore no-ops, but preserve any in-flight initialization for callers awaiting setProviderAndWait
    if (oldProvider === provider) {
      this._logger.debug('Provider is already set, ignoring setProvider call');
      return this._pendingInitializations.get(provider);
    }

    if (!provider.runsOn) {
      this._logger.debug(`Provider '${provider.metadata.name}' has not defined its intended use.`);
    } else if (provider.runsOn !== this._runsOn) {
      throw new GeneralError(`Provider '${provider.metadata.name}' is intended for use on the ${provider.runsOn}.`);
    }

    const existingWrapper = this.getExistingWrapper(provider);
    const alreadyRegistered = existingWrapper !== undefined;
    const oldWrapper = domain ? this._domainScopedProviders.get(domain) : this._defaultProvider;
    const emitters = this.getAssociatedEventEmitters(domain);

    let initializationPromise: Promise<void> | void = undefined;
    const wrappedProvider = new ProviderWrapper<P, AnyProviderStatus>(
      provider,
      this._statusEnumType.NOT_READY,
      this._statusEnumType,
    );

    if (domain) {
      this._domainScopedProviders.set(domain, wrappedProvider);
    } else {
      this._defaultProvider = wrappedProvider;
    }

    oldWrapper?.detachStatusListeners();
    this.transferListeners(oldProvider, provider, domain, emitters);

    // initialize the provider if it implements "initialize" and it's not already registered
    if (typeof provider.initialize === 'function' && !alreadyRegistered) {
      const ownsEvents = this.ownsLifecycleEvents(provider);
      if (!ownsEvents) {
        this._logger.warn(
          `Provider '${providerName}' relies on deprecated SDK-synthesized lifecycle events; set emitsLifecycleEvents = true and emit PROVIDER_READY/PROVIDER_ERROR during initialize() instead.`,
        );
      }

      const recordInitError = (error: unknown) => {
        if (ownsEvents) {
          return;
        }
        const status =
          (error as OpenFeatureError)?.code === ErrorCode.PROVIDER_FATAL
            ? this._statusEnumType.FATAL
            : this._statusEnumType.ERROR;
        const message = (error as Error | undefined)?.message;
        this.settleLegacyBindings(provider, status, AllProviderEvents.Error, providerName, message);
      };

      const initContext = domain ? (this._domainScopedContext.get(domain) ?? this._context) : this._context;
      let resolveInit!: () => void;
      let rejectInit!: (reason?: unknown) => void;
      const sharedInitPromise = new Promise<void>((resolve, reject) => {
        resolveInit = resolve;
        rejectInit = reject;
      });
      // Prevent unhandled rejection warnings when callers use fire-and-forget setProvider().
      sharedInitPromise.catch(() => {});
      this._pendingInitializations.set(provider, sharedInitPromise);
      initializationPromise = sharedInitPromise;

      try {
        const rawInitPromise = provider.initialize(initContext, domain);
        if (rawInitPromise && typeof rawInitPromise.then === 'function') {
          rawInitPromise.then(
            () => {
              if (this._pendingInitializations.get(provider) === sharedInitPromise) {
                this._pendingInitializations.delete(provider);
                if (!ownsEvents) {
                  this.settleLegacyBindings(
                    provider,
                    this._statusEnumType.READY,
                    AllProviderEvents.Ready,
                    providerName,
                  );
                }
              }
              resolveInit();
            },
            (error) => {
              if (this._pendingInitializations.get(provider) === sharedInitPromise) {
                this._pendingInitializations.delete(provider);
                recordInitError(error);
              }
              rejectInit(error);
            },
          );
        } else {
          if (this._pendingInitializations.get(provider) === sharedInitPromise) {
            this._pendingInitializations.delete(provider);
          }
          resolveInit();
          initializationPromise = undefined;
        }
      } catch (error) {
        if (this._pendingInitializations.get(provider) === sharedInitPromise) {
          this._pendingInitializations.delete(provider);
          recordInitError(error);
        }
        rejectInit(error);
      }
    } else if (existingWrapper) {
      wrappedProvider.status = existingWrapper.status;
      if (existingWrapper.status === this._statusEnumType.READY && !this.ownsLifecycleEvents(provider)) {
        emitters.forEach((emitter) => {
          emitter?.emit(AllProviderEvents.Ready, { clientName: domain, domain, providerName });
        });
        this._apiEmitter?.emit(AllProviderEvents.Ready, { clientName: domain, domain, providerName });
      }
      initializationPromise = this._pendingInitializations.get(provider);
    } else if (!this.ownsLifecycleEvents(provider)) {
      wrappedProvider.status = this._statusEnumType.READY;
      emitters.forEach((emitter) => {
        emitter?.emit(AllProviderEvents.Ready, { clientName: domain, domain, providerName });
      });
      this._apiEmitter?.emit(AllProviderEvents.Ready, { clientName: domain, domain, providerName });
    }

    // Do not close a provider that is bound to any client
    if (!this.allProviders.includes(oldProvider)) {
      this._pendingInitializations.delete(oldProvider);
      oldProvider?.onClose?.()?.catch((err: Error | undefined) => {
        this._logger.error(`error closing provider: ${err?.message}, ${err?.stack}`);
      });
    }

    return initializationPromise;
  }

  protected getProviderForClient(domain?: string): P {
    if (!domain) {
      return this._defaultProvider.provider;
    }

    return this._domainScopedProviders.get(domain)?.provider ?? this._defaultProvider.provider;
  }

  protected buildAndCacheEventEmitterForClient(domain?: string): GenericEventEmitter<AnyProviderEvent> {
    const emitter = this._clientEvents.get(domain);

    if (emitter) {
      return emitter;
    }

    // lazily add the event emitters
    const newEmitter = this._createEventEmitter();
    this._clientEvents.set(domain, newEmitter);

    const clientProvider = this.getProviderForClient(domain);
    const forwarders = Object.values<AllProviderEvents>(AllProviderEvents).map<[AllProviderEvents, EventHandler, P]>(
      (eventType) => {
        const handler: EventHandler = async (details) => {
          newEmitter.emit(eventType, {
            ...details,
            clientName: domain,
            domain,
            providerName: clientProvider.metadata.name,
          });
        };
        clientProvider.events?.addHandler(eventType, handler);
        return [eventType, handler, clientProvider];
      },
    );
    this._clientEventHandlers.set(domain, [...(this._clientEventHandlers.get(domain) ?? []), ...forwarders]);

    return newEmitter;
  }

  private getUnboundEmitters(): GenericEventEmitter<AnyProviderEvent>[] {
    const domainScopedProviders = [...this._domainScopedProviders.keys()];
    const eventEmitterNames = [...this._clientEvents.keys()].filter(isDefined);
    const unboundEmitterNames = eventEmitterNames.filter((name) => !domainScopedProviders.includes(name));
    return [
      // all unbound, named emitters
      ...unboundEmitterNames.map((name) => this._clientEvents.get(name)),
      // the default emitter
      this._clientEvents.get(undefined),
    ].filter(isDefined);
  }

  protected getAssociatedEventEmitters(domain: string | undefined) {
    return domain ? [this.buildAndCacheEventEmitterForClient(domain)] : this.getUnboundEmitters();
  }

  private transferListeners(
    oldProvider: P,
    newProvider: P,
    domain: string | undefined,
    emitters: (GenericEventEmitter<AnyProviderEvent> | undefined)[],
  ) {
    this._clientEventHandlers
      .get(domain)
      ?.forEach(([eventType, handler]) => oldProvider.events?.removeHandler(eventType, handler));

    if (domain === undefined) {
      for (const [clientDomain, handlers] of this._clientEventHandlers.entries()) {
        if (clientDomain !== undefined && !this._domainScopedProviders.has(clientDomain)) {
          handlers.forEach(([eventType, handler]) => oldProvider.events?.removeHandler(eventType, handler));
          this._clientEventHandlers.delete(clientDomain);
        }
      }
    }

    // iterate over the event types
    const newClientHandlers = Object.values(AllProviderEvents).map<[AllProviderEvents, EventHandler, P]>(
      (eventType) => {
        const handler = async (details?: EventDetails) => {
          const isEmitterDomainScoped = (emitter: GenericEventEmitter<AnyProviderEvent> | undefined): boolean => {
            if (domain !== undefined || !emitter) {
              return false;
            }
            for (const boundDomain of this._domainScopedProviders.keys()) {
              if (this._clientEvents.get(boundDomain) === emitter) {
                return true;
              }
            }
            return false;
          };
          // Re-check each emitter immediately before emitting in case an earlier handler binds a domain mid-dispatch.
          emitters.forEach((emitter) => {
            if (isEmitterDomainScoped(emitter)) {
              return;
            }
            emitter?.emit(eventType, {
              ...details,
              clientName: domain,
              domain,
              providerName: newProvider.metadata.name,
            });
          });
          this._apiEmitter.emit(eventType, {
            ...details,
            clientName: domain,
            domain,
            providerName: newProvider.metadata.name,
          });
        };

        return [eventType, handler, newProvider];
      },
    );

    this._clientEventHandlers.set(domain, newClientHandlers);
    newClientHandlers.forEach(([eventType, handler]) => newProvider.events?.addHandler(eventType, handler));
  }

  async close(): Promise<void> {
    try {
      await this?._defaultProvider.provider?.onClose?.();
    } catch (err) {
      this.handleShutdownError(this._defaultProvider.provider, err);
    }

    const wrappers = Array.from(this._domainScopedProviders);

    await Promise.all(
      wrappers.map(async ([, wrapper]) => {
        try {
          await wrapper?.provider.onClose?.();
        } catch (err) {
          this.handleShutdownError(wrapper?.provider, err);
        }
      }),
    );
  }

  protected async clearProvidersAndSetDefault(defaultProvider: P): Promise<void> {
    try {
      await this.close();
    } catch (err) {
      this._logger.error('Unable to cleanly close providers. Resetting to the default configuration.');
    } finally {
      this._defaultProvider.detachStatusListeners();
      this._domainScopedProviders.forEach((wrapper) => wrapper.detachStatusListeners());
      this._clientEventHandlers.forEach((handlers) => {
        handlers.forEach(([eventType, handler, ownerProvider]) =>
          ownerProvider.events?.removeHandler(eventType, handler),
        );
      });
      this._clientEventHandlers.clear();
      this._domainScopedProviders.clear();
      this._pendingInitializations.clear();
      this._defaultProvider = new ProviderWrapper<P, AnyProviderStatus>(
        defaultProvider,
        this._statusEnumType.NOT_READY,
        this._statusEnumType,
      );
    }
  }

  private getProviderInstanceBinding(provider: P): string | null {
    if (this._defaultProvider.provider === provider) {
      // Empty string represents the default (unbound) provider.
      return '';
    }

    for (const [domain, wrapper] of this._domainScopedProviders) {
      if (wrapper.provider === provider) {
        return domain;
      }
    }

    return null;
  }

  private assertDomainScopedBindingAllowed(provider: P, domain?: string): void {
    if (!provider.domainScoped) {
      return;
    }

    const existingBinding = this.getProviderInstanceBinding(provider);
    if (existingBinding === null) {
      return;
    }

    const requestedBinding = domain ?? '';
    if (existingBinding === requestedBinding) {
      return;
    }

    throw new GeneralError(`Cannot bind domain-scoped provider '${provider.metadata.name}' to more than one domain.`);
  }

  private get allProviders(): P[] {
    return [
      ...[...this._domainScopedProviders.values()].map((wrappers) => wrappers.provider),
      this._defaultProvider.provider,
    ];
  }

  private handleShutdownError(provider: P, err: unknown) {
    this._logger.error(`Error during shutdown of provider ${provider.metadata.name}: ${err}`);
    this._logger.error((err as Error)?.stack);
  }
}
