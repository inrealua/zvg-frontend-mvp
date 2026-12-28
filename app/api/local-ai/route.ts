import { NextResponse } from "next/server";
import { authorized, workerAction, LocalAiError } from "@/lib/local-ai-server";
export const dynamic="force-dynamic";
export const runtime="nodejs";
const MAX=512*1024;
function json(data:unknown,status=200){return NextResponse.json(data,{status,headers:{"Cache-Control":"no-store"}});}
export async function POST(req:Request){
  if(!authorized(req))return json({error:"unavailable"},404);
  try{
    if(!req.body)return json({error:"missing_body"},400);
    const reader=req.body.getReader(), chunks:Uint8Array[]=[];let total=0;
    for(;;){const {value,done}=await reader.read();if(done)break;total+=value.byteLength;if(total>MAX){await reader.cancel();return json({error:"too_large"},413);}chunks.push(value);}
    let body;
    try{body=JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{return json({error:"invalid_json"},400);}
    if(!body||typeof body!=="object"||Array.isArray(body)||typeof body.action!=="string")return json({error:"invalid_request"},400);
    return json(await workerAction(body.action,body));
  }catch(e){
    if(e instanceof LocalAiError)return json({error:e.code},e.status);
    // Never log a token, report, or document URL.
    return json({error:"local_ai_unavailable"},503);
  }
}
