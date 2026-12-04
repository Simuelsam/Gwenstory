/* Restoration rules shared by the offline game and the co-op server. */
const CommunityCentre = (() => {
  const rooms=[
    {name:'Willowbrook Pantry', work:'Stock the shelves', restored:'Pantry stocked', rate:12, items:{mushroomCap:30,acornCap:20,duckFeather:10}},
    {name:'Harbour Workshop', work:'Rebuild the workbench', restored:'Workshop open', rate:25, items:{rockFragment:30,boarTusk:20,crystalShard:15}},
    {name:'Mountain Hearth', work:'Repair the chimney', restored:'Hearth rekindled', rate:50, items:{frostPelt:30,magmaIngot:6,gemCore:2}},
    {name:'Starlight Reading Room', work:'Restore the lanterns and bindings', restored:'Reading room open', rate:90, items:{lanternResin:30,starleafSilk:20,astralAlloy:8}}
  ];
  const validKey=id=>typeof id==='string' && /^[a-f0-9]{32}$/.test(id);
  const fresh=id=>({version:1,id,counts:{},donors:{}});
  const complete=(counts,r)=>Object.entries(r.items).every(([id,n])=>counts[id]===n);
  function summary(world,key) {
    const donor=world.donors[key], units=donor?.units||{};
    let gold=0, total=0;
    for(const room of rooms){
      let n=0;
      for(const id of Object.keys(room.items)) n+=units[id]||0;
      total+=n;
      gold+=n*room.rate+(n && complete(world.counts,room)?500:0);
    }
    const restored=rooms.every(r=>complete(world.counts,r));
    return {world:world.id,lantern:!!world.market?.lantern,counts:{...world.counts},units:{...units},gold:gold+(total && restored?2500:0),restored};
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
    const accepted=Math.min(order.qty,room.items[order.item]-used);
    if(accepted>0){
      const record=world.donors[key]||=( {units:{},receipts:{}} );
      world.counts[order.item]=used+accepted;
      record.units[order.item]=(record.units[order.item]||0)+accepted;
      record.receipts[order.id]={item:order.item,qty:order.qty,accepted};
    }
    return accepted;
  }
  return {rooms,validKey,fresh,complete,summary,donate};
})();
if(typeof module==='object' && module.exports) module.exports=CommunityCentre;
