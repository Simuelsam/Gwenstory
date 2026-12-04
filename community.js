/* Restoration rules shared by the offline game and the co-op server. */
const CommunityCentre = (() => {
  const rooms=[
    {name:'Willowbrook Pantry', work:'Stock the shelves', restored:'Pantry stocked', rate:12, items:{mushroomCap:90,acornCap:60,duckFeather:30}},
    {name:'Harbour Workshop', work:'Rebuild the workbench', restored:'Workshop open', rate:25, items:{rockFragment:90,boarTusk:60,crystalShard:45}},
    {name:'Mountain Hearth', work:'Repair the chimney', restored:'Hearth rekindled', rate:50, items:{frostPelt:90,magmaIngot:18,gemCore:4}},
    {name:'Starlight Reading Room', work:'Restore the lanterns and bindings', restored:'Reading room open', rate:90, items:{lanternResin:90,starleafSilk:60,astralAlloy:24}},
    {name:'Sky Conservatory', work:'Fill the cloud garden with light', restored:'Conservatory in bloom', rate:55, addition:true, items:{cloudFluff:75,starDust:60,stormFeather:3}},
    {name:'Clockwork Exhibit', work:'Reassemble the Toyland display', restored:'Exhibit running', rate:70, addition:true, items:{toyGear:90,springCoil:45,kingsBlock:3}}
  ];
  const legacyGoals = {
    mushroomCap:30,acornCap:20,duckFeather:10,rockFragment:30,boarTusk:20,crystalShard:15,
    frostPelt:30,magmaIngot:6,gemCore:2,lanternResin:30,starleafSilk:20,astralAlloy:8,
    cloudFluff:25,starDust:20,stormFeather:1,toyGear:30,springCoil:15,kingsBlock:1,
  };
  const newGoals=Object.assign({},...rooms.map(room=>room.items));
  const validKey=id=>typeof id==='string' && /^[a-f0-9]{32}$/.test(id);
  const fresh=id=>({version:1,id,counts:{},donors:{},goals:{...newGoals}});
  function targets(world) {
    if(world.goals)return world.goals;
    const goals={...newGoals};
    for(const room of rooms){
      const ids=Object.keys(room.items);
      if(ids.every(id=>world.counts[id]>=legacyGoals[id]))
        for(const id of ids)goals[id]=legacyGoals[id];
    }
    return goals;
  }
  const complete=(counts,room,goals=room.items)=>Object.keys(room.items).every(id=>counts[id]>=goals[id]);
  function summary(world,key) {
    const donor=world.donors[key], units=donor?.units||{};
    const goals=targets(world);
    let gold=0;
    for(const room of rooms){
      let n=0;
      for(const id of Object.keys(room.items)) n+=units[id]||0;
      gold+=n*room.rate;
      if(n && complete(world.counts,room,goals))gold+=room.addition?1500:500;
    }
    const original=rooms.filter(r=>!r.addition);
    const helpedOriginal=original.some(r=>Object.keys(r.items).some(id=>units[id]>0));
    const restored=helpedOriginal && original.every(r=>complete(world.counts,r,goals));
    return {world:world.id,lantern:!!world.market?.lantern,counts:{...world.counts},goals:{...goals},units:{...units},gold:gold+(restored?2500:0),restored};
  }
  // Each receipt is private to a character. A retry returns the original result.
  function donate(world,key,order) {
    if(!validKey(key)||!order||!validKey(order.id)||order.world!==world.id||
       !Number.isSafeInteger(order.qty)||order.qty<1||order.qty>100) throw Error('Invalid contribution.');
    const room=rooms.find(r=>Object.hasOwn(r.items,order.item));
    if(!room) throw Error('Unknown bundle item.');
    const donor=world.donors[key];
    const prior=donor?.receipts[order.id];
    if(prior) {
      if(prior.item!==order.item || prior.qty!==order.qty) throw Error('Contribution receipt mismatch.');
      return prior.accepted;
    }
    const used=world.counts[order.item]||0;
    const goals=targets(world);
    const accepted=Math.max(0,Math.min(order.qty,goals[order.item]-used));
    if(accepted>0){
      world.goals=goals;
      const record=world.donors[key]||=( {units:{},receipts:{}} );
      world.counts[order.item]=used+accepted;
      record.units[order.item]=(record.units[order.item]||0)+accepted;
      record.receipts[order.id]={item:order.item,qty:order.qty,accepted};
    }
    return accepted;
  }
  return {rooms,validKey,fresh,targets,complete,summary,donate};
})();
if(typeof module==='object' && module.exports) module.exports=CommunityCentre;
