import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {clone as cloneSkeleton} from 'three/addons/utils/SkeletonUtils.js';

const $=id=>document.getElementById(id);
const statusEl=$('status');
const loader=new GLTFLoader();
const ASSET='/assets/';
let scene,camera,renderer,rig,world,localAvatar;
let ws=null,myId=null,roomCode=null,isHost=false,connected=false,inVR=false;
let players=new Map(),remote=new Map(),modelCache=new Map(),latestRoomState=null,coinMeshes=new Map(),dinar=0;
let currentRole='gilla',currentForm='gilla',currentMonster='rot',currentMode='shapeshifter',roundEndsAt=0;
let controllers=[],grips=[],lastHands=[null,null],moveVelocity=new THREE.Vector3();
let lastNet=0,lastInput=0,lastTag=0,menuOpen=false,localEliminated=false;
let raycaster=new THREE.Raycaster();
const clock=new THREE.Clock();
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const say=s=>statusEl.textContent=s;
const socketURL=()=>`${location.protocol==='https:'?'wss':'ws'}://${location.host}/ws`;

function send(obj){if(ws&&ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify(obj));}
function connect(){
 if(connected)return;
 $('connectionStatus').textContent='Connecting…';
 try{ws=new WebSocket(socketURL());}catch(e){$('connectionStatus').textContent='Connection failed';return;}
 ws.addEventListener('open',()=>{connected=true;$('roomControls').style.display='block';$('createBtn').disabled=false;$('connectionStatus').textContent='Connected to server';send({type:'profile',name:$('playerName').value});say('Connected. Create a room or join one.');});
 ws.addEventListener('message',e=>{let m;try{m=JSON.parse(e.data)}catch{return}handleMessage(m)});
 ws.addEventListener('close',()=>{connected=false;$('createBtn').disabled=true;$('enterVR').disabled=true;$('connectionStatus').textContent='Disconnected — reconnect';say('Server connection lost');});
 ws.addEventListener('error',()=>{$('connectionStatus').textContent='Could not connect to server';});
}
function handleMessage(m){
 if(m.type==='hello'){myId=m.id;dinar=m.wallet||0;updateRoleUI();return;}
 if(m.type==='profileOK'){return;}
 if(m.type==='wallet'){dinar=m.wallet||0;updateRoleUI();return;}
 if(m.type==='coinCollected'){const coin=coinMeshes.get(m.coinId);if(coin){scene.remove(coin);coinMeshes.delete(m.coinId);}if(m.playerId===myId)dinar=m.wallet||dinar+1;updateRoleUI();return;}
 if(m.type==='roomCreated'){roomCode=m.code;$('roomCode').value=roomCode;return;}
 if(m.type==='joined'){roomCode=m.code;isHost=m.host;$('roomControls').style.display='block';$('enterVR').disabled=false;$('startBtn').disabled=!isHost;$('roomPill').textContent='ROOM: '+roomCode;say('Joined room '+roomCode);return;}
 if(m.type==='left'){roomCode=null;return;}
 if(m.type==='error'){say(m.message||'Server error');return;}
 if(m.type==='roomState'){applyRoomState(m);return;}
 if(m.type==='yourRole'){currentRole=m.role;currentMonster=m.monster;currentMode=m.mode;roundEndsAt=m.roundEndsAt;updateRoleUI();say(roleText());return;}
 if(m.type==='formChanged'){currentForm=m.form;updateRoleUI();return;}
 if(m.type==='playerMove'){const p=remote.get(m.id);if(p){p.target.position.set(m.position.x,0,m.position.z);p.target.rotation.y=m.yaw;p.form=m.form;p.role=m.role;p.alive=m.alive;updateRemoteLook(p);}return;}
 if(m.type==='tagged'){localEliminated=true;world.visible=false;rig.position.set(0,0,5);say(m.message);return;}
 if(m.type==='roundEnd'){localEliminated=false;world.visible=false;rig.position.set(0,0,5);$('winnerTitle').textContent=m.winner==='monster'?'MONSTER WINS':'GILLAS WIN';$('winnerText').textContent='Returning to lobby in a few seconds';$('result').style.display='flex';setTimeout(()=>$('result').style.display='none',6500);currentRole='gilla';currentForm='gilla';updateRoleUI();return;}
}
function applyRoomState(m){
 latestRoomState=m;
 roomCode=m.code;isHost=m.hostId===myId;currentMode=m.mode;currentMonster=m.monster;roundEndsAt=m.roundEndsAt||0;
 $('roomControls').style.display='block';$('startBtn').disabled=!isHost||m.status==='playing';$('enterVR').disabled=false;
 $('roomPill').textContent='ROOM: '+m.code;
 $('lobbyInfo').textContent=`Room: ${m.code} · Map: CAVES · ${m.status.toUpperCase()}`;
 $('players').innerHTML=m.players.map(p=>`${escapeHtml(p.name)} · ${p.role.toUpperCase()}${p.alive?'':' · OUT'}`).join('<br>');
 const target=$('roleTarget');if(target){const old=target.value;target.innerHTML='<option value="random">RANDOM PLAYER</option>'+m.players.map(p=>`<option value="${p.id}">${escapeHtml(p.name)}</option>`).join('');target.value=[...target.options].some(o=>o.value===old)?old:'random';}
 const ids=new Set(m.players.map(p=>p.id));
 for(const [id,p] of remote){if(!ids.has(id)){scene?.remove(p.root);remote.delete(id);}}
 if(scene){world.visible=m.status==='playing'&&!localEliminated;syncCoins(m.coins||[]);}
 for(const p of m.players){if(p.id===myId){currentRole=p.role;currentForm=p.form;localEliminated=!p.alive;if(rig)rig.position.set(p.alive?p.position.x:0,0,p.alive?p.position.z:5);continue;}if(!scene)continue;ensureRemote(p);const r=remote.get(p.id);r.target.position.set(p.position.x,0,p.position.z);r.target.rotation.y=p.yaw;r.form=p.form;r.role=p.role;r.alive=p.alive;updateRemoteLook(r);}
 updateRoleUI();
 if(m.status==='playing')say('CAVES · '+(currentRole==='monster'?'You are the Monster':currentRole==='shapeshifter'?'You are the Shapeshifter':'You are Gilla'));
}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function roleText(){return currentRole==='monster'?'YOU ARE THE MONSTER':currentRole==='shapeshifter'?(currentForm==='gilla'?'YOU ARE THE SHAPESHIFTER':'MONSTER FORM'):'YOU ARE GILLA';}
function updateRoleUI(){$('rolePill').textContent=roleText()+' · '+dinar+' DINAR';$('transformBtn').style.display=currentRole==='shapeshifter'?'block':'none';$('hostStartMenu').style.display=isHost?'block':'none';}

