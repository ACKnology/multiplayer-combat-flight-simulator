import { describe, expect, test } from "bun:test";
import { MCP_TOOLS, mcpResourceFromState } from "../mcpRelayTools";

describe("catálogo MCP do relay", () => {
  test("34 ferramentas, nomes únicos, espelhando mcp/server.mjs", () => {
    expect(MCP_TOOLS.length).toBe(34);
    expect(new Set(MCP_TOOLS.map((t) => t.name)).size).toBe(34);
  });
  test("leitura vira __state e extrai a parte pedida", () => {
    const war = MCP_TOOLS.find((t) => t.name === "get_war")!;
    expect(war.commands({})).toEqual([{ action: "__state", args: {} }]);
    expect(war.fromState!({ war: { declared: true } })).toEqual({ declared: true });
  });
  test("set_time e adsb_control montam os comandos certos", () => {
    const time = MCP_TOOLS.find((t) => t.name === "set_time")!;
    expect(time.commands({ timeScale: 2, shiftHours: 1 })).toEqual([
      { action: "time_scale", args: { value: 2 } },
      { action: "shift_time", args: { hours: 1 } },
    ]);
    const adsb = MCP_TOOLS.find((t) => t.name === "adsb_control")!;
    expect(adsb.commands({ hex: "abc", follow: true })).toEqual([
      { action: "adsb_follow", args: { hex: "abc" } },
    ]);
  });
  test("resource extrai do estado", () => {
    expect(mcpResourceFromState("sim://weather", { weather: { wind: 3 } })).toEqual({ wind: 3 });
  });
});
