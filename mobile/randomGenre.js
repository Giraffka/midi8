const {GENRES,PPQ}=require('./engine');

const {maxProjectTicks}=require('./meter');

function rollGenre(current,durationSeconds,random=Math.random,timeSignature) {
  const ceiling=durationSeconds ? Math.min(300,Math.floor(maxProjectTicks(timeSignature)*60/(PPQ*durationSeconds))) : 300;
  if (ceiling<30) return null;
  let pool=GENRES.filter(genre=>Math.ceil(genre.bpm*.88)<=ceiling);
  if (!pool.length) pool=[GENRES.reduce((slowest,genre)=>genre.bpm<slowest.bpm?genre:slowest)];
  if (pool.length>1) pool=pool.filter(genre=>genre.id!==current);
  const selected=pool[Math.floor(random()*pool.length)];
  const high=Math.min(ceiling,Math.round(selected.bpm*1.12));
  const low=Math.min(high,Math.max(30,Math.ceil(selected.bpm*.88)));
  return {genre:selected.id,bpm:low+Math.floor(random()*(high-low+1)),key:Math.floor(random()*12),
    mode:random()<.7?'minor':'major'};
}

module.exports={rollGenre};