$('connectBtn').onclick=connect;
$('createBtn').onclick=()=>{send({type:'profile',name:$('playerName').value});send({type:'createRoom'});$('roomControls').style.display='block';};
$('joinBtn').onclick=()=>{const code=$('roomCode').value.trim().toUpperCase();if(code.length<4)return say('Enter the room code');send({type:'profile',name:$('playerName').value});send({type:'joinRoom',code});};
$('startBtn').onclick=()=>send({type:'startRound',mode:$('modePick').value,monster:$('monsterPick').value,targetId:$('roleTarget').value});
$('transformBtn').onclick=()=>send({type:'transform'});
$('hostStartMenu').onclick=()=>send({type:'startRound',mode:$('modePick').value,monster:$('monsterPick').value,targetId:$('roleTarget').value});
window.addEventListener('keydown',e=>{if(e.key.toLowerCase()==='y'&&currentRole==='shapeshifter')send({type:'transform'});if(e.key.toLowerCase()==='m')handleYMenu();});
$('menuClose').onclick=()=>{$('gameMenu').style.display='none';menuOpen=false;};

function init3D(){
 if(renderer)return;
 scene=new THREE.Scene();scene.background=new THREE.Color(0x07111a);scene.fog=new THREE.FogExp2(0x07111a,.018);
 camera=new THREE.PerspectiveCamera(70,innerWidth/innerHeight,.05,180);
 rig=new THREE.Group();scene.add(rig);camera.position.set(0,1.55,0);rig.add(camera);
 renderer=new THREE.WebGLRenderer({antialias:true,alpha:false,powerPreference:'high-performance'});
 renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));renderer.setSize(innerWidth,innerHeight);renderer.xr.enabled=true;
 renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;
 document.body.appendChild(renderer.domElement);
 scene.add(new THREE.HemisphereLight(0x9bcfff,0x18202b,1.45));
 const key=new THREE.DirectionalLight(0xb4e5ff,1.6);key.position.set(5,12,6);key.castShadow=true;scene.add(key);
 const glow=new THREE.PointLight(0x23d9c7,2.4,30);glow.position.set(0,4,0);scene.add(glow);
 world=new THREE.Group();scene.add(world);world.visible=false;buildCaves(world);createDinarCoins(world);createLobby();createControllers();if(latestRoomState)applyRoomState(latestRoomState);
 window.addEventListener('resize',()=>{camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();renderer.setSize(innerWidth,innerHeight);});
 renderer.setAnimationLoop(animate);
}
function rockMaterial(color=0x263342){return new THREE.MeshStandardMaterial({color,roughness:.95,metalness:.02,side:THREE.BackSide});}
function buildCaves(parent){
 const caveMat=rockMaterial(0x25313d),rockMat=new THREE.MeshStandardMaterial({color:0x39424c,roughness:1});
 const rooms=[[-12,0,-12],[12,0,-12],[-12,0,12],[12,0,12]];
 const links=[[0,1],[0,2],[1,3],[2,3],[0,3]];
 const portalAngles=rooms.map(()=>[]);
 links.forEach(([a,b])=>{const A=rooms[a],B=rooms[b];portalAngles[a].push(Math.atan2(B[2]-A[2],B[0]-A[0]));portalAngles[b].push(Math.atan2(A[2]-B[2],A[0]-B[0]));});
 function openCaveGeometry(angles){const g=new THREE.SphereGeometry(9,40,28);const pos=g.attributes.position;const idx=g.index.array;const kept=[];for(let i=0;i<idx.length;i+=3){const ids=[idx[i],idx[i+1],idx[i+2]];const c=new THREE.Vector3();ids.forEach(k=>c.add(new THREE.Vector3().fromBufferAttribute(pos,k)));c.multiplyScalar(1/3).normalize();let portal=false;if(Math.abs(c.y)<.28){for(const a of angles){const d=Math.cos(a)*c.x+Math.sin(a)*c.z;if(d>.91){portal=true;break;}}}if(!portal)kept.push(...ids);}g.setIndex(kept);g.computeVertexNormals();return g;}
 rooms.forEach((pos,index)=>{
  const shell=new THREE.Mesh(openCaveGeometry(portalAngles[index]),caveMat);shell.position.set(...pos);shell.scale.set(1.35,.9,1.2);parent.add(shell);
  const floor=new THREE.Mesh(new THREE.CircleGeometry(10,48),new THREE.MeshStandardMaterial({color:0x171f27,roughness:1}));floor.rotation.x=-Math.PI/2;floor.position.set(pos[0],-.02,pos[2]);parent.add(floor);
  // broad arched opening markers
  for(let a=0;a<16;a++){
   const angle=a*Math.PI/8;const r=8.3;
   const boulder=new THREE.Mesh(new THREE.DodecahedronGeometry(.45+Math.random()*.7,0),rockMat);
   boulder.position.set(pos[0]+Math.cos(angle)*r,-.1+Math.random()*1.5,pos[2]+Math.sin(angle)*r);boulder.scale.y=.65;parent.add(boulder);
  }
  for(let c=0;c<6;c++){
   const crystal=new THREE.Mesh(new THREE.OctahedronGeometry(.4+Math.random()*.65),new THREE.MeshStandardMaterial({color:[0x16c9c5,0x5d78ff,0x9d4cff][c%3],emissive:[0x064d50,0x202b6b,0x36104f][c%3],emissiveIntensity:1.3,roughness:.3}));
   crystal.position.set(pos[0]+(Math.random()-.5)*12,.4+Math.random()*2,pos[2]+(Math.random()-.5)*12);crystal.rotation.set(Math.random(),Math.random(),Math.random());parent.add(crystal);
   const l=new THREE.PointLight(c%3===0?0x1bfff0:c%3===1?0x637bff:0xb04dff,1.0,7);l.position.copy(crystal.position);parent.add(l);
  }
 });
 // four broad connecting tunnels, plus a narrow bypass loop
 links.forEach(([a,b],i)=>{
  const A=new THREE.Vector3(...rooms[a]);const B=new THREE.Vector3(...rooms[b]);
  const mid=A.clone().add(B).multiplyScalar(.5);const dir=B.clone().sub(A);const length=dir.length();
  const tunnel=new THREE.Mesh(new THREE.CylinderGeometry(i===4?1.4:2.15,i===4?1.4:2.15,length,24,1,true),new THREE.MeshStandardMaterial({color:0x202b36,roughness:1,side:THREE.BackSide}));
  tunnel.position.copy(mid);tunnel.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),dir.normalize());parent.add(tunnel);
  // floor strip inside the passage
  const path=new THREE.Mesh(new THREE.BoxGeometry(i===4?1.6:2.7,.16,length),new THREE.MeshStandardMaterial({color:0x111b25,roughness:1}));path.position.copy(mid);path.rotation.y=Math.atan2(dir.x,dir.z);path.position.y=-.15;parent.add(path);
 });
 // hanging stalactites and low crawl gaps
 for(let i=0;i<44;i++){
  const x=(Math.random()-.5)*43,z=(Math.random()-.5)*43;
  const spike=new THREE.Mesh(new THREE.ConeGeometry(.25+Math.random()*.5,1+Math.random()*2,7),rockMat);
  spike.position.set(x,5+Math.random()*3,z);spike.rotation.x=Math.PI;parent.add(spike);
 }
 // entry marker
 const ring=new THREE.Mesh(new THREE.TorusGeometry(2.2,.12,10,40),new THREE.MeshBasicMaterial({color:0x54ffe1}));ring.position.set(-12,.08,-12);ring.rotation.x=Math.PI/2;parent.add(ring);
}
function createDinarCoins(parent){const positions=[[-9,.55,-9],[-15,.55,-14],[-10,.55,-16],[9,.55,-9],[15,.55,-14],[10,.55,-16],[-9,.55,9],[-15,.55,14],[-10,.55,16],[9,.55,9],[15,.55,14],[10,.55,16],[0,.55,-12],[-12,.55,0],[12,.55,0],[0,.55,12]];positions.forEach((p,i)=>{const group=new THREE.Group();const coin=new THREE.Mesh(new THREE.CylinderGeometry(.22,.22,.055,24),new THREE.MeshStandardMaterial({color:0xffcf55,metalness:.8,roughness:.22,emissive:0x6a3c00,emissiveIntensity:.45}));coin.rotation.x=Math.PI/2;group.add(coin);const halo=new THREE.Mesh(new THREE.TorusGeometry(.25,.018,8,24),new THREE.MeshBasicMaterial({color:0xffe68a}));group.add(halo);group.position.set(...p);group.userData.coinId='d'+String(i+1).padStart(2,'0');parent.add(group);coinMeshes.set(group.userData.coinId,group);});}
function syncCoins(ids){const keep=new Set(ids);for(const [id,obj] of coinMeshes){if(!keep.has(id)){scene.remove(obj);coinMeshes.delete(id);}}}
function checkCoinPickup(){if(!inVR||!roomCode||!rig||localEliminated)return;const pos=rig.position;for(const [id,obj] of coinMeshes){if(obj.parent===null)continue;if(obj.position.distanceTo(new THREE.Vector3(pos.x,.55,pos.z))<1.35){send({type:'collectCoin',coinId:id});}}}
function createLobby(){
 const floor=new THREE.Mesh(new THREE.CircleGeometry(7,48),new THREE.MeshStandardMaterial({color:0x142c39,roughness:.9}));floor.rotation.x=-Math.PI/2;floor.position.set(0,-.04,5);scene.add(floor);
 const platform=new THREE.Mesh(new THREE.CylinderGeometry(3.5,4,.45,48),new THREE.MeshStandardMaterial({color:0x203f50,metalness:.45,roughness:.4}));platform.position.set(0,.1,5);scene.add(platform);
 const ring=new THREE.Mesh(new THREE.TorusGeometry(3.6,.08,10,64),new THREE.MeshBasicMaterial({color:0x50ffe0}));ring.rotation.x=Math.PI/2;ring.position.set(0,.36,5);scene.add(ring);
 const title=makeTextPanel('DINAR · MONSTER CAVES','TOUCH THE CAVES GATE TO START');title.position.set(0,3.4,1.2);scene.add(title);
 const gate=new THREE.Mesh(new THREE.BoxGeometry(3.5,3.1,.35),new THREE.MeshStandardMaterial({color:0x143b4b,emissive:0x063f48,emissiveIntensity:.8,metalness:.35,roughness:.35}));gate.position.set(0,1.7,-1.4);scene.add(gate);gate.userData.action='caves';
 const gateFrame=new THREE.Mesh(new THREE.TorusGeometry(2.0,.11,12,48),new THREE.MeshBasicMaterial({color:0x63ffe4}));gateFrame.position.set(0,1.7,-1.17);scene.add(gateFrame);gateFrame.userData.action='caves';
 const label=makeTextPanel('CAVES','FOUR CHAMBERS · TUNNELS · SECRET GAPS');label.position.set(0,1.6,-.9);scene.add(label);label.userData.action='caves';
 const monsterCards=[['ROT','rot',-3.1,1.35,0xff5c63],['SEWER','skewer',3.1,1.35,0x9e75ff]];
 monsterCards.forEach(([name,action,x,y,color])=>{const card=new THREE.Mesh(new THREE.BoxGeometry(1.7,2.0,.18),new THREE.MeshStandardMaterial({color:0x182b3a,emissive:color,emissiveIntensity:.16,metalness:.25}));card.position.set(x,y,2.1);card.userData.action=action;scene.add(card);const badge=new THREE.Mesh(new THREE.TorusGeometry(.58,.07,8,32),new THREE.MeshBasicMaterial({color}));badge.position.set(x,y+.2,2);scene.add(badge);const text=makeTextPanel(name,'TOUCH TO SELECT');text.position.set(x,y,1.98);text.scale.set(.8,.8,.8);scene.add(text);text.userData.action=action;});
}
function makeTextPanel(title,sub){const c=document.createElement('canvas');c.width=1024;c.height=256;const x=c.getContext('2d');x.fillStyle='rgba(5,19,31,.92)';x.fillRect(0,0,1024,256);x.strokeStyle='#59f9df';x.lineWidth=8;x.strokeRect(5,5,1014,246);x.textAlign='center';x.fillStyle='#5df7e2';x.font='bold 76px Arial';x.fillText(title,512,105);x.fillStyle='#d1edf3';x.font='32px Arial';x.fillText(sub,512,175);const tex=new THREE.CanvasTexture(c);const mesh=new THREE.Mesh(new THREE.PlaneGeometry(4,1),new THREE.MeshBasicMaterial({map:tex,transparent:true,side:THREE.DoubleSide}));mesh.userData.action='';return mesh;}

