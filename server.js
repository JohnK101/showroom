const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');
const PORT = process.env.PORT || 3000;
const page = path.join(__dirname, 'index.html');
const rooms = new Map();
const server = http.createServer((req, res) => {
  const p = req.url.split('?')[0];
  if (p !== '/' && p !== '/index.html') { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  fs.createReadStream(page).pipe(res);
});
const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });
function getRoom(id) {
  let r = rooms.get(id);
  if (!r) { r = { url:'', playing:false, time:0, at:Date.now(), chat:[], users:new Set(), host:null, timer:null }; rooms.set(id,r); }
  clearTimeout(r.timer); return r;
}
const position = r => r.time + (r.playing ? (Date.now()-r.at)/1000 : 0);
const snapshot = r => ({ url:r.url, playing:r.playing, time:position(r) });
const send = (ws,msg) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg));
const broadcast = (r,msg,except) => r.users.forEach(u => u !== except && send(u,msg));
function people(r) { broadcast(r,{type:'people',names:[...r.users].map(u=>({name:u.name,host:u===r.host}))}); }
function say(r,entry) { r.chat.push(entry); if(r.chat.length>150)r.chat.shift(); broadcast(r,{type:'chat',...entry}); }
wss.on('connection',ws=>{
  let room=null; ws.alive=true; ws.on('pong',()=>ws.alive=true); ws.on('error',()=>{});
  ws.on('message',raw=>{
    let m; try{m=JSON.parse(raw)}catch{return} if(!m||typeof m!=='object')return;
    if(m.type==='join'){
      if(room||!/^[a-z0-9]{6,32}$/.test(m.room))return;
      room=getRoom(m.room); ws.name=String(m.name||'Guest').trim().slice(0,24)||'Guest'; room.users.add(ws); if(!room.host)room.host=ws;
      send(ws,{type:'welcome',state:snapshot(room),chat:room.chat,isHost:room.host===ws}); people(room); return;
    }
    if(!room)return;
    if(m.type==='signal'){const target=[...room.users].find(u=>u!==ws);if(target&&m.data&&typeof m.data==='object')send(target,{type:'signal',data:m.data});return;}
    if(m.type==='chat'){const text=String(m.text||'').trim().slice(0,500);if(text)say(room,{name:ws.name,text,at:Date.now()});return;}
    if(m.type==='react'){broadcast(room,{type:'react',emoji:String(m.emoji||'').slice(0,4)});return;}
    if(m.type==='ping'){send(ws,{type:'pong'});return;}
    if(m.type==='countdown'){if(ws===room.host)broadcast(room,{type:'countdown'});return;}
    if(ws!==room.host){send(ws,{type:'notice',text:'Only the host controls the movie.'});return;}
    if(m.type==='load'){
      const url=String(m.url||'').slice(0,4000); if(!/^(https?:\/\/|local:)/i.test(url))return;
      Object.assign(room,{url,playing:false,time:0,at:Date.now()}); broadcast(room,{type:'state',state:snapshot(room),by:ws.name});
    }else if(['play','pause','seek'].includes(m.type)){
      if(m.url!==room.url)return; const t=Number.isFinite(m.time)?Math.max(0,m.time):position(room);
      if(m.type!=='seek')room.playing=m.type==='play'; room.time=t; room.at=Date.now(); broadcast(room,{type:'state',state:snapshot(room),by:ws.name});
    }
  });
  ws.on('close',()=>{
    if(!room)return; room.users.delete(ws);
    if(room.host===ws){room.host=room.users.values().next().value||null;broadcast(room,{type:'host',name:room.host?.name||null});}
    people(room);
    if(!room.users.size){room.time=position(room);room.playing=false;const id=[...rooms].find(([,r])=>r===room)?.[0];room.timer=setTimeout(()=>rooms.delete(id),6*60*60*1000);}
  });
});
setInterval(()=>wss.clients.forEach(ws=>{if(!ws.alive)return ws.terminate();ws.alive=false;ws.ping();}),30000);
server.listen(PORT,()=>console.log(`Movie room running on port ${PORT}`));
