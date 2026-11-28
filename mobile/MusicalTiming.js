import React,{useState} from 'react';
import {Keyboard,Pressable,StyleSheet,Text,TextInput,View} from 'react-native';
import {useLanguage} from './language';
import {isValidTimeSignature} from './meter';
import {C,Field,Icon,s} from './ui';

const barPresets=[1,2,4,8,16];
const meterPresets=['4/4','3/4','6/8','5/4','1/5'];

export function parseMeter(text) {
  if (!/^\d{1,2}\/\d{1,2}$/.test(text)) return null;
  const [numerator,denominator]=text.split('/').map(Number);
  const meter={numerator,denominator};
  return isValidTimeSignature(meter)?meter:null;
}

export function readBarCount(text,max) {
  const count=Number(text);
  return /^\d+$/.test(String(text)) && Number.isSafeInteger(count) && count>=1 && count<=max?count:null;
}

function Option({label,spoken=label,active,disabled=false,onPress}) {
  return <Pressable accessibilityRole="radio" accessibilityLabel={spoken}
    accessibilityState={{checked:active,disabled}} disabled={disabled} onPress={onPress}
    style={({pressed})=>[styles.option,active && styles.selected,disabled && s.disabled,pressed && s.pressed]}>
    <Text style={[styles.optionText,active && styles.selectedText]}>{label}</Text>
  </Pressable>;
}

export function BarCountPicker({value,max,onChange}) {
  const {t}=useLanguage();
  const current=readBarCount(value,max);
  return <View style={styles.block}>
    <View style={styles.row}>
      <View accessibilityRole="radiogroup" accessibilityLabel={t('Длина в тактах')} style={styles.row}>
        {barPresets.map(n=><Option key={n} label={String(n)} active={current===n} disabled={n>max}
          onPress={()=>{Keyboard.dismiss();onChange(String(n));}}/>)}
      </View>
      <View style={styles.entry}>
        <Icon name="pencil-outline" size={13} color={C.faint}/>
        <TextInput value={String(value)} accessibilityLabel={t('Число тактов')} editable={max>0}
          placeholder="—" placeholderTextColor={C.faint} keyboardType="number-pad" selectTextOnFocus
          underlineColorAndroid="transparent" onChangeText={onChange} style={styles.number}/>
      </View>
    </View>
    {current===null && <Text accessibilityLiveRegion="polite" style={s.small}>{max<1?t('В проекте нет места для ещё одного такта.'):t('Введите целое число от 1 до {max}.',{max})}</Text>}
  </View>;
}

export function DurationPicker({fromPrompt=false,timing,setTiming,barText,maxBars,timeError}) {
  const {t}=useLanguage();
  const byBars=timing.choice==='bars';
  const automatic=fromPrompt && timing.choice==null;
  const minute=typeof timing.choice==='number'?String(timing.choice):timing.minutes;
  const second=typeof timing.choice==='number'?'00':timing.seconds;
  function preset(n) {
    Keyboard.dismiss();
    setTiming(old=>({...old,choice:n,lastTime:n,minutes:String(n),seconds:'00'}));
  }
  function editTime(key,value) {
    setTiming(old=>({...old,minutes:minute,seconds:second,choice:'custom',lastTime:'custom',[key]:value}));
  }
  function mode(bars) {
    Keyboard.dismiss();
    setTiming(old=>({...old,choice:bars?'bars':old.lastTime??(fromPrompt?'custom':4),
      lastTime:old.choice==='bars' || old.choice==null?old.lastTime:old.choice}));
  }
  return <Field nativeID="midi8-duration" label="Длительность">
    <View accessibilityRole="radiogroup" accessibilityLabel={t('Длительность')} style={styles.row}>
      {fromPrompt && <Option label={t('Из описания')} active={automatic}
        onPress={()=>{Keyboard.dismiss();setTiming(old=>({...old,choice:null}));}}/>}
      <Option label={t('Время')} active={!byBars && !automatic} onPress={()=>{if(byBars || automatic)mode(false);}}/>
      <Option label={t('Такты')} active={byBars} onPress={()=>{if(!byBars)mode(true);}}/>
    </View>
    {byBars?<BarCountPicker value={barText} max={maxBars} onChange={bars=>setTiming(old=>({...old,bars}))}/>:!automatic && <>
      <View style={styles.row}>
        <View accessibilityRole="radiogroup" accessibilityLabel={t('Время')} style={styles.row}>
          {[3,4,5].map(n=><Option key={n} label={n+':00'} spoken={t('{count} мин',{count:n})}
            active={Number(minute)===n && Number(second)===0} onPress={()=>preset(n)}/>)}
        </View>
        <View style={styles.entry}>
          <TextInput value={minute} onChangeText={v=>editTime('minutes',v)} accessibilityLabel={t('Минуты')}
            keyboardType="number-pad" selectTextOnFocus placeholder="0" placeholderTextColor={C.faint} style={styles.number}/>
          <Text style={s.small}>:</Text>
          <TextInput value={second} onChangeText={v=>editTime('seconds',v)} accessibilityLabel={t('Секунды')}
            keyboardType="number-pad" selectTextOnFocus placeholder="00" placeholderTextColor={C.faint} style={styles.number}/>
        </View>
      </View>
      {!!timeError && <Text accessibilityLiveRegion="polite" style={s.small}>{t(timeError)}</Text>}
    </>}
  </Field>;
}