async function loadModel(name){if(modelCache.has(name))return cloneSkeleton(modelCache.get(name));const paths={gilla:'gilla_model_from_website.glb',rot:'monster__rot.glb',skewer:'monster_skewer.glb'};const gltf=await loader.loadAsync(ASSET+paths[name]);const root=gltf.scene;root.userData.animations=gltf.animations||[];root.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;}});modelCache.set(name,root);return cloneSkeleton(root);}
function fitAvatar(root,height=1.5){const box=new THREE.Box3().setFromObject(root);const size=box.getSize(new THREE.Vector3());if(size.y>0)root.scale.setScalar(height/size.y);const b2=new THREE.Box3().setFromObject(root);root.position.y-=b2.min.y;return root;}
function ensureRemote(p){if(remote.has(p.id))return;const root=new THREE.Group();scene.add(root);const nameTag=makeNameSprite(p.name);nameTag.position.y=2.05;root.add(nameTag);const item={root,target:new THREE.Object3D(),form:p.form,role:p.role,alive:p.alive,name:p.name,avatar:null,mixer:null,loadToken:0};remote.set(p.id,item);loadRemoteAvatar(item,p.form);}
async function loadRemoteAvatar(item,form){const token=++item.loadToken;const name=form==='gilla'?'gilla':form==='skewer'?'skewer':'rot';try{const model=fitAvatar(await loadModel(name));if(token!==item.loadToken)return;if(item.avatar)item.root.remove(item.avatar);item.avatar=model;item.avatar.userData.kind=name;item.avatar.visible=item.alive;item.root.add(model);if(name==='rot'&&model.userData.animations?.length){item.mixer=new THREE.AnimationMixer(model);const clip=model.userData.animations.find(a=>a.name.toLowerCase()==='idle')||model.userData.animations[0];item.mixer.clipAction(clip).play();}}catch(e){console.warn('avatar load',e);}}
function updateRemoteLook(item){if(!item.avatar)return;const wanted=item.form==='gilla'?'gilla':item.form==='skewer'?'skewer':'rot';const current=item.avatar.userData.kind;if(current!==wanted)loadRemoteAvatar(item,item.form);item.avatar.visible=item.alive;}

