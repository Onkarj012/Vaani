import { describe, expect, it, vi } from "vitest";
import { createLatestResponse } from "@renderer/lib/latestResponse";

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("latest response", () => {
  it("drops an older save response that lands after a newer reload", async () => {
    const latest = createLatestResponse();
    const save = deferred<string>();
    const apply = vi.fn();
    const saving = latest.run(() => save.promise, apply);
    await latest.run(async () => "with overlay rule", apply);
    save.resolve("without overlay rule");
    await saving;
    expect(apply.mock.calls).toEqual([["with overlay rule"]]);
  });

  it("drops a response that arrives after cancel", async () => {
    const latest = createLatestResponse();
    const check = deferred<string>();
    const apply = vi.fn();
    const checking = latest.run(() => check.promise, apply);
    latest.cancel();
    check.resolve("valid");
    await checking;
    expect(apply).not.toHaveBeenCalled();
  });
});
