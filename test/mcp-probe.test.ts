import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { expect, it } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import { buildServer } from "../src/worker/mcp";
import type { Ctx, Scope } from "../src/core/base";
import { OPS } from "../src/core/ops";
import { schemaOperation } from "../src/core/schema";
import { env } from "./helpers";

const sets: Scope[][] = [
 ["read"], ["read","write"], ["read","schema"], ["read","destructive"],
 ["read","write","schema"], ["read","write","schema","destructive"]
];
it("discovery with all independently selected OAuth grants", async () => {
 for (const scopes of sets) {
  const ctx: Ctx = { env, user: { id:"u_probe", name:"probe", can_create_database:false }, actor:"ai", via:"mcp", scopes:new Set(scopes) };
  const execution = createExecutionContext();
  const handler = createMcpHandler(() => buildServer(ctx), { allowedHostnames:["app.test"], allowedOriginHostnames:["app.test"] });
  const req = (method:string, params: Record<string,unknown>, protocol="2025-11-25")=> new Request("https://app.test/mcp", {method:"POST",headers:{"host":"app.test","content-type":"application/json","accept":"application/json, text/event-stream","mcp-protocol-version":protocol,"mcp-method":method},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})});
  const response = await handler(req("tools/list",{}),{},execution);
  const body = await response.text();
  let json: any; try {json=JSON.parse(body)} catch {json=JSON.parse(body.split("\n").find(s=>s.startsWith("data: "))!.slice(6));}
  const tools = json.result?.tools;
  console.log("PROBE", JSON.stringify({scopes,status:response.status,bytes:new TextEncoder().encode(body).length,count:tools?.length,error:json.error,largest:tools?.map((t:any)=>[t.name,JSON.stringify(t).length]).sort((a:any,b:any)=>b[1]-a[1]).slice(0,5)}));
  expect(response.status).toBe(200);
  expect(tools?.length).toBe([...OPS.values()].filter(o=>!o.webOnly&&scopes.includes(o.scope)).length);
  expect(tools.every((t: any)=>t.inputSchema.type==="object"&&t.annotations&&typeof t.annotations.readOnlyHint==="boolean")).toBe(true);
  for(const method of ["server/discover","tools/list"]) {
    const modern = await handler(req(method, { _meta: {"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"probe","version":"1.0"},"io.modelcontextprotocol/clientCapabilities":{}} }, "2026-07-28"),{},execution);
    const raw = await modern.text(); let val:any; try{val=JSON.parse(raw)}catch{val=JSON.parse(raw.split("\n").find(s=>s.startsWith("data: "))!.slice(6));}
    console.log("MODERN", JSON.stringify({scopes,method,status:modern.status,bytes:new TextEncoder().encode(raw).length,count:val.result?.tools?.length,error:val.error ?? null,versions:val.result?.supportedVersions}));
    expect(modern.status).toBe(200); expect(val.error).toBeUndefined();
    if(method==="tools/list") expect(val.result.tools.length).toBe(tools.length);
  }
  await waitOnExecutionContext(execution);
 }
});


it("advertises compatible Unicode key schemas without relaxing runtime checks", async () => {
  for (const key of ["日本語", "a_1ー・", "𠮷".repeat(60)]) {
    expect(schemaOperation.safeParse({ op: "add_table", name: "表", key }).success).toBe(true);
  }
  for (const key of ["", "a-b", "a b", "😀", "𠮷".repeat(61)]) {
    expect(schemaOperation.safeParse({ op: "add_table", name: "表", key }).success).toBe(false);
  }
  const ctx: Ctx = { env, user: { id: "u_probe", name: "probe", can_create_database: false }, actor: "ai", via: "mcp", scopes: new Set(["read", "write", "schema", "destructive"]) };
  const handler = createMcpHandler(() => buildServer(ctx), { allowedHostnames: ["app.test"], allowedOriginHostnames: ["app.test"] });
  const execution = createExecutionContext();
  const response = await handler(new Request("https://app.test/mcp", {
    method: "POST",
    headers: { host: "app.test", "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "probe", version: "1.0" }, "io.modelcontextprotocol/clientCapabilities": {} } } }),
  }), {}, execution);
  expect(response.status).toBe(200);
  const data: any = await response.json();
  expect(data.result.tools).toHaveLength(41);
  const tool = data.result.tools.find((entry: any) => entry.name === "update_schema");
  const serialized = JSON.stringify(tool.inputSchema);
  expect(serialized).not.toContain("\\p{");
  expect(serialized).toContain('"minLength":1,"maxLength":60');
  await waitOnExecutionContext(execution);
});
