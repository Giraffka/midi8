const {SECTION_TYPES,midiMarkers,readMarker,sectionsFromMarkers}=require('./sectionMarkers');
const {chooseVariation,drumPattern,bassPattern,voiceChord,writeGuitars}=require('./localVariations');
const {PPQ,MAX_BARS,MAX_TICKS,METER_DENOMINATORS,normalizeTimeSignature,isValidTimeSignature,
  ticksPerBeat,ticksPerBar,maxProjectTicks}=require('./meter');
const BAR_TICKS = PPQ * 4;
const STEP_TICKS = PPQ / 4;
const MAX_NOTES = 60000;
const VIOLIN_PROGRAM = 40;

const PARTS = [
  {id:'drums', label:'Ударные', channel:9, midiName:'Drums'},
  {id:'keys', label:'Клавиши', channel:0, midiName:'Keys', program:0},
  {id:'bass', label:'Бас', channel:1, midiName:'Bass', program:33},
  {id:'violin', label:'Скрипка', channel:2, midiName:'Violin', program:VIOLIN_PROGRAM},
  {id:'guitar1', label:'Гитара 1', channel:3, midiName:'Guitar 1', program:27},
  {id:'guitar2', label:'Гитара 2', channel:4, midiName:'Guitar 2', program:29}
];

function selectedParts(instruments) {
  if (instruments===undefined) return PARTS;
  if (!Array.isArray(instruments) || instruments.length===0) throw Error('Выберите хотя бы один инструмент.');
  const ids=new Set(instruments);
  const parts=PARTS.filter(part=>ids.has(part.id));
  if (parts.length!==ids.size) throw Error('В списке инструментов есть неизвестная дорожка.');
  return parts;
}
const DRUM_NAMES = {
  35:'Бочка 2', 36:'Бочка', 37:'Римшот', 38:'Малый', 39:'Хлопок', 40:'Малый 2',
  41:'Низкий том', 42:'Закр. хэт', 43:'Том', 44:'Педаль хэта', 45:'Том',
  46:'Откр. хэт', 47:'Том', 48:'Том', 49:'Крэш', 50:'Выс. том', 51:'Райд',
  54:'Бубен', 56:'Ковбелл'
};
const NOTE_NAMES = ['До','До♯','Ре','Ре♯','Ми','Фа','Фа♯','Соль','Соль♯','Ля','Си♭','Си'];
const KEY_NAMES = ['До','До♯','Ре','Ми♭','Ми','Фа','Фа♯','Соль','Ля♭','Ля','Си♭','Си'];
const scaleIntervals = {major:[0,2,4,5,7,9,11],minor:[0,2,3,5,7,8,10]};
const inRange = (number, min, max) => Number.isInteger(number) && number >= min && number <= max;
const clamp = (number, min, max) => Math.max(min,Math.min(max,number));
let nextId = Date.now()*1024;

function makeNote(part,pitch,start,duration,velocity) {
  return {id:++nextId,part,pitch,start,duration,velocity};
}

function noteLabel(part,pitch) {
  if (part==='drums') return DRUM_NAMES[pitch] ?? 'GM '+pitch;
  return NOTE_NAMES[pitch%12]+' '+(Math.floor(pitch/12)-1);
}

// Timing uses sixteenth-note steps; each bass event is [start, chord tone, length].
const grooves = {
  rock: {
    tempo:112, swing:0, kick:[0,8,10], alternateKick:[0,6,8,14], snare:[4,12],
    hats:[0,2,4,6,8,10,12,14], chords:[[0,6],[8,6]],
    bass:[[0,0,2],[2,0,2],[4,0,2],[6,2,2],[8,0,2],[10,0,2],[12,2,2],[14,0,2]]
  },
  funk: {
    tempo:104, swing:12, kick:[0,3,6,8,11,14], alternateKick:[0,5,8,10,13], snare:[4,12], ghost:[7,11,15],
    hats:[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15], open:[6,14],
    chords:[[2,1],[5,1],[7,1],[10,1],[13,1],[15,1]],
    bass:[[0,0,2],[3,0,1],[5,3,1],[6,2,1],[8,0,2],[11,0,1],[13,2,1],[15,1,1]]
  },
  hiphop: {
    tempo:86, swing:29, kick:[0,3,7,10,14], alternateKick:[0,6,10,13], snare:[4,12], ghost:[11],
    hats:[0,2,4,6,8,10,12,14,15], chords:[[0,7],[10,5]],
    bass:[[0,0,3],[3,0,3],[7,2,3],[10,0,3],[14,1,2]], seventh:true
  },
  house: {
    tempo:124, swing:0, kick:[0,4,8,12], snare:[4,12], snarePitch:39,
    hats:[2,6,10,14], open:[2,6,10,14], chords:[[2,1],[6,1],[10,1],[14,1]],
    bass:[[2,0,2],[6,0,2],[10,2,2],[14,0,2]]
  },
  bossa: {
    tempo:132, swing:0, kick:[0,6,8,14], snare:[0,6,12], alternateSnare:[4,10], snarePitch:37,
    hats:[0,2,4,6,8,10,12,14], hatPitch:51,
    chords:[[1,2],[4,3],[7,2],[11,2],[14,2]],
    bass:[[0,0,4],[6,2,2],[8,0,4],[14,2,2]], seventh:true
  },
  soul: {
    tempo:78, swing:22, kick:[0,5,8,11], alternateKick:[0,7,10,14], snare:[4,12], ghost:[3,10,15],
    hats:[0,2,3,6,8,10,11,14], open:[14], chords:[[0,5],[7,4],[13,3]],
    bass:[[0,0,4],[5,1,2],[8,0,2],[11,2,2],[14,3,2]], seventh:true
  }
};

