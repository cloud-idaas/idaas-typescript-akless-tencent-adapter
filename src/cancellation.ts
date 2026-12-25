import { CredentialException } from '@cloud-idaas/core-sdk';

/** Detaches SDK waits without taking ownership of an injected asynchronous source. */
export function interruptible<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new CredentialException('SDK operation is closed', 'Closed'));
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    void operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
