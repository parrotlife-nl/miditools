// Tokens first, then the shared base look of the controls, then Score's own styles on top of them.
import '@miditools/ui';
import '@miditools/ui/base.css';
import './app.css';
import { App } from './app';

const app = new App();
void app.init(document.getElementById('root')!);
(window as unknown as { miditools: App }).miditools = app;
