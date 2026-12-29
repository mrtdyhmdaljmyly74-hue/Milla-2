import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 8080);
const MAX_PLAYERS = 10;
const ROUND_MS = 120_000;
const COIN_POSITIONS = [
  {id:'d01',x:-9,y:.55,z:-9},{id:'d02',x:-15,y:.55,z:-14},{id:'d03',x:-10,y:.55,z:-16},
  {id:'d04',x:9,y:.55,z:-9},{id:'d05',x:15,y:.55,z:-14},{id:'d06',x:10,y:.55,z:-16},
  {id:'d07',x:-9,y:.55,z:9},{id:'d08',x:-15,y:.55,z:14},{id:'d09',x:-10,y:.55,z:16},
  {id:'d10',x:9,y:.55,z:9},{id:'d11',x:15,y:.55,z:14},{id:'d12',x:10,y:.55,z:16},
  {id:'d13',x:0,y:.55,z:-12},{id:'d14',x:-12,y:.55,z:0},{id:'d15',x:12,y:.55,z:0},{id:'d16',x:0,y:.55,z:12}
];
const coinById = new Map(COIN_POSITIONS.map(c=>[c.id,c]));
const rooms = new Map();
const clients = new Map();

const mime = {
  '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.json':'application/json',
  '.glb':'model/gltf-binary', '.png':'image/png', '.jpg':'image/jpeg', '.svg':'image/svg+xml'
};

const server = http.createServer((req,res)=>{
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const file = path.resolve(PUBLIC, '.' + pathname);
  if (!file.startsWith(PUBLIC + path.sep) && file !== path.join(PUBLIC,'index.html')) {
    res.writeHead(403); return res.end('Forbidden');
  }
  fs.readFile(file,(err,data)=>{
    if(err){res.writeHead(404);return res.end('Not found');}
    res.writeHead(200,{'Content-Type':mime[path.extname(file)] || 'application/octet-stream','Cache-Control':'no-cache'});
    res.end(data);
  });
});

const wss = new WebSocketServer({server, path:'/ws', maxPayload:16*1024});
const now = () => Date.now();
const safeName = s => String(s || 'Gilla').replace(/[^\p{L}\p{N}_ -]/gu,'').trim().slice(0,16) || 'Gilla';
const code = () => crypto.randomBytes(3).toString('hex').toUpperCase();
const send = (ws,obj) => { if(ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify(obj)); };
const broadcast = (room,obj,except=null) => {
  for(const id of room.players){const c=clients.get(id);if(c && c.ws!==except)send(c.ws,obj);}
};
const snapshot = room => ({
  type:'roomState', code:room.code, hostId:room.hostId, status:room.status,
  mode:room.mode, monster:room.monster, map:room.map, roundEndsAt:room.roundEndsAt,
  coins:[...room.coinRemaining], players:[...room.players].map(id=>{const p=clients.get(id);return p?{
    id:p.id,name:p.name,role:p.role,form:p.form,alive:p.alive,
    position:p.position,yaw:p.yaw,tagged:p.tagged,wallet:p.wallet
  }:null;}).filter(Boolean)
});
function roomOf(client){return client.roomCode?rooms.get(client.roomCode):null;}
function sendState(room){broadcast(room,snapshot(room));}
function leave(client){
  const room=roomOf(client); if(!room)return;
  room.players.delete(client.id); client.roomCode=null;
  if(room.players.size===0){clearTimeout(room.timer);rooms.delete(room.code);return;}
  if(room.hostId===client.id)room.hostId=[...room.players][0];
  sendState(room);
}
function createRoom(client){
  leave(client);
  let id=code(); while(rooms.has(id))id=code();
  const room={code:id,hostId:client.id,players:new Set(),coinRemaining:new Set(COIN_POSITIONS.map(c=>c.id)),status:'lobby',mode:'shapeshifter',monster:'rot',map:'caves',roundEndsAt:0,timer:null};
  rooms.set(id,room); joinRoom(client,room); return room;
}
function joinRoom(client,room){
  if(room.status==='playing') return send(client.ws,{type:'error',message:'الجولة بدأت؛ انتظر الجولة التالية'});
  if(room.players.size>=MAX_PLAYERS) return send(client.ws,{type:'error',message:'الغرفة ممتلئة'});
  leave(client); room.players.add(client.id); client.roomCode=room.code;
  client.role='gilla';client.form='gilla';client.alive=true;client.tagged=false;
  client.position={x:0,y:1.4,z:5};client.yaw=0;
  send(client.ws,{type:'joined',id:client.id,code:room.code,host:room.hostId===client.id});
  sendState(room);
}
function finishRound(room,reason){
  if(room.status!=='playing')return;
  clearTimeout(room.timer); room.status='results';
  const monsterAlive=[...room.players].map(id=>clients.get(id)).filter(p=>p&&p.alive&&(p.role==='monster'||p.form!=='gilla')).length;
  const gillas=[...room.players].map(id=>clients.get(id)).filter(p=>p&&p.alive&&p.form==='gilla'&&p.role!=='monster').length;
  const winner=gillas===0?'monster':'gilla';
  broadcast(room,{type:'roundEnd',winner,reason,monsterAlive,gillas});
  setTimeout(()=>{
    if(!rooms.has(room.code))return;
    room.status='lobby';room.roundEndsAt=0;
    for(const id of room.players){const p=clients.get(id);if(p){p.role='gilla';p.form='gilla';p.alive=true;p.tagged=false;p.position={x:0,y:1.4,z:5};}}
    sendState(room);
  },7000);
}
function startRound(room,options={}){
  if(room.status==='playing')return;
  const players=[...room.players].map(id=>clients.get(id)).filter(Boolean);
  if(players.length<1)return;
  if(options.mode==='oneMonster'&&players.length<2){const host=clients.get(room.hostId);if(host)send(host.ws,{type:'error',message:'1 Monster يحتاج لاعبين اثنين على الأقل'});return;}
  room.mode=options.mode==='oneMonster'?'oneMonster':'shapeshifter';
  room.monster=options.monster==='skewer'?'skewer':'rot';
  room.map='caves';room.status='playing';room.roundEndsAt=now()+ROUND_MS;
  for(const p of players){p.role='gilla';p.form='gilla';p.alive=true;p.tagged=false;p.position={x:-12,y:1.4,z:-12};}
  const requested=players.find(p=>p.id===String(options.targetId||''));
  const chosen=requested||players[Math.floor(Math.random()*players.length)];
  chosen.role=room.mode==='oneMonster'?'monster':'shapeshifter';
  chosen.form=room.mode==='oneMonster'?room.monster:'gilla';
  if(room.mode==='oneMonster') chosen.position={x:12,y:1.4,z:12};
  room.timer=setTimeout(()=>finishRound(room,'time'),ROUND_MS);
  for(const p of players){const c=clients.get(p.id);send(c.ws,{type:'yourRole',role:p.role,monster:room.monster,mode:room.mode,roundEndsAt:room.roundEndsAt});}
  sendState(room);
}

