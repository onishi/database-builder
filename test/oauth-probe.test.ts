import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeAll, expect, it } from "vitest";
import worker from "../src/worker/index";
import type { WorkerEnv } from "../src/worker/auth";
import { env, setup } from "./helpers";
import { OPS } from "../src/core/ops";
import type { Scope } from "../src/core/base";
import { createHash } from "node:crypto";
beforeAll(setup);
const domain="https://localhost";
const redirect="http://127.0.0.1:9876/callback";
const resource=domain+"/mcp";
const wenv = env as unknown as WorkerEnv;
const cfg = {...wenv, APP_ORIGIN:domain, DEV_LOGIN:"1"};
async function req(path:string,init:RequestInit={}) {
 const ectx=createExecutionContext();
 const headers = new Headers(init.headers); headers.set("host","localhost");
 const res=await worker.fetch(new Request(domain+path,{...init,headers,redirect:"manual"}),cfg,ectx);
 await waitOnExecutionContext(ectx); return res;
}
it("local test OAuth grant, token, and discovery",async()=>{
 const scopes=["read","write","schema","destructive"];
 const reg=await req("/register",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({client_name:"local compatibility probe",redirect_uris:[redirect],grant_types:["authorization_code","refresh_token"],response_types:["code"],token_endpoint_auth_method:"none"})});
 expect(reg.status).toBe(201);
 const client=await reg.json<any>(); 
 for (const [ask,grant] of [["read",["read"]],["read",scopes],[scopes.join(" "),scopes]] as [string,string[]][]) {
  const v="a".repeat(43), ch=createHash("sha256").update(v).digest("base64url");
  const url=new URLSearchParams({client_id:client.client_id,response_type:"code",redirect_uri:redirect,scope:ask,state:"test-state",code_challenge:ch,code_challenge_method:"S256",resource});
  const consent=await req("/authorize?"+url);
  expect(consent.status).toBe(200);
  const html=await consent.text(); const handle=html.match(/name="handle" value="([^"]+)"/)?.[1]; expect(handle).toBeTruthy();
  const cookies=consent.headers.getSetCookie().map(x=>x.split(";")[0]).join("; ");
  const body=new URLSearchParams({mode:"allow",handle:handle!});grant.filter(x=>x!=="read").forEach(x=>body.append("scope",x));
  const approved=await req("/authorize",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded",cookie:cookies,origin:domain},body:body.toString()});
  expect(approved.status).toBe(302);
  const code=new URL(approved.headers.get("location")!).searchParams.get("code");expect(code).toBeTruthy();
  const token=await req("/token",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"}, body:new URLSearchParams({grant_type:"authorization_code",client_id:client.client_id,code:code!,redirect_uri:redirect,code_verifier:v,resource}).toString()});
  const result=await token.json<any>();
  console.log("OAUTH",JSON.stringify({ask,grant,tokenStatus:token.status,returnedScope:result.scope,refreshIssued:!!result.refresh_token,error:result.error||null}));
  expect(token.status).toBe(200); expect(result.access_token).toBeTruthy();
  expect(result.scope.split(" ")).toEqual(grant); expect(result.refresh_token).toBeTruthy();
  const list=await req("/mcp",{method:"POST",headers:{"content-type":"application/json","accept":"application/json, text/event-stream","mcp-protocol-version":"2025-11-25","mcp-method":"tools/list",authorization:"Bearer "+result.access_token},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list",params:{}})});
  let raw=await list.text();let data:any;try {data=JSON.parse(raw)}catch{data=JSON.parse(raw.split("\n").find(s=>s.startsWith("data: "))!.slice(6))};
  console.log("LIST",JSON.stringify({ask,grant,httpStatus:list.status,count:data.result?.tools?.length,error:data.error?.code||null}));
  expect(list.status).toBe(200);expect(data.result.tools.map((t: {name:string})=>t.name).sort()).toEqual([...OPS.values()].filter(o=>!o.webOnly&&grant.includes(o.scope as Scope)).map(o=>o.name).sort());
 }
});
