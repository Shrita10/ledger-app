// iPhone and iPad browsers may lack "for await" over streams, which the PDF reader needs.
const proto = globalThis.ReadableStream?.prototype;
if (proto && !proto[Symbol.asyncIterator]) {
  const values = function ({ preventCancel = false } = {}) {
    const reader = this.getReader();
    return {
      async next() { try { const r = await reader.read(); if (r.done) reader.releaseLock(); return r; } catch (e) { reader.releaseLock(); throw e; } },
      async return(value) { if (!preventCancel) await reader.cancel(value); reader.releaseLock(); return { done: true, value }; },
      [Symbol.asyncIterator]() { return this; }
    };
  };
  for (const key of ['values', Symbol.asyncIterator]) Object.defineProperty(proto, key, { value: values, writable: true, configurable: true });
}
