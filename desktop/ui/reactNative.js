import {call} from './bridge';
export * from 'react-native-web';

// RN Web implements Alert.alert as a no-op. Use a WebKit modal dialog so
// all of the mobile actions, including billing links, remain accessible.
export const Alert = {
  alert(title, message, buttons = [{text:'OK'}]) {
    const dialog = document.createElement('dialog');
    dialog.className = 'midi8-alert';
    dialog.setAttribute('aria-label', title);
    const heading = document.createElement('h2');
    heading.textContent = title;
    const body = document.createElement('p');
    body.textContent = message;
    const actions = document.createElement('div');
    for (const action of buttons) {
      const button = document.createElement('button');
      button.textContent = action.text;
      button.onclick = () => {dialog.close(); action.onPress?.();};
      actions.append(button);
    }
    dialog.addEventListener('close', () => dialog.remove(), {once:true});
    dialog.addEventListener('cancel', () => buttons.find(button=>button.style==='cancel')?.onPress?.());
    dialog.append(heading, body, actions);
    document.body.append(dialog);
    dialog.showModal();
  }
};

export const Linking = {
  openURL: url => call('system.openURL', {url})
};

export const BackHandler = {
  addEventListener(event, callback) {
    const onEscape = e => {
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open], [aria-modal="true"]')
          && !e.target.closest?.('input,textarea') && callback()) e.preventDefault();
    };
    window.addEventListener('keydown', onEscape);
    return {remove: () => window.removeEventListener('keydown', onEscape)};
  }
};
