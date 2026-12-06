'use strict';
// Gwenstory v1.5/v1.6 native WebSocket LAN server.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
let WebSocketServer;
try { ({ WebSocketServer } = require('ws')); }
catch { console.error('Missing dependency. Run: npm install ws'); process.exit(1); }
const candidates = ['Gwenstory-coop.html'];
const filename = process.argv[2] || candidates.find(n => fs.existsSync(path.join(__dirname, n)));
if (!filename || !fs.existsSync(path.resolve(__dirname, filename))) {
  console.error('Gwenstory-coop.html not found. Extract both updated files into the same folder.'); process.exit(1);
}
const gamePath = path.resolve(__dirname, filename);
const endgameJSON = fs.readFileSync(gamePath, 'utf8').match(/<script type="application\/json" id="endgame-data">([\s\S]*?)<\/script>/);
const endgameMaps = endgameJSON ? JSON.parse(endgameJSON[1]) : [];
const endgameLevels = new Map(endgameMaps.map(map => [map.id, map.minLevel]));
const port = Number(process.env.PORT || 3000);
const roomKey = process.env.ROOM_KEY || '';
const MAX = 6;
const players = new Map();
let nextId = 1;
const clean = (s, max = 100) => typeof s === 'string' ? s.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, max) : '';
const num = (n, min, max, fallback = 0) => typeof n === 'number' && Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
const look = v => {
  const out = Object.create(null);
  if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, x] of Object.entries(v).slice(0, 80)) {
    if (!/^[A-Za-z0-9_]{1,32}$/.test(k) || ['__proto__','constructor','prototype'].includes(k)) continue;
    if (typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x)) || (typeof x === 'string' && /^[#A-Za-z0-9 ._-]{0,24}$/.test(x))) out[k] = x;
  }
  return out;
};
function inspectProfile(value) {
  if (!value || typeof value !== 'object') return null;
  const equipment = {};
  for (const slot of ['weapon', 'hat', 'top', 'bottom', 'shoes', 'gloves', 'accessory', 'necklace', 'band']) {
    const item = value.equipment?.[slot];
    if (!item || typeof item !== 'object') continue;
    const id = clean(item.id, 64);
    if (id) equipment[slot] = { id, quality: Math.round(num(item.quality, 70, 130, 100)), forged: item.forged === true };
  }
  const stats = {};
  for (const key of ['str', 'dex', 'int', 'luk', 'maxHp', 'maxMp', 'minAtk', 'maxAtk', 'defence', 'accuracy', 'crit']) {
    const stat = value.stats?.[key];
    if (typeof stat === 'number' && Number.isFinite(stat)) stats[key] = num(stat, 0, key === 'crit' ? 100 : 1e9);
  }
  return { progress: num(value.progress, 0, 1), equipment, stats };
}
const profile = m => ({ fieldTier:Math.floor(num(m.fieldTier,0,100,0)), level: Math.round(num(m.level, 1, 999, 1)), job: clean(m.job, 32) || 'beginner', subJob: clean(m.subJob, 32), guardLevel: Math.floor(num(m.guardLevel, 0, 20)), partySkillLevel: Math.floor(num(m.partySkillLevel, 0, 20)), look: look(m.look), weapon: clean(m.weapon, 64), inspection: inspectProfile(m.inspection) });
const leaderboardPath = process.env.GWEN_LEADERBOARD_FILE || path.join(__dirname, 'gwenstory-leaderboard.json');
let leaderboard = [];
try {
  const saved = JSON.parse(fs.readFileSync(leaderboardPath, 'utf8'));
  if (Array.isArray(saved)) leaderboard = saved.filter(entry => entry && entry.key && entry.inspection).slice(0, 5);
} catch (error) {
  if (error.code !== 'ENOENT') console.warn('Leaderboard load:', error.message);
}
const rankCharacters = (a, b) => b.level - a.level || b.inspection.progress - a.inspection.progress;
function recordCharacter(player, message) {
  const key = message.characterKey;
  if (typeof key !== 'string' || !/^[a-f0-9]{32}$/.test(key) || !player.inspection) return;
  const name = clean(message.characterName, 32) || player.name;
  const entry = { key, name, level: player.level, job: player.job, subJob: player.subJob, inspection: player.inspection };
  const old = leaderboard.find(character => character.key === key);
  if (old && rankCharacters(entry, old) > 0) return;
  const next = [...leaderboard.filter(character => character.key !== key), entry]
    .sort((a, b) => rankCharacters(a, b) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key)).slice(0, 5);
  if (JSON.stringify(next) === JSON.stringify(leaderboard)) return;
  try {
    fs.writeFileSync(leaderboardPath + '.tmp', JSON.stringify(next));
    fs.renameSync(leaderboardPath + '.tmp', leaderboardPath);
    leaderboard = next;
  } catch (error) { console.warn('Leaderboard save:', error.message); }
}
const accountAPI = require('./accounts')();
const BossSignatures = require('./boss-patterns');
const server = http.createServer((req, res) => {
  if(req.method==='GET' && ['/community.js','/boss-patterns.js'].includes(req.url)){
    fs.readFile(path.join(__dirname,req.url.slice(1)),(err,data)=>{
      res.writeHead(err?500:200,{'Content-Type':'application/javascript; charset=utf-8','Cache-Control':'no-store'}).end(err?'':data);
    });return;
  }
  if (req.url.startsWith('/api/account/')) { accountAPI(req,res); return; }
  if (req.method !== 'GET' || !['/', '/index.html', '/' + encodeURIComponent(path.basename(gamePath))].includes(req.url.split('?')[0])) { res.writeHead(404).end('Not found'); return; }
  fs.readFile(gamePath, (err, data) => {
    if (err) { res.writeHead(500).end('Game HTML could not be read'); return; }
    res.writeHead(200, {'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}); res.end(data);
  });
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 8192 });
server.on('upgrade', (req, socket, head) => {
  if (req.url.split('?')[0] !== '/ws') { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
});
function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function broadcast(msg, except) { for (const ws of wss.clients) if (ws.authed && ws !== except) send(ws, msg); }
function party() {
  for(const ws of wss.clients)if(ws.authed){const p=players.get(ws.id);const size=p&&p.st.map?Math.max(1,mapPlayers(p.st.map).length):1;send(ws,{t:'party',size,online:players.size,players:[...players.values()].map(p=>({id:p.id,name:p.name,level:p.level,job:p.job,map:p.st.map}))});}
}
function leave(ws) {
  const p = players.get(ws.id);
  if (!p) return;
  if(p.trade)tradeResult(p.trade,false);
  dungeonLeave(p); players.delete(ws.id); broadcast({ t:'leave', id:p.id, name:p.name }, ws); party();
}
// Party skills only affect living teammates on the caster's current map.
const PARTY_SKILLS = {
  paladin: ['warrior', 'holyGuard'], berserker: ['warrior', 'bloodRage'],
  crossbowman: ['ranger', 'eagleEye'], musketman: ['ranger', 'steadyAim'],
  stormMage: ['mage', 'staticCharge'], fireMage: ['mage', 'emberSoul'],
  assassin: ['rogue', 'shadowVeil'], bandit: ['rogue', 'banditsLuck'],
};
function castPartySkill(p, m, legacy = false) {
  const own = Object.hasOwn(PARTY_SKILLS, p.subJob) && PARTY_SKILLS[p.subJob];
  if (!own || p.job !== own[0] || p.level < 30 || p.st.hp <= 0 || p.st.paused || !p.st.map || m.map !== p.st.map) return;
  const id = legacy ? 'holyGuard' : m.id;
  const learned = id === 'holyGuard' ? p.guardLevel : p.partySkillLevel;
  if (id !== own[1] || !Number.isInteger(m.lv) || m.lv < 1 || m.lv > 20 || m.lv !== learned) return;
  const now = Date.now();
  if (now - (p.lastPartyCast || 0) < 400) return;
  p.lastPartyCast = now;
  const recipients = mapPlayers(p.st.map).filter(q => q.id !== p.id && q.st.hp > 0);
  for (const q of recipients) {
    const shared = {t:'partySkill', id, map:p.st.map, lv:m.lv, name:p.name};
    if (id === 'holyGuard' && !q.socket.partyTools) shared.t = 'holyGuard';
    send(q.socket, shared);
  }
  if (recipients.length) mapBroadcast(p.st.map, {t:'partySkillFlash',skill:id,map:p.st.map,ids:recipients.map(q=>q.id)});
  send(p.socket, {t:legacy ? 'holyGuardAck' : 'partySkillAck', id, map:p.st.map, count:recipients.length});
}
function placePartyPing(p, m) {
  if (!p.st.map || p.st.hp <= 0 || p.st.paused || m.map !== p.st.map) return;
  const map = MAPS[p.st.map];
  if (!Number.isFinite(m.x) || !Number.isFinite(m.y) || m.x < 0 || m.x > map.width || m.y < 0 || m.y > map.height) return;
  const now = Date.now();
  if (now - (p.lastPing || 0) < 1200) return;
  p.lastPing = now;
  mapBroadcast(p.st.map, {t:'partyPing', id:p.id, map:p.st.map, name:p.name, x:Math.round(m.x), y:Math.round(m.y)});
}
function relaySkillVisual(p,m){
  if(!p.st.map||m.map!==p.st.map||p.st.hp<=0||p.st.paused) return;
  if(typeof m.skill!=='string'||!/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(m.skill)) return;
  const {x,y}=p.st;
  if(!Number.isFinite(m.x)||!Number.isFinite(m.y)||Math.abs(m.x-x)>160||Math.abs(m.y-y)>160) return;
  const now=Date.now();
  if(now-(p.lastSkillVisual||0)<80) return;
  p.lastSkillVisual=now;
  mapBroadcast(p.st.map,{t:'skillVisual',id:p.id,map:p.st.map,skill:m.skill,x:Math.round(m.x),y:Math.round(m.y),f:m.f===-1?-1:1});
}
function uniqueName(raw, id) {
  const base = clean(raw,24) || 'Adventurer';
  let n = base, i = 2;
  while ([...players.values()].some(p => p.id !== id && p.name.toLowerCase() === n.toLowerCase())) { const suffix = ' ' + i++; n = base.slice(0,24-suffix.length) + suffix; }
  return n;
}
wss.on('connection', ws => {
  ws.id = nextId++; ws.authed = !roomKey; ws.alive = true;
  ws.on('error', () => {}); ws.on('pong', () => { ws.alive = true; });
    send(ws,{ t:'hi', id:ws.id, keyRequired:!ws.authed,coop:1,partyGuard:1,partyTools:1,skillVisuals:1,dungeons:1,reviveTools:1,tradeTools:1,tradeQuality:2,partyFeatures:1,sharedLoot:1,historyBoard:1 }); if (ws.authed) party();
  ws.on('message', (raw, binary) => {
    if (binary) return;
    let m; try { m = JSON.parse(raw.toString()); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (!ws.authed) {
      if (m.t !== 'key') { send(ws,{t:'needKey'}); return; }
      if (m.key !== roomKey) { send(ws,{t:'keyBad'}); return; }
      ws.authed = true; send(ws,{t:'keyOk'}); party(); return;
    }
    let p = players.get(ws.id);
    if (m.t === 'join') {
      ws.partyTools = m.partyTools === 1;
      ws.tradeTools = m.tradeTools === 1; ws.tradeQuality = m.tradeQuality === 2 ? 2 : 1;
      if (!p && players.size >= MAX) { ws.close(1013,'Room full'); return; }
      if (!p) {
        p = { id:ws.id, name:uniqueName(m.name,ws.id), ...profile(m), st:{map:'',x:0,y:0,f:1,s:'stand',a:-1,an:'',hp:100} };
        Object.defineProperty(p,"socket",{value:ws}); players.set(ws.id,p);
        broadcast({t:'join',p},ws);
      }
      recordCharacter(p,m);
      send(ws,{t:'welcome',id:ws.id,name:p.name,players:[...players.values()].filter(q=>q.id!==ws.id)}); party(); return;
    }
    if (!p) return;
    if (m.t === 'leaderboard') {
      send(ws, { t:'leaderboard', players: leaderboard.map(({key, ...entry}) => ({
        id:createHash('sha256').update(key).digest('hex').slice(0, 24), ...entry,
      })) });
      return;
    }
    if (m.t === 'lootPickup') {
      if (Array.isArray(m.claims)) {
        const awards = [];
        const seen = new Set();
        for (const claim of m.claims.slice(0, 24)) {
          if (!claim || !Number.isSafeInteger(claim.id) || seen.has(claim.id)) continue;
          seen.add(claim.id);
          const award = claimSharedLoot(p, { map:m.map, id:claim.id, capacity:claim.capacity });
          if (award) awards.push(award);
        }
        send(ws, { t:'lootAwards', request:m.request, awards });
      } else {
        const award = claimSharedLoot(p, m);
        if (award) send(ws, { t:'lootAward', ...award });
      }
      return;
    }
    if (m.t === 'leave') { leave(ws); return; }
    if (m.t === 'st') {
      const map = clean(m.map,64), oldMap = p.st.map; if(!Object.hasOwn(MAPS,map) || (MASTERY_MAP_ACCESS[map] || 0) > num(m.masteryAccess,0,3) || !allowDungeonMap(p,map))return; p.masteryAccess=num(m.masteryAccess,0,3);
      if (endgameLevels.has(map) && (p.masteryAccess < 2 || p.level < endgameLevels.get(map))) return;
      const priorPresence=p.st;
      p.st = {map,x:num(m.x,-1e6,1e6),y:num(m.y,-1e6,1e6),f:m.f===-1?-1:1,s:['stand','walk','jump','climb','hurt'].includes(m.s)?m.s:'stand',a:num(m.a,-1,100,-1),an:clean(m.an,48),hp:num(m.hp,0,100,100),paused:!!m.paused,ghost:!!m.ghost,guard:!!m.guard,activeQuests:Array.isArray(m.activeQuests)?m.activeQuests.slice(0,100).filter(id=>typeof id==="string"&&/^[A-Za-z0-9_]{1,64}$/.test(id)):[]};
      p.questLoot = Array.isArray(m.questLoot) ? m.questLoot.slice(0, 24).filter(id => typeof id === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(id)) : [];
      revivePresence(p,priorPresence); if(map==='partyCottage'&&oldMap!==map)sendCottageDecor();
      const s = p.st; broadcast({t:'pos',l:[[p.id,s.map,s.x,s.y,s.f,s.s,s.a,s.an,s.hp,s.guard,Math.max(0,(p.downUntil||0)-Date.now())]]},ws); if (oldMap !== map) { const w=getWorld(map); syncParty(w); if(worlds.has(oldMap))syncParty(worlds.get(oldMap)); party();  }
    } else if (m.t === 'warriorTaunt') { warriorTaunt(p); }
    else if (m.t === 'holyGuard') { castPartySkill(p, m, true); }
    else if (m.t === 'partySkill') { if (ws.partyTools) castPartySkill(p, m); }
    else if (m.t === 'skillVisual') { if (ws.partyTools) relaySkillVisual(p,m); }
    else if (typeof m.t==='string'&&m.t.startsWith('trade')) { if(ws.tradeTools) handleTrade(p,m); }
    else if (m.t === 'shareQuestClue') { if(ws.partyTools) sendSharedQuestClue(p,m); }
    else if (m.t === 'market') { marketRequest(p,m); }
    else if (m.t === 'centreSync') { communityRequest(p,m); }
    else if (m.t === 'cottageEdit') { if(ws.partyTools) changeCottageDecor(p,m); }
    else if (m.t === 'reviveHold') { if(ws.partyTools) holdRescue(p,m); }
    else if (m.t === 'dungeonEnter') { if(ws.partyTools) dungeonEnter(p,m); }
    else if (m.t === 'dungeonLeave') { if(p.dungeonRun?.d.key===m.key&&!p.dungeonStage) dungeonLeave(p); }
    else if (m.t === 'partyPing') { if (ws.partyTools) placePartyPing(p, m); }
    else if (m.t === 'mapUltimate') { castMapUltimate(p,m); }
    else if (m.t === 'mobAttack') { hitMob(p,m); } else if (m.t === 'prof') {
      Object.assign(p,profile(m)); recordCharacter(p,m); broadcast({t:'prof',id:p.id,level:p.level,job:p.job,subJob:p.subJob,look:p.look,weapon:p.weapon,inspection:p.inspection},ws); party();
    } else if (m.t === 'chat') {
      const text = clean(m.text); if (text) broadcast({t:'chat',id:p.id,name:p.name,text},ws);
    } else if (m.t === 'emote') {
      const e = clean(m.e,4); if(e) broadcast({t:'emote',id:p.id,e},ws);
    }
  });
  ws.on('close', () => leave(ws));
});
// Shared PvE world. All enemy movement, HP, attacks, deaths and respawns are server-owned.
const DATA = {"maps":{"gwenTown":{"width":2400,"height":1140,"platforms":[{"x":0,"y":980,"w":2400,"solid":true},{"x":1568,"y":890,"w":110,"legs":980},{"x":1664,"y":800,"w":264,"legs":980}],"spawns":[]},"greenFields":{"width":3200,"height":1140,"platforms":[{"x":0,"y":980,"w":3200,"solid":true},{"x":250,"y":890,"w":300},{"x":620,"y":800,"w":340},{"x":1100,"y":760,"w":420},{"x":1300,"y":600,"w":320},{"x":1800,"y":850,"w":380},{"x":2250,"y":760,"w":300},{"x":2650,"y":640,"w":440},{"x":700,"y":620,"w":300}],"spawns":[{"monster":"blueBlob","x1":520,"x2":3020,"y":980,"count":6},{"monster":"blueBlob","x1":640,"x2":940,"y":800,"count":2},{"monster":"blueBlob","x1":1120,"x2":1500,"y":760,"count":2},{"monster":"blueBlob","x1":1320,"x2":1600,"y":600,"count":2},{"monster":"blueBlob","x1":1820,"x2":2160,"y":850,"count":2},{"monster":"blueBlob","x1":2270,"x2":2530,"y":760,"count":2},{"monster":"blueBlob","x1":2670,"x2":3070,"y":640,"count":2},{"monster":"blueBlob","x1":720,"x2":980,"y":620,"count":1},{"monster":"puddleDuck","x1":700,"x2":2900,"y":980,"count":3}]},"whisperingWoods":{"width":3400,"height":1140,"platforms":[{"x":0,"y":980,"w":3400,"solid":true},{"x":300,"y":860,"w":360},{"x":760,"y":760,"w":400},{"x":1250,"y":860,"w":360},{"x":1500,"y":680,"w":420},{"x":2000,"y":820,"w":380},{"x":2350,"y":640,"w":450},{"x":2900,"y":800,"w":380},{"x":1050,"y":560,"w":300}],"spawns":[{"monster":"blueBlob","x1":450,"x2":1000,"y":980,"count":2},{"monster":"forestMushroom","x1":1000,"x2":2000,"y":980,"count":3},{"monster":"leafBug","x1":2000,"x2":3050,"y":980,"count":3},{"monster":"angryAcorn","x1":2500,"x2":3050,"y":980,"count":2},{"monster":"forestMushroom","x1":320,"x2":640,"y":860,"count":2},{"monster":"forestMushroom","x1":780,"x2":1140,"y":760,"count":2},{"monster":"forestMushroom","x1":1270,"x2":1590,"y":860,"count":2},{"monster":"forestMushroom","x1":1520,"x2":1900,"y":680,"count":2},{"monster":"forestMushroom","x1":2020,"x2":2360,"y":820,"count":2},{"monster":"angryAcorn","x1":2370,"x2":2780,"y":640,"count":3},{"monster":"leafBug","x1":2920,"x2":3260,"y":800,"count":3},{"monster":"blueBlob","x1":1070,"x2":1330,"y":560,"count":1}]},"rockyCliffs":{"width":3400,"height":1400,"platforms":[{"x":0,"y":1240,"w":3400,"solid":true},{"x":300,"y":1120,"w":340},{"x":720,"y":1010,"w":380},{"x":1150,"y":900,"w":420},{"x":700,"y":780,"w":360},{"x":1650,"y":1110,"w":420},{"x":2150,"y":990,"w":380},{"x":2600,"y":870,"w":420},{"x":2100,"y":750,"w":360},{"x":1500,"y":650,"w":420},{"x":2900,"y":1110,"w":380}],"spawns":[{"monster":"wildBoar","x1":500,"x2":3300,"y":1240,"count":6},{"monster":"wildBoar","x1":320,"x2":620,"y":1120,"count":1},{"monster":"wildBoar","x1":740,"x2":1080,"y":1010,"count":2},{"monster":"rockGolem","x1":1180,"x2":1550,"y":900,"count":2},{"monster":"rockGolem","x1":720,"x2":1040,"y":780,"count":1},{"monster":"wildBoar","x1":1670,"x2":2050,"y":1110,"count":2},{"monster":"wildBoar","x1":2170,"x2":2510,"y":990,"count":2},{"monster":"rockGolem","x1":2620,"x2":3000,"y":870,"count":2},{"monster":"rockGolem","x1":2120,"x2":2440,"y":750,"count":1},{"monster":"rockGolem","x1":1520,"x2":1900,"y":650,"count":3},{"monster":"wildBoar","x1":2920,"x2":3260,"y":1110,"count":2}]},"harbourCity":{"width":3600,"height":1140,"platforms":[{"x":0,"y":980,"w":3600,"solid":true},{"x":420,"y":880,"w":360,"legs":980},{"x":1360,"y":860,"w":260,"legs":980},{"x":2240,"y":880,"w":300,"legs":980}],"spawns":[]},"moonlightForest":{"width":3400,"height":1140,"platforms":[{"x":0,"y":980,"w":3400,"solid":true},{"x":2700,"y":860,"w":380},{"x":2200,"y":750,"w":420},{"x":1650,"y":860,"w":380},{"x":1150,"y":740,"w":440},{"x":600,"y":850,"w":400},{"x":250,"y":720,"w":360},{"x":1600,"y":600,"w":380}],"spawns":[{"monster":"moonBat","x1":1800,"x2":3000,"y":980,"count":4},{"monster":"forestSpirit","x1":200,"x2":1800,"y":980,"count":4},{"monster":"moonBat","x1":2720,"x2":3060,"y":860,"count":1},{"monster":"moonBat","x1":2220,"x2":2600,"y":750,"count":2},{"monster":"moonBat","x1":1670,"x2":2010,"y":860,"count":2},{"monster":"forestSpirit","x1":1170,"x2":1570,"y":740,"count":2},{"monster":"moonBat","x1":620,"x2":980,"y":850,"count":2},{"monster":"forestSpirit","x1":270,"x2":590,"y":720,"count":1},{"monster":"lunarMatriarch","x1":1640,"x2":1940,"y":600,"count":1}]},"crystalCaverns":{"width":3600,"height":1300,"platforms":[{"x":0,"y":1140,"w":3600,"solid":true},{"x":2900,"y":1020,"w":380},{"x":2400,"y":910,"w":420},{"x":1850,"y":1020,"w":400},{"x":1350,"y":900,"w":440},{"x":800,"y":1010,"w":400},{"x":300,"y":890,"w":380},{"x":1600,"y":760,"w":460},{"x":1000,"y":650,"w":420}],"spawns":[{"monster":"caveMushroom","x1":2200,"x2":3300,"y":1140,"count":4},{"monster":"crystalBat","x1":1200,"x2":2200,"y":1140,"count":3},{"monster":"crystalGolem","x1":200,"x2":1200,"y":1140,"count":3},{"monster":"crystalBat","x1":2920,"x2":3260,"y":1020,"count":1},{"monster":"caveMushroom","x1":2420,"x2":2800,"y":910,"count":2},{"monster":"crystalBat","x1":1870,"x2":2230,"y":1020,"count":2},{"monster":"crystalGolem","x1":1370,"x2":1770,"y":900,"count":2},{"monster":"caveMushroom","x1":820,"x2":1180,"y":1010,"count":2},{"monster":"crystalBat","x1":320,"x2":660,"y":890,"count":2},{"monster":"gemGuardian","x1":1660,"x2":2000,"y":760,"count":1}]},"crystalHeart":{"width":2200,"height":1000,"platforms":[{"x":0,"y":860,"w":2200,"solid":true},{"x":480,"y":750,"w":320},{"x":1450,"y":750,"w":320},{"x":920,"y":650,"w":380}],"spawns":[{"monster":"nocturna","x1":900,"x2":1900,"y":860,"count":1}]},"frostpeakTrail":{"width":3800,"height":1400,"platforms":[{"x":0,"y":1240,"w":3800,"solid":true},{"x":3100,"y":1120,"w":400},{"x":2600,"y":1000,"w":420},{"x":2050,"y":1110,"w":400},{"x":1550,"y":990,"w":420},{"x":1000,"y":1100,"w":420},{"x":450,"y":980,"w":400},{"x":1150,"y":860,"w":400},{"x":2200,"y":860,"w":420}],"spawns":[{"monster":"snowBlob","x1":2400,"x2":3450,"y":1240,"count":5},{"monster":"frostBoar","x1":1300,"x2":2400,"y":1240,"count":4},{"monster":"iceSpirit","x1":1100,"x2":1300,"y":1240,"count":1},{"monster":"tuskhorn","x1":200,"x2":1050,"y":1240,"count":1},{"monster":"snowBlob","x1":3120,"x2":3480,"y":1120,"count":2},{"monster":"frostBoar","x1":2620,"x2":3000,"y":1000,"count":2},{"monster":"snowBlob","x1":2070,"x2":2430,"y":1110,"count":2},{"monster":"iceSpirit","x1":1570,"x2":1950,"y":990,"count":2},{"monster":"frostBoar","x1":1020,"x2":1400,"y":1100,"count":2},{"monster":"iceSpirit","x1":470,"x2":830,"y":980,"count":2},{"monster":"iceSpirit","x1":1170,"x2":1530,"y":860,"count":2},{"monster":"iceSpirit","x1":2220,"x2":2600,"y":860,"count":2}]},"summitOutpost":{"width":2600,"height":1140,"platforms":[{"x":0,"y":980,"w":2600,"solid":true},{"x":1700,"y":870,"w":300,"legs":980}],"spawns":[]},"trialSanctum":{"width":2200,"height":1000,"platforms":[{"x":0,"y":860,"w":2200,"solid":true},{"x":480,"y":750,"w":320},{"x":1450,"y":750,"w":320},{"x":920,"y":650,"w":380}],"spawns":[{"monster":"trialGuardian","x1":900,"x2":1900,"y":860,"count":1}]},"emberCaldera":{"width":3800,"height":1400,"platforms":[{"x":0,"y":1240,"w":3800,"solid":true},{"x":3050,"y":1120,"w":420},{"x":2550,"y":1000,"w":420},{"x":2000,"y":1110,"w":420},{"x":1500,"y":990,"w":420},{"x":950,"y":1110,"w":420},{"x":2150,"y":860,"w":420},{"x":1100,"y":860,"w":420},{"x":1600,"y":740,"w":420}],"spawns":[{"monster":"magmaMushroom","x1":2400,"x2":3450,"y":1240,"count":5},{"monster":"lavaGolem","x1":1500,"x2":2400,"y":1240,"count":3},{"monster":"cinderImp","x1":900,"x2":1500,"y":1240,"count":2},{"monster":"cinderKing","x1":200,"x2":850,"y":1240,"count":1},{"monster":"magmaMushroom","x1":3070,"x2":3450,"y":1120,"count":2},{"monster":"emberBat","x1":2570,"x2":2950,"y":1000,"count":2},{"monster":"magmaMushroom","x1":2020,"x2":2400,"y":1110,"count":2},{"monster":"emberBat","x1":1520,"x2":1900,"y":990,"count":2},{"monster":"lavaGolem","x1":970,"x2":1350,"y":1110,"count":2},{"monster":"emberBat","x1":2170,"x2":2550,"y":860,"count":2},{"monster":"cinderImp","x1":1120,"x2":1500,"y":860,"count":2},{"monster":"cinderImp","x1":1620,"x2":2000,"y":740,"count":2}]},"moltenThrone":{"width":2400,"height":1000,"platforms":[{"x":0,"y":860,"w":2400,"solid":true},{"x":520,"y":750,"w":320},{"x":1650,"y":750,"w":320},{"x":1020,"y":650,"w":400}],"spawns":[{"monster":"ignis","x1":1000,"x2":2150,"y":860,"count":1}]},"skyStairway":{"width":3800,"height":1400,"platforms":[{"x":0,"y":1240,"w":3800,"solid":true},{"x":400,"y":1120,"w":380},{"x":900,"y":1000,"w":400},{"x":1450,"y":1110,"w":420},{"x":1950,"y":990,"w":420},{"x":2500,"y":1110,"w":420},{"x":3000,"y":1000,"w":400},{"x":1200,"y":860,"w":420},{"x":2250,"y":860,"w":440},{"x":1700,"y":740,"w":420},{"x":2600,"y":640,"w":400}],"spawns":[{"monster":"cloudPuff","x1":150,"x2":1300,"y":1240,"count":4},{"monster":"starPixie","x1":1300,"x2":2400,"y":1240,"count":3},{"monster":"skyRam","x1":2400,"x2":3450,"y":1240,"count":3},{"monster":"cloudPuff","x1":420,"x2":760,"y":1120,"count":1},{"monster":"starPixie","x1":920,"x2":1280,"y":1000,"count":2},{"monster":"skyRam","x1":1470,"x2":1850,"y":1110,"count":2},{"monster":"starPixie","x1":1970,"x2":2350,"y":990,"count":2},{"monster":"cloudPuff","x1":2520,"x2":2900,"y":1110,"count":2},{"monster":"skyRam","x1":3020,"x2":3380,"y":1000,"count":2},{"monster":"starPixie","x1":1220,"x2":1600,"y":860,"count":2},{"monster":"skyRam","x1":2270,"x2":2670,"y":860,"count":2},{"monster":"cloudPuff","x1":1720,"x2":2100,"y":740,"count":2}]},"nimbusTown":{"width":2800,"height":1140,"platforms":[{"x":0,"y":980,"w":2800,"solid":true},{"x":1250,"y":860,"w":300}],"spawns":[]},"cloudGarden":{"width":3800,"height":1400,"platforms":[{"x":0,"y":1240,"w":3800,"solid":true},{"x":400,"y":1120,"w":380},{"x":900,"y":1000,"w":400},{"x":1450,"y":1110,"w":420},{"x":1950,"y":990,"w":420},{"x":2500,"y":1110,"w":420},{"x":3000,"y":1000,"w":400},{"x":1200,"y":860,"w":420},{"x":2250,"y":860,"w":440},{"x":1700,"y":740,"w":420},{"x":2600,"y":640,"w":400}],"spawns":[{"monster":"lunarPixie","x1":150,"x2":1300,"y":1240,"count":4},{"monster":"galeHarpy","x1":1300,"x2":2400,"y":1240,"count":3},{"monster":"cloudSentinel","x1":2400,"x2":3450,"y":1240,"count":3},{"monster":"lunarPixie","x1":420,"x2":760,"y":1120,"count":1},{"monster":"galeHarpy","x1":920,"x2":1280,"y":1000,"count":2},{"monster":"cloudSentinel","x1":1470,"x2":1850,"y":1110,"count":2},{"monster":"galeHarpy","x1":1970,"x2":2350,"y":990,"count":2},{"monster":"lunarPixie","x1":2520,"x2":2900,"y":1110,"count":2},{"monster":"cloudSentinel","x1":3020,"x2":3380,"y":1000,"count":2},{"monster":"galeHarpy","x1":1220,"x2":1600,"y":860,"count":2},{"monster":"cloudSentinel","x1":2270,"x2":2670,"y":860,"count":2},{"monster":"nimbusTitan","x1":1720,"x2":2100,"y":740,"count":1}]},"stormNest":{"width":2400,"height":1000,"platforms":[{"x":0,"y":860,"w":2400,"solid":true},{"x":520,"y":750,"w":320},{"x":1650,"y":750,"w":320},{"x":1020,"y":650,"w":400}],"spawns":[{"monster":"stormwing","x1":1000,"x2":2150,"y":860,"count":1}]},"toylandTown":{"width":2800,"height":1140,"platforms":[{"x":0,"y":980,"w":2800,"solid":true},{"x":1700,"y":860,"w":300}],"spawns":[]},"toyFactory":{"width":3800,"height":1400,"platforms":[{"x":0,"y":1240,"w":3800,"solid":true},{"x":400,"y":1120,"w":380},{"x":900,"y":1000,"w":400},{"x":1450,"y":1110,"w":420},{"x":1950,"y":990,"w":420},{"x":2500,"y":1110,"w":420},{"x":3000,"y":1000,"w":400},{"x":1200,"y":860,"w":420},{"x":2250,"y":860,"w":440},{"x":1700,"y":740,"w":420},{"x":2600,"y":640,"w":400}],"spawns":[{"monster":"teddyBrawler","x1":150,"x2":1300,"y":1240,"count":4},{"monster":"toySoldier","x1":1300,"x2":2400,"y":1240,"count":3},{"monster":"blockGolem","x1":2400,"x2":3450,"y":1240,"count":3},{"monster":"teddyBrawler","x1":420,"x2":760,"y":1120,"count":1},{"monster":"toySoldier","x1":920,"x2":1280,"y":1000,"count":2},{"monster":"blockGolem","x1":1470,"x2":1850,"y":1110,"count":2},{"monster":"toySoldier","x1":1970,"x2":2350,"y":990,"count":2},{"monster":"teddyBrawler","x1":2520,"x2":2900,"y":1110,"count":2},{"monster":"blockGolem","x1":3020,"x2":3380,"y":1000,"count":2},{"monster":"toySoldier","x1":1220,"x2":1600,"y":860,"count":2},{"monster":"blockGolem","x1":2270,"x2":2670,"y":860,"count":2},{"monster":"blockKing","x1":1720,"x2":2100,"y":740,"count":1},{"monster":"rubberDucky","x1":300,"x2":3500,"y":1240,"count":3}]},"clocktowerGears":{"width":3800,"height":1400,"platforms":[{"x":0,"y":1240,"w":3800,"solid":true},{"x":400,"y":1120,"w":380},{"x":900,"y":1000,"w":400},{"x":1450,"y":1110,"w":420},{"x":1950,"y":990,"w":420},{"x":2500,"y":1110,"w":420},{"x":3000,"y":1000,"w":400},{"x":1200,"y":860,"w":420},{"x":2250,"y":860,"w":440},{"x":1700,"y":740,"w":420},{"x":2600,"y":640,"w":400}],"spawns":[{"monster":"tickTock","x1":150,"x2":1300,"y":1240,"count":4},{"monster":"paperCrane","x1":1300,"x2":2400,"y":1240,"count":3},{"monster":"gearling","x1":2400,"x2":3450,"y":1240,"count":3},{"monster":"tickTock","x1":420,"x2":760,"y":1120,"count":1},{"monster":"paperCrane","x1":920,"x2":1280,"y":1000,"count":2},{"monster":"gearling","x1":1470,"x2":1850,"y":1110,"count":2},{"monster":"paperCrane","x1":1970,"x2":2350,"y":990,"count":2},{"monster":"tickTock","x1":2520,"x2":2900,"y":1110,"count":2},{"monster":"gearling","x1":3020,"x2":3380,"y":1000,"count":2},{"monster":"paperCrane","x1":1220,"x2":1600,"y":860,"count":2},{"monster":"gearling","x1":2270,"x2":2670,"y":860,"count":2},{"monster":"tickTock","x1":1720,"x2":2100,"y":740,"count":2}]},"clockworkSummit":{"width":2400,"height":1000,"platforms":[{"x":0,"y":860,"w":2400,"solid":true},{"x":520,"y":750,"w":320},{"x":1650,"y":750,"w":320},{"x":1020,"y":650,"w":400}],"spawns":[{"monster":"chronos","x1":1000,"x2":2150,"y":860,"count":1}]}},"monsters":{"blueBlob":{"id":"blueBlob","name":"Blue Blob","sprite":"blob","level":1,"hp":30,"exp":7,"damage":8,"defence":0,"avoid":1,"speed":55,"behaviour":"hop","hopPower":280,"hopDelay":0.45,"aggressive":false,"kbResist":0,"respawn":7,"w":44,"h":36,"colors":{"body":"#5bb8ff","dark":"#2d7fd6","light":"#d4efff","outline":"#1f5fa8","cheek":"#ff9ccf"},"drops":[{"gold":[4,9],"chance":0.9},{"item":"blobJelly","chance":0.5},{"item":"stolenTurnip","chance":0.45,"questOnly":true},{"item":"smallHp","chance":0.1},{"item":"smallMp","chance":0.06},{"item":"leatherCap","chance":0.02},{"item":"cottonShorts","chance":0.02},{"item":"workGloves","chance":0.02},{"item":"blobNightcap","chance":0.01},{"item":"blobMittens","chance":0.01},{"item":"blobCharm","chance":0.01},{"item":"tome_featherStep","chance":0.00075}]},"forestMushroom":{"id":"forestMushroom","name":"Forest Mushroom","sprite":"mushroom","level":4,"hp":85,"exp":17,"damage":15,"defence":3,"avoid":4,"speed":48,"behaviour":"walk","aggressive":false,"kbResist":0.25,"respawn":8,"w":42,"h":46,"colors":{"cap":"#e8543f","capDark":"#b8352a","spots":"#fff4e0","stem":"#fbe8cc","stemDark":"#dcc09a","outline":"#7a2a1e","feet":"#8a5a35","cheek":"#ff9c9c"},"drops":[{"gold":[12,26],"chance":0.9},{"item":"mushroomCap","chance":0.45},{"item":"glowingSpore","chance":0.06},{"item":"smallHp","chance":0.14},{"item":"smallMp","chance":0.08},{"item":"largeHp","chance":0.03},{"item":"cottonShirt","chance":0.02},{"item":"leatherShoes","chance":0.02},{"item":"bronzeSword","chance":0.02},{"item":"forestTunic","chance":0.004},{"item":"forestBoots","chance":0.004},{"item":"sporeRing","chance":0.02},{"item":"sproutBlade","chance":0.004},{"item":"sproutCrown","chance":0.0004},{"item":"tome_featherStep","chance":0.00075}]},"leafBug":{"id":"leafBug","name":"Leaf Bug","sprite":"leafBug","level":6,"hp":160,"exp":22,"damage":20,"defence":5,"avoid":6,"speed":62,"behaviour":"walk","aggressive":false,"kbResist":0.1,"respawn":8,"w":46,"h":30,"colors":{"shell":"#5fc35a","dark":"#3e9a46","light":"#b6f0a0","wing":"#9be583","face":"#2a4a1e","cheek":"#ff9ccf","light2":"#d4ffc4"},"drops":[{"gold":[18,34],"chance":0.9},{"item":"bugWing","chance":0.45},{"item":"smallHp","chance":0.12},{"item":"smallMp","chance":0.08},{"item":"workGloves","chance":0.02},{"item":"travellerPants","chance":0.02},{"item":"forestBoots","chance":0.004},{"item":"sporeRing","chance":0.02},{"item":"tome_featherStep","chance":0.00075}]},"angryAcorn":{"id":"angryAcorn","name":"Angry Acorn","sprite":"acorn","level":7,"hp":210,"exp":28,"damage":24,"defence":6,"avoid":8,"speed":70,"behaviour":"hop","hopPower":330,"hopDelay":0.35,"aggressive":true,"kbResist":0.15,"respawn":8,"w":36,"h":42,"colors":{"body":"#c98a4a","dark":"#8a5a35","cap":"#6b4428","capLight":"#9a6d45","light":"#f0c08a","cheek":"#ff8a7a"},"drops":[{"gold":[22,40],"chance":0.9},{"item":"acornCap","chance":0.5},{"item":"smallHp","chance":0.12},{"item":"largeHp","chance":0.03},{"item":"leatherGloves","chance":0.02},{"item":"paddedVest","chance":0.02},{"item":"ironSword","chance":0.02},{"item":"tome_arcaneMissile","chance":0.00075}]},"wildBoar":{"id":"wildBoar","name":"Wild Boar","sprite":"boar","level":12,"hp":700,"exp":32,"damage":42,"defence":12,"avoid":10,"speed":95,"behaviour":"walk","aggressive":true,"kbResist":0.35,"respawn":9,"w":66,"h":48,"colors":{"body":"#9a6438","dark":"#6b4428","light":"#c48a52","snout":"#ffb3a8","tusk":"#fffbe8","mane":"#5c3a20"},"drops":[{"gold":[45,80],"chance":0.9},{"item":"boarTusk","chance":0.45},{"item":"largeHp","chance":0.08},{"item":"largeMp","chance":0.05},{"item":"boarHideVest","chance":0.02},{"item":"quarryBoots","chance":0.02},{"item":"tome_arcaneMissile","chance":0.00075}]},"rockGolem":{"id":"rockGolem","name":"Rock Golem","sprite":"golem","level":15,"hp":1600,"exp":58,"damage":58,"defence":20,"avoid":6,"speed":32,"behaviour":"walk","aggressive":false,"kbResist":0.8,"respawn":11,"w":62,"h":76,"colors":{"rock":"#9aa1ad","dark":"#6b7080","light":"#c3c9d3","moss":"#6cc46a","eye":"#7fd6ff"},"drops":[{"gold":[80,140],"chance":0.92},{"item":"rockFragment","chance":0.5},{"item":"golemShard","chance":0.4,"questOnly":true},{"item":"largeHp","chance":0.1},{"item":"largeMp","chance":0.07},{"item":"stoneGauntlets","chance":0.01},{"item":"golemHelm","chance":0.004},{"item":"tome_arcaneMissile","chance":0.00075}]},"moonBat":{"id":"moonBat","name":"Moon Bat","sprite":"bat","level":18,"hp":1500,"exp":63,"damage":62,"defence":18,"avoid":18,"speed":85,"behaviour":"fly","flyHeight":30,"aggressive":true,"kbResist":0.3,"respawn":9,"w":50,"h":34,"colors":{"body":"#6a4fa8","dark":"#3d2a6b","light":"#a68cdc","wing":"#4a3580","eye":"#ffe066","cheek":"#ff9ccf"},"drops":[{"gold":[90,160],"chance":0.92},{"item":"batWing","chance":0.45},{"item":"largeMp","chance":0.1},{"item":"elixir","chance":0.03},{"item":"moonPendant","chance":0.004},{"item":"starBow","chance":0.004},{"item":"duskFang","chance":0.004},{"item":"tome_vitality","chance":0.00075}]},"forestSpirit":{"id":"forestSpirit","name":"Forest Spirit","sprite":"spirit","level":22,"hp":3000,"exp":107,"damage":80,"defence":26,"avoid":20,"speed":55,"behaviour":"fly","flyHeight":6,"aggressive":true,"kbResist":0.6,"respawn":12,"w":46,"h":58,"colors":{"core":"#e8fff8","glow":"#9ff0e0","dark":"#3fb8a8","leaf":"#7cd17a","eye":"#1d4a44"},"drops":[{"gold":[150,260],"chance":0.95},{"item":"spiritWisp","chance":0.4},{"item":"elixir","chance":0.06},{"item":"spiritCloak","chance":0.004},{"item":"nightBlade","chance":0.004},{"item":"moonlitStaff","chance":0.004},{"item":"crescentCrown","chance":0.0004},{"item":"spiritWisp","chance":0.25},{"item":"tome_featherStep","chance":0.00075}]},"lunarMatriarch":{"defence":28,"avoid":20,"kbResist":1,"aggressive":true,"respawn":60,"name":"Lunar Matriarch","sprite":"spirit","rank":"miniboss","scale":1.8,"level":23,"hp":59000,"exp":1788,"damage":124,"speed":50,"behaviour":"fly","flyHeight":10,"w":83,"h":104,"colors":{"core":"#fffbe8","glow":"#d8ccff","dark":"#7a5ab8","leaf":"#b48cff","eye":"#2a1a4a"},"attacks":[{"type":"volley","every":3.6,"windup":0.7,"count":3,"spread":0.28,"speed":360,"dmg":117,"color":"#d8ccff","size":12},{"type":"summon","every":9,"windup":1,"monster":"forestSpirit","count":1,"max":2}],"drops":[{"gold":[1500,2500],"chance":1},{"item":"spiritWisp","chance":1,"min":3,"max":6},{"item":"elixir","chance":1,"min":2,"max":4},{"item":"moonPendant","chance":0.2},{"item":"crescentCrown","chance":0.03},{"item":"nightBlade","chance":0.2},{"item":"starBow","chance":0.2},{"item":"moonlitStaff","chance":0.2},{"item":"duskFang","chance":0.2},{"item":"matriarchTear","chance":1},{"item":"tome_emberMeteor","chance":0.008},{"item":null,"chance":0.06}],"id":"lunarMatriarch"},"caveMushroom":{"defence":22,"avoid":14,"kbResist":0.3,"aggressive":false,"respawn":8,"name":"Amethyst Shroom","sprite":"mushroom","level":20,"hp":2400,"exp":83,"damage":70,"speed":50,"behaviour":"walk","w":42,"h":46,"colors":{"cap":"#7a5ab8","capDark":"#4a3580","spots":"#9ff0e0","stem":"#e8e0f4","stemDark":"#b8a8d6","outline":"#2a1a4a","feet":"#4a3a5a","cheek":"#ff9ccf"},"drops":[{"gold":[120,200],"chance":0.9},{"item":"crystalShard","chance":0.3},{"item":"largeHp","chance":0.1},{"item":"largeMp","chance":0.08},{"item":"elixir","chance":0.03},{"item":"crystalFang","chance":0.004},{"item":"geodeRing","chance":0.004},{"item":"tome_fortune","chance":0.00075}],"id":"caveMushroom"},"crystalBat":{"defence":22,"avoid":22,"kbResist":0.3,"aggressive":true,"respawn":9,"name":"Crystal Bat","sprite":"bat","level":22,"hp":2800,"exp":96,"damage":76,"speed":90,"behaviour":"fly","flyHeight":30,"w":50,"h":34,"colors":{"body":"#4fb8d6","dark":"#2a6f8a","light":"#a8e8ff","wing":"#3a8aa8","eye":"#ffffff","cheek":"#ff9ccf"},"drops":[{"gold":[130,210],"chance":0.9},{"item":"crystalShard","chance":0.35},{"item":"largeMp","chance":0.1},{"item":"elixir","chance":0.04},{"item":"crystalBow","chance":0.004},{"item":"crystalStaff","chance":0.004},{"item":"tome_emberMeteor","chance":0.00075}],"id":"crystalBat"},"crystalGolem":{"defence":30,"avoid":8,"kbResist":0.85,"aggressive":false,"respawn":11,"name":"Crystal Golem","sprite":"golem","level":24,"hp":5000,"exp":129,"damage":88,"speed":34,"behaviour":"walk","w":62,"h":76,"colors":{"rock":"#a8c4e0","dark":"#6a86a8","light":"#e0f0ff","moss":"#d68cff","eye":"#ff7ae0"},"drops":[{"gold":[160,260],"chance":0.92},{"item":"crystalShard","chance":0.5},{"item":"elixir","chance":0.06},{"item":"crystalBlade","chance":0.004},{"item":"geodeRing","chance":0.004},{"item":"tome_featherStep","chance":0.00075}],"id":"crystalGolem"},"gemGuardian":{"defence":34,"avoid":10,"kbResist":1,"aggressive":true,"respawn":60,"name":"Gem Guardian","sprite":"golem","rank":"miniboss","scale":1.8,"level":26,"hp":85000,"exp":2265,"damage":156,"speed":40,"behaviour":"walk","w":112,"h":137,"colors":{"rock":"#b48cff","dark":"#6a4fa8","light":"#e8dcff","moss":"#7fd6ff","eye":"#ffe066"},"attacks":[{"type":"slam","every":5,"windup":1,"range":300,"dmg":195,"color":"#d68cff"},{"type":"volley","every":4,"windup":0.7,"count":3,"spread":0.25,"speed":380,"dmg":143,"color":"#b48cff","size":12}],"drops":[{"gold":[2000,3500],"chance":1},{"item":"crystalShard","chance":1,"min":5,"max":8},{"item":"elixir","chance":1,"min":3,"max":5},{"item":"crystalBlade","chance":0.2},{"item":"crystalBow","chance":0.2},{"item":"crystalStaff","chance":0.2},{"item":"crystalFang","chance":0.2},{"item":"geodeRing","chance":0.2},{"item":"gemCore","chance":1},{"item":"tome_earthshaker","chance":0.008},{"item":"tome_featherStep","chance":0.008}],"id":"gemGuardian"},"nocturna":{"defence":36,"avoid":22,"kbResist":1,"aggressive":true,"respawn":120,"name":"Nocturna, the Bat Queen","sprite":"bat","rank":"boss","scale":2.7,"level":28,"hp":290000,"exp":5227,"damage":176,"speed":85,"behaviour":"fly","flyHeight":80,"w":135,"h":92,"colors":{"body":"#3d2a6b","dark":"#1d1438","light":"#8a6fd1","wing":"#2a1a4a","eye":"#ff4d5e","cheek":"#d68cff"},"attacks":[{"type":"volley","every":3.2,"windup":0.7,"count":5,"spread":0.2,"speed":430,"dmg":176,"color":"#d68cff","size":13},{"type":"rain","every":7,"windup":1,"count":7,"width":420,"dmg":189,"color":"#b48cff"},{"type":"summon","every":10,"windup":1,"monster":"crystalBat","count":2,"max":4}],"drops":[{"gold":[6000,9000],"chance":1},{"item":"batQueenTiara","chance":0.06},{"item":"geodeRing","chance":0.35},{"item":"crystalBlade","chance":0.35},{"item":"crystalBow","chance":0.35},{"item":"crystalStaff","chance":0.35},{"item":"crystalFang","chance":0.35},{"item":"megaHp","chance":1,"min":3,"max":5},{"item":"megaMp","chance":1,"min":3,"max":5},{"item":"queenFang","chance":1},{"item":"tome_vitality","chance":0.025}],"id":"nocturna"},"snowBlob":{"defence":32,"avoid":14,"kbResist":0.2,"aggressive":false,"respawn":8,"name":"Snow Blob","sprite":"blob","level":25,"hp":5200,"exp":146,"damage":95,"speed":60,"behaviour":"hop","hopPower":300,"hopDelay":0.5,"w":44,"h":36,"colors":{"body":"#eaf6ff","dark":"#a8c8e8","light":"#ffffff","outline":"#6a8ab0","cheek":"#ff9ccf"},"drops":[{"gold":[180,280],"chance":0.9},{"item":"largeHp","chance":0.1},{"item":"elixir","chance":0.06},{"item":"frostTreads","chance":0.02},{"item":"tome_earthshaker","chance":0.00075}],"id":"snowBlob"},"frostBoar":{"defence":36,"avoid":16,"kbResist":0.4,"aggressive":true,"respawn":9,"name":"Frost Boar","sprite":"boar","level":27,"hp":7000,"exp":165,"damage":110,"speed":105,"behaviour":"walk","w":66,"h":48,"colors":{"body":"#c8d8e8","dark":"#8aa0b8","light":"#f0f8ff","snout":"#ffc4d0","tusk":"#bfe8ff","mane":"#6a86a8"},"drops":[{"gold":[200,320],"chance":0.9},{"item":"frostPelt","chance":0.45},{"item":"megaHp","chance":0.03},{"item":"frostCoat","chance":0.02},{"item":"frostLeggings","chance":0.02},{"item":"tome_earthshaker","chance":0.00075}],"id":"frostBoar"},"iceSpirit":{"defence":38,"avoid":24,"kbResist":0.6,"aggressive":true,"respawn":10,"name":"Ice Spirit","sprite":"spirit","level":29,"hp":8200,"exp":187,"damage":118,"speed":55,"behaviour":"fly","flyHeight":6,"w":46,"h":58,"colors":{"core":"#ffffff","glow":"#bfe8ff","dark":"#5bb8ff","leaf":"#a8e8ff","eye":"#1d3a6b"},"drops":[{"gold":[220,340],"chance":0.92},{"item":"frostSigil","chance":0.35,"questOnly":true},{"item":"spiritWisp","chance":0.2},{"item":"megaMp","chance":0.04},{"item":"frostHood","chance":0.02},{"item":"frostMitts","chance":0.02},{"item":"tome_earthshaker","chance":0.00075}],"id":"iceSpirit"},"tuskhorn":{"defence":40,"avoid":14,"kbResist":1,"aggressive":true,"respawn":60,"name":"Tuskhorn the Frostboar","sprite":"boar","rank":"miniboss","scale":1.9,"level":30,"hp":350000,"exp":2988,"damage":210,"speed":80,"behaviour":"walk","w":125,"h":91,"colors":{"body":"#8aa0b8","dark":"#4a5a70","light":"#c8d8e8","snout":"#ff9cb0","tusk":"#ffffff","mane":"#2d3a50"},"attacks":[{"type":"charge","every":5,"windup":0.9,"speed":560,"time":1.1,"dmg":245},{"type":"slam","every":4.5,"windup":1,"range":290,"dmg":224,"color":"#bfe8ff"}],"drops":[{"gold":[3000,5000],"chance":1},{"item":"frostPelt","chance":1,"min":5,"max":8},{"item":"tuskhornHelm","chance":0.2},{"item":"megaHp","chance":1,"min":3,"max":5},{"item":"geodeRing","chance":0.2},{"item":"sealOfMastery","chance":0.2},{"item":"tuskhornTusk","chance":1},{"item":"tome_earthshaker","chance":0.008},{"item":"tome_arcaneMissile","chance":0.008}],"id":"tuskhorn"},"trialGuardian":{"defence":38,"avoid":18,"kbResist":1,"aggressive":true,"respawn":90,"name":"The Trial Guardian","sprite":"spirit","rank":"boss","scale":2.4,"level":30,"hp":630000,"exp":5976,"damage":224,"speed":45,"behaviour":"fly","flyHeight":20,"w":110,"h":139,"colors":{"core":"#fffbe0","glow":"#ffe066","dark":"#d4a017","leaf":"#ffb347","eye":"#5c3a00"},"attacks":[{"type":"volley","every":3.4,"windup":0.7,"count":5,"spread":0.22,"speed":400,"dmg":208,"color":"#ffe066","size":13},{"type":"slam","every":5,"windup":1,"range":340,"dmg":240,"color":"#ffd34d"},{"type":"rain","every":7,"windup":1,"count":6,"width":380,"dmg":224,"color":"#fff3a0"}],"drops":[{"gold":[4000,6000],"chance":1},{"item":"megaHp","chance":1,"min":3,"max":5},{"item":"megaMp","chance":1,"min":3,"max":5},{"item":"elixir","chance":1,"min":3,"max":5},{"item":"sealOfMastery","chance":0.35},{"item":"tome_fortune","chance":0.025},{"item":null,"chance":0.12}],"id":"trialGuardian"},"magmaMushroom":{"defence":42,"avoid":16,"kbResist":0.3,"aggressive":false,"respawn":8,"name":"Magma Shroom","sprite":"mushroom","level":31,"hp":10500,"exp":215,"damage":128,"speed":52,"behaviour":"walk","w":42,"h":46,"colors":{"cap":"#ff5a2b","capDark":"#b8301a","spots":"#ffd36b","stem":"#e8c8a8","stemDark":"#b8906a","outline":"#3a1a0e","feet":"#3a2418","cheek":"#ff8a5a"},"drops":[{"gold":[260,380],"chance":0.9},{"item":"emberCore","chance":0.3},{"item":"megaHp","chance":0.04},{"item":"emberPlate","chance":0.004},{"item":"tome_arcaneMissile","chance":0.00075}],"id":"magmaMushroom"},"emberBat":{"defence":42,"avoid":26,"kbResist":0.3,"aggressive":true,"respawn":9,"name":"Ember Bat","sprite":"bat","level":33,"hp":11500,"exp":234,"damage":136,"speed":95,"behaviour":"fly","flyHeight":30,"w":50,"h":34,"colors":{"body":"#d6452b","dark":"#8a1e12","light":"#ff9a6b","wing":"#6b1a10","eye":"#ffe066","cheek":"#ffb36b"},"drops":[{"gold":[280,400],"chance":0.9},{"item":"emberCore","chance":0.3},{"item":"megaMp","chance":0.05},{"item":"moltenFang","chance":0.0015},{"item":"tome_earthshaker","chance":0.00075}],"id":"emberBat"},"lavaGolem":{"defence":50,"avoid":10,"kbResist":0.85,"aggressive":false,"respawn":11,"name":"Lava Golem","sprite":"golem","level":35,"hp":17000,"exp":270,"damage":150,"speed":34,"behaviour":"walk","w":62,"h":76,"colors":{"rock":"#5a4a4a","dark":"#2e2424","light":"#8a7070","moss":"#ff6a2b","eye":"#ffd36b"},"drops":[{"gold":[320,460],"chance":0.92},{"item":"emberCore","chance":0.5},{"item":"emberPlate","chance":0.004},{"item":"moltenBrand","chance":0.0015},{"item":"tome_vitality","chance":0.00075}],"id":"lavaGolem"},"cinderImp":{"defence":46,"avoid":28,"kbResist":0.2,"aggressive":true,"respawn":9,"name":"Cinder Imp","sprite":"acorn","level":37,"hp":15500,"exp":286,"damage":158,"speed":85,"behaviour":"hop","hopPower":360,"hopDelay":0.3,"w":36,"h":42,"colors":{"body":"#c0402a","dark":"#7a2418","cap":"#2e2424","capLight":"#5a4a4a","light":"#ff8a5a","cheek":"#ffd36b"},"drops":[{"gold":[300,440],"chance":0.9},{"item":"emberCore","chance":0.35},{"item":"megaHp","chance":0.06},{"item":"moltenLongbow","chance":0.0015},{"item":"moltenScepter","chance":0.0015},{"item":"tome_emberMeteor","chance":0.00075}],"id":"cinderImp"},"cinderKing":{"defence":50,"avoid":16,"kbResist":1,"aggressive":true,"respawn":60,"name":"The Cinder King","sprite":"mushroom","rank":"miniboss","scale":2.3,"level":36,"hp":1050000,"exp":4259,"damage":315,"speed":45,"behaviour":"walk","w":96,"h":106,"colors":{"cap":"#ffb020","capDark":"#d6452b","spots":"#fff3a0","stem":"#f0d0b0","stemDark":"#c09070","outline":"#3a1a0e","feet":"#3a2418","cheek":"#ff8a5a"},"attacks":[{"type":"slam","every":4.5,"windup":1,"range":320,"dmg":342,"color":"#ff7a2b"},{"type":"volley","every":3.6,"windup":0.6,"count":4,"spread":0.22,"speed":420,"dmg":288,"color":"#ff8a3c","size":13},{"type":"summon","every":10,"windup":1,"monster":"magmaMushroom","count":2,"max":4}],"drops":[{"gold":[8000,12000],"chance":1},{"item":"cinderCrown","chance":0.03},{"item":"emberCore","chance":1,"min":6,"max":10},{"item":"moltenBrand","chance":0.08},{"item":"moltenLongbow","chance":0.08},{"item":"moltenScepter","chance":0.08},{"item":"moltenFang","chance":0.08},{"item":"megaHp","chance":1,"min":4,"max":6},{"item":"cinderHeartstone","chance":1},{"item":"tome_stoneSkin","chance":0.008},{"item":"tome_arcaneMissile","chance":0.008}],"id":"cinderKing"},"ignis":{"defence":58,"avoid":12,"kbResist":1,"aggressive":true,"respawn":150,"name":"Ignis, the Molten Colossus","sprite":"golem","rank":"boss","scale":3,"level":40,"hp":4000000,"exp":10464,"damage":380,"speed":38,"behaviour":"walk","w":186,"h":228,"colors":{"rock":"#3a2e2e","dark":"#1a1212","light":"#6a5050","moss":"#ff7a2b","eye":"#ffef7a"},"attacks":[{"type":"slam","every":5,"windup":1.1,"range":430,"dmg":437,"color":"#ff5a2b"},{"type":"rain","every":6.5,"windup":1,"count":9,"width":520,"dmg":399,"color":"#ff8a3c"},{"type":"volley","every":3.6,"windup":0.7,"count":6,"spread":0.18,"speed":440,"dmg":361,"color":"#ffb347","size":15},{"type":"summon","every":14,"windup":1.2,"monster":"lavaGolem","count":1,"max":2}],"drops":[{"gold":[20000,30000],"chance":1},{"item":"colossusHeart","chance":0.06},{"item":"cinderCrown","chance":0.06},{"item":"moltenBrand","chance":0.15},{"item":"moltenLongbow","chance":0.15},{"item":"moltenScepter","chance":0.15},{"item":"moltenFang","chance":0.15},{"item":"megaHp","chance":1,"min":5,"max":8},{"item":"megaMp","chance":1,"min":5,"max":8},{"item":"ignisCore","chance":1},{"item":"tome_earthshaker","chance":0.025},{"item":"tome_fortune","chance":0.025}],"id":"ignis"},"cloudPuff":{"defence":50,"avoid":20,"kbResist":0.3,"aggressive":false,"respawn":9,"level":40,"hp":16700,"exp":320,"damage":173,"speed":62,"name":"Cloud Puff","sprite":"blob","behaviour":"hop","hopPower":320,"hopDelay":0.5,"w":46,"h":38,"colors":{"body":"#ffffff","dark":"#c8dcf0","light":"#ffffff","outline":"#8aa8c8","cheek":"#ffb0d0"},"drops":[{"gold":[360,520],"chance":0.9},{"item":"cloudFluff","chance":0.4},{"item":"megaHp","chance":0.06},{"item":"ultraHp","chance":0.02},{"item":"pixieCharm","chance":0.004},{"item":"tome_earthshaker","chance":0.00075}],"id":"cloudPuff"},"starPixie":{"defence":52,"avoid":26,"kbResist":0.5,"aggressive":true,"respawn":9,"level":42,"hp":20500,"exp":351,"damage":183,"speed":58,"name":"Star Pixie","sprite":"spirit","behaviour":"fly","flyHeight":8,"w":46,"h":58,"colors":{"core":"#ffffff","glow":"#fff3a0","dark":"#ffb020","leaf":"#ffe066","eye":"#5a3a00"},"drops":[{"gold":[378,546],"chance":0.9},{"item":"starDust","chance":0.35},{"item":"megaMp","chance":0.06},{"item":"starfallRod","chance":0.004},{"item":"starfallKnife","chance":0.004},{"item":"tome_fortune","chance":0.00075}],"id":"starPixie"},"skyRam":{"defence":53,"avoid":20,"kbResist":0.4,"aggressive":true,"respawn":9,"level":43,"hp":23700,"exp":369,"damage":188,"speed":105,"name":"Sky Ram","sprite":"boar","behaviour":"walk","w":66,"h":48,"colors":{"body":"#fffaf0","dark":"#d8c8b0","light":"#ffffff","snout":"#ffc4d0","tusk":"#ffd34d","mane":"#f0e4d0"},"drops":[{"gold":[387,559],"chance":0.9},{"item":"cloudFluff","chance":0.5},{"item":"megaHp","chance":0.06},{"item":"starfallSabre","chance":0.004},{"item":"pixieCharm","chance":0.004},{"item":"tome_emberMeteor","chance":0.00075}],"id":"skyRam"},"lunarPixie":{"defence":56,"avoid":28,"kbResist":0.5,"aggressive":true,"respawn":9,"level":45,"hp":23600,"exp":403,"damage":198,"speed":58,"name":"Lunar Pixie","sprite":"spirit","behaviour":"fly","flyHeight":8,"w":46,"h":58,"colors":{"core":"#ffffff","glow":"#d8ccff","dark":"#7a5ab8","leaf":"#b48cff","eye":"#2a1a4a"},"drops":[{"gold":[405,585],"chance":0.9},{"item":"starDust","chance":0.35},{"item":"ultraMp","chance":0.03},{"item":"starfallRod","chance":0.004},{"item":"starfallBow","chance":0.004},{"item":"tome_emberMeteor","chance":0.00075}],"id":"lunarPixie"},"galeHarpy":{"defence":57,"avoid":30,"kbResist":0.3,"aggressive":true,"respawn":9,"level":46,"hp":24600,"exp":420,"damage":203,"speed":100,"name":"Gale Harpy","sprite":"bird","behaviour":"fly","flyHeight":34,"w":56,"h":44,"colors":{"body":"#7fb8ff","dark":"#3a6fd1","light":"#d4ecff","wing":"#5b8bd6","beak":"#ffd34d","eye":"#1d2440","crest":"#ffffff"},"drops":[{"gold":[414,598],"chance":0.9},{"item":"harpyFeather","chance":0.35},{"item":"ultraHp","chance":0.03},{"item":"starfallBow","chance":0.004},{"item":"starfallKnife","chance":0.004},{"item":"tome_arcaneMissile","chance":0.00075}],"id":"galeHarpy"},"cloudSentinel":{"defence":59,"avoid":10,"kbResist":0.85,"aggressive":false,"respawn":11,"level":48,"hp":33200,"exp":457,"damage":213,"speed":34,"name":"Cloud Sentinel","sprite":"golem","behaviour":"walk","w":62,"h":76,"colors":{"rock":"#f4f8ff","dark":"#a8bcd8","light":"#ffffff","moss":"#ffd34d","eye":"#3a8fd6"},"drops":[{"gold":[432,624],"chance":0.9},{"item":"cloudFluff","chance":0.5},{"item":"starDust","chance":0.2},{"item":"ultraHp","chance":0.05},{"item":"starfallSabre","chance":0.004},{"item":"cumulusMantle","chance":0.004},{"item":"tome_fortune","chance":0.00075}],"id":"cloudSentinel"},"teddyBrawler":{"defence":62,"avoid":20,"kbResist":0.3,"aggressive":false,"respawn":9,"level":50,"hp":28600,"exp":495,"damage":223,"speed":70,"name":"Teddy Brawler","sprite":"teddy","behaviour":"walk","w":44,"h":56,"colors":{"fur":"#c98a4a","dark":"#8a5a35","light":"#f4d8b0","bow":"#ff5d5d","eye":"#2a1a10","patch":"#7cd17a"},"drops":[{"gold":[450,650],"chance":0.9},{"item":"cottonStuffing","chance":0.45},{"item":"ultraHp","chance":0.04},{"item":"musicBoxPendant","chance":0.004},{"item":"windupBoots","chance":0.004},{"item":"tome_fortune","chance":0.00075}],"id":"teddyBrawler"},"toySoldier":{"defence":64,"avoid":22,"kbResist":0.3,"aggressive":true,"respawn":9,"level":52,"hp":30600,"exp":535,"damage":233,"speed":80,"name":"Toy Soldier","sprite":"toySoldier","behaviour":"walk","w":34,"h":70,"colors":{"coat":"#e8343a","trim":"#ffd34d","pants":"#2d4a8a","hat":"#1d1d2a","skin":"#ffd8b8","plume":"#ffffff"},"drops":[{"gold":[468,676],"chance":0.9},{"item":"toyGear","chance":0.35},{"item":"springCoil","chance":0.25},{"item":"ultraMp","chance":0.04},{"item":"cogBlade","chance":0.004},{"item":"tickDagger","chance":0.004},{"item":"tome_earthshaker","chance":0.00075}],"id":"toySoldier"},"blockGolem":{"defence":66,"avoid":10,"kbResist":0.85,"aggressive":false,"respawn":11,"level":54,"hp":40800,"exp":576,"damage":243,"speed":34,"name":"Block Golem","sprite":"golem","behaviour":"walk","w":62,"h":76,"colors":{"rock":"#4f8aff","dark":"#2d4a8a","light":"#a8c8ff","moss":"#ffd34d","eye":"#ff5d5d"},"drops":[{"gold":[486,702],"chance":0.9},{"item":"toyGear","chance":0.5},{"item":"ultraHp","chance":0.05},{"item":"cogStaff","chance":0.004},{"item":"springBow","chance":0.004},{"item":"tome_battleHymn","chance":0.00075}],"id":"blockGolem"},"tickTock":{"defence":69,"avoid":20,"kbResist":0.5,"aggressive":true,"respawn":9,"level":56,"hp":34600,"exp":618,"damage":253,"speed":66,"name":"Tick-Tock","sprite":"clockwork","behaviour":"walk","w":50,"h":62,"colors":{"case":"#c9a24a","rim":"#8a6a1a","face":"#fffaf0","hand":"#2b2b38","gear":"#e0c070","eye":"#2b2b38"},"drops":[{"gold":[504,728],"chance":0.9},{"item":"toyGear","chance":0.45},{"item":"springCoil","chance":0.3},{"item":"ultraHp","chance":0.05},{"item":"cogBlade","chance":0.004},{"item":"cogStaff","chance":0.004},{"item":"tome_stoneSkin","chance":0.00075}],"id":"tickTock"},"paperCrane":{"defence":70,"avoid":32,"kbResist":0.3,"aggressive":true,"respawn":9,"level":57,"hp":35700,"exp":640,"damage":258,"speed":105,"name":"Paper Crane","sprite":"bird","behaviour":"fly","flyHeight":30,"w":56,"h":44,"colors":{"body":"#ffffff","dark":"#d8dce8","light":"#ffffff","wing":"#f4f4fa","beak":"#ff5d5d","eye":"#2b2b38","crest":"#ff5d5d"},"drops":[{"gold":[513,741],"chance":0.9},{"item":"springCoil","chance":0.3},{"item":"ultraMp","chance":0.05},{"item":"springBow","chance":0.004},{"item":"tickDagger","chance":0.004},{"item":"tome_emberMeteor","chance":0.00075}],"id":"paperCrane"},"gearling":{"defence":71,"avoid":28,"kbResist":0.3,"aggressive":true,"respawn":9,"level":58,"hp":36700,"exp":663,"damage":263,"speed":85,"name":"Gearling","sprite":"acorn","behaviour":"hop","hopPower":360,"hopDelay":0.3,"w":36,"h":42,"colors":{"body":"#e0c070","dark":"#8a6a1a","cap":"#5a3a1a","capLight":"#8a6a3a","light":"#fff3a0","cheek":"#ff9a6b"},"drops":[{"gold":[522,754],"chance":0.9},{"item":"toyGear","chance":0.5},{"item":"springCoil","chance":0.3},{"item":"ultraHp","chance":0.06},{"item":"musicBoxPendant","chance":0.004},{"item":"tome_emberMeteor","chance":0.00075}],"id":"gearling"},"nimbusTitan":{"defence":58,"avoid":12,"kbResist":1,"aggressive":true,"respawn":60,"name":"The Nimbus Titan","sprite":"golem","rank":"miniboss","scale":2,"level":47,"hp":1500000,"damage":360,"speed":40,"behaviour":"walk","w":124,"h":152,"colors":{"rock":"#e8f0ff","dark":"#8aa0c8","light":"#ffffff","moss":"#9fd8ff","eye":"#ffd34d"},"attacks":[{"type":"slam","every":4.6,"windup":1,"range":330,"dmg":400,"color":"#9fd8ff"},{"type":"volley","every":3.8,"windup":0.7,"count":4,"spread":0.22,"speed":420,"dmg":340,"color":"#ffffff","size":14},{"type":"summon","every":11,"windup":1,"monster":"lunarPixie","count":2,"max":4}],"drops":[{"gold":[14000,20000],"chance":1},{"item":"cloudFluff","chance":1,"min":6,"max":10},{"item":"ultraHp","chance":1,"min":3,"max":5},{"item":"cumulusMantle","chance":0.2},{"item":"pixieCharm","chance":0.2},{"item":"starfallSabre","chance":0.2},{"item":"starfallBow","chance":0.2},{"item":"starfallRod","chance":0.2},{"item":"starfallKnife","chance":0.2},{"item":"titanCore","chance":1},{"item":"tome_stoneSkin","chance":0.008},{"item":"tome_fortune","chance":0.008}],"id":"nimbusTitan","exp":7174},"stormwing":{"defence":62,"avoid":24,"kbResist":1,"aggressive":true,"respawn":150,"name":"Stormwing, the Thunderbird","sprite":"bird","rank":"boss","scale":2.9,"level":50,"hp":3200000,"damage":420,"speed":85,"behaviour":"fly","flyHeight":90,"w":162,"h":128,"colors":{"body":"#3a4f8a","dark":"#1d2440","light":"#9fb8ff","wing":"#2d3a6b","beak":"#ffd34d","eye":"#fff36b","crest":"#fff36b"},"attacks":[{"type":"volley","every":3.2,"windup":0.7,"count":6,"spread":0.18,"speed":460,"dmg":420,"color":"#9fd8ff","size":14},{"type":"rain","every":6.5,"windup":1,"count":9,"width":520,"dmg":470,"color":"#fff36b"},{"type":"summon","every":12,"windup":1,"monster":"galeHarpy","count":2,"max":4}],"drops":[{"gold":[30000,45000],"chance":1},{"item":"thunderCrest","chance":0.15},{"item":"tempestBlade","chance":0.15},{"item":"tempestBow","chance":0.15},{"item":"tempestStaff","chance":0.15},{"item":"tempestFang","chance":0.15},{"item":"harpyFeather","chance":1,"min":6,"max":10},{"item":"ultraHp","chance":1,"min":5,"max":8},{"item":"ultraMp","chance":1,"min":5,"max":8},{"item":"stormFeather","chance":1},{"item":"tome_vitality","chance":0.025},{"item":"tome_featherStep","chance":0.025}],"id":"stormwing","exp":16200},"blockKing":{"defence":66,"avoid":12,"kbResist":1,"aggressive":true,"respawn":60,"name":"The Block King","sprite":"golem","rank":"miniboss","scale":2.2,"level":54,"hp":2400000,"damage":470,"speed":42,"behaviour":"walk","w":136,"h":167,"colors":{"rock":"#ff5d5d","dark":"#b8301a","light":"#ffb0a0","moss":"#ffd34d","eye":"#3a6fd1"},"attacks":[{"type":"slam","every":4.4,"windup":1,"range":360,"dmg":520,"color":"#ffd34d"},{"type":"volley","every":3.6,"windup":0.7,"count":5,"spread":0.22,"speed":420,"dmg":440,"color":"#4f8aff","size":16},{"type":"summon","every":11,"windup":1,"monster":"toySoldier","count":2,"max":4}],"drops":[{"gold":[22000,30000],"chance":1},{"item":"blockCrown","chance":0.08},{"item":"toyGear","chance":1,"min":8,"max":12},{"item":"ultraHp","chance":1,"min":4,"max":6},{"item":"cogBlade","chance":0.2},{"item":"springBow","chance":0.2},{"item":"cogStaff","chance":0.2},{"item":"tickDagger","chance":0.2},{"item":"windupBoots","chance":0.2},{"item":"kingsBlock","chance":1},{"item":"tome_vitality","chance":0.008},{"item":null,"chance":0.06}],"id":"blockKing","exp":9422},"chronos":{"defence":74,"avoid":14,"kbResist":1,"aggressive":true,"respawn":180,"name":"Chronos, the Clockwork Tyrant","sprite":"clockwork","rank":"boss","scale":3.2,"level":60,"hp":9000000,"damage":540,"speed":40,"behaviour":"walk","w":160,"h":198,"colors":{"case":"#3a2a6b","rim":"#ffd34d","face":"#fff6dc","hand":"#b8301a","gear":"#ffd34d","eye":"#ff3d6e"},"attacks":[{"type":"slam","every":5,"windup":1.1,"range":460,"dmg":600,"color":"#ffd34d"},{"type":"rain","every":6.5,"windup":1,"count":11,"width":560,"dmg":560,"color":"#e0c070"},{"type":"volley","every":3.4,"windup":0.7,"count":7,"spread":0.17,"speed":460,"dmg":520,"color":"#ff9ccf","size":15},{"type":"summon","every":14,"windup":1.2,"monster":"tickTock","count":2,"max":3}],"drops":[{"gold":[60000,90000],"chance":1},{"item":"chronosHeart","chance":0.06},{"item":"blockCrown","chance":0.15},{"item":"thunderCrest","chance":0.15},{"item":"cogBlade","chance":0.35},{"item":"springBow","chance":0.35},{"item":"cogStaff","chance":0.35},{"item":"tickDagger","chance":0.35},{"item":"ultraHp","chance":1,"min":8,"max":12},{"item":"ultraMp","chance":1,"min":8,"max":12},{"item":"chronoCore","chance":1},{"item":"tome_featherStep","chance":0.025}],"id":"chronos","exp":23184},"puddleDuck":{"id":"puddleDuck","name":"Puddle Duck","sprite":"duck","level":2,"hp":42,"exp":10,"damage":7,"defence":0,"avoid":2,"speed":70,"behaviour":"walk","aggressive":false,"kbResist":0,"respawn":8,"w":40,"h":40,"colors":{"body":"#e8dcc0","head":"#3fae6a","ring":"#ffffff","wing":"#8a7a5a","beak":"#ffc23d","light":"#fff8e8"},"drops":[{"gold":[5,11],"chance":0.9},{"item":"duckFeather","chance":0.55},{"item":"smallHp","chance":0.08},{"item":"tome_quackAttack","chance":0.0015}]},"rubberDucky":{"level":51,"hp":25200,"exp":515,"damage":228,"defence":63,"avoid":20,"kbResist":0.3,"aggressive":false,"respawn":9,"speed":70,"name":"Rubber Ducky","sprite":"duck","behaviour":"hop","hopPower":360,"hopDelay":0.55,"w":52,"h":52,"duckScale":1.35,"colors":{"body":"#ffd84d","head":"#ffd84d","wing":"#ffc21a","beak":"#ff7a1f","light":"#fffbe0","outline":"#c98a00"},"drops":[{"gold":[459,663],"chance":0.9},{"item":"squeakyDuck","chance":0.35},{"item":"ultraHp","chance":0.05},{"item":"tome_quackAttack","chance":0.003}],"id":"rubberDucky"},"goldenBlob":{"id":"goldenBlob","name":"Golden Blob","sprite":"blob","level":10,"hp":500,"exp":100,"damage":10,"defence":0,"avoid":5,"speed":120,"behaviour":"hop","hopPower":300,"hopDelay":0.25,"aggressive":false,"kbResist":0.5,"respawn":9999,"w":46,"h":38,"colors":{"body":"#ffd84d","dark":"#e0a800","light":"#fff6c0","outline":"#a87800","cheek":"#ff9ccf"},"drops":[{"gold":[300,450],"chance":1},{"item":"elixir","chance":0.5},{"item":"tome_arcaneMissile","chance":0.045}]}}};
const MONSTERS = DATA.monsters, MAPS = DATA.maps;
Object.assign(MAPS, {"masteryTrial":{"id":"masteryTrial","name":"Hollow of Resolve","levelRange":"Trial / Lv. 60","width":2500,"height":1160,"safe":false,"spawn":{"x":170,"y":1010},"platforms":[{"x":0,"y":1010,"w":2500,"solid":true},{"x":260,"w":600,"y":885},{"x":535,"w":600,"y":760},{"x":810,"w":600,"y":635},{"x":1085,"w":600,"y":510},{"x":1360,"w":600,"y":385},{"x":1635,"w":600,"y":260}],"ladders":[{"x":330,"top":885,"bottom":1010},{"x":605,"top":760,"bottom":885},{"x":880,"top":635,"bottom":760},{"x":1155,"top":510,"bottom":635},{"x":1430,"top":385,"bottom":510},{"x":1705,"top":260,"bottom":385}],"spawns":[{"monster":"rootSentinel","x1":690,"x2":2250,"y":1010,"count":1}]},"lanternbough":{"id":"lanternbough","name":"Lanternbough","levelRange":"Safe town / Lv. 60+","width":2550,"height":1380,"safe":true,"spawn":{"x":170,"y":1230},"platforms":[{"x":0,"y":1230,"w":2550,"solid":true},{"x":260,"w":600,"y":1105},{"x":535,"w":600,"y":980},{"x":810,"w":600,"y":855},{"x":1085,"w":600,"y":730},{"x":1360,"w":600,"y":605},{"x":1635,"w":600,"y":480}],"ladders":[{"x":330,"top":1105,"bottom":1230},{"x":605,"top":980,"bottom":1105},{"x":880,"top":855,"bottom":980},{"x":1155,"top":730,"bottom":855},{"x":1430,"top":605,"bottom":730},{"x":1705,"top":480,"bottom":605}],"spawns":[]},"dewveil":{"id":"dewveil","name":"Dewveil Terraces","levelRange":"Lv. 60–69","width":2650,"height":1380,"safe":false,"spawn":{"x":170,"y":1230},"platforms":[{"x":0,"y":1230,"w":2650,"solid":true},{"x":260,"w":600,"y":1105},{"x":535,"w":600,"y":980},{"x":810,"w":600,"y":855},{"x":1085,"w":600,"y":730},{"x":1360,"w":600,"y":605},{"x":1635,"w":600,"y":480}],"ladders":[{"x":330,"top":1105,"bottom":1230},{"x":605,"top":980,"bottom":1105},{"x":880,"top":855,"bottom":980},{"x":1155,"top":730,"bottom":855},{"x":1430,"top":605,"bottom":730},{"x":1705,"top":480,"bottom":605}],"spawns":[{"monster":"dewWisp","x1":350,"x2":2450,"y":1230,"count":8},{"monster":"dewWisp","x1":320,"x2":780,"y":1105,"count":3},{"monster":"dewWisp","x1":595,"x2":1055,"y":980,"count":3},{"monster":"dewWisp","x1":870,"x2":1330,"y":855,"count":3},{"monster":"dewWisp","x1":1145,"x2":1605,"y":730,"count":3},{"monster":"dewWisp","x1":1420,"x2":1880,"y":605,"count":3},{"monster":"dewWisp","x1":1695,"x2":2155,"y":480,"count":3}]},"starleaf":{"id":"starleaf","name":"Starleaf Crown","levelRange":"Lv. 70–80","width":2650,"height":1380,"safe":false,"spawn":{"x":170,"y":1230},"platforms":[{"x":0,"y":1230,"w":2650,"solid":true},{"x":260,"w":600,"y":1105},{"x":535,"w":600,"y":980},{"x":810,"w":600,"y":855},{"x":1085,"w":600,"y":730},{"x":1360,"w":600,"y":605},{"x":1635,"w":600,"y":480}],"ladders":[{"x":330,"top":1105,"bottom":1230},{"x":605,"top":980,"bottom":1105},{"x":880,"top":855,"bottom":980},{"x":1155,"top":730,"bottom":855},{"x":1430,"top":605,"bottom":730},{"x":1705,"top":480,"bottom":605}],"spawns":[{"monster":"crownMoth","x1":350,"x2":2450,"y":1230,"count":7},{"monster":"crownMoth","x1":320,"x2":780,"y":1105,"count":3},{"monster":"crownMoth","x1":595,"x2":1055,"y":980,"count":3},{"monster":"crownMoth","x1":870,"x2":1330,"y":855,"count":3},{"monster":"crownMoth","x1":1145,"x2":1605,"y":730,"count":3},{"monster":"crownMoth","x1":1420,"x2":1880,"y":605,"count":3},{"monster":"crownMoth","x1":1695,"x2":2155,"y":480,"count":3},{"monster":"crownKeeper","x1":1750,"x2":2160,"y":480,"count":1}]}});
for (const [id, {base, ...stats}] of Object.entries({"rootSentinel":{"base":"trialGuardian","name":"Root Sentinel","level":60,"hp":480000,"exp":18000,"damage":340,"defence":62,"avoid":12,"respawn":30,"drops":[]},"dewWisp":{"base":"starPixie","name":"Dew Wisp","level":63,"hp":48000,"exp":4900,"damage":290,"defence":58,"avoid":11,"drops":[{"item":"lanternResin","chance":0.75},{"gold":[950,1400],"chance":1}]},"crownMoth":{"base":"paperCrane","name":"Crown Moth","level":73,"hp":104000,"exp":9400,"damage":390,"defence":70,"avoid":13,"drops":[{"item":"starleafSilk","chance":0.75},{"gold":[1600,2200],"chance":1}]},"crownKeeper":{"base":"trialGuardian","name":"Crown Keeper","level":78,"hp":2100000,"exp":130000,"damage":545,"defence":82,"avoid":16,"respawn":95,"drops":[{"item":"crownAmber","chance":1},{"item":"starleafSilk","chance":1,"min":5,"max":8},{"gold":[27000,42000],"chance":1}]}})) {
  if (!MONSTERS[base]) throw new Error("Missing mastery monster base: " + base);
  MONSTERS[id] = {...MONSTERS[base], ...stats, id};
}
const MASTERY_MAP_ACCESS = {masteryTrial:1,lanternbough:2,dewveil:2,starleaf:3};
const PHYS={gravity:1900,maxFall:950};
const rand=(a,b)=>a+Math.random()*(b-a), clamp=(v,a,b)=>Math.max(a,Math.min(b,v)), approach=(v,t,s)=>v<t?Math.min(v+s,t):Math.max(v-s,t);
const boxOverlap=(a,b)=>a.x1<b.x2&&a.x2>b.x1&&a.y1<b.y2&&a.y2>b.y1;
const playerBox=p=>({x1:p.x-13,x2:p.x+13,y1:p.y-60,y2:p.y});
const GameAudio={play(){}}; const addLog=()=>{},spawnDust=()=>{},spawnSparkles=()=>{},spawnText=()=>{},addShake=()=>{};
const worlds=new Map(); let game, active=[], nextMob=1;
const mapPlayers=id=>[...players.values()].filter(p=>p.st.map===id);
function mapBroadcast(id,msg){for(const ws of wss.clients){const p=players.get(ws.id);if(ws.authed&&p&&p.st.map===id)send(ws,msg);}}
function targetFor(m){const forced=m.tauntUntil>game.time&&active.find(q=>q.id===m.tauntBy);if(forced)return forced;let best=null,dist=Infinity;for(const p of active){const d=Math.hypot(p.x-m.x,(p.y-m.y)*1.3);const score=d*(m.lastAttacker===p.id&&game.time-(m.lastHit||-99)<8?0.7:1);if(score<dist){best=p;dist=score;}}return best;}
function hurt(p,damage,x){if(!p||p.invuln>0||p.ghost>0)return false;const real=players.get(p.id);if(!real)return false;real.hitUntil=Date.now()+1500;cancelRescue(real,true);p.invuln=1.5;const ws=real.socket;send(ws,{t:'enemyHit',map:game.id,damage,x});return true;}
function hurtPlayer(d,x){hurt(game.player,d,x);}
function touch(m){if(m.dead||m.spawnTimer>0)return;const b=monsterBox(m);b.x1+=6;b.x2-=6;b.y1+=6;for(const p of active)if(boxOverlap(playerBox(p),b))hurt(p,m.chargeT>0?m.chargeDmg:m.def.damage,m.x);}
function scaleMonster(m,n){if(!m.def.rank)return;const base=MONSTERS[m.def.id];if(m.party===n)return;const frac=m.hp/m.def.hp;m.party=n;m.def={...base,hp:Math.round(base.hp*(1+0.9*(n-1)))};if(!m.dead)m.hp=Math.max(1,Math.round(m.def.hp*frac));}
function baseSpawn(zone, initial) {
  const def = MONSTERS[zone.monster];
  return {
    def, zone,
    x: rand(zone.x1, zone.x2), y: zone.y - (def.flyHeight || 0), vx: 0, vy: 0, onGround: true,
    facing: Math.random() < 0.5 ? -1 : 1,
    hp: def.hp,
    state: 'idle', stateTimer: rand(0.3, 2), hopCd: rand(0, 0.5),
    hurtTimer: 0, hpBarTimer: 0, aggroTimer: 0,
    dead: false, deathTimer: 0,
    spawnTimer: initial ? 0 : 0.5,
    animTime: rand(0, 10), squash: 0,
  };
}
function monsterBox(m) {
  const d = m.def;
  return { x1: m.x - d.w / 2, x2: m.x + d.w / 2, y1: m.y - d.h, y2: m.y };
}
function updateMonsters(dt) {
  for (const m of game.monsters) {
    const p = targetFor(m); game.player = p;
    const d = m.def;
    m.animTime += dt;
    if (m.dead) { m.deathTimer += dt; continue; }
    m.spawnTimer = Math.max(0, m.spawnTimer - dt);
    m.hpBarTimer = Math.max(0, m.hpBarTimer - dt);
    m.aggroTimer = Math.max(0, m.aggroTimer - dt);
    m.squash = approach(m.squash, 0, dt * 2.5);

    let moveDir = 0;
    if (m.poison && game.time >= m.poison.next) tickPoison(m);
    if (m.dead) continue;
    if (d.attacks?.length && !(m.stunUntil > game.time)) bossThink(m, dt);
    if (m.stunUntil > game.time && !m.chargeT && !m.cast) {
      m.vx = 0;
    } else if (m.chargeT > 0) {
      m.chargeT -= dt;
      m.vx = m.chargeDir * m.chargeSpeed; m.facing = m.chargeDir;
      if (Math.random() < 0.5) spawnDust(m.x - m.chargeDir * d.w * 0.4, m.zone.y);
    } else if (m.cast) {
      m.vx = approach(m.vx, 0, 900 * dt);
    } else if (m.hurtTimer > 0) {
      m.hurtTimer -= dt;
      m.vx = approach(m.vx, 0, 700 * dt);
    } else {
      const canSee = p && (m.tauntUntil > game.time || game.state === 'playing' && !game.dialogue && Math.abs(p.y - m.y) < 100 && Math.abs(p.x - m.x) < 600);
      if ((m.tauntUntil > game.time || m.aggroTimer > 0 || d.aggressive) && canSee) {
        if (Math.abs(p.x - m.x) > 8) moveDir = Math.sign(p.x - m.x);
      } else {
        m.stateTimer -= dt;
        if (m.stateTimer <= 0) {
          if (m.state === 'idle') { m.state = 'walk'; m.facing = Math.random() < 0.5 ? -1 : 1; m.stateTimer = rand(1.5, 3.5); }
          else { m.state = 'idle'; m.stateTimer = rand(1, 2.5); }
        }
        if (m.state === 'walk') moveDir = m.facing;
      }
      if (moveDir) m.facing = moveDir;
      const speed = d.speed * (m.enraged ? 1.85 : 1) * (m.aggroTimer > 0 ? 1.4 : 1);

      if (d.behaviour === 'hop') {
        if (m.onGround) {
          m.vx = approach(m.vx, 0, 1400 * dt);
          m.hopCd -= dt;
          if (moveDir && m.hopCd <= 0) {
            m.vy = -d.hopPower; m.onGround = false; m.hopCd = d.hopDelay; m.squash = -0.22;
          }
        } else {
          m.vx = moveDir * speed * 1.7;
        }
      } else {
        m.vx = moveDir * speed;
      }
    }

    // Flyers hover above their zone instead of falling (and swoop towards the player when angry)
    if (d.behaviour === 'fly') {
      m.onGround = true; m.vy = 0;
      const base = m.zone.y - d.flyHeight;
      let ty = base + Math.sin(m.animTime * 2.2 + m.zone.x1) * 6;
      if ((m.aggroTimer > 0 || d.aggressive) && p && game.state === 'playing' && Math.abs(p.x - m.x) < 400 && Math.abs(p.y - m.zone.y) < 120) {
        ty = clamp(p.y - 34, base - 40, m.zone.y - 22);
      }
      m.y = approach(m.y, ty, 90 * dt);
    }
    if (!m.onGround) {
      m.vy = Math.min(m.vy + PHYS.gravity * dt, PHYS.maxFall);
      m.y += m.vy * dt;
      if (m.y >= m.zone.y) { m.y = m.zone.y; m.vy = 0; m.onGround = true; m.squash = 0.28; }
    }
    m.x += m.vx * dt;
    if (m.x < m.zone.x1) { m.x = m.zone.x1; m.facing = 1; if (m.state === 'walk') m.stateTimer = Math.min(m.stateTimer, 0.6); }
    if (m.x > m.zone.x2) { m.x = m.zone.x2; m.facing = -1; if (m.state === 'walk') m.stateTimer = Math.min(m.stateTimer, 0.6); }

    touch(m);
  }

  for (let i = game.monsters.length - 1; i >= 0; i--) {
    const m = game.monsters[i];
    if (m.dead && m.deathTimer > 0.8) {
      game.monsters.splice(i, 1);
      if (!m.summoned) game.respawns.push({ zone: m.zone, t: m.def.respawn });
    }
  }
  for (let i = game.respawns.length - 1; i >= 0; i--) {
    const r = game.respawns[i];
    r.t -= dt;
    if (r.t <= 0) {
      game.respawns.splice(i, 1);
      const m = spawnMonster(r.zone, false);
      game.monsters.push(m);
      spawnSparkles(m.x, m.y - 15, '#bfe6ff', 10);
      if (m.def.rank) { addLog(`⚠ ${m.def.name} has appeared!`, 'warn'); spawnSparkles(m.x, m.y - m.def.h * 0.5, '#ffb3a8', 40); }
    }
  }
  updateEnemyShots(dt);
}
function countSummons(m) { return game.monsters.filter(x => x.summoner === m && !x.dead).length; }

function bossNear(m, p) { return Math.abs(p.x - m.x) < 760 && Math.abs(p.y - m.zone.y) < 380; }

/** Runs every frame for monsters with special attacks (called from updateMonsters). */
function bossThink(m, dt) {
  const p = game.player, d = m.def;
  if (!p || game.state !== 'playing' || game.dialogue || game.transition || m.spawnTimer > 0) return;
  if (m.cast) {
    m.cast.t += dt;
    if (m.cast.t >= m.cast.a.windup) { const cast = m.cast; m.cast = null; bossExecute(m, cast.a, cast); }
    return;
  }
  if (m.chargeT > 0) return;
  if (!bossNear(m, p)) return;
  m.aggroTimer = Math.max(m.aggroTimer, 3);
  if (!m.announced) {
    m.announced = true;
    if (d.rank) {
      addLog(`⚠ ${d.rank === 'boss' ? 'BOSS' : 'Mini-boss'}: ${d.name} (Lv. ${d.level}) has noticed you!`, 'warn');
      if (d.attacks.some(a => a.type === 'slam')) addLog('Tip: when the ground glows red, JUMP to dodge the shockwave!', 'info');
    }
  }
  if (m.atkCd == null) m.atkCd = 1.75;
  m.atkCd -= dt;
  if (!m.enraged && m.hp < d.hp * 0.5) {
    m.enraged = true;
    spawnText(m.x, m.y - d.h - 34, 'ENRAGED!', 'crit');
    addLog(`⚠ ${d.name} is enraged! Its attacks are coming faster!`, 'warn');
    addShake(8);
    GameAudio.play('bossWarn');
  }
  if (m.atkCd > 0) return;
  do { m.atkIdx = ((m.atkIdx ?? -1) + 1) % d.attacks.length; } while (d.attacks[m.atkIdx].followup);
  const a = d.attacks[m.atkIdx];
  m.atkCd = a.every * (m.enraged ? 0.65 : 1) * rand(0.85, 1.15);
  if (a.type === 'summon' && countSummons(m) >= (a.max || 4)) { m.atkCd = 1; return; }
  startBossCast(m, a, p);
  m.facing = m.cast.dir;
  GameAudio.play('bossWarn');
}
function bossNear(m, p) { return Math.abs(p.x - m.x) < 760 && Math.abs(p.y - m.zone.y) < 380; }

/** Runs every frame for monsters with special attacks (called from updateMonsters). */
function bossThink(m, dt) {
  const p = game.player, d = m.def;
  if (!p || game.state !== 'playing' || game.dialogue || game.transition || m.spawnTimer > 0) return;
  if (m.cast) {
    m.cast.t += dt;
    if (m.cast.t >= m.cast.a.windup) { const cast = m.cast; m.cast = null; bossExecute(m, cast.a, cast); }
    return;
  }
  if (m.chargeT > 0) return;
  if (!bossNear(m, p)) return;
  m.aggroTimer = Math.max(m.aggroTimer, 3);
  if (!m.announced) {
    m.announced = true;
    if (d.rank) {
      addLog(`⚠ ${d.rank === 'boss' ? 'BOSS' : 'Mini-boss'}: ${d.name} (Lv. ${d.level}) has noticed you!`, 'warn');
      if (d.attacks.some(a => a.type === 'slam')) addLog('Tip: when the ground glows red, JUMP to dodge the shockwave!', 'info');
    }
  }
  if (m.atkCd == null) m.atkCd = 1.75;
  m.atkCd -= dt;
  if (!m.enraged && m.hp < d.hp * 0.5) {
    m.enraged = true;
    spawnText(m.x, m.y - d.h - 34, 'ENRAGED!', 'crit');
    addLog(`⚠ ${d.name} is enraged! Its attacks are coming faster!`, 'warn');
    addShake(8);
    GameAudio.play('bossWarn');
  }
  if (m.atkCd > 0) return;
  do { m.atkIdx = ((m.atkIdx ?? -1) + 1) % d.attacks.length; } while (d.attacks[m.atkIdx].followup);
  const a = d.attacks[m.atkIdx];
  m.atkCd = a.every * (m.enraged ? 0.65 : 1) * rand(0.85, 1.15);
  if (a.type === 'summon' && countSummons(m) >= (a.max || 4)) { m.atkCd = 1; return; }
  startBossCast(m, a, p);
  m.facing = m.cast.dir;
  GameAudio.play('bossWarn');
}
function findFloorBelow(x, y) {
  let best = null;
  for (const pl of game.map.platforms) {
    if (x < pl.x || x > pl.x + pl.w || pl.y < y) continue;
    if (best == null || pl.y < best) best = pl.y;
  }
  return best == null ? game.map.height - 40 : best;
}
function baseBossThink(m, dt) {
  const p = game.player, d = m.def;
  if (!p || game.state !== 'playing' || game.dialogue || game.transition || m.spawnTimer > 0) return;
  if (m.cast) {
    m.cast.t += dt;
    if (m.cast.t >= m.cast.a.windup) { const cast = m.cast; m.cast = null; bossExecute(m, cast.a, cast); }
    return;
  }
  if (m.chargeT > 0) return;
  if (!bossNear(m, p)) return;
  m.aggroTimer = Math.max(m.aggroTimer, 3);
  if (!m.announced) {
    m.announced = true;
    if (d.rank) {
      addLog(`⚠ ${d.rank === 'boss' ? 'BOSS' : 'Mini-boss'}: ${d.name} (Lv. ${d.level}) has noticed you!`, 'warn');
      if (d.attacks.some(a => a.type === 'slam')) addLog('Tip: when the ground glows red, JUMP to dodge the shockwave!', 'info');
    }
  }
  if (m.atkCd == null) m.atkCd = 1.75;
  m.atkCd -= dt;
  if (!m.enraged && m.hp < d.hp * 0.5) {
    m.enraged = true;
    spawnText(m.x, m.y - d.h - 34, 'ENRAGED!', 'crit');
    addLog(`⚠ ${d.name} is enraged! Its attacks are coming faster!`, 'warn');
    addShake(8);
    GameAudio.play('bossWarn');
  }
  if (m.atkCd > 0) return;
  do { m.atkIdx = ((m.atkIdx ?? -1) + 1) % d.attacks.length; } while (d.attacks[m.atkIdx].followup);
  const a = d.attacks[m.atkIdx];
  m.atkCd = a.every * (m.enraged ? 0.65 : 1) * rand(0.85, 1.15);
  if (a.type === 'summon' && countSummons(m) >= (a.max || 4)) { m.atkCd = 1; return; }
  startBossCast(m, a, p);
  m.facing = m.cast.dir;
  GameAudio.play('bossWarn');
}
function startBossCast(m, a, target) {
  m.cast = {
    a, t: 0, dir: Math.sign(target.x - m.x) || 1,
    originX: m.x,
    targetX: target.x,
  };
}

function bossExecute(m, a, cast) {
  if (Object.hasOwn(BOSS_PATTERNS, a.type)) {
    const zones = bossPatternZones(m, a, cast);
    bossPatternImpact(a, zones);
    for (const player of active) if (bossPatternHits(player, zones)) hurt(player, a.dmg, m.x);
    if(a.follow && (m.enraged || a.type==='timeEcho')){
      const next=m.def.attacks.find(attack=>attack.type===a.follow);
      if(next)m.cast={...cast,a:next,t:0,dir:a.follow==='reverseSweep'?-cast.dir:cast.dir};
    }
    return;
  }
  const p = game.player, d = m.def;
  const sy = m.y - d.h * 0.55;
  switch (a.type) {
    case 'slam': {
      game.effects.push({ type: 'shockwave', x: m.x, y: m.zone.y, r: a.range, color: a.color || '#ff7a5a', t: 0, dur: 0.55 });
      addShake(12);
      GameAudio.play('bossSlam');
      for (let i = 0; i < 26; i++) game.particles.push({ x: m.x + rand(-a.range, a.range) * 0.8, y: m.zone.y, vx: rand(-60, 60), vy: -rand(150, 420), g: 900, life: rand(0.4, 0.8), max: 0.8, size: rand(3, 6), color: a.color || '#c9a27a' });
      for (const q of active) if (Math.abs(q.x - m.x) < a.range && q.y >= m.zone.y - 26 && q.y <= m.zone.y + 6) hurt(q,a.dmg,m.x);
      break;
    }
    case 'volley': {
      const n = a.count || 3;
      const base = Math.atan2((p.y - 34) - sy, p.x - m.x);
      for (let i = 0; i < n; i++) {
        const ang = base + (i - (n - 1) / 2) * (a.spread || 0.2);
        game.enemyShots.push({ x: m.x, y: sy, vx: Math.cos(ang) * a.speed, vy: Math.sin(ang) * a.speed, r: a.size || 12, dmg: a.dmg, color: a.color || '#ff7a5a', life: 3.2, t: 0 });
      }
      GameAudio.play('magic');
      break;
    }
    case 'rain': {
      const n = a.count || 6;
      for (let i = 0; i < n; i++) {
        const x = clamp(p.x + (i - (n - 1) / 2) * (a.width * 2 / n) + rand(-30, 30), 30, game.map.width - 30);
        const floor = findFloorBelow(x, p.y - 10);
        game.enemyShots.push({ x, y: floor - 620 - rand(0, 220), vx: 0, vy: 520, r: 15, dmg: a.dmg, color: a.color || '#ff8a3c', life: 4, t: 0, floor, rain: true });
      }
      GameAudio.play('magic');
      break;
    }
    case 'summon': {
      for (let i = 0; i < (a.count || 1); i++) {
        const zone = { monster: a.monster, x1: m.zone.x1, x2: m.zone.x2, y: m.zone.y, count: 0 };
        const mm = spawnMonster(zone, false);
        mm.x = clamp(m.x + rand(-180, 180), zone.x1, zone.x2);
        mm.summoned = true; mm.summoner = m; mm.aggroTimer = 10;
        game.monsters.push(mm);
        spawnSparkles(mm.x, mm.y - 20, '#d8ccff', 14);
      }
      addLog(`${d.name} calls for help!`, 'warn');
      break;
    }
    case 'charge': {
      m.chargeT = a.time || 1;
      m.chargeDir = m.facing = Math.sign(p.x - m.x) || 1;
      m.chargeSpeed = (a.speed || 500) * (m.enraged ? 1.5 : 1);
      m.chargeDmg = a.dmg || d.damage;
      addShake(5);
      GameAudio.play('dash');
      break;
    }
  }
}
function spawnMonster(zone,initial){const m=baseSpawn(zone,initial);m.uid=nextMob++;m.party=1;m.contributors=new Set();scaleMonster(m,game.party);return m;}
function bossThink(m,dt){if(m.baiting)return;baseBossThink(m,dt);const p=game.player,d=m.def;if(!d.rank||m.dead)return;const fighting=game.time-(m.lastHit??-99)<10;const near=!!p&&bossNear(m,p);if(!near&&!fighting){m.leashT=(m.leashT||0)+dt;if(m.leashT>6&&m.hp<d.hp){m.hp=Math.min(d.hp,m.hp+d.hp*.05*dt);if(m.hp>=d.hp){m.enraged=false;m.announced=false;m.reachT=0;m.contributors.clear();}}}else m.leashT=0;if(!p||!fighting){m.reachT=0;return;}const above=m.zone.y-p.y>110,outside=p.x<m.zone.x1-50||p.x>m.zone.x2+50;m.reachT=!near||above||outside?(m.reachT||0)+dt:Math.max(0,(m.reachT||0)-dt*2);m.reachCd=Math.max(0,(m.reachCd||0)-dt);if(m.reachT>2.5&&m.reachCd<=0&&!m.cast){m.reachCd=m.enraged?2.6:3.6;const dmg=Math.round(Math.max(d.damage,...(d.attacks||[]).map(a=>a.dmg||0))*.8);for(let i=-1;i<=1;i++){const x=clamp(p.x+i*70+rand(-15,15),30,game.map.width-30),floor=findFloorBelow(x,p.y-10);game.enemyShots.push({x,y:floor-640-rand(0,120),vx:0,vy:560,r:15,dmg,color:'#ff4d6d',life:4,t:0,floor,rain:true});}}}
function updateEnemyShots(dt){for(const s of game.enemyShots){s.t+=dt;s.life-=dt;s.x+=s.vx*dt;s.y+=s.vy*dt;if(s.rain&&s.y>=s.floor){s.dead=true;game.effects.push({type:'impact',x:s.x,y:s.floor-6,t:0,dur:.25,crit:true});for(const p of active)if(Math.abs(p.x-s.x)<s.r+22&&Math.abs(p.y-s.floor)<40)hurt(p,s.dmg,s.x);continue;}for(const p of active){const b=playerBox(p);if(s.x>b.x1-s.r&&s.x<b.x2+s.r&&s.y>b.y1-s.r&&s.y<b.y2+s.r*.3&&hurt(p,s.dmg,s.x)){s.dead=true;break;}}if(s.life<=0)s.dead=true;}game.enemyShots=game.enemyShots.filter(s=>!s.dead);}
function getWorld(id){if(!Object.hasOwn(MAPS,id))return null;if(worlds.has(id))return worlds.get(id);const w={id,map:MAPS[id],monsters:[],respawns:[],enemyShots:[],effects:[],particles:[],time:0,party:1,state:'playing',player:null};worlds.set(id,w);game=w;const split=w.map.id==="skyDungeon2"&&mapPlayers(id).some(p=>p.dungeonRun?.challenge);for(const z of split?[]:w.map.spawns)for(let i=0;i<z.count;i++)w.monsters.push(spawnMonster(z,true));return w;}
function wireMob(m){return {id:m.uid,kind:m.def.id,zone:m.zone,x:m.x,y:m.y,vx:m.vx,vy:m.vy,facing:m.facing,hp:m.hp,party:m.party,dead:m.dead,deathTimer:m.deathTimer,spawnTimer:m.spawnTimer,animTime:m.animTime,squash:m.squash,hurtTimer:m.hurtTimer,hpBarTimer:m.hpBarTimer,onGround:m.onGround,enraged:!!m.enraged,cast:m.cast?{index:m.def.attacks.indexOf(m.cast.a),t:m.cast.t,dir:m.cast.dir,originX:m.cast.originX,targetX:m.cast.targetX}:null,chargeT:m.chargeT||0,exposed:Math.max(0,(m.exposedUntil||0)-game.time),flank:m.cast&&m.flank?.cast===m.cast?m.flank.id:null,flankReady:m.def.rank==='boss'&&!m.baiting&&(m.openingReady||0)<=game.time && m.party>1,summoned:!!m.summoned,summoner:m.summoner?.uid||0};}
let nextLoot = 1;
function sharedLootList(world, now = Date.now()) {
  const drops = world.sharedLoot ||= new Map();
  for (const [id, drop] of drops) if (drop.expires <= now) drops.delete(id);
  return drops;
}
function sharedDropOdds(entry, bossPartySize) {
  const chance = clamp(entry.chance, 0, 1);
  if (entry.item?.startsWith('tome_')) return chance * 0.5;
  if (!entry.item || entry.questOnly || bossPartySize <= 1) return chance;
  // Add partial rolls to the shared pool while keeping one drop per table entry.
  return 1 - Math.pow(1 - chance, 1 + 0.5 * (bossPartySize - 1));
}
function rollSharedLoot(world, monster, eligible, flankBonus) {
  const now = Date.now();
  const drops = sharedLootList(world, now);
  const table = [...(monster.def.drops || [])];
  if (flankBonus) {
    const level = monster.def.level;
    const item = level >= 80 ? 'astralAlloy' : level >= 60 ? 'lanternResin' :
      level >= 40 ? 'magmaIngot' : level >= 20 ? 'crystalShard' : 'rockFragment';
    table.push({ item, chance: 1 });
  }
  const { x1, x2, y } = monster.zone;
  const platform = world.map.platforms
    .filter(p => p.y === y && p.x <= x2 && p.x + p.w >= x1)
    .sort((a,b) => Math.abs(monster.x - clamp(monster.x,a.x,a.x+a.w)) -
      Math.abs(monster.x - clamp(monster.x,b.x,b.x+b.w)))[0] ||
    world.map.platforms.filter(p => p.y >= y && p.x <= monster.x && monster.x <= p.x + p.w)
      .sort((a,b) => a.y - b.y)[0];
  const margin = platform ? Math.min(12, platform.w / 2) : 0;
  const left = platform ? platform.x + margin : x1;
  const right = platform ? platform.x + platform.w - margin : x2;
  const bossPartySize = monster.def.rank === 'boss' ? clamp(eligible.length, 1, MAX) : 1;
  const goldMultiplier = 1 + 0.5 * (bossPartySize - 1);
  let count = 0;
  for (const entry of table) {
    if (entry.questOnly && !eligible.some(p => p.questLoot?.includes(entry.item))) continue;
    const chance = sharedDropOdds(entry, bossPartySize);
    if (Math.random() >= chance) continue;
    const id = nextLoot++;
    const offset = count % 2 ? -Math.ceil(count / 2) : Math.ceil(count / 2);
    count++;
    const roll = (min, max) => Math.floor(rand(min, max + 1));
    drops.set(id, {
      id, x:clamp(monster.x + offset * 27, left, right), y:platform?.y ?? y,
      item:entry.item, qty:entry.item ? roll(entry.min || 1, entry.max || 1) : undefined,
      gold:entry.gold ? Math.round(roll(...entry.gold) * goldMultiplier) : undefined, questOnly:!!entry.questOnly,
      source:monster.def.id,
      rareBossBurst:!!monster.def.rank && sharedDropOdds(entry, 1) <= 0.02, expires:now + 60000,
    });
  }
  while (drops.size > 180) drops.delete(drops.keys().next().value);
}
function claimSharedLoot(player, message) {
  const state = player.st;
  const world = worlds.get(state.map);
  if (!world || message.map !== state.map || state.hp <= 0 || state.paused) return;
  const now = Date.now();
  const drops = sharedLootList(world, now);
  const drop = drops.get(message.id);
  if (!drop || Math.abs(state.x-drop.x)>32 || Math.abs(state.y-drop.y)>80) return;
  if (drop.questOnly && !player.questLoot?.includes(drop.item)) return;
  const qty = drop.item ? Math.min(drop.qty, Math.floor(num(message.capacity, 0, 10000))) : undefined;
  if (drop.item && !qty) return;
  if (drop.item && qty < drop.qty) drop.qty -= qty;
  else drops.delete(drop.id);
  return { id:drop.id, map:world.id, item:drop.item, qty, gold:drop.gold, source:drop.source };
}
function snapshot(w){return {t:'world',map:w.id,field:fieldStatus(w),party:w.party,mobs:w.monsters.map(wireMob),shots:w.enemyShots.map(s=>({x:s.x,y:s.y,vx:s.vx,vy:s.vy,r:s.r,color:s.color,life:s.life,t:s.t,floor:s.floor,rain:s.rain})),effects:w.effects.splice(0),loot:[...sharedLootList(w).values()]};}
function syncParty(w){const n=Math.max(1,mapPlayers(w.id).length);if(w.party!==n){w.party=n;for(const m of w.monsters)scaleMonster(m,n);}}
function fieldHit(m, level, weaponTier, crit, damage, attacker, now) {
  if (m.def.rank || m.evt || m.def.evtOnly) return damage;
  const qualified = weaponTier > 0 && weaponTier >= m.def.level-10 && level >= m.def.level;
  if (qualified && crit && m.hp === m.def.hp) return Math.max(damage,m.hp);
  if (qualified || level > m.def.level+5) return damage;
  if (m.hp === m.def.hp && m.openingUntil == null) {
    m.openingUntil=now+.38;
    m.openingAttacker=attacker;
  }
  if (m.openingAttacker===attacker && now<=m.openingUntil)
    return Math.min(damage,Math.max(0,m.hp-Math.ceil(m.def.hp*.20)));
  return damage;
}
function hitMob(p,msg,comboSplash=false,ultimateTarget=null){const w=worlds.get(p.st.map);if(!w||msg.map!==w.id||p.st.hp<=0||p.st.paused)return;const m=ultimateTarget||w.monsters.find(m=>m.uid===msg.id);if(!m||m.dead||m.spawnTimer>0)return;if(!ultimateTarget){const now=Date.now();if(now-(p.hitWindow||0)>1000){p.hitWindow=now;p.hitCount=0;}if((p.hitCount=(p.hitCount||0)+1)>80)return;if(Math.abs(p.st.x-m.x)>1800||Math.abs(p.st.y-m.y)>1000)return;}const rawDamage=Math.round(num(msg.damage,0,10000000));if(!rawDamage)return;const damage=!comboSplash?Math.max(1,Math.round(rawDamage*0.5)):rawDamage;const kb=num(msg.kb,0,2000),dir=msg.dir===-1?-1:1;game=w;syncParty(w);const seals=w.map.finalRoom&&p.dungeonRun?.progress.at(-1).seals; const protectedWarden=m.def.id===p.dungeonRun?.d.boss&&seals; const duo=protectedWarden&&mapPlayers(w.id).filter(q=>q.st.hp>0).length===2; const guardedDamage=(m.guardBrokenUntil||0)>w.time?Math.round(damage*1.25):damage; const comboDamage=comboSplash?guardedDamage:applyPartyCombo(p,m,w,guardedDamage,msg.comboSkill===true); const adjusted=duo&&seals.open<=0?Math.max(1,Math.round(comboDamage*.15)):comboDamage; const openingDamage=bossOpening(p,m,w,!comboSplash && msg.comboSkill===true,adjusted); const landed=fieldHit(m,p.level,p.fieldTier,!!msg.crit,openingDamage,p.id,w.time); m.hp=Math.max(0,m.hp-landed);m.lastHit=w.time;m.lastAttacker=p.id;m.contributors.add(p.id);m.aggroTimer=8;m.hpBarTimer=5;m.squash=.3;if(kb>0&&(!m.def.rank||(m.staggerUntil||0)<=w.time)){m.vx=dir*kb;m.hurtTimer=.35;if(m.onGround){m.vy=-150;m.onGround=false;}if(!(m.tauntUntil>w.time))m.facing=-dir;if(m.def.rank)m.staggerUntil=w.time+3;}if(!comboSplash&&p.job==='ranger')applyRangerDebuff(m,msg.debuff,landed,p,w);mapBroadcast(w.id,{t:'mobHit',map:w.id,id:m.uid,hp:m.hp,damage:landed,crit:!!msg.crit,x:m.x,y:m.y,kind:m.def.id});if(m.hp>0)return;m.dead=true;m.deathTimer=0;m.cast=null;m.chargeT=0;
  const eligible=mapPlayers(w.id).filter(q=>q.st.hp>0&&((duo&&seals.open>0)||m.contributors.has(q.id)||(Math.abs(q.st.x-m.x)<(m.def.rank?850:450)&&Math.abs(q.st.y-m.y)<(m.def.rank?500:240))));
  if(m.def.rank){for(const x of w.monsters)if(x.summoner===m&&!x.dead){x.dead=true;x.deathTimer=0;x.hp=0;}w.enemyShots=[];}
  advanceFieldHunt(w,m);
  rollSharedLoot(w,m,eligible,eligible.some(q=>m.openingCrew?.has(q.id)));
  const mob=wireMob(m);
  const shared=new Set([...m.contributors].flatMap(id=>{const source=players.get(id);return source?.st.map===w.id?source.st.activeQuests||[]:[];}));
  for(const q of mapPlayers(w.id))send(q.socket,{questShares:q.st.hp>0?(q.st.activeQuests||[]).filter(id=>shared.has(id)):[],t:'mobDeath',map:w.id,mob,sharedLoot:true,reward:eligible.includes(q),challengeBonus:!!(duo&&seals.open>0)});
}
const ULTIMATE_JOBS = new Set(["paladin","berserker","crossbowman","musketman","stormMage","fireMage","assassin","bandit"]);

function castMapUltimate(p, msg) {
  const w = worlds.get(p.st.map);
  const now = Date.now();
  if (!w || msg.map !== w.id || p.level < 60 || p.st.hp <= 0 || p.st.paused ||
      now < (p.ultimateReadyAt || 0) || !ULTIMATE_JOBS.has(msg.job) ||
      msg.job !== p.subJob) return;
  const power = num(msg.power, 0, 1000000);
  const finalDamage = 1 + num(msg.finalDamage, 0, 10) / 100;
  if (!power) return;
  const crit = num(msg.crit, 1, 10, 1);
  const bossBonus = num(msg.bossBonus, 0, 500);
  p.ultimateReadyAt = now + 60000;
  w.effects.push({ type: 'mapUltimate', job: msg.job, t: 0, dur: 1.45 });
  for (const monster of [...w.monsters]) {
    if (monster.dead || monster.spawnTimer > 0) continue;
    const raw = power * 24 * crit * (monster.def.rank ? 1 + bossBonus / 100 : 1);
    const damage = Math.max(1, Math.round((raw - monster.def.defence * 0.5) * finalDamage));
    hitMob(p, { map: w.id, id: monster.uid, damage, crit: crit > 1 }, false, monster);
  }
}

const DUNGEONS={"defs":[{"key":"sky","name":"Saltglass Vault","town":"tidewatch","level":80,"fee":90000,"npcX":820,"boss":"cloudbreakWarden","bossName":"Saltglass Warden","mob":"cloudbreakGuard","defender":"cloudbreakRaider","base":"starPixie","bossBase":"rootSentinel","hp":1850000,"atkBase":["starleafblade","starleafbow","starleafstaff","starleaffang"],"set":"Saltglass","rooms":["skyDungeon1","skyDungeon2","skyDungeon3"],"loot":["skyDungeonBlade","skyDungeonBow","skyDungeonStaff","skyDungeonFang","skyDungeonCrown","skyDungeonMantle","skyDungeonCharm"]},{"key":"grove","name":"Amberroot Bastion","town":"lanternbough","level":60,"fee":65000,"npcX":1160,"boss":"amberrootWarden","bossName":"Amberroot Warden","mob":"amberrootGuard","defender":"amberrootRaider","base":"dewWisp","bossBase":"rootSentinel","hp":680000,"atkBase":["lanternBlade","lanternBow","lanternStaff","lanternFang"],"set":"Amberroot","rooms":["groveDungeon1","groveDungeon2","groveDungeon3"],"loot":["groveDungeonBlade","groveDungeonBow","groveDungeonStaff","groveDungeonFang","groveDungeonCrown","groveDungeonMantle","groveDungeonCharm"]}]};
Object.assign(MAPS,{"skyDungeon1":{"id":"skyDungeon1","dungeon":"sky","stage":1,"width":2200,"height":1100,"spawn":{"x":140,"y":940},"platforms":[{"x":0,"y":940,"w":2200,"solid":true},{"x":360,"y":830,"w":220},{"x":1860,"y":830,"w":200}],"ladders":[{"x":380,"top":830,"bottom":940},{"x":1890,"top":830,"bottom":940}],"spawns":[{"monster":"cloudbreakGuard","x1":370,"x2":990,"y":940,"count":6},{"monster":"cloudbreakGuard","x1":1010,"x2":1950,"y":940,"count":6}]},"skyDungeon2":{"id":"skyDungeon2","dungeon":"sky","stage":2,"width":2200,"height":1100,"spawn":{"x":140,"y":940},"platforms":[{"x":0,"y":940,"w":2200,"solid":true}],"ladders":[],"spawns":[{"monster":"cloudbreakRaider","x1":490,"x2":1070,"y":940,"count":4},{"monster":"cloudbreakRaider","x1":1130,"x2":1780,"y":940,"count":4}]},"skyDungeon3":{"id":"skyDungeon3","dungeon":"sky","stage":3,"width":2200,"height":1100,"spawn":{"x":140,"y":940},"platforms":[{"x":0,"y":940,"w":2200,"solid":true},{"x":360,"y":830,"w":220},{"x":1860,"y":830,"w":200}],"ladders":[{"x":380,"top":830,"bottom":940},{"x":1890,"top":830,"bottom":940}],"spawns":[{"monster":"cloudbreakWarden","x1":650,"x2":1930,"y":940,"count":1}]},"groveDungeon1":{"id":"groveDungeon1","dungeon":"grove","stage":1,"width":2200,"height":1100,"spawn":{"x":140,"y":940},"platforms":[{"x":0,"y":940,"w":2200,"solid":true},{"x":360,"y":830,"w":220},{"x":1860,"y":830,"w":200}],"ladders":[{"x":380,"top":830,"bottom":940},{"x":1890,"top":830,"bottom":940}],"spawns":[{"monster":"amberrootGuard","x1":370,"x2":990,"y":940,"count":7},{"monster":"amberrootGuard","x1":1010,"x2":1950,"y":940,"count":7}]},"groveDungeon2":{"id":"groveDungeon2","dungeon":"grove","stage":2,"width":2200,"height":1100,"spawn":{"x":140,"y":940},"platforms":[{"x":0,"y":940,"w":2200,"solid":true}],"ladders":[],"spawns":[{"monster":"amberrootRaider","x1":490,"x2":1070,"y":940,"count":5},{"monster":"amberrootRaider","x1":1130,"x2":1780,"y":940,"count":5}]},"groveDungeon3":{"id":"groveDungeon3","dungeon":"grove","stage":3,"width":2200,"height":1100,"spawn":{"x":140,"y":940},"platforms":[{"x":0,"y":940,"w":2200,"solid":true},{"x":360,"y":830,"w":220},{"x":1860,"y":830,"w":200}],"ladders":[{"x":380,"top":830,"bottom":940},{"x":1890,"top":830,"bottom":940}],"spawns":[{"monster":"amberrootWarden","x1":650,"x2":1930,"y":940,"count":1}]}});
for(const [id,{base,...stats}] of Object.entries({"cloudbreakGuard":{"base":"starPixie","name":"Saltglass Guard","level":81,"hp":95000,"damage":420,"respawn":3600,"drops":[],"aggressive":true,"behaviour":"walk"},"cloudbreakRaider":{"base":"starPixie","name":"Saltglass Raider","level":81,"hp":95000,"damage":420,"respawn":9,"drops":[],"aggressive":true,"behaviour":"walk"},"cloudbreakWarden":{"base":"nimbusTitan","name":"Saltglass Warden","level":82,"hp":1850000,"damage":615,"respawn":3600,"drops":[{"item":"skyDungeonBlade","chance":0.0065},{"item":"skyDungeonBow","chance":0.0065},{"item":"skyDungeonStaff","chance":0.0065},{"item":"skyDungeonFang","chance":0.0065},{"item":"skyDungeonCrown","chance":0.0065},{"item":"skyDungeonMantle","chance":0.0065},{"item":"skyDungeonCharm","chance":0.0065}],"attacks":[{"type":"slam","every":4,"windup":1.25,"range":320,"dmg":190,"color":"#ffd169"},{"type":"rain","every":6,"windup":1.35,"width":600,"count":6,"dmg":160,"color":"#ff8a81"},{"type":"charge","every":8,"windup":1.1,"speed":420,"dur":0.9,"dmg":180,"color":"#ffb98a"}]},"amberrootGuard":{"base":"dewWisp","name":"Amberroot Guard","level":61,"hp":26000,"damage":220,"respawn":3600,"drops":[],"aggressive":true,"behaviour":"walk"},"amberrootRaider":{"base":"dewWisp","name":"Amberroot Raider","level":61,"hp":26000,"damage":220,"respawn":9,"drops":[],"aggressive":true,"behaviour":"walk"},"amberrootWarden":{"base":"rootSentinel","name":"Amberroot Warden","level":62,"hp":680000,"damage":340,"respawn":3600,"drops":[{"item":"groveDungeonBlade","chance":0.0065},{"item":"groveDungeonBow","chance":0.0065},{"item":"groveDungeonStaff","chance":0.0065},{"item":"groveDungeonFang","chance":0.0065},{"item":"groveDungeonCrown","chance":0.0065},{"item":"groveDungeonMantle","chance":0.0065},{"item":"groveDungeonCharm","chance":0.0065}],"attacks":[{"type":"slam","every":4,"windup":1.25,"range":320,"dmg":350,"color":"#ffd169"},{"type":"rain","every":6,"windup":1.35,"width":600,"count":6,"dmg":290,"color":"#ff8a81"},{"type":"charge","every":8,"windup":1.1,"speed":420,"dur":0.9,"dmg":315,"color":"#ffb98a"}]}})) {
  if(!MONSTERS[base])throw Error('Missing dungeon monster: '+base);
  MONSTERS[id]={...MONSTERS[base],...stats,id};
}
const expeditionSource=fs.readFileSync(gamePath,'utf8').match(/<script type="application\/json" id="dungeon-expedition-data">([\s\S]*?)<\/script>/);
if (expeditionSource) {
  const expeditions=JSON.parse(expeditionSource[1]);
  const defs=DUNGEONS.defs, maps=MAPS;
  for (const d of defs) {
    const extra=expeditions[d.key], bossId=d.rooms.at(-1);
    d.rooms.splice(2,0,...extra.rooms.map(room=>room.id));
    maps[bossId].stage=d.rooms.length;
    maps[bossId].finalRoom=true;
    for (const room of extra.rooms) maps[room.id]=room;
  }
}
function newProgress(){return {elapsed:0,health:160,maxHealth:160,phase:'active'};}
function dungeonProgress(w,s,players,dt){
  if(!players.length || s.phase!=='active') return;
  if(w.map.stage!==2 && !w.map.defenseSeconds){
    if(w.monsters.length && w.monsters.every(m=>m.dead||m.summoned)) s.phase='clear';
    return;
  }
  const near=o=>Math.abs(o.x-1100)<205&&Math.abs(o.y-940)<110;
  const attackers=w.monsters.filter(m=>!m.dead&&!m.spawnTimer&&near(m)).length;
  s.health=Math.max(0,s.health-attackers*4*dt);
  if(players.some(near))s.elapsed+=dt;
  if(!s.health)s.phase='failed';
  else if(s.elapsed>=(w.map.defenseSeconds||32))s.phase='clear';
}
const {dungeonEnter,dungeonLeave,allowDungeonMap,tickDungeons,expireDungeonPasses}=(function(){
  const runs=new Map();
  function dungeonLeave(p){
    const run=p.dungeonRun;
    if(!run)return;
    run.members.delete(p.id);p.dungeonRun=null;p.dungeonStage=0;
    if(!run.members.size){
      runs.delete(run.d.key);
      for(const id of run.d.rooms)worlds.delete(id);
    }
  }
  function dungeonEnter(p,m){
    const d=DUNGEONS.defs.find(d=>d.key===m.key);
    const answer=(ok,reason)=>send(p.socket,{t:'dungeonEntry',key:m.key,ok,reason});
    if(!d||p.st.map!==d.town||p.level<d.level||p.st.hp<=0||p.st.paused||
      Math.abs(p.st.x-d.npcX)>180||(d.level>=60&&p.masteryAccess<2)){
      answer(false,'Speak to the Dungeon Master to enter.');return;
    }
    if(p.dungeonRun){answer(false,'You already have a dungeon pass.');return;}
    let run=runs.get(d.key);
    if(run?.locked){answer(false,'A run is already underway. Wait for it to finish.');return;}
    const challenge=m.challenge===true;
    if(run&&run.challenge!==challenge){answer(false,'Choose the same dungeon mode as your teammate.');return;}
    if(challenge&&run?.members.size>=2){answer(false,'This challenge is limited to two players.');return;}
    if(challenge&&!run&&!mapPlayers(d.town).some(q=>q!==p&&q.level>=d.level&&q.st.hp>0&&(d.level<60||q.masteryAccess>=2))){
      answer(false,'Bring an eligible teammate to town before starting the challenge.');return;
    }
    if(!run){
      run={d,challenge,members:new Set(),locked:false,progress:d.rooms.map(()=>newProgress())};
      if(challenge)run.progress.at(-1).seals={held:0,open:0,left:false,right:false,duo:false};
      runs.set(d.key,run);
    }
    run.members.add(p.id);p.dungeonRun=run;p.dungeonStage=0;p.dungeonDeadline=Date.now()+30000;
    answer(true);
  }
  function allowDungeonMap(p,map){
    const room=MAPS[map], run=p.dungeonRun;
    if(!room.dungeon){
      if(run&&p.dungeonStage)dungeonLeave(p);
      return true;
    }
    if(!run||run.d.key!==room.dungeon)return false;
    if(room.stage===p.dungeonStage)return true;
    if(room.stage===2&&run.challenge&&!run.progress[0].duoReady)return false;
    if(room.stage!==p.dungeonStage+1 || (p.dungeonStage&&run.progress[p.dungeonStage-1].phase!=='clear'))return false;
    p.dungeonStage=room.stage;
    if(room.stage>1)run.locked=true;
    return true;
  }
  function tickDungeons(w,active,dt,sendStatus){
    if(!w.map.dungeon)return;
    const run=runs.get(w.map.dungeon);
    if(!run)return;
    const progress=run.progress[w.map.stage-1];
    if(w.id==='skyDungeon2'&&run.challenge){
      if(!progress.split)progress.split={phase:'levers',left:0,upper:false,lower:false};
      updateSplitRoute(progress.split, active,dt);
      if(progress.split.phase==='clear')progress.phase='clear';
    }else dungeonProgress(w,progress,active,dt);
    const seals=progress.seals;
    if(seals&&progress.phase==='active'&&w.id==='groveDungeon3'&&run.challenge)tickWardenBait(w,progress,active,dt);
    else if(seals&&progress.phase==='active'){
      seals.duo=mapPlayers(w.id).filter(p=>p.st.hp>0).length===2;
      seals.left=active.some(p=>Math.abs(p.x-815)<=52&&Math.abs(p.y-940)<=24);
      seals.right=active.some(p=>Math.abs(p.x-1385)<=52&&Math.abs(p.y-940)<=24);
      if(!seals.duo){seals.held=0;seals.open=0;}
      else if(seals.open>0)seals.open=Math.max(0,seals.open-dt);
      else {
        seals.held=seals.left&&seals.right?seals.held+dt:0;
        if(seals.held>=1.6){seals.open=12;seals.held=0;}
      }
    }
    if((w.map.stage===2||w.map.defenseSeconds)&&progress.phase!=='active'){w.monsters=[];w.respawns=[];}
    if (run.challenge && w.map.stage===1 && active.filter(q=>run.members.has(q.id)).length===2) progress.duoReady=true;
    if(sendStatus)mapBroadcast(w.id,{t:'dungeonProgress',map:w.id,progress});
  }
  function expireDungeonPasses(now){
    for(const p of players.values())if(p.dungeonRun&&!p.dungeonStage&&p.dungeonDeadline<=now)dungeonLeave(p);
  }
  return {dungeonEnter,dungeonLeave,allowDungeonMap,tickDungeons,expireDungeonPasses};
})();
const REVIVE_WINDOW=20000, REVIVE_HOLD=2500;
function cancelRescue(p, interrupted=false){
  if(!p.rescue)return;
  p.rescue=null;
  send(p.socket,{t:'reviveProgress',fraction:0,interrupted});
}
function revivePresence(p,old){
  if(old.map!==p.st.map||p.st.hp>0)p.downUntil=0;
  else if(old.hp>0)p.downUntil=Date.now()+REVIVE_WINDOW;
}
function canRescue(p,q,now){
  return q&&q!==p&&p.st.map&&p.st.map===q.st.map&&p.st.hp>0&&!p.st.paused&&
    p.st.a<0&&q.st.hp===0&&q.downUntil>now&&
    Math.abs(p.st.x-q.st.x)<=100&&Math.abs(p.st.y-q.st.y)<=70;
}
function holdRescue(p,m){
  if(!m.active){cancelRescue(p);return;}
  const q=players.get(m.target), now=Date.now();
  if(!canRescue(p,q,now))return;
  if(p.rescue&&p.rescue.target!==q.id)cancelRescue(p);
  if(!p.rescue)p.rescue={target:q.id,start:now,last:now,x:p.st.x,y:p.st.y,update:0};
  p.rescue.last=now;
}
function tickRescues(now){
  for(const p of players.values()){
    const r=p.rescue;if(!r)continue;
    const q=players.get(r.target);
    if(!canRescue(p,q,now)||now-r.last>500||Math.hypot(p.st.x-r.x,p.st.y-r.y)>24){
      cancelRescue(p,true);continue;
    }
    if(now-r.start>=REVIVE_HOLD){
      q.downUntil=0; q.hitUntil=now+4000;
      send(q.socket,{t:'reviveSuccess',map:q.st.map,name:p.name});
      send(p.socket,{t:'reviveDone',name:q.name});
      cancelRescue(p);
    }else if(now-r.update>=160){
      r.update=now;send(p.socket,{t:'reviveProgress',fraction:(now-r.start)/REVIVE_HOLD});
    }
  }
}
const {randomUUID}=require('node:crypto');
const tradeLog=path.join(__dirname,'gwenstory-trades.jsonl');
const committedTradeKeys=new Set();
try{
  for(const line of fs.readFileSync(tradeLog,'utf8').split('\n')){
    if(!line.trim())continue;
    try{const keys=JSON.parse(line);if(Array.isArray(keys))keys.forEach(k=>committedTradeKeys.add(k));}catch{}
  }
}catch(e){if(e.code!=='ENOENT')throw e;}
const trades=new Set(), tradeKeys=new Map();
const tradingTowns=new Set(['gwenTown','harbourCity','summitOutpost','nimbusTown','toylandTown','lanternbough']);
const emptyOffer=()=>({item:'',qty:0,gold:0});
const tradeReady=(p,q)=>q&&q!==p&&p.st.map===q.st.map&&tradingTowns.has(p.st.map)&&p.st.hp>0&&q.st.hp>0;
function tradeResult(t,ok){
  trades.delete(t);
  for(const [i,p] of t.players.entries()){
    tradeKeys.delete(t.keys[i]);
    if(p.trade===t)p.trade=null;
    send(p.socket,{t:'tradeResult',key:t.keys[i],ok});
  }
}
function updateTrade(t){
  for(const [i,p] of t.players.entries()){
    send(p.socket,{t:'tradeState',name:t.players[1-i].name,invited:t.phase==='invite',incoming:i===1,
      own:t.offers[i],other:t.offers[1-i],ready:t.ready[i],otherReady:t.ready[1-i],version:t.version});
  }
}
function handleTrade(p,m){
  if(m.t==='tradeRecover'){
    if(typeof m.key==='string'&&!tradeKeys.has(m.key))send(p.socket,{t:'tradeResult',key:m.key,ok:committedTradeKeys.has(m.key)});
    return;
  }
  let t=p.trade;
  if(m.t==='tradeInvite'){
    const q=players.get(m.target);
    if(t||!tradeReady(p,q)||q.trade||!q.socket.tradeTools||q.socket.tradeQuality!==p.socket.tradeQuality){
      send(p.socket,{t:'tradeNotice',text:'Trade unavailable. Choose a free player in the same town.'});return;
    }
    t={players:[p,q],keys:[randomUUID(),randomUUID()],offers:[emptyOffer(),emptyOffer()],ready:[false,false],
      prepared:[false,false],phase:'invite',version:0,until:Date.now()+30000};
    for(const [i,player] of t.players.entries()){player.trade=t;tradeKeys.set(t.keys[i],t);}
    trades.add(t);updateTrade(t);return;
  }
  if(!t)return;
  const i=t.players.indexOf(p),q=t.players[1-i];
  if(!tradeReady(p,q)||m.t==='tradeCancel'){tradeResult(t,false);return;}
  if(m.t==='tradeAccept'&&t.phase==='invite'&&i===1){
    t.phase='offers';t.until=Date.now()+120000;updateTrade(t);return;
  }
  if(m.t==='tradeOffer'&&t.phase==='offers'){
    const item=typeof m.item==='string'&&/^[A-Za-z0-9_]{1,64}$/.test(m.item)?m.item:'';
    const qty=item?Math.floor(num(m.qty,1,99)):0;
    t.offers[i]={item,qty,forged:p.socket.tradeQuality===2 && m.forged===true,quality:Math.floor(num(m.quality,70,130,100)),gold:Math.floor(num(m.gold,0,1000000000))};
    t.ready=[false,false];t.version++;t.until=Date.now()+120000;updateTrade(t);return;
  }
  if(m.t==='tradeConfirm'&&t.phase==='offers'&&m.version===t.version){
    if(!t.offers.some(o=>o.qty||o.gold))return;
    t.ready[i]=true;updateTrade(t);
    if(t.ready.every(Boolean)){
      t.phase='prepare';t.until=Date.now()+12000;
      for(const [n,player] of t.players.entries()){
        send(player.socket,{t:'tradePrepare',key:t.keys[n],own:t.offers[n],other:t.offers[1-n]});
      }
    }
    return;
  }
  if(m.t==='tradePrepared'&&t.phase==='prepare'&&m.key===t.keys[i]){
    if(m.ok!==true){tradeResult(t,false);return;}
    t.prepared[i]=true;
    if(!t.prepared.every(Boolean))return;
    let fd;
    try{
      fd=fs.openSync(tradeLog,'a');
      fs.writeFileSync(fd,'\n'+JSON.stringify(t.keys)+'\n');
      fs.fsyncSync(fd);
    }catch(e){
      console.error('Could not save trade receipt:',e.message);
      // If a complete receipt reached storage, resolve with that recorded decision.
      let recorded=false;
      try{recorded=fs.readFileSync(tradeLog,'utf8').split('\n').includes(JSON.stringify(t.keys));}catch{}
      if(!recorded){tradeResult(t,false);return;}
    }finally{if(fd!==undefined)try{fs.closeSync(fd);}catch{}}
    for(const key of t.keys)committedTradeKeys.add(key);
    tradeResult(t,true);
  }
}
function tickTrades(now){
  for(const t of trades)if(t.until<=now||!tradeReady(...t.players))tradeResult(t,false);
}
for (const [id, {hp, attackScale = 1}] of Object.entries({
  "stormwing": {
    "hp": 2600000
  },
  "blockKing": {
    "hp": 2250000
  },
  "chronos": {
    "hp": 4600000
  },
  "rootSentinel": {
    "hp": 1300000,
    "attackScale": 1.18
  },
  "cloudbreakWarden": {
    "hp": 4400000,
    "attackScale": 1.42
  },
  "amberrootWarden": {
    "hp": 2650000,
    "attackScale": 1.27
  },
  "crownKeeper": {
    "hp": 4100000,
    "attackScale": 1.12
  }
})) {
  const boss = MONSTERS[id];
  boss.hp = hp;
  if (attackScale !== 1) {
    boss.damage = Math.round(boss.damage * attackScale);
    boss.attacks = boss.attacks.map(attack => attack.dmg ? {...attack, dmg: Math.round(attack.dmg * attackScale)} : attack);
  }
}

const duckCrossings=[
  {lever:390,start:570,finish:1230},
  {lever:1450,start:1300,finish:2190},
];
const splitPlatforms=[{x:950,y:740,w:1210},{x:870,y:840,w:230}];
const splitLadders=[{x:980,top:740,bottom:840},{x:910,top:840,bottom:940}];
function updateDuckRescue(s,players,dt){
  if(s.stage>=duckCrossings.length)return;
  const track=duckCrossings[s.stage];
  const lever=players.find(p=>Math.abs(p.x-track.lever)<=55&&Math.abs(p.y-980)<38&&(!s.escort||s.stage===0||p.id===s.escort));
  const escort=players.find(p=>p!==lever&&Math.abs(p.x-s.x)<=145&&Math.abs(p.y-980)<55&&(!s.holder||s.stage===0||p.id===s.holder));
  s.gate=!!lever;
  if(!lever||!escort||escort.x<s.x-30)return;
  s.x=Math.min(track.finish,s.x+115*dt);
  if(s.x>=track.finish){
    s.holder=lever.id;s.escort=escort.id;
    s.stage++;s.gate=false;
    if(s.stage<duckCrossings.length)s.x=duckCrossings[s.stage].start;
  }
}
function updateSplitRoute(s,players,dt){
  const at=(p,x,y)=>Math.abs(p.x-x)<=62&&Math.abs(p.y-y)<=34;
  s.lower=players.some(p=>at(p,610,940));
  s.upper=players.some(p=>at(p,1470,740));
  if(s.phase==='levers'&&s.lower&&s.upper){
    s.phase='escape';s.left=35;
  }else if(s.phase==='escape'){
    s.left=Math.max(0,s.left-dt);
    if(players.some(p=>at(p,2010,740))&&players.some(p=>at(p,2010,940)))s.phase='clear';
    else if(s.left===0)s.phase='levers';
  }
}

Object.assign(MAPS, {"duckMeadow":{"id":"duckMeadow","name":"Willowbrook Crossing","region":"Gwen Town","safe":true,"width":2500,"height":1140,"spawn":{"x":130,"y":980},"platforms":[{"x":0,"y":980,"w":2500,"solid":true}],"ladders":[],"spawns":[]},"partyCottage":{"id":"partyCottage","name":"Party Trophy Cottage","region":"Gwen Town","safe":true,"width":1280,"height":1090,"spawn":{"x":140,"y":940},"platforms":[{"x":0,"y":940,"w":1280,"solid":true}],"ladders":[],"spawns":[]}});
Object.assign(MAPS.skyDungeon2,{platforms:[...MAPS.skyDungeon2.platforms,...splitPlatforms],ladders:splitLadders});
let duckRescue=null;
function tickPartySpaces(dt,broadcastNow){
  const visitors=mapPlayers('duckMeadow');
  if(!visitors.length)duckRescue=null;
  else {
    if(!duckRescue)duckRescue={stage:0,x:duckCrossings[0].start,gate:false,holder:null,escort:null};
    const active=visitors.filter(p=>p.st.hp>0&&!p.st.paused);
    if(duckRescue.stage===1&&(!visitors.some(p=>p.id===duckRescue.holder)||!visitors.some(p=>p.id===duckRescue.escort))){
      duckRescue={stage:0,x:duckCrossings[0].start,gate:false,holder:null,escort:null};
    }
    const before=duckRescue.stage;
    updateDuckRescue(duckRescue,active.map(p=>({id:p.id,x:p.st.x,y:p.st.y})),dt);
    if(before===1&&duckRescue.stage===2)for(const p of visitors){
      if(p.id===duckRescue.holder||p.id===duckRescue.escort)send(p.socket,{t:'duckRescueReward'});
    }
    if(broadcastNow)mapBroadcast('duckMeadow',{t:'duckRescueState',...duckRescue});
  }

}



const marketMenus=[
  {fish:'Pier Perch', sides:['Herbs','Salt','Lemon','Herbs']},
  {fish:'Lantern Sardine', sides:['Lemon','Herbs','Salt','Lemon']},
  {fish:'Breakwater Bream', sides:['Salt','Lemon','Herbs','Salt']}
];
const marketVotes=new Map();
let market=null;
const harbour='harbourCity';
const nearHarbour=(p,x,range=185)=>p?.st.map===harbour && p.st.hp>0 && Math.abs(p.st.x-x)<=range && Math.abs(p.st.y-980)<=125;
const cloudLedger=()=>!process.env.GWEN_COMMUNITY_FILE && process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY;
function marketUnlocked(world) {
  const goals=centreRules.targets(world);
  return centreRules.rooms.slice(0,2).every(room=>centreRules.complete(world.counts,room,goals));
}
function marketView(p,key,world){
  const run=market;
  const role=run?.crew.find(q=>q.id===p.id && q.key===key);
  send(p.socket,{t:'marketState',key,unlocked:marketUnlocked(world),lantern:!!world.market?.lantern,
    earnings:world.market?.paid?.[key]||0,world:world.id,votes:marketVotes.size,ready:marketVotes.get(p.id)===key,
    run:run?{id:run.id,phase:run.phase,role:role?.job,fish:run.fish,cart:Math.round(run.x),repair:run.repair,
      dish:run.menu.fish,order:run.phase==='serve' && Date.now()<run.reveal ? run.menu.sides.slice(run.step):null,
      showing:run.phase==='serve' && Date.now()<run.reveal,step:run.step,
      turn:run.crew[run.step%2].job,seconds:Math.max(0,Math.ceil((run.end-Date.now())/1000))}:null});
}
async function marketRequest(p,msg){
  if(p.st.map!==harbour || !centreRules.validKey(msg.key))return;
  const reading=['vote','status'].includes(msg.action);
  if(reading && p.marketBusy)return;
  if(reading)p.marketBusy=true;
  try{
    const run=market, actor=run?.crew.find(q=>q.id===p.id && q.key===msg.key);
    if(['fish','serve','repair'].includes(msg.action) && msg.run!==run?.id)return;
    if(msg.action==='fish' && run?.phase==='prep' && actor?.job==='angler' && nearHarbour(p,785,260)){
      if(Date.now()-run.lastFish>=2500){run.fish=Math.min(2,run.fish+1);run.lastFish=Date.now();}
      return;
    }
    if(msg.action==='repair' && run?.phase==='prep' && actor?.job==='porter' && nearHarbour(p,run.x) && run.repair){
      run.repair=false;
      return;
    }
    if(msg.action==='serve' && run?.phase==='serve' && actor?.job===run.crew[run.step%2].job &&
       Date.now()>=run.reveal && nearHarbour(p,1700)){
      if(msg.item!==run.menu.sides[run.step]){
        run.reveal=Date.now()+3000;
        return;
      }
      if(++run.step===run.menu.sides.length){
        run.phase='saving';
        try {
          await saveMarket(run);
          run.phase='done';
          run.end=Date.now()+45000;
          mapBroadcast(harbour,{t:'marketFinished'});
        }catch(err){
          run.phase='serve';run.step--;
          throw err;
        }
      }
      return;
    }
    if(!['vote','status'].includes(msg.action))return;
    if(msg.action==='status' && Date.now()<(p.marketReadAt||0))return;
    p.marketReadAt=Date.now()+800;
    const world=await marketLedger(msg.key,msg.action==='vote');
    if(msg.action==='vote' && !market && nearHarbour(p,1700) && marketUnlocked(world)){
      if(marketVotes.get(p.id)===msg.key)marketVotes.delete(p.id);
      else if(![...marketVotes.values()].includes(msg.key))marketVotes.set(p.id,msg.key);
      const crew=[...marketVotes].filter(([id])=>nearHarbour(players.get(id),1700)).slice(0,2);
      if(crew.length===2){
        const id=randomUUID();
        market={id,crew:crew.map(([id,key],i)=>({id,key,job:i===0?'angler':'porter'})),
          phase:'prep',menu:marketMenus[Math.floor(Math.random()*marketMenus.length)],fish:0,lastFish:0,
          x:1000,repair:false,nextStop:1480,step:0,end:Date.now()+12*60000};
        marketVotes.clear();
      }
    }
    marketView(p,msg.key,world);
  }catch(err){
    console.warn('Harbour Night Market:',err.message);
    send(p.socket,{t:'marketError'});
  }finally{if(reading)p.marketBusy=false;}
}
let marketCache=null,marketCacheUntil=0;
async function marketLedger(key,refresh){
  if(!cloudLedger())return getCentre();
  if(!refresh && Date.now()<marketCacheUntil)return marketCache;
  marketCache=(await cloudCentreRequest(key)).world;
  marketCacheUntil=Date.now()+7500;
  return marketCache;
}
function recordMarket(world,run){
  const history=world.market||=( {lantern:false,paid:{},runs:{}} );
  const runs=history.runs||=( {} );
  if(runs[run.id])return false;
  history.lantern=true;runs[run.id]=true;
  for(const member of run.crew)history.paid[member.key]=(history.paid[member.key]||0)+1200;
  return true;
}
async function saveMarket(run){
  if(cloudLedger()){marketCache=(await cloudCentreRequest(run.crew[0].key,null,run)).world;marketCacheUntil=Date.now()+7500;return;}
  const world=structuredClone(getCentre());
  if(recordMarket(world,run))persistCentre(world);
}
function tickMarket(dt){
  for(const id of marketVotes.keys())if(!nearHarbour(players.get(id),1700))marketVotes.delete(id);
  const run=market;
  if(!run || run.phase==='saving')return;
  if(Date.now()>=run.end || (run.phase!=='done' && run.crew.some(q=>!players.has(q.id)))){
    market=null;
    return;
  }
  if(run.phase!=='prep')return;
  if(run.x<2400 && !run.repair && nearHarbour(players.get(run.crew[1].id),run.x,155)){
    run.x=Math.min(2400,run.x+dt*100);
    if(run.x>=run.nextStop && run.nextStop<2400){
      run.x=run.nextStop;run.repair=true;run.nextStop+=460;
    }
  }
  if(run.x>=2400 && run.fish>=2){
    run.phase='serve';run.reveal=Date.now()+6000;
  }
}
function openingSide(p,m){
  return Math.abs(p.st.x-m.x)<45 ? 0 : Math.sign(p.st.x-m.x);
}
function bossOpening(p,m,w,skill,damage){
  if(m.def.rank!=='boss' || m.baiting)return damage;
  if((m.exposedUntil||0)>w.time)return Math.round(damage*1.35);
  if(!m.cast || !skill || (m.openingReady||0)>w.time)return damage;
  const side=openingSide(p,m);
  if(!side || Math.abs(p.st.x-m.x)>770 || Math.abs(p.st.y-m.y)>350)return damage;
  const ally=m.flank?.cast===m.cast && players.get(m.flank.id);
  if(ally && ally!==p && ally.st.map===w.id && ally.st.hp>0 && !ally.st.paused &&
     openingSide(ally,m)===-side && Math.abs(ally.st.x-m.x)<=770 && Math.abs(ally.st.y-m.y)<=350){
    m.cast=null;
    m.exposedUntil=w.time+5;
    m.openingReady=w.time+18;
    (m.openingCrew||=new Set()).add(ally.id);
    m.openingCrew.add(p.id);
    mapBroadcast(w.id,{t:'bossFlanked',map:w.id,name:m.def.name});
    return Math.round(damage*1.35);
  }
  if(!ally || ally!==p){
    if(m.flank?.cast!==m.cast && mapPlayers(w.id).some(q=>q!==p && q.st.hp>0 && !q.st.paused && Math.abs(q.st.x-m.x)<=770 && Math.abs(q.st.y-m.y)<=350))
      m.cast.t=Math.min(m.cast.t,Math.max(0,m.cast.t-.10,m.cast.a.windup-.42));
    m.flank={cast:m.cast,id:p.id};
  }
  return damage;
}

const centreRules=require('./community');
const centrePath=process.env.GWEN_COMMUNITY_FILE || path.join(__dirname,'gwenstory-community.json');
let centreWorld;
function persistCentre(world){
  fs.mkdirSync(path.dirname(centrePath),{recursive:true});
  fs.writeFileSync(centrePath+'.tmp',JSON.stringify(world));
  fs.renameSync(centrePath+'.tmp',centrePath);
  centreWorld=world;
}
function getCentre(){
  if(!centreWorld){
    try {
      const saved=JSON.parse(fs.readFileSync(centrePath,'utf8'));
      if(saved.version!==1 || !centreRules.validKey(saved.id) || !saved.counts || !saved.donors)throw Error('Invalid centre save');
      centreWorld=saved;
    } catch(e){
      if(e.code!=='ENOENT')throw e;
      persistCentre(centreRules.fresh(randomUUID().replaceAll('-','')));
    }
  }
  return centreWorld;
}
// The account-enabled host shares one ledger across restarts and server instances.
async function cloudCentreRequest(key,order,marketRun){
  const url=process.env.SUPABASE_URL.replace(/\/$/,'')+'/rest/v1/gwen_community';
  const secret=process.env.SUPABASE_SECRET_KEY;
  const headers={apikey:secret,'Content-Type':'application/json',Prefer:'return=representation'};
  if(secret.startsWith('eyJ'))headers.Authorization='Bearer '+secret;
  async function rows(method,query,body){
    const result=await fetch(url+'?'+query,{method,headers,body:body && JSON.stringify(body),signal:AbortSignal.timeout(10000)});
    if(result.status===409)return [];
    if(!result.ok)throw Error('Check the gwen_community database setup.');
    return result.json();
  }
  for(let attempt=0;attempt<6;attempt++){
    let [row]=await rows('GET','id=eq.1&select=revision,payload');
    if(!row){
      [row]=await rows('POST','',{id:1,revision:1,payload:centreRules.fresh(randomUUID().replaceAll('-',''))});
      if(!row)continue;
    }
    const world=row.payload;
    if(marketRun){
      if(!recordMarket(world,marketRun))return {world};
      const saved=await rows('PATCH','id=eq.1&revision=eq.'+row.revision,{revision:row.revision+1,payload:world});
      if(saved.length)return {world};
      continue;
    }
    if(!order || order.world!==world.id)return {world};
    const previously=world.donors[key]?.receipts[order.id];
    const accepted=centreRules.donate(world,key,order);
    if(accepted && !previously){
      const saved=await rows('PATCH','id=eq.1&revision=eq.'+row.revision,{revision:row.revision+1,payload:world});
      if(!saved.length)continue;
    }
    return {world,receipt:{id:order.id,accepted},changed:accepted>0&&!previously};
  }
  throw Error('Town ledger is busy. Retry the pending receipt.');
}
async function communityRequest(p,msg){
  if(p.st.map!=='partyCottage'||!centreRules.validKey(msg.key))return;
  try{
    if(!process.env.GWEN_COMMUNITY_FILE && process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY){
      if(p.centreBusy)return;
      p.centreBusy=true;
      try{
        const result=await cloudCentreRequest(msg.key,msg.order);
        if(result.changed)mapBroadcast('partyCottage',{t:'centreChanged'});
        send(p.socket,{t:'centreState',key:msg.key,...centreRules.summary(result.world,msg.key),receipt:result.receipt});
      }finally{p.centreBusy=false;}
      return;
    }
    let world=getCentre(), receipt=null;
    if(msg.order && msg.order.world===world.id){
      const next=structuredClone(world);
      const accepted=centreRules.donate(next,msg.key,msg.order);
      if(accepted && !world.donors[msg.key]?.receipts[msg.order.id]){
        persistCentre(next);
        world=next;
        mapBroadcast('partyCottage',{t:'centreChanged'});
      }
      receipt={id:msg.order.id,accepted};
    }
    send(p.socket,{t:'centreState',key:msg.key,...centreRules.summary(world,msg.key),receipt});
  }catch(e){
    console.warn('Community centre:',e.message);
    send(p.socket,{t:'centreError',key:msg.key});
  }
}

const cottageDecorPath=path.join(__dirname,'gwenstory-cottage.json');
const cottageItems=new Set(['rug','plant','bookshelf','sofa','lamp','table','duck','divider']);
const cottageDecor=Array.from({length:16},()=>({item:'',rev:0}));
try {
  const saved=JSON.parse(fs.readFileSync(cottageDecorPath,'utf8'));
  if(Array.isArray(saved))saved.slice(0,16).forEach((slot,i)=>{
    if(slot&&(slot.item===''||cottageItems.has(slot.item))&&Number.isSafeInteger(slot.rev)&&slot.rev>=0)cottageDecor[i]=slot;
  });
}catch(e){if(e.code!=='ENOENT')console.warn('Could not read cottage decorations:',e.message);}
function sendCottageDecor(){
  mapBroadcast('partyCottage',{t:'cottageDecor',slots:cottageDecor});
}
function changeCottageDecor(p,m){
  if(p.st.map!=='partyCottage'||p.st.hp<=0||!Number.isInteger(m.slot)||!cottageDecor[m.slot]||
    !(m.item===''||cottageItems.has(m.item)))return;
  if(m.rev!==cottageDecor[m.slot].rev){sendCottageDecor();return;}
  const previous=cottageDecor[m.slot];
  cottageDecor[m.slot]={item:m.item,rev:previous.rev+1};
  try{
    fs.writeFileSync(cottageDecorPath+'.tmp',JSON.stringify(cottageDecor));
    fs.renameSync(cottageDecorPath+'.tmp',cottageDecorPath);
  }catch(e){
    cottageDecor[m.slot]=previous;
    send(p.socket,{t:'partyFeatureNotice',text:'Cottage furniture could not be saved.'});
  }
  sendCottageDecor();
}
function sendSharedQuestClue(p,m){
  if(!p.st.map||p.st.hp<=0||m.map!==p.st.map||typeof m.quest!=='string'||
    !p.st.activeQuests?.includes(m.quest)||typeof m.key!=='string'||
    !/^@(?:f:[A-Za-z0-9_]+:\d+|t:[A-Za-z0-9_]+|v:[A-Za-z0-9_]+)$/.test(m.key))return;
  if(m.key.startsWith('@f:')&&!m.key.startsWith('@f:'+p.st.map+':'))return;
  if(m.key.startsWith('@v:')&&m.key!=='@v:'+p.st.map)return;
  for(const q of mapPlayers(p.st.map)){
    if(q!==p&&q.st.hp>0&&q.st.activeQuests?.includes(m.quest)){
      send(q.socket,{t:'sharedQuestClue',map:p.st.map,quest:m.quest,key:m.key,name:p.name});
    }
  }
}
function applyPartyCombo(p,m,w,damage,skill){
  if(!skill||m.dead||!mapPlayers(w.id).some(q=>q.id!==p.id&&q.st.hp>0&&!q.st.paused))return damage;
  const mark=m.comboMark;
  if((m.comboReady||0)>w.time)return damage;
  if(mark&&mark.until>w.time){
    if(mark.id===p.id)return damage;
    const ally=players.get(mark.id);
    if(!ally||ally.st.map!==w.id||ally.st.hp<=0||ally.st.paused)return damage;
    m.comboMark=null;m.comboReady=w.time+6;
    const titles={mage:'Spellburst',warrior:'Sundering Strike',ranger:'Crossfire',rogue:'Shadow Follow-up'};
    const bonus=damage;
    let title=titles[ally.job]||'Team Strike';
    if(ally.subJob==='fireMage'&&p.job==='warrior'){
      title='Flame Sweep';
      const nearby=w.monsters.filter(q=>q!==m&&!q.dead&&!q.def.rank&&Math.abs(q.x-m.x)<=200&&Math.abs(q.y-m.y)<=100).slice(0,3);
      for(const q of nearby)hitMob(p,{map:w.id,id:q.uid,damage:Math.max(1,Math.round(damage*.5)),kb:0},true);
    }else if(ally.job==='warrior'&&p.job==='rogue'){
      title='Guard Break';m.guardBrokenUntil=w.time+6;
    }
    mapBroadcast(w.id,{t:'partyCombo',map:w.id,id:m.uid,x:m.x,y:m.y-m.def.h*.5,title,bonus});
    return damage+bonus;
  }
  m.comboMark={id:p.id,until:w.time+4};
  mapBroadcast(w.id,{t:'partyComboMark',map:w.id,id:m.uid,owner:p.id});
  return damage;
}
Object.assign(MAPS.partyCottage,{width:2560,platforms:[{x:0,y:940,w:2560,solid:true},{x:200,y:745,w:2220}],ladders:[{x:1200,top:745,bottom:940}]});
Object.assign(MAPS.gwenTown,{"width":3650,"platforms":[{"x":0,"y":980,"w":3650,"solid":true},{"x":2046,"y":890,"w":130,"legs":980},{"x":2159,"y":800,"w":375,"legs":980}],"ladders":[{"x":2512,"top":800,"bottom":980}]});
Object.assign(MAPS,{windlassWalk:{"id":"windlassWalk","width":2200,"height":1140,"platforms":[{"x":0,"y":980,"w":2200,"solid":true},{"x":890,"y":730,"w":1080},{"x":680,"y":976,"w":210}],"ladders":[],"spawns":[]}});
let windlass=null;
function tickWindlass(dt,announce){
  const visitors=mapPlayers('windlassWalk');
  if(!visitors.length){windlass=null;return;}
  windlass??={y:976,ladder:false,crank:false,rider:null,raised:false,claimed:new Set()};
  const s=windlass, active=visitors.filter(p=>p.st.hp>0&&!p.st.paused);
  const crank=active.find(p=>Math.abs(p.st.x-345)<=48&&Math.abs(p.st.y-980)<=35);
  const onLift=p=>p.st.x>=676&&p.st.x<=894&&Math.abs(p.st.y-s.y)<=58;
  s.crank=!!crank;
  if(!s.raised&&crank){
    const rider=active.find(p=>p!==crank&&onLift(p));
    if(rider&&s.y>940)s.rider=rider.id;
    if(rider?.id===s.rider&&s.y<=754)s.raised=true;
  }
  const target=s.ladder||crank?730:976;
  s.y=approach(s.y,target,88*dt);
  if(s.raised&&active.some(p=>p.id===s.rider&&Math.abs(p.st.x-1310)<=52&&Math.abs(p.st.y-730)<=35))s.ladder=true;
  if(s.ladder)for(const p of active){
    if(Math.abs(p.st.x-1760)<=45&&Math.abs(p.st.y-730)<=35&&!s.claimed.has(p.id)){
      s.claimed.add(p.id);send(p.socket,{t:'windlassTreasure'});
    }
  }
  if(announce)mapBroadcast('windlassWalk',{t:'windlassState',y:s.y,ladder:s.ladder,crank:s.crank,raised:s.raised});
}
function tickWardenBait(w,progress,active,dt){
  const m=w.monsters.find(m=>m.def.id==='amberrootWarden'&&!m.dead);
  const seals=progress.seals;
  if(!m||!seals)return;
  const alive=mapPlayers(w.id).filter(p=>p.st.hp>0).sort((a,b)=>a.id-b.id);
  seals.duo=alive.length===2;
  const s=progress.bait??={phase:'wait',left:4,target:0,last:0,pillar:900,dir:0,from:0,aim:0};
  if(!seals.duo){
    if(m.baiting){m.baiting=false;m.chargeT=0;m.vx=0;}
    s.phase='wait';s.left=4;s.target=0;seals.open=0;return;
  }
  if(m.spawnTimer>0||w.time-(m.lastHit??-99)>25&&s.phase==='wait')return;
  s.left-=dt;
  if(s.phase==='exposed'){
    seals.open=Math.max(0,s.left);
    if(s.left<=0){s.phase='wait';s.left=4;m.baiting=false;}
    return;
  }
  if(s.phase==='wait'&&s.left<=0){
    const target=alive.find(p=>p.id!==s.last);
    if(!target)return;
    s.target=target.id;s.last=target.id;s.pillar=m.x>=1225?900:1550;
    s.phase='windup';s.left=2.85;
    m.baiting=true;m.cast=null;m.chargeT=0;m.vx=0;m.hurtTimer=.2;
    return;
  }
  if(s.phase==='windup'){
    m.hurtTimer=.2;
    if(s.left>0)return;
    const target=active.find(p=>p.id===s.target);
    if(!target){s.phase='wait';s.left=4;m.baiting=false;return;}
    s.from=m.x;s.aim=target.x;s.dir=Math.sign(s.aim-s.from)||1;s.phase='charge';s.left=1.7;
    m.hurtTimer=0;m.chargeDir=s.dir;m.chargeSpeed=510;m.chargeT=1.7;
    m.chargeDmg=Math.round(m.def.damage*1.15);
    return;
  }
  if(s.phase==='charge'){
    const aimedPast=(s.pillar-s.from)*s.dir>0&&(s.aim-s.pillar)*s.dir>=35;
    if(aimedPast&&(m.x-s.pillar)*s.dir>=-35){
      m.x=s.pillar-s.dir*35;m.vx=0;m.chargeT=0;m.hurtTimer=9;
      s.phase='exposed';s.left=9;seals.open=9;return;
    }
    if(s.left<=0||m.chargeT<=0){m.baiting=false;s.phase='wait';s.left=4;}
  }
}
// Keep the rotation and hit zones identical in the local game and LAN server.
const BOSS_PATTERNS = {
  quickSweep: { label: 'Quick Sweep: jump or move behind the boss.', cue: 'QUICK SWEEP · JUMP', windup: .62, every: 4.6, color: '#ff824c' },
  reverseSweep: { label: 'Reverse Sweep: jump again or switch sides.', cue: 'REVERSE SWEEP', windup: .7, color: '#ffae54' },
  skybrand: { label: 'Skybrand: step out of the marked column.', cue: 'SKYBRAND · MOVE', windup: .76, every: 5.1, color: '#ed75c9' },
  groundBreak: { label: 'Ground Break: jump over the glowing floor.', cue: 'JUMP', windup: 1.2, every: 4.4, color: '#ff865d' },
  risingPillars: { label: 'Rising Pillars: leave the marked column.', cue: 'MOVE OUT', windup: 1.35, every: 4.8, color: '#ff78bc' },
  closingWalls: { label: 'Closing Walls: step into the gap or outside both walls.', cue: 'FIND THE GAP', windup: 1.45, every: 5, color: '#ffc46f' },
};

Object.assign(BOSS_PATTERNS,BossSignatures.patterns);

function addBossPatterns(monsters) {
  for (const boss of Object.values(monsters)) {
    if (!boss.rank) continue;
    const attacks = boss.attacks || (boss.attacks = []);
    const main = attacks[0]?.type;
    const first = main === 'slam' ? 'risingPillars' : main === 'charge' ? 'groundBreak' : 'closingWalls';
    const types = boss.rank === 'boss' && boss.level >= 40
      ? [first, first === 'groundBreak' ? 'risingPillars' : 'groundBreak']
      : [first];
    const damage = Math.max(1, boss.damage || 0, ...attacks.map(a => a.dmg || 0));
    for (const type of types) {
      attacks.push({ ...BOSS_PATTERNS[type], type, dmg: Math.round(damage * 0.8) });
    }
  }
}

function bossPatternZones(m, a, cast = m.cast) {
  const x = m.netX ?? m.x;
  const floor = m.zone.y;
  if (a.type === 'quickSweep' || a.type === 'reverseSweep') {
    const origin = cast?.originX ?? x;
    const dir = cast?.dir || m.facing || 1;
    return [{ x: dir > 0 ? origin : origin - 360, y: floor - 56, w: 360, h: 64 }];
  }
  if (a.type === 'skybrand') {
    const target = cast?.targetX ?? x;
    const width = m.enraged ? 180 : 144;
    return [{ x: target - width / 2, y: Math.min(floor, m.y) - 390, w: width, h: 398 + Math.max(0, floor - m.y) }];
  }
  const signature=BossSignatures.zones(m,a.type,cast);
  if(signature)return signature;
  if (a.type === 'groundBreak') return [{ x: x - 275, y: floor - 32, w: 550, h: 40 }];
  if (a.type === 'risingPillars') return [{ x: x - 110, y: floor - 350, w: 220, h: 358 }];
  return [
    { x: x - 335, y: floor - 350, w: 265, h: 358 },
    { x: x + 70, y: floor - 350, w: 265, h: 358 },
  ];
}

function bossPatternHits(p, zones) {
  return zones.some(z => p.x >= z.x && p.x < z.x + z.w && p.y >= z.y && p.y < z.y + z.h);
}

function bossPatternImpact(a, zones) {
  game.effects.push({ type: 'bossPattern', zones, color: a.color, t: 0, dur: 0.38 });
}

for (const {id, enemy, ...map} of endgameMaps) {
  MAPS[id] = {...map,id};
  if (enemy) {
    const {base, ...stats} = enemy;
    MONSTERS[enemy.id] = {...MONSTERS[base], ...stats};
  }
}
addBossPatterns(MONSTERS);

// These drops were originally added by client-only crafting and archive scripts.
const sharedDropSources = {
  clockworkPrism: [['toySoldier',.01],['paperCrane',.01],['tickTock',.01],['gearling',.01],['blockKing',.05],['chronos',.05]],
  tome_canopyStride: [['dewWisp',.006]],
  tome_amberResolve: [['crownKeeper',.18]],
  tome_tidalPrecision: [['saltglassCrab',.006]],
  tome_astralFocus: [['astralSentinel',.006]],
  tome_eclipseWisdom: [['eclipseRegent',.18]],
  blueprint_tuskbone: [['wildBoar',.035],['rockGolem',.055]],
  blueprint_moonsilver: [['moonBat',.028],['lunarMatriarch',.60]],
  blueprint_frostforged: [['frostBoar',.022],['tuskhorn',.60]],
  blueprint_inferno: [['cinderKing',.28],['ignis',.70]],
  blueprint_eternity: [['tickTock',.025],['chronos',.70]],
  blueprint_starleaf: [['crownMoth',.028],['crownKeeper',.65]],
  blueprint_astral: [['astralSentinel',.035],['eclipseRegent',.65]],
  blueprint_eclipse: [['eclipseRegent',1]],
};
for (const [item, sources] of Object.entries(sharedDropSources)) {
  for (const [monster, chance] of sources) {
    const drops = MONSTERS[monster].drops ||= [];
    if (!drops.some(drop => drop.item === item)) drops.push({ item, chance });
  }
}

  // Saltglass adds elevated guard packs while retaining the duo puzzle rooms.
  const saltglassHall = MAPS.skyDungeon1;
  for (const [x,y,w] of [[470,810,440],[1280,790,460]]) {
    saltglassHall.platforms.push({x,y,w});
    saltglassHall.ladders.push({x:x+120,top:y,bottom:940});
    saltglassHall.spawns.push({monster:'cloudbreakGuard',x1:x+45,x2:x+w-45,y,count:2});
  }
  const saltglassWarden = MONSTERS.cloudbreakWarden;
  saltglassWarden.attacks.push({type:'volley',every:6.8,windup:1,count:7,spread:.21,speed:470,dmg:610,color:'#a6f2e9'});
  for (const [warden, guard] of [['cloudbreakWarden','cloudbreakGuard'],['amberrootWarden','amberrootGuard']]) {
    MONSTERS[warden].attacks.push({type:'summon',every:10,windup:1.15,monster:guard,count:2,max:4,color:'#d8ccff'});
  }
for (const boss of Object.values(MONSTERS)) {
    if (!boss.rank) continue;
    const late = boss.level > 30;
    const power = late ? 1.4 : 1.06;
    boss.hp = Math.round(Math.round(boss.hp * (late ? 1.5 : 1.12)) * .8);
    const baselineDamage = Math.max(1,boss.damage||0,...(boss.attacks||[]).map(attack=>attack.dmg||0));
    boss.damage = Math.round(Math.round(boss.damage * power) * 1.25);
    const {moves,echoes}=BossSignatures.attacks(boss,BOSS_PATTERNS,baselineDamage);
    boss.attacks=[...(boss.attacks||[])];
    boss.attacks.splice(1,0,moves[0]);
    boss.attacks.splice(Math.min(4,boss.attacks.length),0,moves[1]);
    boss.attacks.push(...echoes);
    boss.attacks = boss.attacks.map(attack => BossSignatures.hasten({...attack,
      ...(attack.dmg == null ? {} : {dmg:Math.round(Math.round(attack.dmg * power) * 1.25)}),
      ...(attack.every == null ? {} : {every:attack.every * (late ? .78 : .91)}),
    }));
  }

function warriorTaunt(p) {
  const world = worlds.get(p.st.map), now = Date.now();
  if (!world || p.job !== 'warrior' || p.st.hp <= 0 || p.st.paused || now < (p.tauntReady || 0)) return;
  p.tauntReady = now + 10000;
  for (const m of world.monsters) {
    if (m.dead || Math.abs(m.x-p.st.x)>490 || Math.abs(m.y-p.st.y)>220) continue;
    m.tauntBy=p.id; m.tauntUntil=world.time+5; m.facing=Math.sign(p.st.x-m.x)||m.facing;
  }
}

function applyRangerDebuff(m, kind, damage, p, world) {
  if (!['stun','poison','push'].includes(kind) || (m.debuffReady?.[kind] || 0) > world.time) return;
  m.debuffReady ??= {};
  m.debuffReady[kind]=world.time+({stun:10,poison:8,push:7})[kind];
  if (kind==='stun' && !m.def.rank) m.stunUntil=world.time+1.25;
  if (kind==='poison') m.poison={next:world.time+1,ticks:3,damage:Math.max(1,Math.round(damage*.2)),by:p.id};
  if (kind==='push' && !m.def.rank) { m.vx=Math.sign(m.x-p.st.x||1)*650; m.hurtTimer=.35; }
}

function tickPoison(m) {
  const poison=m.poison, p=players.get(poison.by);
  if (!p || p.st.map!==game.id || p.st.hp<=0) { m.poison=null; return; }
  poison.next=game.time+1;
  if (--poison.ticks===0) m.poison=null;
  hitMob(p,{map:game.id,id:m.uid,damage:poison.damage,kb:0},true);
}

for(const monster of Object.values(MONSTERS)) if(!monster.rank) monster.hp=Math.ceil(monster.hp*1.30);
let fieldSerial=0;
function tickFieldHunt(w, occupied) {
  if(w.field && w.time>=w.field.end) {
    w.field=null;
    w.nextField=w.time+rand(60,100);
  }
  if(!occupied || w.map.dungeon) return;
  if(w.field?.route) {
    const e=w.field, x=e.route[e.killed];
    const arrivals=mapPlayers(w.id).filter(p=>p.st.hp>0&&!p.st.paused&&Math.abs(p.st.x-x)<=65&&Math.abs(p.st.y-e.floor)<=65);
    if(arrivals.length) recordFieldStep(w,arrivals.map(p=>p.id));
    return;
  }
  if(w.field) return;
  if(w.fieldSpecies===undefined) {
    w.fieldSpecies=[...new Set(w.map.spawns.map(z=>z.monster))].map(id=>MONSTERS[id]).filter(d=>d&&!d.rank&&!d.evtOnly);
    w.nextField=w.time+rand(25,50);
  }
  if(!w.fieldSpecies.length || w.time<w.nextField) return;
  const roll=Math.random(), targeted=roll<.36;
  const ground=w.map.platforms.find(pl=>pl.solid);
  const survey=roll>.70 && ground && ground.w>600;
  const route=survey?[.22,.78,.5].map(frac=>Math.round(ground.x+ground.w*frac)):null;
  if(route && Math.random()<.5) route.reverse();
  const species=w.fieldSpecies[Math.floor(Math.random()*w.fieldSpecies.length)];
  const level=targeted?species.level:Math.round(w.fieldSpecies.reduce((n,d)=>n+d.level,0)/w.fieldSpecies.length);
  w.field={id:++fieldSerial,target:targeted?species.id:null,name:survey?'Survey the trail':targeted?'Hunt '+species.name:'Defeat field monsters', route,floor:ground?.y,
    level,killed:0,total:survey||targeted?3:5,end:w.time+90,contributors:new Set()};
}
function fieldStatus(w) {
  const e=w.field;
  return e?{id:e.id,name:e.name,checkpoint:e.route?.[e.killed],killed:e.killed,total:e.total,dur:90,t:90-(e.end-w.time)}:null;
}
function advanceFieldHunt(w,m) {
  const e=w.field;
  if(!e || e.route || w.time>=e.end || m.def.rank || m.summoned || (e.target && e.target!==m.def.id)) return;
  recordFieldStep(w,m.contributors);
}
function recordFieldStep(w,contributors) {
  const e=w.field;
  for(const id of contributors) e.contributors.add(id);
  if(++e.killed<e.total) return;
  w.field=null;
  w.nextField=w.time+rand(60,100);
  for(const p of mapPlayers(w.id)) if(e.contributors.has(p.id) && p.st.hp>0)
    send(p.socket,{t:'fieldClear',map:w.id,level:e.level});
}
let lastTick=Date.now(),snapT=0;
function worldTick(){const now=Date.now(),dt=Math.min(.1,(now-lastTick)/1000);lastTick=now;snapT+=dt;expireDungeonPasses(now);tickRescues(now);tickTrades(now);tickPartySpaces(dt,snapT>=.075);tickWindlass(dt,snapT>=.075);tickMarket(dt);for(const [id,w] of worlds){const present=mapPlayers(id);game=w;syncParty(w);w.time+=dt;active=present.filter(p=>p.st.hp>0&&!p.st.paused).map(p=>({id:p.id,x:p.st.x,y:p.st.y,w:26,h:60,invuln:Math.max(0,((p.hitUntil||0)-now)/1000),ghost:p.st.ghost?1:0}));w.state=active.length?'playing':'dead';w.player=active[0]||null;tickFieldHunt(w,active.length);w.particles=[];if(present.length||w.respawns.length||w.monsters.some(m=>m.dead||m.hp<m.def.hp))updateMonsters(dt);for(const m of w.monsters){if(m.dead||!(m.chargeT>0))continue;if((m.x<=m.zone.x1+1&&m.chargeDir<0)||(m.x>=m.zone.x2-1&&m.chargeDir>0)){m.chargeT=0;m.vx=0;m.atkCd=Math.max(m.atkCd||0,1.2);}}tickDungeons(w,active,dt,snapT>=.075&&present.length);if(snapT>=.075){if(present.length)mapBroadcast(id,snapshot(w));else w.effects=[];}}if(snapT>=.075)snapT=0;}

const worldTimer=setInterval(worldTick,33); worldTimer.unref();
const heartbeat = setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive=false; ws.ping(); } },30000);
heartbeat.unref();
server.on('error', err => { console.error(err.code === 'EADDRINUSE' ? 'Port already in use. Stop the previous server or change PORT.' : err.message); process.exit(1); });
server.listen(port,'0.0.0.0',()=>{
  console.log('Gwenstory co-op: server-owned enemies and shared boss fights');
  console.log('Serving: '+path.basename(gamePath));
  console.log('On this computer: http://localhost:'+server.address().port);
  for(const addresses of Object.values(os.networkInterfaces())) for(const a of addresses||[]) if(a.family==='IPv4'&&!a.internal) console.log('LAN join address: http://'+a.address+':'+server.address().port);
  console.log('Keep this window open while playing. Press Ctrl+C to stop.');
});
