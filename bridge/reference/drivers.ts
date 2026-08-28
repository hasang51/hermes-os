import type { HermesRuntimeDriver } from "./runtime";

/**
 * Driver registry. `conformance` is the contract-verification driver that
 * ships with the bridge; `hermes-vps` is the slot where the real 24/7 Hermes
 * process on the VPS gets wired in (see ./runtimes/hermes-vps.ts).
 */
export async function loadDriver(name: string): Promise<HermesRuntimeDriver> {
  switch (name) {
    case "conformance":
      return (await import("./runtimes/conformance")).conformanceDriver;
    case "hermes-vps":
      return (await import("./runtimes/hermes-vps")).hermesVpsDriver;
    default:
      throw new Error(`unknown HERMES_BRIDGE_DRIVER "${name}" (expected: conformance | hermes-vps)`);
  }
}
