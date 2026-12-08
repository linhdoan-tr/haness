import { EventEmitter } from "node:events";
const events=new EventEmitter();
export function requestAgentTaskScheduling(companyId:string) {events.emit("ready",companyId);}
export function onAgentTaskScheduling(listener:(companyId:string)=>void) {events.on("ready",listener);return ()=>events.off("ready",listener);}
