import React, {useEffect, useMemo, useState} from 'react';
import {AccessibilityInfo, Animated, AppState, Easing, View} from 'react-native';
import {C, useNativeDriver} from './ui';

const phraseDuration = 1280;
const restDuration = 2300;
const pluckTimes = [75, 177, 294, 388, 526, 635, 752, 884];
const strings = pluckTimes.map((pluck, i) => ({
  center: 6.1 + i * 3.4,
  top: 9.8 - i * 0.56,
  bottom: 29.3 - i * 0.4,
  width: 2.35 - i * 0.16,
  amplitude: 1.18 - i * 0.045,
  ring: 472 - i * 20,
  pluck
}));

export default function StringsMark({size = 36}) {
  const scale = size / 36;
  const [clock] = useState(() => new Animated.Value(0));
  const offsets = useMemo(() => strings.map(({amplitude, pluck, ring}) => clock.interpolate({
    inputRange: [0, .09, .22, .38, .56, .76, 1].map(t => pluck + t * ring),
    outputRange: [0, 1, -.72, .44, -.24, .1, 0].map(x => x * amplitude * scale),
    extrapolate: 'clamp'
  })), [clock, scale]);

  useEffect(() => {
    let appState = AppState.currentState;
    let motionRequest = 0;
    let animation = null;
    let rest = null;

    function stop() {
      clearTimeout(rest);
      const previous = animation;
      animation = null;
      previous?.stop();
      clock.setValue(0);
    }

    function pluckPhrase() {
      clock.setValue(0);
      const next = Animated.timing(clock, {
        toValue: phraseDuration, duration: phraseDuration, easing: Easing.linear,
        useNativeDriver, isInteraction: false
      });
      animation = next;
      next.start(({finished}) => {
        if (!finished || animation !== next) return;
        animation = null;
        rest = setTimeout(pluckPhrase, restDuration);
      });
    }

    function setReducedMotion(reduced) {
      stop();
      if (!reduced && appState === 'active') pluckPhrase();
    }

    function checkMotion() {
      const request = ++motionRequest;
      stop();
      if (appState === 'active') {
        AccessibilityInfo.isReduceMotionEnabled().then(reduced => {
          if (request === motionRequest) setReducedMotion(reduced);
        }).catch(() => {});
      }
    }

    const motion = AccessibilityInfo.addEventListener('reduceMotionChanged', reduced => {
      motionRequest++;
      setReducedMotion(reduced);
    });
    const state = AppState.addEventListener('change', next => {
      appState = next;
      checkMotion();
    });
    checkMotion();
    return () => {
      motionRequest++;
      motion.remove();
      state.remove();
      stop();
    };
  }, [clock]);

  return (
    <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      pointerEvents="none" style={{width: size, height: size, borderRadius: 10 * scale, backgroundColor: C.action}}>
      {strings.map(({center, top, bottom, width}, i) => (
        <Animated.View key={center} style={{
          position: 'absolute', left: (center - width / 2) * scale, top: top * scale,
          width: width * scale, height: (bottom - top) * scale, borderRadius: width * scale / 2,
          backgroundColor: C.actionInk, transform: [{translateX: offsets[i]}, {rotate: '4deg'}]
        }} />
      ))}
    </View>
  );
}