function makeNameSprite(name){const c=document.createElement('canvas');c.width=512;c.height=128;const x=c.getContext('2d');x.fillStyle='rgba(3,12,22,.78)';x.beginPath();x.roundRect(8,8,496,112,28);x.fill();x.strokeStyle='#5df7e2';x.lineWidth=5;x.stroke();x.fillStyle='#f0ffff';x.font='bold 48px Arial';x.textAlign='center';x.textBaseline='middle';x.fillText(String(name||'Gilla').slice(0,16),256,64);const tex=new THREE.CanvasTexture(c);const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:tex,transparent:true,depthTest:false}));sprite.scale.set(1.2,.3,1);return sprite;}
function createControllers(){for(let i=0;i<2;i++){const c=renderer.xr.getController(i);rig.add(c);controllers.push(c);const palm=new THREE.Mesh(new THREE.SphereGeometry(.075,12,10),new THREE.MeshStandardMaterial({color:0x7a9caa,roughness:.8}));palm.position.set(0,-.015,-.035);c.add(palm);const ray=new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(),new THREE.Vector3(0,0,-5)]),new THREE.LineBasicMaterial({color:0x57ffe1}));ray.name='ray';c.add(ray);c.addEventListener('selectstart',()=>controllerSelect(c));c.addEventListener('squeezestart',()=>controllerSqueeze(c));const g=renderer.xr.getControllerGrip(i);rig.add(g);grips.push(g);}}
function controllerSelect(c){if(!inVR)return;const hit=rayHit(c);if(hit?.object?.userData?.action){const a=hit.object.userData.action;if(a==='caves'){world.visible=true;rig.position.set(-12,0,-12);say('CAVES selected');}if(a==='rot'||a==='skewer'){$('monsterPick').value=a;say(a.toUpperCase()+' selected');}return;}}
function rayHit(c){const o=new THREE.Vector3();const d=new THREE.Vector3(0,0,-1).applyQuaternion(c.getWorldQuaternion(new THREE.Quaternion()));c.getWorldPosition(o);raycaster.set(o,d);const hits=raycaster.intersectObjects(scene.children,true);return hits.find(h=>h.object.userData.action)||null;}
function controllerSqueeze(c){if(currentRole==='monster'||(currentRole==='shapeshifter'&&currentForm!=='gilla'))tryTag();}
function tryTag(){if(!inVR||!myId)return;const now=performance.now();if(now-lastTag<700)return;let best=null,bestD=2.3;for(const [id,p] of remote){if(!p.alive||p.form!=='gilla')continue;const d=p.root.position.distanceTo(rig.position);if(d<bestD){bestD=d;best=id;}}if(best){lastTag=now;send({type:'tag',targetId:best});say('Tag attempt');}}