// One bar is 16 sixteenths. Bass events are [step, semitones above root, length].
// Keys events are [step, length, voicing]; "thirdUp" is the chord third an octave higher.
const fifth = [0,7];
const octaveFifth = [-12,7];
const triad = [0,'third',7];
const eighths = [0,2,4,6,8,10,12,14];
const sixteenths = [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15];
const profiles = {
  metal: {
    label:'Метал', bpm:144, degrees:[0,0,5,4,0,2,6,4],
    kick:[0,2,6,8,10,11,14], kickReply:[0,3,6,8,14,15], snare:[4,12],
    cymbal:42, hats:eighths, open:[14],
    bass:[[0,0,1],[2,0,1],[4,0,1],[6,7,1],[8,0,1],[10,0,1],[11,0,1],[14,7,2]],
    keys:[[0,3,octaveFifth],[6,1,fifth],[8,3,fifth],[14,2,triad]],
    fill:[[12,38],[13,48],[14,45],[15,41]],
    guide:'Straight driving metal with eighth-note pedal bass, double-kick pickups and tight power-chord accents.'
  },
  death: {
    label:'Дэт-метал', bpm:194, degrees:[0,0,1,0,0,5,4,0],
    kick:sixteenths, kickReply:[0,1,2,3,4,5,6,7,8,9,12,13,14,15], snare:[4,12],
    cymbal:51, hats:eighths, ghost:[7,15],
    bass:[[0,0,1],[1,0,1],[2,0,1],[3,1,1],[4,0,1],[5,0,1],[6,6,2],[8,0,1],[9,0,1],[10,1,1],[11,0,1],[12,6,1],[13,5,1],[14,1,1],[15,0,1]],
    keys:[[0,2,[0,6]],[3,1,[1,7]],[6,2,[6,12]],[8,2,[0,6]],[12,1,[6]],[13,1,[5]],[14,2,[1,7]]],
    fill:[[10,50],[11,48],[12,38],[13,47],[14,45],[15,41]],
    guide:'Relentless sixteenth-note double bass drums, ride bell, low chromatic and tritone riff, tight unison stops.'
  },
  heavy: {
    label:'Хеви-метал', bpm:126, degrees:[0,0,5,6,0,2,3,4],
    kick:[0,2,3,8,10,11], kickReply:[0,2,3,6,8,10,11,14], snare:[4,12],
    cymbal:51, hats:eighths,
    bass:[[0,0,2],[2,0,1],[3,0,1],[4,0,2],[6,0,1],[7,7,1],[8,0,2],[10,0,1],[11,0,1],[12,7,2],[14,12,1],[15,7,1]],
    keys:[[0,4,triad],[4,3,[7,12]],[8,4,['third',7]],[12,2,[7,12]],[14,2,[12,19]]],
    fill:[[12,38],[14,48],[15,45]],
    guide:'Classic heavy metal gallop, long-short-short pedal bass, melodic harmonized keys and a firm snare backbeat.'
  },
  black: {
    label:'Блэк-метал', bpm:204, degrees:[0,0,5,5,2,6,4,4],
    kick:eighths, snare:[1,3,5,7,9,11,13,15], cymbal:51, hats:eighths,
    bass:eighths.map((step,i)=>[step,i===7?7:0,2]),
    keys:[12,19,12,19,'thirdUp',19,'thirdUp',19,12,19,12,19,14,19,14,19]
      .map((tone,step)=>[step,1,[tone]]),
    fill:[[10,38],[11,48],[12,38],[13,47],[14,45],[15,41]],
    guide:'Alternating kick/snare blast beat in sixteenths under steady ride eighths and a high continuous tremolo line.'
  },
  groove: {
    label:'Грув-метал', bpm:104, degrees:[0,0,0,3,0,0,6,4], swing:8,
    kick:[0,3,6,9,10,14], kickReply:[0,3,6,8,11,14], snare:[4,12], ghost:[7],
    cymbal:42, hats:[0,2,4,6,8,10,12,14], open:[6,14],
    bass:[[0,0,2],[3,0,1],[6,7,2],[9,0,1],[10,0,2],[14,6,1]],
    bassReply:[[0,0,2],[3,0,1],[6,7,1],[8,0,2],[11,6,1],[14,5,2]],
    keys:[[0,2,octaveFifth],[3,1,fifth],[6,1,fifth],[9,1,[0]],[10,2,fifth],[14,1,[6,12]]],
    keysReply:[[0,2,octaveFifth],[3,1,fifth],[6,1,fifth],[8,2,fifth],[11,1,[6,12]],[14,2,fifth]],
    fill:[[12,38],[14,43],[15,45]],
    guide:'Midtempo groove metal: displaced accents, tight rests, short bass and keys locked to a syncopated kick.'
  },
  ballad: {
    label:'Баллада', bpm:72, degrees:[0,5,3,4,0,2,3,4],
    kick:[0,8], kickReply:[0,8,14], snare:[4,12], snarePitch:37,
    cymbal:42, hats:[0,4,8,12], soft:true, crashEvery:8,
    bass:[[0,0,7.5],[8,7,5.5],[14,'third',2]],
    keys:[[0,8,[-12]],[1,5,['third']],[2,5,[7]],[3,5,[12]],[8,8,[-12]],[9,5,[7]],[10,5,['thirdUp']],[12,4,[14]]],
    fill:[[12,37],[15,45]],
    guide:'Sparse ballad: long bass notes, delicate rim backbeat and a gently rising broken piano chord with space.'
  },
  sludge: {
    label:'Сладж', bpm:68, degrees:[0,0,0,3,0,0,5,4], swing:28,
    kick:[0,5,6,11,14], kickReply:[0,5,8,11,14], snare:[8], ghost:[7,15],
    cymbal:46, hats:[0,3,6,8,12,14],
    bass:[[0,0,4.5],[5,0,1],[6,1,2],[8,0,2.5],[11,6,2.5],[14,5,1.5]],
    keys:[[0,5,octaveFifth],[6,2,[1,7]],[8,3,[0,7]],[11,2,[6,12]],[14,2,[5,12]]],
    fill:[[8,38],[11,45],[14,43],[15,41]],
    guide:'Sludge metal: slow dragging swung sixteenths, a halftime snare, gritty chromatic bends implied by short semitone steps.'
  },
  doom: {
    label:'Дум-метал', bpm:54, degrees:[0,0,5,5,3,3,4,4],
    kick:[0,10], kickReply:[0,6,12], snare:[8], cymbal:51, hats:[0,4,8,12], crashEvery:4,
    bass:[[0,0,9.5],[10,7,5.5]], bassReply:[[0,0,6],[6,6,5],[12,7,4]],
    keys:[[0,9.5,octaveFifth],[10,6,[7,12]]], keysReply:[[0,14,[-12,0,7,'thirdUp']]],
    fill:[[8,38],[12,43],[14,41]],
    guide:'Funeral-paced doom: spacious half-time snare, tolling ride, long low pedal notes and sustained organ-like fifths.'
  },
  nu: {
    label:'Ню-метал', bpm:96, degrees:[0,0,0,6,0,0,3,4], swing:13,
    kick:[0,3,8,10,15], kickReply:[0,2,7,8,13], snare:[4,12], ghost:[6,11],
    cymbal:42, hats:[0,2,4,7,8,10,12,14,15], open:[7],
    bass:[[0,0,2],[3,0,1],[8,0,1.5],[10,12,2],[15,0,1]],
    bassReply:[[0,0,1],[2,0,2],[7,6,1],[8,0,3],[13,12,2]],
    keys:[[2,1,[19]],[5,1,[12]],[8,2,[-12,0]],[13,1,[18]]],
    keysReply:[[0,2,[-12,0]],[6,1,[19]],[10,1,[12]],[14,1,[18]]],
    fill:[[12,38],[14,40],[15,38]],
    guide:'Nu metal with a loping hip-hop backbeat, kick-locked low octave bass, abrupt gaps and short high keyboard answers.'
  },
  dnb: {
    label:'Драм-н-бейс', bpm:174, degrees:[0,0,5,6,0,2,3,4],
    kick:[0,10], kickReply:[0,7,10,15], snare:[4,12], ghost:[3,7,11,14],
    cymbal:42, hats:[0,2,4,6,8,9,10,12,14,15], open:[6],
    bass:[[0,0,5.5],[7,7,2.5],[10,0,3.5],[14,12,2]],
    keys:[[2,2,['third','fifth']],[11,2,[0,'fifth']]],
    keysReply:[[2,1.5,['third','fifth']],[7,1.5,[0,'fifth']],[14,1.5,['third','fifth']]],
    fill:[[9,38,49],[10,40,58],[11,38,47],[12,38,109],[14,38,58],[15,40,73]],
    guide:'Fast two-step drum and bass, kick on step 0 and syncopated step 10, snares on 4 and 12, ghost-note break fills and sustained sub bass.'
  },
  prog: {
    label:'Прогрессив-метал', bpm:138, degrees:[0,3,5,4,0,6,2,4],
    kick:[0,3,6,8,11,14], kickReply:[1,4,7,9,12,15], snare:[4,12], snareReply:[6,14],
    cymbal:51, hats:[0,3,6,8,11,14], hatsReply:[1,4,7,9,12,15],
    bass:[[0,0,2],[3,7,2],[6,12,1],[8,0,2],[11,'third',2],[14,7,1]],
    bassReply:[[1,0,2],[4,7,2],[7,12,1],[9,0,2],[12,'third',2],[15,7,1]],
    keys:[[0,2,[0,7]],[3,2,['third',12]],[6,1,[7,14]],[8,2,[0,12]],[11,2,[7,'thirdUp']],[14,1,[12,19]]],
    keysReply:[[1,2,[0,7]],[4,2,['third',12]],[7,1,[7,14]],[9,2,[0,12]],[12,2,[7,'thirdUp']],[15,1,[12,19]]],
    fill:[[9,50],[12,48],[14,45],[15,41]],
    guide:'Progressive metal in 4/4: repeat 3+3+2 sixteenth-note groups across each half-bar, displace them by one sixteenth in alternate bars.'
  },
  thrash: {
    label:'Трэш-метал', bpm:184, degrees:[0,0,3,0,5,3,6,4],
    kick:[0,3,4,7,8,11,12,15], kickReply:[0,1,4,7,8,12,13,15], snare:[2,6,10,14],
    cymbal:51, hats:eighths, crashEvery:8,
    bass:[[0,0,1.6],[3,0,.8],[4,0,1.4],[7,7,.8],[8,0,1.6],[11,0,.8],[12,7,1.5],[15,0,.8]],
    bassReply:[[0,0,.8],[1,0,1.3],[4,0,1.6],[7,'third',.8],[8,0,2],[12,7,.8],[13,0,1.1],[15,7,.8]],
    keys:[[0,2,fifth],[7,1,[0]],[8,2,fifth],[12,2,['third',7]]],
    keysReply:[[0,2,fifth],[4,2,[0,7]],[8,3,['third',7]],[15,1,[7]]],
    fill:[[12,48],[13,47],[14,38],[15,45]],
    guide:'Thrash metal: fast skank beat with snare on the offbeat eighths, a tight sixteenth-note pedal riff locked to the kick, short power-chord stabs and a sparse high melodic answer.'
  },
  metalcore: {
    label:'Металкор', bpm:152, degrees:[0,0,5,3,0,5,3,4],
    kick:[0,2,5,7,10,13], kickReply:[0,3,6,7,10,14], snare:[8],
    cymbal:42, hats:[0,2,4,6,8,10,12,14], hatsReply:[0,4,8,12,14], open:[6], crashEvery:4,
    bass:[[0,0,1.5],[2,0,1],[5,7,1],[7,0,.8],[10,0,1.6],[13,7,1.5]],
    bassReply:[[0,0,2],[3,0,1.4],[6,7,.8],[7,0,.8],[10,0,2],[14,12,1]],
    keys:[[0,3,[0,7]],[7,1,[0]],[10,4,['third',7]]],
    keysReply:[[1,5,['third',7]],[10,3,[0,7]],[14,1,['third']]],
    fill:[[12,38,58],[14,45],[15,41]],
    guide:'Melodic metalcore: half-time backbeat on beat three, syncopated stop-start low chugs matched to the kick, a spacious upper counterline and sustained dyads opening into the chorus.'
  }
};

const grooveGenres=[
  ['rock','Поп-рок'],['funk','Фанк'],['hiphop','Хип-хоп'],
  ['house','Хаус'],['bossa','Босса-нова'],['soul','Неосоул']
].map(([id,label])=>({id,label,bpm:grooves[id].tempo}));
// The original menu ends with progressive metal. Keep that order in saved workflows.
const GENRES=Object.entries(profiles).flatMap(([id,{label,bpm}])=>{
  const genre={id,label,bpm};
  return id==='prog'?[genre,...grooveGenres]:[genre];
});
const genreById=new Map(GENRES.map(genre=>[genre.id,genre]));

function getGenre(id) {
  return genreById.get(id);
}

// Two alternating phrases per style. Each note is [sixteenth, degree above the chord root, length].
const violinPhrases = {
  metal:  [[[2,2,3],[6,4,4],[12,5,2]], [[1,4,4],[7,2,2],[10,0,5]]],
  death:  [[[0,4,3],[5,3,1],[6,4,2],[10,1,2]], [[2,5,2],[4,4,1],[5,3,2],[9,0,4]]],
  heavy:  [[[2,2,4],[7,4,2],[10,6,3],[14,7,2]], [[0,5,5],[6,4,3],[10,2,4]]],
  black:  [[[0,7,6],[7,6,2],[10,4,5]], [[1,5,7],[9,3,2],[12,4,4]]],
  groove: [[[1,4,2],[5,2,2],[11,4,3]], [[3,5,2],[8,4,1],[10,2,4]]],
  ballad: [[[3,2,6],[10,3,2],[12,4,4]], [[0,5,7],[8,4,3],[12,2,3]]],
  sludge: [[[2,2,5],[9,1,2],[12,0,3]], [[3,4,6],[11,3,2],[13,2,2]]],
  doom:   [[[4,4,10]], [[1,5,7],[10,2,5]]],
  nu:     [[[1,4,2],[6,2,3],[13,4,2]], [[2,5,2],[7,4,2],[12,0,3]]],
  dnb:    [[[1,2,3],[6,4,5],[13,7,2]], [[2,6,2],[5,5,3],[9,4,6]]],
  prog:   [[[1,0,2],[4,2,2],[7,4,1],[10,5,4]], [[2,7,3],[6,5,2],[11,4,2],[14,2,2]]],
  thrash: [[[1,4,2],[5,2,3],[11,0,3]], [[2,0,2],[7,4,2],[12,2,3]]],
  metalcore: [[[1,0,3],[5,2,5],[12,4,3]], [[0,4,5],[7,2,3],[11,0,5]]],
  rock:   [[[2,2,4],[7,4,3],[12,5,3]], [[0,4,5],[7,2,3],[12,0,4]]],
  funk:   [[[1,4,1],[3,5,2],[9,2,2],[13,4,1]], [[2,7,2],[6,5,1],[11,4,2]]],
  hiphop: [[[3,2,3],[9,4,4]], [[2,5,5],[10,2,3]]],
  house:  [[[2,2,2],[6,4,2],[10,7,3]], [[2,6,2],[6,5,2],[11,4,3]]],
  bossa:  [[[1,2,4],[6,4,3],[11,5,3]], [[0,6,3],[5,4,5],[12,2,3]]],
  soul:   [[[3,2,3],[7,3,1],[8,4,5]], [[1,6,5],[8,5,2],[11,4,4]]]
};

function writeViolin(genre,key,scale,chordDegree,bar,variant,put) {
  const phrase=violinPhrases[genre][(bar+(variant%2))%2];
  // Sustained notes rest on the current triad. Unaccented, short notes may
  // pass between its tones. This also applies to inverted phrase variants.
  const anchors=[0,0,2,2,4,4,7];
  const pitchFor=degree=>key+scale[(chordDegree+degree+7)%7];
  for (const [i,[step,degree,length]] of phrase.entries()) {
    if (phrase.length>1 && ((bar%2===0 && i===0) || (bar%4===3 && step<8))) continue;
    const ending=bar%4===3 && i===phrase.length-1;
    const motion=variant===1 ? degree+2 : variant===2 ? 7-degree : variant===3 ? degree-2 : degree;
    const anchor=7*Math.floor(motion/7)+anchors[(motion+7)%7];
    const tone=ending ? 0 : length>=2 || i===0 ? anchor : motion;
    const velocity=ending?69:i===0?74:71;
    if (variant===3 && !ending && i===phrase.length-1 && length>=3) {
      put(pitchFor(tone-1),step,.65,velocity-8);
      put(pitchFor(tone),step+.75,length-1,velocity);
    } else {
      put(pitchFor(tone),step,length-.25,velocity);
    }
  }
}

