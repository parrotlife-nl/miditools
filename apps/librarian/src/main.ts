// Tokens first, then the Librarian's own styles on top of them.
import '@miditools/ui';
import './app.css';
import { App } from './app';

const app = new App();
app.init(document.getElementById('root')!);
(window as unknown as { miditools: App }).miditools = app;
