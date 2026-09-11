import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

// React refuses to batch updates unless the environment says tests are driving
// it, which produces noisy warnings and unreliable assertions.
declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  cleanup();
});
