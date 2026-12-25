import { describe, expect, it } from 'vitest';
import { removeNetworkAccess } from './scriptSandbox';

/** A stand-in for the worker's global object: members on the object itself and on its prototypes. */
function fakeScope() {
  class EventTargetLike {
    addEventListener() {}
  }
  class WorkerGlobalScopeLike extends EventTargetLike {
    fetch() {}
    importScripts() {}
    get navigator() {
      return {};
    }
  }
  class DedicatedScopeLike extends WorkerGlobalScopeLike {
    postMessage() {}
  }
  return Object.assign(new DedicatedScopeLike(), { WebSocket: class {} }) as unknown as Record<string, unknown>;
}

const reachable = (scope: object, key: string) => {
  const found: unknown[] = [];
  for (let target: object | null = scope; target; target = Object.getPrototypeOf(target)) {
    const property = Object.getOwnPropertyDescriptor(target, key);
    if (property && (property.value !== undefined || property.get)) found.push(target);
  }
  return found.length > 0;
};

describe('removeNetworkAccess', () => {
  it('removes network functions from the object and its whole prototype chain', () => {
    const scope = fakeScope();
    removeNetworkAccess(scope);
    for (const key of ['fetch', 'importScripts', 'navigator', 'WebSocket']) {
      expect(scope[key]).toBeUndefined();
      expect(reachable(scope, key)).toBe(false);
    }
  });

  it('cannot be undone by the script', () => {
    const scope = fakeScope();
    removeNetworkAccess(scope);
    expect(() => Object.defineProperty(scope, 'fetch', { value: () => {} })).toThrow(TypeError);
  });

  it('keeps what the worker itself needs', () => {
    const scope = fakeScope();
    removeNetworkAccess(scope);
    expect(scope.postMessage).toBeTypeOf('function');
    expect(scope.addEventListener).toBeTypeOf('function');
  });
});
