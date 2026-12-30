import React from 'react';
import { createRoot } from 'react-dom/client';
import { OpenFeature, OpenFeatureProvider, TypedInMemoryProvider, useBooleanFlagValue } from '@openfeature/react-sdk';

const flagKey = 'new-checkout';
const requestedVariant = new URLSearchParams(window.location.search).get(flagKey);

await OpenFeature.setProviderAndWait(
  new TypedInMemoryProvider({
    [flagKey]: {
      disabled: false,
      variants: { on: true, off: false },
      defaultVariant: requestedVariant === 'on' ? 'on' : 'off',
    },
  }),
);

function Checkout() {
  const showNewCheckout = useBooleanFlagValue(flagKey, false);
  return (
    <main>
      <h1>{showNewCheckout ? 'New checkout' : 'Standard checkout'}</h1>
    </main>
  );
}

createRoot(document.getElementById('root')).render(
  <OpenFeatureProvider>
    <Checkout />
  </OpenFeatureProvider>,
);