function grooveProfile(genre,mode) {
  const groove=grooves[genre];
  const chord=[-12,'third','fifth'];
  if (groove.seventh) chord.push('seventh');
  if (genre==='soul') chord.push('ninth');
  return {
    degrees:mode==='minor'?[0,5,2,6]:[0,5,3,4], swing:groove.swing, kick:groove.kick, kickReply:groove.alternateKick,
    snare:groove.snare,snareReply:groove.alternateSnare,snarePitch:groove.snarePitch,
    snareVelocity:genre==='bossa'?65:95,cymbal:groove.hatPitch??42,hats:groove.hats,open:groove.open,ghost:groove.ghost,
    keys:groove.chords.map(([step,length])=>[step,length,chord]),
    bass:groove.bass.map(([step,tone,length])=>[step,[0,'third','fifth',12][tone],length]),
    crashEvery:genre==='rock'?4:0,fill:['rock','funk','soul'].includes(genre)?[[15,45,76]]:[]
  };
}

// Select real beats from the genre's four-beat riff. Short meters rotate
// through successive beats; compound meters accent threes and odd meters
// begin with a group of three followed by pairs.
function metricBeats({numerator,denominator},bar) {
  if (numerator<=2) return Array.from({length:numerator},(_,i)=>(bar*numerator+i)%4);
  const beats=[];
  for (let left=numerator;left>0;) {
    const compound=denominator>=8 && numerator%3===0;
    const group=compound ? 3 : numerator%2 && numerator>4 ? (beats.length?2:3) : Math.min(4,left);
    const source=group===3 && bar%2===1 ? [0,1,3] : group===2 ? [0,3] : [0,1,2,3];
    beats.push(...source.slice(0,group));
    left-=group;
  }
  return beats;
}

function writeMetricBar(source,beats,beatTicks,at,end,notes,oneBar) {
  const played=new Set();
  function add(note,start,finish,accent) {
    if (start>=end || finish<=start) return;
    if (notes.length>=MAX_NOTES) throw Error('Максимум '+MAX_NOTES+' нот.');
    notes.push(makeNote(note.part,note.pitch,start,Math.min(end,finish)-start,clamp(note.velocity+accent,1,127)));
    played.add(note.part);
  }
  for (let i=0;i<beats.length;) {
    // A continuous run keeps held notes and swing intact. At a repeated or
    // omitted beat clip at the splice, restoring a pitched sustain if needed.
    let count=1;
    while (i+count<beats.length && beats[i+count]===beats[i]+count) count++;
    const from=beats[i]*PPQ,to=from+count*PPQ;
    const tick=t=>at+i*beatTicks+Math.round((t-from)*beatTicks/PPQ);
    for (const note of source) {
      if (note.start>=to || note.start+note.duration<=from || (note.part==='drums' && note.start<from)) continue;
      const start=tick(Math.max(from,note.start));
      const beat=(start-at)/beatTicks;
      const accent=beat===0 ? 8 : Number.isInteger(beat) && beats[beat]===0 ? 3 : -3;
      add(note,start,tick(Math.min(to,note.start+note.duration)),accent);
    }
    i+=count;
  }
  if (oneBar) {
    // An isolated one-beat take can omit a solo instrument's pickup. Bring
    // its opening attack (including the whole chord) onto the first pulse.
    const absent=new Set(source.map(n=>n.part).filter(part=>!played.has(part)));
    for (const part of absent) {
      const lane=source.filter(n=>n.part===part);
      const first=Math.min(...lane.map(n=>n.start));
      for (const n of lane) if (n.start===first) add(n,at,at+Math.max(1,Math.round(Math.min(n.duration,PPQ)*beatTicks/PPQ)),4);
    }
  }
}

function generateProfile(genre,key,mode,barCount,offset,lengthTicks,enabled,seed,meter) {
  const profile=profiles[genre]??grooveProfile(genre,mode);
  const plan=chooseVariation(genre,profile.degrees,seed);
  const notes = [];
  const sectionDynamics = [0,4,-5,6];
  const scale = mode==='minor' ? scaleIntervals.minor : scaleIntervals.major;
  const barTicks=ticksPerBar(meter),beatTicks=ticksPerBeat(meter);
  const standard=meter.numerator===4 && meter.denominator===4;
  const firstBar = Math.floor(offset/barTicks);
  const end = offset+lengthTicks;
  let violinPitch=78;
  const toTicks = step => {
    const at = Math.round(step*STEP_TICKS);
    return at+(Number.isInteger(step) && step%2===1 ? profile.swing ?? 0 : 0);
  };
  for (let i=0;i<barCount;i++) {
    const writtenBar=firstBar+i;
    const bar=standard || meter.numerator>=3 ? writtenBar : Math.floor(writtenBar*meter.numerator/4);
    const at=offset+i*barTicks;
    const source=standard?notes:[];
    const sourceStart=standard?at:0;
    const sourceEnd=standard?end:BAR_TICKS;
    const reply = bar%2===1;
    const section = Math.floor(bar/8)%4;
    const sectionVelocity = sectionDynamics[section];
    const degree = plan.degrees[bar%plan.degrees.length];
    const rootClass = (key+scale[degree])%12;
    const bassRoot = 28 + (rootClass-4+12)%12;
    // Keep accompaniment in a middle register. The bass supplies the low root.
    const keysRoot = 53+(rootClass+7)%12;
    const interval=d=>scale[(degree+d)%7]+12*Math.floor((degree+d)/7)-scale[degree];
    const harmony={third:interval(2),thirdUp:12+interval(2),fifth:interval(4),seventh:interval(6),ninth:interval(8)};
    const resolveTone=tone=>{
      if (tone===7 || tone===19) return harmony.fifth+tone-7;
      if (tone===14) return harmony.ninth;
      return typeof tone==='number' ? tone : harmony[tone];
    };
    const scaleTone=(relative,near)=>near+((rootClass+interval(relative)-near%12+18)%12)-6;
    // Give each four-bar phrase a coordinated pickup. A single-bar loop gets
    // the same treatment, with the last notes leading back to its opening.
    const last=i===barCount-1;
    const turnaround=(last || bar%4===3) ? plan.turnaround : 0;
    const pickupAt=turnaround===1 ? 14 : turnaround===2 ? 12 : 16;
    let playingPickup=false;
    const soundingKeys=new Map();

    function put(part,pitch,step,length,velocity) {
      if (!enabled.has(part)) return;
      const limit=part==='drums' || playingPickup ? 16 : pickupAt;
      if (step>=limit) return;
      const start = sourceStart+toTicks(step);
      if (start>=sourceEnd) return;
      const finish = Math.min(sourceEnd,sourceStart+toTicks(Math.min(limit,step+length)));
      if (finish<=start) return;
      if (part==='keys') {
        while (pitch<50) pitch+=12;
        while (pitch>71) pitch-=12;
        // Reserve octave doubling for the bass and lead. Rearticulate a chord
        // tone only after its preceding note-off, even when the voicing changes.
        const prior=soundingKeys.get(pitch%12);
        if (prior && prior.start+prior.duration>start) {
          if (prior.start===start) {
            prior.duration=Math.max(prior.duration,finish-start);
            return;
          }
          prior.duration=start-prior.start;
        }
      }
      if (source.length>=MAX_NOTES) throw Error('Максимум '+MAX_NOTES+' нот.');
      const strength = clamp(velocity+sectionVelocity+Math.floor(plan.random()*7)-3,1,127);
      const note=makeNote(part,pitch,start,finish-start,strength);
      if (part==='keys') soundingKeys.set(pitch%12,note);
      source.push(note);
    }

    function upperVoice(pitch,step,length,velocity) {
      if (!enabled.has('violin') || (!playingPickup && step>=pickupAt)) return;
      // Select the closest inversion in the violin register, with a slight
      // pull back toward its middle to avoid octave jumps at chord changes.
      const low=72+(pitch%12+12)%12;
      const target=.75*violinPitch+.25*78;
      violinPitch=low+12<=88 && Math.abs(low+12-target)<Math.abs(low-target) ? low+12 : low;
      put('violin',violinPitch,step,length,velocity);
    }

    const baseKicks = reply && profile.kickReply ? profile.kickReply : profile.kick;
    const baseHats = reply && profile.hatsReply ? profile.hatsReply : profile.hats;
    const {kicks,hats,open}=drumPattern(plan,baseKicks,baseHats,profile.open??[],bar);
    if (enabled.has('drums')) {
      const snares = reply && profile.snareReply ? profile.snareReply : profile.snare;
      const fill=bar%4===3 ? profile.fill : [];
      const fillAt=fill.length ? fill[0][0] : 16;
      for (const step of kicks) put('drums',36,step,1,(step%4===0?111:93)-(profile.soft?18:0));
      for (const step of snares) {
        if (step<fillAt) put('drums',profile.snarePitch??38,step,1,profile.snareVelocity??(profile.soft?66:103));
      }
      for (const step of profile.ghost??[]) {
        if (step<fillAt) put('drums',38,step,1,46);
      }
      for (const step of hats) {
        const bright=section===1 && profile.cymbal===42 && !profile.soft;
        const pitch=open.includes(step)?46:bright?51:profile.cymbal;
        const accent=(step+plan.drums*2)%4===0?82:step%2===0?68:53;
        put('drums',pitch,step,1,accent-(profile.soft?14:0));
      }
      if (profile.crashEvery!==0 && bar%(profile.crashEvery??4)===0) put('drums',49,0,1,profile.soft?66:102);
      for (const [step,pitch,accent] of fill) put('drums',pitch,step,1,accent??(step===fillAt?99:88));
      if (turnaround) {
        const step=turnaround===1?15:13;
        const pitch=profile.soft||genre==='bossa'?54:turnaround===1?43:48;
        if (!fill.some(hit=>hit[0]===step && hit[1]===pitch)) put('drums',pitch,step,.75,profile.soft?51:77);
      }
    }

    if (enabled.has('keys')) {
      const keys=reply && profile.keysReply ? profile.keysReply : profile.keys;
      for (const [index,[step,length,voicing]] of keys.entries()) {
        voiceChord(plan,bar,index,step,length,voicing.map(tone=>keysRoot+resolveTone(tone)),scaleTone,put);
      }
    }
    if (enabled.has('bass')) {
      const base=reply && profile.bassReply ? profile.bassReply : profile.bass;
      for (const [step,tone,length] of bassPattern(plan,base,kicks,genre)) {
        put('bass',bassRoot+resolveTone(tone),step,length,step%4===0?93:82);
      }
    }
    const violinEntries=[];
    if (enabled.has('violin') || enabled.has('guitar2')) {
      writeViolin(genre,key,scale,degree,bar,plan.violin,(pitch,step,length,velocity)=>{
        violinEntries.push([step,step+length]);
        upperVoice(pitch,step,length,velocity);
      });
    }
    if (enabled.has('guitar1') || enabled.has('guitar2')) {
      writeGuitars(genre,plan,bar,bassRoot+12,60+rootClass,interval,violinEntries,enabled,put);
    }
    if (turnaround) {
      playingPickup=true;
      const target=plan.degrees[(last?firstBar:bar+1)%plan.degrees.length];
      const targetClass=(key+scale[target])%12;
      const targetBass=28+(targetClass+8)%12;
      const third=(scale[(target+2)%7]-scale[target]+12)%12;
      const fifth=(scale[(target+4)%7]-scale[target]+12)%12;
      if (turnaround===1) {
        put('bass',targetBass,14,1.8,92);
        put('keys',60+targetClass,14,1.8,70);
        put('keys',60+targetClass+fifth,14,1.8,67);
        upperVoice(targetClass+third,14,1.8,73);
        put('guitar1',targetBass+12,14,1.3,76);
        put('guitar2',60+targetClass+fifth,15,.75,70);
      } else {
        const leading=(scale[(target+6)%7]-scale[target]+12)%12-12;
        put('bass',bassRoot,12,1.8,91);
        put('bass',targetBass+leading,15,.85,80);
        put('keys',keysRoot+harmony.third,12,2.5,70);
        put('keys',keysRoot+12,12,2.5,68);
        const replyTone=violinPitch%12===(rootClass+harmony.fifth)%12 ? harmony.third : harmony.fifth;
        upperVoice(rootClass+replyTone,13,1.5,71);
        put('guitar1',bassRoot+12+harmony.fifth,12,1.75,73);
        put('guitar2',60+targetClass,15,.85,71);
      }
    }
    if (!standard) writeMetricBar(source,metricBeats(meter,writtenBar),beatTicks,at,end,notes,barCount===1);
  }
  return notes;
}

