import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import {useLanguage} from './language';
import {HeadingText} from './headingFonts';
import {PARTS} from './engine';

export const useNativeDriver = Platform.OS !== 'web';

export const C = {
  bg: '#271938', panel: '#312141', raised: '#3f2d51', border: '#69557e', fieldBorder: '#9985aa',
  white: '#f5effa', muted: '#d2c7dc', faint: '#b5a8bb',
  action: '#d23d83', actionInk: '#09040d', actionText: '#f5adce',
  accentPanel: '#3f2d82', lilac: '#7c5e9b', rose: '#e08bb4', violet: '#bd9fdd', mist: '#99a7aa', dustyRose: '#cd9ca4'
};
const trackStyles = {
  drums:{icon:'radio-button-on-outline',color:C.rose},
  keys:{icon:'musical-notes-outline',color:C.violet},
  bass:{icon:'pulse-outline',color:C.mist},
  violin:{icon:'violin',color:C.dustyRose},
  guitar1:{icon:'guitar-electric',color:'#d5ae96'},
  guitar2:{icon:'guitar-electric',color:'#a4abd6'}
};
export const tracks = PARTS.map(({id,label})=>({id,label,...trackStyles[id]}));
export function Icon({name,size=22,color=C.white}) {
  if (name==='violin' || name==='guitar-electric') return <MaterialCommunityIcons name={name} size={size} color={color}/>;
  return <Ionicons name={name} size={size} color={color}/>;
}
export function Action({label,icon,onPress,disabled,primary=false,compact=false}) {
  const {t}=useLanguage();
  return <Pressable accessibilityRole="button" accessibilityState={{disabled:!!disabled}}
    onPress={onPress} disabled={disabled}
    style={({pressed})=>[s.action,primary && s.primary,compact && s.compact,pressed && s.pressed,disabled && s.disabled]}>
    {icon && <Icon name={icon} size={compact?17:20} color={primary?C.actionInk:C.actionText}/>}
    <Text style={[s.actionText,primary && {color:C.actionInk}]}>{t(label)}</Text>
  </Pressable>;
}
export function Choice({label,selected,onPress}) {
  const {t}=useLanguage();
  return <Pressable accessibilityRole="button" accessibilityState={{selected}}
    onPress={onPress} style={({pressed})=>[s.chip,selected && s.chosen,pressed && s.pressed]}>
    <Text style={[s.chipText,selected && {color:C.actionInk}]}>{t(label)}</Text>
  </Pressable>;
}
export function Heading({title,subtitle}) {
  const {t}=useLanguage();
  return <View style={{gap:4}}><HeadingText accessibilityRole="header" style={s.h1}>{t(title)}</HeadingText>
    {!!subtitle && <Text style={s.body}>{t(subtitle)}</Text>}</View>;
}
export function Field({label,children,nativeID}) {
  const {t}=useLanguage();
  return <View nativeID={nativeID} style={{gap:9}}><HeadingText style={s.fieldLabel}>{t(label)}</HeadingText>{children}</View>;
}
export const s=StyleSheet.create({
  safe:{flex:1,backgroundColor:C.bg}, content:{paddingHorizontal:19,paddingTop:15,paddingBottom:24,gap:19},
  h1:{color:C.white,fontSize:32,fontWeight:'800',letterSpacing:-1.2},
  h2:{color:C.white,fontSize:20,fontWeight:'700',letterSpacing:-.5},
  body:{color:C.muted,fontSize:14,lineHeight:20},fieldLabel:{color:C.white,fontSize:15,fontWeight:'600'},
  small:{color:C.muted,fontSize:12,lineHeight:17}, label:{color:C.white,fontSize:16,fontWeight:'650'},
  row:{flexDirection:'row',alignItems:'center',gap:9},between:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8},
  wrap:{flexDirection:'row',flexWrap:'wrap',gap:7},panel:{padding:16,backgroundColor:C.panel,borderWidth:1,borderColor:C.border,borderRadius:18,gap:12},
  action:{flexDirection:'row',alignItems:'center',justifyContent:'center',gap:8,minHeight:47,
    paddingHorizontal:15,paddingVertical:9,borderRadius:10,backgroundColor:C.raised},
  primary:{backgroundColor:C.action},compact:{minHeight:44,paddingHorizontal:11,borderRadius:9},
  actionText:{color:C.actionText,fontSize:15,fontWeight:'700'},pressed:{opacity:.78},disabled:{opacity:.4},
  chip:{minHeight:44,paddingHorizontal:14,paddingVertical:8,borderRadius:9,justifyContent:'center',backgroundColor:C.raised},
  chosen:{backgroundColor:C.action},chipText:{color:C.white,fontWeight:'600',fontSize:14},
  input:{backgroundColor:C.panel,color:C.white,fontSize:16,padding:12,borderWidth:1,borderColor:C.fieldBorder,borderRadius:12,minHeight:46}
});
