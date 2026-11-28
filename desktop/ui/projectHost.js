import {projectData} from '../../mobile/projectLibraryFormat';
import {call, on} from './bridge';
import {subscribeDesktopTransport, seekDesktopPlayback} from './playback';

// Older desktop projects kept their musical settings under "options".
function readProject(json) {
  if (!json) return null;
  const raw = JSON.parse(json);
  const project = projectData({genre:'metal', key:9, mode:'minor', ...raw.options, ...raw});
  for (const name of ['title','originalName','originalLibraryId']) {
    if (typeof raw[name] === 'string') project[name] = raw[name];
  }
  return project;
}

export async function prepareStudioHost() {
  let latest = null;
  const listeners = new Set();
  function receive(snapshot) {
    if (latest && latest.generation >= snapshot.generation) return;
    latest = {generation:snapshot.generation, project:readProject(snapshot.json)};
    for (const listener of listeners) listener(latest.project);
  }
  // Install before asking for state. A DAW can restore its preset while the page loads.
  on('project', receive);
  receive(await call('project.get'));
  return {
    get project() { return latest.project; },
    subscribeTransport: subscribeDesktopTransport,
    seekPlayback: seekDesktopPlayback,
    subscribeProject(listener) {
      listeners.add(listener);
      listener(latest.project);
      return () => listeners.delete(listener);
    },
    async saveProject(project) {
      if (project === latest.project) return;
      const generation = latest.generation;
      const result = await call('project.set', {generation, json:JSON.stringify({...project, version:2})});
      if (result.restored) receive(result.restored);
      else if (generation === latest.generation) latest.project = project;
    }
  };
}