function targetSeconds(durationMinutes,durationSeconds) {
  if (durationSeconds!=null) {
    if (durationMinutes!=null || !Number.isSafeInteger(durationSeconds) || durationSeconds<1) {
      throw Error('Укажите длительность в целых секундах, не меньше одной секунды.');
    }
    return durationSeconds;
  }
  if (durationMinutes==null) return null;
  if (![3,4,5].includes(durationMinutes)) throw Error('Выберите длительность 3, 4 или 5 минут.');
  return durationMinutes*60;
}

function maxDurationSeconds(bpm,offset=0,timeSignature) {
  return Math.max(0,Math.floor((maxProjectTicks(timeSignature)-offset)*60/(PPQ*bpm)));
}

function arrangementLength(bars,bpm,durationMinutes,durationSeconds,timeSignature) {
  if (!inRange(bpm,4,999)) throw Error('Темп должен быть от 4 до 999 BPM.');
  const seconds=targetSeconds(durationMinutes,durationSeconds);
  if (seconds==null) {
    const barTicks=ticksPerBar(timeSignature);
    const maxBars=Math.floor(maxProjectTicks(timeSignature)/barTicks);
    if (!inRange(bars,1,maxBars)) throw Error('Максимальная длина — '+maxBars+' такта.');
    return bars*barTicks;
  }
  if (seconds>maxDurationSeconds(bpm,0,timeSignature)) throw Error('Максимальная длина — '+Math.floor(maxProjectTicks(timeSignature)/ticksPerBar(timeSignature))+' такта.');
  return Math.round(seconds*bpm*PPQ/60);
}

// Preserve a written pickup when it fits. For a clip shorter than its initial rest,
// bring the first attack forward so a one-second solo still has an audible note.
function fitOpening(notes,offset,lengthTicks) {
  const end=offset+lengthTicks;
  const first=notes.reduce((at,n)=>Math.min(at,n.start),Infinity);
  const shift=first>=end?first-offset:0;
  return notes.filter(n=>n.start-shift<end).map(n=>{
    const start=n.start-shift;
    return {...n,start,duration:Math.min(n.duration,end-start)};
  });
}

function generateArrangement({genre='metal',key=9,mode='minor',bars=4,bpm,offset=0,durationMinutes,durationSeconds,instruments,seed,timeSignature}={}) {
  const enabled=new Set(selectedParts(instruments).map(part=>part.id));
  const selected = getGenre(genre);
  if (!selected) throw Error('Выберите жанр.');
  if (!inRange(key,0,11)) throw Error('Выберите тональность.');
  const tempo = bpm ?? selected.bpm;
  const meter=normalizeTimeSignature(timeSignature),barTicks=ticksPerBar(meter);
  const lengthTicks = arrangementLength(bars,tempo,durationMinutes,durationSeconds,meter);
  if (!inRange(offset,0,maxProjectTicks(meter)-lengthTicks)) throw Error('Аранжировка выходит за пределы '+Math.floor(maxProjectTicks(meter)/barTicks)+' тактов.');
  const barCount = Math.ceil(lengthTicks/barTicks);
  const renderTicks=Math.max(lengthTicks,barTicks);
  const notes=generateProfile(genre,key,mode,barCount,offset,renderTicks,enabled,seed,meter);
  return {notes:renderTicks===lengthTicks?notes:fitOpening(notes,offset,lengthTicks),bpm:tempo,lengthTicks,
    ...(timeSignature==null?{}:{timeSignature:meter})};
}

// Preserve the phase and any ties in an existing phrase when fitting its
// bars into a different meter. New native arrangements write on the beat grid.
function adaptPhraseToMeter(phrase,timeSignature) {
  const meter=normalizeTimeSignature(timeSignature);
  const ratio=ticksPerBar(meter)/ticksPerBar(phrase.timeSignature);
  const lengthTicks=Math.round(phrase.lengthTicks*ratio);
  if (!inRange(lengthTicks,1,maxProjectTicks(meter))) throw Error('Некорректная длительность MIDI-проекта.');
  const notes=ratio===1?phrase.notes:phrase.notes.map(note=>{
    const start=Math.min(lengthTicks-1,Math.round(note.start*ratio));
    const end=Math.min(lengthTicks,Math.max(start+1,Math.round((note.start+note.duration)*ratio)));
    return {...note,start,duration:end-start};
  });
  return {...phrase,notes,lengthTicks,timeSignature:meter};
}
function validateMidiNote(note) {
  if (!note || !PARTS.some(part=>part.id===note.part) || !inRange(note.pitch,0,127) ||
      !inRange(note.velocity,1,127) || !inRange(note.start,0,MAX_TICKS-1) ||
      !inRange(note.duration,1,MAX_TICKS-note.start)) {
    throw Error('Нота выходит за границы MIDI.');
  }
}

function repeatPhrase(phrase,motifBars,durationMinutes,durationSeconds,targetBars=motifBars) {
  if (!phrase || !Array.isArray(phrase.notes) || !inRange(motifBars,1,MAX_BARS)) {
    throw Error('Некорректная музыкальная фраза.');
  }
  const {notes:motif,bpm} = phrase;
  const {timeSignature}=phrase;
  const barTicks=ticksPerBar(timeSignature);
  const lengthTicks = arrangementLength(targetBars,bpm,durationMinutes,durationSeconds,timeSignature);
  const motifTicks = motifBars*barTicks;
  for (const note of motif) {
    validateMidiNote(note);
    if (note.start+note.duration>motifTicks) throw Error('Нота выходит за пределы фразы.');
  }
  if (lengthTicks<motifTicks || ((durationMinutes!=null || durationSeconds!=null) && lengthTicks===motifTicks)) {
    return {...phrase,notes:fitOpening(motif,0,lengthTicks),lengthTicks};
  }
  if (motifBars===8 && (durationMinutes!=null || durationSeconds!=null || targetBars>motifBars)) {
    return {...phrase,notes:arrangeCallAndResponse(motif,lengthTicks,timeSignature),lengthTicks};
  }
  // Four eight-bar sections change the dynamics and key articulation, preserving harmony.
  const dynamics = [0,5,-6,8];
  const notes = [];
  for (let offset=0;offset<lengthTicks;offset+=motifTicks) {
    for (const note of motif) {
      const start = offset+note.start;
      if (start>=lengthTicks) continue;
      if (notes.length>=MAX_NOTES) throw Error('Максимум '+MAX_NOTES+' нот.');
      const section = Math.floor(start/(8*barTicks))%4;
      const gate = section===2 && note.part==='keys' ? 0.8 : 1;
      const duration = Math.min(Math.max(1,Math.round(note.duration*gate)),lengthTicks-start);
      const velocity = clamp(note.velocity+dynamics[section],1,127);
      const copy = makeNote(note.part,note.pitch,start,duration,velocity);
      if (offset===0 && note.id!=null) copy.id=note.id;
      notes.push(copy);
    }
  }
  return {...phrase,notes,lengthTicks};
}

function phraseSpans(motif,lengthTicks,barTicks) {
  const sectionTicks = 4*barTicks;
  const motifTicks = 2*sectionTicks;
  if (lengthTicks<=motifTicks) return [{start:0,end:lengthTicks}];
  const balance = new Map();
  for (const n of motif) {
    const signature = [n.part,n.start%sectionTicks,n.pitch,n.duration,n.velocity].join('/');
    balance.set(signature,(balance.get(signature)??0)+(n.start<sectionTicks ? 1 : -1));
  }
  if ([...balance.values()].every(count=>count===0)) {
    return Array.from({length:Math.ceil(lengthTicks/motifTicks)},(_,i)=>({
      start:0,end:Math.min(motifTicks,lengthTicks-i*motifTicks)
    }));
  }
  // A held note has just one attack. Keep B after A when B needs that attack.
  const tiedIntoB = motif.some(n=>n.start<sectionTicks && n.start+n.duration>sectionTicks);
  const form = tiedIntoB ? [0,0,1,0,0,1] : [0,0,1,1,0,1];
  const lastBarTicks = lengthTicks%barTicks;
  const bodyTicks = lengthTicks-lastBarTicks-motifTicks;
  const spans = [];
  for (let block=0, offset=0;offset<bodyTicks;block++,offset+=sectionTicks) {
    const start = form[block%form.length]*sectionTicks;
    const end = start+Math.min(bodyTicks-offset,sectionTicks);
    const previous = spans[spans.length-1];
    if (previous && previous.end===start) previous.end=end;
    else spans.push({start,end});
  }
  // The final full bar is the authored cadence. A partial last bar reprises the opening downbeat.
  spans.push({start:0,end:motifTicks});
  if (lastBarTicks) spans.push({start:0,end:lastBarTicks});
  return spans;
}