wss.on('connection',ws=>{
  const client={id:crypto.randomUUID(),ws,name:'Gilla',roomCode:null,wallet:0,role:'gilla',form:'gilla',alive:true,tagged:false,position:{x:0,y:1.4,z:0},yaw:0,lastMove:0,lastTag:0};
  clients.set(client.id,client);
  send(ws,{type:'hello',id:client.id,serverTime:now(),wallet:client.wallet});
  ws.on('message',raw=>{
    let m; try{m=JSON.parse(raw.toString());}catch{return;}
    if(!m||typeof m.type!=='string')return;
    const room=roomOf(client);
    if(m.type==='profile'){client.name=safeName(m.name);send(ws,{type:'profileOK',name:client.name});return;}
    if(m.type==='createRoom'){const r=createRoom(client);send(ws,{type:'roomCreated',code:r.code});return;}
    if(m.type==='joinRoom'){
      const r=rooms.get(String(m.code||'').toUpperCase());
      if(!r)return send(ws,{type:'error',message:'الغرفة غير موجودة'});
      return joinRoom(client,r);
    }
    if(m.type==='leaveRoom'){leave(client);send(ws,{type:'left'});return;}
    if(!room)return;
    if(m.type==='startRound'){
      if(client.id!==room.hostId)return send(ws,{type:'error',message:'المضيف فقط يبدأ الجولة'});
      startRound(room,m);return;
    }
    if(m.type==='transform'){
      if(room.status!=='playing'||client.role!=='shapeshifter'||!client.alive)return;
      client.form=client.form==='gilla'?room.monster:'gilla';
      send(ws,{type:'formChanged',form:client.form});sendState(room);
      const remaining=[...room.players].map(id=>clients.get(id)).filter(p=>p&&p.role!=='monster'&&p.alive&&p.form==='gilla').length;
      if(remaining===0)finishRound(room,'caught');return;
    }
    if(m.type==='collectCoin'){
      if(room.status!=='playing'||!client.alive)return;
      const coin=coinById.get(String(m.coinId||''));if(!coin||!room.coinRemaining.has(coin.id))return;
      const d=Math.hypot(client.position.x-coin.x,client.position.y-coin.y,client.position.z-coin.z);if(d>2.0)return;
      room.coinRemaining.delete(coin.id);client.wallet+=1;send(client.ws,{type:'wallet',wallet:client.wallet});broadcast(room,{type:'coinCollected',coinId:coin.id,wallet:client.wallet,playerId:client.id});sendState(room);return;
    }
    if(m.type==='move'){
      const t=now(); if(t-client.lastMove<35)return; client.lastMove=t;
      const p=m.position||{};
      const vals=[p.x,p.y,p.z,m.yaw].map(Number);
      if(vals.some(v=>!Number.isFinite(v)))return;
      client.position={x:Math.max(-80,Math.min(80,vals[0])),y:Math.max(0,Math.min(8,vals[1])),z:Math.max(-80,Math.min(80,vals[2]))};
      client.yaw=vals[3];
      broadcast(room,{type:'playerMove',id:client.id,position:client.position,yaw:client.yaw,form:client.form,role:client.role,alive:client.alive},ws);return;
    }
    if(m.type==='tag'){
      if(room.status!=='playing'||!client.alive||client.role==='gilla'||client.form==='gilla')return;
      const t=now();if(t-client.lastTag<650)return;client.lastTag=t;
      const target=clients.get(String(m.targetId||''));
      if(!target||target.roomCode!==room.code||!target.alive||target.role==='monster'||target.form!=='gilla')return;
      const a=client.position,b=target.position;
      const d=Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
      if(d>2.6)return;
      target.alive=false;target.tagged=true;
      send(target.ws,{type:'tagged',message:'تم الإمساك بك! ستعود إلى اللوبي بعد الجولة.'});
      sendState(room);
      const remaining=[...room.players].map(id=>clients.get(id)).filter(p=>p&&p.role!=='monster'&&p.alive&&p.form==='gilla').length;
      if(remaining===0)finishRound(room,'caught');
    }
  });
  ws.on('close',()=>{leave(client);clients.delete(client.id);});
  ws.on('error',()=>{});
});

server.listen(PORT,'0.0.0.0',()=>console.log(`DINAR server listening on ${PORT}`));
