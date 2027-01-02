// SPDX-License-Identifier: MIT
// 1071.engine 0.8.0-dev — match (SDK module, zero dependencies)
// Match rules consuming weapons damage events: players/teams, health+
// armor attribution, frags/deaths/assists, respawn + spawn selection,
// rounds/timer/win conditions, kill-feed events. Transport-agnostic:
// inputs/outputs plain JSON; host owns movement/hp rendering, this
// module is authoritative for score/phase. Deterministic: tick timers,
// sorted iteration, hash spawn tie-breaks; no Math.random/wall clock.
// Classic script (Engine1071Match) + CJS.
(function(root,factory){var api=factory();if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.Engine1071Match=api;})(typeof self!=='undefined'?self:this,function(){
'use strict';var VERSION='0.8.0-dev';
function clamp(v,lo,hi){return v<lo?lo:v>hi?hi:v;}
function isNum(v){return typeof v==='number'&&isFinite(v);}
function num(v,d,lo,hi){return isNum(v)?clamp(v,lo,hi):d;}
function hash01(k){var h=0x811c9dc5;for(var i=0;i<k.length;i++){h^=k.charCodeAt(i)&255;h=Math.imul(h,0x01000193);}h^=h>>>13;h=Math.imul(h,0x5bd1e995);h^=h>>>15;return(h>>>0)/4294967296;}
var MODES={ffa:{teams:0,fragLimit:20,timeLimitSec:600,respawnSec:3},
 team:{teams:2,fragLimit:30,timeLimitSec:600,respawnSec:3},
 rounds:{teams:2,roundLimit:12,roundTimeSec:100,respawnSec:0,freezeSec:3,roundEndSec:4}};
function sanitizeConfig(o){o=o||{};var mode=MODES[o.mode]?o.mode:'ffa',d=MODES[mode];
 return{mode:mode,tickRate:[32,64,128].indexOf(o.tickRate)>=0?o.tickRate:64,
 maxPlayers:Math.round(num(o.maxPlayers,12,2,64)),teams:Math.round(num(o.teams,d.teams||0,0,8)),
 fragLimit:Math.round(num(o.fragLimit,d.fragLimit||0,0,10000)),
 timeLimitSec:num(o.timeLimitSec,d.timeLimitSec||0,0,86400),
 roundLimit:Math.round(num(o.roundLimit,d.roundLimit||0,0,1000)),
 roundTimeSec:num(o.roundTimeSec,d.roundTimeSec||0,0,3600),
 freezeSec:num(o.freezeSec,d.freezeSec||0,0,60),roundEndSec:num(o.roundEndSec,d.roundEndSec||0,0,60),
 respawnSec:num(o.respawnSec,d.respawnSec==null?3:d.respawnSec,0,60),
 countdownSec:num(o.countdownSec,3,0,60),maxHp:num(o.maxHp,100,1,10000),
 maxArmor:num(o.maxArmor,100,0,10000),armorAbsorb:num(o.armorAbsorb,0.5,0,1),
 friendlyFire:!!o.friendlyFire,spawnProtectionSec:num(o.spawnProtectionSec,1,0,30),
 assistWindowSec:num(o.assistWindowSec,5,0,60),seed:String(o.seed==null?'1071':o.seed)};}
function createMatch(opts){var c=sanitizeConfig(opts);return{config:c,phase:'lobby',tick:0,
 phaseEndTick:-1,round:0,players:{},teamScore:{},winner:null,winReason:null,
 spawnPoints:(opts&&opts.spawnPoints||[]).slice(),events:[]};}
function sortedIds(m){return Object.keys(m.players).sort();}
function join(m,id,opts){opts=opts||{};id=String(id);if(m.players[id])return m.players[id];
 if(Object.keys(m.players).length>=m.config.maxPlayers)return null;
 var team=opts.team;if(m.config.teams>0){if(!isNum(team)||team<0||team>=m.config.teams){
   // auto-balance smallest team, lowest index tie-break
   var counts=[];for(var t=0;t<m.config.teams;t++)counts.push(0);
   sortedIds(m).forEach(function(k){counts[m.players[k].team]++;});
   team=counts.indexOf(Math.min.apply(null,counts));}team=Math.round(team);}else team=0;
 var p={id:id,team:team,ready:!!opts.ready,alive:false,hp:0,armor:0,frags:0,deaths:0,
 assists:0,damageDealt:0,damageTaken:0,respawnTick:-1,spawnProtectUntil:-1,
 lastAttacker:null,lastDamageTick:-1e9,contributors:{},streak:0,bestStreak:0};
 m.players[id]=p;if(m.teamScore[team]==null)m.teamScore[team]=0;
 return p;}
function leave(m,id){id=String(id);if(!m.players[id])return false;delete m.players[id];checkWin(m);return true;}
function setReady(m,id,v){var p=m.players[String(id)];if(!p)return false;p.ready=!!v;return true;}
function allReady(m){var ids=sortedIds(m);return ids.length>=2&&ids.every(function(k){return m.players[k].ready;});}
function spawnPlayer(m,p,tick){p.alive=true;p.hp=m.config.maxHp;p.armor=m.config.maxArmor;
 p.respawnTick=-1;p.lastAttacker=null;p.contributors={};
 p.spawnProtectUntil=tick+Math.round(m.config.spawnProtectionSec*m.config.tickRate);
 var sp=pickSpawn(m,p,tick);return{type:'spawn',playerId:p.id,team:p.team,tick:tick,spawn:sp};}
function pickSpawn(m,p,tick){if(!m.spawnPoints.length)return null;
 var best=null,bestScore=-1;
 m.spawnPoints.forEach(function(sp,i){if(sp.team!=null&&m.config.teams>0&&sp.team!==p.team)return;
  var minD=1e9;sortedIds(m).forEach(function(k){var q=m.players[k];
   if(q.alive&&q.id!==p.id&&q.pos&&sp.pos){var dx=q.pos.x-sp.pos.x,dy=(q.pos.y||0)-(sp.pos.y||0),dz=q.pos.z-sp.pos.z;
    var d=Math.sqrt(dx*dx+dy*dy+dz*dz);if(d<minD)minD=d;}});
  var score=(minD===1e9?100:minD)+hash01(m.config.seed+':'+p.id+':'+tick+':'+i)*0.001;
  if(score>bestScore){bestScore=score;best={index:i,pos:sp.pos||null,yaw:sp.yaw||0};}});
 return best;}
function start(m,tick){tick=tick||0;if(m.phase!=='lobby'&&m.phase!=='matchEnd')return[];
 m.tick=tick;m.round=0;m.winner=null;m.winReason=null;
 sortedIds(m).forEach(function(k){var p=m.players[k];p.frags=0;p.deaths=0;p.assists=0;
  p.damageDealt=0;p.damageTaken=0;p.streak=0;p.bestStreak=0;});
 Object.keys(m.teamScore).forEach(function(k){m.teamScore[k]=0;});
 if(m.config.countdownSec>0){m.phase='countdown';
  m.phaseEndTick=tick+Math.round(m.config.countdownSec*m.config.tickRate);
  return[{type:'countdown',tick:tick,endsTick:m.phaseEndTick}];}
 return beginPlay(m,tick);}
function beginPlay(m,tick){var ev=[];
 if(m.config.mode==='rounds'){m.round++;m.phase='freeze';
  m.phaseEndTick=tick+Math.round(m.config.freezeSec*m.config.tickRate);
  ev.push({type:'round-start',round:m.round,tick:tick,phase:'freeze'});}
 else{m.phase='live';m.phaseEndTick=m.config.timeLimitSec>0?
  tick+Math.round(m.config.timeLimitSec*m.config.tickRate):-1;
  ev.push({type:'match-start',tick:tick,endsTick:m.phaseEndTick});}
 sortedIds(m).forEach(function(k){ev.push(spawnPlayer(m,m.players[k],tick));});
 return ev;}
function endMatch(m,tick,reason){if(m.phase==='matchEnd')return[];
 m.phase='matchEnd';m.phaseEndTick=-1;m.winReason=reason;
 // winner: team score, else frags, deaths tie-break, id tie-break
 if(m.config.teams>0){var best=-1;m.winner=null;
  Object.keys(m.teamScore).sort().forEach(function(t){if(m.teamScore[t]>best){best=m.teamScore[t];m.winner={team:+t,score:best};}});}
 else{var s=standings(m);m.winner=s.length?{playerId:s[0].id,score:s[0].frags}:null;}
 return[{type:'match-end',tick:tick,reason:reason,winner:m.winner,standings:standings(m)}];}
function checkWin(m){if(m.phase!=='live'&&m.phase!=='freeze')return[];
 if(m.config.mode==='rounds'){if(m.round>=m.config.roundLimit&&m.config.roundLimit>0)
   return endMatch(m,m.tick,'round-limit');return[];}
 if(m.config.fragLimit>0){
  if(m.config.teams>0){for(var t in m.teamScore)if(m.teamScore[t]>=m.config.fragLimit)
    return endMatch(m,m.tick,'frag-limit');}
  else{var ids=sortedIds(m);for(var i=0;i<ids.length;i++)
    if(m.players[ids[i]].frags>=m.config.fragLimit)return endMatch(m,m.tick,'frag-limit');}}
 return[];}
function applyDamage(m,ev){ // {attackerId,targetId,damage,weapon,zone,tick}
 if(!ev||m.phase!=='live')return[];var tick=isNum(ev.tick)?ev.tick:m.tick;
 var target=m.players[String(ev.targetId)];if(!target||!target.alive)return[];
 var attacker=ev.attackerId!=null?m.players[String(ev.attackerId)]:null;
 var dmg=Math.max(0,Math.round(num(ev.damage,0,0,100000)));if(!dmg)return[];
 if(tick<target.spawnProtectUntil&&attacker&&attacker.id!==target.id)
  return[{type:'damage-blocked',reason:'spawn-protection',targetId:target.id,tick:tick}];
 if(attacker&&attacker.id!==target.id&&m.config.teams>0&&attacker.team===target.team&&!m.config.friendlyFire)
  return[{type:'damage-blocked',reason:'friendly-fire',targetId:target.id,tick:tick}];
 var armorDmg=Math.min(target.armor,Math.round(dmg*m.config.armorAbsorb));
 // armor absorbs share; remainder hits hp (armor damage not double-counted)
 var hpDmg=dmg-armorDmg;target.armor-=armorDmg;target.hp-=hpDmg;
 target.damageTaken+=dmg;
 if(attacker&&attacker.id!==target.id){attacker.damageDealt+=dmg;
  target.lastAttacker=attacker.id;target.lastDamageTick=tick;
  target.contributors[attacker.id]=(target.contributors[attacker.id]||0)+dmg;}
 var out=[{type:'damage',attackerId:attacker?attacker.id:null,targetId:target.id,
  damage:dmg,armorDamage:armorDmg,hpDamage:hpDmg,hp:Math.max(0,target.hp),
  armor:target.armor,weapon:ev.weapon||null,zone:ev.zone||null,tick:tick}];
 if(target.hp<=0)out=out.concat(kill(m,target,attacker,tick,ev));
 return out;}
function kill(m,target,attacker,tick,ev){target.alive=false;target.hp=0;target.deaths++;
 target.streak=0;var suicide=!attacker||attacker.id===target.id;
 var assists=[];
 if(!suicide){attacker.frags++;attacker.streak++;
  attacker.bestStreak=Math.max(attacker.bestStreak,attacker.streak);
  if(m.config.teams>0&&m.config.mode!=='rounds')m.teamScore[attacker.team]=(m.teamScore[attacker.team]||0)+1;
  var window=Math.round(m.config.assistWindowSec*m.config.tickRate);
  Object.keys(target.contributors).sort().forEach(function(id){
   if(id!==attacker.id&&tick-target.lastDamageTick<=window&&m.players[id]){
    m.players[id].assists++;assists.push(id);}});}
 else if(attacker){attacker.frags--;if(m.config.teams>0)
   m.teamScore[attacker.team]=(m.teamScore[attacker.team]||0)-1;}
 if(m.config.mode!=='rounds'&&m.config.respawnSec>=0)
  target.respawnTick=tick+Math.round(m.config.respawnSec*m.config.tickRate);
 var out=[{type:'kill',killerId:suicide?null:attacker.id,victimId:target.id,
  suicide:suicide,assists:assists,weapon:ev&&ev.weapon||null,zone:ev&&ev.zone||null,
  tick:tick,killerFrags:attacker?attacker.frags:null,
  teamScore:Object.assign({},m.teamScore)}];
 if(m.config.mode==='rounds')out=out.concat(checkRoundEnd(m,tick));
 else out=out.concat(checkWin(m));
 return out;}
function aliveTeams(m){var s={};sortedIds(m).forEach(function(k){var p=m.players[k];
 if(p.alive)s[p.team]=true;});return Object.keys(s).map(Number).sort();}
function checkRoundEnd(m,tick){if(m.phase!=='live')return[];
 var alive=aliveTeams(m);if(alive.length>1)return[];
 var winnerTeam=alive.length?alive[0]:null;
 if(winnerTeam!=null)m.teamScore[winnerTeam]=(m.teamScore[winnerTeam]||0)+1;
 m.phase='roundEnd';m.phaseEndTick=tick+Math.round(m.config.roundEndSec*m.config.tickRate);
 return[{type:'round-end',round:m.round,tick:tick,winnerTeam:winnerTeam,
  teamScore:Object.assign({},m.teamScore)}];}
function update(m,tick){m.tick=tick;var out=[];
 if(m.phase==='countdown'&&tick>=m.phaseEndTick)out=out.concat(beginPlay(m,tick));
 else if(m.phase==='freeze'&&tick>=m.phaseEndTick){m.phase='live';
  m.phaseEndTick=m.config.roundTimeSec>0?tick+Math.round(m.config.roundTimeSec*m.config.tickRate):-1;
  out.push({type:'round-live',round:m.round,tick:tick,endsTick:m.phaseEndTick});}
 else if(m.phase==='roundEnd'&&tick>=m.phaseEndTick){
  if(m.config.roundLimit>0&&m.round>=m.config.roundLimit)out=out.concat(endMatch(m,tick,'round-limit'));
  else out=out.concat(beginPlay(m,tick));}
 else if(m.phase==='live'){
  if(m.config.mode==='rounds'&&m.phaseEndTick>=0&&tick>=m.phaseEndTick){
   // time expiry: team with more alive wins round, tie = no score
   var counts={};sortedIds(m).forEach(function(k){var p=m.players[k];
    if(p.alive)counts[p.team]=(counts[p.team]||0)+1;});
   var best=-1,win=null,tie=false;
   Object.keys(counts).sort().forEach(function(t){if(counts[t]>best){best=counts[t];win=+t;tie=false;}
    else if(counts[t]===best)tie=true;});
   if(win!=null&&!tie)m.teamScore[win]=(m.teamScore[win]||0)+1;
   m.phase='roundEnd';m.phaseEndTick=tick+Math.round(m.config.roundEndSec*m.config.tickRate);
   out.push({type:'round-end',round:m.round,tick:tick,winnerTeam:tie?null:win,
    reason:'time',teamScore:Object.assign({},m.teamScore)});}
  else if(m.phaseEndTick>=0&&tick>=m.phaseEndTick)out=out.concat(endMatch(m,tick,'time-limit'));
  if(m.phase==='live')sortedIds(m).forEach(function(k){var p=m.players[k];
   if(!p.alive&&p.respawnTick>=0&&tick>=p.respawnTick)out.push(spawnPlayer(m,p,tick));});}
 return out;}
function standings(m){return sortedIds(m).map(function(k){var p=m.players[k];
 return{id:p.id,team:p.team,frags:p.frags,deaths:p.deaths,assists:p.assists,
  damageDealt:p.damageDealt,damageTaken:p.damageTaken,bestStreak:p.bestStreak,
  alive:p.alive};}).sort(function(a,b){return b.frags-a.frags||a.deaths-b.deaths||
  b.assists-a.assists||(a.id<b.id?-1:1);});}
function snapshot(m){return JSON.parse(JSON.stringify({config:m.config,phase:m.phase,
 tick:m.tick,phaseEndTick:m.phaseEndTick,round:m.round,players:m.players,
 teamScore:m.teamScore,winner:m.winner,winReason:m.winReason,spawnPoints:m.spawnPoints}));}
function restore(snap){var m=createMatch(Object.assign({},snap.config,{spawnPoints:snap.spawnPoints}));
 m.phase=snap.phase;m.tick=snap.tick;m.phaseEndTick=snap.phaseEndTick;m.round=snap.round;
 m.players=JSON.parse(JSON.stringify(snap.players||{}));
 m.teamScore=Object.assign({},snap.teamScore);m.winner=snap.winner;m.winReason=snap.winReason;
 return m;}
return{version:VERSION,MODES:MODES,sanitizeConfig:sanitizeConfig,createMatch:createMatch,
 join:join,leave:leave,setReady:setReady,allReady:allReady,start:start,update:update,
 applyDamage:applyDamage,pickSpawn:pickSpawn,standings:standings,aliveTeams:aliveTeams,
 snapshot:snapshot,restore:restore,hash01:hash01};});