// If repeating a dense source would exceed the editor's limit, thin each overfull
// source bar once. Repeated bars keep the same notes, accents and instrumentation.
function fitBarNoteBudget(motif,limit,barTicks,beatTicks) {
  const bars=new Map(), keep=new Set();
  for (const n of motif) {
    const bar=Math.floor(n.start/barTicks);
    if (!bars.has(bar)) bars.set(bar,[]);
    bars.get(bar).push(n);
  }
  for (const notes of bars.values()) {
    if (notes.length<=limit) {
      for (const n of notes) keep.add(n);
      continue;
    }
    const accents=new Map();
    const groupTicks=Math.max(beatTicks,Math.ceil(barTicks/4));
    for (const n of notes) {
      const beat=n.part+'/'+Math.floor((n.start%barTicks)/groupTicks);
      if (!accents.has(beat) || accents.get(beat).velocity<n.velocity) accents.set(beat,n);
    }
    for (const n of accents.values()) keep.add(n);
    const candidates=notes.length-accents.size, slots=limit-accents.size;
    let balance=0;
    for (const n of notes) {
      if (keep.has(n)) continue;
      balance+=slots;
      if (balance>=candidates) { keep.add(n); balance-=candidates; }
    }
  }
  return motif.filter(n=>keep.has(n));
}

function arrangeCallAndResponse(motif,lengthTicks,timeSignature) {
  const barTicks=ticksPerBar(timeSignature);
  const spans=phraseSpans(motif,lengthTicks,barTicks);
  if (motif.length*spans.length>MAX_NOTES) {
    const total=spans.reduce((count,span)=>count+motif.filter(n=>n.start>=span.start && n.start<span.end).length,0);
    if (total>MAX_NOTES) {
      const limit=Math.floor(MAX_NOTES/Math.ceil(lengthTicks/barTicks));
      motif=fitBarNoteBudget(motif,limit,barTicks,ticksPerBeat(timeSignature));
    }
  }
  const notes = [];
  const preservedIds = new Set();
  let offset = 0;
  for (const span of spans) {
    for (const note of motif) {
      if (note.start<span.start || note.start>=span.end) continue;
      if (notes.length>=MAX_NOTES) throw Error('Максимум '+MAX_NOTES+' нот.');
      const start = offset+note.start-span.start;
      const duration = Math.min(note.duration,span.end-note.start);
      const copy = makeNote(note.part,note.pitch,start,duration,note.velocity);
      if (note.id!=null && !preservedIds.has(note.id)) {
        copy.id=note.id;
        preservedIds.add(note.id);
      }
      notes.push(copy);
    }
    offset+=span.end-span.start;
  }
  return notes;
}

function variableLength(value) {
  const bytes = [value & 127];
  while ((value >>>= 7)) bytes.unshift((value & 127) | 128);
  return bytes;
}

function trackChunk(bytes,tailTicks) {
  bytes.push(...variableLength(tailTicks),255,47,0);
  const chunk = new Uint8Array(8+bytes.length);
  chunk.set([77,84,114,107]);
  new DataView(chunk.buffer).setUint32(4,bytes.length);
  chunk.set(bytes,8);
  return chunk;
}

function encodeMidi(notes,bpm,lengthTicks,sections,timeSignature) {
  if (!inRange(bpm,4,999)) throw Error('Недопустимый темп MIDI.');
  const meter=normalizeTimeSignature(timeSignature);
  if (!Array.isArray(notes) || notes.length>MAX_NOTES) throw Error('Максимум '+MAX_NOTES+' нот.');
  let lastEnd = 0;
  const byPart=new Map(PARTS.map(({id})=>[id,[]]));
  for (const note of notes) {
    validateMidiNote(note);
    lastEnd = Math.max(lastEnd,note.start+note.duration);
    byPart.get(note.part).push(note);
  }
  const timeline = lengthTicks ?? lastEnd;
  if (!inRange(timeline,lastEnd,maxProjectTicks(meter))) throw Error('Некорректная длительность MIDI-проекта.');
  const us = Math.round(60000000/bpm);
  const conductor=[0,255,81,3,us>>16,(us>>8)&255,us&255];
  const exponent=Math.log2(meter.denominator);
  if (Number.isInteger(exponent)) {
    const compound=meter.denominator>=8 && meter.numerator>=6 && meter.numerator%3===0;
    conductor.push(0,255,88,4,meter.numerator,exponent,(compound?288:96)/meter.denominator,8);
  } else {
    // SMF encodes the denominator as a power of two. Keep all note ticks
    // exact and preserve the written nonbinary meter as sequencer text.
    const name='MIDI/8 meter '+meter.numerator+'/'+meter.denominator;
    conductor.push(0,255,1,name.length,...Array.from(name,c=>c.charCodeAt(0)));
  }
  let markerTick=0;
  for (const {tick,name} of midiMarkers(sections,timeline)) {
    conductor.push(...variableLength(tick-markerTick),255,6,name.length,...Array.from(name,c=>c.charCodeAt(0)));
    markerTick=tick;
  }
  const tempoTrack = trackChunk(conductor,timeline-markerTick);
  const tracks = PARTS.filter(({id})=>byPart.get(id).length).map(({id,channel,program,midiName})=>{
    const bytes = [0,255,3,midiName.length,...Array.from(midiName,c=>c.charCodeAt(0))];
    if (program!==undefined) bytes.push(0,192+channel,program);
    const events = byPart.get(id).flatMap(n=>[
      {tick:n.start,status:144+channel,pitch:n.pitch,velocity:n.velocity},
      {tick:n.start+n.duration,status:128+channel,pitch:n.pitch,velocity:0}
    ]).sort((a,b)=>a.tick-b.tick || a.status-b.status);
    let tick=0;
    for (const e of events) {
      bytes.push(...variableLength(e.tick-tick),e.status,e.pitch,e.velocity);
      tick=e.tick;
    }
    return trackChunk(bytes,timeline-tick);
  });
  const chunks = [tempoTrack,...tracks];
  const file = new Uint8Array(chunks.reduce((size,chunk)=>size+chunk.length,14));
  file.set([77,84,104,100,0,0,0,6,0,1,0,chunks.length,1,224]);
  let offset=14;
  for (const chunk of chunks) {
    file.set(chunk,offset);
    offset+=chunk.length;
  }
  return file;
}

function programAtNoteOn(changes,note) {
  let low=0, high=changes.length;
  while (low<high) {
    const i=Math.floor((low+high)/2), event=changes[i];
    if (event.tick<note.onset || (event.tick===note.onset && event.order<=note.order)) low=i+1;
    else high=i;
  }
  return changes[low-1]?.program ?? null;
}

function suggestMidiPart(channel,program,trackName,instrumentName) {
  if (channel===10) return 'drums';
  const gmGuitar=program!==null && program>=24 && program<=31;
  if (program!==null && !gmGuitar) {
    if (program<=7) return 'keys';
    if (program>=32 && program<=39) return 'bass';
    return program===VIOLIN_PROGRAM?'violin':null;
  }
  const name=[trackName,instrumentName].filter(Boolean).join(' ').toLowerCase()
    .replace(/[^a-zа-яё0-9]+/g,' ').replace(/(guitar|gtr|гитара)([12])(?= |$)/g,'$1 $2')
    .replace(/\b(?:bass drum|drum kit|kick drum)\b/g,' drums ').replace(/бас барабан[а-яё]*/g,' барабан ')
    .replace(/\bbass (?:guitar|gtr)\b|бас(?:овая)? гитара/g,' bass ');
  const words=name.trim().split(/ +/);
  const guitarName=words.some(word=>/^(?:guitars?|gtr|(?:электро)?гитар[а-яё]*)$/.test(word));
  const matches=[
    ['drums',/^(?:drums?|drumkit|perc(?:ussion)?|kick|snare|барабан[а-яё]*|ударн[а-яё]*|перкусси[а-яё]*)$/],
    ['keys',/^(?:pianos?|pianoforte|keys|keyboards?|rhodes|wurlitzer|фортепиано|пианино|роял[а-яё]*|клавиш[а-яё]*)$/],
    ['bass',/^(?:bass|basses|контрабас[а-яё]*|бас(?:ы|а|овая|овые|овый)?)$/],
    ['violin',/^(?:violins?|fiddle|скрипк[а-яё]*|скрипичн[а-яё]*)$/]
  ].filter(([,pattern])=>words.some(word=>pattern.test(word)));
  if (gmGuitar || (guitarName && !matches.length)) {
    const numbered=/(?:^| )(?:guitar|gtr|гитара) ([12])(?: |$)/.exec(name);
    if (numbered) return 'guitar'+numbered[1];
    const rhythm=words.some(word=>/^(?:rhythm|ритм[а-яё]*)$/.test(word));
    const lead=words.some(word=>/^(?:lead|solo|соло|солирующ[а-яё]*)$/.test(word));
    if (rhythm!==lead) return rhythm?'guitar1':'guitar2';
    return 'guitar';
  }
  return !guitarName && matches.length===1?matches[0][0]:null;
}

function assignGuitarSlots(sources) {
  const used=new Set(), groups=new Map();
  // Keep separate guitar performances on separate tracks where possible.
  // A program change on an existing track/channel preserves its assignment.
  for (const source of sources) {
    if (source.suggestedPart!=='guitar1' && source.suggestedPart!=='guitar2') continue;
    used.add(source.suggestedPart);
    groups.set(source.trackNumber+'/'+source.channel,source.suggestedPart);
  }
  for (const source of sources) {
    if (source.suggestedPart!=='guitar') continue;
    const group=source.trackNumber+'/'+source.channel;
    const preferred=source.program>=29 && source.program<=31?'guitar2':'guitar1';
    const other=preferred==='guitar1'?'guitar2':'guitar1';
    const slot=groups.get(group) ?? (used.has(preferred) && !used.has(other)?other:preferred);
    source.suggestedPart=slot;
    groups.set(group,slot);
    used.add(slot);
  }
}

function midiText(view,pos,length) {
  const bytes=new Uint8Array(view.buffer,view.byteOffset+pos,Math.min(length,512));
  return new TextDecoder().decode(bytes).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ')
    .replace(/\s+/g,' ').trim().slice(0,120);
}

