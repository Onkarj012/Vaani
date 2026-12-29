export interface LatestResponse {
  run: <T>(request: () => Promise<T>, apply: (value: T) => void | Promise<void>) => Promise<void>;
  cancel: () => void;
}

/** Applies only the response to the newest request, so a slow older one cannot overwrite it. */
export function createLatestResponse(): LatestResponse {
  let newest = 0;
  return {
    run: async (request, apply) => {
      const id = ++newest;
      const value = await request();
      if (id === newest) await apply(value);
    },
    cancel: () => { newest += 1; },
  };
}
