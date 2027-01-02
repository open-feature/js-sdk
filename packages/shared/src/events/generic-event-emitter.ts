import type { Logger, ManageLogger } from '../logger';
import { SafeLogger } from '../logger';
import type { ProviderEventEmitter } from './provider-event-emitter';
import type { EventContext, EventDetails, EventHandler } from './eventing';
import type { AnyProviderEvent } from './events';
import { AllProviderEvents } from './events';

/**
 * The GenericEventEmitter should only be used within the SDK. It supports additional properties that can be included
 * in the event details.
 */
export abstract class GenericEventEmitter<
  E extends AnyProviderEvent,
  AdditionalContext extends Record<string, unknown> = Record<string, unknown>,
>
  implements ProviderEventEmitter<E>, ManageLogger<GenericEventEmitter<E, AdditionalContext>>
{
  protected abstract readonly eventEmitter: PlatformEventEmitter;

  private readonly _handlers: { [key in AnyProviderEvent]: WeakMap<EventHandler, EventHandler[]> } = {
    [AllProviderEvents.ConfigurationChanged]: new WeakMap<EventHandler, EventHandler[]>(),
    [AllProviderEvents.ContextChanged]: new WeakMap<EventHandler, EventHandler[]>(),
    [AllProviderEvents.Ready]: new WeakMap<EventHandler, EventHandler[]>(),
    [AllProviderEvents.Error]: new WeakMap<EventHandler, EventHandler[]>(),
    [AllProviderEvents.Stale]: new WeakMap<EventHandler, EventHandler[]>(),
    [AllProviderEvents.Reconciling]: new WeakMap<EventHandler, EventHandler[]>(),
  };
  private _eventLogger?: Logger;

  constructor(private readonly globalLogger?: () => Logger) {}

  // here we use E, to restrict the events a provider can manually emit (PROVIDER_CONTEXT_CHANGED is emitted by the SDK)
  emit(eventType: E, context?: EventContext): void {
    this.eventEmitter.emit(eventType, context);
  }

  addHandler(eventType: AnyProviderEvent, handler: EventHandler): void {
    this.addHandlerWithSignal(eventType, handler);
  }

  /**
   * Bind cancellation to this registration, even when the callback is reused.
   * @param {AnyProviderEvent} eventType Provider event to observe.
   * @param {EventHandler} handler Callback to register.
   * @param {AbortSignal} signal Aborting this signal removes only this registration.
   */
  addHandlerWithSignal(eventType: AnyProviderEvent, handler: EventHandler, signal?: AbortSignal): void {
    if (signal?.aborted) return;
    // The handlers have to be wrapped with an async function because if a synchronous functions throws an error,
    // the other handlers will not run.
    const asyncHandler = async (details?: EventDetails) => {
      try {
        await handler(details);
      } catch (err) {
        this._logger?.error('Error running event handler:', err);
      }
    };
    // The async handler has to be written to the map, because we need to get the wrapper function when deleting a listener
    const existingAsyncHandlers = this._handlers[eventType].get(handler);

    // we allow duplicate event handlers, similar to node,
    // see: https://nodejs.org/api/events.html#emitteroneventname-listener
    // and https://nodejs.org/api/events.html#emitterremovelistenereventname-listener
    this._handlers[eventType].set(handler, [...(existingAsyncHandlers || []), asyncHandler]);
    this.eventEmitter.on(eventType, asyncHandler);

    signal?.addEventListener?.(
      'abort',
      () => {
        const registrations = this._handlers[eventType].get(handler);
        const index = registrations?.indexOf(asyncHandler) ?? -1;
        if (!registrations || index < 0) return;
        registrations.splice(index, 1);
        this.eventEmitter.removeListener(eventType, asyncHandler);
      },
      { once: true },
    );
  }

  removeHandler(eventType: AnyProviderEvent, handler: EventHandler): void {
    // Get the wrapper function for this handler, to delete it from the event emitter
    const existingAsyncHandlers = this._handlers[eventType].get(handler);

    if (existingAsyncHandlers) {
      const removedAsyncHandler = existingAsyncHandlers.pop();
      if (removedAsyncHandler) {
        this.eventEmitter.removeListener(eventType, removedAsyncHandler);
      }
    }
  }

  removeAllHandlers(eventType?: AnyProviderEvent): void {
    // If giving undefined, the listeners are not removed, so we have to check explicitly
    if (eventType) {
      this.eventEmitter.removeAllListeners(eventType);
    } else {
      this.eventEmitter.removeAllListeners();
    }
  }

  getHandlers(eventType: AnyProviderEvent): EventHandler[] {
    return this.eventEmitter.listeners(eventType) as EventHandler[];
  }

  setLogger(logger: Logger): this {
    this._eventLogger = new SafeLogger(logger);
    return this;
  }

  protected get _logger() {
    return this._eventLogger ?? this.globalLogger?.();
  }
}

/**
 * This is an un-exported type that corresponds to NodeJS.EventEmitter.
 * We can't use that type here, because this module is used in both the browser, and the server.
 * In the server, node (or whatever server runtime) provides an implementation for this.
 * In the browser, we bundle in the popular 'EventEmitter3' package, which is a polyfill of NodeJS.EventEmitter.
 */
/* eslint-disable */
interface PlatformEventEmitter {
  addListener(eventName: string | symbol, listener: (...args: any[]) => void): this;
  on(eventName: string | symbol, listener: (...args: any[]) => void): this;
  once(eventName: string | symbol, listener: (...args: any[]) => void): this;
  removeListener(eventName: string | symbol, listener: (...args: any[]) => void): this;
  off(eventName: string | symbol, listener: (...args: any[]) => void): this;
  removeAllListeners(event?: string | symbol): this;
  listeners(eventName: string | symbol): Function[];
  emit(eventName: string | symbol, ...args: any[]): boolean;
  listenerCount(eventName: string | symbol, listener?: Function): number;
  eventNames(): Array<string | symbol>;
}