function inspectMidi(input) {
  const view = ArrayBuffer.isView(input)
    ? new DataView(input.buffer,input.byteOffset,input.byteLength)
    : new DataView(input);
  if (view.byteLength>4*1024*1024) throw Error('Максимальный размер MIDI-файла — 4 МБ.');
  if (view.byteLength<14 || view.getUint32(0)!==0x4d546864) throw Error('Файл не распознан как MIDI.');
  const headerSize=view.getUint32(4), format=view.getUint16(8), count=view.getUint16(10), ppq=view.getUint16(12);
  if (headerSize<6 || headerSize+8>view.byteLength || !count || (format===0 && count!==1)) throw Error('Некорректный заголовок MIDI.');
  if (format>1 || !ppq || (ppq&0x8000)) throw Error('Поддерживаются MIDI форматов 0 и 1 с делением PPQ.');

  let pos=8+headerSize, limit=view.byteLength;
  const read = ()=>{
    if (pos>=limit) throw Error('MIDI-файл обрывается.');
    return view.getUint8(pos++);
  };
  const readVar = ()=>{
    let value=0;
    for (let i=0;i<4;i++) {
      const byte=read();
      value=value*128+(byte&127);
      if (byte<128) return value;
    }
    throw Error('Некорректная длина MIDI-события.');
  };
  const notes=[], trackNames=[], markers=[];
  // Type 1 files can keep program changes and notes for the same channel in different tracks.
  const programs=Array.from({length:16},()=>[]);
  let lengthTicks=0, order=0, noteOns=0, eventCount=0, bpm=120, tempoChanges=false;
  let standardMeter=null,writtenMeter=null,laterMeter=null,timeSignatureChanges=false;
  const scale=tick=>Math.round(tick*PPQ/ppq);
  for (let track=0;track<count;track++) {
    if (pos+8>view.byteLength || view.getUint32(pos)!==0x4d54726b) throw Error('Не найдена MIDI-дорожка.');
    limit=pos+8+view.getUint32(pos+4);
    if (limit>view.byteLength) throw Error('Дорожка MIDI обрывается.');
    pos+=8;
    const names={trackName:null,instrumentName:null,channelInstruments:{}};
    trackNames.push(names);
    let tick=0, running=0, metaChannel=null;
    const active=new Map();
    while (pos<limit) {
      if (++eventCount>MAX_NOTES*8) throw Error('Слишком много событий в MIDI-файле.');
      tick+=readVar();
      if (scale(tick)>MAX_TICKS) throw Error('Максимальная длина проекта — '+MAX_BARS+' такта.');
      let status=read();
      if (status<128) {
        if (!running) throw Error('Некорректное событие MIDI.');
        pos--;
        status=running;
      }
      if (status===255 || status===240 || status===247) {
        running=0;
        const type=status===255 ? read() : -1;
        const length=readVar();
        if (pos+length>limit) throw Error('Мета-событие MIDI обрывается.');
        if (type===47) {
          if (length!==0) throw Error('Некорректный конец MIDI-дорожки.');
          pos=limit;
          break;
        }
        if (type===3 || type===4) {
          const name=midiText(view,pos,length);
          if (name && type===3) names.trackName??=name;
          if (name && type===4) {
            if (metaChannel===null) names.instrumentName??=name;
            else names.channelInstruments[metaChannel]??=name;
          }
        } else if (type===88 && length===4) {
          const candidate={numerator:view.getUint8(pos),denominator:2**view.getUint8(pos+1)};
          if (tick===0 && isValidTimeSignature(candidate)) standardMeter=candidate;
          if (tick>0) {
            const signature=candidate.numerator+'/'+candidate.denominator;
            if (laterMeter && laterMeter!==signature) timeSignatureChanges=true;
            laterMeter=signature;
          }
        } else if (type===1 && tick===0 && length<=24) {
          const match=/^MIDI\/8 meter (\d{1,2})\/(\d{1,2})$/.exec(midiText(view,pos,length));
          if (match) {
            const candidate={numerator:Number(match[1]),denominator:Number(match[2])};
            if (isValidTimeSignature(candidate)) writtenMeter=candidate;
          }
        } else if (type===6 && markers.length<MAX_BARS*2) {
          const marker=readMarker(midiText(view,pos,length),scale(tick));
          if (marker) markers.push(marker);
        } else if (type===32 && length===1) {
          const ch=view.getUint8(pos);
          metaChannel=ch<16?ch:null;
        } else if (type===81 && length===3) {
          const us=view.getUint8(pos)*65536+view.getUint16(pos+1);
          if (us && tick===0) bpm=Math.round(60000000/us);
          if (us && tick>0) tempoChanges=true;
        }
        pos+=length;
        continue;
      }
      if (status>=240) throw Error('Неподдерживаемое системное событие MIDI.');
      metaChannel=null;
      running=status;
      const channel=status & 15, kind=status>>4, pitch=read();
      const velocity=kind===12 || kind===13 ? 0 : read();
      if (pitch>127 || velocity>127) throw Error('Некорректные данные MIDI.');
      if (kind===12) programs[channel].push({tick,order:order++,program:pitch});
      if (kind!==8 && kind!==9) continue;
      const key=channel*128+pitch;
      let pending=active.get(key);
      if (kind===9 && velocity) {
        if (++noteOns>MAX_NOTES) throw Error('Максимум '+MAX_NOTES+' MIDI-нот.');
        if (!pending) active.set(key,pending={onsets:[],head:0});
        pending.onsets.push({tick,order:order++,velocity});
      } else if (pending) {
        const n=pending.onsets[pending.head++];
        if (pending.head===pending.onsets.length) active.delete(key);
        const start=scale(n.tick), duration=Math.max(1,scale(tick)-start);
        if (start+duration>MAX_TICKS) throw Error('Максимальная длина проекта — '+MAX_BARS+' такта.');
        notes.push({track,channel,onset:n.tick,order:n.order,pitch,start,duration,velocity:n.velocity});
        lengthTicks=Math.max(lengthTicks,start+duration);
      }
    }
    lengthTicks=Math.max(lengthTicks,scale(tick));
  }
  if (!notes.length && !lengthTicks) throw Error('В файле нет MIDI-нот.');
  const meter=normalizeTimeSignature(writtenMeter??standardMeter);
  if (laterMeter && laterMeter!==meter.numerator+'/'+meter.denominator) timeSignatureChanges=true;
  if (lengthTicks>maxProjectTicks(meter)) throw Error('Максимальная длина проекта — '+MAX_BARS+' такта.');
  for (const changes of programs) changes.sort((a,b)=>a.tick-b.tick || a.order-b.order);
  const byId=new Map();
  const noteEvents=notes.map(note=>{
    const program=programAtNoteOn(programs[note.channel],note);
    const id=note.track+'/'+note.channel+'/'+(program??'-');
    let source=byId.get(id);
    if (!source) {
      const channel=note.channel+1, trackNumber=note.track+1;
      const names=trackNames[note.track];
      const trackName=names.trackName, instrumentName=names.channelInstruments[note.channel]??names.instrumentName;
      const name=[...new Set([trackName,instrumentName].filter(Boolean))].join(' · ') || 'Дорожка '+trackNumber;
      source={id,name,trackNumber,trackName,instrumentName,channel,program,noteCount:0,
        suggestedPart:suggestMidiPart(channel,program,trackName,instrumentName)};
      byId.set(id,source);
    }
    source.noteCount++;
    return {sourceId:id,pitch:note.pitch,start:note.start,duration:note.duration,velocity:note.velocity};
  });
  const sources=Array.from(byId.values()).sort((a,b)=>a.trackNumber-b.trackNumber || a.channel-b.channel ||
    (a.program??-1)-(b.program??-1));
  assignGuitarSlots(sources);
  const sections=sectionsFromMarkers(markers,lengthTicks);
  return {sources,noteEvents,bpm:clamp(bpm,4,999),lengthTicks,tempoChanges,
    ...(meter.numerator!==4 || meter.denominator!==4 ? {timeSignature:meter}:{}),
    ...(timeSignatureChanges?{timeSignatureChanges:true}:{}),...(sections.length?{sections}:{})};
}

function materializeMidi(inspected,mapping) {
  const {sources,noteEvents,bpm,lengthTicks,tempoChanges}=inspected;
  if (!mapping || typeof mapping!=='object') throw Error('Укажите назначение MIDI-дорожек.');
  const parts=new Map();
  for (const source of sources) {
    const part=mapping[source.id];
    if (part==null) continue;
    if (!PARTS.some(p=>p.id===part)) throw Error('Неизвестная партия для MIDI-дорожки.');
    parts.set(source.id,part);
  }
  const notes=[];
  for (const note of noteEvents) {
    const part=parts.get(note.sourceId);
    if (part) notes.push(makeNote(part,note.pitch,note.start,note.duration,note.velocity));
  }
  return {notes,bpm,lengthTicks,tempoChanges,...(inspected.timeSignature?{timeSignature:inspected.timeSignature}:{}),
    ...(inspected.timeSignatureChanges?{timeSignatureChanges:true}:{}),
    ...(inspected.sections?.length?{sections:inspected.sections}:{})};
}

function decodeMidi(input) {
  const inspected=inspectMidi(input);
  const mapping=Object.fromEntries(inspected.sources.map(source=>[source.id,source.suggestedPart??'keys']));
  return materializeMidi(inspected,mapping);
}

// A sixteenth-note kick run plus ride and snare exceeds 24 drum hits in one bar.
const phraseEventsPerBar = {drums:40,keys:32,bass:24,violin:24,guitar1:36,guitar2:24};
const ARRANGEMENT_MODEL = {id:'gpt-6.2-sol', label:'GPT-6.2 Sol'};

const degreeRanges = {bass:[-7,10],keys:[-14,14],violin:[-9,7],guitar1:[-4,14],guitar2:[-7,14]};
const phraseTonics = {bass:36,keys:60,violin:72,guitar1:48,guitar2:60};
const maxLengthSteps = 256;

function phraseSchema(bars,locked,parts,automatic) {
  const properties = {
    genre:{type:'string',enum:[...genreById.keys(),'custom']},
    key:{type:'integer',minimum:0,maximum:11},
    mode:{type:'string',enum:Object.keys(scaleIntervals)},
    bpm:{type:'integer',minimum:locked.bpm??30,maximum:locked.bpm??300}
  };
  for (const name of Object.keys(properties)) {
    if (locked[name]!=null) properties[name].enum=[locked[name]];
  }
  if (automatic.meter) properties.timeSignature={
    type:'object',additionalProperties:false,required:['numerator','denominator'],
    properties:{numerator:{type:'integer',minimum:1,maximum:32},denominator:{type:'integer',enum:METER_DENOMINATORS}}
  };
  if (automatic.duration) properties.duration={
    type:'object',additionalProperties:false,required:['unit','value'],
    properties:{unit:{type:'string',enum:['bars','seconds']},value:{type:'integer',minimum:1,maximum:automatic.maxDuration}}
  };
  if (automatic.sections) properties.sectionTypes={
    type:'array',maxItems:32,items:{type:'string',enum:SECTION_TYPES.map(type=>type.id)}
  };
  for (const {id} of parts) {
    const event = {
      type:'array',minItems:4,maxItems:id==='drums'?4:5,
      items:{type:'integer',minimum:id==='drums'?0:degreeRanges[id][0],maximum:maxLengthSteps}
    };
    properties[id] = {
      type:automatic.instruments?['object','null']:'object',additionalProperties:false,required:['patterns','order'],
      properties:{
        patterns:{type:'array',minItems:1,maxItems:bars,items:{
          type:'array',maxItems:phraseEventsPerBar[id],items:event
        }},
        order:{type:'array',minItems:bars,maxItems:bars,items:{type:'integer',minimum:0,maximum:bars-1}}
      }
    };
  }
  return {type:'object',properties,required:Object.keys(properties),additionalProperties:false};
}

function readBarPattern(pattern,part,key,scale,stepsPerBar) {
  if (!Array.isArray(pattern) || pattern.length>phraseEventsPerBar[part]) {
    throw Error('Модель вернула неверный рисунок такта.');
  }
  const pitched = part!=='drums';
  const [low,high] = pitched ? degreeRanges[part] : [35,81];
  return pattern.map(event=>{
    if (!Array.isArray(event) || !inRange(event.length,4,pitched?5:4)) {
      throw Error('Модель вернула неверный формат ноты.');
    }
    const [tone,start,length,velocity,chromatic=0] = event;
    if (!inRange(tone,low,high) || !inRange(start,0,stepsPerBar-1) || !inRange(length,1,maxLengthSteps) ||
        !inRange(velocity,1,127) || !inRange(chromatic,-1,1)) {
      throw Error('Модель вернула ноту за пределами допустимого диапазона.');
    }
    let pitch = tone;
    if (pitched) {
      const tonic = phraseTonics[part]+key;
      const octave = Math.floor(tone/7);
      pitch = tonic+12*octave+scale[tone-7*octave]+chromatic;
    }
    return {pitch,start,length,velocity};
  });
}

