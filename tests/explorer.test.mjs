import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { GET, POST } from "../dist/http/routes/api/explorer.js";
import { registerClient, getClientById, resetRegistry } from "../dist/bridge/handlers/shared/registry.js";
import { takeHttpCommands, handleRobloxResponse, resetPrimaryState } from "../dist/bridge/handlers/shared/communication.js";

test("Explorer routes validate sessions, paginate independently and dispatch typed mutations", async (t) => {
  const clientId = registerClient({ username:"ExplorerFixture", userId:1, placeId:1, jobId:"fixture-job", placeName:"Test", transport:"http", supportedTools:["explore-instances","edit-explorer-instance"] });
  const client = getClientById(clientId);
  const server = createServer((req,res) => {
    const url = new URL(req.url, "http://localhost");
    void (req.method === "POST" ? POST : GET)(req,res,url);
  });
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const base = origin + "/api/explorer";
  const get = (params) => fetch(base+"?"+new URLSearchParams({clientId,jobId:"fixture-job",...params}));
  const post = (body, headers={}) => fetch(base,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,...headers},body:JSON.stringify({clientId,jobId:"fixture-job",...body})});
  const next = async () => {
    for(let i=0;i<200;i++){
      const commands=takeHttpCommands(client);
      if(commands.length){assert.equal(commands.length,1);return JSON.parse(commands[0]);}
      await sleep(10);
    }
    throw new Error("No Explorer command received");
  };
  const respond=(command,data)=>handleRobloxResponse({id:command.id,data,success:true},clientId);
  t.after(async()=>{ resetPrimaryState(); resetRegistry(); await new Promise(resolve=>server.close(resolve)); });
  for (const operation of ["children","properties","attributes","tags","search","ancestors","classes"]) {
    const pending=get({operation,debugId:"node-1",offset:"20",limit:"10",filter:"part"});
    const command=await next();
    assert.equal(command.type,"explore-instances");
    assert.equal(command.operation,operation);
    assert.equal(command.offset,20);
    assert.equal(command.limit,10);
    assert.equal(command.mutating,false);
    respond(command,{entries:[{id:"node-2"}],total:65,nextOffset:30});
    const response=await pending;
    assert.equal(response.status,200);
    assert.equal((await response.json()).nextOffset,30);
  }
  assert.equal((await get({operation:"children",jobId:"other"})).status,409);
  assert.equal((await get({operation:"destroy"})).status,400);
  assert.equal((await post({operation:"rename",debugId:"node-1",name:"Name",confirmed:false})).status,400);
  assert.equal((await post({operation:"property",debugId:"node-1",name:"Name",kind:"function",value:"test",confirmed:true})).status,400);
  assert.equal((await post({operation:"group",debugId:"node-1",ids:[],confirmed:true})).status,400);
  assert.equal((await post({operation:"destroy",debugId:"node-1",confirmed:true},{Origin:"https://another.example"})).status,403);
  assert.equal((await post({operation:"destroy",debugId:"node-1",confirmed:true},{Origin:"null"})).status,403);
  assert.deepEqual(takeHttpCommands(client),[]);
  const pending=post({operation:"property",debugId:"node-1",name:"Position",kind:"Vector3",value:"1,2,3",confirmed:true,source:"unrelated"});
  const command=await next();
  assert.equal(command.type,"edit-explorer-instance");
  assert.equal(command.mutating,true);
  assert.equal(command.confirmed,true);
  assert.equal(command.value,"1,2,3");
  assert.equal(command.source,undefined);
  respond(command,{ok:true,entry:{id:"node-1"}});
  assert.equal((await pending).status,200);
  const group=post({operation:"group",debugId:"node-1",ids:["node-1","node-2"],confirmed:true});
  const groupCommand=await next();
  assert.deepEqual(groupCommand.ids,["node-1","node-2"]);
  respond(groupCommand,{ok:true,entry:{id:"group"}});
  assert.equal((await group).status,200);
});
