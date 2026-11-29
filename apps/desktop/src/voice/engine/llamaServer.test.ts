import { describe, expect, it } from "@effect/vitest";

import { discreteDevice } from "./llamaServer.ts";

describe("discreteDevice", () => {
  it("picks the dedicated GPU over the integrated one", () => {
    const listing = `Available devices:
  Vulkan0: Intel(R) RaptorLake-S Mobile Graphics Controller (16236 MiB, 15468 MiB free)
  Vulkan1: NVIDIA GeForce RTX 4070 Laptop GPU (7948 MiB, 5852 MiB free)`;
    expect(discreteDevice(listing)).toBe("Vulkan1");
  });

  it("leaves the choice to llama.cpp when there is only an integrated GPU", () => {
    expect(
      discreteDevice("  Vulkan0: Intel(R) UHD Graphics 620 (8000 MiB, 7000 MiB free)"),
    ).toBeUndefined();
    expect(discreteDevice("")).toBeUndefined();
  });
});
