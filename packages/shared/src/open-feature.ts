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
  private _pendingContextChangedEpoch: number | null = null;
  private _settlementEpoch = 0;
  private _reconciliationEpoch = 0;
  private _eventDispatchEpoch = 0;

  constructor(
    private _provider: P,
    private _status: S,
    _statusEnumType: typeof ClientProviderStatus | typeof ServerProviderStatus,
  ) {}

  detachStatusListeners(): void {
    // Provider event listeners are managed centrally by OpenFeatureCommonAPI.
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

  advanceSettlementEpoch(clearPendingContextChanged = true): number {
    this._settlementEpoch++;
    if (clearPendingContextChanged) {
      this._pendingContextChangedEpoch = null;
    }
    return this._settlementEpoch;
  }

  get reconciliationEpoch(): number {
    return this._reconciliationEpoch;
  }

  advanceReconciliationEpoch(): number {
    this._reconciliationEpoch++;
    this._pendingContextChangedEpoch = null;
    return this._reconciliationEpoch;
  }

  get eventDispatchEpoch(): number {
    return this._eventDispatchEpoch;
  }

  advanceEventDispatchEpoch(): number {
    this._eventDispatchEpoch++;
    return this._eventDispatchEpoch;
  }

  markPendingContextChanged(epoch: number): void {
    this._pendingContextChangedEpoch = epoch;
  }

  consumePendingContextChanged(expectedEpoch: number): boolean {
    if (this._pendingContextChangedEpoch !== expectedEpoch) {
      return false;
    }
    this._pendingContextChangedEpoch = null;
    return true;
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

  private readonly _providerEventListeners: Map<P, [AllProviderEvents, EventHandler][]> = new Map();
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

  protected isActiveWrapper(domain: string | undefined, wrapper: ProviderWrapper<P, AnyProviderStatus>): boolean {
    const currentWrapper = domain === undefined ? this._defaultProvider : this._domainScopedProviders.get(domain);
    return currentWrapper === wrapper;
  }

  private getNextStatusForProviderEvent(
    eventType: AllProviderEvents,
    details?: EventDetails,
  ): AnyProviderStatus | undefined {
    switch (eventType) {
      case AllProviderEvents.Ready:
      case AllProviderEvents.ContextChanged:
        return this._statusEnumType.READY;
      case AllProviderEvents.Stale:
        return this._statusEnumType.STALE;
      case AllProviderEvents.Error:
        return details?.errorCode === ErrorCode.PROVIDER_FATAL
          ? this._statusEnumType.FATAL
          : this._statusEnumType.ERROR;
      case AllProviderEvents.Reconciling:
        return 'RECONCILING' in this._statusEnumType ? this._statusEnumType.RECONCILING : undefined;
      default:
        return undefined;
    }
  }

  private isReconciliationEvent(eventType: AllProviderEvents): boolean {
    return eventType === AllProviderEvents.Reconciling || eventType === AllProviderEvents.ContextChanged;
  }

  private isBindingCurrent(
    boundDomain: string | undefined,
    wrapper: ProviderWrapper<P, AnyProviderStatus>,
    expectedEpoch: number | undefined,
    expectedStatus?: AnyProviderStatus,
    eventType?: AllProviderEvents,
    expectedReconciliationEpoch?: number,
    expectedDispatchEpoch?: number,
  ): boolean {
    if (!this.isActiveWrapper(boundDomain, wrapper)) {
      return false;
    }
    if (expectedStatus === undefined) {
      return true;
    }
    if (
      wrapper.settlementEpoch !== expectedEpoch ||
      (expectedReconciliationEpoch !== undefined && wrapper.reconciliationEpoch !== expectedReconciliationEpoch) ||
      (expectedDispatchEpoch !== undefined && wrapper.eventDispatchEpoch !== expectedDispatchEpoch)
    ) {
      return false;
    }
    return (
      wrapper.status === expectedStatus ||
      (eventType === AllProviderEvents.Ready &&
        'RECONCILING' in this._statusEnumType &&
        wrapper.status === this._statusEnumType.RECONCILING)
    );
  }

  private emitToBindingEmitters(
    boundDomain: string | undefined,
    eventType: AllProviderEvents,
    payload: EventDetails & { providerName: string },
    isCurrent: () => boolean,
  ): void {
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
        : [[boundDomain, this._clientEvents.get(boundDomain)]];

    for (const [emitterDomain, emitter] of emitterEntries) {
      if (!isCurrent()) {
        break;
      }
      if (boundDomain === undefined && emitterDomain !== undefined && this._domainScopedProviders.has(emitterDomain)) {
        continue;
      }
      emitter?.emit(eventType, {
        ...payload,
        clientName: emitterDomain,
        domain: emitterDomain,
      });
    }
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
        this.isBindingCurrent(boundDomain, activeWrapper, expectedEpoch, status, eventType);
      if (!isCurrentSettlement()) {
        continue;
      }
      this.emitToBindingEmitters(boundDomain, eventType, { providerName, ...extraDetails }, isCurrentSettlement);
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

    this.ensureProviderEventListeners(provider);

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
      if (existingWrapper.status === this._statusEnumType.READY) {
        const expectedEpoch = wrappedProvider.settlementEpoch;
        const expectedReconciliationEpoch = wrappedProvider.reconciliationEpoch;
        const expectedDispatchEpoch = wrappedProvider.eventDispatchEpoch;
        const isCurrentRebind = (rebindEventType: AllProviderEvents) =>
          this.isBindingCurrent(
            domain,
            wrappedProvider,
            expectedEpoch,
            this._statusEnumType.READY,
            rebindEventType,
            expectedReconciliationEpoch,
            expectedDispatchEpoch,
          );
        if (!this.ownsLifecycleEvents(provider)) {
          this.emitToBindingEmitters(domain, AllProviderEvents.Ready, { providerName }, () =>
            isCurrentRebind(AllProviderEvents.Ready),
          );
          if (isCurrentRebind(AllProviderEvents.Ready)) {
            this._apiEmitter?.emit(AllProviderEvents.Ready, { clientName: domain, domain, providerName });
          }
        } else {
          // Do not synthesize Ready for an owned provider; notify the newly bound domain's client listeners.
          this.emitToBindingEmitters(domain, AllProviderEvents.ContextChanged, { providerName }, () =>
            isCurrentRebind(AllProviderEvents.ContextChanged),
          );
        }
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
      this.detachProviderEventListeners(oldProvider);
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
    this.ensureProviderEventListeners(this.getProviderForClient(domain));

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

  private ensureProviderEventListeners(provider: P): void {
    if (!provider.events || this._providerEventListeners.has(provider)) {
      return;
    }

    const listeners: [AllProviderEvents, EventHandler][] = Object.values(AllProviderEvents).map((eventType) => {
      const handler: EventHandler = async (details?: EventDetails) => {
        const activeBindings = this.getActiveBindingsForProvider(provider);
        if (activeBindings.length === 0) {
          return;
        }

        const nextStatus = this.getNextStatusForProviderEvent(eventType, details);
        const isReconciliation = this.isReconciliationEvent(eventType);
        const expectedEpochs = new Map<ProviderWrapper<P, AnyProviderStatus>, number>();
        const expectedReconciliationEpochs = new Map<ProviderWrapper<P, AnyProviderStatus>, number>();
        const expectedDispatchEpochs = new Map<ProviderWrapper<P, AnyProviderStatus>, number>();
        // Update all active bindings before forwarding so nested events supersede remaining deliveries.
        for (const [, activeWrapper] of activeBindings) {
          if (nextStatus !== undefined) {
            activeWrapper.status = nextStatus;
            const dispatchEpoch = activeWrapper.advanceEventDispatchEpoch();
            if (isReconciliation) {
              expectedEpochs.set(activeWrapper, activeWrapper.settlementEpoch);
              expectedReconciliationEpochs.set(activeWrapper, activeWrapper.reconciliationEpoch);
              expectedDispatchEpochs.set(activeWrapper, dispatchEpoch);
            } else {
              expectedEpochs.set(
                activeWrapper,
                activeWrapper.advanceSettlementEpoch(eventType !== AllProviderEvents.Stale),
              );
            }
          }
        }

        const providerName = provider.metadata.name;
        for (const [boundDomain, activeWrapper] of activeBindings) {
          const expectedEpoch = expectedEpochs.get(activeWrapper);
          const expectedReconciliationEpoch = expectedReconciliationEpochs.get(activeWrapper);
          const expectedDispatchEpoch = expectedDispatchEpochs.get(activeWrapper);
          const isCurrent = () =>
            this.isBindingCurrent(
              boundDomain,
              activeWrapper,
              expectedEpoch,
              nextStatus,
              eventType,
              expectedReconciliationEpoch,
              expectedDispatchEpoch,
            );
          if (!isCurrent()) {
            continue;
          }
          this.emitToBindingEmitters(boundDomain, eventType, { ...details, providerName }, isCurrent);
          if (!isCurrent()) {
            continue;
          }
          this._apiEmitter.emit(eventType, {
            ...details,
            clientName: boundDomain,
            domain: boundDomain,
            providerName,
          });
        }
      };

      provider.events?.addHandler(eventType, handler);
      return [eventType, handler];
    });

    this._providerEventListeners.set(provider, listeners);
  }

  private detachProviderEventListeners(provider: P): void {
    const listeners = this._providerEventListeners.get(provider);
    if (!listeners) {
      return;
    }
    listeners.forEach(([eventType, handler]) => provider.events?.removeHandler(eventType, handler));
    this._providerEventListeners.delete(provider);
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
      [...this._providerEventListeners.keys()].forEach((provider) => this.detachProviderEventListeners(provider));
      this._providerEventListeners.clear();
      this._domainScopedProviders.clear();
      this._pendingInitializations.clear();
      this._defaultProvider = new ProviderWrapper<P, AnyProviderStatus>(
        defaultProvider,
        this._statusEnumType.NOT_READY,
        this._statusEnumType,
      );
      this.ensureProviderEventListeners(defaultProvider);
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
