import React, {memo, useCallback, useRef, useState} from 'react';
import {StyleSheet, View} from 'react-native';
import {WebView} from 'react-native-webview';
import {attachIosMixer, handleIosMixerMessage} from './iosMixerBridge';
import {IOS_MIXER_HTML} from './iosMixerPage';

const source={html:IOS_MIXER_HTML};
// Inspect every navigation here so the WebView never hands a URL off to Safari.
const origins=['*'];
const allowLocalPage=({url})=>url==='about:blank';

function MixerPage({onRestart}) {
  const detach=useRef(null);
  const setRef=useCallback(view=>{
    detach.current?.();
    detach.current=null;
    if (!view) return;
    detach.current=attachIosMixer(command=>{
      view.injectJavaScript('window.midi8Mixer.command('+JSON.stringify(command)+');true;');
    });
    // Fast Refresh can attach to a document which already sent its initial ready event.
    view.injectJavaScript('if(window.midi8Mixer){window.ReactNativeWebView.postMessage(\'{"type":"ready"}\');}true;');
  },[]);

  function onMessage({nativeEvent}) {
    if (!detach.current) return;
    let message;
    try {message=JSON.parse(nativeEvent.data);} catch {return;}
    handleIosMixerMessage(message);
  }

  function restart() {
    if (!detach.current) return;
    detach.current();
    detach.current=null;
    onRestart();
  }

  return <WebView ref={setRef} source={source} onMessage={onMessage}
    originWhitelist={origins} onShouldStartLoadWithRequest={allowLocalPage}
    mediaPlaybackRequiresUserAction={false} allowsInlineMediaPlayback
    scrollEnabled={false} allowsPictureInPictureMediaPlayback={false}
    onContentProcessDidTerminate={restart} style={styles.surface}/>;
}

// Keep one local audio graph mounted across studio screens and transport updates.
export default memo(function IosMixerHost() {
  const [generation,setGeneration]=useState(0);
  return <View pointerEvents="none" accessible={false} accessibilityElementsHidden
    importantForAccessibility="no-hide-descendants" collapsable={false} style={styles.host}>
    <MixerPage key={generation} onRestart={()=>setGeneration(value=>value+1)}/>
  </View>;
});

const styles=StyleSheet.create({
  host:{position:'absolute',left:0,top:0,width:1,height:1,overflow:'hidden'},
  surface:{backgroundColor:'transparent'}
});