function expandPhraseTrack(track,part,bars,key,scale,timeSignature) {
  const patterns=track?.patterns, order=track?.order;
  if (!Array.isArray(patterns) || !inRange(patterns.length,1,bars) ||
      !Array.isArray(order) || order.length!==bars || !order.every(index=>inRange(index,0,patterns.length-1))) {
    throw Error('Модель вернула неверный порядок тактов.');
  }
  const stepsPerBar=timeSignature.numerator*4;
  const stepTicks=ticksPerBeat(timeSignature)/4;
  const endTick=bars*ticksPerBar(timeSignature);
  const decoded = patterns.map(pattern=>readBarPattern(pattern,part,key,scale,stepsPerBar));
  const attacks = [];
  for (const [bar,index] of order.entries()) {
    for (const event of decoded[index]) {
      const start = (bar*stepsPerBar+event.start)*stepTicks;
      const duration = Math.min(event.length*stepTicks,endTick-start);
      attacks.push({pitch:event.pitch,start,duration,velocity:event.velocity});
    }
  }
  // Choose the strongest simultaneous bass attack, then the lower pitch on a tie.
  attacks.sort((a,b)=>a.start-b.start || b.velocity-a.velocity || a.pitch-b.pitch || b.duration-a.duration);
  const notes=[], previousByVoice=new Map();
  for (const attack of attacks) {
    const voice = part==='bass'?0:attack.pitch;
    const previous = previousByVoice.get(voice);
    if (previous?.start===attack.start) {
      if (previous.pitch===attack.pitch) previous.duration=Math.max(previous.duration,attack.duration);
      continue;
    }
    if (previous) previous.duration=Math.min(previous.duration,attack.start-previous.start);
    const note = makeNote(part,attack.pitch,attack.start,attack.duration,attack.velocity);
    previousByVoice.set(voice,note);
    notes.push(note);
  }
  return notes;
}

function parsePhrase(body,bars,locked,parts,meter,automatic,requested) {
  if (body?.status==='incomplete' && body.incomplete_details?.reason==='max_output_tokens') {
    throw Error('Фраза не уместилась в ответ. Попробуйте запросить более простой рисунок или выбрать меньше тактов.');
  }
  if (body?.status!=='completed' || !Array.isArray(body.output)) {
    throw Error('OpenAI не завершил генерацию. Попробуйте ещё раз.');
  }
  const content=body.output
    .filter(item=>item?.type==='message' && item.role==='assistant' && Array.isArray(item.content))
    .flatMap(item=>item.content);
  if (content.some(part=>part?.type==='refusal')) {
    throw Error('Модель отклонила запрос. Измените описание аккомпанемента.');
  }
  const text=content.filter(part=>part?.type==='output_text' && typeof part.text==='string')
    .map(part=>part.text).join('');
  let phrase;
  try { phrase=JSON.parse(text); }
  catch { throw Error('Модель вернула некорректный формат нот.'); }
  if (!phrase || typeof phrase!=='object') throw Error('Модель вернула некорректный формат фразы.');
  const genre=locked.genre??phrase.genre, key=locked.key??phrase.key;
  const mode=locked.mode??phrase.mode, bpm=locked.bpm??phrase.bpm;
  if (!inRange(bpm,locked.bpm??30,locked.bpm??300)) throw Error('Модель вернула неверный темп.');
  if (!inRange(key,0,11) || (mode!=='major' && mode!=='minor')) throw Error('Модель вернула неверную тональность.');
  if (genre!=='custom' && !genreById.has(genre)) throw Error('Модель вернула неверный жанр.');
  if (automatic.meter && !isValidTimeSignature(phrase.timeSignature)) throw Error('Некорректный музыкальный размер.');
  const timeSignature=automatic.meter?normalizeTimeSignature(phrase.timeSignature):meter;
  let {targetBars,durationSeconds,sectionTypes}=requested;
  if (automatic.duration) {
    const duration=phrase.duration;
    if (!duration || !['bars','seconds'].includes(duration.unit) || !Number.isSafeInteger(duration.value) || duration.value<1)
      throw Error('Некорректная длительность MIDI-проекта.');
    if (duration.unit==='bars') targetBars=duration.value;
    else durationSeconds=duration.value;
  }
  arrangementLength(targetBars,bpm,null,durationSeconds,timeSignature);
  if (automatic.sections) {
    if (!Array.isArray(phrase.sectionTypes) || phrase.sectionTypes.length>32 ||
        !phrase.sectionTypes.every(id=>SECTION_TYPES.some(section=>section.id===id))) throw Error('Выберите тип части песни.');
    sectionTypes=phrase.sectionTypes;
  }
  const notes = parts.flatMap(({id})=>{
    if (automatic.instruments && phrase[id]===null) return [];
    const lane=expandPhraseTrack(phrase[id],id,bars,key,scaleIntervals[mode],timeSignature);
    if (automatic.explicitInstruments && !lane.length) throw Error('Модель оставила выбранный инструмент без нот.');
    return lane;
  });
  if (!notes.length) throw Error('Во фразе нет нот. Опишите, какие инструменты должны звучать.');
  return {notes,genre,key,mode,bpm,timeSignature,lengthTicks:bars*ticksPerBar(timeSignature),targetBars,durationSeconds,sectionTypes};
}

const billingErrors = new Map([
  ['credit_balance_exhausted', ['openai_quota', 'На балансе API закончились средства. Пополните баланс OpenAI.']],
  ['project_spend_limit_exceeded', ['openai_project_limit', 'Достигнут лимит расходов проекта. Проверьте лимит проекта в OpenAI.']],
  ['organization_spend_limit_exceeded', ['openai_org_limit', 'Достигнут лимит расходов организации. Проверьте лимит организации в OpenAI.']],
  ['organization_usage_limit_exceeded', ['openai_org_limit', 'Организация исчерпала квоту API. В OpenAI можно запросить её увеличение.']],
  ['insufficient_quota', ['openai_quota', 'Квота API исчерпана. Проверьте баланс и лимиты в аккаунте OpenAI.']],
  ['usage_limit_exceeded', ['openai_quota', 'Достигнут лимит использования API. Проверьте лимиты в аккаунте OpenAI.']],
  ...['billing_hard_limit', 'billing_hard_limit_reached', 'billing_hard_limit_exceeded'].map(code =>
    [code, ['openai_quota', 'Достигнут лимит расходов API. Проверьте настройки оплаты в OpenAI.']]
  )
]);

const temporaryLimitCodes = new Set(['rate_limit_exceeded', 'rate_limit_error', 'slow_down']);
const detailedErrorStatuses = new Set([400,402,403,429]);

function retryHint(header) {
  const value = typeof header==='string' ? header.trim() : '';
  let seconds;
  if (/^\d+(?:\.\d+)?$/.test(value)) seconds = Math.ceil(Number(value));
  else if (/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)) {
    seconds = Math.ceil((Date.parse(value) - Date.now()) / 1000);
  }
  if (!Number.isSafeInteger(seconds) || seconds < 0) return null;
  if (seconds===0) return 'Можно повторить запрос сейчас.';
  return seconds < 60 ? 'Попробуйте через ' + seconds + ' с.' : 'Попробуйте через ' + Math.ceil(seconds / 60) + ' мин.';
}

function openAiError(status, detail, retryAfter) {
  if (detailedErrorStatuses.has(status)) {
    const reason = detail?.code;
    const type = detail?.type;
    const billing = billingErrors.get(reason) || (!temporaryLimitCodes.has(reason) && billingErrors.get(type));
    if (billing) return Object.assign(new Error(billing[1]), {code: billing[0]});
    if (status === 402) return Object.assign(new Error('OpenAI требует оплату API. Проверьте платёжные настройки.'), {code: 'openai_quota'});
    if (status === 429) {
      const hint = retryHint(retryAfter);
      if (temporaryLimitCodes.has(reason) || temporaryLimitCodes.has(type) || (!reason && !type && hint)) {
        return Object.assign(new Error('Временный лимит запросов OpenAI. ' + (hint ?? 'Попробуйте позже.')), {code:'openai_rate_limit'});
      }
      return Object.assign(new Error('OpenAI ограничил запрос (429). ' + (hint ?? 'Проверьте лимиты в аккаунте API.')), {code:'openai_limit_unknown'});
    }
  }
  switch (status) {
    case 400: return new Error('OpenAI отклонил запрос. Проверьте описание и параметры фразы.');
    case 401: return new Error('OpenAI не принял API-ключ. Проверьте ключ в настройках генератора.');
    case 403: return new Error('Для этого API-ключа нет доступа к генерации.');
    case 404: return new Error('Модель '+ARRANGEMENT_MODEL.label+' недоступна для этого проекта OpenAI.');
    default: return new Error('Сервис OpenAI временно недоступен. Попробуйте позже.');
  }
}

function chosenSections(ids) {
  if (ids==null) return [];
  if (!Array.isArray(ids)) throw Error('Выберите тип части песни.');
  const wanted=new Set(ids);
  const sections=SECTION_TYPES.filter(section=>wanted.has(section.id));
  if (sections.length!==wanted.size) throw Error('Выберите тип части песни.');
  return sections;
}

function formatArrangementPrompt(prompt,settings={},bars,durationMinutes,instruments,durationSeconds,sectionTypes,timeSignature) {
  const parameters=[];
  if (instruments?.length) parameters.push('Инструменты — '+selectedParts(instruments).map(part=>part.label).join(', '));
  if (timeSignature!=null) {
    const {numerator,denominator}=normalizeTimeSignature(timeSignature);
    parameters.push('Размер — '+numerator+'/'+denominator);
  }
  if (settings.genre!=null) parameters.push('Жанр — '+getGenre(settings.genre).label);
  if (settings.key!=null) parameters.push('Тоника — '+KEY_NAMES[settings.key]);
  if (settings.mode!=null) parameters.push('Лад — '+(settings.mode==='minor'?'минор':'мажор'));
  if (settings.bpm!=null) parameters.push('Темп — '+Number(settings.bpm)+' BPM');
  if (durationSeconds!=null) parameters.push('Длительность — '+Math.floor(durationSeconds/60)+' мин '+durationSeconds%60+' с');
  else if (durationMinutes!=null) parameters.push('Длительность — '+durationMinutes+' мин');
  else if (bars!=null) {
    const units=bars%10,teens=bars%100>=11 && bars%100<=14;
    const unit=!teens && units===1?' такт':!teens && units>=2 && units<=4?' такта':' тактов';
    parameters.push('Длительность — '+bars+unit);
  }
  const sections=chosenSections(sectionTypes);
  if (sections.length) parameters.push('Структура — '+sections.map(section=>section.label).join(' → '));
  if (sections.length>1) {
    const unit=Math.min(...sections.map(section=>section.defaultBars));
    parameters.push('Пропорции длительностей частей — '+sections.map(section=>section.defaultBars/unit).join(':'));
  }
  return [prompt.trim(), parameters.length?'Выбранные параметры':'', ...parameters].filter(Boolean).join('\n');
}

