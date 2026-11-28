const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const babel=require('@babel/core');
const React=require('react');
const timeline=require('../mobile/rollTimeline');
const meter=require('../mobile/meter');
const {PARTS}=require('../mobile/engine');

// Exercise the real React Native event handlers with a measured one-bar viewport.
function viewer(file,runEffects=false) {
  let cells=[];
  const componentCells=new Map();
  const effects=[];
  let cursor=0;
  function slot(initial) {
    const i=cursor++;
    if (!(i in cells)) cells[i]=typeof initial==='function'?initial():initial;
    return i;
  }
  const hooks={...React,memo:fn=>fn,useMemo:fn=>fn(),useCallback:fn=>fn,useEffect(fn){if(runEffects) effects.push(fn);},useLayoutEffect(){},
    useRef:value=>cells[slot(()=>({current:value}))],
    useState(initial){const i=slot(initial);return [cells[i],v=>{cells[i]=typeof v==='function'?v(cells[i]):v;}];}};
  const mocks={react:hooks,'react-native':{Platform:{OS:'ios'},View:'View',Text:'Text',ScrollView:'ScrollView',FlatList:'FlatList',
    Pressable:'Pressable',StyleSheet:{create:s=>s},Animated:{View:'AnimatedView',FlatList:'AnimatedList',
      Value:class {constructor(value){this.value=value;}},multiply(){},modulo(){},event(){}}},
    './ui':{C:{},tracks:PARTS},'./language':{useLanguage:()=>({t:(v,data)=>v.replace(/\{(\w+)\}/g,(_,key)=>data[key]),language:'ru'})},
    './engine':{MAX_NOTES:60000,PPQ:480},'./meter':meter,'./rollTimeline':timeline,
    './secondaryTranslations':{noteCountLabel:()=>''},'./headingFonts':{HeadingText:'Heading'}};
  const {code}=babel.transformFileSync(path.resolve(__dirname,'../mobile',file+'.js'),{
    babelrc:false,configFile:false,plugins:['@babel/plugin-transform-react-jsx','@babel/plugin-transform-modules-commonjs']});
  const exports={};
  new Function('require','exports',code)(id=>mocks[id]??id,exports);
  return {component:exports.default,render(fn,props){
    if (!componentCells.has(fn)) componentCells.set(fn,[]);
    cells=componentCells.get(fn);
    cursor=0;
    const element=fn(props);
    for (const effect of effects.splice(0)) effect();
    return element;
  }};
}

test('each guitar opens its own bar, toggles its own sound and edits its own notes',()=>{
  const edits=[],toggles=[],opens=[];
  const tabs=viewer('ArrangementTracks');
  const guitars=['guitar1','guitar2'];
  const notes=[];
  const view=tabs.component({notes,mutedParts:['guitar1'],lengthTicks:3840,
    onOpenTrack:(part,bar)=>opens.push([part,bar]),onTogglePart:part=>toggles.push(part)});
  const tree=()=>elements(tabs.render(view.type,view.props));
  tree().find(e=>e.props.onLayout).props.onLayout({nativeEvent:{layout:{width:360}}});
  const cell=tree().find(e=>e.type==='FlatList').props.renderItem({item:1});
  const barElements=elements(tabs.render(cell.type,cell.props));
  for (const [i,part] of guitars.entries()) {
    const label=PARTS.find(p=>p.id===part).label;
    const button=tree().find(e=>e.props.accessibilityLabel==='Звук дорожки «'+label+'»');
    assert.equal(button.props.accessibilityState.checked,i===1);
    button.props.onPress();
    barElements.find(e=>e.props.accessibilityLabel===label+', такт 2').props.onPress();
    const editor=viewer('TrackEditor');
    const entry=editor.component({part,notes,bars:2,initialBar:1,lengthTicks:3840,
      onChange:next=>{edits.push(next);}});
    const draw=()=>elements(editor.render(entry.type,entry.props));
    draw().find(e=>e.props.accessibilityRole==='adjustable').props.onLayout({nativeEvent:{layout:{width:288}}});
    const grid=draw().find(e=>e.props.accessibilityLabel==='Нотная сетка');
    const tap={nativeEvent:{locationX:100,locationY:5,pageX:100,pageY:5}};
    grid.props.onResponderGrant(tap);grid.props.onResponderRelease(tap);
    const added=edits.at(-1).at(-1);
    assert.equal(added.part,part);
    assert.ok(added.start>=1920);
    assert.deepEqual(edits.at(-1).slice(0,-1),notes);
    notes.push(added);
  }
  assert.deepEqual(toggles,guitars);
  assert.deepEqual(opens,[['guitar1',1],['guitar2',1]]);
  assert.ok(notes[0].pitch<notes[1].pitch);
});
function elements(node) {
  if (!node || typeof node!=='object') return [];
  return Array.isArray(node)?node.flatMap(elements):[node,...elements(node.props.children)];
}

