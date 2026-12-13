// Tokens first, then Practice's own styles on top of them.
import '@miditools/ui';
import './app.css';
import { App } from './app';

const app = new App();
void app.init(document.getElementById('root')!);
// Test hook (Playwright): choose the simulated player's take and read the judged result.
(window as unknown as { __practice: App['testHook'] }).__practice = app.testHook;
