/* Boss signatures shared by the solo client and the authoritative co-op server. */
const BossSignatures = (() => {
  const patterns = {
    moonRing: { label:'Moon Ring: close in or retreat past the ring.', cue:'MOON RING · STEP IN OR OUT', windup:.84, every:4.8, color:'#b4a0ff', power:.9 },
    crystalRail: { label:'Crystal Rails: dodge between the marked columns.', cue:'CRYSTAL RAILS · FIND A GAP', windup:.8, every:4.8, color:'#77dfef', power:1.05 },
    batDive: { label:'Bat Dive: stay low or leave the marked airspace.', cue:'BAT DIVE · STAY LOW', windup:.68, every:4.4, color:'#c79cff', power:.94 },
    frostWake: { label:'Frost Wake: jump clear of the freezing ground.', cue:'FROST WAKE · JUMP', windup:.64, every:4.4, color:'#a5e8ff', power:1, follow:'frostRebound' },
    frostRebound: { label:'Ice Break: land before the overhead burst.', cue:'ICE BREAK · LAND', windup:1.05, color:'#d5f2ff', power:.9 },
    emberVents: { label:'Ember Vents: dodge between three eruptions.', cue:'EMBER VENTS · FIND A GAP', windup:.78, every:4.75, color:'#ff914a', power:1.08, follow:'ventShift' },
    ventShift: { label:'Vent Shift: the gaps move after the first eruption.', cue:'VENT SHIFT · MOVE', windup:.85, color:'#ffcc67', power:1 },
    windShear: { label:'Wind Shear: get low or leave the streak of wind.', cue:'WIND SHEAR · STAY LOW', windup:.72, every:4.5, color:'#9af0c8', power:.92 },
    lightningFork: { label:'Lightning Fork: stay between the two marked bolts or move out.', cue:'LIGHTNING FORK · FIND A GAP', windup:.75, every:4.6, color:'#f8da72', power:1.15 },
    fallingBlocks: { label:'Falling Blocks: leave the marked columns before landing.', cue:'FALLING BLOCKS · MOVE', windup:.82, every:4.8, color:'#ff9ab5', power:1.04 },
    timeEcho: { label:'Time Echo: leave the mark and stay clear for the replay.', cue:'TIME ECHO · MOVE', windup:.66, every:4.5, color:'#f8ce7b', power:1.08, follow:'echoReplay' },
    echoReplay: { label:'Echo Replay: the same mark strikes again.', cue:'ECHO REPLAY · STAY CLEAR', windup:1.05, color:'#ffe7a4', power:1.15 },
    rootSnare: { label:'Root Snare: jump off either marked patch.', cue:'ROOT SNARE · JUMP', windup:.7, every:4.6, color:'#a7dc76', power:.96 },
    eclipseGate: { label:'Eclipse Gate: leave the centre before the light closes in.', cue:'ECLIPSE GATE · MOVE OUT', windup:.82, every:4.6, color:'#da81ff', power:1.16, follow:'eclipseReturn' },
    eclipseReturn: { label:'Eclipse Return: get into the central gap.', cue:'ECLIPSE RETURN · MOVE IN', windup:.92, color:'#ff9fdd', power:1.18 },
  };
  const profiles = {
    lunarMatriarch:['moonRing','skybrand'],
    gemGuardian:['crystalRail','quickSweep'],
    nocturna:['batDive','moonRing'],
    tuskhorn:['frostWake','quickSweep'],
    trialGuardian:['quickSweep','skybrand'],
    cinderKing:['emberVents','quickSweep'],
    ignis:['emberVents','fallingBlocks'],
    nimbusTitan:['windShear','skybrand'],
    stormwing:['lightningFork','windShear'],
    blockKing:['fallingBlocks','quickSweep'],
    chronos:['timeEcho','fallingBlocks'],
    rootSentinel:['rootSnare','crystalRail'],
    crownKeeper:['rootSnare','moonRing'],
    cloudbreakWarden:['lightningFork','crystalRail'],
    amberrootWarden:['rootSnare','quickSweep'],
    eclipseRegent:['eclipseGate','timeEcho'],
  };

  function attacks(boss, definitions, damage) {
    const types = profiles[boss.id] || ['skybrand','quickSweep'];
    const moves = types.map(type => ({
      ...definitions[type], type,
      dmg:Math.round(damage*(definitions[type].power ?? (type==='skybrand'?1.12:.98))),
      ...(type==='quickSweep'?{follow:'reverseSweep'}:{}),
    }));
    const echoes = moves.filter(move=>move.follow).map(move=>{
      const type=move.follow, def=definitions[type];
      return {...def,type,followup:true,dmg:def.power==null?move.dmg:Math.round(damage*def.power)};
    });
    return {moves,echoes};
  }

  function zones(monster, type, cast) {
    const origin=cast?.originX ?? monster.netX ?? monster.x;
    const marked=cast?.targetX ?? origin;
    const floor=monster.zone.y;
    const high=floor-420;
    const column=(center,width)=>({x:center-width/2,y:high,w:width,h:floor-high+8});
    const ground=(center,width)=>({x:center-width/2,y:floor-50,w:width,h:58});
    const overhead=(center,width)=>({x:center-width/2,y:high,w:width,h:floor-high-52});
    const columns=(center,offsets,width)=>offsets.map(offset=>column(center+offset,width));
    switch(type){
      case 'moonRing': return columns(origin,[-201,201],174);
      case 'crystalRail': return columns(marked,[-176,0,176],105);
      case 'batDive': return [overhead(marked,380)];
      case 'frostWake': return [ground(origin,600)];
      case 'frostRebound': return [overhead(origin,600)];
      case 'emberVents': return columns(marked,[-190,0,190],112);
      case 'ventShift': return columns(marked,[-285,-95,95,285],106);
      case 'windShear': return [overhead(origin+(cast?.dir||1)*170,440)];
      case 'lightningFork': return columns(marked,[-118,118],110);
      case 'fallingBlocks': return columns(marked,[-230,0,230],145);
      case 'timeEcho':
      case 'echoReplay': return [column(marked,130)];
      case 'rootSnare': return [ground(marked,174),ground(marked+(cast?.dir||1)*235,174)];
      case 'eclipseGate': return [column(origin,224)];
      case 'eclipseReturn': return columns(origin,[-215,215],198);
      default: return null;
    }
  }
  function hasten(attack) {
    return {
      ...attack,
      ...(attack.windup == null ? {} : {windup:Math.max(.44,attack.windup*.75)}),
      ...(attack.every == null ? {} : {every:attack.every*.8}),
    };
  }
  return {patterns,attacks,zones,hasten};
})();
if(typeof module==='object' && module.exports)module.exports=BossSignatures;