test('the Studio ruler follows playback until browsed and follows again on an explicit seek',()=>{
  const overview=viewer('ArrangementTracks',true);
  const entry=overview.component({notes:[],lengthTicks:1920*24,progress:0,playing:true,mutedParts:[]});
  let state=entry.props;
  function render(changes={}) {
    state={...state,...changes};
    return elements(overview.render(entry.type,state));
  }
  render().find(el=>el.props.onLayout).props.onLayout({nativeEvent:{layout:{width:400}}});
  const list=render().find(el=>el.type==='FlatList');
  const offsets=[];
  list.props.ref.current={scrollToOffset:({offset})=>offsets.push(offset)};
  list.props.onContentSizeChange();
  render({playingBar:2});
  assert.deepEqual(offsets,[0,400]);
  list.props.onScrollBeginDrag();
  list.props.onScroll({nativeEvent:{contentOffset:{x:1600}}});
  render({playingBar:4});
  render({playingBar:6});
  assert.deepEqual(offsets,[0,400]);
  render({seekRevision:1,playingBar:1});
  render({playingBar:2});
  assert.deepEqual(offsets,[0,400,0,400]);
});

for (const [name,signature,bar,beat,subdivision] of [
  ['4/4 default',undefined,1920,480,'1/16'],['3/4',{numerator:3,denominator:4},1440,480,'1/16'],
  ['1/5',{numerator:1,denominator:5},384,384,'1/20']
]) {
  test(name+' matches the roller, note insertion, beat seek, overview and transport bar step',()=>{
    const width=288, end=2*bar+beat/2;
    const grid=timeline.rollGrid(signature);
    assert.equal(grid.columns.length,4*(signature?.numerator??4));
    assert.equal(grid.lengths[0][1],subdivision);
    const edited=[],seeks=[],opened=[];
    const transport={onScrubbingChange(){},onPreview(){},onCommit:value=>seeks.push(value)};
    const editor=viewer('TrackEditor');
    const props={part:'keys',notes:[],bars:3,initialBar:1,lengthTicks:end,timeSignature:signature,
      transport,onChange:notes=>edited.push(...notes)};
    const editorElement=editor.component(props);
    const draw=()=>elements(editor.render(editorElement.type,editorElement.props));
    const ruler=tree=>tree.find(e=>e.props.accessibilityRole==='adjustable');
    ruler(draw()).props.onLayout({nativeEvent:{layout:{width}}});
    const tree=draw(),labels=elements(ruler(tree)).filter(n=>n.type==='Text' && typeof n.props.children==='number').map(n=>n.props.children);
    assert.deepEqual(labels,[...grid.beats,...grid.beats]);
    const surface=tree.find(n=>n.props.accessibilityLabel==='Нотная сетка');
    const x=width*.63, touch={nativeEvent:{locationX:44+x,locationY:5,pageX:44+x,pageY:5}};
    surface.props.onResponderGrant(touch);surface.props.onResponderRelease(touch);
    assert.equal(edited.length,1);
    assert.equal(edited[0].start,bar+Math.floor(.63*grid.columns.length)*beat/4);
    assert.equal(edited[0].duration,beat/2);
    ruler(tree).props.onResponderGrant({nativeEvent:{locationX:width/2,pageX:width/2}});
    ruler(tree).props.onResponderRelease({nativeEvent:{pageX:width/2}});
    ruler(tree).props.onAccessibilityAction({nativeEvent:{actionName:'increment'}});
    assert.deepEqual(seeks,[bar*1.5,beat]);
    const overview=viewer('ArrangementTracks'),overviewProps={...props,progress:bar+beat/2,mutedParts:[],
      onOpenTrack:(id,i)=>opened.push([id,i])};
    const overviewElement=overview.component(overviewProps);
    const overviewTree=()=>elements(overview.render(overviewElement.type,overviewElement.props));
    overviewTree().find(n=>n.props.onLayout).props.onLayout({nativeEvent:{layout:{width:2*width}}});
    const list=overviewTree().find(n=>n.type==='FlatList');
    assert.deepEqual(list.props.data,[0,1,2]);
    const cell=list.props.renderItem({item:1});
    assert.equal(cell.props.cursorPosition.value,beat/(2*bar));assert.equal(cell.props.barTicks,bar);
    assert.equal(list.props.renderItem({item:0}).props.cursorPosition,null);
    assert.equal(cell.props.beats.length,grid.beats.length);
    elements(overview.render(cell.type,cell.props)).find(e=>e.type==='Pressable').props.onPress();
    assert.deepEqual(opened,[['drums',1]]);
    const slider=viewer('PlaybackSlider');
    const sliderEl=slider.render(slider.component,{value:beat/2,max:end,bpm:120,timeSignature:signature,...transport});
    sliderEl.props.onAccessibilityAction({nativeEvent:{actionName:'increment'}});
    assert.equal(seeks.at(-1),bar+beat/2);
  });
}