function compositionInstructions(bars,settings,longForm,parts,timed,hasSections,timeSignature,automatic) {
  const profile=profiles[settings.genre];
  const ids=parts.map(part=>part.id);
  const roles={
    drums:'Drums use [GM pitch 35..81, start, length, velocity]. Establish the pulse and answer the motif with accents.',
    bass:'Bass degree 0 is MIDI 36+key. Use degrees -7..10; keep the line monophonic and connect its attacks to the groove.',
    keys:'Keys degree 0 is MIDI 60+key. Use degrees -14..14; voice contrasting chords or broken figures with clear voice leading.',
    violin:'Violin degree 0 is MIDI 72+key. Use degrees -9..7; write a singable upper countermelody with bow-length phrases, rests, varied articulation and a closing answer. Normally write one line. Reserve double stops for an explicit request.',
    guitar1:'Guitar 1 is the rhythm guitar. Degree 0 is MIDI 48+key. Use degrees -4..14; voice playable chord grips, riffs, muted accents or arpeggios suited to the style. Let this guitar carry the pulse when it plays alone.',
    guitar2:'Guitar 2 is the lead guitar. Degree 0 is MIDI 60+key. Use degrees -7..14; develop a melodic hook with rests, passing tones and answering phrases. When both guitars play, place the lead against the rhythm guitar and give each its own line.'
  };
  const bandGuide=profile && !automatic.instruments && ['drums','keys','bass'].every(id=>ids.includes(id));
  return [
    'Compose a playable MIDI arrangement from the description. If the input includes a «Выбранные параметры» block, those manual choices take priority over conflicting prose. Infer everything else from the description, making musically appropriate choices where it leaves details open. Use custom for genres outside the supported list. Key is the tonic pitch class, C=0 through B=11.',
    automatic.instruments
      ? 'Choose the instrumentation from the description. Available tracks: '+ids.join(', ')+'. For a solo use just that track. Return null for each unused or explicitly excluded instrument. Write notes for at least one track.'
      : 'Use only these tracks: '+ids.join(', ')+'. '+(automatic.explicitInstruments?'Write a sounding part for each of these manually selected instruments.':'If asked to omit a part, leave it silent.'),
    automatic.meter
      ? 'Set timeSignature to the meter in the description, or choose a suitable one. Write every bar in that meter.'
      : 'Write in '+timeSignature.numerator+'/'+timeSignature.denominator+' time.',
    automatic.duration && 'Set duration to the final song length inferred from the description, independently of the source phrase. Use bars for bar counts and seconds for clock times (convert minutes to seconds). If no length is specified, choose a suitable musical length. Do not exceed '+MAX_BARS+' bars or '+MAX_TICKS+' MIDI ticks at 480 PPQ.',
    bandGuide && 'Selected style: '+profile.guide+' Use this as a rhythmic reference, honouring explicit requests about feel and space.',
    'Establish a recognizable motif and an intentional cadence. Match the density to the style. Coordinate harmony and phrasing across the sounding parts; give each a distinct role.',
    hasSections
      ? 'Write exactly '+bars+' source '+(bars===1?'bar':'bars')+' for the explicit song structure in «Структура». Follow its section order and approximate relative durations inside the total requested length. Shape the sections audibly: introduce the motif in an intro, leave room in a verse, emphasize a chorus hook, contrast a bridge, strip down a breakdown and resolve an outro. Use only the requested sections. When a section is shorter than a bar, change the rhythm or voicing within the bar.'
      : automatic.sections
      ? 'Infer sectionTypes from the description. Keep the order and any repeated sections, or return [] for an undivided phrase or loop. Write '+bars+' source bars for this form. The app fits the source to the final duration. Divide it proportionally: a verse or chorus has weight 2; intro, bridge, breakdown and outro have weight 1. Change phrasing inside a bar when needed. For an undivided long song, develop the opening material in the second half. For a short target, put the motif near the start.'
      : longForm
      ? 'Write an eight-bar source for the requested song length. Bars 1–4 are the main theme A. Bars 5–8 form a related answer B: develop the theme by changing the groove, voicing or turnaround as the description suggests. Each four-bar unit must flow back to A or B. If the user wants an unchanging loop, use the same material in A and B.'
      : 'Write exactly '+bars+' bars. Shape the phrase across the requested length and make the ending lead back into the opening.',
    timed && 'The specified minutes and seconds are the final playback length. The app fits these source bars to that time at the chosen BPM. For a short clip put a distinctive attack near the beginning and write a phrase that fits the time.',
    'For each sounding track write a bank of distinct one-bar patterns. order contains exactly '+bars+' zero-based pattern indices, one per source bar. Reuse patterns for recurring figures. A pattern may be empty for rests. Each notated beat has four equal steps. Local event starts run from 0 to '+(automatic.meter?'(4 × timeSignature.numerator − 1)':timeSignature.numerator*4-1)+'; lengths are in those steps and may sustain across the bar line. BPM always measures quarter notes per minute. Use velocities 1..127.',
    ids.some(id=>id!=='drums') && 'Pitched tracks use [diatonic degree, start, length, velocity] with an optional fifth integer (-1 or +1 semitone) for chromatic passing notes or borrowed harmony. Degree 0 is the tonic, 2 the third, 4 the fifth, 7 the octave; negative degrees descend. Use natural minor or major as selected.',
    ...ids.map(id=>roles[id])
  ].filter(Boolean).join('\n');
}

async function requestArrangement({apiKey,prompt,genre,key,mode,bpm,promptParameters,projectTempo=false,bars,durationMinutes,durationSeconds,instruments,sectionTypes,timeSignature,inferFromPrompt=false,signal}) {
  if (typeof apiKey!=='string' || !apiKey.trim()) throw Error('Введите собственный API-ключ OpenAI.');
  if (typeof prompt!=='string' || !prompt.trim()) throw Error('Опишите аккомпанемент.');
  const automaticInstruments=inferFromPrompt && (instruments==null || (Array.isArray(instruments) && instruments.length===0));
  const parts=automaticInstruments?PARTS:selectedParts(instruments);
  const sections=chosenSections(sectionTypes);
  const settings=promptParameters ?? {genre,key,mode,bpm};
  if ((settings.genre!=null && !getGenre(settings.genre)) ||
      (settings.key!=null && !inRange(settings.key,0,11)) ||
      (settings.mode!=null && !['major','minor'].includes(settings.mode)) ||
      (settings.bpm!=null && !inRange(settings.bpm,projectTempo?4:30,projectTempo?999:300))) {
    throw Error('Проверьте жанр, тональность, лад и темп в музыкальных параметрах.');
  }
  const seconds=targetSeconds(durationMinutes,durationSeconds);
  const meter=normalizeTimeSignature(timeSignature);
  const automatic={
    instruments:automaticInstruments,explicitInstruments:inferFromPrompt && !automaticInstruments,
    meter:inferFromPrompt && timeSignature==null,
    duration:inferFromPrompt && bars==null && seconds==null,
    sections:inferFromPrompt && sections.length===0,
    maxDuration:Math.max(MAX_BARS,maxDurationSeconds(settings.bpm??30))
  };
  const targetBars=seconds==null?(bars??(automatic.duration?null:4)):null;
  const barTicks=ticksPerBar(meter);
  if (!automatic.duration) arrangementLength(targetBars,settings.bpm??30,null,seconds,meter);
  // Return a source phrase. The full song length in the input also drives local expansion.
  const sourceBars=automatic.duration || durationMinutes!=null ? 8 : durationSeconds!=null
    ? Math.min(8,Math.max(1,Math.ceil(durationSeconds*(settings.bpm??120)*PPQ/(60*barTicks))))
    : targetBars>16 ? 8 : targetBars;
  const longForm=sourceBars===8 && (seconds!=null || targetBars>16 || automatic.duration);
  const schema=phraseSchema(sourceBars,settings,parts,automatic);
  if (seconds!=null) schema.properties.bpm.maximum=Math.min(schema.properties.bpm.maximum,Math.floor(maxProjectTicks(meter)*60/(PPQ*seconds)));
  const payload={
    model:ARRANGEMENT_MODEL.id,
    reasoning:{effort:'low'},
    store:false,
    instructions:compositionInstructions(sourceBars,settings,longForm,parts,durationSeconds!=null,sections.length>0,meter,automatic),
    input:formatArrangementPrompt(prompt,settings,bars,durationMinutes,instruments,durationSeconds,sectionTypes,timeSignature),
    max_output_tokens:Math.min(8192,512+(longForm?4:sourceBars)*(512+128*Math.max(0,parts.length-4))),
    text:{format:{type:'json_schema',name:'accompaniment_phrase',strict:true,schema}}
  };
  if (signal?.aborted) throw Error('Генерация отменена.');
  const controller=new AbortController();
  const abort=()=>controller.abort();
  signal?.addEventListener('abort',abort);
  const timer=setTimeout(abort,180000);
  let body, response;
  try {
    response=await fetch('https://api.openai.com/v1/responses',{
      method:'POST',redirect:'error',credentials:'omit',signal:controller.signal,
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+apiKey.trim()},
      body:JSON.stringify(payload)
    });
    if (response.ok) body=await response.json();
    else if (detailedErrorStatuses.has(response.status)) body=await response.json().catch(()=>null);
  } catch {
    if (signal?.aborted) throw Error('Генерация отменена.');
    if (controller.signal.aborted) throw Error('OpenAI не ответил вовремя. Попробуйте ещё раз.');
    throw Error('Не удалось получить ответ OpenAI. Проверьте подключение к интернету.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',abort);
  }
  if (signal?.aborted) throw Error('Генерация отменена.');
  if (controller.signal.aborted) throw Error('OpenAI не ответил вовремя. Попробуйте ещё раз.');
  if (!response.ok) throw openAiError(response.status,body?.error,response.headers?.get?.('Retry-After'));
  return parsePhrase(body,sourceBars,settings,parts,meter,automatic,{
    targetBars,durationSeconds:seconds,sectionTypes:sections.map(section=>section.id)
  });
}

module.exports={
  PPQ,BAR_TICKS,STEP_TICKS,MAX_NOTES,MAX_BARS,GENRES,getGenre,PARTS,NOTE_NAMES,DRUM_NAMES,ARRANGEMENT_MODEL,
  normalizeTimeSignature,isValidTimeSignature,ticksPerBeat,ticksPerBar,maxProjectTicks,adaptPhraseToMeter,
  KEY_NAMES,maxDurationSeconds,arrangementLength,formatArrangementPrompt,generateArrangement,repeatPhrase,makeNote,noteLabel,encodeMidi,decodeMidi,inspectMidi,materializeMidi,requestArrangement,openAiError
};
