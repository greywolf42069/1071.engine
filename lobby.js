// SPDX-License-Identifier: MIT
// 1071.engine 0.8.0-dev — lobby / transport (SDK module, zero deps)
// 12-player room-code lobby state machine + transport-agnostic message
// framing with reliable/unreliable channels. No sockets here: host moves
// encoded strings over WebSocket/WebRTC/loopback. Deterministic given
// seed+tick script: no Math.random, no wall clock. Classic script
// (Engine1071Lobby) + CJS. Bots are first-class lobby members (bot:true)
// so a room can be filled/tested with no humans — bots-only proof style.
(function(root,factory){var api=factory();if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.Engine1071Lobby=api;})(typeof self!=='undefined'?self:this,function(){
'use strict';
var VERSION='0.8.0-dev';
function clamp(v,lo,hi){return v<lo?lo:v>hi?hi:v;}
function isNum(v){return typeof v==='number'&&isFinite(v);}
function num(v,d,lo,hi){return isNum(v)?clamp(v,lo,hi):d;}
function hashStr(s){var h=0x811c9dc5;s=String(s);for(var i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,0x01000193)>>>0;}return h>>>0;}
function rngNext(st){st.rng=(st.rng+0x6D2B79F5)>>>0;var t=st.rng;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;}
var CODE_ALPHABET='ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I,L,O,0,1
function roomCodeFromSeed(seed){var st={rng:hashStr('room|'+seed)},out='';for(var i=0;i<6;i++)out+=CODE_ALPHABET[Math.floor(rngNext(st)*CODE_ALPHABET.length)];return out;}
function validateRoomCode(c){return typeof c==='string'&&/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/.test(c.toUpperCase().trim());}
function sanitizeName(n){n=String(n==null?'':n).replace(/[^\w .\-]/g,'').trim().slice(0,24);return n||'player';}
function sanitizeId(id){id=String(id==null?'':id).replace(/[^\w\-]/g,'').slice(0,48);return id||null;}

function createLobby(opts){opts=opts||{};
 var maxPlayers=Math.floor(num(opts.maxPlayers,12,2,12));
 return {version:VERSION,code:validateRoomCode(opts.code)?opts.code.toUpperCase():roomCodeFromSeed(opts.seed==null?1071:opts.seed),
  state:'waiting', // waiting|countdown|live|ended
  mode:['ffa','team','rounds'].indexOf(opts.mode)>=0?opts.mode:'team',
  map:String(opts.map||'greybox').slice(0,48),tickRate:[32,64,128].indexOf(opts.tickRate)>=0?opts.tickRate:64,
  maxPlayers:maxPlayers,minPlayers:Math.floor(num(opts.minPlayers,2,1,maxPlayers)),
  countdownTicks:Math.floor(num(opts.countdownTicks,192,0,64*30)),
  reconnectTicks:Math.floor(num(opts.reconnectTicks,64*30,0,64*600)),
  hostId:null,players:{},order:[],countdownEndsTick:null,startedTick:null,seq:0,
  rng:hashStr('lobby|'+(opts.seed==null?1071:opts.seed))};}
function playerList(l){return l.order.map(function(id){return l.players[id];}).filter(Boolean);}
function teamCounts(l){var c={0:0,1:0,spectator:0};playerList(l).forEach(function(p){if(p.spectator)c.spectator++;else c[p.team]++;});return c;}
function ev(l,type,data){var e={type:type,seq:++l.seq};for(var k in data)e[k]=data[k];return e;}
function join(l,opts){opts=opts||{};var id=sanitizeId(opts.id);if(!id)return{ok:false,error:'bad-id',events:[]};
 if(l.players[id])return{ok:false,error:'duplicate',events:[]};
 var active=playerList(l).filter(function(p){return !p.spectator;}).length;
 var spectator=!!opts.spectator||active>=l.maxPlayers;
 if(spectator&&!opts.allowSpectator&&active>=l.maxPlayers)return{ok:false,error:'full',events:[]};
 if(l.state==='live'&&!spectator&&!opts.allowDropIn)return{ok:false,error:'live',events:[]};
 var counts=teamCounts(l);
 var team=(opts.team===0||opts.team===1)?opts.team:(counts[0]<=counts[1]?0:1);
 if(l.mode==='ffa')team=0;
 var token=hashStr(l.code+'|'+id+'|'+l.rng).toString(16);
 var p={id:id,name:sanitizeName(opts.name),team:team,bot:!!opts.bot,ready:!!opts.bot&&opts.ready!==false,
  spectator:spectator,connected:true,joinedTick:opts.tick||0,lastSeenTick:opts.tick||0,reconnectToken:token,pingMs:null};
 l.players[id]=p;l.order.push(id);if(!l.hostId&&!p.bot)l.hostId=id;if(!l.hostId)l.hostId=id;
 return{ok:true,player:publicPlayer(p),reconnectToken:token,events:[ev(l,'join',{player:publicPlayer(p)})]};}
function publicPlayer(p){return{id:p.id,name:p.name,team:p.team,bot:p.bot,ready:p.ready,spectator:p.spectator,connected:p.connected,pingMs:p.pingMs};}
function leave(l,id,tick){var p=l.players[id];if(!p)return{ok:false,error:'unknown',events:[]};
 delete l.players[id];l.order=l.order.filter(function(x){return x!==id;});
 var events=[ev(l,'leave',{id:id})];
 if(l.hostId===id){var next=playerList(l).filter(function(x){return x.connected&&!x.bot;})[0]||playerList(l)[0];
  l.hostId=next?next.id:null;events.push(ev(l,'host',{hostId:l.hostId}));}
 if(l.state==='countdown'&&!canStart(l))events=events.concat(cancelCountdown(l,'player-left'));
 return{ok:true,events:events};}
function disconnect(l,id,tick){var p=l.players[id];if(!p)return{ok:false,error:'unknown',events:[]};
 p.connected=false;p.disconnectedTick=tick||0;return{ok:true,events:[ev(l,'disconnect',{id:id})]};}
function reconnect(l,id,token,tick){var p=l.players[id];if(!p)return{ok:false,error:'unknown',events:[]};
 if(token!==p.reconnectToken)return{ok:false,error:'bad-token',events:[]};
 if(p.disconnectedTick!=null&&(tick||0)-p.disconnectedTick>l.reconnectTicks)return{ok:false,error:'expired',events:[]};
 p.connected=true;p.lastSeenTick=tick||0;delete p.disconnectedTick;
 return{ok:true,player:publicPlayer(p),events:[ev(l,'reconnect',{id:id})]};}
function setReady(l,id,ready){var p=l.players[id];if(!p)return{ok:false,error:'unknown',events:[]};
 p.ready=!!ready;return{ok:true,events:[ev(l,'ready',{id:id,ready:p.ready})]};}
function setTeam(l,id,team){var p=l.players[id];if(!p||(team!==0&&team!==1))return{ok:false,error:'bad-team',events:[]};
 if(l.mode==='ffa')team=0;p.team=team;p.spectator=false;return{ok:true,events:[ev(l,'team',{id:id,team:team})]};}
function setSettings(l,id,opts){opts=opts||{};if(id!==l.hostId)return{ok:false,error:'not-host',events:[]};
 if(l.state!=='waiting')return{ok:false,error:'locked',events:[]};
 if(['ffa','team','rounds'].indexOf(opts.mode)>=0)l.mode=opts.mode;
 if(opts.map)l.map=String(opts.map).slice(0,48);
 return{ok:true,events:[ev(l,'settings',{mode:l.mode,map:l.map})]};}
function kick(l,hostId,id){if(hostId!==l.hostId)return{ok:false,error:'not-host',events:[]};
 if(id===hostId)return{ok:false,error:'self',events:[]};return leave(l,id);}
function fillBots(l,count,opts){opts=opts||{};var events=[],added=[];
 for(var i=0;i<count;i++){var n=playerList(l).filter(function(p){return p.bot;}).length+1;
  var r=join(l,{id:'bot-'+n,name:(opts.prefix||'BOT ')+n,bot:true,ready:true,tick:opts.tick||0,allowDropIn:true});
  if(!r.ok)break;added.push(r.player);events=events.concat(r.events);}
 return{ok:true,added:added,events:events};}
function canStart(l){var a=playerList(l).filter(function(p){return !p.spectator&&p.connected;});
 return a.length>=l.minPlayers&&a.every(function(p){return p.ready;});}
function startCountdown(l,id,tick){if(id&&id!==l.hostId)return{ok:false,error:'not-host',events:[]};
 if(l.state!=='waiting')return{ok:false,error:'state',events:[]};
 if(!canStart(l))return{ok:false,error:'not-ready',events:[]};
 l.state='countdown';l.countdownEndsTick=(tick||0)+l.countdownTicks;
 return{ok:true,events:[ev(l,'countdown',{endsTick:l.countdownEndsTick})]};}
function cancelCountdown(l,reason){if(l.state!=='countdown')return[];
 l.state='waiting';l.countdownEndsTick=null;return[ev(l,'countdown-cancelled',{reason:reason||''})];}
function update(l,tick){var events=[];
 playerList(l).forEach(function(p){if(!p.connected&&p.disconnectedTick!=null&&tick-p.disconnectedTick>l.reconnectTicks)
  events=events.concat(leave(l,p.id,tick).events);});
 if(l.state==='countdown'&&tick>=l.countdownEndsTick){l.state='live';l.startedTick=tick;
  events.push(ev(l,'live',{tick:tick,players:playerList(l).filter(function(p){return !p.spectator;}).map(publicPlayer)}));}
 return events;}
function endMatch(l,tick){l.state='ended';playerList(l).forEach(function(p){p.ready=p.bot;});
 return[ev(l,'ended',{tick:tick||0})];}
function resetLobby(l){l.state='waiting';l.countdownEndsTick=null;l.startedTick=null;
 playerList(l).forEach(function(p){p.ready=p.bot;});return[ev(l,'reset',{})];}
function snapshot(l){return{version:VERSION,code:l.code,state:l.state,mode:l.mode,map:l.map,tickRate:l.tickRate,
 maxPlayers:l.maxPlayers,minPlayers:l.minPlayers,hostId:l.hostId,countdownEndsTick:l.countdownEndsTick,
 players:playerList(l).map(publicPlayer),teams:teamCounts(l),canStart:canStart(l)};}
function restore(snap,opts){var l=createLobby(Object.assign({},opts||{},{code:snap.code,mode:snap.mode,map:snap.map,
 tickRate:snap.tickRate,maxPlayers:snap.maxPlayers,minPlayers:snap.minPlayers}));
 (snap.players||[]).forEach(function(p){join(l,{id:p.id,name:p.name,team:p.team,bot:p.bot,ready:p.ready,spectator:p.spectator,allowSpectator:true,allowDropIn:true});});
 l.hostId=snap.hostId;l.state=snap.state;l.countdownEndsTick=snap.countdownEndsTick;return l;}

// ---- Transport framing -------------------------------------------------
var TYPES=['hello','welcome','join','leave','ready','team','settings','countdown','live','chat','input','snapshot','event','ping','pong','kick','error'];
var MAX_FRAME=65536;
function encodeMessage(type,payload,opts){opts=opts||{};
 if(TYPES.indexOf(type)<0)throw new TypeError('unknown message type '+type);
 var frame={v:1,type:type,seq:opts.seq||0,ack:opts.ack||0,
  channel:opts.channel==='unreliable'?'unreliable':'reliable',
  tick:opts.tick||0,from:opts.from||null,payload:payload==null?null:payload};
 var s=JSON.stringify(frame);if(s.length>MAX_FRAME)throw new RangeError('frame too large '+s.length);
 return s;}
function decodeMessage(raw){if(typeof raw!=='string'||raw.length>MAX_FRAME)return null;
 var f;try{f=JSON.parse(raw);}catch(e){return null;}
 if(!f||f.v!==1||TYPES.indexOf(f.type)<0||!isNum(f.seq)||f.seq<0)return null;
 if(f.channel!=='reliable'&&f.channel!=='unreliable')return null;
 return f;}
// Endpoint: reliable = seq + ack + retransmit after rtoTicks (host pumps
// with ticks, no timers); unreliable = latest-wins, stale seq dropped.
function createEndpoint(opts){opts=opts||{};
 return{id:sanitizeId(opts.id)||'endpoint',send:opts.send||function(){},
  rtoTicks:Math.floor(num(opts.rtoTicks,16,1,6400)),maxRetries:Math.floor(num(opts.maxRetries,8,0,64)),
  nextSeq:1,lastAckSent:0,seen:{},highestUnreliable:0,pending:{},stats:{sent:0,received:0,dupes:0,stale:0,retransmits:0,acked:0,dropped:0},
  onMessage:opts.onMessage||function(){}};}
function endpointSend(ep,type,payload,opts){opts=opts||{};var channel=opts.channel||'reliable';
 var seq=channel==='reliable'?ep.nextSeq++:ep.nextSeq++;
 var raw=encodeMessage(type,payload,{seq:seq,ack:ep.lastAckSent,channel:channel,tick:opts.tick||0,from:ep.id});
 if(channel==='reliable')ep.pending[seq]={raw:raw,sentTick:opts.tick||0,retries:0,type:type};
 ep.stats.sent++;ep.send(raw);return seq;}
function endpointReceive(ep,raw,tick){var f=decodeMessage(raw);if(!f){ep.stats.dropped++;return null;}
 // Ack processing: peer acked our reliable seqs up to f.ack.
 if(f.ack>0)Object.keys(ep.pending).forEach(function(s){if(+s<=f.ack){delete ep.pending[s];ep.stats.acked++;}});
 if(f.channel==='unreliable'){if(f.seq<=ep.highestUnreliable){ep.stats.stale++;return null;}
  ep.highestUnreliable=f.seq;}
 else{if(ep.seen[f.seq]){ep.stats.dupes++;}
  else{ep.seen[f.seq]=1;ep.stats.received++;ep.onMessage(f);}
  if(f.seq>ep.lastAckSent)ep.lastAckSent=f.seq;
  // Always ack reliable frames (even dupes) so sender stops retrying.
  ep.send(encodeMessage('pong',{ackOnly:true},{seq:0,ack:ep.lastAckSent,channel:'unreliable',tick:tick||0,from:ep.id}));
  return f;}
 ep.stats.received++;ep.onMessage(f);return f;}
function endpointPump(ep,tick){var events=[];
 Object.keys(ep.pending).forEach(function(s){var p=ep.pending[s];
  if(tick-p.sentTick>=ep.rtoTicks){if(p.retries>=ep.maxRetries){delete ep.pending[s];ep.stats.dropped++;
    events.push({type:'give-up',seq:+s,msgType:p.type});}
   else{p.retries++;p.sentTick=tick;ep.stats.retransmits++;ep.send(p.raw);
    events.push({type:'retransmit',seq:+s,retries:p.retries});}}});
 return events;}
// Loopback hub for tests/examples: latency in ticks, deterministic drop
// (dropEvery Nth frame, or dropPredicate(frame,count)->bool).
function createLoopbackHub(opts){opts=opts||{};
 var hub={latencyTicks:Math.floor(num(opts.latencyTicks,1,0,6400)),
  dropEvery:Math.floor(num(opts.dropEvery,0,0,100000)),dropPredicate:opts.dropPredicate||null,
  queue:[],endpoints:{},count:0,stats:{routed:0,dropped:0}};
 hub.connect=function(id,onMessage){var ep=createEndpoint({id:id,onMessage:onMessage,
   send:function(raw){hub._route(id,raw);}});
  hub.endpoints[id]=ep;return ep;};
 hub._route=function(from,raw){var f=decodeMessage(raw);hub.count++;
  if(hub.dropPredicate&&hub.dropPredicate(f,hub.count)){hub.stats.dropped++;return;}
  if(hub.dropEvery&&hub.count%hub.dropEvery===0){hub.stats.dropped++;return;}
  Object.keys(hub.endpoints).forEach(function(id){if(id!==from)
   hub.queue.push({to:id,raw:raw,at:hub.now+hub.latencyTicks});});hub.stats.routed++;};
 hub.now=0;
 hub.pump=function(tick){hub.now=tick;var due=hub.queue.filter(function(q){return q.at<=tick;});
  hub.queue=hub.queue.filter(function(q){return q.at>tick;});
  due.forEach(function(q){var ep=hub.endpoints[q.to];if(ep)endpointReceive(ep,q.raw,tick);});
  Object.keys(hub.endpoints).forEach(function(id){endpointPump(hub.endpoints[id],tick);});
  return due.length;};
 return hub;}
// Session: validate client->server lobby messages, rate-limit per tick.
function createSession(lobby,opts){opts=opts||{};
 var maxPerTick=Math.floor(num(opts.maxPerTick,20,1,1000));var counts={};
 return{lobby:lobby,handle:function(fromId,frame,tick){
  if(!frame||TYPES.indexOf(frame.type)<0)return{ok:false,error:'bad-frame',events:[]};
  var key=fromId+'@'+tick;counts[key]=(counts[key]||0)+1;
  if(counts[key]>maxPerTick)return{ok:false,error:'rate-limit',events:[]};
  var p=frame.payload||{};
  switch(frame.type){
   case 'join':return join(lobby,{id:fromId,name:p.name,team:p.team,bot:false,tick:tick,allowSpectator:true});
   case 'leave':return leave(lobby,fromId,tick);
   case 'ready':return setReady(lobby,fromId,p.ready);
   case 'team':return setTeam(lobby,fromId,p.team);
   case 'settings':return setSettings(lobby,fromId,p);
   case 'countdown':return startCountdown(lobby,fromId,tick);
   case 'kick':return kick(lobby,fromId,p.id);
   case 'chat':return{ok:true,events:[{type:'chat',from:fromId,text:String(p.text||'').slice(0,200)}]};
   case 'ping':return{ok:true,events:[{type:'pong',from:fromId,tick:tick,echo:p.tick||0}]};
   default:return{ok:false,error:'unhandled',events:[]};}}};}

return{version:VERSION,TYPES:TYPES,MAX_FRAME:MAX_FRAME,roomCodeFromSeed:roomCodeFromSeed,
 validateRoomCode:validateRoomCode,sanitizeName:sanitizeName,sanitizeId:sanitizeId,
 createLobby:createLobby,join:join,leave:leave,disconnect:disconnect,reconnect:reconnect,
 setReady:setReady,setTeam:setTeam,setSettings:setSettings,kick:kick,fillBots:fillBots,
 canStart:canStart,startCountdown:startCountdown,cancelCountdown:cancelCountdown,
 update:update,endMatch:endMatch,resetLobby:resetLobby,snapshot:snapshot,restore:restore,
 playerList:playerList,teamCounts:teamCounts,publicPlayer:publicPlayer,
 encodeMessage:encodeMessage,decodeMessage:decodeMessage,createEndpoint:createEndpoint,
 endpointSend:endpointSend,endpointReceive:endpointReceive,endpointPump:endpointPump,
 createLoopbackHub:createLoopbackHub,createSession:createSession};
});