function enterVR(){
 init3D();
 if(!navigator.xr){say('WebXR is unavailable in this browser.');return;}
 let request;try{request=navigator.xr.requestSession('immersive-vr',{optionalFeatures:['local-floor','bounded-floor','hand-tracking','layers','dom-overlay'],domOverlay:{root:document.body}});}catch(e){say('VR start failed: '+e.message);return;}
 request.then(async s=>{try{await renderer.xr.setSession(s);inVR=true;$('panel').style.display='none';say('VR ready · push your hands to move');s.addEventListener('end',()=>{inVR=false;$('panel').style.display='flex';say('VR session ended');});}catch(e){say('VR setup failed: '+e.message);try{s.end()}catch(_){}}}).catch(e=>say('VR start failed: '+e.message));
}
$('enterVR').onclick=enterVR;

function handleYMenu(){if(!inVR)return;menuOpen=!menuOpen;$('gameMenu').style.display=menuOpen?'block':'none';if(menuOpen&&currentRole==='shapeshifter')say('Shapeshifter menu open');}
function pollGamepads(){const session=renderer.xr.getSession();if(!session)return;for(const source of session.inputSources){const gp=source.gamepad;if(!gp)continue;const yButton=gp.buttons[5];if(source.handedness==='left'){if(yButton?.pressed&&!source._yWasPressed){handleYMenu();}source._yWasPressed=!!yButton?.pressed;}else if(source.handedness==='right'){if(yButton?.pressed&&!source._yWasPressed&&currentRole==='shapeshifter'){send({type:'transform'});}source._yWasPressed=!!yButton?.pressed;}}}
function locomotion(dt){if(!inVR||localEliminated)return;let push=new THREE.Vector3();for(let i=0;i<controllers.length;i++){const c=controllers[i];const p=c.position.clone();if(!lastHands[i]){lastHands[i]=p.clone();continue;}const delta=p.clone().sub(lastHands[i]);lastHands[i].copy(p);if(p.y<rig.position.y+.58&&delta.length()<.28){push.add(new THREE.Vector3(-delta.x,0,-delta.z).multiplyScalar(2.15));}}
 rig.position.add(push);rig.position.x=clamp(rig.position.x,-42,42);rig.position.z=clamp(rig.position.z,-42,42);rig.position.y=0;
}
function sendMove(){if(!inVR||!roomCode||!myId||localEliminated)return;const p=new THREE.Vector3();rig.getWorldPosition(p);const q=new THREE.Quaternion();camera.getWorldQuaternion(q);const yaw=new THREE.Euler().setFromQuaternion(q,'YXZ').y;send({type:'move',position:{x:p.x,y:1.4,z:p.z},yaw});}
function animate(){const dt=Math.min(clock.getDelta(),.05);const now=performance.now();if(inVR){locomotion(dt);pollGamepads();checkCoinPickup();if(now-lastNet>55){sendMove();lastNet=now;}}
 for(const [id,p] of remote){p.root.position.lerp(p.target.position,Math.min(1,dt*12));p.root.rotation.y=THREE.MathUtils.lerp(p.root.rotation.y,p.target.rotation.y,Math.min(1,dt*12));if(p.mixer)p.mixer.update(dt);}
 if(roundEndsAt){const left=Math.max(0,Math.ceil((roundEndsAt-Date.now())/1000));if(left>=0&&left<120)say(`${roleText()} · ${Math.floor(left/60)}:${String(left%60).padStart(2,'0')}`);}
 renderer.render(scene,camera);
}

// The lobby and map are created when the player enters VR. Keep a lightweight preview before then.
connect();
