const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');test("unapproved host dispatch is blocked",()=>{ const src=fs.readFileSync("extension/content.js","utf8");
const a=src.indexOf("const preparingExecutions="),b=src.indexOf("  function runApprovedCommands(",a);let blocked=false;
const box={transportInterrupted:false,ui:{messages:{snapshotApproval:{consume:()=>false}}},store:{get:()=>({}),set:()=>{blocked=true;}},settings:{},extensionAlive:()=>true,hostInfo:{},port:{}};
vm.createContext(box);vm.runInContext(src.slice(a,b),box);box.runCommand(1,{autoRun:true});assert.equal(blocked,true);});
