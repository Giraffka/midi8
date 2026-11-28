import React from 'react';
import {View} from 'react-native-web';

export const SafeAreaProvider = ({children}) => children;
export function SafeAreaView({edges, ...props}) {
  return <View {...props}/>;
}
