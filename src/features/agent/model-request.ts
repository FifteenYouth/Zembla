export function waitForModel<T>(request: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return request;
  let abort = () => {};
  const stopped = new Promise<never>((_resolve, reject) => {
    abort = () => reject(new DOMException("Model request cancelled.", "AbortError"));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  return Promise.race([request, stopped]).finally(() => signal.removeEventListener("abort", abort));
}
