/**
 * Structured LIFO resource disposal helpers with error isolation.
 */

import type { Disposable } from '@valdevra/types';
export type { Disposable };

export type DisposableLike = Disposable | (() => Promise<void> | void);

export interface DisposableGroup extends Disposable {
  readonly isDisposed: boolean;
  readonly size: number;
  add(resource: DisposableLike): () => void;
  dispose(): Promise<void>;
}

function toDisposeFn(resource: DisposableLike): () => Promise<void> | void {
  return typeof resource === 'function' ? resource : () => resource.dispose();
}

export function createDisposableGroup(label = 'DisposableGroup'): DisposableGroup {
  const resources: DisposableLike[] = [];
  let disposed = false;

  return {
    get isDisposed(): boolean {
      return disposed;
    },
    get size(): number {
      return resources.length;
    },
    add(resource: DisposableLike): () => void {
      if (disposed) {
        void Promise.resolve()
          .then(() => toDisposeFn(resource)())
          .catch(() => undefined);
        return () => undefined;
      }
      resources.push(resource);
      return () => {
        const index = resources.indexOf(resource);
        if (index !== -1) {
          resources.splice(index, 1);
        }
      };
    },
    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      const pending = resources.splice(0, resources.length).reverse();
      const errors: unknown[] = [];

      for (const resource of pending) {
        try {
          await toDisposeFn(resource)();
        } catch (error) {
          errors.push(error);
        }
      }

      if (errors.length === 1) {
        throw errors[0];
      }
      if (errors.length > 1) {
        throw new AggregateError(
          errors,
          `${label} encountered ${errors.length} errors during disposal.`,
        );
      }
    },
  };
}