export function MeterPicker({fromPrompt=false,value,onChange,valid}) {
  const {t}=useLanguage();
  const [editing,setEditing]=useState(false);
  return <Field nativeID="midi8-meter" label="Размер такта">
    <View accessibilityRole="radiogroup" accessibilityLabel={t('Размер такта')} style={styles.row}>
      {fromPrompt && <Option label={t('Из описания')} active={!value}
        onPress={()=>{Keyboard.dismiss();onChange('');setEditing(false);}}/>}
      {meterPresets.map(meter=><Option key={meter} label={meter} active={value===meter}
        onPress={()=>{Keyboard.dismiss();onChange(meter);setEditing(false);}}/>)}
      <Pressable accessibilityRole="button" accessibilityLabel={t('Ввести размер такта')} accessibilityState={{expanded:editing}}
        onPress={()=>setEditing(v=>!v)} style={[styles.option,!!value && !meterPresets.includes(value) && styles.selected]}>
        <Icon name="pencil-outline" size={16} color={!value || meterPresets.includes(value)?C.muted:C.bg}/>
        {!meterPresets.includes(value) && !!value && <Text style={styles.selectedText}>{value}</Text>}
      </Pressable>
    </View>
    {editing && <TextInput value={value} accessibilityLabel={t('Ввести размер такта')} selectTextOnFocus
      autoCapitalize="none" autoCorrect={false} maxLength={5} placeholder="7/8" placeholderTextColor={C.faint}
      onChangeText={onChange} style={[s.input,styles.meterInput]}/>}
    {!valid && <Text accessibilityLiveRegion="polite" style={s.small}>{t('Введите размер, например 3/4, 7/8 или 1/5.')}</Text>}
  </Field>;
}

const styles=StyleSheet.create({
  block:{gap:4},row:{flexDirection:'row',alignItems:'center',flexWrap:'wrap',gap:4},
  option:{minHeight:44,minWidth:36,flexDirection:'row',gap:3,alignItems:'center',justifyContent:'center',
    paddingHorizontal:9,borderWidth:1,borderColor:C.border,borderRadius:8,backgroundColor:C.raised},
  optionText:{fontSize:14,fontWeight:'600',fontVariant:['tabular-nums'],color:C.muted},
  selected:{backgroundColor:C.mist,borderColor:C.mist},selectedText:{color:C.bg,fontWeight:'700'},
  entry:{flexDirection:'row',alignItems:'center',gap:1,paddingHorizontal:5,
    borderWidth:1,borderColor:C.fieldBorder,borderRadius:8,backgroundColor:C.panel},
  number:{minWidth:31,minHeight:42,padding:2,textAlign:'center',color:C.white,fontSize:15,fontVariant:['tabular-nums']},
  meterInput:{width:94,textAlign:'center'}
});
