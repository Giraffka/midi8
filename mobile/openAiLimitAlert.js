import {Alert, Linking} from 'react-native';
import {translateStudioMessage} from './studioTranslations';

const billingUrl='https://platform.openai.com/settings/organization/billing/overview';
const limitPages=new Map([
  ['openai_project_limit',{text:'Настройки проекта',url:'https://platform.openai.com/settings/'}],
  ['openai_org_limit',{text:'Лимиты организации',url:'https://platform.openai.com/settings/organization/limits'}]
]);

function pageButton(text,url) {
  return {text,onPress:()=>Linking.openURL(url).catch(()=>Alert.alert(text,url))};
}

export function showOpenAiLimitAlert(error,t=text=>text) {
  const limits=limitPages.get(error?.code);
  if (!limits && error?.code!=='openai_quota' && error?.code!=='openai_limit_unknown') return false;
  const buttons=[{text:t('Закрыть'),style:'cancel'}];
  if (limits) buttons.push(pageButton(t(limits.text),limits.url));
  buttons.push(pageButton(t('Открыть оплату OpenAI'),billingUrl));
  Alert.alert(t('Лимит OpenAI'),translateStudioMessage(t,error.message),buttons);
  return true;
}
